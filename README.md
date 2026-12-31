# AetherHarp — Hand-Tracked Virtual String Instrument

A browser-based virtual musical instrument that lets you sculpt invisible strings in mid-air and play them with your fingertips using only a webcam. Built with **Google MediaPipe Hand Landmarker**, **HTML5 Canvas 2D**, and procedural **Karplus–Strong (1983)** physical modeling synthesis via the **Web Audio API**.

---

## Features

- **Real-Time Dual-Hand Tracking**
  - Tracks up to 2 foreground hands simultaneously using all **21 landmarks per hand** via MediaPipe Hand Landmarker (`@mediapipe/tasks-vision`).
  - Uses **GPU acceleration** when available with automatic CPU fallback.
  - **One Euro Filter** smoothing minimizes landmark jitter without adding sluggishness.
  - **Foreground Isolation**: Automatically rejects smaller/distant background hands, prevents slot stealing, and guards against single-frame tracking teleports.
- **Air-Sculpted Virtual Strings**
  - Pinch **thumb + index finger** on both hands simultaneously to stretch a string between your hands.
  - Release the pinches to lock the string in mid-air.
  - Create and play up to **24 independent strings**, each with distinct harmonic colors and a live note badge.
- **24-Pitch Minor Pentatonic System**
  - String length maps continuously and quantizes to **24 discrete pitches** built from `C, D, Eb, G, Ab` (`C2` – `G6`).
  - **Longer strings** produce lower notes; **shorter strings** produce higher notes.
- **Velocity-Sensitive Crossing Detection**
  - Tracks all **10 fingertips** (thumb, index, middle, ring, pinky on both hands).
  - Uses exact 2D line-segment intersection to trigger notes at the precise moment a fingertip crosses a string.
  - **Fingertip speed controls expression**: faster swipes sound louder and brighter; slower swipes sound softer and warmer.
  - Per-finger, per-string cooldowns prevent jitter double-triggers while supporting rapid strumming and overlapping polyphony.
- **100% Procedural Karplus–Strong Synthesis (Zero Samples)**
  - Custom 24-voice **AudioWorklet** DSP engine (with synchronous `AudioBuffer` fallback) simulating a plucked string via a fractional delay line, filtered feedback damping, and pluck-position comb-filtered noise excitation.
- **Canvas 2D Visual Feedback**
  - Zero-WebGL layered-glow renderer showing hand skeletons, fingertip halos, pinch rings, modal + traveling string vibrations, directional sparks, and impact ripples.

---

## Project Structure

```text
aether-harp/
├── index.html       # App shell, HUD controls, visual guide, and start overlay
├── styles.css       # Dark futuristic glassmorphic UI and responsive layout
├── README.md
└── src/
    ├── app.js       # Main animation loop, state orchestration, and UI bindings
    ├── audio.js     # Procedural Karplus–Strong (1983) AudioWorklet + fallback
    ├── filters.js   # One Euro Filter for low-latency landmark smoothing
    ├── gestures.js  # Foreground filtering, pinch state machine, 2D crossings
    ├── music.js     # 24-note C, D, Eb, G, Ab pitch table & length quantization
    ├── renderer.js  # HTML5 Canvas 2D renderer for strings, waves, FX, and hands
    └── tracker.js   # MediaPipe HandLandmarker (GPU/CPU) and webcam manager
```

---

## How to Play

1. Click **Start Camera & Audio** and allow webcam access.
2. **Create a String**: Pinch your thumb and index finger together on **both hands**, pull them apart to preview the pitch/note, and release to lock the string in place.
3. **Pluck & Express**: Swipe any fingertip through a suspended string.
   - Swipe near the middle vs. ends of the string to vary harmonic timbre.
   - Swipe faster for louder, sharper plucks; slower for gentle, warm notes.

### Controls & Shortcuts

| Control | Action |
|---|---|
| **Start / Stop Camera** | Enables or stops webcam tracking |
| **Audio Pill** | Initializes Web Audio or toggles Mute |
| **Vol Slider** | Adjusts master output volume |
| **Mirror Button** | Cycles mirrored camera silhouette (`Off` / `Low` / `Bright`) |
| **Clear Strings** (`Space` or `C`) | Removes all strings and stops active voices |
| `M` | Mute / Unmute audio |

---

## Running Locally

Because the app uses ES Modules and `AudioWorklet`, serve it over HTTP (`localhost`) rather than opening `index.html` via `file://`.

```bash
cd aether-harp
python3 -m http.server 8080
```

Then open **http://localhost:8080** in a modern browser (Chrome, Edge, Firefox, or Safari).

---

## Deploying Live

Webcam (`getUserMedia`) and `AudioWorklet` require **HTTPS** on public URLs. Deploy the `aether-harp/` folder directly to any static HTTPS host:

- **Netlify Drop**: Drag the `aether-harp/` folder onto [app.netlify.com/drop](https://app.netlify.com/drop).
- **Cloudflare Pages**: `npx wrangler pages deploy . --project-name=aether-harp`
- **GitHub Pages**: Push to a repository with `index.html` at the root and enable **Settings → Pages → Deploy from branch (`main` / `/root`)**.

---

## Browser & Hardware Notes

- **Lighting & Framing**: Works best in even front lighting with both hands clearly visible in front of the camera.
- **Performance**: Hardware WebGL/GPU acceleration in your browser significantly improves MediaPipe inference speed (typically ~8–12 ms/frame on modern laptops/desktops).
- **Network Dependency**: Loads MediaPipe Tasks Vision (`@mediapipe/tasks-vision@0.10.14`) and the `hand_landmarker.task` model from official Google/jsDelivr CDNs on startup; audio synthesis runs 100% locally in-browser.
