import * as THREE from "../../vendor/three.module.min.js";
import { buildStudioEnvironment, createSet } from "./Studio.js";
import { createCrystalShell } from "./CrystalShell.js";
import { createEnergyHeart } from "./EnergyHeart.js";
import { createFilaments } from "./Filaments.js";
import { createMotes } from "./Motes.js";
import { Conductor } from "./Conductor.js";
import { PostChain } from "./PostChain.js";

// What the interface keeps for itself at the edges of the frame, in CSS
// pixels: the top line (and, on a narrow frame, the scale lying under it),
// the composer, and on a wide frame the scale standing at the right edge.
const BOTTOM_INSET = 128;
const insets = width => width < 1000
  ? { top: (width <= 760 ? 54 : 64) + 40, side: 16 }
  : { top: 64, side: 124 };
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _srgb = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);

// The rune core: an energy heart in a crystal shell whose plates can leave to
// write runes around it.
export class RuneCoreScene {
  constructor(canvas, onFrame) {
    this.canvas = canvas;
    this.onFrame = onFrame;
    this.renderer = new THREE.WebGLRenderer({ canvas, powerPreference: "high-performance" });
    if (!this.renderer.extensions.has("EXT_color_buffer_float")) {
      this.renderer.dispose();
      throw new Error("HDR rendering requires floating-point color buffers");
    }
    // The scene is rendered in linear HDR; the film curve is applied once, in PostChain.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.3, 70);
    this.camera.position.set(0, 0, 9);
    this.studio = buildStudioEnvironment(this.renderer);
    this.scene.environment = this.studio.texture;
    this.set = createSet(this.scene);

    this.uniforms = {
      uTime: { value: 0 },
      uFrame: { value: 0 },
      uEnergy: { value: new THREE.Color() },
      uBody: { value: new THREE.Color() },
      uCorePos: { value: new THREE.Vector3() },
      uPower: { value: 0 },
      uFlowPhase: { value: 0 },
      uVein: { value: 0 },
      uFlash: { value: 0 },
      uHeart: { value: 0 },
      uAgitation: { value: 0 },
      uPulse: { value: 0 },
      uCorona: { value: 0 },
      uRays: { value: 0 },
      uEject: { value: 0 },
      uMotes: { value: 0 },
      uFormMix: { value: 0 },
    };

    this.stage = new THREE.Group();
    this.scene.add(this.stage);
    this.shell = createCrystalShell(this.uniforms);
    this.heart = createEnergyHeart(this.uniforms);
    this.filaments = createFilaments(this.uniforms, 0);
    this.motes = createMotes(this.uniforms);
    this.stage.add(this.shell.group, this.heart.group, this.filaments.mesh, this.motes.points);

    this.conductor = new Conductor(this.shell.plates);
    this.post = new PostChain(this.renderer);
    this._localCamera = { position: new THREE.Vector3() };
    this._clock = new THREE.Clock();
    this._time = 0;
    this._paused = document.hidden;
    this.magnification = 1;
    this._lensScale = 1;
    this._distance = null;
    this._pixelRatio = 1;
    this._resize();
    this._bindInteractions();
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  // --- what the interface can ask for ---------------------------------
  get tier() { return this.conductor.tier; }
  get form() { return this.conductor.form; }
  setTier(tier) { this.conductor.setTier(tier); }
  setForm(form) {
    if (form === "runes") this.setMagnification(1);
    this.conductor.setForm(form);
  }
  tokenPulse(strength) { this.conductor.tokenPulse(strength); }
  typing() { this.conductor.typing(); }
  lock() { this.conductor.lock(); }
  setEngaged(engaged) { this.conductor.setEngaged(engaged); }
  setMagnification(value) {
    if (!Number.isFinite(value)) return;
    const next = THREE.MathUtils.clamp(value, 1, 1.9);
    if (next === this.magnification) return;
    this.magnification = next;
    this.onFrame?.({ magnification: next });
  }

  _resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3600000 / (w * h)));
    this._pixelRatio = dpr * h / 900;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._distance = null;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.post.resize(w, h, dpr);
  }

  _frameCamera(dt) {
    const motion = this.conductor;
    const w = window.innerWidth, h = window.innerHeight;
    // Keep the figure inside the area the interface leaves free, and centre
    // it there rather than in the window.
    const { top, side } = insets(w);
    const freeHeight = Math.max(160, h - top - BOTTOM_INSET);
    const freeWidth = Math.max(160, w - 2 * side);
    const half = Math.max(motion.halfHeight * h / freeHeight, motion.halfWidth * (w / freeWidth) / this.camera.aspect);
    const distance = half / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const follow = motion.reducedMotion || this._distance === null ? 1 : -Math.expm1(-4.2 * dt);
    this._distance ??= distance;
    this._distance += (distance - this._distance) * follow;
    this._lensScale += (this.magnification - this._lensScale) * (motion.reducedMotion ? 1 : -Math.expm1(-8 * dt));

    const visibleHalf = this._distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const lift = ((BOTTOM_INSET - top) / 2 / h) * 2 * visibleHalf;
    const back = motion.engagedMix;
    // (The figure's middle is what is centred; its core may stand above that.)
    this.stage.position.set(0, lift * (1 - 0.4 * back) - motion.middle, -2.4 * back);

    const p = motion.params;
    let sx = 0, sy = 0;
    if (!motion.reducedMotion) {
      const t = this.uniforms.uTime.value;
      const amount = 0.022 * p.shake + 0.07 * motion.burst * p.shake;
      sx = amount * Math.sin(t * 53.0) * Math.sin(t * 21.0);
      sy = amount * Math.sin(t * 47.0 + 1.3) * Math.sin(t * 17.0);
    }
    this.camera.position.set(sx, this.stage.position.y * (1 - 1 / this._lensScale) + sy, this._distance / this._lensScale);
    this.camera.lookAt(sx, this.camera.position.y - sy, 0);
    this.camera.updateMatrixWorld();
  }

  _bindInteractions() {
    const canvas = this.canvas;
    const motion = this.conductor;
    const pointers = new Map();
    let pinchStart = null;
    let suppressDoubleClickUntil = 0;

    const forgetHover = () => motion.updatePointer(9, 9, false);
    const cancelGesture = () => {
      const ids = [...pointers.keys()];
      pointers.clear();
      pinchStart = null;
      motion.endDrag();
      for (const id of ids) {
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      }
      forgetHover();
    };
    const separation = () => {
      const [a, b] = pointers.values();
      return Math.hypot(b.x - a.x, b.y - a.y);
    };
    window.addEventListener("resize", () => this._resize());
    document.addEventListener("visibilitychange", () => {
      this._paused = document.hidden;
      this._clock.getDelta();
      if (this._paused) cancelGesture();
    });
    window.addEventListener("blur", cancelGesture);
    canvas.addEventListener("pointerleave", forgetHover);
    canvas.addEventListener("pointerdown", e => {
      if (e.button !== 0 || pointers.size >= 2) return;
      if (pointers.size && (e.pointerType !== "touch" || !pointers.values().next().value.touch)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, time: e.timeStamp, touch: e.pointerType === "touch" });
      canvas.setPointerCapture(e.pointerId);
      motion.beginDrag();
      if (pointers.size === 2) {
        pinchStart = { span: Math.max(1, separation()), zoom: this.magnification };
        forgetHover();
      }
    });
    canvas.addEventListener("pointermove", e => {
      const point = pointers.get(e.pointerId);
      if (!pinchStart && e.pointerType !== "touch") {
        motion.updatePointer(2 * e.clientX / window.innerWidth - 1, 1 - 2 * e.clientY / window.innerHeight);
      }
      if (!point) return;
      const dx = e.clientX - point.x, dy = e.clientY - point.y;
      const elapsed = (e.timeStamp - point.time) / 1000;
      point.x = e.clientX;
      point.y = e.clientY;
      point.time = e.timeStamp;
      if (pinchStart) this.setMagnification(pinchStart.zoom * separation() / pinchStart.span);
      else motion.applyDrag(dx, dy, elapsed);
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
      canvas.addEventListener(event, e => {
        if (!pointers.delete(e.pointerId)) return;
        if (pinchStart) {
          suppressDoubleClickUntil = performance.now() + 400;
          pinchStart = null;
          if (pointers.size) pointers.values().next().value.time = e.timeStamp;
        }
        if (!pointers.size) {
          motion.endDrag();
          if (e.pointerType === "touch") forgetHover();
        }
      });
    }
    canvas.addEventListener("wheel", e => {
      // Browser zoom shortcuts stay with the browser.
      if (e.ctrlKey || e.metaKey || !e.deltaY) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      const delta = THREE.MathUtils.clamp(e.deltaY * unit, -160, 160);
      this.setMagnification(this.magnification * Math.exp(-delta * 0.0028));
    }, { passive: false });
    canvas.addEventListener("dblclick", () => {
      if (performance.now() < suppressDoubleClickUntil) return;
      const form = motion.toggleForm();
      if (form === "runes") this.setMagnification(1);
      this.onFrame?.({ manualForm: form });
    });
  }

  _animate() {
    requestAnimationFrame(this._animate);
    if (this._paused) return;
    this._tick(Math.min(this._clock.getDelta(), 0.1));
  }

  // Runs the scene forward by a fixed amount and draws the result. Used to
  // inspect a state at a known moment, independent of the display's timing.
  advance(seconds, step = 1 / 60) {
    const count = Math.max(1, Math.round(seconds / step));
    for (let i = 0; i < count; i++) this._tick(step, i === count - 1);
    this._clock.getDelta();
  }

  _tick(dt, draw = true) {
    const time = (this._time += dt);
    const motion = this.conductor;
    const u = this.uniforms;

    // The conductor works in stage space; give it the camera as seen from there.
    this._localCamera.position.copy(this.camera.position).sub(this.stage.position);
    motion.stageOffset.copy(this.stage.position);
    motion.update(dt, time, this.camera);
    this._frameCamera(dt);

    const p = motion.params;
    u.uTime.value = time;
    u.uFrame.value = motion.reducedMotion ? 0 : (u.uFrame.value + 1) % 64;
    u.uEnergy.value.copy(motion.energy);
    // The stone has a colour of its own only where it is thick: pale ice at
    // rest, and more of the core's colour the harder the core drives it.
    u.uBody.value.setRGB(0.64, 0.83, 0.98).lerp(motion.energy, Math.min(0.45, 0.06 + 0.30 * p.power));
    for (const plate of this.shell.plates) plate.material.attenuationColor.copy(u.uBody.value);
    // Room lights give way as the core takes over the exposure.
    const takeover = THREE.MathUtils.clamp((p.power - 0.25) / 1.1, 0, 1);
    // At the top the room is almost dark, so the core's colour is not
    // diluted by white light from the set.
    const dark = takeover * Math.sqrt(takeover);
    this.scene.environmentIntensity = 1.45 - 1.05 * dark;
    this.set.key.intensity = 1.5 - 1.2 * dark;
    this.set.rim.intensity = 0.9 - 0.6 * dark;
    this.set.slash.intensity = 90 * (1 - 0.85 * dark);
    u.uCorePos.value.copy(this.stage.position);
    u.uPower.value = p.power * (1 + 0.35 * motion.pulse + 0.45 * motion.burst);
    u.uFlowPhase.value = motion.flowPhase;
    u.uVein.value = p.vein;
    u.uFlash.value = motion.flash;
    u.uHeart.value = p.heart;
    u.uAgitation.value = motion.reducedMotion ? p.agitation * 0.2 : p.agitation + 0.4 * motion.burst;
    u.uPulse.value = motion.pulse + 0.8 * motion.burst;
    u.uCorona.value = p.corona * (1 + 0.5 * motion.burst);
    u.uRays.value = p.rays;
    u.uEject.value = p.eject;
    u.uMotes.value = p.motes;
    u.uFormMix.value = motion.formMix;

    const flicker = motion.reducedMotion ? 1 : 1 + p.agitation * 0.22 * Math.sin(time * 31.0) * Math.sin(time * 12.7);
    const candle = (2.2 + 30 * p.power * p.power) * (1 + 0.6 * motion.pulse + 1.2 * motion.burst + 0.5 * motion.flash) * flicker;
    this.heart.update(dt, p, motion.energy, candle, motion);
    const focus = this.camera.position.z - this.stage.position.z;
    this.motes.update(dt, p, this._pixelRatio * this.renderer.getPixelRatio(), focus);

    for (const event of motion.events) {
      if (event.type === "arc") {
        const plate = this.shell.plates[event.plate];
        _to.copy(plate.motion.pos);
        _from.copy(_to).normalize().multiplyScalar(0.2);
        this.filaments.spawn(_from, _to, {
          bright: event.strong ? 2.4 : 0.9 + 0.5 * p.power,
          jag: p.arcJag,
          life: event.strong ? 0.34 : 0.2,
          width: event.strong ? 0.018 : 0.011,
        });
        plate.motion.charge = Math.max(plate.motion.charge, event.strong ? 1 : 0.7);
      }
    }
    motion.events.length = 0;
    if (!draw) {
      this.filaments.update(dt, time, this._localCamera, false);
      return;
    }
    this.filaments.update(dt, time, this._localCamera);

    const post = this.post.composite.uniforms;
    post.uBloom.value = p.bloom + 0.45 * motion.burst + 0.2 * motion.pulse + 0.3 * motion.flash;
    post.uStreak.value = 0.03 * p.power * p.power + 0.08 * motion.burst;
    post.uAberration.value = motion.reducedMotion ? 0 : p.aberration * (0.3 + 1.4 * motion.burst) + 0.2 * motion.flash;
    post.uDim.value = 1 - 0.58 * motion.engagedMix;
    // Beams come from the core, wherever it stands in the frame.
    _from.copy(this.stage.position).project(this.camera);
    this.post.shafts.uniforms.uCenter.value.set(0.5 + 0.5 * _from.x, 0.5 + 0.5 * _from.y);
    post.uShafts.value = 0.1 + 0.45 * p.power * p.power + 0.5 * motion.burst + 0.2 * motion.flash;
    post.uShaftTint.value.copy(motion.energy).lerp(WHITE, 0.1);
    post.uTime.value = motion.reducedMotion ? 0 : time;
    this.post.render(this.scene, this.camera, this._lensScale, focus - 0.35, motion.engagedMix);

    // What the interface mirrors: light level and colour of the core.
    const ember = Math.min(1, 0.28 + 0.34 * p.power + 0.3 * motion.pulse + 0.3 * motion.burst);
    _srgb.copy(motion.energy).lerp(WHITE, 0.22);
    const rim = "#" + [_srgb.r, _srgb.g, _srgb.b]
      .map(c => Math.round(255 * Math.pow(THREE.MathUtils.clamp(c, 0, 1), 1 / 2.2) / 8) * 8)
      .map(c => Math.min(255, c).toString(16).padStart(2, "0")).join("");
    const level = Math.round(ember * 30);
    if (level !== this._emberLevel || rim !== this._rim) {
      this._emberLevel = level;
      this._rim = rim;
      this.onFrame?.({ emberIntensity: level / 30, rim });
    }
  }
}

