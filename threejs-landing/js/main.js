import gsap from 'gsap';
import ScrollTrigger from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { SphereSceneController } from './scene.js';
import {
  initTextScramble,
  initSpotlightCards,
  initInteractiveModes,
  updateScrollProgress,
  setActiveNav,
} from './ui.js';

gsap.registerPlugin(ScrollTrigger);

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

const SECTION_HINTS = {
  hero: 'SPHERE // HERO',
  about: '01 // ABOUT THREE.JS',
  architecture: '02 // HOVER CARDS FOR DEMO',
  ecosystem: '03 // ECOSYSTEM STACK',
  'use-cases': '04 // HOVER USE CASES',
  resources: '05 // RESOURCES',
  footer: 'THREE.JS // END',
};

function getSectionKeyframes(isMobile) {
  if (isMobile) {
    return {
      hero:         { posX: 0.0, posY: 0.34, scale: 0.72, rotY: 0.0, rotX: 0.12, camZ: 5.5, camY: 0.0, camFov: 46, dimFactor: 0.62, shellSpread: 1.0,  ringOpacity: 0.16, globalOpacity: 0.92 },
      about:        { posX: 0.0, posY: 0.05, scale: 0.68, rotY: 1.8, rotX: 0.22, camZ: 5.8, camY: 0.0, camFov: 46, dimFactor: 0.52, shellSpread: 1.08, ringOpacity: 0.10, globalOpacity: 0.85 },
      architecture: { posX: 0.0, posY: 0.0,  scale: 0.74, rotY: 3.4, rotX: 0.14, camZ: 5.9, camY: 0.0, camFov: 46, dimFactor: 0.52, shellSpread: 1.04, ringOpacity: 0.08, globalOpacity: 0.84 },
      ecosystem:    { posX: 0.0, posY: 0.0,  scale: 0.66, rotY: 5.0, rotX: -0.1, camZ: 5.9, camY: 0.0, camFov: 46, dimFactor: 0.48, shellSpread: 1.02, ringOpacity: 0.12, globalOpacity: 0.82 },
      'use-cases':  { posX: 0.0, posY: 0.0,  scale: 0.72, rotY: 6.4, rotX: 0.12, camZ: 5.9, camY: 0.0, camFov: 46, dimFactor: 0.52, shellSpread: 1.05, ringOpacity: 0.14, globalOpacity: 0.84 },
      resources:    { posX: 0.0, posY: 0.0,  scale: 0.64, rotY: 7.6, rotX: 0.05, camZ: 6.1, camY: 0.0, camFov: 46, dimFactor: 0.44, shellSpread: 1.0,  ringOpacity: 0.10, globalOpacity: 0.72 },
      footer:       { posX: 0.0, posY: -0.1, scale: 0.56, rotY: 8.2, rotX: 0.0,  camZ: 6.5, camY: 0.0, camFov: 46, dimFactor: 0.3,  shellSpread: 0.98, ringOpacity: 0.04, globalOpacity: 0.18 },
    };
  }

  return {
    hero:         { posX:  1.72, posY:  0.04, scale: 1.06, rotY: 0.0, rotX:  0.12, camZ: 5.35, camY: 0.0, camFov: 44, dimFactor: 1.0,  shellSpread: 1.0,  ringOpacity: 0.20, globalOpacity: 1.0  },
    about:        { posX: -1.68, posY: -0.05, scale: 0.94, rotY: 1.9, rotX:  0.24, camZ: 5.65, camY: 0.0, camFov: 44, dimFactor: 0.90, shellSpread: 1.10, ringOpacity: 0.12, globalOpacity: 0.96 },
    architecture: { posX:  0.0,  posY:  0.04, scale: 1.10, rotY: 3.6, rotX:  0.14, camZ: 5.85, camY: 0.0, camFov: 44, dimFactor: 0.76, shellSpread: 1.04, ringOpacity: 0.08, globalOpacity: 0.90 },
    ecosystem:    { posX:  1.72, posY: -0.04, scale: 0.90, rotY: 5.2, rotX: -0.10, camZ: 5.65, camY: 0.0, camFov: 44, dimFactor: 0.86, shellSpread: 1.02, ringOpacity: 0.14, globalOpacity: 0.94 },
    'use-cases':  { posX:  0.0,  posY:  0.0,  scale: 1.02, rotY: 6.7, rotX:  0.14, camZ: 5.75, camY: 0.0, camFov: 44, dimFactor: 0.80, shellSpread: 1.06, ringOpacity: 0.16, globalOpacity: 0.90 },
    resources:    { posX: -0.25, posY:  0.02, scale: 0.86, rotY: 7.9, rotX:  0.06, camZ: 6.0,  camY: 0.0, camFov: 44, dimFactor: 0.72, shellSpread: 1.0,  ringOpacity: 0.12, globalOpacity: 0.80 },
    footer:       { posX:  0.0,  posY: -0.15, scale: 0.76, rotY: 8.6, rotX:  0.0,  camZ: 6.45, camY: 0.0, camFov: 44, dimFactor: 0.42, shellSpread: 0.98, ringOpacity: 0.04, globalOpacity: 0.22 },
  };
}

function interpolateKeyframes(a, b, t) {
  const smooth = t * t * (3 - 2 * t);
  const out = {};
  for (const key in a) {
    out[key] = lerp(a[key], b[key], smooth);
  }
  return out;
}

function initScrollReveals(reducedMotion) {
  if (reducedMotion) return;

  // Individual headings & leads
  document.querySelectorAll('[data-reveal]').forEach((el) => {
    const inHero = Boolean(el.closest('.hero'));
    if (inHero) {
      gsap.from(el, {
        y: 20,
        opacity: 0,
        duration: 0.75,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      });
    } else {
      gsap.from(el, {
        y: 22,
        opacity: 0,
        duration: 0.65,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
        scrollTrigger: {
          trigger: el,
          start: 'top 88%',
          once: true,
        },
      });
    }
  });

  // Staggered card & row groups
  document.querySelectorAll('[data-reveal-group]').forEach((group) => {
    const items = group.querySelectorAll('[data-reveal-item]');
    if (!items.length) return;
    const inHero = Boolean(group.closest('.hero'));

    gsap.from(items, {
      y: 20,
      opacity: 0,
      duration: 0.6,
      stagger: 0.065,
      ease: 'power3.out',
      clearProps: 'transform,opacity',
      delay: inHero ? 0.18 : 0,
      scrollTrigger: inHero
        ? undefined
        : {
            trigger: group,
            start: 'top 86%',
            once: true,
          },
    });
  });
}

async function bootstrap() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = document.getElementById('scene-canvas');

  let sceneController = null;
  if (canvas) {
    const controller = new SphereSceneController(canvas, { reducedMotion });
    const ok = await controller.init();
    if (ok) {
      sceneController = controller;
    }
  }

  // UI micro-animations
  initTextScramble(reducedMotion);
  initSpotlightCards(reducedMotion);
  const modeManager = initInteractiveModes(sceneController);
  initScrollReveals(reducedMotion);

  // Smooth inertial scroll (Lenis) synced with GSAP ticker
  let lenis = null;
  if (!reducedMotion) {
    lenis = new Lenis({
      lerp: 0.085,
      smoothWheel: true,
      wheelMultiplier: 0.95,
    });

    lenis.on('scroll', (e) => {
      ScrollTrigger.update();
      updateScrollProgress();
      if (sceneController && typeof e.velocity === 'number') {
        sceneController.setScrollVelocity(e.velocity * 0.032);
      }
      syncSectionChoreography();
    });

    gsap.ticker.add((time) => {
      lenis.raf(time * 1000);
    });
    gsap.ticker.lagSmoothing(0);
  }

  // Smooth anchor navigation
  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', (e) => {
      const id = anchor.getAttribute('href');
      if (!id || id === '#') return;
      const target = document.querySelector(id);
      if (!target) return;
      e.preventDefault();
      if (lenis) {
        lenis.scrollTo(target, { offset: -68 });
      } else {
        target.scrollIntoView();
      }
    });
  });

  // Global pointer tracking for 3D parallax + cursor light
  if (sceneController && !reducedMotion) {
    window.addEventListener(
      'pointermove',
      (e) => {
        const nx = (e.clientX / window.innerWidth) * 2 - 1;
        const ny = (e.clientY / window.innerHeight) * 2 - 1;
        sceneController.setPointer(nx, ny);
      },
      { passive: true }
    );
  }

  // Continuous section-to-section 3D choreography based on viewport center
  const sectionNodes = Array.from(document.querySelectorAll('[data-section]'));
  let sectionCenters = [];
  let currentSectionName = 'hero';

  const measureSections = () => {
    sectionCenters = sectionNodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const height = rect.height;
      return {
        name: node.dataset.section,
        center: top + height * 0.42,
      };
    });
  };

  function syncSectionChoreography() {
    if (!sectionCenters.length) return;

    const isMobile = window.innerWidth < 960;
    const keyframes = getSectionKeyframes(isMobile);
    const viewProbe = window.scrollY + window.innerHeight * 0.46;

    // Determine active segment between two neighboring section centers
    let idx = 0;
    for (let i = 0; i < sectionCenters.length - 1; i++) {
      if (viewProbe >= sectionCenters[i].center) {
        idx = i;
      }
    }

    const from = sectionCenters[idx];
    const to = sectionCenters[Math.min(idx + 1, sectionCenters.length - 1)];

    let t = 0;
    if (to.center > from.center) {
      t = clamp((viewProbe - from.center) / (to.center - from.center), 0, 1);
    }

    const activeName = t > 0.52 ? to.name : from.name;
    if (activeName !== currentSectionName) {
      currentSectionName = activeName;
      setActiveNav(activeName);
      modeManager.clearPinnedIfOutside(activeName);
      modeManager.setSectionHint(SECTION_HINTS[activeName] || 'SPHERE // INTERACTIVE');
    }

    if (sceneController && keyframes[from.name] && keyframes[to.name]) {
      const blended = interpolateKeyframes(keyframes[from.name], keyframes[to.name], t);
      sceneController.setScrollTarget(blended);
    }
  }

  measureSections();
  updateScrollProgress();
  syncSectionChoreography();

  // Fallback native scroll listener for reduced-motion mode or programmatic jumps
  window.addEventListener(
    'scroll',
    () => {
      updateScrollProgress();
      syncSectionChoreography();
    },
    { passive: true }
  );

  let resizeTimer = null;
  window.addEventListener(
    'resize',
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        measureSections();
        ScrollTrigger.refresh();
        syncSectionChoreography();
      }, 150);
    },
    { passive: true }
  );
}

bootstrap();
