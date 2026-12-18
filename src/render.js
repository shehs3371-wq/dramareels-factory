import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { MUSIC_DIR, resolveBinary } from "./config.js";

function findMusicTrack(mood) {
  if (!fs.existsSync(MUSIC_DIR)) return null;
  const files = fs.readdirSync(MUSIC_DIR).filter((f) => /\.(mp3|wav|m4a)$/i.test(f));
  if (files.length === 0) return null;
  const matched = files.find((f) => f.toLowerCase().includes((mood || "").toLowerCase()));
  return path.join(MUSIC_DIR, matched || files[0]);
}

function escapeFilterPath(filePath) {
  return filePath.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "$1\\:");
}

export function renderEpisodeMp4({ timelineSegments, assPath, mood, workDir, outVideoPath }) {
  const ffmpeg = resolveBinary("ffmpeg");
  const normalizedClips = [];
  const normalizedAudios = [];

  // 1. Scale/crop each scene clip to vertical 720x1280 @ 30fps matching exact spoken duration
  for (let i = 0; i < timelineSegments.length; i++) {
    const seg = timelineSegments[i];
    const normClip = path.join(workDir, `norm_clip_${i}.mp4`);
    const dur = seg.durationSec.toFixed(3);

    execFileSync(
      ffmpeg,
      [
        "-y",
        "-stream_loop", "-1",
        "-i", seg.clipPath,
        "-t", dur,
        "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30,eq=contrast=1.07:brightness=-0.03:saturation=0.92,vignette=PI/5,format=yuv420p",
        "-an",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "26",
        normClip
      ],
      { stdio: "pipe" }
    );
    normalizedClips.push(normClip);

    const normAudio = path.join(workDir, `norm_audio_${i}.wav`);
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i", seg.audioPath,
        "-af", `apad,atrim=0:${dur},aresample=44100`,
        "-c:a", "pcm_s16le",
        normAudio
      ],
      { stdio: "pipe" }
    );
    normalizedAudios.push(normAudio);
  }

  // 2. Concatenate normalized clips and audio tracks
  const videoListPath = path.join(workDir, "video_list.txt");
  fs.writeFileSync(
    videoListPath,
    normalizedClips.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n"),
    "utf8"
  );

  const audioListPath = path.join(workDir, "audio_list.txt");
  fs.writeFileSync(
    audioListPath,
    normalizedAudios.map((p) => `file '${p.replace(/\\/g, "/")}'`).join("\n"),
    "utf8"
  );

  const rawConcatVideo = path.join(workDir, "concat_video.mp4");
  execFileSync(
    ffmpeg,
    ["-y", "-f", "concat", "-safe", "0", "-i", videoListPath, "-c", "copy", rawConcatVideo],
    { stdio: "pipe" }
  );

  const rawConcatAudio = path.join(workDir, "concat_audio.wav");
  execFileSync(
    ffmpeg,
    ["-y", "-f", "concat", "-safe", "0", "-i", audioListPath, "-c", "copy", rawConcatAudio],
    { stdio: "pipe" }
  );

  const totalDur = timelineSegments.reduce((sum, s) => sum + s.durationSec, 0).toFixed(3);
  const musicPath = findMusicTrack(mood);
  const assEscaped = escapeFilterPath(assPath);

  // 3. Burn dynamic subtitles + mix dramatic underscore (compressed cleanly to ~3.5-5MB for fast Reels & 24/day quota)
  if (musicPath) {
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i", rawConcatVideo,
        "-i", rawConcatAudio,
        "-stream_loop", "-1",
        "-i", musicPath,
        "-filter_complex",
        `[0:v]subtitles='${assEscaped}'[v];[1:a]volume=1.35[voice];[2:a]volume=0.20,atrim=0:${totalDur}[bgm];[voice][bgm]amix=inputs=2:duration=first:dropout_transition=2[a]`,
        "-map", "[v]",
        "-map", "[a]",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "27",
        "-maxrate", "950k",
        "-bufsize", "1900k",
        "-movflags", "+faststart",
        "-c:a", "aac",
        "-b:a", "96k",
        "-shortest",
        outVideoPath
      ],
      { stdio: "pipe" }
    );
  } else {
    const synthFilter =
      `[0:v]subtitles='${assEscaped}'[v];` +
      `aevalsrc=0.04*sin(2*PI*110*t)+0.03*sin(2*PI*164.81*t)+0.025*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.25*t)):s=44100:d=${totalDur}[pad];` +
      `[pad]lowpass=f=420,afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(0.5, parseFloat(totalDur) - 1.5).toFixed(2)}:d=1.5[bgm];` +
      `[1:a]volume=1.4[voice];[voice][bgm]amix=inputs=2:duration=first[a]`;

    execFileSync(
      ffmpeg,
      [
        "-y",
        "-i", rawConcatVideo,
        "-i", rawConcatAudio,
        "-filter_complex", synthFilter,
        "-map", "[v]",
        "-map", "[a]",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "27",
        "-maxrate", "950k",
        "-bufsize", "1900k",
        "-movflags", "+faststart",
        "-c:a", "aac",
        "-b:a", "96k",
        "-shortest",
        outVideoPath
      ],
      { stdio: "pipe" }
    );
  }

  return outVideoPath;
}
