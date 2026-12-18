import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import ffmpegStatic from "ffmpeg-static";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";

export const FACTORY_ROOT = path.resolve(import.meta.dirname, "..");
dotenv.config({ path: path.join(FACTORY_ROOT, ".env") });

export const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
export const PIXABAY_API_KEY = process.env.PIXABAY_API_KEY;
export const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME;
export const DAILY_EPISODE_COUNT = parseInt(process.env.DAILY_EPISODE_COUNT || "25", 10);

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

export { cloudinary };

export const DATA_DIR = path.join(FACTORY_ROOT, "data");
export const TEMP_DIR = path.join(FACTORY_ROOT, "temp");
export const OUTPUT_DIR = path.join(FACTORY_ROOT, "output");
export const MUSIC_DIR = path.join(FACTORY_ROOT, "music");

for (const dir of [DATA_DIR, TEMP_DIR, OUTPUT_DIR, MUSIC_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function findExecutableInDir(rootDir, targetFile) {
  if (!fs.existsSync(rootDir)) return null;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === targetFile.toLowerCase()) {
        return fullPath;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
  return null;
}

export function resolveBinary(name) {
  const exeName = process.platform === "win32" ? `${name}.exe` : name;
  try {
    execFileSync(exeName, ["-version"], { stdio: "ignore" });
    return exeName;
  } catch {
    if (name === "ffmpeg" && ffmpegStatic && fs.existsSync(ffmpegStatic)) {
      return ffmpegStatic;
    }
    if (name === "ffprobe" && ffprobeInstaller?.path && fs.existsSync(ffprobeInstaller.path)) {
      return ffprobeInstaller.path;
    }
    const localAppData = process.env.LOCALAPPDATA || "";
    const winGetPackages = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    const foundWinGet = findExecutableInDir(winGetPackages, exeName);
    if (foundWinGet) return foundWinGet;

    const programFilesFfmpeg = findExecutableInDir("C:\\ffmpeg", exeName);
    if (programFilesFfmpeg) return programFilesFfmpeg;

    const localBin = findExecutableInDir(path.join(FACTORY_ROOT, "bin"), exeName);
    if (localBin) return localBin;
  }
  throw new Error(`Could not locate ${exeName}. Please ensure FFmpeg is installed.`);
}
