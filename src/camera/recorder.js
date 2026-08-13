/**
 * Per-vehicle MediaRecorder sessions (valid, playable WebM/MP4 files).
 */

function pickMimeType() {
  const types = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
    "video/mp4",
  ];
  for (const type of types) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

export class RollingRecorder {
  constructor() {
    this.stream = null;
    this.mimeType = "";
    this.vehicleCount = 0;
    this.active = null; // { plate, vehicleNum, recorder, chunks, startedAt }
    this.watching = false;
  }

  start(stream) {
    this.stop();
    this.stream = stream;
    this.mimeType = pickMimeType();
    this.vehicleCount = 0;
    this.active = null;
    this.watching = true;
  }

  get isRecording() {
    return this.watching && !!this.stream;
  }

  get hasActiveVehicle() {
    return !!this.active;
  }

  beginVehicle(plate) {
    if (this.active?.plate === plate) return this.active;
    // If somehow still open on another plate, caller should have ended it.
    if (this.active) {
      // fire-and-forget finalize is handled by caller via endVehicle
    }

    this.vehicleCount += 1;
    const chunks = [];
    const options = this.mimeType
      ? { mimeType: this.mimeType, videoBitsPerSecond: 2_800_000 }
      : undefined;

    let recorder;
    try {
      recorder = new MediaRecorder(this.stream, options);
    } catch {
      recorder = new MediaRecorder(this.stream);
      this.mimeType = recorder.mimeType || "video/webm";
    }

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunks.push(event.data);
    };

    recorder.start(500);

    this.active = {
      plate,
      vehicleNum: this.vehicleCount,
      recorder,
      chunks,
      startedAt: Date.now(),
    };
    return this.active;
  }

  async endVehicle() {
    if (!this.active) return null;
    const session = this.active;
    this.active = null;

    const blob = await new Promise((resolve) => {
      const { recorder, chunks } = session;
      if (!recorder || recorder.state === "inactive") {
        resolve(
          chunks.length
            ? new Blob(chunks, { type: this.mimeType || "video/webm" })
            : null
        );
        return;
      }
      recorder.onstop = () => {
        resolve(
          chunks.length
            ? new Blob(chunks, { type: this.mimeType || recorder.mimeType || "video/webm" })
            : null
        );
      };
      try {
        if (recorder.state === "recording") recorder.requestData();
      } catch {
        // ignore
      }
      recorder.stop();
    });

    if (!blob || blob.size < 800) return null;

    return {
      blob,
      plate: session.plate,
      vehicleNum: session.vehicleNum,
      startedAt: session.startedAt,
      endedAt: Date.now(),
      durationMs: Date.now() - session.startedAt,
      mimeType: blob.type || this.mimeType || "video/webm",
    };
  }

  async stop() {
    const pending = this.active ? await this.endVehicle() : null;
    this.stream = null;
    this.watching = false;
    this.active = null;
    return pending;
  }
}

export function extensionForMime(mime) {
  if (!mime) return "webm";
  if (mime.includes("mp4")) return "mp4";
  return "webm";
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}
