// 4D Perlin Gradient Noise matching Blender's 4D Noise Texture (Scale, Detail=0, Distortion, Normalize)

const PERM = new Uint8Array(512);
(function initPerm() {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  // Deterministic seed so the pattern stays consistent across reloads
  let seed = 1337;
  for (let i = 255; i > 0; i--) {
    seed = (seed * 16807) % 2147483647;
    const j = seed % (i + 1);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
})();

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;

function grad4(hash, x, y, z, w) {
  const h = hash & 31;
  const a = h < 24 ? x : y;
  const b = h < 16 ? y : z;
  const c = h < 8 ? z : w;
  return ((h & 1) === 0 ? a : -a) + ((h & 2) === 0 ? b : -b) + ((h & 4) === 0 ? c : -c);
}

/**
 * Signed 4D Perlin noise in roughly [-1, 1] (matches Blender BLI_noise_generic_turbulence base).
 */
export function perlin4D(x, y, z, w) {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const Z = Math.floor(z) & 255;
  const W = Math.floor(w) & 255;

  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const zf = z - Math.floor(z);
  const wf = w - Math.floor(w);

  const u = fade(xf);
  const v = fade(yf);
  const t = fade(zf);
  const s = fade(wf);

  const A = PERM[X] + Y;
  const AA = PERM[A] + Z;
  const AB = PERM[A + 1] + Z;
  const B = PERM[X + 1] + Y;
  const BA = PERM[B] + Z;
  const BB = PERM[B + 1] + Z;

  const AAA = PERM[AA] + W;
  const AAB = PERM[AA + 1] + W;
  const ABA = PERM[AB] + W;
  const ABB = PERM[AB + 1] + W;
  const BAA = PERM[BA] + W;
  const BAB = PERM[BA + 1] + W;
  const BBA = PERM[BB] + W;
  const BBB = PERM[BB + 1] + W;

  const n0 = lerp(
    lerp(
      lerp(grad4(PERM[AAA], xf, yf, zf, wf), grad4(PERM[BAA], xf - 1, yf, zf, wf), u),
      lerp(grad4(PERM[ABA], xf, yf - 1, zf, wf), grad4(PERM[BBA], xf - 1, yf - 1, zf, wf), u),
      v
    ),
    lerp(
      lerp(grad4(PERM[AAB], xf, yf, zf - 1, wf), grad4(PERM[BAB], xf - 1, yf, zf - 1, wf), u),
      lerp(grad4(PERM[ABB], xf, yf - 1, zf - 1, wf), grad4(PERM[BBB], xf - 1, yf - 1, zf - 1, wf), u),
      v
    ),
    t
  );

  const n1 = lerp(
    lerp(
      lerp(grad4(PERM[AAA + 1], xf, yf, zf, wf - 1), grad4(PERM[BAA + 1], xf - 1, yf, zf, wf - 1), u),
      lerp(grad4(PERM[ABA + 1], xf, yf - 1, zf, wf - 1), grad4(PERM[BBA + 1], xf - 1, yf - 1, zf, wf - 1), u),
      v
    ),
    lerp(
      lerp(grad4(PERM[AAB + 1], xf, yf, zf - 1, wf - 1), grad4(PERM[BAB + 1], xf - 1, yf, zf - 1, wf - 1), u),
      lerp(grad4(PERM[ABB + 1], xf, yf - 1, zf - 1, wf - 1), grad4(PERM[BBB + 1], xf - 1, yf - 1, zf - 1, wf - 1), u),
      v
    ),
    t
  );

  return lerp(n0, n1, s) * 0.58;
}

/**
 * Blender 4D Noise Texture (fBM, Detail = 0.0, Normalize = true) with Distortion.
 * Returns normalized factor in [0, 1].
 */
export function blenderNoise4D(x, y, z, w, scale = 0.8, distortion = 1.0) {
  let px = x * scale;
  let py = y * scale;
  let pz = z * scale;
  let pw = w * scale;

  if (distortion !== 0) {
    const dx = perlin4D(px + 13.5, py + 7.2, pz - 4.1, pw + 2.9) * distortion;
    const dy = perlin4D(px - 9.1, py + 19.3, pz + 6.7, pw - 5.4) * distortion;
    const dz = perlin4D(px + 4.8, py - 11.6, pz + 15.2, pw + 8.1) * distortion;
    const dw = perlin4D(px - 6.3, py - 3.9, pz - 12.8, pw + 17.4) * distortion;
    px += dx;
    py += dy;
    pz += dz;
    pw += dw;
  }

  // Normalized to [0, 1] centered at 0.5 (matches Blender's Normalized single-octave fBM contrast)
  const val = 0.5 + perlin4D(px, py, pz, pw) * 0.65;
  return val < 0 ? 0 : val > 1 ? 1 : val;
}

/**
 * Seamless C1-continuous, constant-variance 100-frame loop along W returning raw normalized factor in [0, 1].
 */
export function loopedNoiseFactor(x, y, z, phase, {
  wSpan = 1.64,
  noiseScale = 0.8,
  distortion = 1.0,
} = {}) {
  const t = phase - Math.floor(phase);
  const w1 = t * wSpan;
  const w2 = (t - 1.0) * wSpan;

  const n1 = blenderNoise4D(x, y, z, w1, noiseScale, distortion) - 0.5;
  const n2 = blenderNoise4D(x, y, z, w2, noiseScale, distortion) - 0.5;

  // Smooth C1 cosine-squared weights + variance compensation so contrast stays 100% constant across the loop seam
  const angle = t * Math.PI * 0.5;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const wA = c * c;
  const wB = s * s;
  const norm = Math.sqrt(wA * wA + wB * wB);

  return Math.max(0, Math.min(1, 0.5 + (wA * n1 + wB * n2) / norm));
}

/**
 * Seamless C1-continuous, constant-variance 100-frame loop along W (W span = 1.640).
 * phase is in [0, 1), corresponding to frame 0..100.
 */
export function loopedBlenderScale(x, y, z, phase, {
  wSpan = 1.64,
  noiseScale = 0.8,
  distortion = 1.0,
  toMin = -0.4,
  toMax = 1.65,
} = {}) {
  const factor = loopedNoiseFactor(x, y, z, phase, { wSpan, noiseScale, distortion });

  // Blender Map Range (0..1 -> -0.400 .. 1.650), clamped >= 0 so shrunk spheres vanish cleanly without inverting
  const mapped = toMin + factor * (toMax - toMin);
  return mapped > 0.001 ? mapped : 0.0;
}

/**
 * Occasional localized 4D-noise "color explosion" intensity in [0, 1].
 * Most regions stay 0 (calm blue), while high-threshold pockets periodically flare up and fade out.
 */
export function loopedColorBurst(x, y, z, burstPhase) {
  // Offset spatial coordinates so color bursts happen independently from size waves
  const nField = loopedNoiseFactor(x + 6.7, y - 4.3, z + 9.1, burstPhase, {
    wSpan: 4.2,
    noiseScale: 1.65,
    distortion: 0.45,
  });

  // Temporal gate so explosions erupt in distinct waves with calm breathing pauses in between
  const gate = 0.5 + 0.5 * Math.sin(burstPhase * Math.PI * 4 - 0.7);
  const threshold = 0.76 - gate * 0.14; // oscillates between 0.62 (active burst) and 0.76 (calm)

  if (nField <= threshold) return 0;
  const norm = Math.min(1, (nField - threshold) / (0.82 - threshold));
  return norm * norm * (3 - 2 * norm);
}
