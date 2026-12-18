import { GEMINI_API_KEY } from "./config.js";

const GENRE_ROTATION = [
  "Billionaire Revenge",
  "Secret Heiress",
  "Midnight Betrayal",
  "Contract Marriage",
  "Dark Mystery"
];

async function callGeminiJson(prompt) {
  const models = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
  let lastError = null;

  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
        continue;
      }

      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) {
        lastError = new Error(`Gemini ${model} returned empty content`);
        continue;
      }

      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      return JSON.parse(cleaned);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("All Gemini models failed");
}

export async function generateNewSeriesConcept(existingTitles = []) {
  const nextGenre = GENRE_ROTATION[existingTitles.length % GENRE_ROTATION.length];
  const prompt = `You are a hit English vertical short-drama writer (like ReelShort and DramaBox).
Invent a brand-new addictive serialized micro-drama series in English.
Genre: ${nextGenre}
Do NOT reuse these existing titles: ${existingTitles.join(", ") || "None"}

Return ONLY valid JSON with this exact schema:
{
  "title": "Catchy 2-5 word series title",
  "category": "${nextGenre}",
  "synopsis": "2 gripping sentences describing the core conflict and betrayal/hook",
  "posterQuery": "2-3 simple visual keywords for Pixabay photo search (e.g. glamorous woman luxury night)",
  "totalEpisodes": 15,
  "characters": [
    { "name": "Protagonist Name", "role": "female lead", "voice": "female" },
    { "name": "Counterpart Name", "role": "male lead", "voice": "male" }
  ],
  "storyArc": "Short outline of the 15-episode plot twists and ending"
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
