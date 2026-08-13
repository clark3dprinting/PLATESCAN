/**
 * In-memory rolling frame buffer + Verifier + Auditor queues.
 * Detector finds plate shapes live; Verifier rewinds RAM history;
 * Auditor takes as long as it needs to confirm numbers.
 */

import { readPlateLocal } from "./client.js";
import { getCorrectionMap } from "../data/storage.js";

function canvasToBlob(canvas, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
  });
}

function blobToImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("frame decode failed"));
    };
    img.src = url;
  });
}

export class FrameRingBuffer {
  constructor({ maxMs = 22000, maxFrames = 160 } = {}) {
    this.maxMs = maxMs;
    this.maxFrames = maxFrames;
    /** @type {{ t: number, blob: Blob, w: number, h: number }[]} */
    this.frames = [];
    this._lastPush = 0;
  }

  async pushCanvas(canvas, { minIntervalMs = 90, quality = 0.7 } = {}) {
    const now = Date.now();
    if (now - this._lastPush < minIntervalMs) return;
    this._lastPush = now;
    const blob = await canvasToBlob(canvas, quality);
    if (!blob) return;
    this.frames.push({
      t: now,
      blob,
      w: canvas.width,
      h: canvas.height,
    });
    this._trim(now);
  }

  _trim(now = Date.now()) {
    const cutoff = now - this.maxMs;
    while (this.frames.length && this.frames[0].t < cutoff) this.frames.shift();
    while (this.frames.length > this.maxFrames) this.frames.shift();
  }

  /** Snapshot frames so Detector can keep overwriting the ring. */
  slice(fromT, toT, { maxKeep = 28 } = {}) {
    const hits = this.frames.filter((f) => f.t >= fromT && f.t <= toT);
    if (hits.length <= maxKeep) return hits.slice();
    const step = hits.length / maxKeep;
    const out = [];
    for (let i = 0; i < maxKeep; i++) {
      out.push(hits[Math.min(hits.length - 1, Math.floor(i * step))]);
    }
    return out;
  }

  clear() {
    this.frames = [];
  }
}

function hamming(a, b) {
  if (a.length !== b.length) return 99;
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

function softMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length === b.length && hamming(a, b) <= 1) return true;
  return false;
}

function charConsensus(plates) {
  if (!plates.length) return null;
  const byLen = new Map();
  for (const p of plates) {
    byLen.set(p.length, (byLen.get(p.length) || 0) + 1);
  }
  let bestLen = 0;
  let bestN = 0;
  for (const [len, n] of byLen) {
    if (n > bestN) {
      bestN = n;
      bestLen = len;
    }
  }
  const pool = plates.filter((p) => p.length === bestLen);
  if (pool.length < 2) return pool[0] || null;

  let out = "";
  for (let i = 0; i < bestLen; i++) {
    const counts = new Map();
    for (const p of pool) {
      const ch = p[i];
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    let ch = pool[0][i];
    let n = 0;
    for (const [c, cnt] of counts) {
      if (cnt > n) {
        n = cnt;
        ch = c;
      }
    }
    if (n < Math.ceil(pool.length * 0.55)) return null;
    out += ch;
  }
  return out;
}

async function readPassFrames(frames, { mode, quality, onProgress, delayMs = 0 } = {}) {
  const tallies = new Map();
  const exactPlates = [];
  let blurRejects = 0;
  let anyRegion = false;
  let trustedHits = 0;
  const learn = getCorrectionMap();
  let framesRead = 0;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    onProgress?.(i + 1, frames.length);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    try {
      const img = await blobToImage(f.blob);
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext("2d").drawImage(img, 0, 0);
      const result = await readPlateLocal(canvas, { quality, mode });
      framesRead += 1;
      if (result.region || result.isPlateShape) anyRegion = true;
      if (result.blurry) {
        blurRejects += 1;
        continue;
      }

      let plate =
        result.trusted || result.isLicensePlate
          ? result.plate
          : result.display && result.plausible !== false && (result.score || 0) >= 48
            ? result.display
            : null;
      if (!plate) continue;
      if (learn[plate]) plate = learn[plate];
      if (result.trusted || result.isLicensePlate) trustedHits += 1;
      exactPlates.push(plate);

      let key = plate;
      for (const existing of tallies.keys()) {
        if (softMatch(existing, plate)) {
          key = existing;
          break;
        }
      }
      const row = tallies.get(key) || {
        count: 0,
        exact: 0,
        scoreSum: 0,
        bestFrame: null,
        bestScore: -1,
        sharpness: 0,
      };
      row.count += 1;
      if (plate === key) row.exact += 1;
      row.scoreSum += result.score || 0;
      if ((result.score || 0) > row.bestScore) {
        row.bestScore = result.score || 0;
        row.bestFrame = f;
      }
      row.sharpness = Math.max(row.sharpness, result.sharpness || 0);
      tallies.set(key, row);
    } catch {
      // skip
    }
  }

  const consensus = charConsensus(exactPlates);
  const ranked = [...tallies.entries()]
    .map(([plate, row]) => ({
      plate,
      votes: row.count,
      exact: row.exact,
      avgScore: row.scoreSum / row.count,
      bestFrame: row.bestFrame,
      sharpness: row.sharpness,
    }))
    .sort((a, b) => b.exact - a.exact || b.votes - a.votes || b.avgScore - a.avgScore);

  let top = ranked[0] || null;
  if (consensus) {
    const hit = ranked.find((r) => softMatch(r.plate, consensus) || r.plate === consensus);
    top = hit
      ? { ...hit, plate: consensus }
      : {
          plate: consensus,
          votes: exactPlates.filter((p) => softMatch(p, consensus)).length,
          exact: exactPlates.filter((p) => p === consensus).length,
          avgScore: top?.avgScore || 60,
          bestFrame: top?.bestFrame || null,
          sharpness: top?.sharpness || 0,
        };
  }

  return {
    top,
    ranked,
    anyRegion,
    blurRejects,
    trustedHits,
    framesRead,
    exactPlates,
  };
}

/** Mid-stage: rewind RAM history and read numbers (queues behind Detector). */
export async function verifyPassFrames(frames, { onProgress, scannerHint } = {}) {
  const pack = await readPassFrames(frames, {
    mode: "verify",
    quality: 0.9,
    onProgress,
    delayMs: 40,
  });
  const { top, ranked, anyRegion, blurRejects, trustedHits, framesRead } = pack;

  if (!top) {
    return {
      trusted: false,
      confirmed: false,
      hasPlate: anyRegion,
      reason: anyRegion
        ? "Verifier: plate seen — numbers unclear"
        : "Verifier: no plate in history",
      blurRejects,
      framesRead,
      candidates: [],
      role: "verify",
    };
  }

  const solid =
    (top.votes >= 3 && top.exact >= 2 && top.avgScore >= 52) ||
    (top.votes >= 2 && trustedHits >= 1 && top.avgScore >= 58) ||
    (top.votes >= 1 && top.avgScore >= 70 && top.sharpness >= 100);

  return {
    trusted: false,
    confirmed: solid,
    hasPlate: true,
    plate: top.plate,
    score: Math.round(top.avgScore),
    votes: top.votes,
    exact: top.exact,
    bestFrame: top.bestFrame,
    sharpness: top.sharpness,
    reason: solid
      ? `Verifier candidate ${top.plate} (${top.exact}/${top.votes})`
      : `Verifier weak read ${top.plate} — sending to Auditor`,
    blurRejects,
    framesRead,
    candidates: ranked.slice(0, 4),
    scannerHint: scannerHint || null,
    role: "verify",
  };
}

/**
 * Final stage: slow thorough pass.
 * decision: accept | ask | reject
 */
export async function auditPassFrames(frames, { onProgress, prior } = {}) {
  let sample = frames;
  if (frames.length > 18) {
    const step = frames.length / 18;
    sample = [];
    for (let i = 0; i < 18; i++) {
      sample.push(frames[Math.min(frames.length - 1, Math.floor(i * step))]);
    }
  }

  const pack = await readPassFrames(sample, {
    mode: "audit",
    quality: 0.95,
    onProgress,
    delayMs: 120,
  });
  const { top, ranked, anyRegion, blurRejects, trustedHits, framesRead } = pack;

  if (!top) {
    return {
      decision: "reject",
      trusted: false,
      reason: anyRegion
        ? "Auditor: plate shape but numbers unreadable — discarded"
        : "Auditor: no plate — discarded",
      blurRejects,
      framesRead,
      candidates: prior?.candidates || [],
      role: "audit",
    };
  }

  const exactShare = top.exact / Math.max(1, top.votes);
  const autoAccept =
    (top.votes >= 4 && top.exact >= 3 && top.avgScore >= 58 && exactShare >= 0.65) ||
    (top.votes >= 3 && trustedHits >= 2 && top.avgScore >= 65 && top.sharpness >= 85) ||
    (top.votes >= 2 &&
      top.exact >= 2 &&
      top.avgScore >= 75 &&
      top.sharpness >= 120);

  const priorPlate = prior?.plate;
  const agreesWithVerifier =
    !priorPlate || softMatch(priorPlate, top.plate) || priorPlate === top.plate;

  if (autoAccept && agreesWithVerifier) {
    return {
      decision: "accept",
      trusted: true,
      plate: top.plate,
      score: Math.round(top.avgScore),
      votes: top.votes,
      exact: top.exact,
      bestFrame: top.bestFrame,
      sharpness: top.sharpness,
      reason: `Auditor accepted ${top.plate}`,
      blurRejects,
      framesRead,
      candidates: ranked.slice(0, 4),
      role: "audit",
    };
  }

  if (
    top.votes >= 2 &&
    top.avgScore >= 50 &&
    top.plate.length >= 4 &&
    blurRejects < sample.length
  ) {
    return {
      decision: "ask",
      trusted: false,
      plate: top.plate,
      score: Math.round(top.avgScore),
      votes: top.votes,
      exact: top.exact,
      bestFrame: top.bestFrame,
      sharpness: top.sharpness,
      reason: `Auditor unsure — confirm ${top.plate}?`,
      blurRejects,
      framesRead,
      candidates: ranked.slice(0, 4),
      priorPlate: priorPlate || null,
      role: "audit",
    };
  }

  return {
    decision: "reject",
    trusted: false,
    plate: top.plate,
    score: Math.round(top.avgScore),
    reason: `Auditor rejected ${top.plate} — not clear enough`,
    blurRejects,
    framesRead,
    candidates: ranked.slice(0, 4),
    role: "audit",
  };
}

export async function reviewPassFrames(frames, opts) {
  return verifyPassFrames(frames, opts);
}

export async function buildPreviewClip(frames, { fps = 6 } = {}) {
  if (!frames?.length) return null;
  const first = await blobToImage(frames[0].blob);
  const canvas = document.createElement("canvas");
  canvas.width = first.width;
  canvas.height = first.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(first, 0, 0);

  const stream = canvas.captureStream(fps);
  const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : MediaRecorder.isTypeSupported("video/webm")
      ? "video/webm"
      : "";
  if (!mime || typeof MediaRecorder === "undefined") {
    return { blob: frames[Math.floor(frames.length / 2)].blob, mimeType: "image/jpeg" };
  }

  const chunks = [];
  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: 1_800_000,
  });
  recorder.ondataavailable = (e) => {
    if (e.data?.size) chunks.push(e.data);
  };

  const done = new Promise((resolve) => {
    recorder.onstop = () => {
      resolve(chunks.length ? new Blob(chunks, { type: mime }) : null);
    };
  });
  recorder.start(200);

  const interval = 1000 / fps;
  for (let i = 0; i < frames.length; i++) {
    try {
      const img = i === 0 ? first : await blobToImage(frames[i].blob);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    } catch {
      // skip
    }
    await new Promise((r) => setTimeout(r, interval));
  }

  recorder.stop();
  stream.getTracks().forEach((t) => t.stop());
  const blob = await done;
  if (!blob || blob.size < 400) {
    return { blob: frames[Math.floor(frames.length / 2)].blob, mimeType: "image/jpeg" };
  }
  return { blob, mimeType: blob.type || mime };
}

export class ReviewQueue {
  constructor(label = "Queue") {
    this.label = label;
    this.queue = [];
    this.busy = false;
    this.onUpdate = null;
    this.statusText = `${label} idle`;
  }

  enqueue(job) {
    this.queue.push(job);
    this._pump();
  }

  get pending() {
    return this.queue.length + (this.busy ? 1 : 0);
  }

  async _pump() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length) {
      const job = this.queue.shift();
      this.statusText = `${this.label} queue: ${this.pending}`;
      this.onUpdate?.(this.pending, this.statusText);
      try {
        await job();
      } catch (err) {
        console.error(err);
      }
    }
    this.busy = false;
    this.statusText = `${this.label} idle`;
    this.onUpdate?.(0, this.statusText);
  }
}
