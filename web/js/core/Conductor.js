import * as THREE from "../../vendor/three.module.min.js";
import { TIERS, NUMERIC_KEYS } from "./tiers.js";
import { GLYPHS, RUNE_COUNT, RING_RADIUS, runeStrokePose, runeAnchor, rollRune } from "./RuneScript.js";

const clamp = THREE.MathUtils.clamp;
const smoother = t => t * t * t * (t * (t * 6 - 15) + 10);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _w = new THREE.Vector3();
const _runeNormal = new THREE.Vector3();
const _posMerged = new THREE.Vector3();
const _posRune = new THREE.Vector3();
const _quatMerged = new THREE.Quaternion();
const _quatRune = new THREE.Quaternion();
const _target = new THREE.Vector3();
const _targetQuat = new THREE.Quaternion();
const _tip = new THREE.Quaternion();
const QUARTER = new THREE.Quaternion().setFromAxisAngle(AXIS_X, Math.PI / 2);
const RISE = 0.9;   // how far a column's pieces part along the axis in flight, per unit of height
const LIFT = 1.15;  // how far a branch is lifted out of the ring's plane to be rewritten

// Drives the eighteen plates. Two independent things are tracked:
//   form — "merged" (one crystal) or "runes" (six runes on a ring)
//   tier — calm / run / overload / rampage, eased as a set of pressures
// Each plate follows its target on a spring, so every change of form or tier
// starts from wherever the plate currently is.
export class Conductor {
  constructor(plates) {
    this.plates = plates;
    this.motionPreference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.reducedMotion = Boolean(this.motionPreference?.matches);

    this.tier = "calm";
    this.params = {};
    for (const key of NUMERIC_KEYS) this.params[key] = TIERS.calm[key];
    this.energy = new THREE.Color().fromArray(TIERS.calm.energy);
    this._energyGoal = new THREE.Color().copy(this.energy);

    this.form = "merged";
    this.formMix = 0;
    this._formSettled = "merged";

    this.yaw = 0.5;
    this.pitch = 0.16;
    this._yawVelocity = 0;
    this._tilt = new THREE.Vector2();
    this._pointer = new THREE.Vector2(9, 9);
    this._pointerActive = false;
    this.isDragging = false;
    this.crystalQuat = new THREE.Quaternion();
    this.ringQuat = new THREE.Quaternion();
    this.ringAngle = 0;

    this.flowPhase = 0;
    this.pulse = 0;
    this.tap = 0;
    this.burst = 0;
    // Eased copies of the sudden ones: plates are pushed by these, never jumped.
    this._burstEase = 0;
    this._tapEase = 0;
    this.flash = 0;
    this._burstTimer = 1;
    this._arcBudget = 0;
    this._swapTimer = 2;
    this._swapCursor = 0;
    this.engagedMix = 0;
    this._wantEngaged = 0;
    this.events = [];
    this.stageOffset = new THREE.Vector3();

    this.glyphs = Array.from({ length: RUNE_COUNT }, (_, i) => (i * 5 + 2) % GLYPHS.length);
    // Progress of each rune's rewrite, 0 → 1, and how long one takes.
    this.rewrite = Array.from({ length: RUNE_COUNT }, () => 1);
    // Which rune each column of the crystal writes. Chosen as the plates
    // leave, so that no two columns' paths cross; the crystal returns to the
    // same turn when they come back, and every path is retraced.
    this.slotOf = Array.from({ length: RUNE_COUNT }, (_, i) => i);
    this.rewriteTime = Array.from({ length: RUNE_COUNT }, () => 0.6);
    this._kick = new THREE.Vector3();
    this.runeCenters = Array.from({ length: RUNE_COUNT }, () => new THREE.Vector3());
    this._tumbleAxes = Array.from({ length: RUNE_COUNT }, (_, c) => new THREE.Vector3(Math.sin(c * 12.9), Math.sin(c * 78.2), Math.sin(c * 37.7)).normalize());
    this.staves = Array.from({ length: RUNE_COUNT }, (_, i) => plates.find(p => p.kind === "stave" && p.column === i));
    // Each column's own sixth of the turn about the axis: the six lanes are
    // evenly spaced, and set to the way the staves happen to lie.
    let sin = 0, cos = 0;
    this.staves.forEach((stave, c) => {
      const a = Math.atan2(stave.home.z, stave.home.x) - c * Math.PI / 3;
      sin += Math.sin(a); cos += Math.cos(a);
    });
    this._lane0 = Math.atan2(sin, cos);
    this._lanes = this.staves.map((_, c) => new THREE.Vector3(Math.cos(this._lane0 + c * Math.PI / 3), 0, Math.sin(this._lane0 + c * Math.PI / 3)));
    // How far out a column goes in flight: until its stave stands at the ring.
    this._reach = RING_RADIUS - this.staves.reduce((sum, stave, c) => sum + stave.home.dot(this._lanes[c]) / RUNE_COUNT, 0);
    // The stone's own extent about the core, which sits at its waist.
    let top = 0, bottom = 0, girth = 0;
    for (const plate of plates) for (const c of plate.corners) {
      const y = plate.home.y + c.y;
      top = Math.max(top, y); bottom = Math.min(bottom, y);
      girth = Math.max(girth, Math.hypot(plate.home.x + c.x, plate.home.z + c.z));
    }
    this._extent = { half: (top - bottom) / 2, middle: (top + bottom) / 2, girth };
    this.middle = this._extent.middle;
    // Which rune the first column writes; the rest follow round the ring.
    this._shift = 0;
    this._tipQuat = new THREE.Quaternion();

    plates.forEach((plate, i) => {
      const role = plate.kind === "stave" ? 0 : plate.kind === "upper" ? 1 : 2;
      plate.motion = {
        pos: new THREE.Vector3(),
        offset: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        formT: 0,
        delay: 0,
        charge: 0,
        hover: 0,
        phase: (i * 2.399963) % (Math.PI * 2),
        rnd: (Math.sin(i * 91.7) * 0.5 + 0.5),
        role,
        wake: 0.25,                 // all in step: the stone closes like a hand, from every side at once
        arrive: this.reducedMotion ? 1 : 0,
        runePos: new THREE.Vector3(),
        runeQuat: new THREE.Quaternion(),
        fromPos: new THREE.Vector3(),
        fromQuat: new THREE.Quaternion(),
        tumble: new THREE.Vector3(Math.sin(i * 12.9), Math.sin(i * 78.2), Math.sin(i * 37.7)).normalize(),
        scatterQuat: new THREE.Quaternion(),
      };
      // Opening: the pieces arrive from outside the frame, each turned its own way.
      plate.motion.scatterQuat.setFromEuler(new THREE.Euler(i * 1.7, i * 2.3, i * 0.9));
      plate.motion.pos.set(0, 99, 0);
      plate.motion.quat.copy(plate.motion.scatterQuat);
    });
    this._age = 0;
  }

  setTier(tier) {
    if (!TIERS[tier] || tier === this.tier) return;
    const previous = this.tier;
    this.tier = tier;
    this._energyGoal.fromArray(TIERS[tier].energy);
    if (tier === "rampage") {
      this._burstTimer = 0.25;
    } else if (previous === "calm" && tier !== "calm") {
      this.flash = Math.max(this.flash, 0.7);
    }
  }

  setForm(form) {
    if (form !== "merged" && form !== "runes" || form === this.form) return;
    this.form = form;
    if (form === "runes" && this.formMix < 0.02) this._assignSlots();
    if (form === "merged" && this.formMix > 0.98) this._turnToSeats();
    // A rune caught mid-stroke finishes it, quickly, before its pieces leave.
    if (form === "merged") {
      for (let i = 0; i < RUNE_COUNT; i++) if (this.rewrite[i] < 1) this.rewriteTime[i] = Math.min(this.rewriteTime[i], 0.3);
    }
    for (const plate of this.plates) {
      const m = plate.motion;
      // All eighteen plates fly in step: then every stage of the flight is
      // one arrangement moving as a whole, and none can be overtaken by
      // another mid-way.
      m.delay = 0;
    }
    if (form === "runes") this._swapTimer = 1.6;
  }

  // The parted crystal, tipped over so that its axis points at the viewer and
  // its columns stand over the runes: column c over rune c + shift.
  _tipped(shift, out) {
    return out.copy(this.ringQuat)
      .multiply(_q.setFromAxisAngle(AXIS_Z, Math.PI / 2 + this._lane0 - shift * Math.PI / 3))
      .multiply(QUARTER);
  }

  // The columns keep their order round the ring; which rune the first one
  // writes is chosen as they leave, for the least turning, as the crystal
  // stands right now.
  _assignSlots() {
    let best = Infinity;
    for (let shift = 0; shift < RUNE_COUNT; shift++) {
      const angle = this.crystalQuat.angleTo(this._tipped(shift, _tip));
      if (angle < best) { best = angle; this._shift = shift; }
    }
    this.slotOf = Array.from({ length: RUNE_COUNT }, (_, c) => (c + this._shift) % RUNE_COUNT);
  }

  // While the pieces were out the ring has turned. Before they return, the
  // (empty) crystal is turned to where the way home is shortest.
  _turnToSeats() {
    this._tipped(this._shift, _tip);
    let best = Infinity, bestYaw = this.yaw;
    for (let k = 0; k < 120; k++) {
      const yaw = this.yaw + (k / 120) * Math.PI * 2;
      _q2.setFromAxisAngle(AXIS_X, this.pitch).multiply(_q.setFromAxisAngle(AXIS_Y, yaw));
      const angle = _q2.angleTo(_tip);
      if (angle < best) { best = angle; bestYaw = yaw; }
    }
    this.yaw = bestYaw;
    this._yawVelocity = 0;
  }

  toggleForm() {
    this.setForm(this.form === "merged" ? "runes" : "merged");
    return this.form;
  }

  // One generated token.
  tokenPulse(strength = 1) {
    this.pulse = Math.min(1, this.pulse + 0.32 * strength);
    if (this.form === "runes") this._swapTimer -= 0.11 * this.params.runeBeat;
  }

  // One keystroke in the composer.
  typing() {
    this.tap = Math.min(1, this.tap + 0.55);
    this.pulse = Math.min(1, this.pulse + 0.18);
  }

  // Safety interlock: everything closes at once.
  lock() {
    this.setForm("merged");
    for (const plate of this.plates) plate.motion.delay = 0;
    this.flash = 1;
    this.tap = -0.5;
  }

  setEngaged(engaged) {
    this._wantEngaged = engaged ? 1 : 0;
  }

  updatePointer(x, y, active = true) {
    this._pointer.set(x, y);
    this._pointerActive = active;
  }

  beginDrag() {
    this.isDragging = true;
    this._yawVelocity = 0;
  }

  applyDrag(dx, dy, dt) {
    if (!this.isDragging) return;
    const turn = dx * 0.0075;
    this.yaw += turn;
    this.pitch = clamp(this.pitch + dy * 0.006, -1.15, 1.15);
    this._tilt.x = clamp(this._tilt.x + dy * 0.0035, -0.7, 0.7);
    this._tilt.y = clamp(this._tilt.y + dx * 0.0035, -0.7, 0.7);
    if (dt > 0) this._yawVelocity = clamp(turn / Math.max(dt, 1 / 240), -9, 9);
  }

  endDrag() {
    this.isDragging = false;
    if (this.reducedMotion) this._yawVelocity = 0;
  }

  // How far out of the ring's plane a rune's branches stand, 0–1, as it is rewritten.
  _lift(rune) {
    const r = this.rewrite[rune % RUNE_COUNT];
    return THREE.MathUtils.smoothstep(r, 0, 0.2) * (1 - THREE.MathUtils.smoothstep(r, 0.76, 1));
  }

  _rewriteRune(rampage) {
    // A rune is rewritten only while the runes to either side of it are at
    // rest: two neighbours with their branches in the air at once could meet
    // there. If none is free this beat is passed over.
    let rune = -1;
    for (let tries = 0; tries < RUNE_COUNT && rune < 0; tries++) {
      const candidate = (this._swapCursor + tries) % RUNE_COUNT;
      const free = [candidate + RUNE_COUNT - 1, candidate, candidate + 1].every(k => this.rewrite[k % RUNE_COUNT] >= 1);
      if (free) rune = candidate;
    }
    if (rune < 0) return;
    this._swapCursor = rune + (rampage ? 1 + Math.floor(Math.random() * 3) : 1);
    let next = Math.floor(Math.random() * GLYPHS.length);
    if (next === this.glyphs[rune]) next = (next + 1) % GLYPHS.length;
    this.glyphs[rune] = next;
    // The branches lift out of the stave's plane, cross over to their new
    // places and settle back, so no stroke is ever drawn through another.
    this.rewrite[rune] = 0;
    this.rewriteTime[rune] = THREE.MathUtils.clamp(this.params.runeBeat * 0.8, 0.5, 0.75);
    // In rampage the whole rune is knocked, as one piece, back or forward
    // out of the ring's plane: never sideways into the rune beside it.
    this._kick.set(0, 0, Math.random() < 0.5 ? -1 : 1).applyQuaternion(this.ringQuat)
      .multiplyScalar(rampage && !this.reducedMotion ? 3.5 + 2.5 * Math.random() : 0);
    for (const plate of this.plates) {
      if (this.slotOf[plate.column] !== rune) continue;
      plate.motion.charge = 1;
      plate.motion.fromPos.copy(plate.motion.runePos);
      plate.motion.fromQuat.copy(plate.motion.runeQuat);
      plate.motion.vel.add(this._kick);
    }
  }

  update(dt, time, camera) {
    this.reducedMotion = Boolean(this.motionPreference?.matches);
    const still = this.reducedMotion;
    const p = this.params;
    this._age += dt;

    // Pressures ease up quickly and let go slowly.
    const goal = TIERS[this.tier];
    const rate = this.tier === "calm" ? 0.85 : 2.0;
    const follow = still ? 1 : -Math.expm1(-rate * dt);
    for (const key of NUMERIC_KEYS) p[key] += (goal[key] - p[key]) * follow;
    this.energy.lerp(this._energyGoal, follow);
    // Passing between two hues goes through a brighter, whiter light.
    const peak = Math.max(this.energy.r, this.energy.g, this.energy.b, 1e-3);
    this.energy.multiplyScalar(1 / peak);

    this.pulse *= Math.exp(-dt / 0.22);
    this.tap *= Math.exp(-dt / 0.30);
    this.burst *= Math.exp(-dt / 0.26);
    const ease = still ? 1 : -Math.expm1(-dt / 0.06);
    this._burstEase += (this.burst - this._burstEase) * ease;
    this._tapEase += (Math.max(0, this.tap) - this._tapEase) * ease;
    this.flash *= Math.exp(-dt / 0.45);
    this.flowPhase += p.flow * dt;
    this.engagedMix += (this._wantEngaged - this.engagedMix) * (still ? 1 : -Math.expm1(-3.2 * dt));

    // Rampage discharges on an irregular beat.
    if (p.shake > 0.45 && !still) {
      this._burstTimer -= dt;
      if (this._burstTimer <= 0) {
        this._burstTimer = 0.9 + Math.random() * 1.5;
        this.burst = 1;
        this.flash = Math.max(this.flash, 0.6);
        for (let i = 0; i < 2; i++) this.events.push({ type: "arc", plate: Math.floor(Math.random() * this.plates.length), strong: true });
      }
    }
    this._arcBudget += p.arcs * dt * (still ? 0.25 : 1);
    while (this._arcBudget >= 1) {
      this._arcBudget -= 1;
      this.events.push({ type: "arc", plate: Math.floor(Math.random() * this.plates.length) });
    }

    // Orientation of the merged crystal: spin about its long axis, a fixed
    // lean toward the viewer, and whatever the hand adds.
    // (The crystal holds its turn while its plates are out, so they can find
    // their seats again by the way they left.)
    const spin = (still ? p.spin * 0.25 : p.spin) * (this.formMix > 0.005 ? 0 : 1);
    if (!this.isDragging) {
      this.yaw += (spin + this._yawVelocity) * dt;
      this._yawVelocity *= Math.exp(-2.4 * dt);
      const rest = 0.16 + p.wobble * Math.sin(time * (0.9 + 5 * p.wobble));
      this.pitch += (rest - this.pitch) * -Math.expm1(-1.3 * dt);
      this._tilt.multiplyScalar(Math.exp(-1.6 * dt));
    }
    const roll = still ? 0 : p.wobble * 0.7 * Math.sin(time * (1.3 + 7 * p.wobble) + 1.7);
    this.crystalQuat.setFromAxisAngle(AXIS_X, this.pitch)
      .multiply(_q.setFromAxisAngle(AXIS_Z, roll))
      .multiply(_q.setFromAxisAngle(AXIS_Y, this.yaw));

    // The rune ring faces the viewer and leans a little toward the pointer.
    const lean = this._pointerActive && !this.isDragging && !still ? 0.07 : 0;
    this.ringAngle += p.ringSpin * dt * (still ? 0.25 : 1);
    this.ringQuat.setFromAxisAngle(AXIS_X, this._tilt.x - this._pointer.y * lean)
      .multiply(_q.setFromAxisAngle(AXIS_Y, this._tilt.y + this._pointer.x * lean))
      .multiply(_q.setFromAxisAngle(AXIS_Z, this.ringAngle));
    for (let i = 0; i < RUNE_COUNT; i++) runeAnchor(i, this.runeCenters[i]).applyQuaternion(this.ringQuat);
    this._tipped(this._shift, this._tipQuat);

    // Glyphs change on a beat that shortens with the tier.
    const rampage = p.shake > 0.45;
    // (Only once every stroke is set: a branch still on its way down has no
    // room to be lifted across its stave.)
    if (this.form === "runes" && this.formMix > 0.9999) {
      this._swapTimer -= dt;
      if (this._swapTimer <= 0) {
        this._swapTimer = p.runeBeat * (0.7 + 0.6 * Math.random());
        this._rewriteRune(rampage);
      }
    }

    const hoverable = this._pointerActive && !this.isDragging && this.form === "merged" && p.open < 0.1 && !still;
    const formGoal = this.form === "runes" ? 1 : 0;
    for (let i = 0; i < RUNE_COUNT; i++) {
      this.rewrite[i] = still ? 1 : Math.min(1, this.rewrite[i] + dt / this.rewriteTime[i]);
    }
    // No piece leaves a rune that is still being written.
    const writing = this.rewrite.some(r => r < 1);
    const damping = 2 * Math.sqrt(62);
    const steps = still ? 1 : Math.max(1, Math.min(4, Math.ceil(dt / (1 / 120))));
    const h = dt / steps;
    let mix = 0;
    let clear = Infinity;

    for (const plate of this.plates) {
      const m = plate.motion;
      if (m.delay > 0) m.delay -= dt;
      else if (m.formT !== formGoal && !(writing && m.formT === 1)) {
        m.formT = clamp(m.formT + Math.sign(formGoal - m.formT) * dt / 1.4, 0, 1);
      }
      if (still) m.formT = formGoal;
      const e = smoother(m.formT);
      // The flight between crystal and rune, in strokes that never let one
      // piece pass through another:
      //   part    0.00–0.25  the crystal comes apart, each column straight out
      //                      along its own sixth of the turn and its three
      //                      pieces apart along the axis, until every piece
      //                      has room to turn where it is
      //   tip     0.20–0.56  the parted crystal turns over as one rigid body:
      //                      its axis comes round to the viewer, each column
      //                      comes to stand over its rune, the upper piece
      //                      before it and the lower behind
      //   turn    0.25–0.56  meanwhile each piece turns, where it is, to its
      //                      stroke's angle
      //   slide   0.56–0.76  sideways only, at its own depth, over its seat
      //   set     0.74–0.90  straight down into the rune, every rune still
      //                      square to the ring, so all come down side by side
      //   roll    0.90–1.00  only then does each rune take its own turn about
      //                      its stave
      const spread = smoother(clamp(m.formT / 0.25, 0, 1));
      const tipT = smoother(clamp((m.formT - 0.20) / 0.36, 0, 1));
      const turnT = smoother(clamp((m.formT - 0.25) / 0.31, 0, 1));
      const slide = smoother(clamp((m.formT - 0.56) / 0.20, 0, 1));
      const settle = smoother(clamp((m.formT - 0.74) / 0.16, 0, 1));
      const rollIn = smoother(clamp((m.formT - 0.90) / 0.10, 0, 1));
      mix += m.formT;
      if (this._age > m.wake && m.arrive < 1) m.arrive = Math.min(1, m.arrive + dt / 1.25);

      // --- merged pose ---
      const breath = still ? 0 : p.breath * (0.5 + 0.5 * Math.sin(time * p.breathRate + m.phase * 0.6));
      // Parting: the whole stone grows about its core, every piece carried
      // away from it in proportion to where it sits. Pieces that only ever
      // move like that cannot meet.
      const part = p.open + this._tapEase * 0.05 + this._burstEase * 0.30;
      // A piece's own stirrings go along its way out of the stone, which leads
      // away from every piece it touches.
      let own = breath + this._burstEase * 0.30 * m.rnd + m.hover * 0.075;
      if (!still) {
        // Tremor, and past the limit a slow drift.
        own += 1.6 * p.jitter * (0.5 + 0.5 * Math.sin(time * 41.3 + m.phase * 7.0) * Math.sin(time * 17.1 + m.phase));
        own += p.disorder * 0.12 * (0.5 + 0.5 * Math.sin(time * 0.8 + m.phase * 2.3));
      }
      _posMerged.copy(plate.home).addScaledVector(plate.out, part).addScaledVector(plate.free, own);
      _quatMerged.identity();
      // Past the limit the stone stops holding its shape: each piece turns on
      // the spot, by no more than the room the parting has given it.
      if (p.disorder > 1e-3 && !still) {
        const swing = 0.8 * p.disorder * part * plate.slack;
        _quatMerged.setFromAxisAngle(m.tumble, swing * Math.sin(time * (0.7 + 0.6 * m.rnd) + m.phase));
      }
      const open = part + own;
      // In flight, and arriving at the start, a column goes straight out
      // along its lane and its pieces part along the axis. Like the parting
      // above, that only ever takes pieces away from one another.
      const far = m.arrive < 1 ? Math.pow(1 - smoother(m.arrive), 1.6) : 0;
      _posMerged.addScaledVector(this._lanes[plate.column], this._reach * spread + 7.5 * far);
      _posMerged.y += plate.home.y * (RISE * spread + 2.2 * far);
      _q.slerpQuaternions(this.crystalQuat, this._tipQuat, tipT);
      _posMerged.applyQuaternion(_q);
      _quatMerged.premultiply(_q);

      // --- rune pose ---
      if (e > 0) {
        const slot = this.slotOf[plate.column];
        const glyph = GLYPHS[this.glyphs[slot]];
        // Each rune turns slowly about its stave, as one piece, to catch the light.
        // While a rune is being rewritten it squares up to the ring, and so do
        // the runes to either side of it: the lifted branches then cross well
        // clear of everything still lying in the ring's plane.
        const r = this.rewrite[slot];
        const lift = this._lift(slot);
        const square = Math.max(lift, this._lift(slot + 1), this._lift(slot + RUNE_COUNT - 1));
        const roll = (0.15 + (still ? 0 : 0.09 * Math.sin(time * 0.55 + slot * 1.7))) * (1 - square) * rollIn;
        // Laid out flat first: the rewrite happens in the ring's own frame, and
        // the turn about the stave is applied to the whole rune afterwards.
        runeStrokePose(plate, this.staves[plate.column], slot, glyph, 0, _posRune, _quatRune);
        if (r < 1 && m.role) {
          // Mid-rewrite: each branch lifts clear of the rune's plane (the upper
          // in front of it, the lower behind, as in flight), crosses over, and
          // only then sets straight back down.
          const k = smoother(clamp((r - 0.18) / 0.54, 0, 1));
          _posRune.lerpVectors(m.fromPos, _posRune, k);
          _quatRune.copy(_q2.copy(m.fromQuat).slerp(_quatRune, k));
          _posRune.z += (m.role === 1 ? LIFT : -LIFT) * lift;
        }
        m.runePos.copy(_posRune);
        m.runeQuat.copy(_quatRune);
        rollRune(slot, roll, _posRune, _quatRune, _runeNormal);
        if (!still) {
          // Tremor: the whole ring shakes in its own plane as one piece, and
          // each rune a little out of it. Never one rune toward the next.
          const shiver = p.jitter * 2.4, c = slot;
          _posRune.x += shiver * Math.sin(time * 39.0) * Math.sin(time * 15.0);
          _posRune.y += shiver * Math.sin(time * 35.0 + 2.0) * Math.sin(time * 11.0);
          _posRune.z += 0.6 * shiver * Math.sin(time * 37.0 + c * 6.0) * Math.sin(time * 13.0 + c);
          // (Only ever outward: a ring that shrank would press its strokes together.)
          const swell = 1 + 0.012 * (0.5 + 0.5 * Math.sin(time * p.breathRate * 0.5)) + this._burstEase * 0.08;
          _posRune.multiplyScalar(swell);
        }
        _posRune.applyQuaternion(this.ringQuat);
        _quatRune.premultiply(this.ringQuat);
        _runeNormal.applyQuaternion(this.ringQuat);
        // What is left between the tipped crystal and the rune: depth (along
        // the rune's facing) and the sideways rest. Slide takes away the one,
        // set the other.
        _w.subVectors(_posMerged, _posRune);
        const depth = _w.dot(_runeNormal);
        _w.addScaledVector(_runeNormal, -depth);
        _target.copy(_posRune)
          .addScaledVector(_w, 1 - slide)
          .addScaledVector(_runeNormal, depth * (1 - settle));
        _targetQuat.slerpQuaternions(_quatMerged, _quatRune, turnT);
      } else {
        _target.copy(_posMerged);
        _targetQuat.copy(_quatMerged);
      }

      // --- opening ---
      // Each piece comes in from far out along its column's lane, already
      // turned to its seat well before it is close.
      if (m.arrive < 1) {
        _targetQuat.copy(_q2.copy(m.scatterQuat).slerp(_targetQuat, smoother(clamp(m.arrive / 0.4, 0, 1))));
      }

      if (hoverable && camera) {
        _v.copy(_posMerged).add(this.stageOffset).project(camera);
        const near = 1 - THREE.MathUtils.smoothstep(Math.hypot(_v.x - this._pointer.x, (_v.y - this._pointer.y) / camera.aspect), 0.02, 0.2);
        m.hover += (near - m.hover) * -Math.expm1(-9 * dt);
      } else {
        m.hover *= Math.exp(-6 * dt);
      }

      // A plate is exactly where its pose says. Knocks (m.vel) displace it on
      // a critically damped spring, which returns without overshooting into
      // whatever it was knocked away from.
      if (still) {
        m.offset.set(0, 0, 0);
        m.vel.set(0, 0, 0);
      } else {
        for (let s = 0; s < steps; s++) {
          _v2.copy(m.offset).multiplyScalar(-62).addScaledVector(m.vel, -damping);
          m.vel.addScaledVector(_v2, h);
          m.offset.addScaledVector(m.vel, h);
        }
      }
      m.pos.copy(_target).add(m.offset);
      m.quat.copy(_targetQuat);
      m.charge *= Math.exp(-dt / 0.4);
      plate.node.position.copy(m.pos);
      plate.node.quaternion.copy(m.quat);
      // A struck or rewritten plate brightens at its edges; it never whites out.
      plate.uniforms.uCharge.value = 0.07 * m.charge + 0.25 * m.hover;
      plate.uniforms.uSelf.value = e * 0.55;
      // Seated plates are in optical contact and read as one solid crystal.
      const apart = Math.abs(open) + 0.6 * _quatMerged.angleTo(this.crystalQuat) + 3 * p.jitter + p.disorder + 2 * m.formT + 2 * (1 - m.arrive);
      plate.uniforms.uContact.value = 1 - THREE.MathUtils.smoothstep(apart, 0.022, 0.05);
      // Where the core stands, as the piece sees it from its place in the crystal.
      plate.uniforms.uCoreAt.value.copy(m.pos).negate().applyQuaternion(_q.copy(m.quat).invert()).add(plate.home);
      // And how far from it the piece is, at the least: what the core has to
      // itself is what the nearest piece leaves it.
      // (It lies wholly behind every plane that bounds it, so it is at least
      // as far off as the farthest of those planes.)
      let room = -Infinity;
      for (const plane of plate.cell.planes) room = Math.max(room, plane.n.dot(plate.uniforms.uCoreAt.value) - plane.d);
      if (room === room) clear = Math.min(clear, room);
    }
    this.clear = clear;

    this.formMix = mix / this.plates.length;
    if (this.formMix < 0.001 && this._formSettled !== "merged") {
      // The last plate seats: a flash along every seam.
      this._formSettled = "merged";
      this.flash = 1;
    } else if (this.formMix > 0.999 && this._formSettled !== "runes") {
      this._formSettled = "runes";
      this.flash = Math.max(this.flash, 0.7);
    } else if (this.formMix > 0.05 && this.formMix < 0.95) {
      this._formSettled = "moving";
    }

    // How much room the camera should leave.
    const mergedHalfHeight = this._extent.half + 0.23 + 2.6 * p.open + 0.15 * p.disorder;
    const mergedHalfWidth = this._extent.girth + 0.63 + 1.5 * p.open + 0.15 * p.disorder;
    const runeHalf = RING_RADIUS + 1.42;
    const f = smoother(clamp(this.formMix, 0, 1));
    this.halfHeight = THREE.MathUtils.lerp(mergedHalfHeight, runeHalf, f);
    this.halfWidth = THREE.MathUtils.lerp(mergedHalfWidth, runeHalf, f);
    // The crystal's middle lies below its core; the ring's is the core itself.
    this.middle = this._extent.middle * (1 - f);
  }
}
