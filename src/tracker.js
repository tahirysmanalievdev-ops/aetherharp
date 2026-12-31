/**
 * Google MediaPipe Hand Landmarker wrapper.
 * Requests up to 3 hands so the gesture layer can reject distant background hands
 * without losing either foreground player hand.
 */

import {
  FilesetResolver,
  HandLandmarker,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';

const WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export class HandTracker {
  constructor() {
    this.landmarker = null;
    this.delegate = 'GPU';
    this.stream = null;
    this.lastVideoTime = -1;
    this.avgInferenceMs = 0;
  }

  async initLandmarker() {
    if (this.landmarker) return;

    const vision = await FilesetResolver.forVisionTasks(WASM_ROOT);
    const baseConfig = {
      runningMode: 'VIDEO',
      numHands: 3,
      minHandDetectionConfidence: 0.62,
      minHandPresenceConfidence: 0.62,
      minTrackingConfidence: 0.60,
    };

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        ...baseConfig,
        baseOptions: {
          modelAssetPath: MODEL_URL,
          delegate: 'GPU',
        },
      });
      this.delegate = 'GPU';
    } catch (gpuError) {
      console.warn('MediaPipe GPU delegate failed, falling back to CPU:', gpuError);
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        ...baseConfig,
        baseOptions: {
          modelAssetPath: MODEL_URL,
          delegate: 'CPU',
        },
      });
      this.delegate = 'CPU';
    }
  }

  async startCamera(videoEl) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Webcam access (getUserMedia) is not supported in this browser or context.');
    }

    const constraints = {
      video: {
        facingMode: 'user',
        width: { ideal: 640, max: 1280 },
        height: { ideal: 480, max: 720 },
        frameRate: { ideal: 60, min: 24 },
      },
      audio: false,
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      throw new Error(HandTracker.formatCameraError(err));
    }

    videoEl.srcObject = this.stream;

    await new Promise((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('Failed to read video stream from webcam.'));
      };
      const cleanup = () => {
        videoEl.removeEventListener('loadeddata', onLoaded);
        videoEl.removeEventListener('error', onError);
      };
      if (videoEl.readyState >= 2) {
        resolve();
      } else {
        videoEl.addEventListener('loadeddata', onLoaded);
        videoEl.addEventListener('error', onError);
      }
    });

    await videoEl.play();
    this.lastVideoTime = -1;
  }

  stopCamera(videoEl) {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    this.lastVideoTime = -1;
  }

  detectFrame(videoEl, nowMs) {
    if (!this.landmarker || !videoEl || videoEl.readyState < 2) {
      return null;
    }

    if (videoEl.currentTime === this.lastVideoTime) {
      return null;
    }
    this.lastVideoTime = videoEl.currentTime;

    const t0 = performance.now();
    const result = this.landmarker.detectForVideo(videoEl, nowMs);
    const elapsed = performance.now() - t0;

    this.avgInferenceMs =
      this.avgInferenceMs === 0 ? elapsed : this.avgInferenceMs * 0.85 + elapsed * 0.15;

    return result;
  }

  static formatCameraError(err) {
    if (!err) return 'Unable to access webcam.';
    switch (err.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Camera permission was denied. Allow webcam access in your browser settings and try again.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No webcam was detected on this device.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'Your webcam is currently in use by another application.';
      case 'OverconstrainedError':
        return 'Camera does not support requested video constraints.';
      default:
        return err.message || 'Failed to initialize webcam.';
    }
  }
}