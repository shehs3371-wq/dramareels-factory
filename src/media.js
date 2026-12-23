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
  "city skyline night",
  "paris street evening",
  "hotel lobby lights",
  "neon rain reflection",
  "empty road midnight",
  "fireplace dark room",
  "manhattan bridge twilight",
  "moonlight clouds dramatic",
  "champagne glass dark",
  "foggy forest night",
  "skyscraper window view",
  "ocean waves sunset",
  "vintage hallway shadow",
  "autumn street rain",
  "ballroom chandelier light",
  "airport terminal night",
  "rooftop skyline dusk",
  "snow falling streetlight",
  "train window night",
  "coffee steam dark",
  "clock shadow vintage",
  "marble staircase hall",
  "harbor lights night",
  "red curtain theater",
  "palace garden evening",
  "bridge lights river",
  "silhouette sunset cliff",
  "dramatic clouds storm",
  "piano keys dark",
  "elevator mirror light"
];

const FALLBACK_POSTER_QUERIES = [
  "dramatic woman evening gown",
  "couple rain umbrella night",
  "luxury mansion night lights",
  "man black tuxedo shadow",
  "romantic couple city dusk",
  "glamorous portrait dark background",
  "palace chandelier interior",
  "paris street rain twilight",
  "woman red dress portrait",
  "couple silhouette window light",
  "vintage castle fog night",
  "modern penthouse skyline night",
  "fashion portrait moody light",
  "wedding bride veil dramatic",
  "luxury car city rain",
  "ocean cliff sunset silhouette",
  "opera house golden hall",
  "masquerade mask gold dark",
  "rainy cafe window bokeh",
  "dark library vintage aesthetic",
  "couple dancing evening lights",
  "diamond jewelry dark velvet",
  "winter city coat portrait",
  "italian villa evening garden",
  "rooftop terrace night skyline",
  "staircase mansion dramatic",
  "candlelight wine glass night",
  "autumn avenue twilight couple",
  "theater spotlight silhouette",
  "venice canal night lights"
];

const STORY_LOGO_THEMES = [
  { name: "Champagne Gold", accent: "0xE8C87A", accentSoft: "0xF7E4B2", bg: "0x12101A", tint: "rs=0.04:gs=0.01:bs=-0.03:rh=0.05:gh=0.02:bh=-0.03" },
  { name: "Crimson Velvet", accent: "0xE56B8A", accentSoft: "0xFFD0DC", bg: "0x190D14", tint: "rs=0.05:gs=-0.02:bs=0.01:rh=0.05:gh=-0.01:bh=0.02" },
  { name: "Ice Platinum", accent: "0xB8D0F5", accentSoft: "0xEBF3FF", bg: "0x0D121D", tint: "rs=-0.03:gs=0.01:bs=0.05:rh=-0.02:gh=0.02:bh=0.05" },
  { name: "Royal Amber", accent: "0xF0AE5B", accentSoft: "0xFFE2B8", bg: "0x18110B", tint: "rs=0.05:gs=0.02:bs=-0.04:rh=0.06:gh=0.03:bh=-0.04" },
  { name: "Emerald Luxe", accent: "0x7AD9B0", accentSoft: "0xD1F7E6", bg: "0x0C1714", tint: "rs=-0.03:gs=0.04:bs=0.01:rh=-0.02:gh=0.04:bh=0.02" },
  { name: "Rose Gold", accent: "0xE8A5B8", accentSoft: "0xFBE0E8", bg: "0x170F16", tint: "rs=0.04:gs=-0.01:bs=0.02:rh=0.05:gh=0.01:bh=0.02" },
  { name: "Silver Noir", accent: "0xD5D8E2", accentSoft: "0xF5F6FA", bg: "0x101116", tint: "rs=0.0:gs=0.0:bs=0.02:rh=0.01:gh=0.01:bh=0.03" },
  { name: "Copper Dusk", accent: "0xE6956E", accentSoft: "0xFADAC9", bg: "0x19100D", tint: "rs=0.06:gs=0.01:bs=-0.03:rh=0.05:gh=0.01:bh=-0.02" }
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

async function queryPixabayVideos(query, page = 1) {
  const url = new URL("https://pixabay.com/api/videos/");
  url.searchParams.set("key", PIXABAY_API_KEY);
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", "25");
  url.searchParams.set("page", String(page));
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

export async function downloadClipForScene(query, usedVideoIds, workDir, sceneIndex, rotationSeed = 0) {
  const outPath = path.join(workDir, `clip_${sceneIndex}.mp4`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 50_000) {
    return outPath;
  }

  const fb1 = FALLBACK_QUERIES[(sceneIndex + rotationSeed * 5) % FALLBACK_QUERIES.length];
  const fb2 = FALLBACK_QUERIES[(sceneIndex + rotationSeed * 5 + 11) % FALLBACK_QUERIES.length];
  const queriesToTry = [
    query,
    query.split(/\s+/).slice(0, 2).join(" "),
    fb1,
    fb2
  ].filter(Boolean);

  for (const q of queriesToTry) {
    for (let page = 1; page <= 2; page++) {
      let hits = [];
      try {
        hits = await queryPixabayVideos(q, page);
      } catch {
        break;
      }
      if (hits.length === 0) break;

      // Rotate start index so consecutive episodes don't always hammer hits[0]
      const offset = hits.length > 1 ? (rotationSeed + sceneIndex) % hits.length : 0;
      const rotated = [...hits.slice(offset), ...hits.slice(0, offset)];

      for (const hit of rotated) {
        const idStr = String(hit.id);
        if (usedVideoIds.has(idStr) || usedVideoIds.has(hit.id)) continue;
        const stream = pickBestVideoStream(hit);
        if (!stream?.url) continue;

        try {
          const videoRes = await fetch(stream.url, { signal: AbortSignal.timeout(30000) });
          if (!videoRes.ok) continue;
          const buf = Buffer.from(await videoRes.arrayBuffer());
          if (buf.length < 25_000) continue;

          fs.writeFileSync(outPath, buf);
          usedVideoIds.add(idStr);
          return outPath;
        } catch {
          continue;
        }
      }
    }
  }
  throw new Error(`No suitable Pixabay video found for query "${query}"`);
}

export async function fetchSeriesPoster(query, outPath, usedPosterIds = new Set(), seriesNumber = 1) {
  const startIdx = Math.max(0, (seriesNumber - 1) * 3) % FALLBACK_POSTER_QUERIES.length;
  const fallbackPool = [
    ...FALLBACK_POSTER_QUERIES.slice(startIdx),
    ...FALLBACK_POSTER_QUERIES.slice(0, startIdx)
  ];
  const queries = [query, ...fallbackPool.slice(0, 8)].filter(Boolean);

  for (const q of queries) {
    for (let page = 1; page <= 3; page++) {
      const url = new URL("https://pixabay.com/api/");
      url.searchParams.set("key", PIXABAY_API_KEY);
      url.searchParams.set("q", q);
      url.searchParams.set("image_type", "photo");
      url.searchParams.set("orientation", "vertical");
      url.searchParams.set("per_page", "30");
      url.searchParams.set("page", String(page));
      url.searchParams.set("safesearch", "true");

      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!res.ok) break;
        const data = await res.json();
        const hits = Array.isArray(data?.hits) ? data.hits : [];
        if (hits.length === 0) break;

        // Pick a never-used photo ID, offset by seriesNumber for visual diversity
        const offset = hits.length > 1 ? (seriesNumber * 3) % hits.length : 0;
        const rotated = [...hits.slice(offset), ...hits.slice(0, offset)];

        for (const hit of rotated) {
          const photoId = String(hit.id);
          if (usedPosterIds.has(photoId) || usedPosterIds.has(hit.id)) continue;
          const imgUrl = hit?.largeImageURL || hit?.webformatURL;
          if (!imgUrl) continue;

          const imgRes = await fetch(imgUrl, { signal: AbortSignal.timeout(20000) });
          if (!imgRes.ok) continue;
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.length < 15_000) continue;

          fs.writeFileSync(outPath, buf);
          usedPosterIds.add(photoId);
          return { filePath: outPath, photoId };
        }
      } catch {
        continue;
      }
    }
  }
  return null;
}

function escapeFfmpegPath(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "$1\\:").replace(/'/g, "\\'");
}

function resolveFontFile(kind = "serif") {
  const candidates =
    process.platform === "win32"
      ? kind === "serif"
        ? ["C:/Windows/Fonts/georgiab.ttf", "C:/Windows/Fonts/timesbd.ttf", "C:/Windows/Fonts/arialbd.ttf"]
        : ["C:/Windows/Fonts/arialbd.ttf", "C:/Windows/Fonts/segoeuib.ttf", "C:/Windows/Fonts/calibri.ttf"]
      : kind === "serif"
        ? [
            "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
          ]
        : [
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
          ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function wrapTitleLines(title, maxCharsPerLine = 16) {
  const words = String(title || "DramaReels").trim().split(/\s+/);
  const lines = [];
  let current = "";
  for (const w of words) {
    if (!current) {
      current = w;
    } else if ((current + " " + w).length <= maxCharsPerLine) {
      current += " " + w;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

function computeMonogram(title) {
  const stopWords = new Set(["the", "a", "an", "of", "in", "at", "to", "for", "by", "on", "my", "our", "his", "her", "and", "s"]);
  const words = String(title || "DR")
    .replace(/['’]s\b/gi, "")
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const significant = words.filter((w) => !stopWords.has(w.toLowerCase()));
  const pool = significant.length >= 2 ? significant : words;
  if (pool.length >= 2) {
    return (pool[0][0] + pool[1][0]).toUpperCase();
  }
  return (pool[0] || "DR").slice(0, 2).toUpperCase();
}

export function gradeCinematicArtwork({
  rawImagePath,
  title,
  category,
  seriesNumber = 1,
  outPosterPath,
  outBannerPath,
  outLogoPath
}) {
  const ffmpeg = resolveBinary("ffmpeg");
  const theme = STORY_LOGO_THEMES[(Math.max(1, seriesNumber) - 1) % STORY_LOGO_THEMES.length];
  const serifFont = resolveFontFile("serif");
  const sansFont = resolveFontFile("sans");
  const workDir = path.dirname(outPosterPath);

  const titleLines = wrapTitleLines(title, 15);
  const titleTextFile = path.join(workDir, `poster_title_${seriesNumber}.txt`);
  const catTextFile = path.join(workDir, `poster_cat_${seriesNumber}.txt`);
  const brandTextFile = path.join(workDir, `poster_brand_${seriesNumber}.txt`);
  const monoTextFile = path.join(workDir, `logo_mono_${seriesNumber}.txt`);
  const logoTitleFile = path.join(workDir, `logo_title_${seriesNumber}.txt`);

  fs.writeFileSync(titleTextFile, titleLines.join("\n"), "utf8");
  fs.writeFileSync(catTextFile, String(category || "ORIGINAL DRAMA").toUpperCase(), "utf8");
  fs.writeFileSync(brandTextFile, "DRAMAREELS ORIGINAL", "utf8");
  fs.writeFileSync(monoTextFile, computeMonogram(title), "utf8");
  fs.writeFileSync(logoTitleFile, wrapTitleLines(title, 18).join("\n"), "utf8");

  const serifOpt = serifFont ? `fontfile='${escapeFfmpegPath(serifFont)}':` : "";
  const sansOpt = sansFont ? `fontfile='${escapeFfmpegPath(sansFont)}':` : "";
  const titleFontSize = titleLines.length >= 3 ? 52 : titleLines.length === 2 ? 60 : 66;
  const titleY = titleLines.length >= 3 ? 915 : titleLines.length === 2 ? 935 : 970;

  // 1. Branded 2:3 Vertical Movie Poster (800x1200) with unique graded tone + Story Title Logo
  const posterFilter = [
    "scale=800:1200:force_original_aspect_ratio=increase",
    "crop=800:1200",
    "eq=contrast=1.12:brightness=-0.04:saturation=1.06",
    `colorbalance=${theme.tint}`,
    "vignette=PI/4",
    // Smooth feathered 8-band dark fade over lower half (no visible hard seam)
    "drawbox=x=0:y=660:w=800:h=540:color=0x08080D@0.10:t=fill",
    "drawbox=x=0:y=720:w=800:h=480:color=0x08080D@0.12:t=fill",
    "drawbox=x=0:y=780:w=800:h=420:color=0x08080D@0.15:t=fill",
    "drawbox=x=0:y=840:w=800:h=360:color=0x08080D@0.20:t=fill",
    "drawbox=x=0:y=900:w=800:h=300:color=0x08080D@0.28:t=fill",
    "drawbox=x=0:y=960:w=800:h=240:color=0x08080D@0.38:t=fill",
    "drawbox=x=0:y=1030:w=800:h=170:color=0x08080D@0.50:t=fill",
    // Subtle luxury inset hairline frame
    `drawbox=x=26:y=26:w=748:h=1148:color=${theme.accent}@0.32:t=2`,
    // Accent horizontal divider bar above title logo
    `drawbox=x=320:y=872:w=160:h=3:color=${theme.accent}@0.92:t=fill`,
    // Uppercase category eyebrow
    `drawtext=${sansOpt}textfile='${escapeFfmpegPath(catTextFile)}':fontcolor=${theme.accent}:fontsize=20:x=(w-text_w)/2:y=838:shadowcolor=black@0.85:shadowx=0:shadowy=2`,
    // Custom multi-line Serif Story Title Logo
    `drawtext=${serifOpt}textfile='${escapeFfmpegPath(titleTextFile)}':fontcolor=${theme.accentSoft}:fontsize=${titleFontSize}:line_spacing=10:text_align=M+C:x=(w-text_w)/2:y=${titleY}:shadowcolor=black@0.95:shadowx=0:shadowy=4`,
    // Brand footer signature
    `drawtext=${sansOpt}textfile='${escapeFfmpegPath(brandTextFile)}':fontcolor=0xFFFFFF@0.65:fontsize=15:x=(w-text_w)/2:y=1142`
  ].join(",");

  execFileSync(
    ffmpeg,
    ["-y", "-i", rawImagePath, "-vf", posterFilter, "-q:v", "2", outPosterPath],
    { stdio: "pipe" }
  );

  // 2. Clean 16:9 Hero Banner (1280x720) — clean key art for the Android Hero Carousel
  execFileSync(
    ffmpeg,
    [
      "-y",
      "-i", rawImagePath,
      "-vf", `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720:(in_w-1280)/2:(in_h-720)/3,eq=contrast=1.12:brightness=-0.04:saturation=1.06,colorbalance=${theme.tint},vignette=PI/4`,
      "-q:v", "2",
      outBannerPath
    ],
    { stdio: "pipe" }
  );

  // 3. Dedicated Square Story Logo Emblem (512x512) unique to every story
  if (outLogoPath) {
    const logoFilter = [
      // Subtle atmospheric backdrop + dark tint + double luxury frame
      `drawbox=x=24:y=24:w=464:h=464:color=${theme.accent}@0.65:t=3`,
      `drawbox=x=38:y=38:w=436:h=436:color=${theme.accent}@0.25:t=1`,
      // Decorative divider bar under monogram
      `drawbox=x=186:y=276:w=140:h=3:color=${theme.accent}@0.90:t=fill`,
      // Large Story Monogram Initials
      `drawtext=${serifOpt}textfile='${escapeFfmpegPath(monoTextFile)}':fontcolor=${theme.accentSoft}:fontsize=148:x=(w-text_w)/2:y=92:shadowcolor=black@0.9:shadowx=0:shadowy=6`,
      // Story Title Logo below monogram
      `drawtext=${serifOpt}textfile='${escapeFfmpegPath(logoTitleFile)}':fontcolor=0xFAF7F0:fontsize=27:line_spacing=6:text_align=M+C:x=(w-text_w)/2:y=306:shadowcolor=black@0.85:shadowx=0:shadowy=2`,
      // Genre eyebrow at bottom
      `drawtext=${sansOpt}textfile='${escapeFfmpegPath(catTextFile)}':fontcolor=${theme.accent}@0.9:fontsize=14:x=(w-text_w)/2:y=428`
    ].join(",");

    execFileSync(
      ffmpeg,
      [
        "-y",
        "-f", "lavfi",
        "-i", `color=c=${theme.bg}:s=512x512:d=1`,
        "-vf", logoFilter,
        "-frames:v", "1",
        "-q:v", "2",
        outLogoPath
      ],
      { stdio: "pipe" }
    );
  }

  for (const tmp of [titleTextFile, catTextFile, brandTextFile, monoTextFile, logoTitleFile]) {
    try { fs.unlinkSync(tmp); } catch {}
  }

  return { posterPath: outPosterPath, bannerPath: outBannerPath, logoPath: outLogoPath, themeName: theme.name };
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
