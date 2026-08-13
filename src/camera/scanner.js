/**
 * Close-up–first plate reader.
 * When a plate fills the frame (phone photo / held up to camera),
 * we treat the image itself as the plate and run heavy OCR + cleanup.
 */

import { findPlateBoxes, readPlateCrop, BoxTracker } from "./recognize.js";

export { BoxTracker };

let workerPromise = null;
let busy = false;

export function normalizePlate(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export function looksLikePlate(text) {
  const compact = normalizePlate(text);
  if (compact.length < 4 || compact.length > 10) return false;
  if (/^(.)\1+$/.test(compact)) return false;
  // Distant OCR often drops letters — still accept mixed or long digit-ish plates lightly
  if (/[A-Z]/.test(compact) && /\d/.test(compact)) return true;
  if (/^[A-Z]{2,5}\d{2,5}$/.test(compact)) return true;
  if (/^\d{1,3}[A-Z]{2,5}\d{0,4}$/.test(compact)) return true;
  // Very lenient: 5–8 chars of alnum from OCR
  if (compact.length >= 5 && compact.length <= 8 && /[A-Z0-9]{5,}/.test(compact)) {
    return /[A-Z]/.test(compact) || compact.length >= 6;
  }
  return false;
}

function canvasFromImageSource(source, maxW = 2240) {
  const w0 = source.videoWidth || source.naturalWidth || source.width;
  const h0 = source.videoHeight || source.naturalHeight || source.height;
  const scale = Math.min(1, maxW / w0);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(w0 * scale));
  canvas.height = Math.max(1, Math.floor(h0 * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function frameFromVideo(video) {
  // Keep high res for distant plates (server crops/enhances)
  return canvasFromImageSource(video, 2240);
}

export function imageToCanvas(img) {
  return canvasFromImageSource(img, 2000);
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker("eng", 1);
      await worker.setParameters({
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
        preserve_interword_spaces: "0",
      });
      return worker;
    })();
  }
  return workerPromise;
}

function crop(source, box, minW = 900) {
  // Distant plates are tiny — always blow them up hard before OCR
  const scale = Math.max(minW / Math.max(1, box.width), 900 / Math.max(1, box.width));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(box.width * scale));
  canvas.height = Math.max(1, Math.floor(box.height * scale));
  // Cap absurd sizes
  if (canvas.width > 1400) {
    const s = 1400 / canvas.width;
    canvas.width = 1400;
    canvas.height = Math.max(1, Math.floor(canvas.height * s));
  }
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    source,
    box.x,
    box.y,
    box.width,
    box.height,
    0,
    0,
    canvas.width,
    canvas.height
  );
  return canvas;
}

function upscale(source, factor) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(source.width * factor);
  canvas.height = Math.floor(source.height * factor);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function getGray(ctx, w, h) {
  const imageData = ctx.getImageData(0, 0, w, h);
  const { data } = imageData;
  const gray = new Uint8ClampedArray(w * h);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return { imageData, data, gray };
}

function putGray(ctx, imageData, data, values) {
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const v = values[p];
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
}

function contrastStretch(source) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const { imageData, data, gray } = getGray(ctx, c.width, c.height);
  let min = 255;
  let max = 0;
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] < min) min = gray[i];
    if (gray[i] > max) max = gray[i];
  }
  const range = Math.max(1, max - min);
  const out = new Uint8ClampedArray(gray.length);
  for (let i = 0; i < gray.length; i++) {
    let v = ((gray[i] - min) / range) * 255;
    v = (v - 128) * 1.9 + 128;
    out[i] = Math.max(0, Math.min(255, v));
  }
  putGray(ctx, imageData, data, out);
  return c;
}

function adaptiveBinary(source, invert = false) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const { imageData, data, gray } = getGray(ctx, c.width, c.height);
  const w = c.width;
  const h = c.height;
  const block = Math.max(12, Math.floor(Math.min(w, h) / 12));
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let n = 0;
      const y0 = Math.max(0, y - block);
      const y1 = Math.min(h - 1, y + block);
      const x0 = Math.max(0, x - block);
      const x1 = Math.min(w - 1, x + block);
      for (let yy = y0; yy <= y1; yy += 2) {
        for (let xx = x0; xx <= x1; xx += 2) {
          sum += gray[yy * w + xx];
          n++;
        }
      }
      let v = gray[y * w + x] < sum / n - 4 ? 0 : 255;
      if (invert) v = 255 - v;
      out[y * w + x] = v;
    }
  }
  putGray(ctx, imageData, data, out);
  return c;
}

function otsuBinary(source, invert = false) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0);
  const { imageData, data, gray } = getGray(ctx, c.width, c.height);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let max = 0;
  let thresh = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > max) {
      max = between;
      thresh = t;
    }
  }
  const out = new Uint8ClampedArray(gray.length);
  for (let i = 0; i < gray.length; i++) {
    let v = gray[i] < thresh ? 0 : 255;
    if (invert) v = 255 - v;
    out[i] = v;
  }
  putGray(ctx, imageData, data, out);
  return c;
}

function blurDownUp(source) {
  // Helps phone-screen moiré: downsample then upscale
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.floor(source.width / 2));
  small.height = Math.max(1, Math.floor(source.height / 2));
  small.getContext("2d").drawImage(source, 0, 0, small.width, small.height);
  return upscale(small, 2.4);
}

function buildOcrVariants(plateCanvas) {
  const big =
    plateCanvas.width < 600 ? upscale(plateCanvas, 3) : upscale(plateCanvas, 1.6);
  const gray = contrastStretch(big);
  const moire = contrastStretch(blurDownUp(plateCanvas));
  return [
    gray,
    adaptiveBinary(gray, false),
    adaptiveBinary(gray, true),
    otsuBinary(gray, false),
    otsuBinary(gray, true),
    moire,
    adaptiveBinary(moire, false),
    big,
  ];
}

const AMBIG = {
  O: "0",
  0: "O",
  I: "1",
  1: "I",
  B: "8",
  8: "B",
  S: "5",
  5: "S",
  Z: "2",
  2: "Z",
  G: "6",
  6: "G",
  D: "0",
  Q: "O",
};

function scorePlate(text, confidence = 50) {
  const t = normalizePlate(text);
  if (t.length < 4 || t.length > 10) return 0;
  let s = Math.min(45, confidence * 0.5);
  if (/[A-Z]/.test(t) && /\d/.test(t)) s += 30;
  else if (/[A-Z]/.test(t) || /\d/.test(t)) s += 12;
  if (/^[A-Z]{4}\d{3}$/.test(t)) s += 40;
  else if (/^[A-Z]{3}\d{3,4}$/.test(t)) s += 35;
  else if (/^[A-Z]{2,5}\d{2,5}$/.test(t)) s += 30;
  else if (looksLikePlate(t)) s += 20;
  if (t.length >= 6 && t.length <= 7) s += 18;
  else if (t.length >= 5 && t.length <= 8) s += 12;
  if (t.length <= 4) s -= 15; // prefer full plates over partial OCR scraps
  if (/^\d+$/.test(t) && t.length >= 5) s += 8;
  return s;
}

function expandAmbiguous(text) {
  const base = normalizePlate(text);
  const out = new Set([base]);
  for (let i = 0; i < base.length; i++) {
    const alt = AMBIG[base[i]];
    if (!alt) continue;
    out.add(base.slice(0, i) + alt + base.slice(i + 1));
  }
  // Prefer letter-run then digit-run rewrite for 7-char plates
  if (base.length === 7) {
    let letters = "";
    let digits = "";
    for (let i = 0; i < 4; i++) {
      const ch = base[i];
      letters += ch === "0" ? "O" : ch === "1" ? "I" : ch === "8" ? "B" : ch === "5" ? "S" : ch;
    }
    for (let i = 4; i < 7; i++) {
      const ch = base[i];
      digits += ch === "O" ? "0" : ch === "I" ? "1" : ch === "B" ? "8" : ch === "S" ? "5" : ch;
    }
    out.add(letters + digits);
  }
  if (base.length === 6 || base.length === 8) {
    const split = Math.ceil(base.length / 2);
    let left = "";
    let right = "";
    for (let i = 0; i < split; i++) {
      const ch = base[i];
      left += "0123456789".includes(ch) && AMBIG[ch] && /[A-Z]/.test(AMBIG[ch]) ? AMBIG[ch] : ch;
    }
    for (let i = split; i < base.length; i++) {
      const ch = base[i];
      right += /[A-Z]/.test(ch) && AMBIG[ch] && /\d/.test(AMBIG[ch]) ? AMBIG[ch] : ch;
    }
    out.add(left + right);
  }
  return [...out];
}

function extractPlateCandidates(ocrData) {
  const found = [];
  const push = (raw, confidence) => {
    for (const variant of expandAmbiguous(raw)) {
      const score = scorePlate(variant, confidence);
      if (score >= 22) found.push({ text: variant, confidence, score });
    }
  };

  push(ocrData.text, ocrData.confidence || 0);
  for (const line of ocrData.lines || []) push(line.text, line.confidence || 0);
  for (const word of ocrData.words || []) push(word.text, word.confidence || 0);

  const words = ocrData.words || [];
  for (let i = 0; i < words.length; i++) {
    let merged = "";
    let conf = 0;
    let n = 0;
    for (let j = 0; j < 4 && i + j < words.length; j++) {
      merged += words[i + j].text;
      conf += words[i + j].confidence || 0;
      n++;
      push(merged, conf / n);
    }
  }
  return found;
}

async function ocrCanvas(worker, canvas, psms) {
  const all = [];
  for (const psm of psms) {
    await worker.setParameters({
      tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
      tessedit_pageseg_mode: psm,
    });
    const { data } = await worker.recognize(canvas);
    all.push(...extractPlateCandidates(data));
  }
  return all;
}

function fullFrameBox(canvas) {
  return {
    x: Math.floor(canvas.width * 0.02),
    y: Math.floor(canvas.height * 0.08),
    width: Math.floor(canvas.width * 0.96),
    height: Math.floor(canvas.height * 0.84),
  };
}

function midBandBox(canvas, hr = 0.42) {
  const height = Math.floor(canvas.height * hr);
  return {
    x: Math.floor(canvas.width * 0.04),
    y: Math.floor((canvas.height - height) / 2),
    width: Math.floor(canvas.width * 0.92),
    height,
  };
}

/**
 * Primary reader — distance-first (small plates, low fixed camera).
 */
export async function readPlate(frameCanvas, opts = {}) {
  if (busy) return { skipped: true };
  busy = true;
  const deep = !!opts.deep;

  try {
    const worker = await getWorker();

    // Prefer detected small regions FIRST (far plates), then wider bands
    const detected = findPlateBoxes(frameCanvas, deep ? 10 : 7);
    const boxes = [
      ...detected.filter((b) => !b.fallback),
      ...detected.filter((b) => b.fallback),
    ];

    const uniq = [];
    for (const b of boxes) {
      const hit = uniq.some((u) => {
        const ix = Math.max(0, Math.min(b.x + b.width, u.x + u.width) - Math.max(b.x, u.x));
        const iy = Math.max(0, Math.min(b.y + b.height, u.y + u.height) - Math.max(b.y, u.y));
        const inter = ix * iy;
        const union = b.width * b.height + u.width * u.height - inter;
        return union > 0 && inter / union > 0.65;
      });
      if (!hit) uniq.push(b);
    }

    const candidates = [];
    const psms = deep ? ["7", "8", "6"] : ["7", "8"];
    const maxBoxes = deep ? Math.min(8, uniq.length) : Math.min(6, uniq.length);

    for (let bi = 0; bi < maxBoxes; bi++) {
      const box = uniq[bi];
      // Heavy upscale for tiny distant crops
      const plateCanvas = crop(frameCanvas, box, box.width < 120 ? 1000 : 820);

      const glyph = readPlateCrop(plateCanvas);
      if (glyph.text && glyph.text.length >= 4) {
        for (const variant of expandAmbiguous(glyph.text)) {
          // Glyph matching is weaker on blurry distant plates — weight it lower
          candidates.push({
            text: variant,
            score:
              scorePlate(variant, (glyph.avg || 0.5) * 100) * 0.75 +
              Math.min(12, glyph.score * 0.08),
            confidence: (glyph.avg || 0) * 100,
            region: box,
            source: "glyph",
          });
        }
      }

      const variants = buildOcrVariants(plateCanvas);
      // Distance mode: fewer variants but enough contrast/threshold ones
      const useVariants = deep ? variants.slice(0, 6) : variants.slice(0, 3);
      for (const variant of useVariants) {
        const hits = await ocrCanvas(worker, variant, psms);
        for (const hit of hits) {
          candidates.push({
            ...hit,
            region: box,
            source: "ocr",
          });
        }
        const top = hits.sort((a, b) => b.score - a.score)[0];
        if (top && top.score >= 70 && looksLikePlate(top.text)) break;
      }

      const leading = candidates.slice().sort((a, b) => b.score - a.score)[0];
      if (leading && leading.score >= 75 && looksLikePlate(leading.text)) break;
    }

    const ranked = [];
    const seen = new Set();
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      const t = normalizePlate(c.text);
      if (!t || t.length < 4 || seen.has(t)) continue;
      seen.add(t);
      ranked.push({ ...c, text: t });
    }

    const best = ranked[0];
    if (!best) {
      // Still return best edge box so UI can show a tracking hint
      const hint = uniq[0] || midBandBox(frameCanvas, 0.2);
      return {
        plate: null,
        display: null,
        isLicensePlate: false,
        reason: "Scanning… no text yet",
        region: hint,
        candidates: [],
      };
    }

    // Much less picky — accept plausible reads early
    const confirmed =
      (looksLikePlate(best.text) && best.score >= 28) ||
      (best.text.length >= 5 && best.score >= 35);

    return {
      plate: confirmed ? best.text : null,
      display: best.text,
      confidence: best.confidence,
      score: best.score,
      region: best.region,
      isLicensePlate: confirmed,
      reason: confirmed
        ? `Read via ${best.source}`
        : `Possible read (${best.text}) — still checking`,
      candidates: ranked.slice(0, 6).map((c) => ({
        compact: c.text,
        score: c.score,
        isPlateText: looksLikePlate(c.text),
        source: c.source,
      })),
    };
  } finally {
    busy = false;
  }
}

export class PlateLock {
  constructor({ needVotes = 2, ttlMs = 4500 } = {}) {
    this.needVotes = needVotes;
    this.ttlMs = ttlMs;
    this.current = null;
    this.votes = 0;
    this.lastSeen = 0;
    this.locked = null;
  }

  observe(plate, now = Date.now()) {
    if (!plate) {
      if (this.locked && now - this.lastSeen > this.ttlMs) {
        const lost = this.locked;
        this.reset();
        return { event: "lost", plate: lost };
      }
      return { event: "none", locked: this.locked };
    }

    // Soft match: allow 1-char disagreement while locked
    if (
      this.locked &&
      plate.length === this.locked.length &&
      hamming(plate, this.locked) === 1
    ) {
      this.lastSeen = now;
      return { event: "hold", plate: this.locked };
    }

    if (plate === this.current) {
      this.votes += 1;
      this.lastSeen = now;
      if (!this.locked && this.votes >= this.needVotes) {
        this.locked = plate;
        return { event: "lock", plate, votes: this.votes };
      }
      if (this.locked === plate) return { event: "hold", plate };
      return { event: "vote", plate, votes: this.votes };
    }

    const previous = this.locked;
    this.current = plate;
    this.votes = 1;
    this.lastSeen = now;
    if (previous && previous !== plate) {
      this.locked = null;
      return { event: "switch", plate, previous, votes: 1 };
    }
    return { event: "vote", plate, votes: 1 };
  }

  reset() {
    this.current = null;
    this.votes = 0;
    this.lastSeen = 0;
    this.locked = null;
  }
}

function hamming(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

export function drawOverlay(ctx, width, height, label, videoEl, frameSize) {
  ctx.clearRect(0, 0, width, height);

  const box = label?.box;
  if (box && videoEl && frameSize) {
    const mapped = mapFrameBoxToOverlay(box, videoEl, width, height, frameSize);
    if (mapped) {
      const locked = !!label.locked;
      ctx.fillStyle = "rgba(12, 16, 22, 0.18)";
      ctx.fillRect(0, 0, width, height);
      ctx.clearRect(mapped.x, mapped.y, mapped.width, mapped.height);

      ctx.strokeStyle = locked ? "#2f9e64" : "#e8b84a";
      ctx.lineWidth = 3;
      ctx.strokeRect(mapped.x, mapped.y, mapped.width, mapped.height);

      const c = Math.min(22, mapped.width * 0.12, mapped.height * 0.3);
      ctx.beginPath();
      [
        [mapped.x, mapped.y, 1, 1],
        [mapped.x + mapped.width, mapped.y, -1, 1],
        [mapped.x, mapped.y + mapped.height, 1, -1],
        [mapped.x + mapped.width, mapped.y + mapped.height, -1, -1],
      ].forEach(([cx, cy, dx, dy]) => {
        ctx.moveTo(cx, cy + dy * c);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + dx * c, cy);
      });
      ctx.stroke();

      if (label.plate) {
        const tag = locked
          ? `VEHICLE ${label.vehicleNum || ""} · ${label.plate}`.replace(/\s+/g, " ").trim()
          : `READING · ${label.plate}`;
        ctx.font = "700 16px 'IBM Plex Mono', monospace";
        const tw = ctx.measureText(tag).width;
        const tx = mapped.x;
        const ty = Math.max(26, mapped.y - 10);
        ctx.fillStyle = locked ? "rgba(47, 158, 100, 0.95)" : "rgba(20, 24, 31, 0.9)";
        ctx.fillRect(tx, ty - 20, tw + 14, 26);
        ctx.fillStyle = "#fff";
        ctx.fillText(tag, tx + 7, ty);
      }
      return mapped;
    }
  }

  ctx.font = "600 13px 'IBM Plex Mono', monospace";
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.fillText("Searching whole frame for a plate…", 16, 28);
  return null;
}

function mapFrameBoxToOverlay(box, videoEl, overlayW, overlayH, frameSize) {
  const elemW = videoEl.clientWidth;
  const elemH = videoEl.clientHeight;
  const fw = frameSize.width;
  const fh = frameSize.height;
  if (!elemW || !elemH || !fw || !fh) return null;

  const cover = Math.max(elemW / fw, elemH / fh);
  const drawnW = fw * cover;
  const drawnH = fh * cover;
  const offX = (elemW - drawnW) / 2;
  const offY = (elemH - drawnH) / 2;

  const sx = overlayW / elemW;
  const sy = overlayH / elemH;
  return {
    x: (box.x * cover + offX) * sx,
    y: (box.y * cover + offY) * sy,
    width: box.width * cover * sx,
    height: box.height * cover * sy,
  };
}
