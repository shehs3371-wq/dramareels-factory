import fs from "fs";
import path from "path";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { FACTORY_ROOT } from "./config.js";

let cachedDb = null;

function resolveServiceAccount() {
  const envJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (envJson && envJson.trim().startsWith("{")) {
    return JSON.parse(envJson);
  }

  const localKeyPath = path.join(FACTORY_ROOT, "firebase-service-account.json");
  if (fs.existsSync(localKeyPath)) {
    return JSON.parse(fs.readFileSync(localKeyPath, "utf8"));
  }

  return null;
}

export function getFirestoreDb() {
  if (cachedDb) return cachedDb;
  const serviceAccount = resolveServiceAccount();
  if (!serviceAccount) {
    console.warn("⚠️ No Firebase service account found; running with local state.json only.");
    return null;
  }

  if (getApps().length === 0) {
    initializeApp({
      credential: cert(serviceAccount),
      projectId: serviceAccount.project_id
    });
  }
  cachedDb = getFirestore();
  return cachedDb;
}

export async function loadCloudState(fallbackLocalState) {
  const db = getFirestoreDb();
  if (!db) return fallbackLocalState;

  try {
    const snap = await db.collection("app_meta").doc("state").get();
    if (snap.exists) {
      const data = snap.data();
      if (data?.stateJson) {
        const parsed = JSON.parse(data.stateJson);
        if (parsed && Array.isArray(parsed.seriesList)) {
          console.log(`☁️ Loaded cloud memory from Firestore (${parsed.seriesList.length} series).`);
          return parsed;
        }
      }
    }
    console.log("☁️ Firestore memory empty — seeding initial state to Firestore...");
    await db.collection("app_meta").doc("state").set({
      stateJson: JSON.stringify(fallbackLocalState),
      updatedAt: new Date().toISOString()
    });
    return fallbackLocalState;
  } catch (err) {
    console.warn("⚠️ Could not read Firestore state, using local fallback:", err?.message || err);
    return fallbackLocalState;
  }
}

export async function saveCloudStateAndCatalog(state, catalog, latestSeries = null, latestEpisode = null) {
  const db = getFirestoreDb();
  if (!db) return false;

  const batch = db.batch();
  const nowIso = new Date().toISOString();

  batch.set(db.collection("app_meta").doc("state"), {
    stateJson: JSON.stringify(state),
    updatedAt: nowIso
  });

  batch.set(db.collection("app_meta").doc("catalog"), {
    catalogJson: JSON.stringify(catalog),
    totalSeries: catalog.totalSeries,
    totalEpisodes: catalog.totalEpisodes,
    updatedAt: nowIso
  });

  if (latestSeries) {
    batch.set(
      db.collection("series").doc(latestSeries.id),
      {
        id: latestSeries.id,
        title: latestSeries.title,
        category: latestSeries.category,
        synopsis: latestSeries.synopsis,
        posterUrl: latestSeries.posterUrl,
        bannerUrl: latestSeries.bannerUrl || latestSeries.posterUrl,
        logoUrl: latestSeries.logoUrl || "",
        totalEpisodes: latestSeries.totalEpisodes,
        episodeCount: latestSeries.episodes.length,
        views: latestSeries.views || 1000,
        updatedAt: nowIso
      },
      { merge: true }
    );
  }

  if (latestEpisode) {
    batch.set(
      db.collection("episodes").doc(latestEpisode.id),
      latestEpisode,
      { merge: true }
    );
  }

  await batch.commit();
  return true;
}
