import * as THREE from 'three/webgpu';
import { float, vec3, uniform, uv, positionLocal, cos, exp, abs, atan, smoothstep, mix, lights } from 'three/tsl';
import { latheLines, sweepSection, roundRectSection } from './geometry/parts.js';

// ---------------------------------------------------------------------------------------------
// Concept: Signal — a ring that can pass a small greeting between two people.
//
// The physical side, added to the measured Oura Ring 5 model:
//   • Halo: a thin light line running all the way round the ring on each side, in a channel on
//     the inner shoulder — below the lock ring, where the side face turns in toward the finger.
//     There it faces about 37° inward, so it mostly lights the skin next to the ring and only
//     shows as a fine line itself. Each is a light-guide ring fed from the flex board.
//   • Haptics: a small piezo actuator on the palm side, between the two sensor pairs.
// A greeting is a short piece for both: a light pattern (colour, a level for the whole ring,
// and a brighter spot that can travel round it) and a rhythm of taps.
//
// What is drawn: the two light-guide rings (visible as the lit line when the ring is whole,
// and as parts when it is taken apart), the actuator (taken apart only), a soft spill of the
// light on the titanium beside the channel, and — optionally — a plain display form through
// the ring that stands in for the finger and shows where the light falls.
// ---------------------------------------------------------------------------------------------

const TAU = Math.PI * 2;
const noLights = lights([]);

// The channel, as an addition to RING.seams (profile.js): 1.75 mm in from the outer surface
// puts it 0.53 mm above the bore, on the shoulder of the titanium inner shell.
export const HALO_CHANNEL = { depthFromOuter: 1.75, halfWidth: 0.13, depth: 0.075, dark: 0.3 };

// Greetings to try. Light: `level` lights the whole ring, `spot` is a brighter patch at angle
// `head` (radians round the ring, 0 = palm side) of angular size `width`; `twin` mirrors it.
// Each is a function of time in seconds. Taps: [time, length, strength 0..1].
const beat = (t, t0, attack, decay) => (t < t0 ? 0 : t < t0 + attack ? (t - t0) / attack : Math.exp(-(t - t0 - attack) / decay));
const bell = (t, t0, t1) => (t <= t0 || t >= t1 ? 0 : Math.sin((Math.PI * (t - t0)) / (t1 - t0)) ** 2);
const ease = (x) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};
export const GREETINGS = [
  {
    id: 'love',
    name: 'Love',
    label: 'I love you',
    color: [1.0, 0.1, 0.2],
    duration: 4.2,
    // three heartbeats: lub-dub
    light: (t) => {
      let v = 0;
      for (const t0 of [0.1, 1.3, 2.5]) v = Math.max(v, beat(t, t0, 0.05, 0.22), 0.8 * beat(t, t0 + 0.3, 0.05, 0.3));
      return { level: 0.06 * bell(t, 0, 4.2) + v, spot: 0, head: 0, width: 0.6, twin: 0 };
    },
    taps: [0.1, 1.3, 2.5].flatMap((t0) => [
      [t0, 0.07, 1],
      [t0 + 0.3, 0.05, 0.6],
    ]),
  },
  {
    id: 'thinking',
    name: 'Thinking',
    label: 'Thinking of you',
    color: [1.0, 0.56, 0.2],
    duration: 5.2,
    // two slow breaths
    light: (t) => ({ level: 0.85 * bell(t, 0.1, 2.6) + 0.65 * bell(t, 2.5, 5.1), spot: 0, head: 0, width: 0.6, twin: 0 }),
    taps: [
      [0.15, 0.05, 0.5],
      [0.45, 0.05, 0.5],
    ],
  },
  {
    id: 'morning',
    name: 'Morning',
    label: 'Good morning',
    color: [1.0, 0.82, 0.5],
    duration: 4.6,
    // light rises from the palm side up both sides of the ring and fills it
    light: (t) => {
      const rise = ease((t - 0.1) / 2.2);
      return { level: 0.9 * ease((t - 1.5) / 1.4) * (1 - ease((t - 3.3) / 1.2)), spot: (1 - ease((t - 2.2) / 1.2)) * bell(t, 0, 3.6), head: rise * Math.PI, width: 0.5, twin: 1 };
    },
    taps: [
      [0.1, 0.04, 0.35],
      [2.3, 0.09, 0.7],
    ],
  },
  {
    id: 'pair',
    name: 'Paired',
    label: 'Rings paired',
    color: [0.45, 0.85, 1.0],
    duration: 3.4,
    // two lights run round from opposite sides, meet, and the ring flashes once
    light: (t) => {
      const run = ease(t / 1.5);
      return { level: 0.95 * beat(t, 1.5, 0.06, 0.55), spot: t < 1.6 ? 1 : 0, head: Math.PI * (1 - run) * 2.5, width: 0.28, twin: 1 };
    },
    taps: [[1.5, 0.22, 1]],
  },
];

// --- geometry -------------------------------------------------------------------------------

// A light-guide ring: the floor of one channel raised almost flush with the surface, with a
// body behind it so that it is a part of its own when the ring is taken apart.
function lightGuide(profile, channel, segs) {
  const top = [];
  for (const p of profile.samples) {
    const u = (p.s - channel.s0) / channel.w;
    if (Math.abs(u) > 0.96) continue;
    const g = channel.d * (1 - u * u) ** 2; // how deep the channel is here
    const lift = g - 0.012; // sit a hair below the surrounding surface
    // (tr, −tz) is the normal of the undisturbed surface
    top.push({ z: p.z + p.tr * lift, r: p.r - p.tz * lift, nz: p.tr, nr: -p.tz });
  }
  const depth = 0.26;
  const back = top.map((p) => ({ z: p.z - p.nz * depth, r: p.r - p.nr * depth })).reverse();
  const a = top[top.length - 1];
  const b = top[0];
  return latheLines([top, [a, back[0]], back, [back[back.length - 1], b]], segs);
}

// The display form: a plain rounded cylinder through the ring, a little fuller just outside
// it the way a finger is under a snug ring.
function displayForm(Ri, A, segs) {
  const R = Ri - 0.05;
  const half = A + 11.5;
  const bevel = 2.6;
  const line = [];
  const n = 90;
  for (let i = 0; i <= n; i++) {
    const z = -half + (2 * half * i) / n;
    const out = Math.abs(z) - A;
    const swell = out > 0 ? 0.22 * Math.exp(-out / 2.2) * (1 - Math.exp(-out / 0.5)) : 0;
    const taper = 1 - 0.012 * (z / half);
    const end = Math.max(0, bevel - (half - Math.abs(z)));
    const round = bevel - Math.sqrt(Math.max(0, bevel * bevel - end * end));
    line.push({ z, r: (R + swell) * taper - round });
  }
  // latheLines takes the side to the left of the direction of travel as the outside: go from
  // the +z end to the −z end, with the caps running centre → rim and rim → centre
  line.reverse();
  return latheLines([[{ z: half, r: 0.001 }, line[0]], line, [line[n], { z: -half, r: 0.001 }]], segs);
}

// --- the concept -----------------------------------------------------------------------------

export function createSignal({ profile, mats, segs = 360 }) {
  const Ri = profile.innerRadius;
  const A = profile.halfWidth;
  if (profile.halo.length !== 2) throw new Error('signal: expected one light channel on each side');

  // light state, shared by everything that shows the halo
  const halo = {
    color: uniform(new THREE.Color(1, 0.1, 0.2)),
    level: uniform(0),
    spot: uniform(0),
    head: uniform(0),
    width: uniform(0.6),
    twin: uniform(0),
  };
  // brightness round the ring at angle th (von Mises spots: smooth and wrapping)
  const glowAt = (th) => {
    const patch = (h) => exp(cos(th.sub(h)).sub(1).div(halo.width.mul(halo.width)));
    return halo.level.add(halo.spot.mul(patch(halo.head).add(halo.twin.mul(patch(halo.head.negate())))));
  };
  const thetaLocal = atan(positionLocal.x, positionLocal.y.negate());

  // the light guides: milky polycarbonate, glowing from inside
  const guideMat = new THREE.MeshStandardNodeMaterial({ name: 'Light guide', color: new THREE.Color(0.78, 0.78, 0.76), roughness: 0.35, metalness: 0 });
  guideMat.lightsNode = noLights;
  guideMat.envNode = mats.light.envNode();
  guideMat.emissiveNode = vec3(halo.color).mul(glowAt(thetaLocal)).mul(7.5);
  const guides = profile.halo.map((ch, i) => {
    const m = new THREE.Mesh(lightGuide(profile, ch, segs), guideMat);
    m.name = 'light-guide-' + 'AB'[i];
    return m;
  });

  // a little of the light lands on the titanium beside each channel
  const along = uv().y.mul(profile.length); // position along the cross-section, mm
  let near = float(0);
  for (const ch of profile.halo) {
    const d = along.sub(ch.s0).div(0.42);
    near = near.add(exp(d.mul(d).negate()));
  }
  const thetaBand = uv().x.mul(TAU).sub(Math.PI);
  mats.addShellGlow(vec3(halo.color).mul(glowAt(thetaBand)).mul(near).mul(0.55));

  // haptic actuator: a piezo bender on the palm side with its lead
  const hapticMat = new THREE.MeshStandardNodeMaterial({ name: 'Piezo actuator', color: new THREE.Color(0.7, 0.68, 0.62), roughness: 0.5, metalness: 0 });
  hapticMat.lightsNode = noLights;
  hapticMat.envNode = mats.light.envNode();
  const d2r = Math.PI / 180;
  const haptic = new THREE.Group();
  haptic.name = 'haptic';
  haptic.add(new THREE.Mesh(sweepSection(roundRectSection(0, Ri + 1.0, 1.75, 0.36, 0.1), -13 * d2r, 13 * d2r, 28), hapticMat));
  haptic.add(new THREE.Mesh(sweepSection(roundRectSection(0, Ri + 1.38, 1.3, 0.02, 0.02, 2), -11 * d2r, 11 * d2r, 24), mats.internals.gold));
  haptic.add(new THREE.Mesh(sweepSection(roundRectSection(1.2, Ri + 0.75, 0.3, 0.22, 0.05, 2), -1.2 * d2r, 1.2 * d2r, 4), mats.internals.gold));

  // the display form, lit by the studio and by the halo where it meets the ring
  // (a quiet soft-touch body whose tone follows the backdrop: dark on dark, pale on light — it is
  // there to catch the light, not to be looked at)
  const formTone = uniform(new THREE.Color(0.1, 0.092, 0.086));
  const formMat = new THREE.MeshStandardNodeMaterial({ name: 'Display form', roughness: 0.78, metalness: 0 });
  formMat.lightsNode = noLights;
  formMat.envNode = mats.light.envNode();
  const out = abs(positionLocal.z).sub(A); // mm beyond the edge of the ring
  const beside = smoothstep(-0.25, 0.15, out);
  // contact shade under the ring's edge; then the light: strongest at the edge, fading over a few mm
  formMat.colorNode = vec3(formTone).mul(mix(float(1), float(0.5), exp(out.max(0).div(-0.9)).mul(beside)));
  const fall = exp(out.max(0).div(-0.9)).mul(1.0).add(exp(out.max(0).div(-3.0)).mul(0.3)).mul(beside);
  formMat.emissiveNode = vec3(halo.color).mul(glowAt(thetaLocal)).mul(fall).mul(vec3(formTone).mul(1.2).add(0.42));
  const form = new THREE.Mesh(displayForm(Ri, A, 180), formMat);
  form.name = 'display-form';
  form.castShadow = true;
  form.visible = false;

  // --- playing a greeting ---
  let playing = null; // { g, t }
  const shake = new THREE.Vector3(); // mm, added to the ring's place while it buzzes
  let buzz = 0;
  let phase = 0;
  const off = () => {
    halo.level.value = 0;
    halo.spot.value = 0;
  };

  return {
    halo,
    guides,
    haptic,
    form,
    shake,
    // the display form takes the tone of the backdrop: dark or light
    setTone(dark) {
      if (dark) formTone.value.setRGB(0.1, 0.092, 0.086);
      else formTone.value.setRGB(0.66, 0.62, 0.58);
    },
    get playing() {
      return playing ? playing.g.id : null;
    },
    play(id) {
      const g = GREETINGS.find((x) => x.id === id);
      if (!g) return;
      playing = { g, t: 0 };
      halo.color.value.setRGB(...g.color);
      // on phones that allow it, the phone taps along
      try {
        const pattern = [];
        let at = 0;
        for (const [t0, len] of g.taps) {
          pattern.push(Math.max(0, Math.round((t0 - at) * 1000)), Math.round(len * 1000));
          at = t0 + len;
        }
        if (navigator.vibrate) navigator.vibrate([0, ...pattern]); // [buzz, pause, buzz, …]: starts with a buzz of zero length
      } catch (e) {
        /* no haptics here */
      }
    },
    stop() {
      playing = null;
      off();
    },
    // advance; returns true while something is lit or moving
    update(dt) {
      shake.set(0, 0, 0);
      if (!playing) return false;
      playing.t += dt;
      const { g, t } = playing;
      if (t >= g.duration) {
        playing = null;
        off();
        return true;
      }
      const L = g.light(t);
      halo.level.value = L.level;
      halo.spot.value = L.spot;
      halo.head.value = L.head;
      halo.width.value = L.width;
      halo.twin.value = L.twin;
      // the buzz: a quick small tremble while a tap lasts (drawn slower than the real 150–200 Hz so it can be seen)
      let target = 0;
      for (const [t0, len, k] of g.taps) if (t >= t0 && t < t0 + len + 0.05) target = Math.max(target, k);
      buzz += (target - buzz) * (1 - Math.exp(-dt / 0.02));
      phase += dt * TAU * 27;
      shake.set(Math.sin(phase) * 0.07 * buzz, Math.cos(phase * 1.31) * 0.05 * buzz, 0);
      return true;
    },
  };
}
