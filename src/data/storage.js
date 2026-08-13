/**
 * Clips + drive-by sightings + plate corrections (searchable).
 */

import { normalizePlate } from "../camera/scanner.js";

const DB_NAME = "platescan";
const DB_VERSION = 4;
const STORE = "captures";
const SIGHTINGS = "sightings";
const CORRECTIONS = "corrections";
const LEARN_KEY = "platescan-learn-v1";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("createdAt", "createdAt");
        store.createIndex("plate", "plate");
      } else if (req.oldVersion < 2) {
        const store = req.transaction.objectStore(STORE);
        if (!store.indexNames.contains("plate")) store.createIndex("plate", "plate");
      }
      if (!db.objectStoreNames.contains(SIGHTINGS)) {
        const s = db.createObjectStore(SIGHTINGS, { keyPath: "id" });
        s.createIndex("createdAt", "createdAt");
        s.createIndex("plate", "plate");
      }
      if (!db.objectStoreNames.contains(CORRECTIONS)) {
        const c = db.createObjectStore(CORRECTIONS, { keyPath: "id" });
        c.createIndex("createdAt", "createdAt");
        c.createIndex("fromPlate", "fromPlate");
        c.createIndex("toPlate", "toPlate");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function loadLearn() {
  try {
    return JSON.parse(localStorage.getItem(LEARN_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveLearn(data) {
  localStorage.setItem(LEARN_KEY, JSON.stringify(data));
}

/** Map wrong OCR → corrected plate (for smarter future reads). */
export function getCorrectionMap() {
  const data = loadLearn();
  return data.map || {};
}

export function getCorrectionCount() {
  const data = loadLearn();
  return data.total || 0;
}

export function rememberCorrection(fromPlate, toPlate) {
  const from = normalizePlate(fromPlate);
  const to = normalizePlate(toPlate);
  if (!from || !to || from === to) return getCorrectionMap();
  const data = loadLearn();
  data.map = data.map || {};
  data.map[from] = to;
  data.total = (data.total || 0) + 1;
  // Also count how often this swap happened
  data.counts = data.counts || {};
  data.counts[`${from}>${to}`] = (data.counts[`${from}>${to}`] || 0) + 1;
  saveLearn(data);
  return data.map;
}

export async function saveCapture(entry) {
  const db = await openDb();
  const plate = normalizePlate(entry.plate) || "UNKNOWN";
  const id = `${Date.now()}-${plate}-${entry.vehicleNum || 0}`;
  const record = {
    id,
    type: "video",
    plate,
    originalPlate: plate,
    vehicleNum: entry.vehicleNum || null,
    vehicleLabel: entry.vehicleLabel || `Vehicle ${entry.vehicleNum || "?"}`,
    confidence: entry.confidence ?? null,
    score: entry.score ?? null,
    note: entry.note || "",
    createdAt: entry.endedAt || Date.now(),
    startedAt: entry.startedAt || null,
    durationMs: entry.durationMs || null,
    mimeType: entry.blob.type || "video/webm",
    size: entry.blob.size,
    blob: entry.blob,
    corrected: false,
  };

  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return record;
}

export async function saveSighting({ plate, score, thumbBlob, note }) {
  const db = await openDb();
  const p = normalizePlate(plate) || "UNKNOWN";
  const id = `sight-${Date.now()}-${p}`;
  const record = {
    id,
    type: "sighting",
    plate: p,
    originalPlate: p,
    score: score ?? null,
    note: note || "Drove by",
    createdAt: Date.now(),
    mimeType: thumbBlob?.type || "image/jpeg",
    size: thumbBlob?.size || 0,
    blob: thumbBlob || null,
    corrected: false,
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SIGHTINGS, "readwrite");
    tx.objectStore(SIGHTINGS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return record;
}

export async function listCaptures() {
  const db = await openDb();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listSightings() {
  const db = await openDb();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(SIGHTINGS, "readonly");
    const req = tx.objectStore(SIGHTINGS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listCorrections() {
  const db = await openDb();
  if (!db.objectStoreNames.contains(CORRECTIONS)) {
    db.close();
    return [];
  }
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(CORRECTIONS, "readonly");
    const req = tx.objectStore(CORRECTIONS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function updateRecordPlate(record, newPlate) {
  const to = normalizePlate(newPlate);
  if (!to || !record?.id) return null;
  const from = normalizePlate(record.plate);
  if (from === to) return record;

  if (record.ephemeral) {
    record.originalPlate = record.originalPlate || record.plate;
    record.plate = to;
    record.corrected = true;
    rememberCorrection(from, to);
    return record;
  }

  const db = await openDb();
  const storeName = record.type === "sighting" ? SIGHTINGS : STORE;
  const existing = await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(record.id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!existing) {
    db.close();
    return null;
  }

  existing.originalPlate = existing.originalPlate || existing.plate;
  existing.plate = to;
  existing.corrected = true;
  existing.correctedAt = Date.now();

  const correction = {
    id: `fix-${Date.now()}-${from}-${to}`,
    type: "correction",
    fromPlate: from,
    toPlate: to,
    recordId: existing.id,
    recordType: existing.type || record.type,
    createdAt: Date.now(),
  };

  await new Promise((resolve, reject) => {
    const stores = [storeName];
    if (db.objectStoreNames.contains(CORRECTIONS)) stores.push(CORRECTIONS);
    const tx = db.transaction(stores, "readwrite");
    tx.objectStore(storeName).put(existing);
    if (db.objectStoreNames.contains(CORRECTIONS)) {
      tx.objectStore(CORRECTIONS).put(correction);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  rememberCorrection(from, to);
  return existing;
}

export async function deleteCapture(id) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function deleteSighting(id) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SIGHTINGS, "readwrite");
    tx.objectStore(SIGHTINGS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** Delete mixed video/sighting ids. */
export async function deleteRecords(items) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, SIGHTINGS], "readwrite");
    for (const item of items) {
      const store =
        item.type === "sighting" ? SIGHTINGS : item.type === "preview" ? null : STORE;
      if (!store) continue;
      tx.objectStore(store).delete(item.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function deleteByPlate(plate) {
  const p = normalizePlate(plate);
  const [videos, sights] = await Promise.all([listCaptures(), listSightings()]);
  const items = [
    ...videos.filter((r) => normalizePlate(r.plate) === p),
    ...sights.filter((r) => normalizePlate(r.plate) === p),
  ];
  await deleteRecords(items);
  return items.length;
}

export function extractPlateQueries(text) {
  const upper = String(text || "").toUpperCase();
  const tokens = upper.match(/[A-Z0-9]{4,10}/g) || [];
  const cleaned = tokens
    .map((t) => normalizePlate(t))
    .filter((t) => t.length >= 3);
  const ranked = cleaned.sort((a, b) => {
    const sa = /[A-Z]/.test(a) && /\d/.test(a) ? 1 : 0;
    const sb = /[A-Z]/.test(b) && /\d/.test(b) ? 1 : 0;
    return sb - sa || b.length - a.length;
  });
  return [...new Set(ranked)];
}

function matchesQuery(plate, query, tokens) {
  const p = normalizePlate(plate);
  if (!query) return true;
  if (!tokens.length) {
    const n = normalizePlate(query);
    return p.includes(n);
  }
  return tokens.some(
    (t) => p.includes(t) || t.includes(p) || p.endsWith(t) || p.startsWith(t)
  );
}

export async function searchCaptures(query) {
  const q = String(query || "").trim();
  const tokens = extractPlateQueries(q);
  const [videos, sights] = await Promise.all([listCaptures(), listSightings()]);

  const videoHits = videos.filter((r) => matchesQuery(r.plate, q, tokens));
  const sightHits = sights.filter((r) => matchesQuery(r.plate, q, tokens));

  return [...videoHits, ...sightHits].sort((a, b) => b.createdAt - a.createdAt);
}

export async function libraryStats() {
  const [videos, sights, corrections] = await Promise.all([
    listCaptures(),
    listSightings(),
    listCorrections(),
  ]);
  const correctedRows = [...videos, ...sights].filter((r) => r.corrected).length;
  return {
    drives: videos.length + sights.length,
    corrections: Math.max(corrections.length, getCorrectionCount(), correctedRows),
    learned: Object.keys(getCorrectionMap()).length,
  };
}

export async function pickSaveFolder() {
  if (!window.showDirectoryPicker) {
    throw new Error("Folder picking is not supported in this browser.");
  }
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  window.__plateScanFolder = handle;
  return handle;
}

export function getSessionFolder() {
  return window.__plateScanFolder || null;
}

export async function writeBlobToFolder(folderHandle, filename, blob) {
  const fileHandle = await folderHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
}
