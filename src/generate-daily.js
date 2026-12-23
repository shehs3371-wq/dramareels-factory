import fs from "fs";
import path from "path";
import {
  cloudinary,
  DAILY_EPISODE_COUNT,
  DATA_DIR,
  OUTPUT_DIR,
  TEMP_DIR,
  resolveBinary
} from "./config.js";
import { loadCloudState, saveCloudStateAndCatalog } from "./firebase-store.js";
import { generateNewSeriesConcept, generateNextEpisode } from "./gemini.js";
import {
  buildAssSubtitles,
  downloadClipForScene,
  extractEpisodeThumbnail,
  fetchSeriesPoster,
  getAudioDurationSec,
  gradeCinematicArtwork,
  synthesizeSceneSpeech
} from "./media.js";
import { renderEpisodeMp4 } from "./render.js";

const STATE_PATH = path.join(DATA_DIR, "state.json");
const CATALOG_PATH = path.join(DATA_DIR, "catalog.json");
const STORY_TITLES_PATH = path.join(DATA_DIR, "story-titles.json");

function loadLocalState() {
  if (fs.existsSync(STATE_PATH)) {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  }
  return {
    activeSeriesId: null,
    seriesList: [],
    usedTitleIds: [],
    usedPosterIds: [],
    usedVideoIds: []
  };
}

function saveLocalState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
}

function pickNextPlannedStory(state) {
  if (!fs.existsSync(STORY_TITLES_PATH)) return null;
  try {
    const bank = JSON.parse(fs.readFileSync(STORY_TITLES_PATH, "utf8"));
    if (!Array.isArray(bank) || bank.length === 0) return null;
    const usedIds = new Set(Array.isArray(state.usedTitleIds) ? state.usedTitleIds : []);
    const usedTitleSet = new Set(
      (state.seriesList || []).map((s) => String(s.title || "").trim().toLowerCase())
    );
    return (
      bank.find(
        (item) =>
          item?.title &&
          !usedIds.has(item.id) &&
          !usedTitleSet.has(String(item.title).trim().toLowerCase())
      ) || null
    );
  } catch (err) {
    console.warn("  ⚠️ Could not read story-titles.json:", err?.message || err);
    return null;
  }
}

function buildPublicCatalog(state) {
  return {
    updatedAt: new Date().toISOString(),
    totalSeries: state.seriesList.length,
    totalEpisodes: state.seriesList.reduce((acc, s) => acc + s.episodes.length, 0),
    series: state.seriesList.map((s) => ({
      id: s.id,
      title: s.title,
      category: s.category,
      synopsis: s.synopsis,
      posterUrl: s.posterUrl,
      bannerUrl: s.bannerUrl || s.posterUrl,
      logoUrl: s.logoUrl || "",
      totalEpisodes: s.totalEpisodes,
      views: s.views || 0,
      episodes: s.episodes
    }))
  };
}

async function uploadToCloudinary(filePath, options) {
  return cloudinary.uploader.upload(filePath, options);
}

async function syncCatalogToCloudinary(catalog) {
  fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog, null, 2), "utf8");
  const uploaded = await uploadToCloudinary(CATALOG_PATH, {
    resource_type: "raw",
    public_id: "dramareels/catalog.json",
    overwrite: true,
    invalidate: true
  });
  return uploaded.secure_url;
}

async function ensureActiveSeries(state) {
  let active = state.seriesList.find((s) => s.id === state.activeSeriesId);
  if (active && active.episodes.length < active.totalEpisodes) {
    return active;
  }

  console.log("✨ Generating a brand new English Short Drama series via Gemini...");
  const existingTitles = state.seriesList.map((s) => s.title);
  const plannedStory = pickNextPlannedStory(state);
  if (plannedStory) {
    console.log(`📚 Selected title #${plannedStory.id} from 2,100+ story bank: "${plannedStory.title}" (${plannedStory.category})`);
  }
  const concept = await generateNewSeriesConcept(existingTitles, plannedStory);

  const seriesNum = state.seriesList.length + 1;
  const seriesId = `series_${String(seriesNum).padStart(3, "0")}`;

  if (!Array.isArray(state.usedPosterIds)) state.usedPosterIds = [];
  if (!Array.isArray(state.usedTitleIds)) state.usedTitleIds = [];
  if (plannedStory?.id && !state.usedTitleIds.includes(plannedStory.id)) {
    state.usedTitleIds.push(plannedStory.id);
  }

  const usedPosterSet = new Set(state.usedPosterIds.map(String));
  let posterUrl = "";
  let bannerUrl = "";
  let logoUrl = "";
  const rawPoster = path.join(TEMP_DIR, `${seriesId}_raw.jpg`);
  const gradedPoster = path.join(TEMP_DIR, `${seriesId}_poster.jpg`);
  const gradedBanner = path.join(TEMP_DIR, `${seriesId}_banner.jpg`);
  const gradedLogo = path.join(TEMP_DIR, `${seriesId}_logo.jpg`);

  const posterQuery = plannedStory?.posterQuery || concept.posterQuery || concept.title;
  const fetched = await fetchSeriesPoster(posterQuery, rawPoster, usedPosterSet, seriesNum);
  if (fetched?.filePath && fs.existsSync(fetched.filePath)) {
    if (fetched.photoId && !state.usedPosterIds.includes(String(fetched.photoId))) {
      state.usedPosterIds.push(String(fetched.photoId));
    }

    let uploadPosterPath = fetched.filePath;
    try {
      const art = gradeCinematicArtwork({
        rawImagePath: fetched.filePath,
        title: concept.title,
        category: concept.category || "Drama",
        seriesNumber: seriesNum,
        outPosterPath: gradedPoster,
        outBannerPath: gradedBanner,
        outLogoPath: gradedLogo
      });
      uploadPosterPath = art.posterPath;
      console.log(`  🎨 Created branded poster + custom story logo (${art.themeName}) [Pixabay photo #${fetched.photoId}]`);
    } catch (err) {
      console.warn("  ⚠️ Poster/logo rendering failed, using raw image:", err?.message || err);
    }

    const upPoster = await uploadToCloudinary(uploadPosterPath, {
      resource_type: "image",
      public_id: `dramareels/posters/${seriesId}`,
      overwrite: true
    });
    posterUrl = upPoster.secure_url;

    if (fs.existsSync(gradedBanner)) {
      const upBanner = await uploadToCloudinary(gradedBanner, {
        resource_type: "image",
        public_id: `dramareels/banners/${seriesId}`,
        overwrite: true
      });
      bannerUrl = upBanner.secure_url;
    } else {
      bannerUrl = posterUrl;
    }

    if (fs.existsSync(gradedLogo)) {
      const upLogo = await uploadToCloudinary(gradedLogo, {
        resource_type: "image",
        public_id: `dramareels/logos/${seriesId}`,
        overwrite: true
      });
      logoUrl = upLogo.secure_url;
    }

    for (const f of [rawPoster, gradedPoster, gradedBanner, gradedLogo]) {
      try { fs.unlinkSync(f); } catch {}
    }
  }

  active = {
    id: seriesId,
    title: concept.title,
    category: concept.category || "Drama",
    synopsis: concept.synopsis,
    posterUrl,
    bannerUrl: bannerUrl || posterUrl,
    logoUrl,
    posterPhotoId: fetched?.photoId || "",
    totalEpisodes: Math.min(20, Math.max(10, concept.totalEpisodes || 15)),
    characters: concept.characters || [],
    storyArc: concept.storyArc || "",
    lastSummary: "",
    views: 0,
    episodes: []
  };

  state.seriesList.unshift(active);
  state.activeSeriesId = seriesId;
  saveLocalState(state);
  console.log(`🎬 New Series Created: "${active.title}" (${active.category}, ${active.totalEpisodes} eps)`);
  return active;
}

async function produceSingleEpisode(state) {
  const ffprobePath = resolveBinary("ffprobe");
  const series = await ensureActiveSeries(state);
  const episodeNumber = series.episodes.length + 1;
  const epId = `ep_${series.id}_${String(episodeNumber).padStart(2, "0")}`;

  console.log(`\n📝 Writing script for "${series.title}" — Episode ${episodeNumber}/${series.totalEpisodes}...`);
  const script = await generateNextEpisode(series, episodeNumber);

  const workDir = path.join(TEMP_DIR, epId);
  fs.mkdirSync(workDir, { recursive: true });

  if (!Array.isArray(state.usedVideoIds)) state.usedVideoIds = [];
  const usedVideoIds = new Set(state.usedVideoIds.map(String));
  const rotationSeed = state.seriesList.length * 17 + episodeNumber;
  const timelineSegments = [];
  let cursorSec = 0;

  const scenes = Array.isArray(script.scenes) ? script.scenes.slice(0, 10) : [];
  if (scenes.length === 0) {
    throw new Error("Gemini returned 0 scenes for episode");
  }

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    console.log(`  🎙️ Scene ${i + 1}/${scenes.length} [${scene.speaker}]: "${scene.line.slice(0, 48)}..."`);

    const [{ audioFilePath, words }, clipPath] = await Promise.all([
      synthesizeSceneSpeech(scene.speaker, scene.line, workDir, i),
      downloadClipForScene(scene.videoQuery || "dramatic city night", usedVideoIds, workDir, i, rotationSeed)
    ]);

    const speechDur = getAudioDurationSec(ffprobePath, audioFilePath);
    const sceneDur = speechDur + 0.18;

    timelineSegments.push({
      startSec: cursorSec,
      durationSec: sceneDur,
      speaker: scene.speaker,
      text: scene.line,
      words,
      audioPath: audioFilePath,
      clipPath
    });
    cursorSec += sceneDur;
  }

  const assPath = path.join(workDir, "captions.ass");
  buildAssSubtitles({
    seriesTitle: series.title,
    episodeNumber,
    hookBanner: script.hookBanner || series.title,
    timelineSegments,
    totalDurationSec: cursorSec,
    outPath: assPath
  });

  const outMp4 = path.join(OUTPUT_DIR, `${epId}.mp4`);
  console.log(`  🎞️ Rendering 9:16 Reels MP4 with FFmpeg (${cursorSec.toFixed(1)}s)...`);
  renderEpisodeMp4({
    timelineSegments,
    assPath,
    mood: script.mood || "suspense",
    workDir,
    outVideoPath: outMp4
  });

  const sizeMb = (fs.statSync(outMp4).size / (1024 * 1024)).toFixed(2);
  console.log(`  ☁️ Uploading ${epId}.mp4 (${sizeMb} MB) to Cloudinary...`);
  const uploadedVideo = await uploadToCloudinary(outMp4, {
    resource_type: "video",
    public_id: `dramareels/videos/${epId}`,
    overwrite: true
  });

  let thumbnailUrl = series.posterUrl;
  try {
    const thumbPath = path.join(workDir, `${epId}_thumb.jpg`);
    if (extractEpisodeThumbnail(outMp4, thumbPath)) {
      const upThumb = await uploadToCloudinary(thumbPath, {
        resource_type: "image",
        public_id: `dramareels/thumbs/${epId}`,
        overwrite: true
      });
      thumbnailUrl = upThumb.secure_url;
    }
  } catch (err) {
    console.warn("  ⚠️ Thumbnail extract skipped:", err?.message || err);
  }

  const episodeRecord = {
    id: epId,
    seriesId: series.id,
    seriesTitle: series.title,
    category: series.category,
    posterUrl: series.posterUrl,
    thumbnailUrl,
    episodeNumber,
    title: script.episodeTitle || `Episode ${episodeNumber}`,
    hookBanner: script.hookBanner || "",
    durationSec: Math.round(cursorSec),
    videoUrl: uploadedVideo.secure_url,
    likes: 0,
    createdAt: new Date().toISOString()
  };

  series.episodes.push(episodeRecord);
  series.lastSummary = script.episodeSummary || series.lastSummary;
  state.usedVideoIds = Array.from(usedVideoIds).slice(-400);
  saveLocalState(state);

  try {
    fs.rmSync(workDir, { recursive: true, force: true });
  } catch {}

  console.log(`  ✅ Published: "${episodeRecord.title}" -> ${episodeRecord.videoUrl}`);
  return { series, episodeRecord, outMp4 };
}

async function main() {
  const countArg = process.argv.find((a) => a.startsWith("--count="));
  const targetCount = countArg ? parseInt(countArg.split("=")[1], 10) : (DAILY_EPISODE_COUNT || 1);

  console.log(`🚀 DramaReels AI Factory started — Target: ${targetCount} episode(s)`);
  const localState = loadLocalState();
  const state = await loadCloudState(localState);
  let produced = 0;

  for (let i = 0; i < targetCount; i++) {
    try {
      const { series, episodeRecord } = await produceSingleEpisode(state);
      produced++;

      const catalog = buildPublicCatalog(state);
      const savedFirestore = await saveCloudStateAndCatalog(state, catalog, series, episodeRecord);
      const catalogUrl = await syncCatalogToCloudinary(catalog);

      console.log(`  🔥 Firestore synced: ${savedFirestore ? "YES" : "NO"} | Cloudinary catalog: ${catalogUrl}`);
    } catch (err) {
      console.error(`❌ Error producing episode #${i + 1}:`, err?.message || err);
    }
  }

  console.log(`\n🎉 Done! Successfully produced & published ${produced}/${targetCount} episode(s).`);
  if (produced === 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Fatal Factory Error:", err);
  process.exit(1);
});
