/**
 * One Euro Filter (Casiez et al., 2012)
 * Suppresses stationary landmark jitter while keeping fast hand motions responsive.
 */

class LowPassFilter {
  constructor(alpha, initVal = 0) {
    this.alpha = alpha;
    this.y = initVal;
    this.initialized = false;
  }

  filter(value, alpha) {
    this.alpha = alpha;
    if (!this.initialized) {
      this.y = value;
      this.initialized = true;
      return value;
    }
    this.y = alpha * value + (1 - alpha) * this.y;
    return this.y;
  }

  reset() {
    this.initialized = false;
  }
}

export class OneEuroFilter {
  constructor({ minCutoff = 1.6, beta = 22.0, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xFilter = new LowPassFilter(1);
    this.dxFilter = new LowPassFilter(1);
    this.lastTime = null;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(value, timestampSec) {
    if (this.lastTime === null) {
      this.lastTime = timestampSec;
      this.dxFilter.filter(0, 1);
      return this.xFilter.filter(value, 1);
    }

    const dt = Math.max(1 / 240, Math.min(0.1, timestampSec - this.lastTime));
    this.lastTime = timestampSec;

    const prevX = this.xFilter.initialized ? this.xFilter.y : value;
    const dx = (value - prevX) / dt;
    const edx = this.dxFilter.filter(dx, OneEuroFilter.alpha(this.dCutoff, dt));

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.xFilter.filter(value, OneEuroFilter.alpha(cutoff, dt));
  }

  reset() {
    this.lastTime = null;
    this.xFilter.reset();
    this.dxFilter.reset();
  }
}

export class HandLandmarkSmoother {
  constructor(landmarkCount = 21, options = { minCutoff: 1.6, beta: 24.0, dCutoff: 1.0 }) {
    this.filters = Array.from({ length: landmarkCount }, () => ({
      x: new OneEuroFilter(options),
      y: new OneEuroFilter(options),
      z: new OneEuroFilter({ minCutoff: 1.2, beta: 10.0, dCutoff: 1.0 }),
    }));
  }

  smooth(landmarks, timestampSec) {
    return landmarks.map((lm, i) => {
      const f = this.filters[i];
      return {
        x: f.x.filter(lm.x, timestampSec),
        y: f.y.filter(lm.y, timestampSec),
        z: f.z.filter(lm.z ?? 0, timestampSec),
      };
    });
  }

  reset() {
    for (const f of this.filters) {
      f.x.reset();
      f.y.reset();
      f.z.reset();
    }
  }
}