const TELEMETRY_SNIPPETS = [
  {
    lines: ['THREE.WebGLRenderer', 'drawCalls: 4  //  60fps', 'pipeline: ACESFilmic'],
    accentLine: -1,
  },
  {
    lines: ['snoise(dir * 1.48 + uTime)', 'gl_PointSize = clamp(sz, 1.3, 8.5)', 'blending: AdditiveBlending'],
    accentLine: -1,
  },
  {
    lines: ['WARN: energy_surge -> node_flare', 'icosahedron.subdiv(2) :: 162v', 'bloom.threshold = 0.24'],
    accentLine: 0,
  },
  {
    lines: ['vec3 pink = vec3(1.0, 0.34, 0.56)', 'fresnel = pow(1.0 - ndotv, 1.45)', 'uniform float uNoiseAmp'],
    accentLine: -1,
  },
  {
    lines: ['0x7ff91a04  shader.compile()', 'GPU.points :: 4000 active', 'MEM.alloc  :: 0 B / frame'],
    accentLine: 0,
  },
  {
    lines: ['cam.fov = 42.0  //  perspective', 'lenis.lerp = 0.075', 'dpr = min(ratio, 1.5)'],
    accentLine: -1,
  },
];

/**
 * Whisper-subtle 2D monospace telemetry overlay floating around the 3D sphere perimeter
 * (exact bynar.io visual accent with zero DOM mutations).
 */
export class TelemetryOverlay {
  constructor(canvas, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.reducedMotion = reducedMotion;
    this.isObscured = false;
    this.opacityFactor = 1.0;
    this.lastDraw = 0;

    // 3 floating anchor slots around the sphere perimeter (matches screenshots 2-5)
    this.slots = [
      { rx: -0.25, ry: -0.17, snippetIdx: 0, phase: 0.0, speed: 0.24 },
      { rx: 0.21, ry: -0.04, snippetIdx: 1, phase: 2.2, speed: 0.21 },
      { rx: 0.19, ry: 0.18, snippetIdx: 2, phase: 4.3, speed: 0.26 },
    ];

    this._onResize = this._onResize.bind(this);
    this._tick = this._tick.bind(this);
  }

  init() {
    if (!this.ctx) return;
    this._resize();
    window.addEventListener('resize', this._onResize, { passive: true });

    if (this.reducedMotion) {
      this._draw(2.0);
    } else {
      requestAnimationFrame(this._tick);
    }
  }

  setObscured(obscured) {
    this.isObscured = obscured;
  }

  setOpacityFactor(val) {
    this.opacityFactor = Math.max(0, Math.min(1, val));
  }

  _resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _onResize() {
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._resize();
      if (this.reducedMotion) this._draw(2.0);
    }, 150);
  }

  _draw(timeSec) {
    const { ctx, w, h } = this;
    ctx.clearRect(0, 0, w, h);

    // Keep mobile super clean so small screens stay uncluttered
    if (w < 760 || this.opacityFactor < 0.04) return;

    ctx.font = '10px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'top';

    const cx = w * 0.5;
    const cy = h * 0.5;
    const spread = Math.min(w, h * 1.45);

    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const wave = Math.sin(timeSec * slot.speed + slot.phase);
      const alpha = Math.max(0, wave) * 0.42 * this.opacityFactor;

      // Rotate snippet quietly while invisible
      if (wave < -0.92 && !slot._cycled) {
        slot.snippetIdx = (slot.snippetIdx + 3) % TELEMETRY_SNIPPETS.length;
        slot._cycled = true;
      } else if (wave > 0) {
        slot._cycled = false;
      }

      if (alpha < 0.015) continue;

      const snippet = TELEMETRY_SNIPPETS[slot.snippetIdx];
      const driftY = Math.sin(timeSec * 0.4 + slot.phase) * 6;
      const x = cx + slot.rx * spread;
      const y = cy + slot.ry * h + driftY;

      for (let l = 0; l < snippet.lines.length; l++) {
        if (l === snippet.accentLine) {
          ctx.fillStyle = `rgba(255, 102, 134, ${(alpha * 1.15).toFixed(3)})`;
        } else {
          ctx.fillStyle = `rgba(182, 196, 238, ${alpha.toFixed(3)})`;
        }
        ctx.fillText(snippet.lines[l], x, y + l * 14);
      }
    }
  }

  _tick(now) {
    requestAnimationFrame(this._tick);
    if (document.hidden || this.isObscured) return;

    // Gentle 20 FPS cadence for whisper-subtle telemetry — virtually zero CPU cost
    if (now - this.lastDraw >= 50) {
      this.lastDraw = now;
      this._draw(now * 0.001);
    }
  }
}
