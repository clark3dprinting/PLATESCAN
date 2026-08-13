import "./styles/app.css";
import {
  frameFromVideo,
  imageToCanvas,
  PlateLock,
  drawOverlay,
  BoxTracker,
} from "./camera/scanner.js";
import { readPlateLocal, probeLocalAlpr } from "./alpr/client.js";
import {
  FrameRingBuffer,
  ReviewQueue,
  verifyPassFrames,
  auditPassFrames,
  buildPreviewClip,
} from "./alpr/pipeline.js";
import {
  saveSighting,
  searchCaptures,
  pickSaveFolder,
  getSessionFolder,
  writeBlobToFolder,
  updateRecordPlate,
  deleteRecords,
  deleteByPlate,
  libraryStats,
  getCorrectionCount,
  rememberCorrection,
} from "./data/storage.js";
import { extensionForMime } from "./camera/recorder.js";
import { normalizePlate } from "./camera/scanner.js";
import {
  CREATOR,
  ensureCreatorMark,
  watchCreatorMark,
  printConsoleBanner,
} from "./brand/credit.js";

const app = document.querySelector("#app");

app.innerHTML = `
  <header class="top">
    <div>
      <p class="eyebrow">Local driveway ALPR</p>
      <h1 class="brand">PlateScan</h1>
      <p class="byline">${CREATOR.notice}</p>
    </div>
    <div class="badge" id="engineBadge">ALPR…</div>
  </header>

  <p class="lede">Three stages: <strong>Detector</strong> spots plates live, <strong>Verifier</strong> rewinds RAM history for numbers, <strong>Auditor</strong> slow-checks until it’s sure — or asks you.</p>

  <section class="stats" id="statsBar" aria-label="Session stats">
    <div><span>Detected</span><strong id="statDetected">0</strong></div>
    <div><span>Verified</span><strong id="statChecked">0</strong></div>
    <div><span>Accepted</span><strong id="statTrusted">0</strong></div>
    <div><span>Rejected</span><strong id="statRejected">0</strong></div>
    <div><span>Corrected</span><strong id="statCorrected">0</strong></div>
    <div class="stat-live"><span>Queues</span><strong id="statChecking">Idle</strong></div>
  </section>

  <section class="search-bar">
    <input id="search" type="search" placeholder='Search a plate — e.g. "A123BC"' autocomplete="off" />
    <button type="button" id="searchBtn" class="accent">Find</button>
  </section>

  <main class="stage">
    <section class="live-col">
      <div class="viewer" id="viewer">
        <div class="idle" id="idle">
          <div>Camera offline</div>
          <div>Run <code>npm run alpr</code>, then Start</div>
        </div>
        <video id="video" playsinline muted hidden></video>
        <img class="preview" id="preview" alt="" hidden />
        <canvas class="overlay" id="overlay" hidden></canvas>
        <div class="rec-pill" id="recPill" hidden>LIVE</div>
        <button type="button" class="fs-btn" id="liveFs" title="Fullscreen live view">Fullscreen</button>
      </div>
      <div class="controls">
        <button type="button" id="startCam" class="accent">Start</button>
        <button type="button" id="stopCam" class="secondary" disabled>Stop</button>
        <label class="file-btn">Upload<input id="file" type="file" accept="image/*" /></label>
        <button type="button" id="pickFolder" class="secondary">Save folder</button>
      </div>
      <p class="hint" id="settingsStatus">Checking local ALPR…</p>
    </section>

    <aside class="panel">
      <h2>Now</h2>
      <div class="engines">
        <div class="engine-row"><span>Detector</span><strong id="scannerStatus">Idle</strong></div>
        <div class="engine-row"><span>Verifier</span><strong id="verifierStatus">Idle</strong></div>
        <div class="engine-row"><span>Auditor</span><strong id="auditorStatus">Idle</strong></div>
      </div>
      <div class="verdict idle" id="verdict">Idle</div>
      <div class="plate-readout empty" id="plate">WAITING</div>
      <p class="status" id="status">Start watching to log drive-bys.</p>
      <div class="meta">
        <span>Vehicle <strong id="vehicle">—</strong></span>
        <span>Score <strong id="score">—</strong></span>
        <span>Trusted <strong id="seenCount">0</strong></span>
      </div>
      <h2 class="subh">This session</h2>
      <ul class="candidates" id="sessionList">
        <li><span>No vehicles yet</span><span>—</span></li>
      </ul>
    </aside>
  </main>

  <section class="library">
    <div class="lib-head">
      <div>
        <h2>Drive-bys</h2>
        <span class="meta" id="resultCount"></span>
      </div>
      <div class="lib-actions">
        <button type="button" id="selectAllBtn" class="ghost">Select all</button>
        <button type="button" id="clearSelBtn" class="ghost">Clear</button>
        <button type="button" id="deleteSelBtn" class="danger" disabled>Delete selected</button>
      </div>
    </div>
    <div class="grid" id="saves"></div>
  </section>

  <div class="lightbox" id="lightbox" hidden>
    <div class="lightbox-inner">
      <div class="lightbox-bar">
        <button type="button" class="ghost" id="lbClose">Close</button>
        <button type="button" class="ghost" id="lbFs">Fullscreen</button>
        <button type="button" class="danger ghost" id="lbDelete">Delete</button>
      </div>
      <video id="lbVideo" controls playsinline hidden></video>
      <img id="lbImage" alt="" hidden />
      <div class="lightbox-edit">
        <label>
          Plate
          <input id="lbPlate" type="text" maxlength="10" autocomplete="off" spellcheck="false" />
        </label>
        <button type="button" id="lbSavePlate" class="accent">Save correction</button>
        <button type="button" id="lbDeletePlate" class="secondary">Delete all with this plate</button>
      </div>
      <div class="lightbox-meta" id="lbMeta"></div>
    </div>
  </div>

  <div class="ask-modal" id="askModal" hidden>
    <div class="ask-inner">
      <h3>Auditor needs a check</h3>
      <p id="askReason">Confirm this plate?</p>
      <div class="ask-preview" id="askPreview"></div>
      <label class="ask-label">
        Plate
        <input id="askPlate" type="text" maxlength="10" autocomplete="off" spellcheck="false" />
      </label>
      <div class="ask-choices" id="askChoices"></div>
      <div class="ask-actions">
        <button type="button" id="askAccept" class="accent">Accept</button>
        <button type="button" id="askReject" class="danger">Delete</button>
      </div>
    </div>
  </div>
`;

const video = document.querySelector("#video");
const preview = document.querySelector("#preview");
const overlay = document.querySelector("#overlay");
const idle = document.querySelector("#idle");
const recPill = document.querySelector("#recPill");
const startCamBtn = document.querySelector("#startCam");
const stopCamBtn = document.querySelector("#stopCam");
const pickFolderBtn = document.querySelector("#pickFolder");
const fileInput = document.querySelector("#file");
const searchInput = document.querySelector("#search");
const searchBtn = document.querySelector("#searchBtn");
const plateEl = document.querySelector("#plate");
const statusEl = document.querySelector("#status");
const scoreEl = document.querySelector("#score");
const vehicleEl = document.querySelector("#vehicle");
const seenCountEl = document.querySelector("#seenCount");
const sessionListEl = document.querySelector("#sessionList");
const savesEl = document.querySelector("#saves");
const resultCountEl = document.querySelector("#resultCount");
const verdictEl = document.querySelector("#verdict");
const scannerStatusEl = document.querySelector("#scannerStatus");
const verifierStatusEl = document.querySelector("#verifierStatus");
const auditorStatusEl = document.querySelector("#auditorStatus");
const settingsStatus = document.querySelector("#settingsStatus");
const engineBadge = document.querySelector("#engineBadge");
const liveFsBtn = document.querySelector("#liveFs");
const lightbox = document.querySelector("#lightbox");
const lbClose = document.querySelector("#lbClose");
const lbFs = document.querySelector("#lbFs");
const lbVideo = document.querySelector("#lbVideo");
const lbImage = document.querySelector("#lbImage");
const lbMeta = document.querySelector("#lbMeta");
const lbPlate = document.querySelector("#lbPlate");
const lbSavePlate = document.querySelector("#lbSavePlate");
const lbDelete = document.querySelector("#lbDelete");
const lbDeletePlate = document.querySelector("#lbDeletePlate");
const selectAllBtn = document.querySelector("#selectAllBtn");
const clearSelBtn = document.querySelector("#clearSelBtn");
const deleteSelBtn = document.querySelector("#deleteSelBtn");
const statDetected = document.querySelector("#statDetected");
const statChecked = document.querySelector("#statChecked");
const statTrusted = document.querySelector("#statTrusted");
const statRejected = document.querySelector("#statRejected");
const statCorrected = document.querySelector("#statCorrected");
const statChecking = document.querySelector("#statChecking");
const askModal = document.querySelector("#askModal");
const askReason = document.querySelector("#askReason");
const askPlate = document.querySelector("#askPlate");
const askChoices = document.querySelector("#askChoices");
const askPreview = document.querySelector("#askPreview");
const askAccept = document.querySelector("#askAccept");
const askReject = document.querySelector("#askReject");

const ring = new FrameRingBuffer({ maxMs: 22000, maxFrames: 160 });
const verifyQueue = new ReviewQueue("Verifier");
const auditQueue = new ReviewQueue("Auditor");
const lock = new PlateLock({ needVotes: 2, ttlMs: 4200 });
const tracker = new BoxTracker();

let stream = null;
let watching = false;
let raf = 0;
let loopTimer = 0;
let bufferTimer = 0;
let overlayLabel = null;
let frameSize = null;
let objectUrls = [];
let sessionLog = [];
/** @type {any[]} RAM-only previews for this session (not written to disk) */
let sessionPreviews = [];
let seenCount = 0;
let lastQuery = "";
let lastSighting = { plate: null, at: 0 };
let libraryRows = [];
let pass = null;
let vehicleCount = 0;
let lightboxRow = null;
/** @type {Set<string>} */
let selectedIds = new Set();
const vStats = {
  detected: 0,
  checked: 0,
  trusted: 0,
  rejected: 0,
  frames: 0,
};
/** @type {null | { resolve: Function, frames: any[], row: any, closedPass: any }} */
let pendingAsk = null;

async function refreshEngineUi() {
  const up = await probeLocalAlpr();
  engineBadge.textContent = up ? "Local · on" : "Local · offline";
  engineBadge.classList.toggle("ok", up);
  settingsStatus.innerHTML = up
    ? "Local ALPR ready."
    : 'ALPR offline — run <code>npm run alpr</code> in another terminal.';
  settingsStatus.className = `hint ${up ? "ok" : "err"}`;
  return up;
}

function setStatus(message, kind = "") {
  statusEl.textContent = message;
  statusEl.className = `status ${kind}`.trim();
}

function setVerdict(state, text) {
  const labels = {
    idle: "Idle",
    watching: "Watching…",
    reading: "Reading…",
    locked: "Locked",
    lost: "Left frame",
  };
  verdictEl.textContent = text || labels[state] || state;
  verdictEl.className = `verdict ${state}`;
}

function showPlate(text, emptyText = "WAITING") {
  if (!text) {
    plateEl.textContent = emptyText;
    plateEl.classList.add("empty");
    return;
  }
  plateEl.textContent = text;
  plateEl.classList.remove("empty");
}

function renderSessionList() {
  if (!sessionLog.length) {
    sessionListEl.innerHTML = `<li><span>No vehicles yet</span><span>—</span></li>`;
    return;
  }
  sessionListEl.innerHTML = sessionLog
    .slice()
    .reverse()
    .map((s) => {
      const tag = s.auditing
        ? "audit…"
        : s.reviewing
          ? "verify…"
          : s.skipped
            ? "skipped"
            : s.open
              ? "LIVE"
              : "ok";
      return `<li><span>V${s.vehicleNum} · ${s.plate}</span><span>${tag}</span></li>`;
    })
    .join("");
}

function formatBytes(n) {
  if (!n) return "";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function thumbFromCanvas(canvas) {
  return new Promise((resolve) => {
    const small = document.createElement("canvas");
    const scale = Math.min(1, 640 / canvas.width);
    small.width = Math.floor(canvas.width * scale);
    small.height = Math.floor(canvas.height * scale);
    small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
    small.toBlob((b) => resolve(b), "image/jpeg", 0.82);
  });
}

async function logDriveBy(plate, score, frameOrBlob) {
  const now = Date.now();
  if (lastSighting.plate === plate && now - lastSighting.at < 40000) return;
  lastSighting = { plate, at: now };
  let thumb = null;
  if (frameOrBlob instanceof Blob) {
    thumb = frameOrBlob;
  } else if (frameOrBlob) {
    thumb = await thumbFromCanvas(frameOrBlob);
  }
  await saveSighting({ plate, score, thumbBlob: thumb, note: "Drove by" });
  await refreshLibrary(lastQuery);
}

function paintOverlay() {
  if (!stream) return;
  const viewer = document.querySelector("#viewer");
  overlay.width = viewer.clientWidth;
  overlay.height = viewer.clientHeight;
  drawOverlay(
    overlay.getContext("2d"),
    overlay.width,
    overlay.height,
    overlayLabel,
    video,
    frameSize
  );
  raf = requestAnimationFrame(paintOverlay);
}

function setOverlay(partial) {
  const box = tracker.box;
  overlayLabel = {
    plate: null,
    locked: false,
    vehicleNum: null,
    box,
    ...partial,
    box: partial.box !== undefined ? partial.box : box,
  };
}

async function persistClip(clip, extras = {}) {
  // Optional folder export only — no IndexedDB video by default
  if (!clip?.blob) return;
  const folder = getSessionFolder();
  if (!folder) return;
  try {
    const ext = extensionForMime(clip.mimeType);
    await writeBlobToFolder(
      folder,
      `vehicle-${clip.vehicleNum}-${clip.plate}-${Date.now()}.${ext}`,
      clip.blob
    );
  } catch (err) {
    console.error(err);
  }
}

function renderStats() {
  if (statDetected) statDetected.textContent = String(vStats.detected);
  statChecked.textContent = String(vStats.checked);
  statTrusted.textContent = String(vStats.trusted);
  statRejected.textContent = String(vStats.rejected);
  statCorrected.textContent = String(getCorrectionCount());
  const q = verifyQueue.pending + auditQueue.pending;
  if (!q) statChecking.textContent = "Idle";
  else statChecking.textContent = `V${verifyQueue.pending} · A${auditQueue.pending}`;
}

function setScannerStatus(text) {
  if (scannerStatusEl) scannerStatusEl.textContent = text;
}

function setVerifierStatus(text) {
  if (verifierStatusEl) verifierStatusEl.textContent = text;
  renderStats();
}

function setAuditorStatus(text) {
  if (auditorStatusEl) auditorStatusEl.textContent = text;
  renderStats();
}

verifyQueue.onUpdate = (_n, text) => setVerifierStatus(text);
auditQueue.onUpdate = (_n, text) => setAuditorStatus(text);

async function refreshStatsBar() {
  try {
    const lib = await libraryStats();
    if (lib.corrections > getCorrectionCount()) {
      statCorrected.textContent = String(lib.corrections);
    } else {
      statCorrected.textContent = String(getCorrectionCount());
    }
  } catch {
    statCorrected.textContent = String(getCorrectionCount());
  }
  renderStats();
}

function updateSelectUi() {
  const n = selectedIds.size;
  deleteSelBtn.disabled = n === 0;
  deleteSelBtn.textContent = n ? `Delete selected (${n})` : "Delete selected";
}

function openLightbox(row) {
  lightboxRow = row;
  const url = row._url;
  lbVideo.pause();
  lbVideo.removeAttribute("src");
  lbVideo.hidden = true;
  lbImage.hidden = true;

  const isVideo = String(row.mimeType || "").startsWith("video");
  const when = new Date(row.createdAt).toLocaleString();
  const kind = row.ephemeral
    ? "Preview (session)"
    : isVideo
      ? "Video"
      : "Drive-by";
  const corrected = row.corrected
    ? ` · corrected from ${row.originalPlate || "?"}`
    : "";
  lbMeta.textContent = `${kind} · ${when}${corrected}`;
  lbPlate.value = row.plate || "";

  if (isVideo && url) {
    lbVideo.src = url;
    lbVideo.hidden = false;
    lbVideo.play().catch(() => {});
  } else if (url) {
    lbImage.src = url;
    lbImage.hidden = false;
  }

  lightbox.hidden = false;
  document.body.classList.add("lb-open");
}

function closeLightbox() {
  lbVideo.pause();
  lightbox.hidden = true;
  document.body.classList.remove("lb-open");
  lightboxRow = null;
}

async function enterFullscreen(el) {
  if (!el) return;
  try {
    if (el.requestFullscreen) await el.requestFullscreen();
    else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
  } catch (err) {
    console.error(err);
  }
}

async function refreshLibrary(query = lastQuery) {
  lastQuery = query;
  objectUrls.forEach((u) => URL.revokeObjectURL(u));
  objectUrls = [];

  const stored = await searchCaptures(query);
  const q = normalizePlate(query || "");
  const ram = sessionPreviews.filter(
    (p) => !q || normalizePlate(p.plate).includes(q)
  );

  const merged = [...ram, ...stored].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );

  libraryRows = merged.map((r) => {
    const url = r.blob ? URL.createObjectURL(r.blob) : "";
    if (url) objectUrls.push(url);
    return { ...r, _url: url };
  });

  // Drop selections that no longer exist
  const alive = new Set(libraryRows.map((r) => r.id));
  selectedIds = new Set([...selectedIds].filter((id) => alive.has(id)));
  updateSelectUi();

  resultCountEl.textContent = query
    ? `${libraryRows.length} match${libraryRows.length === 1 ? "" : "es"}`
    : `${libraryRows.length} total`;

  if (!libraryRows.length) {
    savesEl.innerHTML = `<p class="empty-save">${
      query ? "Nothing matched that plate." : "No drive-bys yet."
    }</p>`;
    await refreshStatsBar();
    return;
  }

  savesEl.innerHTML = libraryRows
    .map((r, i) => {
      const when = new Date(r.createdAt).toLocaleString();
      const isVideo = String(r.mimeType || "").startsWith("video");
      const label = r.ephemeral
        ? "Preview"
        : isVideo
          ? "Video"
          : "Snapshot";
      const checked = selectedIds.has(r.id) ? "checked" : "";
      const selected = selectedIds.has(r.id) ? " selected" : "";
      const badge = r.corrected ? `<em class="fix-badge">Fixed</em>` : "";
      const media = !r._url
        ? `<div class="card-media empty"></div>`
        : isVideo
          ? `<video class="card-media" src="${r._url}" muted playsinline preload="metadata"></video>`
          : `<img class="card-media" src="${r._url}" alt="${r.plate}" />`;
      return `<article class="card${selected}" data-idx="${i}" data-id="${r.id}" data-plate="${r.plate}">
        <label class="card-check" title="Select">
          <input type="checkbox" data-sel="${i}" ${checked} />
        </label>
        <button type="button" class="card-open" data-open="${i}">
          ${media}
          <div class="card-body">
            <strong>${r.plate}${badge}</strong>
            <span>${label} · ${when}</span>
            <span class="card-cta">Open · Edit plate</span>
          </div>
        </button>
        <button type="button" class="card-plate-del" data-del-plate="${r.plate}" title="Delete all with this plate">All</button>
      </article>`;
    })
    .join("");

  await refreshStatsBar();
}

function touchPass(hintPlate) {
  const now = Date.now();
  if (!pass) {
    vehicleCount += 1;
    vStats.detected += 1;
    renderStats();
    pass = {
      firstT: now - 800,
      lastT: now,
      hint: hintPlate || null,
      vehicleNum: vehicleCount,
    };
    sessionLog.push({
      plate: hintPlate || "PLATE",
      vehicleNum: pass.vehicleNum,
      open: true,
      reviewing: false,
      auditing: false,
      skipped: false,
    });
    renderSessionList();
    vehicleEl.textContent = `V${pass.vehicleNum}`;
  } else {
    pass.lastT = now;
    if (hintPlate) pass.hint = hintPlate;
    const row = sessionLog.find((s) => s.vehicleNum === pass.vehicleNum && s.open);
    if (row && hintPlate) row.plate = hintPlate;
    renderSessionList();
  }
}

function askUser(audit, frames, row, closedPass) {
  return new Promise((resolve) => {
    pendingAsk = { resolve, frames, row, closedPass, audit };
    askReason.textContent = audit.reason || "Confirm this plate?";
    askPlate.value = audit.plate || "";
    askChoices.innerHTML = (audit.candidates || [])
      .map(
        (c) =>
          `<button type="button" class="ghost ask-chip" data-plate="${c.plate || c.compact}">${c.plate || c.compact}</button>`
      )
      .join("");
    askPreview.innerHTML = "";
    if (audit.bestFrame?.blob) {
      const url = URL.createObjectURL(audit.bestFrame.blob);
      askPreview.innerHTML = `<img src="${url}" alt="plate frame" />`;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    askModal.hidden = false;
  });
}

async function finalizeAccepted(plate, score, frames, closedPass, row, bestFrame) {
  if (row) {
    row.plate = plate;
    row.skipped = false;
    row.auditing = false;
    row.reviewing = false;
  }
  renderSessionList();
  vStats.trusted += 1;
  renderStats();
  seenCount += 1;
  seenCountEl.textContent = String(seenCount);
  showPlate(plate);
  scoreEl.textContent = String(score ?? "—");
  setVerdict("locked");
  setAuditorStatus(`Accepted ${plate}`);
  setStatus(`Accepted ${plate}`, "ok");

  let thumbBlob = bestFrame?.blob || null;
  await logDriveBy(plate, score, thumbBlob);

  const preview = await buildPreviewClip(frames, { fps: 5 });
  if (preview?.blob) {
    sessionPreviews.unshift({
      id: `ram-${Date.now()}-${plate}`,
      type: "preview",
      ephemeral: true,
      plate,
      score,
      createdAt: Date.now(),
      mimeType: preview.mimeType,
      blob: preview.blob,
      vehicleNum: closedPass.vehicleNum,
    });
    while (sessionPreviews.length > 24) sessionPreviews.pop();
    await persistClip({
      blob: preview.blob,
      plate,
      vehicleNum: closedPass.vehicleNum,
      mimeType: preview.mimeType,
    });
    await refreshLibrary(lastQuery);
  }
}

function enqueuePassReview(closedPass) {
  if (!closedPass) return;
  // Snapshot RAM history now — Detector keeps scanning for the next car
  const frames = ring.slice(closedPass.firstT - 500, closedPass.lastT + 700, {
    maxKeep: 26,
  });
  const row = sessionLog.find((s) => s.vehicleNum === closedPass.vehicleNum);
  if (row) {
    row.open = false;
    row.reviewing = true;
    row.plate = closedPass.hint || row.plate || "PLATE";
  }
  renderSessionList();
  setStatus(`V${closedPass.vehicleNum} → Verifier queue (Detector still live)`);
  setVerifierStatus(`Queued V${closedPass.vehicleNum}`);

  verifyQueue.enqueue(async () => {
    if (row) {
      row.reviewing = true;
      row.auditing = false;
    }
    renderSessionList();
    const verified = await verifyPassFrames(frames, {
      scannerHint: closedPass.hint || null,
      onProgress: (i, n) => {
        setVerifierStatus(`V${closedPass.vehicleNum} · ${i}/${n}`);
      },
    });

    vStats.checked += 1;
    vStats.frames += verified.framesRead || frames.length;
    renderStats();

    if (!verified.hasPlate && !verified.plate) {
      vStats.rejected += 1;
      if (row) {
        row.reviewing = false;
        row.skipped = true;
        row.plate = "unclear";
      }
      renderSessionList();
      renderStats();
      setVerifierStatus(verified.reason || "No plate");
      return;
    }

    if (row) {
      row.reviewing = false;
      row.auditing = true;
      if (verified.plate) row.plate = verified.plate;
    }
    renderSessionList();
    setVerifierStatus(verified.reason || `Candidate ${verified.plate}`);
    setAuditorStatus(`Queued V${closedPass.vehicleNum}`);

    auditQueue.enqueue(async () => {
      const audit = await auditPassFrames(frames, {
        prior: verified,
        onProgress: (i, n) => {
          setAuditorStatus(`V${closedPass.vehicleNum} · ${i}/${n}`);
        },
      });

      if (audit.decision === "accept") {
        await finalizeAccepted(
          audit.plate,
          audit.score,
          frames,
          closedPass,
          row,
          audit.bestFrame
        );
        return;
      }

      if (audit.decision === "ask") {
        setAuditorStatus(`Waiting on you · ${audit.plate}`);
        const answer = await askUser(audit, frames, row, closedPass);
        askModal.hidden = true;
        pendingAsk = null;
        if (answer?.action === "accept" && answer.plate) {
          if (answer.plate !== audit.plate) {
            rememberCorrection(audit.plate, answer.plate);
          }
          await finalizeAccepted(
            answer.plate,
            audit.score,
            frames,
            closedPass,
            row,
            audit.bestFrame
          );
        } else {
          vStats.rejected += 1;
          if (row) {
            row.auditing = false;
            row.skipped = true;
            row.plate = audit.plate || "rejected";
          }
          renderSessionList();
          renderStats();
          setAuditorStatus("Deleted by you");
          setStatus("Auditor item deleted", "error");
        }
        return;
      }

      // reject
      vStats.rejected += 1;
      if (row) {
        row.auditing = false;
        row.skipped = true;
        row.plate = audit.plate || "rejected";
      }
      renderSessionList();
      renderStats();
      setAuditorStatus(audit.reason || "Rejected");
      setStatus(audit.reason || "Auditor discarded unclear plate", "error");
    });
  });
}

async function closeActivePass(reason) {
  if (!pass) return;
  const closed = pass;
  pass = null;
  vehicleEl.textContent = "—";
  setOverlay({ locked: false, plate: null, vehicleNum: null });
  enqueuePassReview(closed);
  if (reason) setStatus(reason);
}

async function watchTick() {
  if (!watching || !stream) return;
  try {
    setVerdict("watching");
    const frame = frameFromVideo(video);
    frameSize = { width: frame.width, height: frame.height };
    // Detector only — plate shape in real time; never blocks Verifier/Auditor
    const result = await readPlateLocal(frame, { quality: 0.7, mode: "detect" });

    if (result.offline) {
      setScannerStatus("Offline");
      setStatus(result.reason, "error");
      scheduleNext(1500);
      return;
    }

    if (result.region) tracker.update(result.region, 0.55);
    else tracker.update(null);

    const sawPlateShape = !!(result.isPlateShape || result.region);
    const liveHint =
      result.display && result.display.length >= 4 ? result.display : null;

    if (sawPlateShape) {
      touchPass(liveHint);
      setScannerStatus(liveHint ? `Plate · hint ${liveHint}` : "License plate");
      showPlate(liveHint || null, "PLATE");
      setStatus("Detector: plate found — history queued when it leaves");
      setOverlay({
        plate: liveHint,
        locked: false,
        vehicleNum: pass?.vehicleNum,
      });
    } else if (!pass) {
      setScannerStatus("Scanning…");
      showPlate(null, "SCANNING");
      scoreEl.textContent = "—";
      setOverlay({ plate: null, locked: false });
    }

    // Stable per-pass vote so OCR hint flicker doesn’t split one car into many
    const vote = sawPlateShape && pass ? `PASS-${pass.vehicleNum}` : null;
    const ev = lock.observe(vote);

    if (ev.event === "lost") {
      await closeActivePass("Left frame — Verifier rewinding history…");
      lock.reset();
      tracker.reset();
      setScannerStatus("Scanning…");
      showPlate(null, "SCANNING");
      setOverlay({ plate: null, locked: false, box: null });
    } else if (
      ev.event === "none" &&
      pass &&
      !sawPlateShape &&
      Date.now() - pass.lastT > 2600
    ) {
      await closeActivePass("Gap — Verifier starting…");
      lock.reset();
      tracker.reset();
      setScannerStatus("Scanning…");
      showPlate(null, "SCANNING");
    }
  } catch (err) {
    console.error(err);
    setScannerStatus("Error");
    setStatus("Read error — retrying…", "error");
  }
  scheduleNext(160);
}

function scheduleNext(ms) {
  clearTimeout(loopTimer);
  if (!watching) return;
  loopTimer = setTimeout(watchTick, ms);
}

function scheduleBufferPush() {
  clearTimeout(bufferTimer);
  if (!watching || !stream) return;
  bufferTimer = setTimeout(async () => {
    try {
      if (video.readyState >= 2) {
        const frame = frameFromVideo(video);
        await ring.pushCanvas(frame, { minIntervalMs: 100, quality: 0.68 });
      }
    } catch {
      // ignore
    }
    scheduleBufferPush();
  }, 120);
}

async function startWatch() {
  const up = await refreshEngineUi();
  if (!up) {
    setStatus("Start local ALPR first: npm run alpr", "error");
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    video.hidden = false;
    overlay.hidden = false;
    preview.hidden = true;
    idle.hidden = true;
    recPill.hidden = false;
    recPill.textContent = "DETECTOR · LIVE";
    startCamBtn.disabled = true;
    stopCamBtn.disabled = false;
    watching = true;
    lock.reset();
    tracker.reset();
    ring.clear();
    pass = null;
    sessionLog = [];
    seenCount = 0;
    seenCountEl.textContent = "0";
    vStats.detected = 0;
    vStats.checked = 0;
    vStats.trusted = 0;
    vStats.rejected = 0;
    vStats.frames = 0;
    renderStats();
    renderSessionList();
    showPlate(null, "SCANNING");
    setVerdict("watching");
    setScannerStatus("Scanning…");
    setVerifierStatus("Idle");
    setAuditorStatus("Idle");
    setStatus("Detector live. Verifier + Auditor queue in the background so cars don’t get missed.");
    cancelAnimationFrame(raf);
    paintOverlay();
    scheduleBufferPush();
    scheduleNext(80);
  } catch (err) {
    console.error(err);
    setStatus("Camera blocked.", "error");
  }
}

async function stopWatch() {
  watching = false;
  clearTimeout(loopTimer);
  clearTimeout(bufferTimer);
  cancelAnimationFrame(raf);
  recPill.hidden = true;
  if (pass) await closeActivePass("Stopped — finishing reviews…");
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  video.srcObject = null;
  video.hidden = true;
  overlay.hidden = true;
  idle.hidden = false;
  startCamBtn.disabled = false;
  stopCamBtn.disabled = true;
  lock.reset();
  tracker.reset();
  overlayLabel = null;
  ring.clear();
  setVerdict("idle");
  setStatus("Stopped. Confirmed plates stay searchable; session previews clear on reload.");
  showPlate(null);
}

async function testPhoto(file) {
  if (!file) return;
  if (watching) await stopWatch();
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = async () => {
    preview.src = url;
    preview.hidden = false;
    idle.hidden = true;
    setVerdict("reading");
    setStatus("Careful read…");
    const canvas = imageToCanvas(img);
    frameSize = { width: canvas.width, height: canvas.height };
    const result = await readPlateLocal(canvas, { quality: 0.94, mode: "verify" });
    scoreEl.textContent = result.score != null ? Math.round(result.score) : "—";
    setScannerStatus("Photo");
    setVerifierStatus(result.trusted ? `Trusted ${result.plate}` : "Checking…");
    if (result.region) {
      const stamped = document.createElement("canvas");
      stamped.width = canvas.width;
      stamped.height = canvas.height;
      const ctx = stamped.getContext("2d");
      ctx.drawImage(canvas, 0, 0);
      ctx.strokeStyle = result.trusted ? "#2f9e64" : "#e8b84a";
      ctx.lineWidth = Math.max(4, canvas.width / 200);
      ctx.strokeRect(
        result.region.x,
        result.region.y,
        result.region.width,
        result.region.height
      );
      preview.src = stamped.toDataURL("image/jpeg", 0.92);
    }
    if (result.trusted || result.isLicensePlate) {
      showPlate(result.plate);
      setVerdict("locked");
      setStatus(`Verifier trusted ${result.plate}`, "ok");
      await logDriveBy(result.plate, result.score, canvas);
    } else if (result.blurry) {
      showPlate(result.display || null, "BLUR");
      setVerdict("lost");
      setStatus(
        result.reason || "Too blurry — Verifier will not trust wrong numbers",
        "error"
      );
    } else {
      showPlate(result.display || null, "NO PLATE");
      setVerdict("lost");
      setStatus(result.reason || "Verifier did not trust this read", "error");
    }
  };
  img.src = url;
}

startCamBtn.addEventListener("click", startWatch);
stopCamBtn.addEventListener("click", stopWatch);
pickFolderBtn.addEventListener("click", async () => {
  try {
    await pickSaveFolder();
    setStatus("Folder linked for clips.", "ok");
  } catch (err) {
    if (err?.name !== "AbortError") setStatus("Folder picker unavailable.", "error");
  }
});
fileInput.addEventListener("change", (e) => testPhoto(e.target.files?.[0]));
searchBtn.addEventListener("click", () => refreshLibrary(searchInput.value));
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") refreshLibrary(searchInput.value);
});

savesEl.addEventListener("click", async (e) => {
  const delPlate = e.target.closest("[data-del-plate]");
  if (delPlate) {
    e.preventDefault();
    const plate = delPlate.getAttribute("data-del-plate");
    if (!plate) return;
    if (!confirm(`Delete every drive-by for ${plate}?`)) return;
    const n = await deleteByPlate(plate);
    sessionPreviews = sessionPreviews.filter(
      (p) => normalizePlate(p.plate) !== normalizePlate(plate)
    );
    selectedIds.clear();
    setStatus(`Deleted ${n} item(s) for ${plate}`, "ok");
    await refreshLibrary(lastQuery);
    return;
  }

  const openBtn = e.target.closest("[data-open]");
  if (openBtn) {
    const row = libraryRows[Number(openBtn.getAttribute("data-open"))];
    if (row) openLightbox(row);
  }
});

savesEl.addEventListener("change", (e) => {
  const input = e.target.closest("input[data-sel]");
  if (!input) return;
  const row = libraryRows[Number(input.getAttribute("data-sel"))];
  if (!row) return;
  if (input.checked) selectedIds.add(row.id);
  else selectedIds.delete(row.id);
  const card = input.closest(".card");
  if (card) card.classList.toggle("selected", input.checked);
  updateSelectUi();
});

selectAllBtn.addEventListener("click", () => {
  libraryRows.forEach((r) => selectedIds.add(r.id));
  updateSelectUi();
  refreshLibrary(lastQuery);
});

clearSelBtn.addEventListener("click", () => {
  selectedIds.clear();
  updateSelectUi();
  refreshLibrary(lastQuery);
});

deleteSelBtn.addEventListener("click", async () => {
  if (!selectedIds.size) return;
  if (!confirm(`Delete ${selectedIds.size} selected item(s)?`)) return;
  const items = libraryRows.filter((r) => selectedIds.has(r.id));
  const ephemeral = items.filter((r) => r.ephemeral);
  const stored = items.filter((r) => !r.ephemeral);
  if (stored.length) await deleteRecords(stored);
  if (ephemeral.length) {
    const drop = new Set(ephemeral.map((r) => r.id));
    sessionPreviews = sessionPreviews.filter((p) => !drop.has(p.id));
  }
  selectedIds.clear();
  setStatus(`Deleted ${items.length} item(s)`, "ok");
  await refreshLibrary(lastQuery);
});

lbClose.addEventListener("click", closeLightbox);
lightbox.addEventListener("click", (e) => {
  if (e.target === lightbox) closeLightbox();
});
lbFs.addEventListener("click", () => {
  const el = !lbVideo.hidden ? lbVideo : lbImage;
  enterFullscreen(el);
});
lbSavePlate.addEventListener("click", async () => {
  if (!lightboxRow) return;
  const next = normalizePlate(lbPlate.value);
  if (!next || next.length < 4) {
    setStatus("Enter a valid plate (4+ characters).", "error");
    return;
  }
  const prev = lightboxRow.plate;
  if (lightboxRow.ephemeral) {
    lightboxRow.originalPlate = lightboxRow.originalPlate || lightboxRow.plate;
    lightboxRow.plate = next;
    lightboxRow.corrected = true;
    rememberCorrection(prev, next);
    const preview = sessionPreviews.find((p) => p.id === lightboxRow.id);
    if (preview) {
      preview.plate = next;
      preview.corrected = true;
      preview.originalPlate = lightboxRow.originalPlate;
    }
  } else {
    await updateRecordPlate(lightboxRow, next);
  }
  setStatus(`Corrected ${prev} → ${next} (learned for next time)`, "ok");
  closeLightbox();
  await refreshLibrary(lastQuery);
  renderStats();
});

lbDelete.addEventListener("click", async () => {
  if (!lightboxRow) return;
  if (!confirm("Delete this item?")) return;
  if (lightboxRow.ephemeral) {
    sessionPreviews = sessionPreviews.filter((p) => p.id !== lightboxRow.id);
  } else {
    await deleteRecords([lightboxRow]);
  }
  selectedIds.delete(lightboxRow.id);
  closeLightbox();
  await refreshLibrary(lastQuery);
});

lbDeletePlate.addEventListener("click", async () => {
  if (!lightboxRow?.plate) return;
  const plate = lightboxRow.plate;
  if (!confirm(`Delete every drive-by for ${plate}?`)) return;
  await deleteByPlate(plate);
  sessionPreviews = sessionPreviews.filter(
    (p) => normalizePlate(p.plate) !== normalizePlate(plate)
  );
  selectedIds.clear();
  closeLightbox();
  setStatus(`Deleted all for ${plate}`, "ok");
  await refreshLibrary(lastQuery);
});

liveFsBtn.addEventListener("click", () => enterFullscreen(document.querySelector("#viewer")));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !lightbox.hidden) closeLightbox();
});

refreshEngineUi();
refreshLibrary("");
renderStats();
setInterval(refreshEngineUi, 6000);
printConsoleBanner();
ensureCreatorMark(document.body);
watchCreatorMark(document.body);

askChoices.addEventListener("click", (e) => {
  const chip = e.target.closest("[data-plate]");
  if (!chip) return;
  askPlate.value = chip.getAttribute("data-plate") || "";
});

askAccept.addEventListener("click", () => {
  if (!pendingAsk) return;
  const plate = normalizePlate(askPlate.value);
  pendingAsk.resolve({ action: "accept", plate });
});

askReject.addEventListener("click", () => {
  if (!pendingAsk) return;
  pendingAsk.resolve({ action: "reject" });
});

