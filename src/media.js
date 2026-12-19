import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { GEMINI_API_KEY, PIXABAY_API_KEY, resolveBinary } from "./config.js";

const EDGE_VOICE_CANDIDATES = {
  narrator: ["en-US-AndrewMultilingualNeural", "en-US-GuyNeural"],
  female: ["en-US-AriaNeural", "en-US-JennyNeural"],
  male: ["en-US-ChristopherNeural", "en-US-EricNeural"]
};

const GEMINI_VOICE_MAP = {
  narrator: { voice: "Charon", style: "dramatic tense cinematic storyteller" },
  female: { voice: "Kore", style: "emotional expressive short-drama acting" },
  male: { voice: "Orus", style: "firm intense dramatic acting" }
};

const FALLBACK_QUERIES = [
  "rain window night",
  "city traffic night",
  "dark corridor dramatic",
  "luxury car night",
  "stormy ocean night",
  "candle light dark",
  "city skyline night"
];

export function getAudioDurationSec(ffprobePath, audioPath) {
  const out = execFileSync(
    ffprobePath,
    [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      audioPath
    ],
    { encoding: "utf8" }
  );
  const parsed = parseFloat(out.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3.5;
}

function parseMetadataWords(metadataFilePath) {
  if (!metadataFilePath || !fs.existsSync(metadataFilePath)) return [];
  try {
    const rawMeta = JSON.parse(fs.readFileSync(metadataFilePath, "utf8"));
    const list = Array.isArray(rawMeta) ? rawMeta : rawMeta?.Metadata || [];
    return list
      .filter((item) => item?.Type === "WordBoundary" && item?.Data?.text?.Text)
      .map((item) => ({
        text: item.Data.text.Text,
        offsetSec: (item.Data.Offset || 0) / 10_000_000,
        durationSec: Math.max(0.12, (item.Data.Duration || 2_000_000) / 10_000_000)
      }));
  } catch {
    return [];
  }
}

function isValidAudioFile(ffprobePath, filePath, minBytes = 2500) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  if (fs.statSync(filePath).size < minBytes) return false;
  try {
    const dur = getAudioDurationSec(ffprobePath, filePath);
    return dur >= 0.4;
  } catch {
    return false;
  }
}

async function synthesizeGeminiTts(speaker, text, sceneDir, sceneIndex, ffprobePath) {
  if (!GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is missing for neural TTS fallback");
  }
  const cleanText = text.replace(/[<>&]/g, " ").replace(/[\r\n]+/g, " ").trim();
  const profile = GEMINI_VOICE_MAP[speaker] || GEMINI_VOICE_MAP.narrator;
  const models = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
  const wavPath = path.join(sceneDir, "audio_gemini.wav");
  let lastErr = null;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
          method: "POST",
          headers: {
            "x-goog-api-key": GEMINI_API_KEY,
            "Content-Type": "application/json"
          },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            model,
            input: [{
              type: "user_input",
              content: [{
                type: "text",
                text: cleanText,
                annotations: [{ type: "speech_metadata", style: profile.style }]
              }]
            }],
            response_format: { type: "audio" },
            generation_config: { speech_config: [{ voice: profile.voice }] }
          })
        });

        if (!res.ok) {
          const errBody = await res.text();
          lastErr = new Error(`${model} HTTP ${res.status}: ${errBody.slice(0, 200)}`);
          if ((res.status === 429 || res.status === 503) && attempt < 2) {
            await new Promise((r) => setTimeout(r, 3000));
            continue;
          }
          break;
        }

        const data = await res.json();
        const outputs = data.outputs || data.steps?.flatMap((s) => s.content || []) || [];
        const audioPart = outputs.find((p) => p?.type === "audio" && p?.data);
        if (!audioPart?.data) {
          lastErr = new Error(`${model} returned no audio payload`);
          break;
        }

        const buf = Buffer.from(audioPart.data, "base64");
        fs.writeFileSync(wavPath, buf);
        if (!isValidAudioFile(ffprobePath, wavPath, 4000)) {
          lastErr = new Error(`${model} produced invalid or empty audio (${buf.length} bytes)`);
          try { fs.unlinkSync(wavPath); } catch {}
          continue;
        }

        console.log(`  🎙️ Gemini neural TTS (${model} / ${profile.voice}) ready for scene ${sceneIndex + 1}`);
        return { audioFilePath: wavPath, words: [] };
      } catch (err) {
        lastErr = err;
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    }
  }

  throw lastErr || new Error(`Gemini TTS failed for scene ${sceneIndex + 1}`);
}

export async function synthesizeSceneSpeech(speaker, text, workDir, sceneIndex) {
  const ffprobePath = resolveBinary("ffprobe");
  const voiceCandidates = EDGE_VOICE_CANDIDATES[speaker] || EDGE_VOICE_CANDIDATES.narrator;
  const sceneDir = path.join(workDir, `tts_${sceneIndex}`);
  fs.mkdirSync(sceneDir, { recursive: true });

  const cachedMp3 = path.join(sceneDir, "audio.mp3");
  const cachedMeta = path.join(sceneDir, "metadata.json");
  if (isValidAudioFile(ffprobePath, cachedMp3)) {
    return { audioFilePath: cachedMp3, words: parseMetadataWords(cachedMeta) };
  }

  const cachedWav = path.join(sceneDir, "audio_gemini.wav");
  if (isValidAudioFile(ffprobePath, cachedWav, 4000)) {
    return { audioFilePath: cachedWav, words: [] };
  }

  const cleanText = text.replace(/[<>&]/g, " ").trim();
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const voiceName = voiceCandidates[attempt <= 4 ? 0 : (attempt - 1) % voiceCandidates.length];
    const tts = new MsEdgeTTS({ connectionTimeoutMs: 15000, synthesisTimeoutMs: 30000 });
    try {
      await tts.setMetadata(voiceName, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3, {
        wordBoundaryEnabled: true
      });
      const { audioFilePath, metadataFilePath } = await tts.toFile(sceneDir, cleanText);
      tts.close();
      if (!isValidAudioFile(ffprobePath, audioFilePath)) {
        try { fs.unlinkSync(audioFilePath); } catch {}
        throw new Error("Edge TTS produced corrupt or too-short audio");
      }
      return { audioFilePath, words: parseMetadataWords(metadataFilePath) };
    } catch (err) {
      try { tts.close(); } catch {}
      console.warn(`  ⚠️ Edge TTS retry ${attempt}/${maxAttempts} (${voiceName}) for scene ${sceneIndex + 1}: ${err?.message || err}`);
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }

  console.warn(`  🔊 Switching to Gemini Neural TTS fallback for scene ${sceneIndex + 1} (no robotic espeak fallback)`);
  return synthesizeGeminiTts(speaker, text, sceneDir, sceneIndex, ffprobePath);
}

async function queryPixabayVideos(query) {
  const url = new URL("https://pixabay.com/api/videos/");
  url.searchParams.set("key", PIXABAY_API_KEY);
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", "12");
  url.searchParams.set("safesearch", "true");

  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data?.hits) ? data.hits : [];
}

function pickBestVideoStream(hit) {
  const videos = hit?.videos || {};
  // Prefer small (~960px, 1-5MB) then medium (<15MB) for fast reliable streaming & rendering
  const ordered = [videos.small, videos.medium, videos.tiny, videos.large].filter(
    (v) => v && v.url && v.width > 0
  );
  const vertical = ordered.find((v) => v.height >= v.width && (!v.size || v.size < 18_000_000));
  const bounded = ordered.find((v) => !v.size || v.size < 18_000_000);
  return vertical || bounded || ordered[0] || null;
}

export async function downloadClipForScene(query, usedVideoIds, workDir, sceneIndex) {
  const outPath = path.join(workDir, `clip_${sceneIndex}.mp4`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 50_000) {
    return outPath;
  }

  const queriesToTry = [
    query,
    query.split(/\s+/).slice(0, 2).join(" "),
    FALLBACK_QUERIES[sceneIndex % FALLBACK_QUERIES.length]
  ].filter(Boolean);

  for (const q of queriesToTry) {
    let hits = [];
    try {
      hits = await queryPixabayVideos(q);
    } catch {
      continue;
    }
    for (const hit of hits) {
      if (usedVideoIds.has(hit.id)) continue;
      const stream = pickBestVideoStream(hit);
      if (!stream?.url) continue;

      try {
        const videoRes = await fetch(stream.url, { signal: AbortSignal.timeout(30000) });
        if (!videoRes.ok) continue;
        const buf = Buffer.from(await videoRes.arrayBuffer());
        if (buf.length < 25_000) continue;

        fs.writeFileSync(outPath, buf);
        usedVideoIds.add(hit.id);
        return outPath;
      } catch {
        continue;
      }
    }
  }
  throw new Error(`No suitable Pixabay video found for query "${query}"`);
}

export async function fetchSeriesPoster(query, outPath) {
  const queries = [query, "dramatic couple city night", "luxury mansion night"];
  for (const q of queries) {
    const url = new URL("https://pixabay.com/api/");
    url.searchParams.set("key", PIXABAY_API_KEY);
    url.searchParams.set("q", q);
    url.searchParams.set("image_type", "photo");
    url.searchParams.set("orientation", "vertical");
    url.searchParams.set("per_page", "8");
    url.searchParams.set("safesearch", "true");

    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const data = await res.json();
      const hit = data?.hits?.[0];
      const imgUrl = hit?.largeImageURL || hit?.webformatURL;
      if (!imgUrl) continue;

      const imgRes = await fetch(imgUrl, { signal: AbortSignal.timeout(20000) });
      if (!imgRes.ok) continue;
      fs.writeFileSync(outPath, Buffer.from(await imgRes.arrayBuffer()));
      return outPath;
    } catch {
      continue;
    }
  }
  return null;
}

export function gradeCinematicArtwork(rawImagePath, outPosterPath, outBannerPath) {
  const ffmpeg = resolveBinary("ffmpeg");
  // Luxury 2:3 vertical poster (800x1200) with moody dramatic grading & vignette
  execFileSync(
    ffmpeg,
    [
      "-y",
      "-i", rawImagePath,
      "-vf", "scale=800:1200:force_original_aspect_ratio=increase,crop=800:1200,eq=contrast=1.12:brightness=-0.03:saturation=1.08,colorbalance=rs=0.04:gs=0.01:bs=-0.03:rh=0.05:gh=0.02:bh=-0.04,vignette=PI/4",
      "-q:v", "2",
      outPosterPath
    ],
    { stdio: "pipe" }
  );

  // Luxury 16:9 hero banner (1280x720) with focal framing & cinematic vignette
  execFileSync(
    ffmpeg,
    [
      "-y",
      "-i", rawImagePath,
      "-vf", "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720:(in_w-1280)/2:(in_h-720)/3,eq=contrast=1.12:brightness=-0.04:saturation=1.06,colorbalance=rs=0.04:gs=0.01:bs=-0.03,vignette=PI/4",
      "-q:v", "2",
      outBannerPath
    ],
    { stdio: "pipe" }
  );

  return { posterPath: outPosterPath, bannerPath: outBannerPath };
}

export function extractEpisodeThumbnail(mp4Path, outThumbPath) {
  const ffmpeg = resolveBinary("ffmpeg");
  execFileSync(
    ffmpeg,
    [
      "-y",
      "-ss", "3",
      "-i", mp4Path,
      "-vframes", "1",
      "-vf", "scale=480:854:force_original_aspect_ratio=increase,crop=480:854",
      "-q:v", "3",
      outThumbPath
    ],
    { stdio: "pipe" }
  );
  return fs.existsSync(outThumbPath) ? outThumbPath : null;
}

function formatAssTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.min(99, Math.floor((rem - whole) * 100));
  return `${h}:${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function escapeAssText(text) {
  return text.replace(/\\/g, "").replace(/\{/g, "(").replace(/\}/g, ")").replace(/\r?\n/g, " ");
}

export function buildAssSubtitles({ seriesTitle, episodeNumber, hookBanner, timelineSegments, totalDurationSec, outPath }) {
  const header = `[Script Info]
Title: ${escapeAssText(seriesTitle)} - Ep ${episodeNumber}
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 1
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,Arial,34,&H006BD8FF,&H000000FF,&H00080814,&HAA000000,-1,0,0,0,100,100,0.5,0,3,3,2,8,40,40,92,1
Style: Caption,Arial,44,&H00FFFFFF,&H006BD8FF,&H00000000,&H99000000,-1,0,0,0,100,100,0,0,1,4,2,2,55,55,270,1
Style: Speaker,Arial,24,&H0090E0FF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,2,1,2,55,55,345,1
Style: Outro,Arial,40,&H006BD8FF,&H000000FF,&H00000000,&HCC000000,-1,0,0,0,100,100,1,0,3,4,2,5,40,40,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = [];
  const safeHook = escapeAssText(hookBanner || `${seriesTitle.toUpperCase()} • EP.${episodeNumber}`);
  lines.push(`Dialogue: 1,${formatAssTime(0.1)},${formatAssTime(Math.min(4.2, totalDurationSec))},Hook,,0,0,0,,EP.${episodeNumber} • ${safeHook}`);

  for (const seg of timelineSegments) {
    const startBase = seg.startSec;
    const segDur = seg.durationSec;

    if (seg.speaker && seg.speaker !== "narrator") {
      const label = seg.speaker === "female" ? "SHE" : "HE";
      lines.push(`Dialogue: 1,${formatAssTime(startBase)},${formatAssTime(startBase + segDur - 0.05)},Speaker,,0,0,0,,[${label}]`);
    }

    if (seg.words && seg.words.length >= 2) {
      const chunkSize = 3;
      for (let i = 0; i < seg.words.length; i += chunkSize) {
        const chunk = seg.words.slice(i, i + chunkSize);
        const cStart = startBase + chunk[0].offsetSec;
        const nextWord = seg.words[i + chunkSize];
        const cEnd = nextWord
          ? startBase + nextWord.offsetSec
          : startBase + segDur - 0.05;
        if (cEnd <= cStart) continue;
        const captionText = escapeAssText(chunk.map((w) => w.text).join(" ").toUpperCase());
        lines.push(`Dialogue: 2,${formatAssTime(cStart)},${formatAssTime(cEnd)},Caption,,0,0,0,,${captionText}`);
      }
    } else {
      const rawWords = seg.text.trim().split(/\s+/);
      const chunkSize = 4;
      const chunks = [];
      for (let i = 0; i < rawWords.length; i += chunkSize) {
        chunks.push(rawWords.slice(i, i + chunkSize).join(" "));
      }
      const perChunk = segDur / Math.max(1, chunks.length);
      chunks.forEach((chunkStr, idx) => {
        const cStart = startBase + idx * perChunk;
        const cEnd = startBase + (idx + 1) * perChunk - 0.04;
        lines.push(`Dialogue: 2,${formatAssTime(cStart)},${formatAssTime(cEnd)},Caption,,0,0,0,,${escapeAssText(chunkStr.toUpperCase())}`);
      });
    }
  }

  const outroStart = Math.max(0, totalDurationSec - 1.8);
  lines.push(`Dialogue: 3,${formatAssTime(outroStart)},${formatAssTime(totalDurationSec)},Outro,,0,0,0,,TO BE CONTINUED IN EP.${episodeNumber + 1}...`);

  fs.writeFileSync(outPath, header + lines.join("\n") + "\n", "utf8");
  return outPath;
}
