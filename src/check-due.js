import fs from "fs";

const MIN_INTERVAL_MINUTES = parseFloat(process.env.HOURLY_MIN_GAP_MINUTES || "52");

function resolveProjectId() {
  try {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (raw && raw.trim().startsWith("{")) {
      const parsed = JSON.parse(raw);
      if (parsed?.project_id) return parsed.project_id;
    }
  } catch {}
  return "dramareels-app";
}

function writeOutput(isDue, reason) {
  console.log(`[hourly-guard] due=${isDue} — ${reason}`);
  const outFile = process.env.GITHUB_OUTPUT;
  if (outFile) {
    fs.appendFileSync(outFile, `due=${isDue ? "true" : "false"}\n`, "utf8");
  }
}

async function fetchLastEpisodeTimestampMs(projectId) {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/app_meta/catalog`;
  let lastErr = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.status === 404) {
        return { lastMs: null, totalEpisodes: 0 };
      }
      if (!res.ok) {
        throw new Error(`Firestore HTTP ${res.status}`);
      }
      const doc = await res.json();
      const catalogStr = doc?.fields?.catalogJson?.stringValue;
      let latestMs = null;
      let totalEpisodes = 0;

      if (catalogStr) {
        const catalog = JSON.parse(catalogStr);
        totalEpisodes = catalog?.totalEpisodes || 0;
        for (const s of catalog?.series || []) {
          for (const ep of s?.episodes || []) {
            const t = Date.parse(ep?.createdAt || "");
            if (Number.isFinite(t) && (latestMs === null || t > latestMs)) {
              latestMs = t;
            }
          }
        }
      }

      if (latestMs === null && doc?.fields?.updatedAt?.stringValue) {
        const t = Date.parse(doc.fields.updatedAt.stringValue);
        if (Number.isFinite(t)) latestMs = t;
      }

      return { lastMs: latestMs, totalEpisodes };
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }

  throw lastErr || new Error("Failed to check Firestore catalog timestamp");
}

async function main() {
  if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    writeOutput(true, "Manual workflow_dispatch always runs");
    return;
  }

  const projectId = resolveProjectId();
  const { lastMs, totalEpisodes } = await fetchLastEpisodeTimestampMs(projectId);

  if (lastMs === null || totalEpisodes === 0) {
    writeOutput(true, "No previous episode found in Firestore catalog");
    return;
  }

  const elapsedMin = (Date.now() - lastMs) / 60000;
  if (elapsedMin >= MIN_INTERVAL_MINUTES) {
    writeOutput(
      true,
      `${elapsedMin.toFixed(1)}m elapsed since last episode (>= ${MIN_INTERVAL_MINUTES}m target)`
    );
  } else {
    const remaining = (MIN_INTERVAL_MINUTES - elapsedMin).toFixed(1);
    writeOutput(
      false,
      `Only ${elapsedMin.toFixed(1)}m elapsed since last episode (${remaining}m until next hourly slot)`
    );
  }
}

main().catch((err) => {
  console.error("[hourly-guard] Error checking Firestore:", err?.message || err);
  process.exit(1);
});
