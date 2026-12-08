import Lenis from 'lenis';
import { LivingSphere } from './sphere.js';

function getNativeScrollProgress() {
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  if (maxScroll <= 0) return 0;
  return Math.min(Math.max(window.scrollY / maxScroll, 0), 1);
}

async function init() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = document.getElementById('sphere-canvas');
  if (!canvas) return;

  const sphere = new LivingSphere(canvas, { reducedMotion });
  const ok = await sphere.init();
  if (!ok) return;

  // Stage 1 smooth scroll: ultra-silky low-lerp Lenis (Stage 2 damping happens inside sphere.js)
  if (!reducedMotion) {
    const lenis = new Lenis({
      lerp: 0.04,
      smoothWheel: true,
      wheelMultiplier: 0.78,
      touchMultiplier: 1.15,
    });

    lenis.on('scroll', () => {
      sphere.setScrollProgress(lenis.progress);
    });

    const raf = (now) => {
      if (!document.hidden) {
        lenis.raf(now);
      }
      requestAnimationFrame(raf);
    };
    requestAnimationFrame(raf);
  } else {
    window.addEventListener(
      'scroll',
      () => {
        sphere.setScrollProgress(getNativeScrollProgress());
      },
      { passive: true }
    );
  }

  // Initial scroll sync
  sphere.setScrollProgress(getNativeScrollProgress());

  // Pointer proximity & side tracking (mouse and touch drag)
  if (!reducedMotion) {
    window.addEventListener(
      'pointermove',
      (e) => {
        const nx = (e.clientX / window.innerWidth) * 2 - 1;
        const ny = (e.clientY / window.innerHeight) * 2 - 1;
        sphere.setPointer(nx, ny, true);
      },
      { passive: true }
    );

    const releasePointer = () => {
      sphere.setPointer(0, 0, false);
    };

    document.addEventListener('pointerleave', releasePointer);
    window.addEventListener('blur', releasePointer);
  }
}

init();
