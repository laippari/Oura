// Interface. The ring has the screen; everything else is one small dock at the bottom:
//
//   • modes — Finish · Place · Inside · Signal · Film — in a segmented capsule, and
//   • one strip of choices above it, for the mode in use only:
//       Finish   the six finishes, as pebbles rendered with the real material
//       Place    the backdrops
//       Inside   a slider that pulls the ring apart, and the sensor light
//       Signal   greetings to send (light and taps), and the form that stands in for a finger
//       Film     the showcase tours; the one playing carries its own progress line
//
// A caption at the top left says what is on show. Nothing opens or closes: a choice is one tap
// away, and the dock steps back when it is left alone. A sideways swipe on the dock, or the
// arrow keys, moves between modes; the same dock sits centred on a wide screen.

const $ = (id) => document.getElementById(id);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

export const MODES = [
  { id: 'finish', name: 'Finish' },
  { id: 'place', name: 'Place' },
  { id: 'inside', name: 'Inside' },
  { id: 'signal', name: 'Signal' },
  { id: 'film', name: 'Film' },
];

export function createUI({ finishes, backdrops, films, greetings, onFinish, onBackdrop, onApart, onSensors, onGreeting, onFinger, onFilm, onMode }) {
  const body = document.body;
  const dock = $('dock');
  const state = { mode: 'finish', finish: 0, backdrop: backdrops[0].id, apart: 0, sensors: false, finger: false, film: null, greeting: null };

  // --- caption ---------------------------------------------------------------------------
  const caption = $('caption');
  const capEyebrow = $('cap-eyebrow');
  const capValue = $('cap-value');
  let capTimer = 0;
  let shown = ['', ''];
  const captionFor = () => {
    switch (state.mode) {
      case 'place':
        return ['Place', backdrops.find((b) => b.id === state.backdrop)?.name || ''];
      case 'inside':
        return ['Inside', state.apart < 0.04 ? 'Whole' : state.apart > 0.96 ? 'Taken apart' : 'Coming apart'];
      case 'signal':
        return ['Signal · concept', greetings.find((g) => g.id === state.greeting)?.label || 'Send a greeting'];
      case 'film':
        return ['Film', films.find((f) => f.id === state.film)?.name || 'Choose a film'];
      default:
        return ['Oura Ring 5', finishes[state.finish].name];
    }
  };
  const refreshCaption = () => {
    const next = captionFor();
    if (next[0] === shown[0] && next[1] === shown[1]) return;
    shown = next;
    clearTimeout(capTimer);
    if (!capValue.textContent) {
      capEyebrow.textContent = next[0];
      capValue.textContent = next[1];
      return;
    }
    caption.classList.add('swap'); // out, change, in
    capTimer = setTimeout(() => {
      capEyebrow.textContent = next[0];
      capValue.textContent = next[1];
      caption.classList.remove('swap');
    }, 130);
  };

  // --- quiet: left alone, the dock steps back ---------------------------------------------
  let calmTimer = 0;
  const wake = (ms = 7000) => {
    body.classList.remove('calm');
    clearTimeout(calmTimer);
    calmTimer = setTimeout(() => body.classList.add('calm'), ms);
  };
  for (const type of ['pointerdown', 'pointermove', 'focusin']) dock.addEventListener(type, () => wake(), { passive: true });

  // --- modes -----------------------------------------------------------------------------
  const modesEl = $('modes');
  const thumb = modesEl.querySelector('.thumb');
  const strips = [...document.querySelectorAll('.strip')];
  const modeButtons = MODES.map((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.dataset.mode = m.id;
    b.textContent = m.name;
    b.addEventListener('click', () => setMode(m.id));
    modesEl.appendChild(b);
    return b;
  });
  const placeThumb = () => {
    const b = modeButtons.find((x) => x.dataset.mode === state.mode);
    if (!b || !b.offsetWidth) return;
    thumb.style.width = b.offsetWidth + 'px';
    thumb.style.transform = `translateX(${b.offsetLeft}px)`;
  };
  function setMode(id, { silent = false } = {}) {
    if (!MODES.some((m) => m.id === id)) return;
    const changed = state.mode !== id;
    state.mode = id;
    for (const b of modeButtons) b.setAttribute('aria-selected', String(b.dataset.mode === id));
    for (const s of strips) s.classList.toggle('on', s.dataset.mode === id);
    placeThumb();
    refreshCaption();
    wake();
    if (changed && !silent) onMode?.(id);
  }
  const stepMode = (d) => {
    const i = MODES.findIndex((m) => m.id === state.mode);
    setMode(MODES[(i + d + MODES.length) % MODES.length].id);
  };
  addEventListener('resize', placeThumb);
  document.fonts?.ready?.then(placeThumb);

  // a sideways swipe on the dock moves to the next mode (not on the slider, which is dragged)
  let swipe = null;
  dock.addEventListener('pointerdown', (e) => {
    swipe = e.target.closest('.slider') ? null : { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  dock.addEventListener('pointerup', (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) < 46 || Math.abs(dx) < 2 * Math.abs(dy)) return;
    // the swipe ends on a button: that is not a tap on it
    const block = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    dock.addEventListener('click', block, { capture: true, once: true });
    setTimeout(() => dock.removeEventListener('click', block, { capture: true }), 60);
    stepMode(dx < 0 ? 1 : -1);
  });
  dock.addEventListener('pointercancel', () => (swipe = null));

  // --- finish ----------------------------------------------------------------------------
  const finishRow = $('finishes');
  const swatches = finishes.map((f, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.id = 'finish-' + f.id;
    b.title = f.name;
    b.setAttribute('aria-label', f.name);
    b.setAttribute('aria-pressed', 'false');
    b.style.setProperty('--sw-a', f.swatch[0]);
    b.style.setProperty('--sw-b', f.swatch[1]);
    b.addEventListener('click', () => onFinish(i));
    finishRow.appendChild(b);
    return b;
  });
  // real-material swatch images (data URLs in finish order), rendered by the viewer
  const setSwatchImages = (urls) => swatches.forEach((b, k) => urls[k] && (b.style.backgroundImage = `url(${urls[k]})`));
  const setFinish = (i) => {
    state.finish = i;
    swatches.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    refreshCaption();
  };

  // --- place -----------------------------------------------------------------------------
  const placeRow = $('places');
  const places = backdrops.map((bd) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'place';
    b.dataset.bg = bd.id;
    b.title = bd.name;
    b.setAttribute('aria-label', bd.name);
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => onBackdrop(bd.id));
    placeRow.appendChild(b);
    return b;
  });
  const setBackdrop = (id) => {
    state.backdrop = id;
    places.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.bg === id)));
    refreshCaption();
  };
  // a scenery backdrop is fetched the first time it is chosen
  const setBackdropBusy = (id, busy) => places.find((b) => b.dataset.bg === id)?.classList.toggle('busy', busy);

  // --- inside: the slider that takes the ring apart, and the sensor light ------------------
  const slider = $('apart');
  const knob = slider.querySelector('.knob');
  const fill = slider.querySelector('.fill');
  const showApart = (v) => {
    state.apart = v;
    fill.style.setProperty('--v', v.toFixed(4));
    knob.style.left = `calc(10px + ${(v * 100).toFixed(2)}% - ${(v * 20).toFixed(2)}px)`;
    slider.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    refreshCaption();
  };
  const fromPointer = (e) => {
    const r = slider.getBoundingClientRect();
    return clamp01((e.clientX - r.left - 10) / Math.max(1, r.width - 20));
  };
  let dragging = false;
  slider.addEventListener('pointerdown', (e) => {
    dragging = true;
    slider.classList.add('drag');
    slider.setPointerCapture(e.pointerId);
    const v = fromPointer(e);
    showApart(v);
    onApart(v);
  });
  slider.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const v = fromPointer(e);
    showApart(v);
    onApart(v);
  });
  const release = () => {
    if (!dragging) return;
    dragging = false;
    slider.classList.remove('drag');
    // close to an end counts as the end
    const v = state.apart < 0.06 ? 0 : state.apart > 0.94 ? 1 : state.apart;
    showApart(v);
    onApart(v);
  };
  slider.addEventListener('pointerup', release);
  slider.addEventListener('pointercancel', release);
  slider.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -0.1, ArrowDown: -0.1, ArrowRight: 0.1, ArrowUp: 0.1 }[e.key];
    const v = e.key === 'Home' ? 0 : e.key === 'End' ? 1 : step ? clamp01(state.apart + step) : null;
    if (v == null) return;
    e.preventDefault();
    e.stopPropagation();
    showApart(v);
    onApart(v);
  });

  const toggle = (id, key, cb) => {
    const el = $(id);
    el.addEventListener('click', () => {
      state[key] = !state[key];
      el.setAttribute('aria-pressed', String(state[key]));
      cb(state[key]);
    });
    return (on) => {
      state[key] = on;
      el.setAttribute('aria-pressed', String(on));
    };
  };
  const setSensors = toggle('tg-sensors', 'sensors', onSensors);
  const setFinger = toggle('tg-finger', 'finger', onFinger);

  // --- signal: greetings -----------------------------------------------------------------
  const greetRow = $('greetings');
  let greetTimer = 0;
  const greets = greetings.map((g) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'greet';
    b.dataset.id = g.id;
    b.title = g.label;
    b.setAttribute('aria-label', g.label);
    b.setAttribute('aria-pressed', 'false');
    const [r, gg, bb] = g.color.map((c) => Math.round(255 * Math.pow(c, 1 / 2.2)));
    b.innerHTML = `<i style="--c: rgb(${r}, ${gg}, ${bb})"></i>`;
    b.addEventListener('click', () => onGreeting(g.id));
    greetRow.appendChild(b);
    return b;
  });
  // the greeting that plays stays lit in the strip, and named in the caption, while it lasts
  const setGreeting = (id) => {
    const g = greetings.find((x) => x.id === id);
    state.greeting = g ? g.id : null;
    greets.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === state.greeting)));
    refreshCaption();
    clearTimeout(greetTimer);
    if (g) greetTimer = setTimeout(() => greets.forEach((b) => b.setAttribute('aria-pressed', 'false')), g.duration * 1000);
  };

  // --- film ------------------------------------------------------------------------------
  const filmRow = $('films');
  const filmButtons = films.map((f) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'film';
    b.dataset.id = f.id;
    b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `${f.name}<i></i>`;
    b.addEventListener('click', () => onFilm(state.film === f.id ? null : f.id));
    filmRow.appendChild(b);
    return b;
  });
  const setFilm = (id) => {
    state.film = id;
    filmButtons.forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.id === id));
      b.firstElementChild.style.transform = 'scaleX(0)';
    });
    body.classList.toggle('seq', !!id);
    refreshCaption();
    if (id) wake(1600); // a film has the screen to itself
  };
  const setProgress = (p) => {
    if (p == null || !state.film) return;
    const b = filmButtons.find((x) => x.dataset.id === state.film);
    if (b) b.firstElementChild.style.transform = `scaleX(${p.toFixed(4)})`;
  };

  // --- keys ------------------------------------------------------------------------------
  const cycle = (list, current, d) => list[(Math.max(0, list.indexOf(current)) + d + list.length) % list.length];
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    wake();
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') stepMode(k === 'ArrowRight' ? 1 : -1);
    else if (k === 'ArrowUp' || k === 'ArrowDown') {
      const d = k === 'ArrowDown' ? 1 : -1;
      if (state.mode === 'finish') onFinish((state.finish + d + finishes.length) % finishes.length);
      else if (state.mode === 'place') onBackdrop(cycle(backdrops.map((b) => b.id), state.backdrop, d));
      else if (state.mode === 'signal') onGreeting(cycle(greetings.map((g) => g.id), state.greeting, state.greeting ? d : 0));
      else if (state.mode === 'film') onFilm(cycle(films.map((f) => f.id), state.film, state.film ? d : 0));
      else if (state.mode === 'inside') {
        const v = clamp01(state.apart - d * 0.25);
        showApart(v);
        onApart(v);
      }
    } else if (k === ' ' || k === 'Enter') {
      if (e.target instanceof HTMLButtonElement) return; // the focused button takes it
      if (state.mode === 'film') onFilm(state.film ? null : films[0].id);
      else if (state.mode === 'signal') onGreeting(state.greeting || greetings[0].id);
      else return;
    } else if (k === 'Escape') {
      if (state.film) onFilm(null);
    } else return;
    e.preventDefault();
  });

  setMode('finish', { silent: true });
  wake();

  return {
    get mode() {
      return state.mode;
    },
    setMode,
    setFinish,
    setSwatchImages,
    setBackdrop,
    setBackdropBusy,
    setApart: showApart,
    setSensors,
    setFinger,
    setGreeting,
    setFilm,
    setProgress,
    wake,
    // height the dock takes from the bottom of the screen (the ring is centred above it)
    dockHeight: () => dock.offsetHeight,
  };
}
