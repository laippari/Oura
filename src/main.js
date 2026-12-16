import * as THREE from 'three/webgpu';
import { pass, renderOutput, screenUV, screenCoordinate, rand, vec2, vec3, vec4, float, length, smoothstep, mix, uniform, reflectVector, dot, normalize, normalLocal, positionLocal } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ssaaPass } from 'three/addons/tsl/display/SSAAPassNode.js';

import { RING, SENSORS, FEATURES, FINISHES, VIEW, EXPLODE } from './config.js';
import { buildProfile } from './geometry/profile.js';
import { splitBand, buildInternalGeometries } from './geometry/parts.js';
import { buildRecessPatch, buildLens, buildLEDInternals, buildPDInternals, mergeByMaterial, buildGasket, buildModuleBase } from './geometry/features.js';
import { createMaterials } from './materials.js';
import { createStudio, createBackgroundNode, createGround } from './studio.js';
import { InspectControls } from './controls.js';
import { Exploder } from './explode.js';
import { SensorLights } from './sensors.js';
import { Director, SEQUENCES } from './sequences.js';
import { createUI, MODES } from './ui.js';
import { createScenery, BACKDROPS } from './scenery.js';
import { createSignal, GREETINGS, HALO_CHANNEL } from './signal.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const deg = THREE.MathUtils.degToRad;

async function main() {
  const container = $('viewer');
  const forceWebGL = params.has('webgl');

  const renderer = new THREE.WebGPURenderer({
    antialias: false,
    forceWebGL,
    powerPreference: 'high-performance',
  });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  container.appendChild(renderer.domElement);
  await renderer.init();

  const backendName = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
  document.documentElement.dataset.backend = backendName;

  // --- Näkymä ---------------------------------------------------------------
  const scene = new THREE.Scene();
  // Lighting: one prefiltered studio map (Oura's reconstructed product studio, true colours).
  // The dark look is derived from it analytically in the materials and blended with a single
  // value, so light ↔ dark is a continuous change of lighting, background and shadow.
  // ?studio=soft / #soft uses the earlier soft studio as the base instead.
  // Match mode (?match): light, Silver, sensor lights off, no rim lights.
  addEventListener('hashchange', () => location.reload());
  const matchMode = params.has('match');
  // The mode the dock opens in: ?mode=finish|place|inside|signal|film. A page made for the
  // Signal concept sets window.OURA_CONCEPT = 'signal' and opens there.
  const modeParam = window.OURA_CONCEPT === 'signal' || params.get('concept') === 'signal' ? 'signal' : params.get('mode');
  const startMode = !matchMode && MODES.some((m) => m.id === modeParam) ? modeParam : null;
  const studioParam = params.get('studio') || (location.hash === '#soft' ? 'soft' : null);
  // Defaults: dark, Deep Rose, sensor lights on. ?bg=light|dark|dusk|stone|still picks the
  // backdrop (?light / #light also open on the light one), ?finish=… picks the finish,
  // ?sensors=0 turns the lights off.
  const startLight = matchMode || studioParam != null || params.has('light') || location.hash === '#light';
  // (match mode may be combined with ?bg=white to check that light against the official picture)
  const bgParam = BACKDROPS.some((b) => b.id === params.get('bg')) ? params.get('bg') : null;
  const startBackdrop = bgParam && (!matchMode || bgParam === 'white' || bgParam === 'black') ? bgParam : startLight ? 'light' : 'dark';
  const envSize = params.has('lowenv') ? 256 : 512;
  const studio = createStudio(renderer, envSize, studioParam === 'soft' ? 'soft' : 'oura');
  const envTexture = studio.texture;
  scene.environment = envTexture;
  const background = createBackgroundNode(envTexture); // pysyvä viittaus (siluettitila vaihtaa näkymän taustan)
  scene.backgroundNode = background;

  if (matchMode) document.body.classList.add('match');
  // ?match = 43° tuotekuva (lineItem), ?match=axial = akselin suuntainen sivukuva (hero side view)
  const matchAxial = params.get('match') === 'axial';
  const MATCH = matchAxial
    ? { fov: 9.06, dist: 190.7, near: 170, far: 210, offset: [0, 0], euler: [0, 0, 0] }
    : { fov: 8.7761, dist: 176.001, near: 150, far: 200, offset: [500 - 499.6583, 500 - 540.372], euler: [0.7534, 0.00103, 0] };

  // --- Malli -----------------------------------------------------------------
  const profile = buildProfile(matchMode ? { ...RING, innerRadius: matchAxial ? RING.matchInnerRadiusAxial : RING.matchInnerRadius } : RING);
  const Ri = profile.innerRadius;
  const Ro = profile.outerRadius;

  // Sensori-ikkunat: 2 × tri-LED ja 2 × fotodiodi (paikat kaarena, mitattu virallisista kuvista)
  const L = SENSORS.lens;
  const P = SENSORS.pocket;
  const windows = [];
  for (const sgn of [1, -1]) {
    windows.push({ kind: 'led', thetaC: (sgn * SENSORS.led.arcMm) / Ri, sgn, hA: L.halfLength, hB: L.halfWidth });
    windows.push({ kind: 'pd', thetaC: (sgn * SENSORS.pd.arcMm) / Ri, sgn, hA: L.halfLength, hB: L.halfWidth });
  }
  const pocketA = L.halfLength + P.margin;
  const pocketB = L.halfWidth + P.margin;
  const pocketR = L.corner + P.margin;
  const patchMargin = 0.28;
  const borePatches = windows.map((w) => ({ thetaC: w.thetaC, R: Ri, zc: 0, hA: pocketA, hB: pocketB, rc: pocketR, margin: patchMargin }));
  const F = FEATURES;
  borePatches.push({ thetaC: Math.PI, R: Ri, zc: 0, hA: F.pad.halfLength, hB: F.pad.halfWidth, rc: F.pad.corner, margin: patchMargin });
  const outerPatches = [{ thetaC: 0, R: Ro, zc: 0, hA: F.mark.halfLength, hB: F.mark.halfWidth, rc: F.mark.corner, margin: patchMargin }];

  const mats = createMaterials({ envTexture, profile, windows, outerPatches, borePatches, params: { lensThickness: params.has('lt') ? Number(params.get('lt')) : undefined, envElevation: matchMode ? 0 : deg(VIEW.elevationDeg) } });
  mats.light.rims.value = matchMode ? 0 : 1;

  const ring = new THREE.Group();
  ring.name = 'Oura Ring 5';
  const exploder = new Exploder();
  const cutMeshes = [];
  const mesh = (geo, mat, name, parent) => {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const group = (name) => {
    const g = new THREE.Group();
    g.name = name;
    ring.add(g);
    return g;
  };
  const E = EXPLODE.parts;

  // Runko neljänä kappaleena (koottuna sama pinta kuin yhtenäinen runko)
  const split = splitBand(profile, RING);
  const partGroups = {};
  const partMeshes = {};
  for (const key of ['lockA', 'outer', 'lockB', 'inner']) {
    const g = group(key);
    const surf = mesh(split[key].surface, [mats.outer, mats.inner], key + '-surface', g);
    partMeshes[key] = { surf };
    surf.userData.band = true;
    const cut = mesh(split[key].cut, mats.parts.cut, key + '-cut', g);
    cut.visible = false;
    cutMeshes.push(cut);
    partMeshes[key].cut = cut;
    exploder.add(g, E[key].offset, { order: E[key].order });
    partGroups[key] = g;
  }

  const sOfBore = (z) => z;
  const sOfOuter = (z) => profile.sOuterMid - z;
  const lensShape = (S) => ({ H: S.height, rr: S.edgeRadius, domeRadius: S.domeRadius });
  const sensorsGroup = group('sensors');
  const basesGroup = group('sensor-bases');
  const gasketsGroup = group('gaskets');
  for (const w of windows) {
    mesh(
      buildRecessPatch({ surface: 'bore', R: Ri, thetaC: w.thetaC, hA: pocketA, hB: pocketB, rc: pocketR, margin: patchMargin, depth: P.depth, bevel: P.bevel, floorGap: 1, gapEnd: P.margin + 0.03, sOf: sOfBore, L: profile.length, Rf: profile.innerRadiusAt }),
      mats.innerPatch,
      w.kind + '-pocket',
      partGroups.inner
    );
    const isLED = w.kind === 'led';
    const lens = mesh(
      buildLens({ R: Ri, thetaC: w.thetaC, hA: L.halfLength, hB: L.halfWidth, rc: L.corner, ...lensShape(isLED ? SENSORS.led : SENSORS.pd), base: -P.depth, Rf: profile.innerRadiusAt }),
      isLED ? mats.lensLED : mats.lens,
      w.kind + '-lens',
      sensorsGroup
    );
    lens.renderOrder = 2;
    // dir = suunta kohti fotodiodia u-akselilla (LED) / poispäin keskilinjasta (PD)
    sensorsGroup.add(mergeByMaterial(isLED ? buildLEDInternals(Ri, w.thetaC, w.sgn, mats.internals) : buildPDInternals(Ri, w.thetaC, w.sgn, mats.internals)));
    // räjäytyskuvan osat: moduulin alusta ja tiiviste
    mesh(buildModuleBase({ R: Ri, thetaC: w.thetaC, hA: L.halfLength + 0.08, hB: L.halfWidth + 0.08, rc: L.corner + 0.08, h0: -0.42, h1: -0.085, Rf: profile.innerRadiusAt }), mats.parts.base, w.kind + '-base', basesGroup);
    mesh(buildGasket({ R: Ri, thetaC: w.thetaC, hA: pocketA - 0.01, hB: pocketB - 0.01, rc: pocketR, width: P.margin + 0.06, h0: -0.09, h1: 0.03, Rf: profile.innerRadiusAt }), mats.parts.gasket, w.kind + '-gasket', gasketsGroup);
  }
  mesh(
    buildRecessPatch({ surface: 'bore', R: Ri, thetaC: Math.PI, hA: F.pad.halfLength, hB: F.pad.halfWidth, rc: F.pad.corner, margin: patchMargin, depth: F.pad.depth, bevel: F.pad.bevel, floorMark: 1, sOf: sOfBore, L: profile.length, Rf: profile.innerRadiusAt }),
    mats.innerPatch,
    'inner-pad',
    partGroups.inner
  );
  mesh(
    buildRecessPatch({ surface: 'outer', R: Ro, thetaC: 0, hA: F.mark.halfLength, hB: F.mark.halfWidth, rc: F.mark.corner, margin: patchMargin, depth: F.mark.depth, bevel: F.mark.bevel, floorMark: 0.5, sOf: sOfOuter, L: profile.length, Rf: profile.outerRadiusAt }),
    mats.outerPatch,
    'orientation-mark',
    partGroups.outer
  );

  // Sisäosat (koottuna piilossa)
  const ig = buildInternalGeometries(profile, windows, { hA: pocketA });
  const batteryGroup = group('battery');
  mesh(ig.battery, mats.parts.battery, 'battery', batteryGroup);
  mesh(ig.batteryTab, mats.internals.gold, 'battery-tab', batteryGroup);
  const frameGroup = group('frame');
  mesh(ig.frame, mats.parts.frame, 'inner-frame', frameGroup);
  const pcbGroup = group('pcb');
  mesh(ig.pcbStrip, mats.parts.pcb, 'flex-pcb', pcbGroup);
  mesh(ig.pcbPads, mats.parts.pcb, 'flex-pcb-pads', pcbGroup);
  exploder.add(batteryGroup, E.battery.offset, { order: E.battery.order, internal: true });
  exploder.add(frameGroup, E.frame.offset, { order: E.frame.order, internal: true });
  exploder.add(pcbGroup, E.pcb.offset, { order: E.pcb.order, internal: true });
  exploder.add(gasketsGroup, E.gaskets.offset, { order: E.gaskets.order, internal: true });
  exploder.add(sensorsGroup, E.sensors.offset, { order: E.sensors.order });
  exploder.add(basesGroup, E.sensors.offset, { order: E.sensors.order, internal: true });
  // Concept "Signal" (src/signal.js). The ring is the measured one until Signal is first asked
  // for. Then the inner shell is exchanged for one with a light channel on each side, and the
  // light-guide rings, the haptic actuator and the display form are added. Built once.
  let signal = null;
  const ensureSignal = () => {
    if (signal || matchMode) return signal;
    const profileS = buildProfile({ ...RING, seams: { ...RING.seams, halo: HALO_CHANNEL } });
    const splitS = splitBand(profileS, RING);
    for (const [key, part] of Object.entries(splitS)) {
      if (key !== 'inner') {
        part.surface.dispose();
        part.cut.dispose();
        continue;
      }
      for (const [kind, geo] of [['surf', part.surface], ['cut', part.cut]]) {
        partMeshes.inner[kind].geometry.dispose();
        partMeshes.inner[kind].geometry = geo;
      }
    }
    signal = createSignal({ profile: profileS, mats, segs: RING.angularSegments });
    const [guideA, guideB] = signal.guides.map((m, i) => {
      const g = group('light-guide-' + 'ab'[i]);
      m.castShadow = true;
      g.add(m);
      return g;
    });
    // taken apart they sit between the lock ring and the inner shell (top) and just under the shell
    exploder.add(guideA, 28, { order: 1 });
    exploder.add(guideB, 18.3, { order: 2 });
    const hapticGroup = group('haptic');
    hapticGroup.add(signal.haptic);
    exploder.add(hapticGroup, 9.3, { order: 3, internal: true });
    ring.add(signal.form);
    exploder.update(0);
    signal.setTone(document.body.dataset.theme === 'dark');
    document.body.classList.add('concept');
    return signal;
  };
  exploder.update(0);
  // the ring hangs in a rig of its own, so that a buzz can tremble it without touching its pose
  const rig = new THREE.Group();
  rig.add(ring);
  scene.add(rig);

  // --- Lattia + kontaktivarjo ----------------------------------------------------------------
  const boundR = Math.hypot(profile.outerRadius, profile.halfWidth);
  const floorY = -(boundR + 1.6);
  const floorYExploded = -(EXPLODE.halfHeight + 2.5);
  const ground = createGround(floorY);
  scene.add(ground.group);
  if (matchMode) {
    ground.group.visible = false;
    background.plain.value = 1;
  }

  // --- Kamera ----------------------------------------------------------------
  const camera = new THREE.PerspectiveCamera(VIEW.fov, 1, 0.1, 500);
  const elev = deg(VIEW.elevationDeg);
  // the interactive camera's elevation and far plane follow the backdrop (a scenery set is
  // seen from its own height and reaches much further than the studio floor)
  let camElev = VIEW.elevationDeg;
  let farMin = 0;
  const camDir = new THREE.Vector3(0, Math.sin(elev), Math.cos(elev));
  // Studio kääntyy kameran kallistuksen mukana: alkunäkymän heijastukset vastaavat
  // virallisen tuotekuvan asetelmaa (vaakasuora kamera, sormus 43.5° kallistettuna).
  // (etumerkki +: three.js:n PMREM-näytteistys peilaa y-akselin ennen kiertoa)
  if (!matchMode) scene.environmentRotation.set(elev, 0, 0);
  let fitScale = 1; // räjäytyskuvassa kamera vetäytyy kauemmas
  let fingerK = 0; // concept: how far the display form is in (eased 0…1)
  let backdropScale = 1; // a scenery backdrop is seen from a little further back
  let aimY = 0; // …and may be framed with the ring above or below the middle
  const aimPoint = new THREE.Vector3();
  let fitScaleExploded = 2.5;
  const view = {
    zoom: 1,
    pan: new THREE.Vector3(),
    minZoom: VIEW.minZoom,
    maxZoom: VIEW.maxZoom,
    fitDistance: 80,
    getVisibleHeight(z) {
      return 2 * Math.tan(deg(VIEW.fov) / 2) * this.fitDistance * fitScale * z;
    },
  };
  // paneelin ollessa auki kuvaa siirretään ylös, jotta sormus on näkyvän alueen keskellä
  let shift = 0;
  let shiftTarget = 0;
  const placeCamera = () => {
    if (matchMode) {
      // Vertailutila: kamera täsmälleen Ouran virallisen tuotekuvan asennossa (sovitettu siluettiin)
      camera.fov = MATCH.fov;
      camera.position.set(0, 0, MATCH.dist);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);
      camera.near = MATCH.near;
      camera.far = MATCH.far;
      // kuvakeskipisteen siirto (sovituksen cx, cy 1000 px kuvassa) – ei sormuksen siirtoa 3D:ssä.
      // ?crop=x,y,w,h rajaa saman näkymän (1000 px asteikko) lähikuvavertailuja varten.
      const [cx0, cy0, cw, ch] = params.has('crop') ? params.get('crop').split(',').map(Number) : [0, 0, 1000, 1000];
      camera.aspect = 1;
      camera.setViewOffset(1000, 1000, MATCH.offset[0] + cx0, MATCH.offset[1] + cy0, cw, ch);
      camera.updateProjectionMatrix();
      return;
    }
    const dist = view.fitDistance * fitScale * view.zoom;
    camera.fov = VIEW.fov;
    camera.up.set(0, 1, 0);
    camDir.set(0, Math.sin(deg(camElev)), Math.cos(deg(camElev)));
    aimPoint.copy(view.pan);
    aimPoint.y += aimY;
    camera.position.copy(aimPoint).addScaledVector(camDir, dist);
    camera.lookAt(aimPoint);
    camera.near = Math.max(0.05, dist * 0.02);
    camera.far = Math.max(dist + 250, farMin);
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (shift > 0.5) camera.setViewOffset(w, h, 0, shift, w, h);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  };

  // Sankariasento: kolmen neljäsosan näkymä, sensorit näkyvät renkaan sisällä
  const heroQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(...VIEW.heroEuler.map(deg), 'YXZ'));
  const explodedQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(...EXPLODE.euler.map(deg), 'YXZ'));
  ring.quaternion.copy(heroQuat);
  if (matchMode) {
    ring.quaternion.setFromEuler(new THREE.Euler(...MATCH.euler, 'YXZ'));
    if (params.has('mask')) {
      // Ääriviivavalidointi: valkoinen siluetti mustalla taustalla
      scene.overrideMaterial = new THREE.MeshBasicNodeMaterial({ color: 0xffffff });
      scene.backgroundNode = vec3(0);
    }
  }

  // --- Jälkikäsittely ---------------------------------------------------------
  const vignetteAmount = uniform(matchMode ? 0 : 1);
  const blooms = []; // one per pipeline; a backdrop may ask for less glow (see showBackdrop)
  const finish = (colorNode) => {
    const glow = bloom(colorNode, 0.1, 0.35, 1.2);
    blooms.push(glow);
    const d = length(screenUV.sub(vec2(0.5)).mul(vec2(1.0, 1.15)));
    const vignette = mix(float(1), mix(float(1), float(0.86), vignetteAmount), smoothstep(0.35, 0.95, d));
    const graded = colorNode.rgb.add(glow.rgb).mul(vignette);
    const out = renderOutput(vec4(graded, 1));
    // ±½ LSB:n kohina estää tummien liukuvärien raitautumisen 8-bittisillä näytöillä
    const n = rand(screenCoordinate.xy).sub(0.5).div(255);
    return vec4(out.rgb.add(vec3(n)), 1);
  };

  const fastPass = pass(scene, camera, { samples: 4 });
  const fastPipeline = new THREE.RenderPipeline(renderer);
  fastPipeline.outputColorTransform = false;
  fastPipeline.outputNode = finish(fastPass.getTextureNode('output'));

  const hqPass = ssaaPass(scene, camera);
  hqPass.sampleLevel = params.has('ssaa') ? Number(params.get('ssaa')) : 3; // 2^3 = 8 jitteröityä näytettä
  hqPass.unbiased = true;
  const hqPipeline = new THREE.RenderPipeline(renderer);
  hqPipeline.outputColorTransform = false;
  hqPipeline.outputNode = finish(hqPass.getTextureNode('output'));

  // --- Resoluutio ja kameran sovitus ------------------------------------------
  const maxPR = Math.min(window.devicePixelRatio || 1, params.has('pr') ? Number(params.get('pr')) : 2);
  let pixelRatio = maxPR;
  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const vHalf = deg(VIEW.fov) / 2;
    const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
    const fitR = boundR * VIEW.fitMargin;
    view.fitDistance = Math.max(fitR / Math.tan(vHalf), fitR / Math.tan(hHalf));
    // räjäytetty pino: korkea ja kapea
    const fitE = Math.max((EXPLODE.halfHeight * 1.06) / Math.tan(vHalf), (Ro * 1.25) / Math.tan(hHalf));
    fitScaleExploded = Math.max(1, fitE / view.fitDistance);
    placeCamera();
    requestRender();
  };

  // --- Tila: räjäytys, asento, sensorit, teema, näkymät -------------------------------------
  let autoRotate = !params.has('still') && !matchMode;
  let orientAnim = null;
  const hint = $('hint');
  const dismissHint = () => hint.classList.add('hidden');
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  const sensors = new SensorLights(mats.sensor);

  const director = new Director({
    ring,
    camera,
    fov: VIEW.fov,
    heroQuat,
    explodedQuat,
    ringInfo: { Ri, Ro, A: profile.halfWidth, ledTheta: SENSORS.led.arcMm / Ri, pdTheta: SENSORS.pd.arcMm / Ri },
    standardDistance: () => view.fitDistance * fitScale,
    standardTarget: () => view.pan.clone().setY(view.pan.y + aimY),
    far: () => Math.max(600, farMin),
    onStop: () => {
      ui.setFilm(null);
      view.zoom = 1;
      view.pan.set(0, 0, 0);
      controls.syncZoom();
      // ease the ring back to its home orientation once the camera hand-off is done
      orientAnim = { t: 0, q0: ring.quaternion.clone(), q1: user.apart > 0.02 ? explodedQuat : heroQuat, p0: ring.position.clone(), pan0: view.pan.clone(), z0: 1 };
    },
  });

  // The user's own settings. A running tour may override the exploded view for its duration
  // (director.state); it is restored when the tour stops.
  const user = { apart: 0, sensors: false, backdrop: startBackdrop, finger: false }; // apart: 0 whole … 1 taken apart

  // How far the ring is taken apart (0 … 1): the slider, or all the way at once
  function setApart(level, { fromSequence = false, pace = 1 } = {}) {
    const was = user.apart > 0.02;
    const on = level > 0.02;
    user.apart = level;
    exploder.setLevel(level, pace);
    ui.setApart(level);
    if (on !== was && !fromSequence) {
      // asento: pino pystyyn (räjäytetty) tai takaisin sankariasentoon
      orientAnim = { t: 0, q0: ring.quaternion.clone(), q1: on ? explodedQuat : heroQuat, p0: ring.position.clone(), pan0: view.pan.clone(), z0: view.zoom };
    }
    requestRender();
  }
  const setExplode = (on, opts) => setApart(on ? 1 : 0, opts);

  const setSensors = (on) => {
    user.sensors = on;
    sensors.set(on);
    ui.setSensors(on);
    requestRender();
  };

  // Backdrop: Light and Dark are the product studio; the others are scenery sets (scenery.js).
  //
  // Light ↔ Dark is one continuous change: `background.theme` eases toward the target every
  // frame and everything else follows the same value — the studio lighting on the ring (true
  // colours ↔ dark look), the light the surroundings bounce into the bore, the contact shadow.
  // Nothing is swapped. A scenery backdrop brings its own light, far background and set, which
  // are swapped in one frame; the old picture is kept on top and dissolved out (see `dissolve`).
  const scenery = createScenery({ renderer, scene, mats, floorY, envSize, tilt: matchMode ? 0 : elev });
  const backdropOf = (id) => BACKDROPS.find((b) => b.id === id) || BACKDROPS[0];
  let bgTarget = 0;
  let sceneLook = null; // the look of the scenery backdrop on show (null in the studio)
  let ownLight = false; // …and whether it lights the ring with a map of its own
  let shownBackdrop = null;
  const lerp = (a, b, k) => a + (b - a) * k;
  const syncBackdrop = () => {
    const k = background.theme.value; // 0 = light, 1 = dark
    mats.light.theme.value = ownLight ? 0 : k; // the dark studio look applies to the studio's light only
    if (sceneLook) {
      ground.shadowOpacity.value = sceneLook.shadow;
      mats.setInteriorLight(...sceneLook.interior);
    } else {
      ground.shadowOpacity.value = lerp(0.32, 0.6, k);
      // light: measured against Oura's renders; dark: little fill, so the sensor light stands out
      mats.setInteriorLight(lerp(1.2, 1.0, k), lerp(0.16, 0.015, k), lerp(0.36, 0.045, k));
    }
  };
  // everything about a backdrop that is swapped rather than eased
  const showBackdrop = (id) => {
    const b = backdropOf(id);
    const { env, backdrop, look } = scenery ? scenery.show(id) : { env: null, backdrop: null, look: null };
    sceneLook = look;
    ownLight = !!env;
    shownBackdrop = b.id;
    mats.light.setMap(env || envTexture);
    mats.light.rims.value = matchMode ? 0 : look?.rims ?? (env ? 0 : 1);
    background.setPaper('light', b.theme ? null : look?.paper);
    background.setPaper('dark', b.theme ? look?.paper : null);
    mats.light.gain.value = look ? look.gain : 1;
    scene.environmentRotation.set(env || matchMode ? 0 : elev, 0, 0);
    background.world.value = backdrop ? 1 : 0;
    if (backdrop) {
      background.far.value = backdrop;
      background.blur.value = look.blur;
    }
    aimY = look?.aim ?? 0;
    for (const b of blooms) b.strength.value = look?.bloom ?? 0.1;
    ground.light.visible = !look || look.shadow > 0;
    farMin = look ? look.far : 0;
    backdropScale = look ? look.distance : 1;
    bgTarget = b.theme;
    document.body.dataset.theme = b.ui;
    if (signal) signal.setTone(b.ui === 'dark');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', look ? look.themeColor : b.theme ? '#0b0a0a' : '#d6d5d2');
  };
  const camElevOf = (id) => (scenery && scenery.looks[id] ? scenery.looks[id].elevation : VIEW.elevationDeg);
  let swap = null; // a backdrop waiting to be swapped in by the render loop: { id, instant }
  let fadeIn = 0; // frames still to draw before the held picture starts to fade
  let booted = false;
  let backdropJob = 0;
  const setBackdrop = (id, instant = false) => {
    const from = backdropOf(shownBackdrop ?? user.backdrop);
    const to = backdropOf(id);
    user.backdrop = to.id;
    ui.setBackdrop(to.id);
    const job = ++backdropJob;
    const go = () => {
      if (job !== backdropJob) return; // the user has chosen again meanwhile
      if (!from.scene && !to.scene && shownBackdrop && !instant) {
        showBackdrop(to.id); // studio to studio: the eased change
      } else {
        swap = { id: to.id, instant };
      }
      requestRender();
    };
    if (scenery && !scenery.isReady(to.id)) {
      ui.setBackdropBusy(to.id, true);
      scenery
        .load(to.id)
        .then(go)
        .catch((e) => {
          console.warn('backdrop', e);
          if (job === backdropJob) setBackdrop(from.id, true);
        })
        .finally(() => ui.setBackdropBusy(to.id, false));
    } else go();
  };
  // swap a backdrop in at once (called from the render loop, or directly at start)
  const applySwap = () => {
    const { id } = swap;
    swap = null;
    showBackdrop(id);
    background.theme.value = bgTarget;
    camElev = camElevOf(id);
    syncBackdrop();
    if (booted && !matchMode) refreshSwatches();
  };

  // The old picture, kept on top of the canvas and faded out over the new backdrop.
  const dissolve = (() => {
    const el = $('dissolve');
    const ctx2 = el.getContext('2d');
    let safety = 0;
    return {
      capture() {
        try {
          const c = renderer.domElement;
          el.width = Math.max(2, Math.round(c.width / 2));
          el.height = Math.max(2, Math.round(c.height / 2));
          ctx2.drawImage(c, 0, 0, el.width, el.height);
          el.style.transition = 'none';
          el.style.opacity = '1';
          // never leave the old picture up, even if no new frame arrives
          clearTimeout(safety);
          safety = setTimeout(() => this.fade(), 1500);
          return true;
        } catch (e) {
          return false;
        }
      },
      fade() {
        clearTimeout(safety);
        el.getBoundingClientRect(); // make sure the opaque state has been applied
        el.style.transition = 'opacity 0.9s ease';
        el.style.opacity = '0';
      },
    };
  })();

  // Signal: play a greeting (light and taps); show the form that stands in for the finger
  const playGreeting = (id) => {
    if (!ensureSignal()) return;
    signal.play(id);
    ui.setGreeting(id);
    requestRender();
  };
  const setFinger = (on) => {
    if (on && !ensureSignal()) return;
    user.finger = on;
    ui.setFinger(on);
    requestRender();
  };

  const startSequence = (id) => {
    if (!SEQUENCES.some((s) => s.id === id)) return;
    if (!user.sensors && !user.finger) setSensors(true); // tours are made around the sensor light
    autoRotate = false;
    orientAnim = null;
    controls.velocity.set(0, 0);
    director.start(id);
    ui.setFilm(id);
    requestRender();
  };

  // --- Ohjaus ----------------------------------------------------------------
  let resetAnim = null;
  const controls = new InspectControls(renderer.domElement, {
    object: ring,
    camera,
    view,
    onInteract: () => {
      autoRotate = false;
      resetAnim = null;
      orientAnim = null;
      if (director.running) director.stop();
      dismissHint();
      requestRender();
    },
    onReset: () => {
      resetAnim = {
        t: 0,
        q0: ring.quaternion.clone(),
        q1: exploder.on ? explodedQuat : heroQuat,
        p0: ring.position.clone(),
        pan0: view.pan.clone(),
        z0: view.zoom,
      };
    },
  });
  controls.minFloorY = floorY + boundR + 0.3;

  const ui = createUI({
    finishes: FINISHES,
    backdrops: BACKDROPS,
    films: SEQUENCES,
    greetings: GREETINGS,
    onFinish: (i) => applyFinish(i),
    onBackdrop: (id) => setBackdrop(id),
    onApart: (level) => {
      if (director.running) director.stop(); // taking the ring apart is its own thing
      setApart(level, { pace: 3 });
      dismissHint();
    },
    onSensors: (on) => setSensors(on),
    onGreeting: (id) => playGreeting(id),
    onFinger: (on) => setFinger(on),
    onFilm: (id) => (id ? startSequence(id) : director.stop()),
    onMode: (id) => {
      dismissHint();
      // the first visit to Signal turns the ring into the concept ring and shows what it does
      if (id === 'signal' && !signal && ensureSignal()) {
        setFinger(true);
        if (!params.has('quiet')) setTimeout(() => playGreeting('love'), 700);
      }
      requestRender();
    },
  });

  // --- Viimeistely (viralliset värit) -----------------------------------------
  // `finishIndex` is the user's choice. What is shown (`finishNow`) eases toward it, so every
  // change of colour, gloss and texture is a soft transition instead of a jump.
  let finishIndex = Math.max(0, FINISHES.findIndex((f) => f.id === (params.get('finish') || (matchMode ? 'silver' : 'deep-rose'))));
  const finishParams = (f) => ({ f0: [...f.f0], roughness: f.roughness, aniso: f.aniso, brushed: f.brushed, bead: f.bead || 0 });
  const finishNow = finishParams(FINISHES[finishIndex]);
  const pushFinish = () => mats.setFinish(finishNow);
  // returns true while still changing
  const easeFinish = (target, k) => {
    const t = finishParams(target);
    let rest = 0;
    for (let c = 0; c < 3; c++) {
      rest += Math.abs(t.f0[c] - finishNow.f0[c]);
      finishNow.f0[c] += (t.f0[c] - finishNow.f0[c]) * k;
    }
    for (const key of ['roughness', 'aniso', 'brushed', 'bead']) {
      rest += Math.abs(t[key] - finishNow[key]);
      finishNow[key] += (t[key] - finishNow[key]) * k;
    }
    pushFinish();
    return rest > 5e-4;
  };
  let finishSettled = false;
  function applyFinish(i) {
    finishIndex = i;
    finishSettled = false;
    ui.setFinish(i);
    requestRender();
  }

  // --- Renderöintisilmukka ---------------------------------------------------
  // Renderöidään vain kun jokin muuttuu. Kun kuva on pysähtynyt, piirretään kerran
  // supernäytteistetty (8×) versio terävimpiä heijastuksia varten.
  let dirty = true;
  let hqDone = false;
  let lastMotion = performance.now();
  let lastTime = performance.now();
  let frameTimes = [];
  let firstFrame = true;
  function requestRender() {
    dirty = true;
    hqDone = false;
    lastMotion = performance.now();
  }

  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);
  const tmpQ = new THREE.Quaternion();
  const origin = new THREE.Vector3();

  const adaptResolution = (dt) => {
    frameTimes.push(dt);
    if (frameTimes.length < 24) return;
    const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    frameTimes = [];
    if (avg > 0.03 && pixelRatio > 1) {
      pixelRatio = Math.max(1, pixelRatio * 0.85);
      resize();
    } else if (avg < 0.0185 && pixelRatio < maxPR) {
      pixelRatio = Math.min(maxPR, pixelRatio * 1.08);
      resize();
    }
  };

  const updateScene = (dt) => {
    let moving = controls.update(dt);

    // räjäytys: kappaleet, lattia, kameran etäisyys
    const wasMoving = exploder.moving;
    const g = exploder.update(dt);
    const ge = exploder.eased;
    mats.sensor.explode.value = g;
    for (const c of cutMeshes) c.visible = g > 0.001;
    // paneelin ollessa auki räjäytetty pino mahtuu sen yläpuolelle
    const H = container.clientHeight || 1;
    const sheetFactor = H / Math.max(H * 0.4, H - 2 * shift);
    fitScale = backdropScale + (Math.max(backdropScale, fitScaleExploded * sheetFactor) - backdropScale) * ge;
    // concept: the display form through the ring needs room below it, so the floor gives way
    if (signal) {
      fingerK += ((user.finger ? 1 : 0) - fingerK) * (1 - Math.exp(-dt / 0.22));
      if (Math.abs((user.finger ? 1 : 0) - fingerK) > 0.002) moving = true;
      signal.form.visible = user.finger && g < 0.02;
      if (signal.update(dt)) moving = true;
      rig.position.copy(signal.shake);
    }
    const fy = (floorYExploded - floorY) * ge - 10 * fingerK * (1 - ge);
    ground.group.position.y = fy;
    if (scenery) {
      scenery.setDrop(fy);
      if (scenery.update(dt)) moving = true;
    }
    ground.light.position.y = 60 - fy; // valo pysyy paikallaan maailmassa
    controls.minFloorY = floorY + fy + boundR + (EXPLODE.halfHeight - boundR) * ge + 0.3;
    if (wasMoving) moving = true;

    if (!director.active) {
      if (orientAnim) {
        orientAnim.t = Math.min(1, orientAnim.t + dt / 1.6);
        const k = ease(orientAnim.t);
        ring.quaternion.slerpQuaternions(orientAnim.q0, orientAnim.q1, k);
        ring.position.lerpVectors(orientAnim.p0, origin, k);
        view.pan.lerpVectors(orientAnim.pan0, origin, k);
        view.zoom = orientAnim.z0 + (1 - orientAnim.z0) * k;
        controls.syncZoom();
        if (orientAnim.t >= 1) orientAnim = null;
        moving = true;
      } else if (resetAnim) {
        resetAnim.t = Math.min(1, resetAnim.t + dt / 0.9);
        const k = ease(resetAnim.t);
        ring.quaternion.slerpQuaternions(resetAnim.q0, resetAnim.q1, k);
        ring.position.lerpVectors(resetAnim.p0, origin, k);
        view.pan.lerpVectors(resetAnim.pan0, origin, k);
        view.zoom = resetAnim.z0 + (1 - resetAnim.z0) * k;
        controls.syncZoom();
        if (resetAnim.t >= 1) {
          resetAnim = null;
          autoRotate = true;
        }
        moving = true;
      } else if (autoRotate) {
        if (exploder.on) {
          // räjäytetty pino pyörii oman akselinsa ympäri (pysyy pystyssä)
          tmpQ.setFromAxisAngle(zAxis, dt * 0.24);
          ring.quaternion.multiply(tmpQ);
        } else {
          tmpQ.setFromAxisAngle(yAxis, dt * 0.24);
          ring.quaternion.premultiply(tmpQ);
        }
        moving = true;
      }
    }

    // Scene state. A running tour decides only whether the ring is exploded. The background,
    // the finish and the sensor lights are always the user's own: a tour never changes the
    // first two, and a change the user makes while a tour runs shows at once.
    const st = director.running ? director.state : {};
    sensors.set(user.sensors);
    const wantApart = st.explode != null ? (st.explode ? 1 : 0) : user.apart;
    if (exploder.target !== wantApart) exploder.setLevel(wantApart, st.explode != null ? 1 : exploder.pace);
    if (!finishSettled) {
      const changing = easeFinish(FINISHES[finishIndex], 1 - Math.exp(-dt / 0.3));
      if (!changing) {
        easeFinish(FINISHES[finishIndex], 1);
        finishSettled = true;
      }
      moving = true;
    }

    const bg = background.theme.value;
    if (Math.abs(bg - bgTarget) > 0.002) {
      background.theme.value = bg + (bgTarget - bg) * (1 - Math.exp(-dt / 0.4));
      syncBackdrop();
      moving = true;
    } else if (bg !== bgTarget) {
      background.theme.value = bgTarget;
      syncBackdrop();
      if (!matchMode) refreshSwatches();
    }

    // sensor lights
    sensors.update(dt);
    if (sensors.active) moving = true;

    // paneelin aiheuttama kuvan siirto
    // the ring is centred in the space above the dock (a film has the whole screen)
    shiftTarget = matchMode || director.running ? 0 : ui.dockHeight() * 0.4;
    if (Math.abs(shift - shiftTarget) > 0.25) {
      shift += (shiftTarget - shift) * (1 - Math.exp(-dt / 0.12));
      moving = true;
    } else shift = shiftTarget;

    return moving;
  };

  // One simulation step: scene state, then the view camera on top of the normal camera.
  const advance = (dt) => {
    let moving = updateScene(dt);
    if (director.active) {
      placeCamera();
      director.update(dt);
      moving = true;
    }
    ui.setProgress(director.running ? director.progress : null);
    return moving;
  };

  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    let moving = advance(dt);

    if (moving) {
      dirty = true;
      hqDone = false;
      lastMotion = now;
    }

    // A backdrop waiting to be swapped in. With a picture already on screen, the present state
    // is drawn once more and kept on top, the backdrop is swapped underneath, and the old
    // picture fades out over the new one a couple of frames later.
    if (swap) {
      let held = false;
      if (!swap.instant && !firstFrame && !params.has('offscreen')) {
        if (!director.active) placeCamera();
        fastPipeline.render();
        held = dissolve.capture();
      }
      applySwap();
      dirty = true;
      if (held) fadeIn = 2;
    }

    if (params.has('offscreen')) {
      // testitila: ei esitystä kanvaasille, kuvat luetaan __capture()-funktiolla
      hqDone = true;
      document.body.classList.add('ready');
      return;
    }

    if (dirty) {
      if (!director.active) placeCamera();
      fastPipeline.render();
      dirty = false;
      if (fadeIn && --fadeIn === 0) dissolve.fade();
      else if (fadeIn) dirty = true;
      if (moving) adaptResolution(dt);
      if (firstFrame) {
        firstFrame = false;
        document.body.classList.add('ready');
        setTimeout(dismissHint, 7000);
      }
    } else if (!hqDone && now - lastMotion > 260 && controls.isIdle() && !params.has('nohq')) {
      placeCamera();
      hqPipeline.render();
      hqDone = true;
      window.__hqFrames = (window.__hqFrames || 0) + 1;
    }
  });

  applyFinish(finishIndex);
  pushFinish();
  new ResizeObserver(resize).observe(container);
  resize();

  // Testiapu / jaetut linkit: alkutila URL-parametreilla
  if (params.has('rot')) {
    const [x, y, z] = params.get('rot').split(',').map(Number);
    heroQuat.setFromEuler(new THREE.Euler(...[x, y, z].map(deg), 'YXZ'));
    ring.quaternion.copy(heroQuat);
  }
  if (params.has('zoom')) {
    view.zoom = Number(params.get('zoom'));
    controls.syncZoom();
  }
  if (params.has('pan')) {
    const [x, y, z] = params.get('pan').split(',').map(Number);
    view.pan.set(x, y, z);
  }
  // start: the studio at once; a scenery backdrop asked for in the URL follows when it has loaded
  swap = { id: backdropOf(startBackdrop).scene ? 'dark' : startBackdrop, instant: true };
  ui.setBackdrop(swap.id);
  applySwap();
  if (backdropOf(startBackdrop).scene) setBackdrop(startBackdrop, true);
  if (!matchMode && params.get('sensors') !== '0') {
    setSensors(true);
    if (params.has('sensors')) sensors.level = 1; // testit: täysi kirkkaus heti
  }
  if (params.has('explode')) {
    setExplode(true, { fromSequence: true });
    exploder.g = 1;
    if (!params.has('rot')) ring.quaternion.copy(explodedQuat);
  }
  if (params.has('seq')) {
    startSequence(params.get('seq'));
    if (params.has('seqt')) {
      director.t = Number(params.get('seqt'));
      director.blend = null;
    }
  }

  // Testiapu: lukee lopullisen kuvan GPU:lta (headless-selaimissa WebGPU-kanvaasia ei voi kaapata).
  // WebGPU-luennassa rivit on tasattu 256 tavuun (viimeinen rivi ilman täytettä); WebGL: tiivis.
  const rowStride = (px, w, h) => {
    const padded = Math.ceil((w * 4) / 256) * 256;
    return px.length >= padded * (h - 1) + w * 4 && padded !== w * 4 ? padded : w * 4;
  };
  // Finish swatches in the panel: one small "pebble" per finish, rendered with the ring's real
  // frame material under the same lighting. The pebble is the ring's own cross-section profile
  // (same superellipse exponents) revolved about its short axis and seen from above: a broad,
  // nearly flat top that catches the key light and a tightening rim that sweeps through the
  // horizon and the rim lights, so each finish shows its colour and its gloss.
  // The images keep their alpha (the swatch has its own outline) and go to the UI as data URLs.
  const SWATCH = { w: 184, h: 150, halfW: 1.05, radius: 1, height: 0.58, elevDeg: 40 };
  const renderSwatches = async () => {
    const { p, q } = RING.crossSection;
    const pts = [];
    const nProf = 120;
    for (let i = 0; i <= nProf; i++) {
      const t = -Math.PI / 2 + (i / nProf) * Math.PI;
      const cs = Math.cos(t);
      const sn = Math.sin(t);
      pts.push(new THREE.Vector2(SWATCH.radius * Math.pow(Math.max(0, cs), 2 / p), SWATCH.height * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / q)));
    }
    const geo = new THREE.LatheGeometry(pts, 128);
    geo.computeTangents();
    const count = geo.attributes.position.count;
    geo.setAttribute('cavity', new THREE.BufferAttribute(new Float32Array(count).fill(1), 1));
    geo.setAttribute('mark', new THREE.BufferAttribute(new Float32Array(count), 1));
    geo.setAttribute('gap', new THREE.BufferAttribute(new Float32Array(count), 1));
    const pebble = new THREE.Mesh(geo, mats.outerPatch);
    const swatchScene = new THREE.Scene();
    swatchScene.environment = envTexture;
    swatchScene.environmentRotation.copy(scene.environmentRotation);
    swatchScene.add(pebble);
    const halfH = (SWATCH.halfW * SWATCH.h) / SWATCH.w;
    const cam = new THREE.OrthographicCamera(-SWATCH.halfW, SWATCH.halfW, halfH, -halfH, 0.1, 20);
    const e = deg(SWATCH.elevDeg);
    cam.position.set(0, Math.sin(e) * 6, Math.cos(e) * 6);
    cam.lookAt(0, 0, 0);
    const pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    pipeline.outputNode = renderOutput(pass(swatchScene, cam, { samples: 4 }).getTextureNode('output'));
    const { w, h } = SWATCH;
    const targets = FINISHES.map(() => new THREE.RenderTarget(w, h, { depthBuffer: false }));
    renderer.setClearColor(0x000000, 0); // transparent around the pebble (the main view has its own background)
    // One swatch per animation frame: a scene pass is rendered only once per frame, so
    // back-to-back renders would all reuse the first image. The ring's own finish is restored
    // right after each render, before the next frame of the main view is drawn.
    for (let i = 0; i < FINISHES.length; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      mats.setFinish(FINISHES[i]);
      renderer.setRenderTarget(targets[i]);
      pipeline.render();
      renderer.setRenderTarget(null);
      pushFinish();
    }

    const flip = !renderer.backend.isWebGPUBackend;
    const urls = [];
    for (const rt of targets) {
      const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h);
      const stride = rowStride(px, w, h);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx2 = c.getContext('2d');
      const img = ctx2.createImageData(w, h);
      for (let y = 0; y < h; y++) {
        const src = (flip ? h - 1 - y : y) * stride;
        img.data.set(px.subarray(src, src + w * 4), y * w * 4);
      }
      // edge pixels come out premultiplied by coverage; canvas wants straight alpha
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const al = d[i + 3];
        if (al > 0 && al < 255) {
          d[i] = Math.min(255, (d[i] * 255) / al);
          d[i + 1] = Math.min(255, (d[i + 1] * 255) / al);
          d[i + 2] = Math.min(255, (d[i + 2] * 255) / al);
        }
      }
      ctx2.putImageData(img, 0, 0);
      urls.push(c.toDataURL('image/png'));
      rt.dispose();
    }
    geo.dispose();
    pipeline.dispose?.();
    ui.setSwatchImages(urls);
    window.__viewer.swatches = urls.length;
  };

  // swatches follow the lighting: re-render after start and whenever the theme has settled
  let swatchJob = null;
  let swatchAgain = false;
  function refreshSwatches() {
    if (swatchJob) {
      swatchAgain = true;
      return;
    }
    swatchJob = renderSwatches()
      .catch((e) => console.warn('swatches', e))
      .finally(() => {
        swatchJob = null;
        if (swatchAgain) {
          swatchAgain = false;
          refreshSwatches();
        }
      });
  }

  const poseCamera = () => {
    placeCamera();
    if (director.active) director.update(0);
  };
  window.__capture = async (hq = true) => {
    const w = Math.round(container.clientWidth * pixelRatio);
    const h = Math.round(container.clientHeight * pixelRatio);
    const rt = new THREE.RenderTarget(w, h, { depthBuffer: false });
    poseCamera();
    renderer.setRenderTarget(rt);
    (hq ? hqPipeline : fastPipeline).render();
    renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h);
    rt.dispose();
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const flip = !renderer.backend.isWebGPUBackend;
    const stride = rowStride(px, w, h);
    for (let y = 0; y < h; y++) {
      const src = (flip ? h - 1 - y : y) * stride;
      img.data.set(px.subarray(src, src + w * 4), y * w * 4);
    }
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png');
  };

  // Testiapu: raakapassi ilman jälkikäsittelyä. mode 'refl' = heijastussuunta (maailma, 0.5 + 0.5·R),
  // 'id' = pinta-alue (punainen = värillinen ulkokehys, vihreä = titaanin sisäosa, sininen = muut).
  window.__captureDebug = async (mode) => {
    const w = Math.round(container.clientWidth * pixelRatio);
    const h = Math.round(container.clientHeight * pixelRatio);
    const rt = new THREE.RenderTarget(w, h, { depthBuffer: true });
    const mk = (c) => {
      const m = new THREE.MeshBasicNodeMaterial();
      // 'inward': pinnan normaalin suunta kohti akselia (1 = reiän sisäpinta, 0 = ulospäin)
      const inward = dot(normalLocal, normalize(vec3(positionLocal.x, positionLocal.y, 0)).negate()).mul(0.5).add(0.5);
      m.colorNode = mode === 'refl' ? reflectVector.mul(0.5).add(0.5) : mode === 'inward' ? vec3(inward) : vec3(...c);
      return m;
    };
    const saved = [];
    ring.traverse((o) => {
      if (!o.isMesh) return;
      saved.push([o, o.material]);
      o.material = o.userData.band ? [mk([1, 0, 0]), mk([0, 1, 0])] : mk([0, 0, 1]);
    });
    const bg = scene.backgroundNode;
    const tm = renderer.toneMapping;
    const cs = renderer.outputColorSpace;
    scene.backgroundNode = vec3(0);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    poseCamera();
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h);
    for (const [o, m] of saved) o.material = m;
    scene.backgroundNode = bg;
    renderer.toneMapping = tm;
    renderer.outputColorSpace = cs;
    rt.dispose();
    const stride = rowStride(px, w, h);
    const flip = !renderer.backend.isWebGPUBackend;
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) out.set(px.subarray((flip ? h - 1 - y : y) * stride, (flip ? h - 1 - y : y) * stride + w * 4), y * w * 4);
    let bin = '';
    for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
    return { w, h, data: btoa(bin) };
  };

  window.__viewer = {
    renderer,
    scene,
    camera,
    ring,
    view,
    stats: { vertices: 0 },
    backend: backendName,
    controls,
    exploder,
    director,
    sensors,
    ui,
    advance,
    user,
    finishNow,
    setExplode,
    setApart,
    ensureSignal,
    get signal() {
      return signal;
    },
    setSensors,
    setBackdrop,
    scenery,
    playGreeting,
    setFinger,
    background,
    mats,
    get backdrop() {
      return shownBackdrop;
    },
    startSequence,
    get hqDone() {
      return hqDone;
    },
  };
  let verts = 0;
  ring.traverse((o) => {
    if (o.isMesh) verts += o.geometry.attributes.position.count;
  });
  window.__viewer.stats.vertices = verts;
  booted = true;
  if (startMode) ui.setMode(startMode);
  if (params.get('finger') === '1') setFinger(true);
  if (!matchMode) setTimeout(refreshSwatches, 350);
}

main().catch((err) => {
  console.error(err);
  const el = $('error');
  el.textContent = 'Rendering could not start: ' + (err?.message || err);
  el.hidden = false;
  document.body.classList.add('ready');
});
