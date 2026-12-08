import gsap from 'gsap';
import ScrollTrigger from 'gsap/ScrollTrigger';
import Lenis from 'lenis';
import { SphereSceneController } from './scene.js';
import { initPixelTransitions } from './pixel-transition.js';
import { TelemetryOverlay } from './telemetry.js';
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
  hero: 'SPHERE // LIVE',
  about: '01 // ABOUT THREE.JS',
  architecture: '02 // HOVER CARDS FOR DEMO',
  ecosystem: '03 // ECOSYSTEM',
  'use-cases': '04 // USE CASES',
  resources: '05 // EXPLORE THREE.JS',
  footer: 'THREE.JS // END',
};

function getSectionKeyframes(isMobile) {
  if (isMobile) {
    return {
      hero:         { posX: 0.0, posY:  0.04, posZ: 0, scale: 0.76, rotY: 0.0, rotX:  0.08, camZ: 5.3, camY: 0.0, camFov: 44, dimFactor: 0.95, wireSpread: 1.0,  surgeBase: 0.05, globalOpacity: 0.95, horizonIntensity: 1.0 },
      about:        { posX: 0.0, posY:  0.02, posZ: 0, scale: 0.70, rotY: 1.7, rotX:  0.18, camZ: 5.6, camY: 0.0, camFov: 44, dimFactor: 0.72, wireSpread: 1.05, surgeBase: 0.12, globalOpacity: 0.82, horizonIntensity: 0.72 },
      architecture: { posX: 0.0, posY:  0.0,  posZ: 0, scale: 0.78, rotY: 3.3, rotX:  0.12, camZ: 5.7, camY: 0.0, camFov: 44, dimFactor: 0.76, wireSpread: 1.03, surgeBase: 0.16, globalOpacity: 0.85, horizonIntensity: 0.65 },
      ecosystem:    { posX: 0.0, posY:  0.0,  posZ: 0, scale: 0.72, rotY: 4.8, rotX:  0.05, camZ: 5.8, camY: 0.0, camFov: 44, dimFactor: 0.65, wireSpread: 1.0,  surgeBase: 0.10, globalOpacity: 0.0,  horizonIntensity: 0.4  },
      'use-cases':  { posX: 0.0, posY:  0.0,  posZ: 0, scale: 0.72, rotY: 6.1, rotX:  0.05, camZ: 5.8, camY: 0.0, camFov: 44, dimFactor: 0.65, wireSpread: 1.0,  surgeBase: 0.15, globalOpacity: 0.0,  horizonIntensity: 0.4  },
      resources:    { posX: 0.0, posY:  0.18, posZ: 0, scale: 0.78, rotY: 7.4, rotX:  0.06, camZ: 5.3, camY: 0.0, camFov: 44, dimFactor: 1.0,  wireSpread: 1.02, surgeBase: 0.25, globalOpacity: 0.96, horizonIntensity: 1.0  },
      footer:       { posX: 0.0, posY:  0.10, posZ: 0, scale: 0.70, rotY: 8.1, rotX:  0.02, camZ: 5.8, camY: 0.0, camFov: 44, dimFactor: 0.68, wireSpread: 1.0,  surgeBase: 0.10, globalOpacity: 0.55, horizonIntensity: 0.82 },
    };
  }

  return {
    // Hero: dead-center sphere right behind the white title (exact match to Screenshot 2)
    hero:         { posX:  0.0,  posY:  0.02, posZ: 0, scale: 1.04, rotY: 0.0, rotX:  0.08, camZ: 5.15, camY: 0.0, camFov: 42, dimFactor: 1.0,  wireSpread: 1.0,  surgeBase: 0.08, globalOpacity: 1.0,  horizonIntensity: 1.0  },
    // About: glides left smoothly behind sticky sidebar while right cards scroll
    about:        { posX: -1.55, posY: -0.05, posZ: 0, scale: 0.90, rotY: 1.8, rotX:  0.18, camZ: 5.55, camY: 0.0, camFov: 42, dimFactor: 0.85, wireSpread: 1.06, surgeBase: 0.16, globalOpacity: 0.92, horizonIntensity: 0.68 },
    // Architecture: re-centers behind the 6 live-demo cards
    architecture: { posX:  0.0,  posY:  0.03, posZ: 0, scale: 1.12, rotY: 3.5, rotX:  0.12, camZ: 5.65, camY: 0.0, camFov: 42, dimFactor: 0.84, wireSpread: 1.03, surgeBase: 0.20, globalOpacity: 0.90, horizonIntensity: 0.62 },
    // Light band (#eceefa): WebGL obscured & auto-paused
    ecosystem:    { posX:  0.0,  posY:  0.0,  posZ: 0, scale: 0.96, rotY: 5.0, rotX:  0.05, camZ: 5.6,  camY: 0.0, camFov: 42, dimFactor: 0.7,  wireSpread: 1.0,  surgeBase: 0.15, globalOpacity: 0.85, horizonIntensity: 0.5  },
    'use-cases':  { posX:  0.0,  posY:  0.0,  posZ: 0, scale: 0.96, rotY: 6.3, rotX:  0.05, camZ: 5.6,  camY: 0.0, camFov: 42, dimFactor: 0.7,  wireSpread: 1.0,  surgeBase: 0.18, globalOpacity: 0.85, horizonIntensity: 0.6  },
    // Dark Finale: sphere returns dead-center above CTA heading (exact match to Screenshots 3, 4, 5)
    resources:    { posX:  0.0,  posY:  0.22, posZ: 0, scale: 1.04, rotY: 7.5, rotX:  0.06, camZ: 5.15, camY: 0.0, camFov: 42, dimFactor: 1.05, wireSpread: 1.02, surgeBase: 0.28, globalOpacity: 1.0,  horizonIntensity: 1.0  },
    footer:       { posX:  0.0,  posY:  0.14, posZ: 0, scale: 0.94, rotY: 8.3, rotX:  0.02, camZ: 5.65, camY: 0.0, camFov: 42, dimFactor: 0.72, wireSpread: 1.0,  surgeBase: 0.12, globalOpacity: 0.65, horizonIntensity: 0.88 },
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

  document.querySelectorAll('[data-reveal]').forEach((el) => {
    const inHero = Boolean(el.closest('.hero'));
    if (inHero) {
      gsap.from(el, {
        y: 18,
        opacity: 0,
        duration: 0.85,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      });
    } else {
      gsap.from(el, {
        y: 22,
        opacity: 0,
        duration: 0.7,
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

  document.querySelectorAll('[data-reveal-group]').forEach((group) => {
    const items = group.querySelectorAll('[data-reveal-item]');
    if (!items.length) return;
    const inHero = Boolean(group.closest('.hero'));

    gsap.from(items, {
      y: 20,
      opacity: 0,
      duration: 0.65,
      stagger: 0.065,
      ease: 'power3.out',
      clearProps: 'transform,opacity',
      delay: inHero ? 0.16 : 0,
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
  const sceneCanvas = document.getElementById('scene-canvas');
  const telemetryCanvas = document.getElementById('telemetry-canvas');
  const siteHeader = document.getElementById('site-header');
  const lightBand = document.querySelector('.light-band');

  // 1. Initialize WebGL procedural particle & geodesic sphere
  let sceneController = null;
  if (sceneCanvas) {
    const controller = new SphereSceneController(sceneCanvas, { reducedMotion });
    const ok = await controller.init();
    if (ok) sceneController = controller;
  }

  // 2. Initialize 2D subtle telemetry overlay around the sphere
  let telemetry = null;
  if (telemetryCanvas && sceneController) {
    telemetry = new TelemetryOverlay(telemetryCanvas, { reducedMotion });
    telemetry.init();
  }

  // 3. Initialize procedural pixel transitions (Dark <-> Light #eceefa)
  initPixelTransitions(reducedMotion);

  // 4. UI micro-animations
  initTextScramble(reducedMotion);
  initSpotlightCards(reducedMotion);
  const modeManager = initInteractiveModes(sceneController);
  initScrollReveals(reducedMotion);

  // Sync About side pills automatically while scrolling past the 3 right-hand point cards
  const aboutCards = document.querySelectorAll('#about .point-card');
  if (aboutCards.length) {
    aboutCards.forEach((card, idx) => {
      ScrollTrigger.create({
        trigger: card,
        start: 'top 56%',
        end: 'bottom 44%',
        onEnter: () => modeManager.syncSidePillByIndex(idx),
        onEnterBack: () => modeManager.syncSidePillByIndex(idx),
      });
    });
  }

  // 5. Silky smooth inertial scroll (Lenis) synced with GSAP ticker
  let lenis = null;
  if (!reducedMotion) {
    lenis = new Lenis({
      lerp: 0.075,
      smoothWheel: true,
      wheelMultiplier: 0.92,
    });

    lenis.on('scroll', (e) => {
      ScrollTrigger.update();
      updateScrollProgress();
      if (sceneController && typeof e.velocity === 'number') {
        sceneController.setScrollVelocity(e.velocity * 0.03);
      }
      syncAll();
    });

    gsap.ticker.add((time) => {
      lenis.raf(time * 1000);
    });
    gsap.ticker.lagSmoothing(0);
  }

  // Smooth anchor links
  document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
    anchor.addEventListener('click', (e) => {
      const id = anchor.getAttribute('href');
      if (!id || id === '#') return;
      const target = document.querySelector(id);
      if (!target) return;
      e.preventDefault();
      if (lenis) {
        lenis.scrollTo(target, { offset: -66 });
      } else {
        target.scrollIntoView();
      }
    });
  });

  // Global pointer tracking for smooth 3D sphere tilt & light parallax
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

  // Continuous section choreography + theme header + GPU auto-pause under light band
  const sectionNodes = Array.from(document.querySelectorAll('[data-section]'));
  let sectionCenters = [];
  let currentSectionName = 'hero';

  const measureSections = () => {
    sectionCenters = sectionNodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      return {
        name: node.dataset.section,
        center: top + rect.height * 0.42,
      };
    });
  };

  function syncThemeAndVisibility() {
    if (!lightBand) return;
    const rect = lightBand.getBoundingClientRect();
    const vh = window.innerHeight;

    // Switch sticky header cleanly when light band reaches the header bar
    const headerOverLight = rect.top <= 48 && rect.bottom >= 48;
    if (siteHeader) {
      siteHeader.classList.toggle('is-light-header', headerOverLight);
    }

    // Hide HUD badge while light section occupies most of viewport
    const mostlyLight = rect.top < vh * 0.45 && rect.bottom > vh * 0.55;
    modeManager.setHiddenOnLight(mostlyLight);

    // Pause WebGL & Telemetry completely when opaque light band covers 100% of viewport
    const fullyObscured = rect.top <= -16 && rect.bottom >= vh + 16;
    sceneController?.setObscuredByLight(fullyObscured);
    telemetry?.setObscured(fullyObscured);
  }

  function syncAll() {
    syncThemeAndVisibility();
    if (!sectionCenters.length) return;

    const isMobile = window.innerWidth < 960;
    const keyframes = getSectionKeyframes(isMobile);
    const viewProbe = window.scrollY + window.innerHeight * 0.46;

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
      modeManager.setSectionHint(SECTION_HINTS[activeName] || 'SPHERE // LIVE');
    }

    if (sceneController && keyframes[from.name] && keyframes[to.name]) {
      const blended = interpolateKeyframes(keyframes[from.name], keyframes[to.name], t);
      sceneController.setScrollTarget(blended);
    }

    if (telemetry) {
      // Telemetry is clearest in Hero & Dark Finale (screenshots 2-5), quieter behind dense cards
      const showTelemetry =
        activeName === 'hero' || activeName === 'resources'
          ? 1.0
          : activeName === 'about' || activeName === 'architecture'
            ? 0.35
            : 0.0;
      telemetry.setOpacityFactor(showTelemetry);
    }
  }

  measureSections();
  updateScrollProgress();
  syncAll();

  window.addEventListener(
    'scroll',
    () => {
      updateScrollProgress();
      syncAll();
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
        syncAll();
      }, 150);
    },
    { passive: true }
  );
}

bootstrap();
