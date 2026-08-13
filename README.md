# PlateScan

Local driveway license-plate reader by **Crossley Clark**. Runs fully on your machine — no cloud OCR fees.

> © 2026 Crossley Clark · See `LICENSE` and `NOTICE`. Attribution credit must remain visible.

## Layout

```
platescan/
├── install-requirements.bat   # Windows one-click setup
├── run.bat                    # Windows one-click start + browser
├── index.html
├── package.json
├── LICENSE / NOTICE / AUTHORS
├── src/
│   ├── main.js                # UI + live pipeline wiring
│   ├── brand/credit.js        # Creator credit (required)
│   ├── styles/app.css
│   ├── alpr/                  # Local engine client + Detector/Verifier/Auditor
│   ├── camera/                # Capture, tracking, legacy OCR helpers
│   └── data/                  # IndexedDB library + corrections
└── server/                    # FastAPI + FastALPR (Python)
    ├── main.py
    ├── requirements.txt
    ├── start.sh / start.bat
```

## Pipeline

1. **Detector** — real-time plate *shape* finder (keeps scanning even if later stages are busy)
2. **Verifier** — rewinds short RAM history (not disk) and reads numbers
3. **Auditor** — slow final check; auto-accepts clear plates, asks you if unsure, discards junk

## Windows

1. Double-click **`install-requirements.bat`** (once)
2. Double-click **`run.bat`** → opens http://localhost:5173

Keep both console windows open while using the app.

## macOS / Linux

```bash
npm install
npm run alpr    # terminal 1 → http://127.0.0.1:8787
npm run dev     # terminal 2 → http://localhost:5173
```

First ALPR start downloads ONNX models (one-time).

## Privacy

Everything stays on your computer (browser IndexedDB + local ALPR).

## License

Custom MIT-style license with **required attribution** to Crossley Clark. See `LICENSE` and `NOTICE`.
