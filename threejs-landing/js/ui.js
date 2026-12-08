const SCRAMBLE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/·#';

/**
 * Single-run Text Scramble for technical mono labels when entering viewport.
 */
export function initTextScramble(reducedMotion) {
  if (reducedMotion) return;

  const elements = document.querySelectorAll('[data-scramble]');
  if (!elements.length) return;

  const runScramble = (el) => {
    const original = el.dataset.originalText || el.textContent.trim();
    el.dataset.originalText = original;

    const length = original.length;
    const duration = 520;
    const start = performance.now();

    const frame = (now) => {
      const progress = Math.min((now - start) / duration, 1);
      const revealed = Math.floor(progress * length);
      let html = '';

      for (let i = 0; i < length; i++) {
        const ch = original[i];
        const safeCh = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch;
        if (ch === ' ' || ch === '·' || ch === '/') {
          html += safeCh;
        } else if (i < revealed) {
          html += safeCh;
        } else if (i < revealed + 4) {
          const rand = SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
          html += `<span class="scramble-glyph">${rand}</span>`;
        } else {
          html += safeCh;
        }
      }

      if (progress < 1) {
        el.innerHTML = html;
        requestAnimationFrame(frame);
      } else {
        el.textContent = original;
      }
    };

    requestAnimationFrame(frame);
  };

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          runScramble(entry.target);
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.35 }
  );

  elements.forEach((el) => observer.observe(el));
}

/**
 * Subtle spotlight border/surface glow tracking the cursor on fine-pointer devices.
 */
export function initSpotlightCards(reducedMotion) {
  if (reducedMotion || !window.matchMedia('(pointer: fine)').matches) return;

  const cards = document.querySelectorAll('.spotlight-card');
  cards.forEach((card) => {
    card.addEventListener(
      'pointermove',
      (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
        card.style.setProperty('--my', `${e.clientY - rect.top}px`);
        card.style.setProperty('--spot-opacity', '1');
      },
      { passive: true }
    );

    card.addEventListener(
      'pointerleave',
      () => {
        card.style.setProperty('--spot-opacity', '0');
      },
      { passive: true }
    );
  });
}

/**
 * Connects interactive cards, side pills, and CTAs to 3D sphere modes + HUD badge.
 */
export function initInteractiveModes(sceneController) {
  const hud = document.getElementById('scene-hud');
  const hudLabel = document.getElementById('scene-hud-label');
  const triggers = document.querySelectorAll('[data-scene-mode]');
  const sidePills = document.querySelectorAll('.side-pill[data-scene-mode]');
  const isTouchLike = !window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  let pinnedEl = null;
  let hoveredEl = null;

  const updateHud = (label, isActive) => {
    if (!hud || !hudLabel) return;
    hudLabel.textContent = label || 'SPHERE // LIVE';
    hud.classList.add('is-visible');
    hud.classList.toggle('is-active', Boolean(isActive));
  };

  const syncSidePills = (mode) => {
    if (!sidePills.length) return;
    const isAboutMode = mode && mode.startsWith('about-');
    if (!isAboutMode) return;
    sidePills.forEach((pill) => {
      pill.classList.toggle('is-active', pill.dataset.sceneMode === mode);
    });
  };

  const applyMode = (el) => {
    triggers.forEach((item) => item.classList.remove('is-mode-active'));
    if (el) {
      el.classList.add('is-mode-active');
      const mode = el.dataset.sceneMode;
      const label = el.dataset.modeLabel || mode.toUpperCase();
      syncSidePills(mode);
      sceneController?.setInteractiveMode(mode);
      updateHud(label, true);
    } else {
      sceneController?.setInteractiveMode(null);
      updateHud('SPHERE // LIVE', false);
    }
  };

  if (sceneController) {
    setTimeout(() => updateHud('SPHERE // LIVE', false), 650);
  }

  triggers.forEach((el) => {
    if (!isTouchLike) {
      el.addEventListener('pointerenter', () => {
        hoveredEl = el;
        applyMode(el);
      });

      el.addEventListener('pointerleave', () => {
        if (hoveredEl === el) hoveredEl = null;
        applyMode(pinnedEl);
      });
    }

    el.addEventListener('focus', () => applyMode(el));
    el.addEventListener('blur', () => {
      if (pinnedEl !== el) applyMode(pinnedEl);
    });

    if (el.tagName !== 'A') {
      el.addEventListener('click', () => {
        if (pinnedEl === el) {
          pinnedEl = null;
          applyMode(hoveredEl && !isTouchLike ? hoveredEl : null);
        } else {
          pinnedEl = el;
          applyMode(el);
        }
      });

      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          el.click();
        } else if (e.key === 'Escape' && pinnedEl) {
          pinnedEl = null;
          applyMode(null);
        }
      });
    }
  });

  return {
    clearPinnedIfOutside(sectionName) {
      if (!pinnedEl) return;
      const ownerSection = pinnedEl.closest('[data-section]')?.dataset.section;
      if (ownerSection && ownerSection !== sectionName) {
        pinnedEl = null;
        if (!hoveredEl) applyMode(null);
      }
    },
    setSectionHint(label) {
      if (!pinnedEl && !hoveredEl) {
        updateHud(label, false);
      }
    },
    setHiddenOnLight(isLight) {
      if (hud) {
        hud.classList.toggle('is-hidden-on-light', isLight);
      }
    },
    syncSidePillByIndex(idx) {
      sidePills.forEach((pill, i) => {
        pill.classList.toggle('is-active', i === idx);
      });
    },
  };
}

/**
 * Updates top scroll progress bar using compositor-only transform: scaleX.
 */
export function updateScrollProgress() {
  const bar = document.getElementById('scroll-progress-bar');
  if (!bar) return;

  const doc = document.documentElement;
  const maxScroll = doc.scrollHeight - window.innerHeight;
  const ratio = maxScroll > 0 ? Math.min(Math.max(window.scrollY / maxScroll, 0), 1) : 0;
  bar.style.transform = `scaleX(${ratio})`;
}

/**
 * Highlights the active link in top navigation based on current section.
 */
export function setActiveNav(sectionName) {
  const links = document.querySelectorAll('.main-nav a[data-nav]');
  links.forEach((link) => {
    link.classList.toggle('is-active', link.dataset.nav === sectionName);
  });
}
