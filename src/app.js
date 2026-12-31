import { getStringPalette } from './music.js';
import { KarplusStrongEngine } from './audio.js';
import { HandTracker } from './tracker.js';
import { GestureEngine } from './gestures.js';
import { InstrumentRenderer } from './renderer.js';

const MAX_STRINGS = 24;

class AetherHarpApp {
  constructor() {
    this.videoEl = document.getElementById('webcam');
    this.canvasEl = document.getElementById('stage');

    // UI elements
    this.cameraBtn = document.getElementById('camera-btn');
    this.overlayStartBtn = document.getElementById('overlay-start-btn');
    this.startOverlay = document.getElementById('start-overlay');
    this.errorBanner = document.getElementById('error-banner');
    this.trackingPill = document.getElementById('tracking-pill');
    this.trackingText = document.getElementById('tracking-text');
    this.audioPill = document.getElementById('audio-pill');
    this.audioText = document.getElementById('audio-text');
    this.stringCountEl = document.getElementById('string-count');
    this.volumeSlider = document.getElementById('volume-slider');
    this.volumeValueEl = document.getElementById('volume-value');
    this.clearBtn = document.getElementById('clear-btn');
    this.backdropBtn = document.getElementById('backdrop-btn');
    this.guideToggle = document.getElementById('guide-toggle');
    this.guideBody = document.getElementById('guide-body');

    // Core modular systems
    this.audio = new KarplusStrongEngine();
    this.tracker = new HandTracker();
    this.gestures = new GestureEngine();
    this.renderer = new InstrumentRenderer(this.canvasEl);

    // State
    this.cameraActive = false;
    this.starting = false;
    this.strings = [];
    this.nextStringId = 1;
    this.rafId = null;
    this.lastRenderMs = performance.now();
    this.backdropStep = 1; // 0: Off, 1: Low (0.14), 2: Medium (0.30)

    this._bindEvents();
    this._startLoop();
  }

  _bindEvents() {
    this.cameraBtn.addEventListener('click', () => {
      if (this.cameraActive) {
        this.stopCamera();
      } else {
        this.startExperience();
      }
    });

    this.overlayStartBtn.addEventListener('click', () => this.startExperience());

    this.audioPill.addEventListener('click', async () => {
      if (!this.audio.isReady) {
        await this.ensureAudio();
      } else {
        this.audio.setMuted(!this.audio.muted);
        this._syncAudioUI();
      }
    });

    this.volumeSlider.addEventListener('input', (e) => {
      const pct = Number(e.target.value);
      this.volumeValueEl.textContent = `${pct}%`;
      this.audio.setVolume(pct / 100);
      if (pct > 0 && this.audio.muted) {
        this.audio.setMuted(false);
        this._syncAudioUI();
      }
    });

    this.clearBtn.addEventListener('click', () => this.clearStrings());

    this.backdropBtn.addEventListener('click', () => {
      this.backdropStep = (this.backdropStep + 1) % 3;
      const levels = [
        { opacity: 0, label: 'Mirror: Off' },
        { opacity: 0.14, label: 'Mirror: Low' },
        { opacity: 0.30, label: 'Mirror: Bright' },
      ];
      this.renderer.backdropOpacity = levels[this.backdropStep].opacity;
      this.backdropBtn.textContent = levels[this.backdropStep].label;
    });

    this.guideToggle.addEventListener('click', () => {
      const collapsed = this.guideBody.classList.toggle('collapsed');
      this.guideToggle.textContent = collapsed ? 'Show' : 'Hide';
    });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyC' || e.code === 'Space') {
        if (this.strings.length > 0 && document.activeElement !== this.volumeSlider) {
          e.preventDefault();
          this.clearStrings();
        }
      } else if (e.code === 'KeyM') {
        if (this.audio.isReady) {
          this.audio.setMuted(!this.audio.muted);
          this._syncAudioUI();
        }
      }
    });

    window.addEventListener('beforeunload', () => {
      this.stopCamera();
      this.renderer.destroy();
    });
  }

  async ensureAudio() {
    try {
      await this.audio.init();
      this.audio.setVolume(Number(this.volumeSlider.value) / 100);
      this._syncAudioUI();
    } catch (err) {
      this._showError(err.message || 'Unable to initialize Web Audio API.');
    }
  }

  async startExperience() {
    if (this.starting || this.cameraActive) return;
    this.starting = true;
    this._hideError();

    this.cameraBtn.disabled = true;
    this.overlayStartBtn.disabled = true;
    this.cameraBtn.textContent = 'Starting…';
    this._setTrackingStatus('warn', 'Loading Hand Model…');

    try {
      // Initialize audio immediately inside user click gesture
      await this.ensureAudio();

      // Load MediaPipe Hand Landmarker & start webcam in parallel
      await Promise.all([
        this.tracker.initLandmarker(),
        this.tracker.startCamera(this.videoEl),
      ]);

      this.cameraActive = true;
      this.startOverlay.classList.add('hidden');
      this.cameraBtn.textContent = 'Stop Camera';
      this.cameraBtn.disabled = false;
      this._setTrackingStatus('warn', 'Waiting for hands…');
    } catch (err) {
      this.cameraActive = false;
      this.tracker.stopCamera(this.videoEl);
      this.cameraBtn.textContent = 'Start Camera';
      this.cameraBtn.disabled = false;
      this.overlayStartBtn.disabled = false;
      this._setTrackingStatus('error', 'Camera Error');
      this._showError(err.message || 'Failed to start hand tracking.');
      this.startOverlay.classList.remove('hidden');
    } finally {
      this.starting = false;
    }
  }

  stopCamera() {
    this.cameraActive = false;
    this.tracker.stopCamera(this.videoEl);
    this.gestures.reset();
    this.cameraBtn.textContent = 'Start Camera';
    this._setTrackingStatus('idle', 'Camera Off');
  }

  clearStrings() {
    this.strings = [];
    this.audio.stopAll();
    this.stringCountEl.textContent = '0';
    this.clearBtn.disabled = true;
  }

  _addString({ a, b, normLen, pitch }) {
    if (this.strings.length >= MAX_STRINGS) {
      this.strings.shift();
    }

    const id = this.nextStringId++;
    const str = {
      id,
      a,
      b,
      normLen,
      pitch,
      palette: getStringPalette(pitch.index, id - 1),
      createdAt: performance.now(),
      lastPluckMs: -Infinity,
      lastHitU: null,
      lastIntensity: 0,
      lastDirSign: 1,
      modes: [0, 0, 0, 0],
    };

    this.strings.push(str);
    this.stringCountEl.textContent = String(this.strings.length);
    this.clearBtn.disabled = false;
  }

  _handlePluck(pluck, nowMs) {
    const { string, tHit, intensity, dirSign } = pluck;

    // 1. Trigger Karplus-Strong synthesis
    const midX = (string.a.x + string.b.x) * 0.5;
    const pan = (midX - 0.5) * 1.5;
    this.audio.pluck({
      freq: string.pitch.freq,
      intensity,
      pan,
      pluckPos: tHit,
    });

    // 2. Excite visual physical wave modes
    string.lastPluckMs = nowMs;
    string.lastHitU = tHit;
    string.lastIntensity = intensity;
    string.lastDirSign = dirSign;

    const ampScale = (7 + intensity * 18) * dirSign;
    for (let m = 0; m < string.modes.length; m++) {
      const k = m + 1;
      string.modes[m] += (ampScale * Math.sin(k * Math.PI * tHit)) / k;
    }

    // 3. Spawn visual ripples & particles
    this.renderer.spawnPluckFX(pluck);
  }

  _syncAudioUI() {
    if (!this.audio.isReady) {
      this.audioPill.className = 'pill pill-interactive status-locked';
      this.audioText.textContent = 'Audio Locked';
    } else if (this.audio.muted) {
      this.audioPill.className = 'pill pill-interactive status-warn';
      this.audioText.textContent = 'Audio Muted';
    } else {
      this.audioPill.className = 'pill pill-interactive status-active';
      this.audioText.textContent = `Audio Active (${this.audio.mode === 'worklet' ? 'DSP' : 'Buf'})`;
    }
  }

  _setTrackingStatus(state, text) {
    this.trackingPill.className = `pill status-${state}`;
    this.trackingText.textContent = text;
  }

  _showError(msg) {
    this.errorBanner.textContent = msg;
    this.errorBanner.classList.remove('hidden');
  }

  _hideError() {
    this.errorBanner.textContent = '';
    this.errorBanner.classList.add('hidden');
  }

  _startLoop() {
    const tick = (nowMs) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastRenderMs) * 0.001));
      this.lastRenderMs = nowMs;

      const coverTransform = this.renderer.getCoverTransform(this.videoEl);
      let hands = [];
      let previewString = null;

      if (this.cameraActive) {
        // Detect if camera stream unexpectedly ended
        const videoTrack = this.tracker.stream?.getVideoTracks()?.[0];
        if (!videoTrack || videoTrack.readyState === 'ended') {
          this.stopCamera();
          this._setTrackingStatus('error', 'Camera Disconnected');
        } else {
          const rawResult = this.tracker.detectFrame(this.videoEl, nowMs);
          const gestureState = this.gestures.update({
            rawResult,
            strings: this.strings,
            coverTransform,
            canvasWidth: this.renderer.width,
            canvasHeight: this.renderer.height,
            nowMs,
          });

          hands = gestureState.hands;
          previewString = gestureState.previewString;

          if (gestureState.createdString) {
            this._addString(gestureState.createdString);
          }

          for (const pluck of gestureState.plucks) {
            this._handlePluck(pluck, nowMs);
          }

          // Live tracking telemetry
          const msStr = this.tracker.avgInferenceMs > 0 ? ` • ${this.tracker.avgInferenceMs.toFixed(1)} ms (${this.tracker.delegate})` : '';
          if (hands.length === 0) {
            this._setTrackingStatus('warn', `No Hands${msStr}`);
          } else if (hands.length === 1) {
            this._setTrackingStatus('active', `1 Hand${msStr}`);
          } else {
            this._setTrackingStatus('active', `2 Hands${msStr}`);
          }
        }
      }

      this.renderer.render({
        videoEl: this.videoEl,
        cameraActive: this.cameraActive,
        coverTransform,
        hands,
        strings: this.strings,
        previewString,
        nowMs,
        dt,
      });

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }
}

new AetherHarpApp();