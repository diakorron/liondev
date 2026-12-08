const DARK_COLOR = '#07070b';
const LIGHT_COLOR = '#eceefa';
const ACCENT_BLUE = '#3b5bfe';
const ACCENT_NAVY = '#141a3a';
const ACCENT_SOFT = '#788df8';

function hash2D(x, y) {
  let n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * Procedural pixelated dither transitions between Dark (#07070b) and Light (#eceefa).
 * Dynamically generates/ripples blocks with scroll progress & subtle living blue pixels.
 * Only renders while visible in the viewport (0% CPU when off-screen).
 */
export function initPixelTransitions(reducedMotion) {
  const wrappers = Array.from(document.querySelectorAll('[data-pixel-transition]'));
  if (!wrappers.length) return;

  const instances = wrappers.map((wrapper) => {
    const canvas = wrapper.querySelector('.pixel-canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    const direction = wrapper.dataset.pixelTransition; // 'dark-to-light' | 'light-to-dark'

    const inst = {
      wrapper,
      canvas,
      ctx,
      direction,
      visible: false,
      cols: 0,
      rows: 0,
      cellSize: 20,
      width: 0,
      height: 0,
      cells: null, // Precomputed per-cell seeds (Float32Array, stride 4)
      scrollTarget: 0.5,
      scrollSmooth: 0.5,
      lastDraw: 0,
    };

    resizeInstance(inst);
    return inst;
  });

  function resizeInstance(inst) {
    const rect = inst.wrapper.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const cellSize = w < 640 ? 14 : w < 1024 ? 18 : 20;

    inst.width = w;
    inst.height = h;
    inst.cellSize = cellSize;
    inst.cols = Math.ceil(w / cellSize);
    inst.rows = Math.ceil(h / cellSize);

    // Integer 1:1 CSS pixel canvas for razor-sharp square pixel edges and tiny fill cost
    inst.canvas.width = w;
    inst.canvas.height = h;

    const total = inst.cols * inst.rows;
    const cells = new Float32Array(total * 4);
    for (let r = 0; r < inst.rows; r++) {
      for (let c = 0; c < inst.cols; c++) {
        const idx = (r * inst.cols + c) * 4;
        const h1 = hash2D(c + 1.3, r + 7.1);
        const h2 = hash2D(c * 2.1 + 19.7, r * 1.7 + 3.3);
        const colWave =
          Math.sin(c * 0.24) * 0.08 +
          Math.cos(c * 0.61 + 1.4) * 0.06;

        cells[idx] = h1; // base dither threshold
        cells[idx + 1] = h2; // accent blue / navy seed
        cells[idx + 2] = colWave; // organic ragged shoreline offset
        cells[idx + 3] = hash2D(c + 41.0, r + 97.0) * Math.PI * 2; // living shimmer phase
      }
    }
    inst.cells = cells;
    drawInstance(inst, 0);
  }

  function drawInstance(inst, timeSec) {
    const { ctx, width, height, cols, rows, cellSize, cells, direction } = inst;
    const isDarkToLight = direction === 'dark-to-light';

    // Fill solid base color first so we skip drawing ~50% of rectangles!
    ctx.fillStyle = isDarkToLight ? DARK_COLOR : LIGHT_COLOR;
    ctx.fillRect(0, 0, width, height);

    const fgMain = isDarkToLight ? LIGHT_COLOR : DARK_COLOR;
    const scrollShift = (inst.scrollSmooth - 0.5) * 0.22;

    for (let r = 0; r < rows; r++) {
      const ny = (r + 0.5) / rows; // 0 at top, 1 at bottom
      const y = r * cellSize;

      for (let c = 0; c < cols; c++) {
        const idx = (r * cols + c) * 4;
        const seed = cells[idx];
        const accentSeed = cells[idx + 1];
        const colWave = cells[idx + 2];
        const phase = cells[idx + 3];

        // Gentle organic wave that shifts smoothly as user scrolls + breathes slowly over time
        const livingPulse = reducedMotion
          ? 0
          : Math.sin(timeSec * 0.85 + phase + c * 0.14) * 0.065;

        // Effective probability of switching from top color to bottom color
        const edgeY = Math.max(0, Math.min(1, ny + colWave + scrollShift + livingPulse));
        // S-curve concentrated in the middle 75% so top/bottom rows blend cleanly into solid bands
        const prob = Math.pow(edgeY, 1.35);

        // Determine if cell sits inside the active jagged transition zone
        const distFromMid = Math.abs(edgeY - 0.5);
        const inTransitionZone = distFromMid < 0.36;

        // Scattered crisp electric-blue & navy blocks along the ragged seam (like Screenshot 1)
        const blueWave = reducedMotion
          ? accentSeed
          : (accentSeed + Math.sin(timeSec * 0.6 + phase) * 0.045);

        if (inTransitionZone && blueWave > 0.905) {
          ctx.fillStyle = ACCENT_BLUE;
          ctx.fillRect(c * cellSize, y, cellSize, cellSize);
        } else if (inTransitionZone && blueWave > 0.875 && blueWave <= 0.905) {
          ctx.fillStyle = isDarkToLight ? ACCENT_NAVY : ACCENT_SOFT;
          ctx.fillRect(c * cellSize, y, cellSize, cellSize);
        } else if (seed < prob) {
          ctx.fillStyle = fgMain;
          ctx.fillRect(c * cellSize, y, cellSize, cellSize);
        }
      }
    }
  }

  // Track visibility so off-screen strips consume 0% CPU
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        const found = instances.find((i) => i.wrapper === entry.target);
        if (found) found.visible = entry.isIntersecting;
      });
    },
    { rootMargin: '120px 0px' }
  );

  instances.forEach((inst) => observer.observe(inst.wrapper));

  let resizeTimer = null;
  window.addEventListener(
    'resize',
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        instances.forEach(resizeInstance);
      }, 140);
    },
    { passive: true }
  );

  if (reducedMotion) return;

  // Throttled smooth animation loop (~20 FPS is ideal for crisp retro pixel shimmer & ultra-low CPU)
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (document.hidden) return;

    const timeSec = now * 0.001;
    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i];
      if (!inst.visible) continue;

      // Update scroll-driven target smoothly
      const rect = inst.wrapper.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const ratio = Math.max(0, Math.min(1, (vh - rect.top) / (vh + rect.height)));
      inst.scrollTarget = ratio;
      inst.scrollSmooth += (inst.scrollTarget - inst.scrollSmooth) * 0.14;

      if (now - inst.lastDraw >= 45) {
        inst.lastDraw = now;
        drawInstance(inst, timeSec);
      }
    }
  };

  requestAnimationFrame(tick);
}
