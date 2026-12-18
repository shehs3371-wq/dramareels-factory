import { GEMINI_API_KEY } from "./config.js";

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

export async function generateNewSeriesConcept(existingSeries = []) {
  const existingTitles = existingSeries.map((s) => s.title).filter(Boolean);
  const recentGenres = existingSeries.slice(0, 6).map((s) => s.category).filter(Boolean);

  const prompt = `You are an imaginative, award-winning English vertical short-drama creator (like ReelShort, DramaBox, Netflix micro-series).
Freely invent a completely ORIGINAL, unpredictable, and addictive new serialized micro-drama series in English.
You have TOTAL creative freedom: invent ANY fresh genre or genre-blend (e.g. Psychological Thriller, Supernatural Horror, Cyberpunk Mystery, Time-Loop Suspense, Mafia Romance, Survival Action, Historical Intrigue, Legal Drama, Secret Identity, Medical Thriller, Sci-Fi Heist, Billionaire Revenge, etc.).
Try to make this new series feel noticeably different from recent genres: ${recentGenres.join(", ") || "None yet"}.
Do NOT reuse any of these existing titles: ${existingTitles.join(", ") || "None"}.

Return ONLY valid JSON with this exact schema:
{
  "title": "Catchy 2-5 word original series title",
  "category": "Short 1-3 word genre name you chose",
  "synopsis": "2 gripping sentences describing the core conflict, twist, or mystery",
  "posterQuery": "2-3 simple visual keywords for Pixabay photo search (e.g. neon cyber alley rain, luxury yacht midnight, foggy forest cabin)",
  "totalEpisodes": 10,
  "characters": [
    { "name": "Protagonist Name", "role": "lead character role", "voice": "female" },
    { "name": "Counterpart Name", "role": "key rival or ally role", "voice": "male" }
  ],
  "storyArc": "Short outline of the beginning, escalating twists, and dramatic finale across all episodes"
}`;

  return callGeminiJson(prompt);
}

export async function generateNextEpisode(series, episodeNumber) {
  const prompt = `You are writing Episode ${episodeNumber} of ${series.totalEpisodes} for the viral English vertical short-drama "${series.title}" (${series.category}).
Series Synopsis: ${series.synopsis}
Characters: ${JSON.stringify(series.characters)}
Story Arc: ${series.storyArc}
Previous Episode Summary: ${series.lastSummary || "This is Episode 1! Start right in the middle of an emotional shock/betrayal."}

Rules:
- Total spoken length should be around 95 to 125 words (roughly 40-50 seconds).
- Break the episode into 7 to 9 fast-paced dramatic scenes.
- Each scene has a single speaker ("narrator", "female", or "male"), 1 punchy line (10-18 words), and a "videoQuery" (2-4 English keywords for Pixabay stock footage).
- CRITICAL for visual continuity: prefer atmospheric, moody, cinematic shots in videoQuery (like "rain window night", "black luxury car city", "woman silhouette window", "man walking dark hallway", "hands holding envelope", "champagne glass party") instead of smiling portraits!
- End the last scene on a sharp cliffhanger!

Return ONLY valid JSON:
{
  "episodeTitle": "Short dramatic 2-5 word episode title",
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
