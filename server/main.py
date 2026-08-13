"""
Local ALPR — US-wide plates (all colors incl. black), distance crop/enhance, fast path.
"""

from __future__ import annotations

import io
import re
from contextlib import asynccontextmanager
from dataclasses import dataclass
from threading import Lock
from typing import Any

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image
from fast_alpr import ALPR

alpr: ALPR | None = None
_alpr_lock = Lock()


@dataclass
class Hit:
    x1: int
    y1: int
    x2: int
    y2: int
    det_conf: float
    text: str
    ocr_conf: float


def predict_safe(frame: np.ndarray) -> list:
    assert alpr is not None
    with _alpr_lock:
        return list(alpr.predict(frame) or [])


def hits_from_results(results, y0: int = 0, scale: float = 1.0) -> list[Hit]:
    out: list[Hit] = []
    for r in results:
        box = r.detection.bounding_box
        text, ocr_conf = ocr_score(r)
        out.append(
            Hit(
                x1=int(box.x1 / scale),
                y1=int(box.y1 / scale) + y0,
                x2=int(box.x2 / scale),
                y2=int(box.y2 / scale) + y0,
                det_conf=float(r.detection.confidence),
                text=text,
                ocr_conf=ocr_conf,
            )
        )
    return out

# Broad US plate shapes (Utah + other states / specialty)
US_PLATE_PATTERNS = [
    re.compile(r"^[A-Z]{1,3}\d{1,4}$"),  # ABC1234 / AB12
    re.compile(r"^\d{1,4}[A-Z]{1,3}$"),  # 123ABC
    re.compile(r"^[A-Z]{1,2}\d{1,2}[A-Z]{1,3}$"),  # A12BCD
    re.compile(r"^\d[A-Z]{3}\d{3}$"),  # 1ABC234 style
    re.compile(r"^[A-Z]{3}\d{3,4}$"),  # ABC123 / ABC1234
    re.compile(r"^[A-Z0-9]{5,8}$"),  # general mixed length
]


def clean_plate(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"[^A-Z0-9]", "", str(text).upper())


def is_plausible_us_plate(text: str) -> bool:
    """Accept typical US formats (Utah + other states). Reject junk."""
    t = clean_plate(text)
    if len(t) < 4 or len(t) > 8:
        return False
    if not re.search(r"[A-Z]", t) or not re.search(r"\d", t):
        return False
    if len(set(t)) < 3:
        return False
    if re.fullmatch(r"(.)\1+", t):
        return False
    return any(p.match(t) for p in US_PLATE_PATTERNS)


def box_aspect_ok(x1: int, y1: int, x2: int, y2: int) -> bool:
    w = max(1, x2 - x1)
    h = max(1, y2 - y1)
    aspect = w / h
    return 1.6 <= aspect <= 7.5


def median_brightness(bgr: np.ndarray) -> float:
    if bgr.size == 0:
        return 128.0
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    return float(np.median(gray))


def upscale_min_width(bgr: np.ndarray, target_w: int = 640) -> np.ndarray:
    h, w = bgr.shape[:2]
    scale = max(1.0, target_w / max(1, w))
    # Cap extreme blow-ups (noise)
    scale = min(scale, 8.0)
    if scale <= 1.01:
        return bgr
    return cv2.resize(
        bgr,
        (int(w * scale), int(h * scale)),
        interpolation=cv2.INTER_CUBIC,
    )


def enhance_light_plate(crop: np.ndarray) -> np.ndarray:
    """White / yellow / light specialty plates."""
    crop = upscale_min_width(crop, 640)
    den = cv2.bilateralFilter(crop, 5, 50, 50)
    lab = cv2.cvtColor(den, cv2.COLOR_BGR2LAB)
    l, a, b = cv2.split(lab)
    l2 = cv2.createCLAHE(clipLimit=2.6, tileGridSize=(8, 8)).apply(l)
    out = cv2.cvtColor(cv2.merge([l2, a, b]), cv2.COLOR_LAB2BGR)
    blur = cv2.GaussianBlur(out, (0, 0), 1.0)
    return cv2.addWeighted(out, 1.5, blur, -0.5, 0)


def enhance_dark_plate(crop: np.ndarray) -> np.ndarray:
    """
    Black / dark specialty plates (white or light glyphs on black).
    Invert so OCR sees dark-on-light like a normal plate.
    """
    crop = upscale_min_width(crop, 680)
    den = cv2.bilateralFilter(crop, 5, 45, 45)
    gray = cv2.cvtColor(den, cv2.COLOR_BGR2GRAY)
    # Boost before invert so faint white letters survive
    gray = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(gray)
    inv = cv2.bitwise_not(gray)
    inv = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(inv)
    # Light denoise
    inv = cv2.GaussianBlur(inv, (3, 3), 0)
    return cv2.cvtColor(inv, cv2.COLOR_GRAY2BGR)


def enhance_binary(crop: np.ndarray, invert: bool = False) -> np.ndarray:
    crop = upscale_min_width(crop, 600)
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    if invert:
        gray = cv2.bitwise_not(gray)
    gray = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gray)
    thr = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 31, 7
    )
    return cv2.cvtColor(thr, cv2.COLOR_GRAY2BGR)


def crop_with_pad(
    frame: np.ndarray, x1: int, y1: int, x2: int, y2: int, pad: float = 0.2
) -> np.ndarray:
    h, w = frame.shape[:2]
    bw, bh = x2 - x1, y2 - y1
    px, py = int(bw * pad), int(bh * pad * 1.25)
    xa, ya = max(0, x1 - px), max(0, y1 - py)
    xb, yb = min(w, x2 + px), min(h, y2 + py)
    return frame[ya:yb, xa:xb].copy()


def ocr_score(result) -> tuple[str, float]:
    if not result or not result.ocr:
        return "", 0.0
    text = clean_plate(result.ocr.text)
    conf = 0.0
    if result.ocr.confidence:
        conf = float(sum(result.ocr.confidence) / len(result.ocr.confidence))
    return text, conf


def plate_sharpness(crop: np.ndarray) -> float:
    """Laplacian variance — low means blur / motion smear."""
    if crop.size == 0:
        return 0.0
    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    return float(cv2.Laplacian(gray, cv2.CV_64F).var())


def soft_same_plate(a: str, b: str) -> bool:
    a, b = clean_plate(a), clean_plate(b)
    if not a or not b:
        return False
    if a == b:
        return True
    if abs(len(a) - len(b)) > 1:
        return False
    # Allow 1-char OCR slip at same length
    if len(a) == len(b):
        return sum(1 for x, y in zip(a, b) if x != y) <= 1
    # Allow one insert/delete
    shorter, longer = (a, b) if len(a) < len(b) else (b, a)
    if len(longer) - len(shorter) != 1:
        return False
    i = j = diffs = 0
    while i < len(shorter) and j < len(longer):
        if shorter[i] == longer[j]:
            i += 1
            j += 1
        else:
            diffs += 1
            j += 1
            if diffs > 1:
                return False
    return True


def read_variants(crop: np.ndarray) -> tuple[str, float, str, int, list[str]]:
    """
    Try light / dark / binary variants.
    Returns best text, conf, mode, agreement count, all distinct reads.
    """
    assert alpr is not None
    bright = median_brightness(crop)
    variants: list[tuple[str, np.ndarray]] = []

    if bright < 95:
        variants.append(("dark", enhance_dark_plate(crop)))
        variants.append(("dark-bin", enhance_binary(crop, invert=True)))
        variants.append(("light", enhance_light_plate(crop)))
    elif bright > 150:
        variants.append(("light", enhance_light_plate(crop)))
        variants.append(("light-bin", enhance_binary(crop, invert=False)))
        variants.append(("dark", enhance_dark_plate(crop)))
    else:
        variants.append(("light", enhance_light_plate(crop)))
        variants.append(("dark", enhance_dark_plate(crop)))
        variants.append(("bin", enhance_binary(crop, invert=bright < 120)))

    reads: list[tuple[str, float, str]] = []

    for mode, img in variants:
        try:
            hits = predict_safe(img)
        except Exception:
            continue
        if not hits:
            try:
                pad = 24
                bordered = cv2.copyMakeBorder(
                    img, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(40, 40, 40)
                )
                hits = predict_safe(bordered)
            except Exception:
                continue
        for hit in hits:
            text, conf = ocr_score(hit)
            if not text:
                continue
            score = conf + (0.12 if is_plausible_us_plate(text) else 0.0)
            score += min(0.08, len(text) * 0.01)
            reads.append((text, score, mode))

    if not reads:
        return "", 0.0, "", 0, []

    # Majority / soft-consensus across enhance modes (fights blur misreads)
    buckets: dict[str, list[tuple[float, str]]] = {}
    for text, score, mode in reads:
        key = text
        for existing in list(buckets.keys()):
            if soft_same_plate(existing, text):
                key = existing
                break
        buckets.setdefault(key, []).append((score, mode))

    best_text = ""
    best_conf = -1.0
    best_mode = ""
    best_agree = 0
    for text, items in buckets.items():
        agree = len(items)
        conf = max(s for s, _ in items) + min(0.18, (agree - 1) * 0.08)
        mode = max(items, key=lambda x: x[0])[1]
        if agree > best_agree or (agree == best_agree and conf > best_conf):
            best_agree = agree
            best_conf = conf
            best_text = text
            best_mode = mode

    distinct = sorted({t for t, _, _ in reads})
    return best_text, max(0.0, best_conf), best_mode, best_agree, distinct


def distant_zoom_band(frame: np.ndarray, scale: float = 2.05) -> tuple[np.ndarray, int, float]:
    """Lower bumper band, upscaled — helps far cars."""
    h, w = frame.shape[:2]
    y0 = int(h * 0.28)
    band = frame[y0:h, :].copy()
    zoomed = cv2.resize(
        band,
        (int(w * scale), int(band.shape[0] * scale)),
        interpolation=cv2.INTER_CUBIC,
    )
    return zoomed, y0, scale


def frame_for_dark_detect(frame: np.ndarray) -> np.ndarray:
    """
    Make black plates look like light plates so the detector notices them.
    Coordinates stay the same as the original frame.
    """
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    gray = cv2.createCLAHE(clipLimit=2.8, tileGridSize=(8, 8)).apply(gray)
    inv = cv2.bitwise_not(gray)
    return cv2.cvtColor(inv, cv2.COLOR_GRAY2BGR)


def collect_hits(frame: np.ndarray, thorough: bool = False) -> list[Hit]:
    """
    Scanner (thorough=False): full + zoom; dark only if needed.
    Verifier (thorough=True): always run dark/invert too for black plates.
    """
    hits = hits_from_results(predict_safe(frame))
    zoom, y0, scale = distant_zoom_band(frame, scale=2.05 if not thorough else 2.35)
    hits.extend(hits_from_results(predict_safe(zoom), y0, scale))

    need_dark = thorough or (not hits) or max(h.det_conf for h in hits) < 0.38
    if not need_dark:
        band = frame[int(frame.shape[0] * 0.45) :, :]
        need_dark = median_brightness(band) < 90

    if need_dark:
        dark_view = frame_for_dark_detect(frame)
        hits.extend(hits_from_results(predict_safe(dark_view)))
        zoom_dark = frame_for_dark_detect(zoom)
        hits.extend(hits_from_results(predict_safe(zoom_dark), y0, scale))

    return hits


def read_variants_verify(crop: np.ndarray) -> tuple[str, float, str, int, list[str]]:
    """Extra enhance paths for the background verifier."""
    assert alpr is not None
    bright = median_brightness(crop)
    variants: list[tuple[str, np.ndarray]] = [
        ("light", enhance_light_plate(crop)),
        ("dark", enhance_dark_plate(crop)),
        ("bin", enhance_binary(crop, invert=bright < 120)),
        ("bin-inv", enhance_binary(crop, invert=bright >= 120)),
    ]
    # Heavy upscale path for distant / small glyphs
    big = upscale_min_width(crop, 820)
    variants.append(("light-hi", enhance_light_plate(big)))
    variants.append(("dark-hi", enhance_dark_plate(big)))

    reads: list[tuple[str, float, str]] = []
    for mode, img in variants:
        try:
            hits = predict_safe(img)
        except Exception:
            continue
        if not hits:
            try:
                pad = 28
                bordered = cv2.copyMakeBorder(
                    img, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(40, 40, 40)
                )
                hits = predict_safe(bordered)
            except Exception:
                continue
        for hit in hits:
            text, conf = ocr_score(hit)
            if not text:
                continue
            score = conf + (0.14 if is_plausible_us_plate(text) else 0.0)
            score += min(0.1, len(text) * 0.012)
            reads.append((text, score, mode))

    if not reads:
        return "", 0.0, "", 0, []

    buckets: dict[str, list[tuple[float, str]]] = {}
    for text, score, mode in reads:
        key = text
        for existing in list(buckets.keys()):
            if soft_same_plate(existing, text):
                key = existing
                break
        buckets.setdefault(key, []).append((score, mode))

    best_text = ""
    best_conf = -1.0
    best_mode = ""
    best_agree = 0
    for text, items in buckets.items():
        agree = len(items)
        conf = max(s for s, _ in items) + min(0.22, (agree - 1) * 0.07)
        mode = max(items, key=lambda x: x[0])[1]
        if agree > best_agree or (agree == best_agree and conf > best_conf):
            best_agree = agree
            best_conf = conf
            best_text = text
            best_mode = mode

    distinct = sorted({t for t, _, _ in reads})
    return best_text, max(0.0, best_conf), best_mode, best_agree, distinct


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global alpr
    # 384 = fast for moving cars; OCR model stays the stronger global one
    alpr = ALPR(
        detector_model="yolo-v9-t-384-license-plate-end2end",
        ocr_model="cct-s-v2-global-model",
        detector_conf_thresh=0.14,
        ocr_device="cpu",
        detector_providers=["CPUExecutionProvider"],
        ocr_providers=["CPUExecutionProvider"],
    )
    warm = np.full((360, 640, 3), 40, dtype=np.uint8)
    warm[150:210, 200:440] = (30, 30, 30)  # dark plate warm
    cv2.putText(
        warm, "AB12C", (220, 195), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (240, 240, 240), 2
    )
    try:
        alpr.predict(warm)
    except Exception:
        pass
    yield


app = FastAPI(title="PlateScan Local ALPR", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "engine": "fast-alpr",
        "ready": alpr is not None,
        "features": [
            "us-plates",
            "black-plates",
            "distance-zoom",
            "multi-enhance",
            "blur-gate",
            "variant-consensus",
            "detector",
            "verifier",
            "auditor",
        ],
        "creator": "Crossley Clark",
        "product": "PlateScan",
    }


@app.post("/v1/plate-reader")
async def plate_reader(
    upload: UploadFile = File(...),
    mode: str = Form("detect"),
) -> dict[str, Any]:
    if alpr is None:
        return {"results": [], "error": "ALPR not ready"}

    role = (mode or "detect").strip().lower()
    if role in ("scan", "detect"):
        role = "detect"
    elif role not in ("verify", "audit"):
        role = "detect"
    thorough = role in ("verify", "audit")
    detect_only = role == "detect"

    raw = await upload.read()
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    frame = np.array(img)[:, :, ::-1].copy()
    fh, fw = frame.shape[:2]

    detections = collect_hits(frame, thorough=thorough)

    # Deduplicate overlapping boxes
    kept: list[Hit] = []
    for r in sorted(detections, key=lambda x: x.det_conf, reverse=True):
        x1, y1, x2, y2 = r.x1, r.y1, r.x2, r.y2
        if not box_aspect_ok(x1, y1, x2, y2):
            continue
        area = (x2 - x1) * (y2 - y1)
        if area > fw * fh * 0.4 or area < 80:
            continue
        if r.det_conf < (0.16 if detect_only else 0.12):
            continue
        overlap = False
        for k in kept:
            ix = max(0, min(x2, k.x2) - max(x1, k.x1))
            iy = max(0, min(y2, k.y2) - max(y1, k.y1))
            inter = ix * iy
            union = area + (k.x2 - k.x1) * (k.y2 - k.y1) - inter
            if union > 0 and inter / union > 0.45:
                overlap = True
                break
        if not overlap:
            kept.append(r)

    out: list[dict[str, Any]] = []
    for r in kept[:5]:
        x1, y1, x2, y2 = r.x1, r.y1, r.x2, r.y2
        det_conf = r.det_conf
        raw_text, raw_ocr = r.text, r.ocr_conf

        crop = crop_with_pad(
            frame, x1, y1, x2, y2, pad=0.2 if detect_only else (0.3 if role == "audit" else 0.28)
        )
        if crop.size == 0:
            continue

        # Detector: plate shape only — skip heavy OCR so live scan stays fast
        if detect_only:
            out.append(
                {
                    "plate": clean_plate(raw_text) or "",
                    "score": float(min(1.0, det_conf + 0.15)),
                    "dscore": det_conf,
                    "box": {"xmin": x1, "ymin": y1, "xmax": x2, "ymax": y2},
                    "region": {"code": "us", "score": 1.0},
                    "plausible": bool(raw_text and is_plausible_us_plate(raw_text)),
                    "enhanced": False,
                    "mode": "detect",
                    "dark_plate": False,
                    "sharpness": round(plate_sharpness(crop), 1),
                    "agree": 0,
                    "reads": [clean_plate(raw_text)] if raw_text else [],
                    "uncertain": True,
                    "confirmed": False,
                    "trusted": False,
                    "blurry": False,
                    "is_plate": True,
                    "role": "detect",
                }
            )
            continue

        if role == "audit":
            refined_text, refined_ocr, enh_mode, agree, distinct = read_variants_verify(
                crop
            )
        else:
            refined_text, refined_ocr, enh_mode, agree, distinct = read_variants(crop)
        sharp = plate_sharpness(crop)

        final_text = refined_text or raw_text
        final_ocr = refined_ocr if refined_text else raw_ocr
        if not refined_text:
            agree = 1 if raw_text else 0
            distinct = [raw_text] if raw_text else []

        if not final_text:
            # Still a plate shape for verifier/auditor context
            out.append(
                {
                    "plate": "",
                    "score": float(det_conf * 0.5),
                    "dscore": det_conf,
                    "box": {"xmin": x1, "ymin": y1, "xmax": x2, "ymax": y2},
                    "region": {"code": "us", "score": 1.0},
                    "plausible": False,
                    "enhanced": True,
                    "mode": enh_mode or "raw",
                    "dark_plate": False,
                    "sharpness": round(sharp, 1),
                    "agree": 0,
                    "reads": [],
                    "uncertain": True,
                    "confirmed": False,
                    "trusted": False,
                    "blurry": sharp < 45.0,
                    "is_plate": True,
                    "role": role,
                }
            )
            continue

        plausible = is_plausible_us_plate(final_text)
        looks_like_plate = (
            box_aspect_ok(x1, y1, x2, y2)
            and det_conf >= 0.18
            and (plausible or (agree >= 2 and det_conf >= 0.45))
        )

        too_blurry = sharp < 45.0
        weak_consensus = agree < 2 and len(distinct) >= 2
        uncertain = too_blurry or weak_consensus or (agree < 2 and sharp < 90.0)

        if not plausible and det_conf < 0.45 and final_ocr < 0.6 and role != "audit":
            continue

        score = (det_conf * 0.28) + (min(final_ocr, 1.0) * 0.72)
        if plausible:
            score = min(1.0, score + 0.1)
        if enh_mode.startswith("dark"):
            score = min(1.0, score + 0.03)
        if agree >= 2:
            score = min(1.0, score + 0.06)
        if agree >= 3:
            score = min(1.0, score + 0.05)
        if too_blurry:
            score *= 0.55
        elif sharp < 80:
            score *= 0.82

        confirmed = (
            looks_like_plate
            and plausible
            and not too_blurry
            and agree >= 2
            and score >= 0.48
        )
        if (
            not confirmed
            and looks_like_plate
            and plausible
            and sharp >= 120
            and agree >= 1
            and score >= 0.62
            and not weak_consensus
        ):
            confirmed = True

        trusted = False
        if role == "verify":
            trusted = (
                confirmed
                and plausible
                and not too_blurry
                and agree >= 2
                and sharp >= 70
                and score >= 0.55
                and not weak_consensus
            )
        elif role == "audit":
            # Auditor is stricter — only auto-trust very clear agreement
            trusted = (
                confirmed
                and plausible
                and not too_blurry
                and agree >= 3
                and sharp >= 85
                and score >= 0.62
                and not weak_consensus
            )

        out.append(
            {
                "plate": final_text,
                "score": float(score),
                "dscore": det_conf,
                "box": {"xmin": x1, "ymin": y1, "xmax": x2, "ymax": y2},
                "region": {"code": "us", "score": 1.0},
                "plausible": plausible,
                "enhanced": True,
                "mode": enh_mode or "raw",
                "dark_plate": enh_mode.startswith("dark") if enh_mode else False,
                "sharpness": round(sharp, 1),
                "agree": agree,
                "reads": distinct[:8],
                "uncertain": uncertain and not trusted,
                "confirmed": confirmed,
                "trusted": trusted,
                "blurry": too_blurry,
                "is_plate": True,
                "role": role,
            }
        )

    out.sort(
        key=lambda x: (
            x.get("trusted", False),
            x.get("confirmed", False),
            x.get("is_plate", False),
            x["score"],
        ),
        reverse=True,
    )
    return {"results": out, "engine": "fast-alpr-local-us", "role": role}