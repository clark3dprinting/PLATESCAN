/**
 * Plate finder + per-character recognition (template matching).
 * Built to reduce letter/digit mixups like A→1, B→8, O→0, C→ignored.
 */

export const CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";

const TW = 36;
const TH = 56;

let templates = null;

function renderTemplate(ch, font) {
  const canvas = document.createElement("canvas");
  canvas.width = TW;
  canvas.height = TH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, TW, TH);
  ctx.fillStyle = "#000";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font;
  ctx.fillText(ch, TW / 2, TH / 2 + 1);
  return toMask(ctx.getImageData(0, 0, TW, TH));
}

function toMask(imageData) {
  const { data, width, height } = imageData;
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    mask[p] = data[i] < 140 ? 1 : 0;
  }
  return { mask, width, height };
}

/** Extra drawn shapes so O/0/C/D don't collapse into each other. */
function renderShapeTemplate(kind) {
  const canvas = document.createElement("canvas");
  canvas.width = TW;
  canvas.height = TH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, TW, TH);
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#000";
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (kind === "O" || kind === "0") {
    ctx.beginPath();
    if (kind === "0") {
      ctx.ellipse(TW / 2, TH / 2, 10, 18, 0, 0, Math.PI * 2);
    } else {
      ctx.ellipse(TW / 2, TH / 2, 12, 16, 0, 0, Math.PI * 2);
    }
    ctx.stroke();
  } else if (kind === "C") {
    ctx.beginPath();
    ctx.ellipse(TW / 2, TH / 2, 12, 16, 0, 0.35, Math.PI * 2 - 0.35);
    ctx.stroke();
  } else if (kind === "D") {
    ctx.beginPath();
    ctx.moveTo(10, 10);
    ctx.lineTo(10, TH - 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(12, TH / 2, 12, 18, 0, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
  } else if (kind === "B") {
    ctx.fillRect(9, 10, 5, TH - 20);
    ctx.beginPath();
    ctx.ellipse(14, 20, 10, 8, 0, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(14, TH - 20, 11, 9, 0, -Math.PI / 2, Math.PI / 2);
    ctx.stroke();
  } else if (kind === "A") {
    ctx.beginPath();
    ctx.moveTo(TW / 2, 8);
    ctx.lineTo(8, TH - 8);
    ctx.moveTo(TW / 2, 8);
    ctx.lineTo(TW - 8, TH - 8);
    ctx.moveTo(12, TH * 0.62);
    ctx.lineTo(TW - 12, TH * 0.62);
    ctx.stroke();
  } else if (kind === "1") {
    ctx.fillRect(TW / 2 - 2, 10, 5, TH - 20);
    ctx.beginPath();
    ctx.moveTo(TW / 2 - 8, 16);
    ctx.lineTo(TW / 2 + 1, 10);
    ctx.stroke();
  } else if (kind === "8") {
    ctx.beginPath();
    ctx.ellipse(TW / 2, 20, 9, 8, 0, 0, Math.PI * 2);
    ctx.ellipse(TW / 2, TH - 20, 10, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  return toMask(ctx.getImageData(0, 0, TW, TH));
}

function buildTemplates() {
  if (templates) return templates;
  const fonts = [
    `bold ${Math.floor(TH * 0.78)}px "IBM Plex Mono", "Courier New", monospace`,
    `800 ${Math.floor(TH * 0.82)}px "Barlow Condensed", Impact, sans-serif`,
    `bold ${Math.floor(TH * 0.72)}px Arial Black, Arial, sans-serif`,
    `700 ${Math.floor(TH * 0.76)}px "Helvetica Neue", Helvetica, sans-serif`,
    `900 ${Math.floor(TH * 0.8)}px "Arial Narrow", Arial, sans-serif`,
  ];
  templates = {};
  for (const ch of CHARSET) {
    templates[ch] = fonts.map((f) => renderTemplate(ch, f));
  }
  // Distinct geometric references for the worst confusions
  for (const ch of ["O", "0", "C", "D", "B", "A", "1", "8"]) {
    templates[ch].push(renderShapeTemplate(ch));
  }
  return templates;
}

/** Normalized correlation against ink masks (higher = better). */
function matchScore(glyphMask, template) {
  const a = glyphMask.mask;
  const b = template.mask;
  const n = a.length;
  let both = 0;
  let onlyA = 0;
  let onlyB = 0;
  let inkA = 0;
  let inkB = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    inkA += x;
    inkB += y;
    if (x && y) both++;
    else if (x) onlyA++;
    else if (y) onlyB++;
  }
  if (inkA < 8 || inkB < 8) return 0;
  const union = both + onlyA + onlyB;
  const iou = both / Math.max(1, union);
  const recall = both / inkB;
  const precision = both / inkA;
  return iou * 0.5 + recall * 0.25 + precision * 0.25;
}

function resizeToGlyph(imageData, w, h) {
  const src = document.createElement("canvas");
  src.width = w;
  src.height = h;
  src.getContext("2d").putImageData(imageData, 0, 0);
  const dst = document.createElement("canvas");
  dst.width = TW;
  dst.height = TH;
  const ctx = dst.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, TW, TH);
  // letterbox
  const scale = Math.min(TW / w, TH / h) * 0.86;
  const dw = Math.max(1, Math.floor(w * scale));
  const dh = Math.max(1, Math.floor(h * scale));
  const dx = Math.floor((TW - dw) / 2);
  const dy = Math.floor((TH - dh) / 2);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, w, h, dx, dy, dw, dh);
  return toMask(ctx.getImageData(0, 0, TW, TH));
}

/**
 * Classify one glyph. prefer: "letter" | "digit" | "any"
 */
export function classifyGlyph(imageData, w, h, prefer = "any") {
  buildTemplates();
  const glyph = resizeToGlyph(imageData, w, h);
  const scores = [];

  for (const ch of CHARSET) {
    let best = 0;
    for (const tmpl of templates[ch]) {
      best = Math.max(best, matchScore(glyph, tmpl));
    }
    let score = best;
    if (prefer === "letter" && DIGITS.includes(ch)) score *= 0.55;
    if (prefer === "digit" && LETTERS.includes(ch)) score *= 0.55;
    // Extra penalties for the worst plate mixups when preference is set
    if (prefer === "letter") {
      if (ch === "0" || ch === "1" || ch === "8" || ch === "5") score *= 0.75;
    }
    if (prefer === "digit") {
      if (ch === "O" || ch === "I" || ch === "B" || ch === "S") score *= 0.75;
    }
    scores.push({ ch, score });
  }

  scores.sort((a, b) => b.score - a.score);
  return {
    ch: scores[0].ch,
    score: scores[0].score,
    runners: scores.slice(0, 3),
  };
}

function grayFrame(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const { width: w, height: h } = canvas;
  const imageData = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  const data = imageData.data;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return { gray, w, h, imageData, data };
}

function sobel(gray, w, h) {
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -gray[i - w - 1] +
        gray[i - w + 1] -
        2 * gray[i - 1] +
        2 * gray[i + 1] -
        gray[i + w - 1] +
        gray[i + w + 1];
      const gy =
        -gray[i - w - 1] -
        2 * gray[i - w] -
        gray[i - w + 1] +
        gray[i + w - 1] +
        2 * gray[i + w] +
        gray[i + w + 1];
      mag[i] = Math.hypot(gx, gy);
    }
  }
  return mag;
}

/**
 * Find plate-like rectangles anywhere in the frame.
 * Tuned for distant / small plates (driveway / low fixed camera).
 */
export function findPlateBoxes(sourceCanvas, max = 8) {
  const maxW = 720;
  const scale = Math.min(1, maxW / sourceCanvas.width);
  const w = Math.max(1, Math.floor(sourceCanvas.width * scale));
  const h = Math.max(1, Math.floor(sourceCanvas.height * scale));
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const sctx = small.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(sourceCanvas, 0, 0, w, h);
  const { gray } = grayFrame(small);
  const mag = sobel(gray, w, h);

  // Bright plate mask (white / yellow plates stand out)
  const bright = new Uint8Array(w * h);
  let gMean = 0;
  for (let i = 0; i < gray.length; i++) gMean += gray[i];
  gMean /= gray.length || 1;
  const brightCut = Math.min(210, gMean + 35);
  for (let i = 0; i < gray.length; i++) {
    bright[i] = gray[i] >= brightCut ? 1 : 0;
  }

  const cw = 8;
  const ch = 6;
  const cols = Math.ceil(w / cw);
  const rows = Math.ceil(h / ch);
  const dens = new Float32Array(cols * rows);
  const brightDens = new Float32Array(cols * rows);
  let mean = 0;
  for (let i = 0; i < mag.length; i++) mean += mag[i];
  mean /= mag.length || 1;
  const cut = mean * 0.85;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ci = ((y / ch) | 0) * cols + ((x / cw) | 0);
      if (mag[y * w + x] >= cut) dens[ci] += 1;
      if (bright[y * w + x]) brightDens[ci] += 1;
    }
  }

  const candidates = [];
  for (let rh = 1; rh <= 7; rh++) {
    for (let rw = Math.max(3, rh * 2); rw <= Math.min(cols, Math.max(rh * 8, 12)); rw++) {
      const aspect = (rw * cw) / Math.max(1, rh * ch);
      if (aspect < 1.5 || aspect > 7.5) continue;
      for (let r = 0; r <= rows - rh; r++) {
        for (let c = 0; c <= cols - rw; c++) {
          let sum = 0;
          let bsum = 0;
          for (let yy = r; yy < r + rh; yy++) {
            for (let xx = c; xx < c + rw; xx++) {
              const i = yy * cols + xx;
              sum += dens[i];
              bsum += brightDens[i];
            }
          }
          const area = rw * rh;
          const cellPix = cw * ch;
          let score = sum / area;
          const brightFrac = bsum / (area * cellPix);
          // Boost bright horizontal blobs (actual plate bodies)
          if (brightFrac > 0.35) score += 4 + brightFrac * 6;
          if (score < 1.6 && brightFrac < 0.4) continue;

          const cy = (r + rh / 2) / rows;
          if (cy > 0.35) score *= 1.25;
          if (cy > 0.5) score *= 1.15;

          const areaFrac = (rw * cw * rh * ch) / (w * h);
          if (areaFrac < 0.08) score *= 1.15;
          if (areaFrac > 0.35) score *= 0.7;

          candidates.push({
            x: c * cw,
            y: r * ch,
            width: rw * cw,
            height: rh * ch,
            score,
            aspect,
            brightFrac,
          });
        }
      }
    }
  }

  // Also merge contiguous bright runs in lower frame into plate boxes
  for (const brightBox of findBrightBands(bright, w, h)) {
    candidates.push({
      ...brightBox,
      score: 12 + brightBox.width / 20,
      aspect: brightBox.width / Math.max(1, brightBox.height),
      brightFrac: 1,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  const inv = 1 / scale;
  const kept = [];
  for (const box of candidates) {
    const overlaps = kept.some((k) => {
      const ix = Math.max(0, Math.min(box.x + box.width, k._sx + k._sw) - Math.max(box.x, k._sx));
      const iy = Math.max(0, Math.min(box.y + box.height, k._sy + k._sh) - Math.max(box.y, k._sy));
      const inter = ix * iy;
      const union = box.width * box.height + k._sw * k._sh - inter;
      return union > 0 && inter / union > 0.45;
    });
    if (overlaps) continue;

    const padX = box.width * 0.08;
    const padY = box.height * 0.22;
    const x0 = Math.max(0, box.x - padX);
    const y0 = Math.max(0, box.y - padY);
    const x1 = Math.min(w, box.x + box.width + padX);
    const y1 = Math.min(h, box.y + box.height + padY);

    kept.push({
      _sx: box.x,
      _sy: box.y,
      _sw: box.width,
      _sh: box.height,
      x: Math.floor(x0 * inv),
      y: Math.floor(y0 * inv),
      width: Math.floor((x1 - x0) * inv),
      height: Math.floor((y1 - y0) * inv),
      score: box.score,
    });
    if (kept.length >= max) break;
  }

  const bands = [
    { wr: 0.7, hr: 0.18, yFrac: 0.55 },
    { wr: 0.55, hr: 0.14, yFrac: 0.62 },
    { wr: 0.4, hr: 0.12, yFrac: 0.68 },
    { wr: 0.85, hr: 0.22, yFrac: 0.48 },
    { wr: 0.92, hr: 0.36, yFrac: 0.32 },
  ];
  for (const b of bands) {
    const bw = Math.floor(sourceCanvas.width * b.wr);
    const bh = Math.floor(sourceCanvas.height * b.hr);
    const y = Math.min(
      sourceCanvas.height - bh,
      Math.floor(sourceCanvas.height * b.yFrac)
    );
    kept.push({
      x: Math.floor((sourceCanvas.width - bw) / 2),
      y: Math.max(0, y),
      width: bw,
      height: bh,
      score: 2.5,
      fallback: true,
    });
  }

  return kept.map(({ _sx, _sy, _sw, _sh, ...rest }) =>
    expandToPlateShape(rest, sourceCanvas.width, sourceCanvas.height)
  );
}

/** Horizontal bright bands — classic distant yellow/white plates. */
function findBrightBands(bright, w, h) {
  const y0 = Math.floor(h * 0.3);
  const rowFrac = new Float32Array(h);
  for (let y = y0; y < h; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) n += bright[y * w + x];
    rowFrac[y] = n / w;
  }
  const boxes = [];
  let runStart = -1;
  for (let y = y0; y < h; y++) {
    const on = rowFrac[y] > 0.04;
    if (on && runStart < 0) runStart = y;
    if ((!on || y === h - 1) && runStart >= 0) {
      const runEnd = on && y === h - 1 ? y : y - 1;
      const rh = runEnd - runStart + 1;
      if (rh >= 3 && rh <= h * 0.2) {
        // horizontal extent
        let minX = w;
        let maxX = 0;
        for (let yy = runStart; yy <= runEnd; yy++) {
          for (let x = 0; x < w; x++) {
            if (!bright[yy * w + x]) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
        }
        const rw = maxX - minX + 1;
        if (rw > w * 0.05 && rw / rh >= 1.8) {
          boxes.push({ x: minX, y: runStart, width: rw, height: rh });
        }
      }
      runStart = -1;
    }
  }
  return boxes;
}

/** Grow tiny edge hits into a full plate-shaped crop (critical for distance). */
function expandToPlateShape(box, frameW, frameH) {
  if (box.fallback) return box;

  const targetAspect = 4.2; // typical plate width/height
  let { x, y, width, height } = box;
  const cx = x + width / 2;
  const cy = y + height / 2;

  // Minimum size in frame pixels for a readable distant plate crop
  const minH = Math.max(28, Math.floor(frameH * 0.035));
  const minW = Math.max(100, Math.floor(minH * targetAspect));

  if (height < minH || width < minW || width / Math.max(1, height) < 2.2) {
    height = Math.max(height * 1.8, minH);
    width = Math.max(width * 1.8, height * targetAspect, minW);
  } else {
    // Nudge toward plate aspect
    const aspect = width / height;
    if (aspect < 3) {
      width = height * targetAspect;
    } else if (aspect > 6) {
      height = width / targetAspect;
    }
  }

  x = Math.floor(cx - width / 2);
  y = Math.floor(cy - height / 2);
  width = Math.floor(width);
  height = Math.floor(height);

  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x + width > frameW) width = frameW - x;
  if (y + height > frameH) height = frameH - y;

  return { ...box, x, y, width, height };
}

function crop(source, box, minW = 520) {
  const scale = Math.max(1, minW / Math.max(1, box.width));
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(box.width * scale);
  canvas.height = Math.floor(box.height * scale);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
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

function binarizePlate(plateCanvas) {
  const w = plateCanvas.width;
  const h = plateCanvas.height;
  const ctx = plateCanvas.getContext("2d", { willReadFrequently: true });
  const imageData = ctx.getImageData(0, 0, w, h);
  const { data } = imageData;
  const gray = new Uint8ClampedArray(w * h);
  let sum = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += gray[p];
  }
  const mean = sum / gray.length;

  // Determine if plate is light-on-dark or dark-on-light by border vs center
  let border = 0;
  let borderN = 0;
  const m = Math.max(2, Math.floor(Math.min(w, h) * 0.08));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (y < m || y >= h - m || x < m || x >= w - m) {
        border += gray[y * w + x];
        borderN++;
      }
    }
  }
  const borderMean = border / Math.max(1, borderN);
  const darkInkOnLight = borderMean >= mean; // typical white/yellow plate

  const block = Math.max(8, Math.floor(Math.min(w, h) / 10));
  const binary = new Uint8ClampedArray(w * h); // 1 = ink
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      const y0 = Math.max(0, y - block);
      const y1 = Math.min(h - 1, y + block);
      const x0 = Math.max(0, x - block);
      const x1 = Math.min(w - 1, x + block);
      for (let yy = y0; yy <= y1; yy += 2) {
        for (let xx = x0; xx <= x1; xx += 2) {
          s += gray[yy * w + xx];
          n++;
        }
      }
      const local = s / n;
      const darker = gray[y * w + x] < local - 6;
      binary[y * w + x] = darkInkOnLight ? (darker ? 1 : 0) : darker ? 0 : 1;
    }
  }
  return { binary, w, h, darkInkOnLight };
}

function segmentCharacters(binary, w, h) {
  // Focus on middle vertical band (ignore state name header / sticky footer)
  const y0 = Math.floor(h * 0.18);
  const y1 = Math.floor(h * 0.88);
  const colInk = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let ink = 0;
    for (let y = y0; y < y1; y++) ink += binary[y * w + x];
    colInk[x] = ink;
  }

  // Smooth
  const smooth = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    let n = 0;
    for (let k = -2; k <= 2; k++) {
      const xx = x + k;
      if (xx < 0 || xx >= w) continue;
      s += colInk[xx];
      n++;
    }
    smooth[x] = s / n;
  }

  let maxInk = 0;
  for (let i = 0; i < smooth.length; i++) if (smooth[i] > maxInk) maxInk = smooth[i];
  maxInk = Math.max(maxInk, 1);
  const thresh = Math.max((y1 - y0) * 0.08, maxInk * 0.12);
  const regions = [];
  let inRun = false;
  let start = 0;
  for (let x = 0; x < w; x++) {
    const on = smooth[x] >= thresh;
    if (on && !inRun) {
      inRun = true;
      start = x;
    } else if (!on && inRun) {
      inRun = false;
      regions.push({ x0: start, x1: x - 1 });
    }
  }
  if (inRun) regions.push({ x0: start, x1: w - 1 });

  // Merge tiny gaps (broken letters)
  const merged = [];
  for (const r of regions) {
    if (!merged.length) {
      merged.push({ ...r });
      continue;
    }
    const prev = merged[merged.length - 1];
    if (r.x0 - prev.x1 <= Math.max(2, w * 0.012)) {
      prev.x1 = r.x1;
    } else {
      merged.push({ ...r });
    }
  }

  // Split wide blobs that are likely 2+ chars
  const avgW =
    merged.reduce((s, r) => s + (r.x1 - r.x0 + 1), 0) / Math.max(1, merged.length);
  const split = [];
  for (const r of merged) {
    const rw = r.x1 - r.x0 + 1;
    if (rw > avgW * 1.75 && rw > w * 0.12) {
      // split on weakest column near middle
      const mid = (r.x0 + r.x1) >> 1;
      let bestX = mid;
      let bestV = Infinity;
      for (let x = r.x0 + Math.floor(rw * 0.3); x <= r.x1 - Math.floor(rw * 0.3); x++) {
        if (smooth[x] < bestV) {
          bestV = smooth[x];
          bestX = x;
        }
      }
      split.push({ x0: r.x0, x1: bestX });
      split.push({ x0: bestX + 1, x1: r.x1 });
    } else {
      split.push(r);
    }
  }

  const glyphs = [];
  for (const r of split) {
    const rw = r.x1 - r.x0 + 1;
    if (rw < w * 0.02 || rw > w * 0.35) continue;

    // tight vertical bounds
    let top = y1;
    let bot = y0;
    for (let y = y0; y < y1; y++) {
      for (let x = r.x0; x <= r.x1; x++) {
        if (binary[y * w + x]) {
          if (y < top) top = y;
          if (y > bot) bot = y;
        }
      }
    }
    if (bot - top < h * 0.2) continue;

    const padX = Math.max(1, Math.floor(rw * 0.08));
    const padY = Math.max(1, Math.floor((bot - top) * 0.08));
    const gx0 = Math.max(0, r.x0 - padX);
    const gx1 = Math.min(w - 1, r.x1 + padX);
    const gy0 = Math.max(0, top - padY);
    const gy1 = Math.min(h - 1, bot + padY);
    const gw = gx1 - gx0 + 1;
    const gh = gy1 - gy0 + 1;

    const imageData = new ImageData(gw, gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const ink = binary[(gy0 + y) * w + (gx0 + x)];
        const i = (y * gw + x) * 4;
        const v = ink ? 0 : 255;
        imageData.data[i] = v;
        imageData.data[i + 1] = v;
        imageData.data[i + 2] = v;
        imageData.data[i + 3] = 255;
      }
    }
    glyphs.push({ imageData, w: gw, h: gh, x0: gx0, x1: gx1 });
  }

  // Keep plausible plate lengths
  if (glyphs.length > 10) {
    // drop weakest (narrowest outliers)
    return glyphs.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 8).sort((a, b) => a.x0 - b.x0);
  }
  return glyphs;
}

/** Infer letter/digit slots from count — helps ABCO123 vs 1123 style failures. */
function slotPreferences(n) {
  // returns array of "letter" | "digit" | "any"
  if (n === 7) {
    // common: ABC1234 or ABCO123 or 1ABC234
    return ["letter", "letter", "letter", "any", "digit", "digit", "digit"];
  }
  if (n === 6) {
    return ["letter", "letter", "letter", "digit", "digit", "digit"];
  }
  if (n === 8) {
    return ["letter", "letter", "letter", "any", "digit", "digit", "digit", "digit"];
  }
  if (n === 5) {
    return ["letter", "letter", "letter", "digit", "digit"];
  }
  // default: first half letters, second half digits
  const prefs = [];
  const split = Math.ceil(n * 0.5);
  for (let i = 0; i < n; i++) prefs.push(i < split ? "letter" : "digit");
  return prefs;
}

function scorePlateString(text) {
  const t = text.replace(/[^A-Z0-9]/g, "");
  if (t.length < 4 || t.length > 10) return 0;
  let s = 20;
  if (/[A-Z]/.test(t) && /\d/.test(t)) s += 25;
  if (t.length >= 5 && t.length <= 8) s += 15;
  // Prefer having a letter run then digit run (ABCO123)
  if (/^[A-Z]{4}\d{3}$/.test(t)) s += 45; // ABCO123 style
  else if (/^[A-Z]{3}\d{4}$/.test(t)) s += 35; // ABC1234
  else if (/^[A-Z]{2,4}\d{2,5}$/.test(t)) s += 30;
  if (/^\d{1,3}[A-Z]{2,4}\d{0,4}$/.test(t)) s += 20;
  // Penalize all-digit (the failure mode the user hit)
  if (/^\d+$/.test(t)) s -= 40;
  if (/^[A-Z]+$/.test(t)) s -= 20;
  // Penalize digit sitting inside a letter run (A0C0123 etc. already covered)
  if (/[A-Z]0[A-Z]/.test(t) || /[A-Z]1[A-Z]/.test(t)) s -= 10;
  return s;
}

/** Resolve O/0, I/1, B/8, S/5 using neighbor context. */
function contextualize(chars) {
  const out = chars.map((c) => ({ ...c }));
  for (let i = 0; i < out.length; i++) {
    const prev = out[i - 1]?.ch;
    const next = out[i + 1]?.ch;
    const prevLetter = prev && /[A-Z]/.test(prev);
    const nextDigit = next && /\d/.test(next);
    const nextLetter = next && /[A-Z]/.test(next);
    const prevDigit = prev && /\d/.test(prev);

    const runners = out[i].runners || [];
    const pick = (wanted) => runners.find((r) => r.ch === wanted);

    // Between letters and digits → prefer letter form of ambiguous glyphs
    if (prevLetter && nextDigit) {
      if (out[i].ch === "0" && pick("O") && pick("O").score >= out[i].score * 0.85) {
        out[i].ch = "O";
        out[i].score = pick("O").score;
      }
      if (out[i].ch === "1" && pick("I") && pick("I").score >= out[i].score * 0.85) {
        out[i].ch = "I";
        out[i].score = pick("I").score;
      }
      if (out[i].ch === "8" && pick("B") && pick("B").score >= out[i].score * 0.85) {
        out[i].ch = "B";
        out[i].score = pick("B").score;
      }
      if (out[i].ch === "5" && pick("S") && pick("S").score >= out[i].score * 0.85) {
        out[i].ch = "S";
        out[i].score = pick("S").score;
      }
    }

    // Inside digit run → prefer digit form
    if (prevDigit && nextDigit) {
      if (out[i].ch === "O" && pick("0")) {
        out[i].ch = "0";
        out[i].score = pick("0").score;
      }
      if (out[i].ch === "I" && pick("1")) {
        out[i].ch = "1";
        out[i].score = pick("1").score;
      }
      if (out[i].ch === "B" && pick("8") && pick("8").score >= out[i].score * 0.9) {
        out[i].ch = "8";
        out[i].score = pick("8").score;
      }
    }

    // Leading letter run: if first 3 look like letters, 4th ambiguous → letter
    if (i === 3 && out.length >= 7) {
      const head = out.slice(0, 3).every((c) => /[A-Z]/.test(c.ch));
      const tail = out.slice(4).every((c) => /\d/.test(c.ch) || ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "O", "I"].includes(c.ch));
      if (head && tail) {
        if (out[i].ch === "0" && pick("O") && pick("O").score >= out[i].score * 0.8) {
          out[i].ch = "O";
        }
        // D/Q often confused with O in this slot
        if (["D", "Q", "C", "0"].includes(out[i].ch) && pick("O") && pick("O").score >= out[i].score * 0.88) {
          out[i].ch = "O";
          out[i].score = pick("O").score;
        }
      }
    }

    // Open letter before digits: C/D/Q → O when O is close
    if (prevLetter && nextDigit && ["D", "Q", "0"].includes(out[i].ch)) {
      if (pick("O") && pick("O").score >= out[i].score * 0.9) {
        out[i].ch = "O";
        out[i].score = pick("O").score;
      }
    }

    void nextLetter;
  }
  return out;
}

/**
 * Read characters from a plate crop using segmentation + templates.
 */
export function readPlateCrop(plateCanvas) {
  buildTemplates();
  const { binary, w, h } = binarizePlate(plateCanvas);
  const glyphs = segmentCharacters(binary, w, h);
  if (glyphs.length < 4) {
    return { text: "", score: 0, chars: [], glyphCount: glyphs.length };
  }

  const prefs = slotPreferences(glyphs.length);
  const chars = glyphs.map((g, i) => {
    const hit = classifyGlyph(g.imageData, g.w, g.h, prefs[i] || "any");
    return { ...hit, prefer: prefs[i] };
  });

  // Also try alternate layouts and pick best scored string
  const layouts = [prefs];
  if (glyphs.length === 7) {
    layouts.push(["letter", "letter", "letter", "letter", "digit", "digit", "digit"]); // ABCO123
    layouts.push(["letter", "letter", "letter", "digit", "digit", "digit", "digit"]); // ABC1234
    layouts.push(["digit", "letter", "letter", "letter", "digit", "digit", "digit"]);
  }
  if (glyphs.length === 6) {
    layouts.push(["letter", "letter", "any", "digit", "digit", "digit"]);
    layouts.push(["any", "any", "any", "any", "any", "any"]);
  }

  let best = null;
  for (const layout of layouts) {
    const reads = glyphs.map((g, i) => classifyGlyph(g.imageData, g.w, g.h, layout[i] || "any"));
    const fixed = contextualize(reads);
    const text = fixed.map((r) => r.ch).join("");
    const avg = fixed.reduce((s, r) => s + r.score, 0) / fixed.length;
    const total = avg * 70 + scorePlateString(text);
    if (!best || total > best.total) {
      best = { text, score: total, avg, chars: fixed, total };
    }
  }

  return {
    text: best.text,
    score: best.score,
    avg: best.avg,
    chars: best.chars,
    glyphCount: glyphs.length,
  };
}

/**
 * Smooth box tracker — follows plate around the frame.
 */
export class BoxTracker {
  constructor() {
    this.box = null; // {x,y,width,height} in frame pixels
    this.misses = 0;
  }

  update(next, alpha = 0.35) {
    if (!next) {
      this.misses += 1;
      if (this.misses > 8) this.box = null;
      return this.box;
    }
    this.misses = 0;
    if (!this.box) {
      this.box = { ...next };
      return this.box;
    }
    this.box = {
      x: this.box.x * (1 - alpha) + next.x * alpha,
      y: this.box.y * (1 - alpha) + next.y * alpha,
      width: this.box.width * (1 - alpha) + next.width * alpha,
      height: this.box.height * (1 - alpha) + next.height * alpha,
    };
    return this.box;
  }

  reset() {
    this.box = null;
    this.misses = 0;
  }
}
