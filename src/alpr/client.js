/**
 * Local FastALPR client — Detector / Verifier / Auditor.
 */

export async function probeLocalAlpr() {
  try {
    const res = await fetch("/api/local-health");
    if (!res.ok) return false;
    const data = await res.json();
    return !!data.ok;
  } catch {
    return false;
  }
}

function canvasToBlob(canvas, quality = 0.82) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality);
  });
}

function mapApiResponse(data, { mode = "detect" } = {}) {
  const results = Array.isArray(data.results) ? data.results : [];
  const empty = {
    plate: null,
    display: null,
    isLicensePlate: false,
    isPlateShape: false,
    reason: "No plate in frame",
    region: null,
    candidates: [],
    source: "local",
    confirmed: false,
    trusted: false,
    uncertain: false,
    blurry: false,
    plausible: false,
    sharpness: null,
    agree: 0,
    role: mode,
  };
  if (!results.length) return empty;

  const ranked = results
    .map((r) => {
      const plate = String(r.plate || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      const score = Math.round((r.score || 0) * 100);
      const box = r.box
        ? {
            x: r.box.xmin,
            y: r.box.ymin,
            width: r.box.xmax - r.box.xmin,
            height: r.box.ymax - r.box.ymin,
          }
        : null;
      return {
        plate,
        score,
        confidence: score,
        region: box,
        plausible: r.plausible !== false,
        confirmed: !!r.confirmed,
        trusted: !!r.trusted,
        uncertain: !!r.uncertain,
        blurry: !!r.blurry,
        sharpness: r.sharpness ?? null,
        agree: r.agree ?? 0,
        reads: r.reads || [],
        isPlate: r.is_plate !== false && !!box,
      };
    })
    .filter((r) => r.isPlate || r.plate)
    .sort(
      (a, b) =>
        Number(b.trusted) - Number(a.trusted) ||
        Number(b.confirmed) - Number(a.confirmed) ||
        b.score - a.score
    );

  const best = ranked[0];
  const isPlateShape = !!best?.region || !!best?.isPlate;

  let trusted = false;
  if (
    (mode === "verify" || mode === "audit") &&
    best &&
    best.plate.length >= 4 &&
    !best.blurry
  ) {
    if (mode === "audit") {
      trusted =
        best.trusted ||
        (best.confirmed &&
          best.plausible &&
          best.score >= 72 &&
          best.agree >= 3 &&
          (best.sharpness ?? 0) >= 85);
    } else {
      trusted =
        best.trusted ||
        (best.confirmed &&
          best.plausible &&
          best.score >= 62 &&
          best.agree >= 2 &&
          (best.sharpness ?? 0) >= 70);
    }
  }

  let reason;
  if (mode === "detect") {
    reason = isPlateShape
      ? best?.plate
        ? `Detector · plate shape (+ hint ${best.plate})`
        : "Detector · license plate shape"
      : "No plate shape";
  } else if (trusted) {
    reason = `${mode === "audit" ? "Auditor" : "Verifier"} trusted · ${best.score}%`;
  } else if (best?.blurry) {
    reason = `Too blurry (${best.plate || "plate"})`;
  } else if (best?.plate) {
    reason = `${mode === "audit" ? "Auditor" : "Verifier"} · ${best.plate} @ ${best.score}%`;
  } else if (isPlateShape) {
    reason = "Plate shape — numbers unclear";
  } else {
    reason = "No plate";
  }

  return {
    plate: trusted ? best.plate : null,
    display: best?.plate || null,
    confidence: best?.confidence ?? null,
    score: best?.score ?? null,
    region: best?.region || null,
    isLicensePlate: trusted,
    isPlateShape,
    confirmed: !!best?.confirmed,
    trusted,
    uncertain: !!best?.uncertain,
    blurry: !!best?.blurry,
    plausible: !!best?.plausible,
    sharpness: best?.sharpness ?? null,
    agree: best?.agree ?? 0,
    reason,
    role: mode,
    candidates: ranked
      .filter((c) => c.plate)
      .slice(0, 6)
      .map((c) => ({
        compact: c.plate,
        score: c.score,
        isPlateText: c.plausible,
        source: "local",
      })),
    source: "local",
  };
}

export async function readPlateLocal(frameCanvas, opts = {}) {
  let mode = opts.mode || "detect";
  if (opts.careful && mode === "detect") mode = "verify";
  if (mode === "scan") mode = "detect";

  const quality =
    opts.quality ??
    (mode === "audit" ? 0.95 : mode === "verify" ? 0.9 : 0.72);

  const blob = await canvasToBlob(frameCanvas, quality);
  if (!blob) {
    return {
      plate: null,
      isLicensePlate: false,
      isPlateShape: false,
      reason: "Could not encode frame",
      candidates: [],
      role: mode,
    };
  }

  const form = new FormData();
  form.append("upload", blob, "frame.jpg");
  form.append("mode", mode);

  let res;
  try {
    res = await fetch("/api/local-alpr", { method: "POST", body: form });
  } catch {
    return {
      plate: null,
      isLicensePlate: false,
      isPlateShape: false,
      reason: "Local ALPR offline — run npm run alpr",
      candidates: [],
      offline: true,
      role: mode,
    };
  }

  if (!res.ok) {
    if (res.status === 502 || res.status === 504) {
      return {
        plate: null,
        isLicensePlate: false,
        isPlateShape: false,
        reason: "Local ALPR offline — run npm run alpr",
        candidates: [],
        offline: true,
        role: mode,
      };
    }
    const text = await res.text();
    return {
      plate: null,
      isLicensePlate: false,
      isPlateShape: false,
      reason: `ALPR error ${res.status}: ${text.slice(0, 120)}`,
      candidates: [],
      role: mode,
    };
  }

  return mapApiResponse(await res.json(), { mode });
}
