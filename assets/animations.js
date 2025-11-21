(() => {
  const observed = new WeakSet();
  const tiltBound = new WeakSet();
  let dropdownListenerBound = false;
  let orbitFieldCreated = false;

  // ---------- Reveal on scroll ----------
  function ensureObserver() {
    if (ensureObserver.instance) return ensureObserver.instance;
    ensureObserver.instance = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          ensureObserver.instance.unobserve(entry.target);
        }
      }
    }, { threshold: 0.05, rootMargin: '0px 0px -20px 0px' });
    return ensureObserver.instance;
  }

  function registerReveal(root = document) {
    const observer = ensureObserver();
    root.querySelectorAll('[data-animate]').forEach((el) => {
      if (observed.has(el)) return;
      observed.add(el);
      observer.observe(el);
    });
  }

  // ---------- Gentle tilt (size-aware, clamped, smoothed) ----------
  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // BIG CHANGE: the max angle depends on element size.
  // Large panels & cards barely move; small badges can move a bit more.
  function getMaxAngle(el) {
    const r = el.getBoundingClientRect();
    const diag = Math.hypot(r.width, r.height);

    // Base by size
    let max = 3;               // tiny elements
    if (diag > 500)  max = 1.2;  // medium tiles
    if (diag > 900)  max = 0.7;  // big cards/panels
    if (diag > 1400) max = 0.4;  // very large sections

    // Extra damping for heavy blocks we know about
    if (
      el.classList.contains('panel') ||
      el.classList.contains('task-card') ||
      el.closest('#task-list') ||
      el.classList.contains('calendar-shell')
    ) {
      max = Math.min(max, 0.45);
    }
    return max;
  }

  function computeTilt(target, event) {
    const rect = target.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const nx = (x / rect.width) * 2 - 1;   // -1..1
    const ny = (y / rect.height) * 2 - 1;  // -1..1

    // Clamp edges harder so corners don't snap or wobble
    const clamp = (v, max = 0.75) => Math.max(-max, Math.min(max, v));
    const cx = clamp(nx);
    const cy = clamp(ny);

    // Slight edge dampening
    const edge = Math.max(Math.abs(cx), Math.abs(cy));
    const damp = 0.9 - edge * 0.25; // 0.65..0.9

    const MAX = getMaxAngle(target);
    const ry = cx * MAX * damp;   // rotateY
    const rx = -cy * MAX * damp;  // rotateX

    return { rx, ry };
  }

  function animateToTilt(target, rx, ry) {
    if (!target._tilt) target._tilt = { rx: 0, ry: 0, raf: 0 };
    const state = target._tilt;
    cancelAnimationFrame(state.raf);

    const tick = () => {
      state.rx = lerp(state.rx, rx, 0.16);
      state.ry = lerp(state.ry, ry, 0.16);
      target.style.transform = `perspective(700px) rotateX(${state.rx.toFixed(3)}deg) rotateY(${state.ry.toFixed(3)}deg)`;

      if (Math.abs(state.rx - rx) > 0.04 || Math.abs(state.ry - ry) > 0.04) {
        state.raf = requestAnimationFrame(tick);
      }
    };
    state.raf = requestAnimationFrame(tick);
  }

  function handleTilt(event) {
    // Ignore touch pointers entirely
    if (event.pointerType && event.pointerType !== 'mouse') return;
    const target = event.currentTarget;
    const { rx, ry } = computeTilt(target, event);
    animateToTilt(target, rx, ry);
  }

  function resetTilt(event) {
    const target = event.currentTarget;
    if (!target._tilt) target._tilt = { rx: 0, ry: 0, raf: 0 };
    cancelAnimationFrame(target._tilt.raf);
    target.style.transition = prefersReducedMotion ? '' : 'transform 160ms cubic-bezier(0.22,1,0.36,1)';
    target.style.transform = 'perspective(700px) rotateX(0deg) rotateY(0deg)';
    if (!prefersReducedMotion) setTimeout(() => { if (target) target.style.transition = ''; }, 170);
    target._tilt.rx = 0;
    target._tilt.ry = 0;
  }

  function registerTilt(root = document) {
    if (prefersReducedMotion) return; // respect user preference
    root.querySelectorAll('[data-tilt]').forEach((el) => {
      if (tiltBound.has(el)) return;
      tiltBound.add(el);
      el.style.transformStyle = 'preserve-3d';
      el.style.willChange = 'transform';
      el.addEventListener('pointermove', handleTilt);
      el.addEventListener('pointerleave', resetTilt);
      el.addEventListener('blur', resetTilt);
    });
  }

  // ---------- Floating background orbs ----------
  function ensureOrbitField() {
    if (orbitFieldCreated) return;
    const field = document.createElement('div');
    field.className = 'orbital-field';
    // Reduced to 1 orb for better performance
    const orb = document.createElement('span');
    orb.style.left = `${Math.random() * 100}%`;
    orb.style.top = `${Math.random() * 100}%`;
    orb.style.animationDelay = `${Math.random() * -12}s`;
    field.appendChild(orb);
    document.body.appendChild(field);
    orbitFieldCreated = true;
  }

  // ---------- Scroll progress & header state ----------
  let scrollTicking = false;
  function updateScrollProgress() {
    if (!scrollTicking) {
      window.requestAnimationFrame(() => {
        const progress = Math.min(window.scrollY / 600, 1);
        document.body.style.setProperty('--scroll-progress', progress.toFixed(3));
        const header = document.querySelector('header');
        const scrolled = window.scrollY > 12;
        if (header) header.classList.toggle('is-scrolled', scrolled);
        document.body.classList.toggle('is-scrolled', scrolled);
        scrollTicking = false;
      });
      scrollTicking = true;
    }
  }

  // ---------- Dropdowns ----------
  function closeAllDropdowns(except) {
    document.querySelectorAll('.dropdown.open').forEach((drop) => {
      if (drop === except) return;
      drop.classList.remove('open');
      // Remove menu-open class from task widget
      const taskWidget = drop.closest('.task-widget');
      if (taskWidget) {
        taskWidget.classList.remove('menu-open');
        taskWidget.style.zIndex = '';
      }
    });
  }

  function bindDropdowns() {
    document.querySelectorAll('.dropdown[data-auto-bind]').forEach((drop) => {
      if (drop._bound) return;
      drop._bound = true;
      const trigger = drop.querySelector('button');
      if (!trigger) return;
      trigger.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const isOpen = drop.classList.toggle('open');
        const taskWidget = drop.closest('.task-widget');
        
        if (isOpen) {
          closeAllDropdowns(drop);
          // Add menu-open class to elevate the task widget
          if (taskWidget) {
            taskWidget.classList.add('menu-open');
            taskWidget.style.zIndex = '9999';
          }
        } else {
          // Remove menu-open class
          if (taskWidget) {
            taskWidget.classList.remove('menu-open');
            taskWidget.style.zIndex = '';
          }
        }
      });
    });
    if (!dropdownListenerBound) {
      dropdownListenerBound = true;
      document.addEventListener('click', (event) => {
        const dropdown = event.target.closest('.dropdown');
        if (!dropdown) closeAllDropdowns();
      });
    }
  }

  // ---------- Boot ----------
  document.addEventListener('DOMContentLoaded', () => {
    ensureOrbitField();
    registerReveal();
    // registerTilt(); // Disabled for performance
    bindDropdowns();
    updateScrollProgress();
  });

  window.addEventListener('scroll', updateScrollProgress, { passive: true });
  window.addEventListener('resize', updateScrollProgress, { passive: true });

  // Public API for dynamic content
  window.PlutoMotion = {
    refresh(root) {
      registerReveal(root);
      // registerTilt(root); // Disabled for performance
    },
    bindDropdowns,
  };
})();