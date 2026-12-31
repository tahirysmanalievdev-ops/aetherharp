/**
 * Gesture Recognition & Physical Crossing Detection:
 * - Foreground-isolated hand filtering (rejects smaller/distant background hands)
 * - Strict minimum-cost slot assignment (prevents slot stealing & landmark teleports)
 * - Entry warmup & jump guards (prevents spurious pinches and phantom multi-string triggers)
 * - Exact 2D line-segment crossing detection for all 10 fingertips
 */

import { HandLandmarkSmoother } from './filters.js';
import { quantizeLengthToPitch } from './music.js';

export const FINGERTIP_INDICES = [4, 8, 12, 16, 20];

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const PINCH_ENGAGE_RATIO = 0.36;
const PINCH_RELEASE_RATIO = 0.52;
const MIN_STRING_NORM_LEN = 0.065;

// Foreground filtering & anti-interruption constants
const MIN_DETECTION_SCORE = 0.58;
const MIN_ABS_HAND_SCALE = 0.068;     // Palm length (wrist -> middle MCP) in aspect-corrected units
const MIN_REL_SCALE_TO_PRIMARY = 0.42;// Reject background hands < 42% size of foreground hand
const MAX_SLOT_JUMP = 0.28;           // Max per-frame palm jump allowed to stay in same slot
const HAND_TIMEOUT_MS = 200;
const HAND_WARMUP_MS = 140;           // Newly appearing hand must stabilize before pinching/plucking
const PINCH_RELEASE_CONFIRM_MS = 55;  // Prevents 1-frame occlusion from prematurely locking a string
const MAX_FINGERTIP_STEP = 0.20;      // Rejects impossible single-frame teleports
const MIN_CROSSING_DISP = 0.0022;
const PLUCK_COOLDOWN_MS = 115;
const STRING_ARM_DELAY_MS = 160;
const MAX_PLUCKS_PER_FRAME = 4;

function distAspect(a, b, aspect) {
  return Math.hypot((b.x - a.x) * aspect, b.y - a.y);
}

function intersectSegments(p1, p2, q1, q2) {
  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = q2.x - q1.x;
  const sy = q2.y - q1.y;

  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;

  const qpx = q1.x - p1.x;
  const qpy = q1.y - p1.y;

  const u = (qpx * sy - qpy * sx) / denom;
  const t = (qpx * ry - qpy * rx) / denom;

  if (u >= 0 && u <= 1 && t >= 0 && t <= 1) {
    return {
      u,
      t,
      point: {
        x: q1.x + t * sx,
        y: q1.y + t * sy,
      },
    };
  }
  return null;
}

export class GestureEngine {
  constructor() {
    this.slots = [this._createSlot(0), this._createSlot(1)];
    this.createState = 'IDLE'; // 'IDLE' | 'CREATING' | 'WAIT_RELEASE'
    this.previewEndpoints = null;
    this.releaseHoldStartMs = null;
    this.pluckCooldowns = new Map();
    this.lastDetectMs = null;
    this.foregroundScaleEma = 0;
  }

  _createSlot(id) {
    return {
      id,
      active: false,
      firstSeenMs: 0,
      lastSeenMs: 0,
      wrist: null,
      palmCenter: null,
      scale: 0,
      label: id === 0 ? 'Hand A' : 'Hand B',
      smoother: new HandLandmarkSmoother(21),
      landmarks: null,
      pinching: false,
      pinchStrength: 0,
      pinchPoint: null,
      prevTips: new Map(),
    };
  }

  reset() {
    this.createState = 'IDLE';
    this.previewEndpoints = null;
    this.releaseHoldStartMs = null;
    this.pluckCooldowns.clear();
    this.lastDetectMs = null;
    this.foregroundScaleEma = 0;
    for (const slot of this.slots) {
      this._clearSlot(slot);
    }
  }

  _clearSlot(slot) {
    slot.active = false;
    slot.firstSeenMs = 0;
    slot.lastSeenMs = 0;
    slot.landmarks = null;
    slot.wrist = null;
    slot.palmCenter = null;
    slot.scale = 0;
    slot.pinching = false;
    slot.pinchStrength = 0;
    slot.pinchPoint = null;
    slot.prevTips.clear();
    slot.smoother.reset();
  }

  _mapDetections(rawResult, coverTransform, aspect) {
    const rawHands = rawResult?.landmarks || [];
    const rawHandedness = rawResult?.handedness || [];
    const mapped = [];

    for (let i = 0; i < rawHands.length; i++) {
      const score = rawHandedness[i]?.[0]?.score ?? 1;
      if (score < MIN_DETECTION_SCORE) continue;

      const lmList = rawHands[i].map((lm) => {
        const mx = 1 - lm.x;
        return {
          x: coverTransform.offsetX + mx * coverTransform.scaleX,
          y: coverTransform.offsetY + lm.y * coverTransform.scaleY,
          z: lm.z ?? 0,
        };
      });

      const wrist = lmList[0];
      const middleMcp = lmList[9];
      const palmCenter = {
        x: (wrist.x + middleMcp.x) * 0.5,
        y: (wrist.y + middleMcp.y) * 0.5,
      };

      // Reject off-screen edge artifacts
      if (
        palmCenter.x < -0.06 ||
        palmCenter.x > 1.06 ||
        palmCenter.y < -0.06 ||
        palmCenter.y > 1.06
      ) {
        continue;
      }

      const scale = distAspect(wrist, middleMcp, aspect);
      const rawCat = rawHandedness[i]?.[0]?.categoryName;
      const label = rawCat === 'Left' ? 'Right' : rawCat === 'Right' ? 'Left' : `Hand ${i + 1}`;

      mapped.push({ landmarks: lmList, wrist, palmCenter, scale, score, label });
    }
    return mapped;
  }

  /**
   * Filters out distant background hands and retains at most the 2 true foreground hands.
   */
  _filterForegroundDetections(detections, aspect) {
    // 1. Absolute minimum size check
    const largeEnough = detections.filter((d) => d.scale >= MIN_ABS_HAND_SCALE);
    if (largeEnough.length === 0) return [];

    // 2. Determine foreground reference scale from active slots or largest visible hand
    const activeScales = this.slots.filter((s) => s.active && s.scale > 0).map((s) => s.scale);
    const maxCandidateScale = Math.max(...largeEnough.map((d) => d.scale));
    const currentRef = activeScales.length > 0 ? Math.max(...activeScales) : maxCandidateScale;

    if (this.foregroundScaleEma === 0) {
      this.foregroundScaleEma = currentRef;
    } else if (activeScales.length > 0) {
      this.foregroundScaleEma = this.foregroundScaleEma * 0.85 + currentRef * 0.15;
    } else {
      this.foregroundScaleEma = maxCandidateScale;
    }

    const refScale = Math.max(this.foregroundScaleEma, currentRef);
    const foreground = largeEnough.filter((d) => d.scale >= refScale * MIN_REL_SCALE_TO_PRIMARY);

    if (foreground.length <= 2) return foreground;

    // 3. If >2 foreground hands exist (e.g. numHands=3), prioritize hands already tracked in slots + largest scale
    const activeSlots = this.slots.filter((s) => s.active && s.palmCenter);
    const scored = foreground.map((d) => {
      let minSlotDist = Infinity;
      for (const s of activeSlots) {
        const dist = distAspect(d.palmCenter, s.palmCenter, aspect);
        if (dist < minSlotDist) minSlotDist = dist;
      }
      const continuityBonus = minSlotDist < MAX_SLOT_JUMP ? 10 - minSlotDist * 10 : 0;
      return { det: d, rank: continuityBonus + d.scale * 4 };
    });

    scored.sort((a, b) => b.rank - a.rank);
    return [scored[0].det, scored[1].det];
  }

  /**
   * Strict slot-preserving assignment:
   * - Active slots only accept detections within MAX_SLOT_JUMP
   * - New detections only enter inactive slots (never stealing an active foreground slot)
   */
  _assignSlots(detections, nowMs, aspect) {
    const activeSlots = this.slots.filter((s) => s.active && s.palmCenter);
    const slotToDet = new Map();
    const usedDets = new Set();

    if (activeSlots.length === 1 && detections.length > 0) {
      const slot = activeSlots[0];
      let bestIdx = -1;
      let bestDist = MAX_SLOT_JUMP;
      for (let i = 0; i < detections.length; i++) {
        const d = distAspect(detections[i].palmCenter, slot.palmCenter, aspect);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx !== -1) {
        slotToDet.set(slot.id, detections[bestIdx]);
        usedDets.add(bestIdx);
      }
    } else if (activeSlots.length === 2 && detections.length === 1) {
      const det = detections[0];
      let bestSlot = null;
      let bestDist = MAX_SLOT_JUMP;
      for (const slot of activeSlots) {
        const d = distAspect(det.palmCenter, slot.palmCenter, aspect);
        if (d < bestDist) {
          bestDist = d;
          bestSlot = slot;
        }
      }
      if (bestSlot) {
        slotToDet.set(bestSlot.id, det);
        usedDets.add(0);
      }
    } else if (activeSlots.length === 2 && detections.length === 2) {
      const s0 = this.slots[0];
      const s1 = this.slots[1];
      const d00 = distAspect(detections[0].palmCenter, s0.palmCenter, aspect);
      const d11 = distAspect(detections[1].palmCenter, s1.palmCenter, aspect);
      const d01 = distAspect(detections[1].palmCenter, s0.palmCenter, aspect);
      const d10 = distAspect(detections[0].palmCenter, s1.palmCenter, aspect);

      const directValid = d00 < MAX_SLOT_JUMP && d11 < MAX_SLOT_JUMP;
      const swapValid = d01 < MAX_SLOT_JUMP && d10 < MAX_SLOT_JUMP;

      if (directValid && (!swapValid || d00 + d11 <= d01 + d10)) {
        slotToDet.set(0, detections[0]);
        slotToDet.set(1, detections[1]);
        usedDets.add(0);
        usedDets.add(1);
      } else if (swapValid) {
        slotToDet.set(0, detections[1]);
        slotToDet.set(1, detections[0]);
        usedDets.add(0);
        usedDets.add(1);
      } else {
        // Fallback: match whichever individual pair is valid so one hand isn't corrupted
        const candidates = [
          { slotId: 0, detIdx: 0, dist: d00 },
          { slotId: 1, detIdx: 1, dist: d11 },
          { slotId: 0, detIdx: 1, dist: d01 },
          { slotId: 1, detIdx: 0, dist: d10 },
        ].filter((c) => c.dist < MAX_SLOT_JUMP);
        candidates.sort((a, b) => a.dist - b.dist);
        if (candidates.length > 0) {
          slotToDet.set(candidates[0].slotId, detections[candidates[0].detIdx]);
          usedDets.add(candidates[0].detIdx);
        }
      }
    }

    // Place any remaining unmatched foreground detections ONLY into inactive slots
    for (let i = 0; i < detections.length; i++) {
      if (usedDets.has(i)) continue;
      const freeSlot = this.slots.find((s) => !s.active && !slotToDet.has(s.id));
      if (freeSlot) {
        slotToDet.set(freeSlot.id, detections[i]);
        usedDets.add(i);
      }
    }

    // Apply updates and expire timed-out slots
    for (const slot of this.slots) {
      const det = slotToDet.get(slot.id);
      if (det) {
        const isNewEntry = !slot.active;
        if (isNewEntry) {
          slot.smoother.reset();
          slot.prevTips.clear();
          slot.pinching = false;
          slot.firstSeenMs = nowMs;
        }
        slot.active = true;
        slot.lastSeenMs = nowMs;
        slot.wrist = det.wrist;
        slot.palmCenter = det.palmCenter;
        slot.scale = det.scale;
        slot.label = det.label;
        slot.landmarks = slot.smoother.smooth(det.landmarks, nowMs * 0.001);
      } else if (slot.active && nowMs - slot.lastSeenMs > HAND_TIMEOUT_MS) {
        this._clearSlot(slot);
      }
    }

    if (!this.slots[0].active && !this.slots[1].active) {
      this.foregroundScaleEma = 0;
    }
  }

  update({ rawResult, strings, coverTransform, canvasWidth, canvasHeight, nowMs }) {
    const aspect = canvasWidth / Math.max(1, canvasHeight);
    const diagNormDenominator = Math.hypot(aspect, 1);

    let hasNewFrame = false;
    let detectDt = 1 / 30;

    if (rawResult) {
      hasNewFrame = true;
      detectDt =
        this.lastDetectMs === null
          ? 1 / 30
          : Math.max(0.008, Math.min(0.1, (nowMs - this.lastDetectMs) * 0.001));
      this.lastDetectMs = nowMs;

      const mapped = this._mapDetections(rawResult, coverTransform, aspect);
      const validForeground = this._filterForegroundDetections(mapped, aspect);
      this._assignSlots(validForeground, nowMs, aspect);
    } else {
      for (const slot of this.slots) {
        if (slot.active && nowMs - slot.lastSeenMs > HAND_TIMEOUT_MS) {
          this._clearSlot(slot);
        }
      }
      if (!this.slots[0].active && !this.slots[1].active) {
        this.foregroundScaleEma = 0;
      }
    }

    // Update pinch metrics for active slots
    const activeHands = [];
    for (const slot of this.slots) {
      if (!slot.active || !slot.landmarks) continue;

      if (hasNewFrame && slot.lastSeenMs === nowMs) {
        const lm = slot.landmarks;
        const wrist = lm[0];
        const middleMcp = lm[9];
        const thumbTip = lm[4];
        const indexTip = lm[8];

        const handScale = Math.max(MIN_ABS_HAND_SCALE, distAspect(wrist, middleMcp, aspect));
        const pinchDist = distAspect(thumbTip, indexTip, aspect);
        const ratio = pinchDist / handScale;
        const warmedUp = nowMs - slot.firstSeenMs >= HAND_WARMUP_MS;

        if (!warmedUp) {
          slot.pinching = false;
        } else if (slot.pinching) {
          if (ratio > PINCH_RELEASE_RATIO) {
            slot.pinching = false;
          }
        } else if (ratio < PINCH_ENGAGE_RATIO) {
          slot.pinching = true;
        }

        slot.pinchStrength = warmedUp ? Math.max(0, Math.min(1, 1 - (ratio - 0.2) / 0.45)) : 0;
        slot.pinchPoint = {
          x: (thumbTip.x + indexTip.x) * 0.5,
          y: (thumbTip.y + indexTip.y) * 0.5,
        };
      }

      activeHands.push(slot);
    }

    // Dual-hand string creation state machine with scale parity + release debounce
    let createdString = null;
    const bothVisible = activeHands.length === 2;
    const scalesCompatible =
      bothVisible &&
      Math.min(activeHands[0].scale, activeHands[1].scale) /
        Math.max(activeHands[0].scale, activeHands[1].scale) >=
        0.45;
    const bothPinching =
      bothVisible && scalesCompatible && activeHands[0].pinching && activeHands[1].pinching;
    const anyPinching = activeHands.some((h) => h.pinching);

    if (this.createState === 'IDLE') {
      if (bothPinching) {
        this.createState = 'CREATING';
        this.releaseHoldStartMs = null;
      }
    }

    if (this.createState === 'CREATING') {
      if (bothPinching) {
        this.releaseHoldStartMs = null;
        const a = { ...activeHands[0].pinchPoint };
        const b = { ...activeHands[1].pinchPoint };
        const normLen = distAspect(a, b, aspect) / diagNormDenominator;
        const pitch = quantizeLengthToPitch(normLen);
        this.previewEndpoints = { a, b, normLen, pitch };
      } else {
        // Confirm release over PINCH_RELEASE_CONFIRM_MS so 1-frame flickers don't snap-lock
        if (this.releaseHoldStartMs === null) {
          this.releaseHoldStartMs = nowMs;
        }
        if (nowMs - this.releaseHoldStartMs >= PINCH_RELEASE_CONFIRM_MS || !bothVisible) {
          if (this.previewEndpoints && this.previewEndpoints.normLen >= MIN_STRING_NORM_LEN) {
            createdString = {
              a: this.previewEndpoints.a,
              b: this.previewEndpoints.b,
              normLen: this.previewEndpoints.normLen,
              pitch: this.previewEndpoints.pitch,
            };
          }
          this.previewEndpoints = null;
          this.releaseHoldStartMs = null;
          this.createState = anyPinching ? 'WAIT_RELEASE' : 'IDLE';
        }
      }
    } else if (this.createState === 'WAIT_RELEASE') {
      if (!anyPinching) {
        this.createState = 'IDLE';
      }
    }

    // Fingertip crossing detection (runs ONLY on fresh landmark detections)
    const plucks = [];
    if (hasNewFrame) {
      for (const slot of activeHands) {
        if (slot.lastSeenMs !== nowMs) continue;
        if (nowMs - slot.firstSeenMs < HAND_WARMUP_MS) continue;

        const lm = slot.landmarks;
        for (const fingerIdx of FINGERTIP_INDICES) {
          const curr = { x: lm[fingerIdx].x, y: lm[fingerIdx].y };
          const prev = slot.prevTips.get(fingerIdx);
          slot.prevTips.set(fingerIdx, curr);

          if (!prev) continue;
          if (slot.pinching && (fingerIdx === 4 || fingerIdx === 8)) continue;

          const moveDist = distAspect(prev, curr, aspect);
          if (moveDist < MIN_CROSSING_DISP || moveDist > MAX_FINGERTIP_STEP) continue;

          const speed = moveDist / detectDt;

          for (const str of strings) {
            if (plucks.length >= MAX_PLUCKS_PER_FRAME) break;
            if (nowMs - str.createdAt < STRING_ARM_DELAY_MS) continue;

            const cooldownKey = `${slot.id}:${fingerIdx}:${str.id}`;
            const lastHit = this.pluckCooldowns.get(cooldownKey) ?? -Infinity;
            if (nowMs - lastHit < PLUCK_COOLDOWN_MS) continue;

            const hit = intersectSegments(prev, curr, str.a, str.b);
            if (hit) {
              this.pluckCooldowns.set(cooldownKey, nowMs);

              const intensity = Math.max(0.08, Math.min(1, (speed - 0.12) / 2.6));
              const sdx = str.b.x - str.a.x;
              const sdy = str.b.y - str.a.y;
              const mdx = curr.x - prev.x;
              const mdy = curr.y - prev.y;
              const dirSign = sdx * mdy - sdy * mdx >= 0 ? 1 : -1;

              plucks.push({
                string: str,
                fingerIdx,
                tHit: hit.t,
                hitPoint: hit.point,
                speed,
                intensity,
                dirSign,
              });
            }
          }
        }
      }
    }

    return {
      hands: activeHands,
      previewString: this.previewEndpoints,
      createdString,
      plucks,
    };
  }
}