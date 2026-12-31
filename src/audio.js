/**
 * Procedural Karplus–Strong (1983) Physical Modeling String Synthesizer
 * Uses Web Audio API AudioWorkletNode for zero-sample, ultra-low-latency polyphony,
 * with a synchronous AudioBuffer fallback running the exact same DSP algorithm.
 */

const WORKLET_CODE = `
class KarplusStrongProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.maxVoices = 24;
    this.voices = [];
    this.dcPrevInL = 0;
    this.dcPrevOutL = 0;
    this.dcPrevInR = 0;
    this.dcPrevOutR = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg && msg.type === 'pluck') {
        this.spawnVoice(msg);
      } else if (msg && msg.type === 'clear') {
        this.voices.length = 0;
      }
    };
  }

  spawnVoice({ freq, gain, brightness, pan, pluckPos }) {
    const safeFreq = Math.max(40, Math.min(3500, freq));
    // Damp parameter: lower = brighter, higher = warmer/softer
    const damp = 0.50 - brightness * 0.36; // [0.14 .. 0.50]
    // Subtract loop filter group delay (damp samples) for accurate pitch tuning
    const exactDelay = Math.max(4, sampleRate / safeFreq - damp);
    const delayInt = Math.ceil(exactDelay) + 2;
    const buffer = new Float32Array(delayInt);

    // 1. Short noise excitation burst with pluck-position comb & brightness shaping
    const burstLen = Math.max(4, Math.floor(exactDelay));
    const rawNoise = new Float32Array(burstLen);
    for (let i = 0; i < burstLen; i++) {
      rawNoise[i] = Math.random() * 2 - 1;
    }

    // Pluck-position comb filter simulates where finger strikes the string
    const combOffset = Math.max(1, Math.min(burstLen - 1, Math.round(pluckPos * burstLen)));
    // Velocity-sensitive excitation lowpass
    const exAlpha = 0.14 + brightness * 0.82;
    let lpState = 0;
    let mean = 0;

    for (let i = 0; i < burstLen; i++) {
      const comb = i >= combOffset ? rawNoise[i] - 0.65 * rawNoise[i - combOffset] : rawNoise[i];
      lpState = lpState + exAlpha * (comb - lpState);
      buffer[i] = lpState;
      mean += lpState;
    }

    // Remove DC from burst
    mean /= burstLen;
    for (let i = 0; i < burstLen; i++) {
      buffer[i] -= mean;
    }

    // Frequency-normalized decay so bass and treble notes sustain musically
    const targetDecayPerSec = 0.24 + brightness * 0.16;
    const decay = Math.min(0.9993, Math.pow(targetDecayPerSec, 1 / safeFreq));

    // Constant-power stereo pan
    const angle = (Math.max(-1, Math.min(1, pan)) * 0.5 + 0.5) * (Math.PI * 0.5);
    const gainL = Math.cos(angle) * gain;
    const gainR = Math.sin(angle) * gain;

    const voice = {
      buffer,
      len: delayInt,
      exactDelay,
      writeIdx: 0,
      prevSample: buffer[burstLen - 1],
      damp,
      decay,
      gainL,
      gainR,
      energy: 1.0,
      age: 0,
      maxAge: Math.floor(sampleRate * 5.2),
    };

    if (this.voices.length >= this.maxVoices) {
      // Steal oldest voice
      this.voices.shift();
    }
    this.voices.push(voice);
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const frames = outL.length;

    outL.fill(0);
    if (outR !== outL) outR.fill(0);

    for (let v = this.voices.length - 1; v >= 0; v--) {
      const voice = this.voices[v];
      const buf = voice.buffer;
      const len = voice.len;
      const damp = voice.damp;
      const oneMinusDamp = 1 - damp;
      const decay = voice.decay;
      const gL = voice.gainL;
      const gR = voice.gainR;
      const exactDelay = voice.exactDelay;

      let wIdx = voice.writeIdx;
      let prev = voice.prevSample;
      let peak = 0;

      for (let i = 0; i < frames; i++) {
        let rPos = wIdx - exactDelay;
        if (rPos < 0) rPos += len;
        const idx0 = Math.floor(rPos);
        const idx1 = (idx0 + 1) % len;
        const frac = rPos - idx0;

        // Fractional delay linear interpolation
        const delayed = buf[idx0] * (1 - frac) + buf[idx1] * frac;

        // Karplus-Strong filtered feedback
        const filtered = decay * (oneMinusDamp * delayed + damp * prev);
        prev = delayed;

        buf[wIdx] = filtered;
        wIdx = (wIdx + 1) % len;

        outL[i] += filtered * gL;
        if (outR !== outL) outR[i] += filtered * gR;

        const absVal = filtered < 0 ? -filtered : filtered;
        if (absVal > peak) peak = absVal;
      }

      voice.writeIdx = wIdx;
      voice.prevSample = prev;
      voice.age += frames;
      voice.energy = voice.energy * 0.92 + peak * 0.08;

      if (voice.age > voice.maxAge || (voice.age > sampleRate * 0.2 && voice.energy < 0.00018)) {
        this.voices.splice(v, 1);
      }
    }

    // Gentle DC blocker on master mix
    for (let i = 0; i < frames; i++) {
      const inL = outL[i];
      const dcL = inL - this.dcPrevInL + 0.996 * this.dcPrevOutL;
      this.dcPrevInL = inL;
      this.dcPrevOutL = dcL;
      outL[i] = dcL;

      if (outR !== outL) {
        const inR = outR[i];
        const dcR = inR - this.dcPrevInR + 0.996 * this.dcPrevOutR;
        this.dcPrevInR = inR;
        this.dcPrevOutR = dcR;
        outR[i] = dcR;
      }
    }

    return true;
  }
}

registerProcessor('karplus-strong-processor', KarplusStrongProcessor);
`;

export class KarplusStrongEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.workletNode = null;
    this.mode = 'uninitialized'; // 'uninitialized' | 'worklet' | 'fallback'
    this.volume = 0.78;
    this.muted = false;
    this.activeFallbackSources = new Set();
  }

  get isReady() {
    return Boolean(this.ctx && this.ctx.state === 'running' && this.mode !== 'uninitialized');
  }

  async init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API is not supported in this browser.');
      }

      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.16;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (this.mode === 'uninitialized') {
      if (this.ctx.audioWorklet) {
        try {
          const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          await this.ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);

          this.workletNode = new AudioWorkletNode(this.ctx, 'karplus-strong-processor', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          });
          this.workletNode.connect(this.compressor);
          this.mode = 'worklet';
        } catch (err) {
          console.warn('AudioWorklet unavailable, using buffer-based Karplus-Strong fallback:', err);
          this.mode = 'fallback';
        }
      } else {
        this.mode = 'fallback';
      }
    }

    return this.isReady;
  }

  setVolume(value01) {
    this.volume = Math.max(0, Math.min(1, value01));
    this._applyGain();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    this._applyGain();
  }

  _applyGain() {
    if (!this.masterGain || !this.ctx) return;
    const target = this.muted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.015);
  }

  /**
   * Triggers a plucked string note.
   * @param {Object} params
   * @param {number} params.freq       Frequency in Hz
   * @param {number} params.intensity  Normalized pluck speed [0..1]
   * @param {number} params.pan        Stereo pan [-1..1]
   * @param {number} params.pluckPos   Normalized crossing position [0..1]
   */
  pluck({ freq, intensity = 0.6, pan = 0, pluckPos = 0.5 }) {
    if (!this.ctx || this.ctx.state !== 'running') return false;

    const clampedInt = Math.max(0.05, Math.min(1, intensity));
    const gain = 0.12 + clampedInt * 0.48;
    const brightness = 0.1 + Math.pow(clampedInt, 0.85) * 0.9;
    const clampedPluck = Math.max(0.12, Math.min(0.88, pluckPos));
    const clampedPan = Math.max(-0.8, Math.min(0.8, pan));

    if (this.mode === 'worklet' && this.workletNode) {
      this.workletNode.port.postMessage({
        type: 'pluck',
        freq,
        gain,
        brightness,
        pan: clampedPan,
        pluckPos: clampedPluck,
      });
      return true;
    }

    if (this.mode === 'fallback') {
      this._pluckFallback({ freq, gain, brightness, pan: clampedPan, pluckPos: clampedPluck });
      return true;
    }

    return false;
  }

  stopAll() {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'clear' });
    }
    for (const src of this.activeFallbackSources) {
      try {
        src.stop();
      } catch (_) {}
    }
    this.activeFallbackSources.clear();
  }

  /**
   * Procedural Karplus-Strong fallback using identical DSP kernel into an AudioBuffer.
   */
  _pluckFallback({ freq, gain, brightness, pan, pluckPos }) {
    const sr = this.ctx.sampleRate;
    const durationSec = 3.6;
    const totalSamples = Math.floor(sr * durationSec);
    const outBuffer = this.ctx.createBuffer(1, totalSamples, sr);
    const data = outBuffer.getChannelData(0);

    const safeFreq = Math.max(40, Math.min(3500, freq));
    const damp = 0.50 - brightness * 0.36;
    const exactDelay = Math.max(4, sr / safeFreq - damp);
    const delayInt = Math.ceil(exactDelay) + 2;
    const ring = new Float32Array(delayInt);

    const burstLen = Math.max(4, Math.floor(exactDelay));
    const rawNoise = new Float32Array(burstLen);
    for (let i = 0; i < burstLen; i++) rawNoise[i] = Math.random() * 2 - 1;

    const combOffset = Math.max(1, Math.min(burstLen - 1, Math.round(pluckPos * burstLen)));
    const exAlpha = 0.14 + brightness * 0.82;
    let lpState = 0;
    let mean = 0;
    for (let i = 0; i < burstLen; i++) {
      const comb = i >= combOffset ? rawNoise[i] - 0.65 * rawNoise[i - combOffset] : rawNoise[i];
      lpState = lpState + exAlpha * (comb - lpState);
      ring[i] = lpState;
      mean += lpState;
    }
    mean /= burstLen;
    for (let i = 0; i < burstLen; i++) ring[i] -= mean;

    const targetDecayPerSec = 0.24 + brightness * 0.16;
    const decay = Math.min(0.9993, Math.pow(targetDecayPerSec, 1 / safeFreq));
    const oneMinusDamp = 1 - damp;

    let wIdx = 0;
    let prev = ring[burstLen - 1];
    for (let i = 0; i < totalSamples; i++) {
      let rPos = wIdx - exactDelay;
      if (rPos < 0) rPos += delayInt;
      const idx0 = Math.floor(rPos);
      const idx1 = (idx0 + 1) % delayInt;
      const frac = rPos - idx0;

      const delayed = ring[idx0] * (1 - frac) + ring[idx1] * frac;
      const filtered = decay * (oneMinusDamp * delayed + damp * prev);
      prev = delayed;
      ring[wIdx] = filtered;
      wIdx = (wIdx + 1) % delayInt;
      data[i] = filtered * gain;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = outBuffer;

    if (this.ctx.createStereoPanner) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(panner);
      panner.connect(this.compressor);
    } else {
      src.connect(this.compressor);
    }

    this.activeFallbackSources.add(src);
    src.onended = () => this.activeFallbackSources.delete(src);
    src.start();
  }
}