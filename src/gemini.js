import { GEMINI_API_KEY } from "./config.js";

const GENRE_ROTATION = [
  "Billionaire Revenge",
  "Forbidden Love",
  "Midnight Betrayal",
  "Secret Heiress",
  "Second-Chance Romance",
  "Contract Marriage",
  "Family Inheritance War",
  "Fake Husband, Real Love",
  "Dark Mystery",
  "Heartbreak & Redemption",
  "Mafia Protector Romance",
  "Double-Life Affair"
];

async function callGeminiJson(prompt) {
  const models = [
    "gemini-3.6-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-flash-latest"
  ];
  let lastError = null;

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.9
            }
          })
        });

        if (!res.ok) {
          const errText = await res.text();
          lastError = new Error(`Gemini ${model} HTTP ${res.status}: ${errText}`);
          if ((res.status === 503 || res.status === 429) && attempt < 2) {
            console.warn(`  ⚠️ Gemini ${model} busy (${res.status}), retrying in 4s...`);
            await new Promise((r) => setTimeout(r, 4000));
            continue;
          }
          break;
        }

        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!rawText) {
          lastError = new Error(`Gemini ${model} returned empty content`);
          break;
        }

        const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        return JSON.parse(cleaned);
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    }
  }
  throw lastError || new Error("All Gemini models failed");
}

export async function generateNewSeriesConcept(existingTitles = [], plannedSeed = null) {
  const nextGenre = plannedSeed?.category || GENRE_ROTATION[existingTitles.length % GENRE_ROTATION.length];
  const fixedTitleInstruction = plannedSeed?.title
    ? `You MUST use this exact series title: "${plannedSeed.title}"\nGenre: ${nextGenre}`
    : `Genre: ${nextGenre}\nDo NOT reuse these existing titles: ${existingTitles.join(", ") || "None"}`;

  const prompt = `You are a hit English vertical short-drama writer (like ReelShort and DramaBox).
Create a brand-new addictive serialized micro-drama series in English packed with deep human emotion, love, betrayal, loyalty, heartbreak, and shocking reversals that keep viewers hooked.
${fixedTitleInstruction}

Return ONLY valid JSON with this exact schema:
{
  "title": "${plannedSeed?.title ? plannedSeed.title.replace(/"/g, '\\"') : "Catchy 2-5 word emotional drama title (movie-style hook)"}",
  "category": "${nextGenre}",
  "synopsis": "2 gripping sentences describing the love, betrayal, hidden truth, or revenge hook",
  "posterQuery": "2-4 distinct visual keywords for Pixabay photo search tailored specifically to this story (avoid generic clichés)",
  "totalEpisodes": 15,
  "characters": [
    { "name": "Protagonist Name", "role": "female lead", "voice": "female" },
    { "name": "Counterpart Name", "role": "male lead", "voice": "male" }
  ],
  "storyArc": "Short outline of the 15-episode emotional arc, plot twists, and payoff ending"
}`;

  const result = await callGeminiJson(prompt);
  if (plannedSeed?.title) {
    result.title = plannedSeed.title;
    result.category = nextGenre;
  }
  return result;
}

export async function generateNextEpisode(series, episodeNumber) {
  const usedTitles = (series.episodes || []).map((e) => e.title).filter(Boolean);
  const prompt = `You are writing Episode ${episodeNumber} of ${series.totalEpisodes} for the viral English vertical short-drama "${series.title}" (${series.category}).
Series Synopsis: ${series.synopsis}
Characters: ${JSON.stringify(series.characters)}
Story Arc: ${series.storyArc}
Previous Episode Summary: ${series.lastSummary || "This is Episode 1! Start right in the middle of an emotional shock/betrayal."}
Already used episode titles (DO NOT repeat or closely copy any of these): ${usedTitles.join(" | ") || "None"}

Rules:
- Make the drama emotionally gripping (betrayal, secret love, sacrifice, pride, heartbreak, or sweet payback).
- Total spoken length should be around 95 to 125 words (roughly 40-50 seconds).
- Break the episode into 7 to 9 fast-paced dramatic scenes.
- Each scene has a single speaker ("narrator", "female", or "male"), 1 punchy line (10-18 words), and a "videoQuery" (2-4 English keywords for Pixabay stock footage).
- CRITICAL for visual continuity: prefer atmospheric, moody, cinematic shots in videoQuery (like "rain window night", "black luxury car city", "woman silhouette window", "man walking dark hallway", "hands holding envelope", "champagne glass party") instead of smiling portraits!
- End the last scene on a sharp cliffhanger!

Return ONLY valid JSON:
{
  "episodeTitle": "Unique short dramatic 2-5 word episode title (never repeat earlier titles)",
  "hookBanner": "4-6 word uppercase hook for top banner",
  "mood": "sad" | "suspense" | "romance",
  "scenes": [
    {
      "speaker": "narrator",
      "line": "Spoken dramatic sentence.",
      "videoQuery": "rain window night"
    }
  ],
  "episodeSummary": "2-sentence summary of what happened in this episode to keep continuity for Episode ${episodeNumber + 1}."
}`;

  return callGeminiJson(prompt);
}
