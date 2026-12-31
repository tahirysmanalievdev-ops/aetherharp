/**
 * HTML5 Canvas 2D Renderer
 * Optimized zero-shadowBlur layered glow rendering for smooth 60fps performance.
 */

import { FINGERTIP_INDICES, HAND_CONNECTIONS } from './gestures.js';

const MAX_RIPPLES = 24;
const MAX_PARTICLES = 120;

export class InstrumentRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.particles = [];
    this.ripples = [];
    this.backdropOpacity = 0.14;

    this._resize();
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(canvas);
  }

  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(1, rect.width || window.innerWidth);
    this.height = Math.max(1, rect.height || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
  }

  destroy() {
    this._ro.disconnect();
  }

  getCoverTransform(videoEl) {
    if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
      return { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, drawX: 0, drawY: 0, drawW: this.width, drawH: this.height };
    }

    const vAspect = videoEl.videoWidth / videoEl.videoHeight;
    const cAspect = this.width / this.height;

    let drawW, drawH, drawX, drawY;
    if (cAspect > vAspect) {
      drawW = this.width;
      drawH = this.width / vAspect;
      drawX = 0;
      drawY = (this.height - drawH) * 0.5;
    } else {
      drawH = this.height;
      drawW = this.height * vAspect;
      drawX = (this.width - drawW) * 0.5;
      drawY = 0;
    }

    return {
      offsetX: drawX / this.width,
      offsetY: drawY / this.height,
      scaleX: drawW / this.width,
      scaleY: drawH / this.height,
      drawX,
      drawY,
      drawW,
      drawH,
    };
  }

  spawnPluckFX(pluck) {
    const { string, hitPoint, intensity, dirSign } = pluck;
    const px = hitPoint.x * this.width;
    const py = hitPoint.y * this.height;

    if (this.ripples.length >= MAX_RIPPLES) {
      this.ripples.shift();
    }
    this.ripples.push({
      x: px,
      y: py,
      radius: 4,
      maxRadius: 30 + intensity * 56,
      alpha: 0.9,
      hue: string.palette.hue,
    });

    const dx = (string.b.x - string.a.x) * this.width;
    const dy = (string.b.y - string.a.y) * this.height;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = (-dy / len) * dirSign;
    const ny = (dx / len) * dirSign;

    const count = Math.round(5 + intensity * 11);
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles.shift();
      }
      const spread = (Math.random() - 0.5) * 1.3;
      const spd = (60 + Math.random() * 190) * (0.4 + intensity);
      const vx = (nx * Math.cos(spread) - ny * Math.sin(spread)) * spd + (dx / len) * (Math.random() - 0.5) * 40;
      const vy = (nx * Math.sin(spread) + ny * Math.cos(spread)) * spd + (dy / len) * (Math.random() - 0.5) * 40;

      this.particles.push({
        x: px,
        y: py,
        vx,
        vy,
        life: 1,
        decay: 1.7 + Math.random() * 1.4,
        size: 1.4 + Math.random() * (2.0 * intensity + 0.8),
        hue: string.palette.hue,
      });
    }
  }

  render({ videoEl, cameraActive, coverTransform, hands, strings, previewString, nowMs, dt }) {
    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    this._drawBackground(ctx, videoEl, cameraActive, coverTransform);
    this._drawStrings(ctx, strings, nowMs, dt);

    if (previewString) {
      this._drawPreviewString(ctx, previewString, nowMs);
    }

    this._updateAndDrawFX(ctx, dt);
    this._drawHands(ctx, hands, nowMs);

    if (cameraActive && hands.length === 0) {
      this._drawNoHandsHint(ctx, nowMs);
    }

    ctx.restore();
  }

  _drawBackground(ctx, videoEl, cameraActive, cover) {
    const w = this.width;
    const h = this.height;

    const grad = ctx.createRadialGradient(w * 0.5, h * 0.44, 20, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    grad.addColorStop(0, '#0b1224');
    grad.addColorStop(0.55, '#060a14');
    grad.addColorStop(1, '#03050a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (cameraActive && this.backdropOpacity > 0 && videoEl && videoEl.readyState >= 2) {
      ctx.save();
      ctx.globalAlpha = this.backdropOpacity;
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, cover.drawX, cover.drawY, cover.drawW, cover.drawH);
      ctx.restore();

      ctx.fillStyle = 'rgba(5, 9, 20, 0.45)';
      ctx.fillRect(0, 0, w, h);
    }

    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)';
    ctx.lineWidth = 1;
    const step = 64;
    ctx.beginPath();
    for (let x = (w % step) * 0.5; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = (h % step) * 0.5; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  _drawStrings(ctx, strings, nowMs, dt) {
    const w = this.width;
    const h = this.height;
    const tSec = nowMs * 0.001;

    for (const str of strings) {
      const ax = str.a.x * w;
      const ay = str.a.y * h;
      const bx = str.b.x * w;
      const by = str.b.y * h;

      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;

      let totalEnergy = 0;
      const elapsedSincePluck = (nowMs - str.lastPluckMs) * 0.001;
      const ageLockPulse = Math.max(0, 1 - (nowMs - str.createdAt) / 450);

      for (let m = 0; m < str.modes.length; m++) {
        str.modes[m] *= Math.exp(-3.2 * (1 + m * 0.25) * dt);
        totalEnergy += Math.abs(str.modes[m]);
      }

      const energyGlow = Math.min(1, totalEnergy * 0.06);
      const segments = 48;
      const pitchSpeed = 24 + (str.pitch.index / 23) * 26;

      const pts = new Array(segments + 1);
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        let disp = 0;

        if (totalEnergy > 0.05) {
          for (let m = 0; m < str.modes.length; m++) {
            const k = m + 1;
            const modalWave = Math.sin(k * Math.PI * u) * Math.sin(tSec * pitchSpeed * k + m * 0.7);
            disp += str.modes[m] * modalWave;
          }

          if (str.lastHitU !== null && elapsedSincePluck < 0.75) {
            const travel = elapsedSincePluck * 2.4;
            const dRight = Math.abs(u - (str.lastHitU + travel));
            const dLeft = Math.abs(u - (str.lastHitU - travel));
            const env = Math.exp(-elapsedSincePluck * 5.0) * Math.sin(Math.PI * u);
            const pulse = (Math.exp(-dRight * dRight * 90) + Math.exp(-dLeft * dLeft * 90)) * env;
            disp += pulse * str.lastIntensity * 14 * str.lastDirSign;
          }
        }

        pts[i] = {
          x: ax + dx * u + nx * disp,
          y: ay + dy * u + ny * disp,
        };
      }

      ctx.save();

      // Build wave path once and stroke in fast layered passes (no shadowBlur)
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i <= segments; i++) ctx.lineTo(pts[i].x, pts[i].y);

      // Wide outer halo
      ctx.strokeStyle = str.palette.glow;
      ctx.lineWidth = 10 + energyGlow * 12 + ageLockPulse * 8;
      ctx.globalAlpha = 0.14 + energyGlow * 0.22;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Mid glow
      ctx.lineWidth = 4.5 + energyGlow * 5;
      ctx.globalAlpha = 0.34 + energyGlow * 0.4;
      ctx.stroke();

      // Crisp inner filament
      ctx.strokeStyle = energyGlow > 0.35 ? '#ffffff' : str.palette.core;
      ctx.lineWidth = 1.8 + energyGlow * 1.6;
      ctx.globalAlpha = 0.94;
      ctx.stroke();

      // Endpoint anchors
      for (const end of [{ x: ax, y: ay }, { x: bx, y: by }]) {
        ctx.beginPath();
        ctx.arc(end.x, end.y, 8 + ageLockPulse * 8, 0, Math.PI * 2);
        ctx.fillStyle = str.palette.soft;
        ctx.globalAlpha = 0.7;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(end.x, end.y, 4.4 + ageLockPulse * 3.5, 0, Math.PI * 2);
        ctx.fillStyle = str.palette.core;
        ctx.globalAlpha = 0.95;
        ctx.fill();
      }

      const midX = (ax + bx) * 0.5 + nx * 18;
      const midY = (ay + by) * 0.5 + ny * 18;
      this._drawNotePill(ctx, midX, midY, str.pitch.note, str.palette, energyGlow);

      ctx.restore();
    }
  }

  _drawNotePill(ctx, x, y, text, palette, highlight = 0) {
    ctx.save();
    ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
    const textW = ctx.measureText(text).width;
    const pillW = textW + 16;
    const pillH = 22;

    const clampedX = Math.max(pillW * 0.5 + 8, Math.min(this.width - pillW * 0.5 - 8, x));
    const clampedY = Math.max(66, Math.min(this.height - 20, y));

    ctx.beginPath();
    ctx.roundRect(clampedX - pillW * 0.5, clampedY - pillH * 0.5, pillW, pillH, 999);
    ctx.fillStyle = palette.badgeBg;
    ctx.fill();
    ctx.lineWidth = 1 + highlight * 0.8;
    ctx.strokeStyle = highlight > 0.3 ? '#ffffff' : palette.badgeBorder;
    ctx.stroke();

    ctx.fillStyle = highlight > 0.3 ? '#ffffff' : palette.core;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, clampedX, clampedY + 0.5);
    ctx.restore();
  }

  _drawPreviewString(ctx, preview, nowMs) {
    const ax = preview.a.x * this.width;
    const ay = preview.a.y * this.height;
    const bx = preview.b.x * this.width;
    const by = preview.b.y * this.height;
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.012);

    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -(nowMs * 0.04);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
    ctx.lineWidth = 8 + pulse * 4;
    ctx.stroke();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.setLineDash([]);

    for (const pt of [{ x: ax, y: ay }, { x: bx, y: by }]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 7 + pulse * 2, 0, Math.PI * 2);
      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const midX = (ax + bx) * 0.5;
    const midY = (ay + by) * 0.5 - 24;
    const label = `${preview.pitch.note} • ${Math.round(preview.pitch.freq)} Hz`;
    ctx.font = '600 12.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const textW = ctx.measureText(label).width;
    const pillW = textW + 18;

    ctx.beginPath();
    ctx.roundRect(midX - pillW * 0.5, midY - 12, pillW, 24, 999);
    ctx.fillStyle = 'rgba(8, 22, 42, 0.9)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.8)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.fillStyle = '#bae6fd';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, midY + 0.5);
    ctx.restore();
  }

  _updateAndDrawFX(ctx, dt) {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.radius += (r.maxRadius - r.radius) * Math.min(1, dt * 11);
      r.alpha -= dt * 2.4;

      if (r.alpha <= 0.02) {
        this.ripples.splice(i, 1);
        continue;
      }

      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.strokeStyle = `hsla(${r.hue}, 96%, 72%, ${r.alpha})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.95;
      p.vy *= 0.95;
      p.life -= p.decay * dt;

      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }

      const r = p.size * p.life;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.1, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 100%, 70%, ${p.life * 0.25})`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 100%, 82%, ${p.life})`;
      ctx.fill();
    }
  }

  _drawHands(ctx, hands, nowMs) {
    const w = this.width;
    const h = this.height;

    for (const hand of hands) {
      const lm = hand.landmarks;
      const isLeft = hand.label === 'Left';
      const primary = isLeft ? '#38bdf8' : '#a78bfa';
      const softHalo = isLeft ? 'rgba(56, 189, 248, 0.24)' : 'rgba(167, 139, 250, 0.24)';
      const softLine = isLeft ? 'rgba(56, 189, 248, 0.38)' : 'rgba(167, 139, 250, 0.38)';

      ctx.save();

      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        ctx.moveTo(lm[a].x * w, lm[a].y * h);
        ctx.lineTo(lm[b].x * w, lm[b].y * h);
      }
      ctx.strokeStyle = softLine;
      ctx.lineWidth = 1.8;
      ctx.lineCap = 'round';
      ctx.stroke();

      for (let i = 0; i < lm.length; i++) {
        const x = lm[i].x * w;
        const y = lm[i].y * h;
        const isTip = FINGERTIP_INDICES.includes(i);

        if (isTip) {
          ctx.beginPath();
          ctx.arc(x, y, 8.5, 0, Math.PI * 2);
          ctx.fillStyle = softHalo;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(x, y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#f8fafc';
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = primary;
          ctx.fill();
        }
      }

      if (hand.pinchPoint && hand.pinchStrength > 0.35) {
        const px = hand.pinchPoint.x * w;
        const py = hand.pinchPoint.y * h;
        const r = hand.pinching ? 10 + Math.sin(nowMs * 0.015) * 1.5 : 14 - hand.pinchStrength * 4;

        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.strokeStyle = hand.pinching ? '#34d399' : primary;
        ctx.lineWidth = hand.pinching ? 2.4 : 1.4;
        ctx.globalAlpha = hand.pinching ? 0.95 : hand.pinchStrength * 0.65;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  _drawNoHandsHint(ctx, nowMs) {
    const pulse = 0.45 + 0.25 * Math.sin(nowMs * 0.004);
    ctx.save();
    ctx.font = '500 14px Inter, sans-serif';
    ctx.fillStyle = `rgba(148, 163, 184, ${pulse})`;
    ctx.textAlign = 'center';
    ctx.fillText('Show both hands to the camera — pinch & pull apart to create a string', this.width * 0.5, this.height - 32);
    ctx.restore();
  }
}