/**
 * Musical pitch system:
 * Exactly 24 discrete pitch levels built from C, D, Eb, G, Ab across octaves.
 * Longer strings map to lower pitches; shorter strings map to higher pitches.
 */

const SCALE_DEGREE_OFFSETS = [
  { name: 'C', semitone: 0 },
  { name: 'D', semitone: 2 },
  { name: 'Eb', semitone: 3 },
  { name: 'G', semitone: 7 },
  { name: 'Ab', semitone: 8 },
];

// Build exactly 24 pitches starting at C2 (MIDI 36) through G6 (MIDI 91)
export const PITCH_TABLE = (() => {
  const pitches = [];
  let octave = 2;
  let degree = 0;

  while (pitches.length < 24) {
    const { name, semitone } = SCALE_DEGREE_OFFSETS[degree];
    const midi = (octave + 1) * 12 + semitone;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    pitches.push({
      index: pitches.length,
      note: `${name}${octave}`,
      pitchClass: name,
      octave,
      midi,
      freq,
    });

    degree += 1;
    if (degree >= SCALE_DEGREE_OFFSETS.length) {
      degree = 0;
      octave += 1;
    }
  }
  return pitches;
})();

// Consistent length bounds normalized against canvas diagonal
export const MIN_NORM_LEN = 0.065; // Maps to shortest / highest pitch (G6)
export const MAX_NORM_LEN = 0.66;  // Maps to longest / lowest pitch (C2)

/**
 * Quantizes a diagonal-normalized string length into one of the 24 discrete pitches.
 * Longer strings -> lower note index (0 = C2); shorter strings -> higher note index (23 = G6).
 */
export function quantizeLengthToPitch(normLen) {
  const clamped = Math.max(MIN_NORM_LEN, Math.min(MAX_NORM_LEN, normLen));
  const t = (clamped - MIN_NORM_LEN) / (MAX_NORM_LEN - MIN_NORM_LEN); // 0 = short, 1 = long
  const index = Math.round((1 - t) * (PITCH_TABLE.length - 1));
  return PITCH_TABLE[index];
}

// Distinct futuristic palette cycled & harmonized with pitch height
const DISTINCT_HUES = [192, 272, 158, 326, 38, 212, 295, 174];

export function getStringPalette(pitchIndex, stringNumber) {
  const baseHue = DISTINCT_HUES[stringNumber % DISTINCT_HUES.length];
  const pitchShift = (pitchIndex / 23) * 14 - 7;
  const hue = (baseHue + pitchShift + 360) % 360;

  return {
    hue,
    core: `hsl(${hue}, 96%, 76%)`,
    glow: `hsla(${hue}, 95%, 60%, 0.85)`,
    soft: `hsla(${hue}, 90%, 62%, 0.22)`,
    badgeBg: `hsla(${hue}, 55%, 14%, 0.85)`,
    badgeBorder: `hsla(${hue}, 90%, 64%, 0.55)`,
  };
}