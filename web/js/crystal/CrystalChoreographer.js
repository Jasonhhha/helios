import * as THREE from "../../vendor/three.module.min.js";

const TAU = Math.PI * 2;
const STEP = 1 / 120;
const IDENTITY = new THREE.Quaternion();
const NUCLEUS = new THREE.Vector3(0, 0.03, 0);
const CORE_CLEARANCE = 0.425;

// Same suspended clock and phase as the mantle inside the housing.
function mantleBreath(time) {
  return 0.5 + 0.5 * Math.sin(TAU * time / 5.8 - 0.7);
}
const TRACKS = [
  { axis: [-0.12, 0.97, 0.18], radius: 1.12, height: 1.52, speed: 0.28 },
  { axis: [0.12, 0.85, 0.51], radius: 1.89, height: 0, speed: -0.21 },
  { axis: [0.11, 0.96, -0.24], radius: 1.19, height: -1.52, speed: 0.24 },
].map(({ axis, ...track }) => {
  const n = new THREE.Vector3(...axis).normalize();
  const u = new THREE.Vector3(1, 0, 0).addScaledVector(n, -n.x).normalize();
  return { ...track, normal: n, u, v: new THREE.Vector3().crossVectors(n, u) };
});
const clamp = THREE.MathUtils.clamp;
const smoothstep = THREE.MathUtils.smoothstep;

// Two unequal recurrence intervals leave time to read the strained, still crown.
function stressPhase(time) {
  const t = Math.max(0, time) % 16.6;
  return t < 7.8 ? t : t - 7.8;
}

function slipPulse(t, start, rise, release) {
  return smoothstep(t, start, start + rise) * (1 - smoothstep(t, start + rise, start + release));
}

// Reuse the optical cut planes and weld the rendered triangle vertices. Edges
// shared by two planes exclude triangle diagonals from the collision hull.
function buildCutHull(shard) {
  const points = [];
  const positions = shard.mesh.geometry.getAttribute("position");
  const point = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    point.fromBufferAttribute(positions, i);
    if (!points.some(p => p.distanceToSquared(point) < 1e-12)) points.push(point.clone());
  }

  const planes = shard.cutPlanes;
  const normals = planes.map(f => new THREE.Vector3(f.x, f.y, f.z));
  const onPlane = (vertex, i) => Math.abs(normals[i].dot(vertex) + planes[i].w) < 0.000015;
  const u = new THREE.Vector3();
  const edges = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = 0; j < i; j++) {
      let shared = 0;
      for (let k = 0; k < planes.length; k++) {
        if (onPlane(points[i], k) && onPlane(points[j], k)) shared++;
      }
      if (shared < 2) continue;
      u.subVectors(points[i], points[j]).normalize();
      if (!edges.some(e => Math.abs(e.dot(u)) > 0.9999999)) edges.push(u.clone());
    }
  }
  const triangles = [];
  for (let i = 0; i < positions.count; i += 3) {
    triangles.push(new THREE.Triangle(
      new THREE.Vector3().fromBufferAttribute(positions, i),
      new THREE.Vector3().fromBufferAttribute(positions, i + 1),
      new THREE.Vector3().fromBufferAttribute(positions, i + 2)
    ));
  }
  return {
    points, edges, normals, triangles,
    radius: Math.max(...points.map(v => v.length())),
    vertices: points.map(() => new THREE.Vector3()),
    faceAxes: normals.map(() => new THREE.Vector3()),
    edgeAxes: edges.map(() => new THREE.Vector3()),
    bounds: new THREE.Box3(),
  };
}

function orientHull(s) {
  const hull = s.hull;
  hull.bounds.makeEmpty();
  for (let i = 0; i < hull.points.length; i++) {
    hull.vertices[i].copy(hull.points[i]).applyQuaternion(s.quat);
    hull.bounds.expandByPoint(hull.vertices[i]);
  }
  hull.bounds.translate(s.pos);
  for (let i = 0; i < hull.normals.length; i++) hull.faceAxes[i].copy(hull.normals[i]).applyQuaternion(s.quat);
  for (let i = 0; i < hull.edges.length; i++) hull.edgeAxes[i].copy(hull.edges[i]).applyQuaternion(s.quat);
}

function projectPair(pair, axis, centerDelta) {
  const av = pair.a.hull.vertices;
  const bv = pair.b.hull.vertices;
  let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
  for (const v of av) {
    const d = v.dot(axis);
    if (d < aMin) aMin = d;
    if (d > aMax) aMax = d;
  }
  for (const v of bv) {
    const d = v.dot(axis);
    if (d < bMin) bMin = d;
    if (d > bMax) bMax = d;
  }
  const offset = centerDelta.dot(axis);
  const positive = bMax - aMin - offset;
  const negative = aMax - bMin + offset;
  const depth = Math.min(positive, negative);
  if (depth < pair.depth) {
    pair.depth = depth;
    pair.normal.copy(axis).multiplyScalar(positive < negative ? 1 : -1);
  }
  return depth > 0;
}

// SAT is exact for two convex polyhedra on the face normals and all non-parallel
// edge cross-products. Nearby pairs usually separate immediately on the cached axis.
function contactDepth(pair, delta, axis) {
  if (!pair.a.hull.bounds.intersectsBox(pair.b.hull.bounds)) return 0;
  pair.depth = Infinity;
  delta.subVectors(pair.a.pos, pair.b.pos);
  axis.copy(pair.normal);
  if (!projectPair(pair, axis, delta)) return 0;
  for (const normal of pair.a.hull.faceAxes) if (!projectPair(pair, normal, delta)) return 0;
  for (const normal of pair.b.hull.faceAxes) if (!projectPair(pair, normal, delta)) return 0;
  for (const edgeA of pair.a.hull.edgeAxes) {
    for (const edgeB of pair.b.hull.edgeAxes) {
      axis.crossVectors(edgeA, edgeB);
      if (axis.lengthSq() < 1e-10) continue;
      axis.normalize();
      if (!projectPair(pair, axis, delta)) return 0;
    }
  }
  return pair.depth;
}

function supportCenter(vertices, axis, sign, result) {
  let extreme = -Infinity;
  for (const v of vertices) extreme = Math.max(extreme, v.dot(axis) * sign);
  let count = 0;
  result.set(0, 0, 0);
  for (const v of vertices) {
    if (extreme - v.dot(axis) * sign > 0.0002) continue;
    result.add(v);
    count++;
  }
  return result.divideScalar(count);
}

export class CrystalChoreographer {
  constructor(shards, shardGroup) {
    this.shards = shards;
    this.group = shardGroup;
    this.motionPreference = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
    this.reducedMotion = Boolean(this.motionPreference?.matches);
    this.mode = this.reducedMotion ? "standby" : "genesis";
    this._pausedMode = null;
    this._staticMode = null;
    this.surge = 0;
    this.front = -0.2;
    this.failure = 0;
    this._loadPhase = 0;
    this.purity = 0;
    this.wash = 0;
    this._purified = false;
    this.manualDisassembled = false;
    this.engagedDepth = 0;
    this._wantEngaged = 0;
    this.genesisElapsed = 0;
    this.modeElapsed = 0;
    this._stageReturn = false;
    this._seatStart = null;
    this.visualTime = 0;
    this._breath = mantleBreath(0);
    this._remainder = 0;
    this.typingImpulse = 0;
    this.corePulse = 0;
    this.explodeAmount = 0;
    this.totalMass = shards.reduce((sum, s) => sum + s.mass, 0);
    this.monumentRotX = 0;
    this.monumentRotY = 0;
    this.monumentAngVelX = 0;
    this.monumentAngVelY = 0;
    this.pointerNDC = new THREE.Vector2(99, 99);
    this._parallax = new THREE.Vector2();
    this.pointerActive = false;
    this.isDragging = false;
    this._dragIdle = 0;
    this._hover = null;
    this.raycaster = new THREE.Raycaster();
    this._meshes = shards.map(s => s.mesh);
    this._byMesh = new Map(shards.map(s => [s.mesh, s]));
    this._hits = [];
    this._position = new THREE.Vector3();
    this._direction = new THREE.Vector3();
    this._axis = new THREE.Vector3();
    this._delta = new THREE.Vector3();
    this._lever = new THREE.Vector3();
    this._orientation = new THREE.Quaternion();
    this._rotation = new THREE.Quaternion();
    this._viewOrientation = new THREE.Quaternion();
    this._orbitPlane = new THREE.Quaternion();
    this._unlockSeats = false;

    this._coreLocal = new THREE.Vector3();
    this._nearest = new THREE.Vector3();
    this._surface = new THREE.Vector3();
    let maxRadius = CORE_CLEARANCE;
    const heights = [];
    for (const s of shards) {
      s.hull = buildCutHull(s);
      s.slipAxis = new THREE.Vector3().subVectors(s.homePos, NUCLEUS).normalize();
      s.entryPos = s.homePos.clone();
      s.entryQuat = s.quat.clone();
      s.entryDir = s.slipAxis.clone();
      s.entryRadius = s.pos.distanceTo(NUCLEUS);
      s.faultWeight = 0;
      s.hingeAxis = new THREE.Vector3();
      s.shearDirection = new THREE.Vector3();
      // The inward-facing pavilion edge is the hinge for the pressure vent.
      const min = Math.min(...s.hull.points.map(p => p.dot(s.slipAxis)));
      s.bevelPivot = new THREE.Vector3();
      let edges = 0;
      for (const p of s.hull.points) {
        maxRadius = Math.max(maxRadius, this._direction.copy(p).add(s.homePos).distanceTo(NUCLEUS));
        if (p.dot(s.slipAxis) - min > 0.06) continue;
        s.bevelPivot.add(p);
        edges++;
      }
      s.bevelPivot.divideScalar(edges);
      s.tipHeight = s.homePos.y + Math.max(...s.hull.points.map(p => p.y));
      heights.push(s.tipHeight);
      // Align each cut in its own radial lane before it comes home.
      s.stagingPos = s.homePos.clone().sub(NUCLEUS).multiplyScalar(2.18).add(NUCLEUS);
      s.capturedPos = s.homePos.clone();
      s.capturedQuat = s.quat.clone();
      s.spinSign = s.orbitalDirection ?? (s.index % 2 ? -1 : 1);
      s.spinAxis = new THREE.Vector3(
        Math.cos(s.index * 1.9), s.spinSign * 1.4, Math.sin(s.index * 2.7)
      ).normalize();
    }
    const lowest = Math.min(...heights), highest = Math.max(...heights);
    const ordered = this.shards.slice().sort((a, b) => b.tipHeight - a.tipHeight);
    ordered.forEach((s, i) => { s.trackIndex = Math.floor(i * TRACKS.length / ordered.length); });
    for (const s of shards) {
      s.washHeight = clamp((s.tipHeight - lowest) / Math.max(highest - lowest, 0.001), 0, 1);
      s.pressureDepth = clamp((s.entryRadius - CORE_CLEARANCE) / (maxRadius - CORE_CLEARANCE), 0, 1);
      if (this.mode === "genesis") {
        s.pos.lerp(s.stagingPos, 0.76);
        s.quat.setFromAxisAngle(s.spinAxis, 0.15 + (s.index % 3) * 0.05);
        s.vel.copy(s.slipAxis).multiplyScalar(-0.1);
      }
      s.mesh.position.copy(s.pos);
      s.mesh.quaternion.copy(s.quat);
    }
    this._pairs = [];
    this._armA = new THREE.Vector3();
    this._armB = new THREE.Vector3();
    this._torqueA = new THREE.Vector3();
    this._torqueB = new THREE.Vector3();
    for (let i = 0; i < shards.length; i++) {
      const a = shards[i];
      for (let j = 0; j < i; j++) {
        this._pairs.push({ a, b: shards[j], normal: new THREE.Vector3(1, 0, 0), depth: 0 });
      }
    }
    this._rememberPositions();
  }

  _rememberPositions() {
    for (const s of this.shards) {
      s.entryPos.copy(s.pos);
      s.entryQuat.copy(s.quat);
      s.entryDir.subVectors(s.pos, NUCLEUS).normalize();
      s.entryRadius = s.pos.distanceTo(NUCLEUS);
    }
  }

  setMode(mode) {
    if (mode === "standby" && this.manualDisassembled) mode = "disassembled";
    if (mode === this.mode && mode !== "purify") return;
    if (mode === "frozen") {
      this._pausedMode = this.mode;
      this.mode = "frozen";
      return;
    }
    if (this.mode === "frozen" && mode === this._pausedMode) {
      this.mode = mode;
      this._pausedMode = null;
      return;
    }
    const previous = this.mode === "frozen" ? this._pausedMode : this.mode;
    this._calmingFault = mode === "purify" && previous === "surge";
    this._pausedMode = null;
    this._staticMode = null;
    this.mode = mode;
    this.modeElapsed = 0;
    this._rememberPositions();
    const homeward = mode === "standby" || mode === "locked";
    const changeFormation = mode === "purify" || mode === "surge";
    this._stageReturn = (homeward && this.shards.some(s => s.pos.distanceToSquared(s.homePos) > 0.10))
      || (changeFormation && this.shards.some(s => s.pos.distanceToSquared(s.homePos) > 0.28 && s.entryDir.dot(s.slipAxis) < 0.88));
    this._purified = false;
    if (mode === "purify") this.wash = 0;
    this._seatStart = null;
    if (mode === "surge") this._assignFault();
    if (mode === "disassembled") this._assignOrbits();
    if (mode === "disassembled" || mode === "surge" || mode === "locked") {
      this.corePulse = Math.max(this.corePulse, 0.65);
    }
  }

  _assignOrbits() {
    this.group.getWorldQuaternion(this._orbitPlane).invert().multiply(this._viewOrientation);
    const toTrack = this._rotation.copy(this._orbitPlane).invert();
    this._unlockSeats = this.shards.every(s => s.pos.distanceToSquared(s.homePos) < 0.04);
    this.monumentAngVelX = this.monumentAngVelY = 0;
    for (let tier = 0; tier < TRACKS.length; tier++) {
      const sorted = this.shards.filter(s => s.trackIndex === tier).map(s => {
        this._direction.subVectors(s.pos, NUCLEUS).applyQuaternion(toTrack);
        return { s, angle: Math.atan2(-this._direction.z, this._direction.x) };
      }).sort((a, b) => a.angle - b.angle);
      if (!sorted.length) continue;
      const pitch = TAU / sorted.length;
      const origin = sorted.reduce((sum, e, i) => sum + e.angle - i * pitch, 0) / sorted.length;
      sorted.forEach(({ s }, i) => { s.orbitPhase = origin + i * pitch; });
    }
  }

  _assignFault() {
    // The crown seam vents first; the bottom keystones carry a smaller share
    // of the pressure. Opposing sides slide apart tangentially to reveal the heart.
    const main = this.shards.find(s => s.role === "spear");
    for (const s of this.shards) {
      const n = s.slipAxis;
      const crown = smoothstep(n.y, -0.65, 0.72);
      const front = smoothstep(n.z, -0.25, 0.80);
      s.faultWeight = s === main ? 1 : 0.11 + 0.45 * crown + 0.35 * front;
      const handed = s.homePos.x < 0 ? -1 : 1;
      s.shearDirection.set(handed, 0.30 * crown, -0.07 * n.z);
      s.shearDirection.addScaledVector(n, -s.shearDirection.dot(n)).normalize();
      s.hingeAxis.crossVectors(n, s.shearDirection).normalize();
    }
  }

  toggleManualDisassembly() {
    this.manualDisassembled = this.mode !== "disassembled";
    this.setMode(this.manualDisassembled ? "disassembled" : "standby");
    return this.manualDisassembled;
  }

  triggerTypingImpulse() {
    if (this.mode === "frozen") return;
    this.typingImpulse = Math.min(1, this.typingImpulse + 0.65);
    this.corePulse = Math.min(1, this.corePulse + 0.18);
  }

  triggerTokenSpark() {
    if (this.mode !== "frozen") this.corePulse = Math.min(1, this.corePulse + 0.18);
  }

  triggerSynthesisWave() {
    this.manualDisassembled = false;
    this.setMode("standby");
    this.corePulse = 0.95;
  }

  setEngaged(engaged) {
    this._wantEngaged = engaged ? 1 : 0;
  }

  updatePointer(x, y, active = true) {
    this.pointerNDC.set(x, y);
    this.pointerActive = active;
  }

  beginDrag() {
    this.isDragging = true;
    this._dragIdle = 0;
    this.monumentAngVelX = this.monumentAngVelY = 0;
  }

  applyDragTorque(dx, dy, dtSec) {
    if (!this.isDragging) return;
    const dt = clamp(dtSec, 0.004, 0.12);
    const track = -Math.expm1(-dt * 24);
    this.monumentRotY += dx * 0.0068;
    this.monumentRotX = clamp(this.monumentRotX + dy * 0.0058, -1.05, 1.05);
    this.monumentAngVelX += (clamp(dy * 0.0058 / dt, -3, 3) - this.monumentAngVelX) * track;
    this.monumentAngVelY += (clamp(dx * 0.0068 / dt, -4, 4) - this.monumentAngVelY) * track;
    this._dragIdle = 0;
  }

  endDrag() {
    if (!this.isDragging) return;
    this.isDragging = false;
    if (this._dragIdle > 0.09 || this.reducedMotion || this.mode === "frozen") {
      this.monumentAngVelX = this.monumentAngVelY = 0;
    }
  }

  _pickFace(camera) {
    this._hover = null;
    if (!camera || !this.pointerActive || this.isDragging || this.mode !== "standby" || this.reducedMotion) return;
    this.raycaster.setFromCamera(this.pointerNDC, camera);
    this._hits.length = 0;
    this.raycaster.intersectObjects(this._meshes, false, this._hits);
    const hit = this._hits[0];
    if (!hit) return;
    this._hover = this._byMesh.get(hit.object);
    this._lever.copy(hit.point);
    this.group.worldToLocal(this._lever).sub(this._hover.pos);
  }

  _updateFrame(h) {
    if (!this.isDragging) {
      const poleInterval = TAU;
      const pole = Math.round(this.monumentRotY / poleInterval) * poleInterval;
      const align = this.mode !== "surge" && this.mode !== "disassembled" && this.mode !== "purify";
      const restoring = align && Math.abs(this.monumentAngVelY) < 0.5 ? (pole - this.monumentRotY) * 3.5 : 0;
      this.monumentAngVelY += (restoring - this.monumentAngVelY * 2.4) * h;
      const pitchTorque = align ? -this.monumentRotX * 4.2 : 0;
      this.monumentAngVelX += (pitchTorque - this.monumentAngVelX * 3.2) * h;
      this.monumentRotY += this.monumentAngVelY * h;
      this.monumentRotX = clamp(this.monumentRotX + this.monumentAngVelX * h, -1.05, 1.05);
    }

    const parallaxWeight = -Math.expm1(-5 * h);
    const x = this.pointerActive ? this.pointerNDC.x : 0;
    const y = this.pointerActive ? this.pointerNDC.y : 0;
    this._parallax.x += (x - this._parallax.x) * parallaxWeight;
    this._parallax.y += (y - this._parallax.y) * parallaxWeight;
  }

  _target(s, elapsed) {
    const p = this._position;
    const q = this._orientation.identity();
    if (this.mode === "disassembled") {
      const track = TRACKS[s.trackIndex];
      const age = this._unlockSeats && !this.reducedMotion ? Math.max(0, elapsed - s.trackIndex * 0.34) : elapsed;
      const angle = s.orbitPhase + Math.max(0, age - 0.4) * track.speed;
      p.copy(track.normal).multiplyScalar(track.height)
        .addScaledVector(track.u, Math.cos(angle) * track.radius)
        .addScaledVector(track.v, Math.sin(angle) * track.radius)
        .applyQuaternion(this._orbitPlane).add(NUCLEUS);
      // Align each shard along the orbit tangent once it clears the nucleus.
      this._direction.copy(track.u).multiplyScalar(-Math.sin(angle)).addScaledVector(track.v, Math.cos(angle))
        .addScaledVector(track.normal, 0.16).normalize().applyQuaternion(this._orbitPlane);
      q.setFromUnitVectors(s.growthAxis ?? s.slipAxis, this._direction);
      this._rotation.setFromAxisAngle(s.growthAxis ?? s.slipAxis, (0.24 + age * 0.19) * s.spinSign);
      q.multiply(this._rotation);
      if (this._unlockSeats && !this.reducedMotion) {
        // Withdraw the wedge along its socket first. Only then let the released
        // tier turn onto its orbit; seated tiers retain their recorded attitudes.
        const clearance = 0.43 * smoothstep(age, 0, 0.38);
        const orbitBlend = smoothstep(age - 0.33, 0, 0.83);
        this._blendFromEntry(s, s.entryRadius + clearance, orbitBlend);
        q.slerp(s.entryQuat, 1 - orbitBlend);
        return;
      }
    } else if (this.mode === "purify") {
      if (this.reducedMotion || this._purified) {
        p.copy(s.homePos);
        return;
      }
      if (this._calmingFault && !this._stageReturn) {
        // Capture the real leaking pose. The clearing front can only close this gap.
        const progress = smoothstep(elapsed - 0.68 * s.washHeight, 0, 1.68);
        p.lerpVectors(s.entryPos, s.homePos, progress);
        q.copy(s.entryQuat).slerp(IDENTITY, progress);
        return;
      }
      if (!this._stageReturn) {
        const age = elapsed - 1.65 * s.washHeight;
        const lift = smoothstep(age, 0, 0.45) * (1 - smoothstep(age, 0.52, 1.40));
        p.copy(s.homePos).addScaledVector(s.slipAxis, 0.14 * lift);
        q.setFromAxisAngle(s.spinAxis, lift * 0.055);
        const align = smoothstep(age, 0, 0.55);
        this._blendFromEntry(s, s.entryRadius, align);
        q.slerp(s.entryQuat, 1 - align);
        return;
      }
      // Align free pieces outside the shell before latching lower seats first.
      const close = this._seatStart === null ? 0
        : smoothstep(elapsed - this._seatStart - 0.32, 0, 1.38);
      p.lerpVectors(s.stagingPos, s.homePos, close);
    } else if (this.mode === "surge") {
      if (this._stageReturn && this._seatStart === null && !this.reducedMotion) {
        p.copy(s.stagingPos);
      } else {
        const phase = this._loadPhase;
        const frontLoad = smoothstep(this.front, s.pressureDepth - 0.18, s.pressureDepth + 0.18);
        const start = 1.26 + (1 - s.faultWeight) * 0.21;
        const released = smoothstep(phase, start, start + 0.105);
        const primary = slipPulse(phase, start, 0.105, 0.59);
        const echo = slipPulse(phase, 2.08 + s.pressureDepth * 0.20, 0.12, 0.68);
        const retention = (1 - smoothstep(phase, 4.90, 7.35)) * released;
        const weight = s.faultWeight;
        // The first movement is normal to the inner bevels. Adjacent facets
        // only shear enough to reveal the pressure release behind them.
        const tension = (0.010 + weight * 0.026) * (0.78 + 0.22 * this._breath) * frontLoad;
        const opening = 0.068 * retention + 0.094 * primary + 0.039 * echo;
        const shear = weight * (0.035 * retention + 0.031 * primary + 0.016 * echo);
        const angle = weight * (0.032 * retention + 0.026 * primary + 0.014 * echo);
        q.setFromAxisAngle(s.hingeAxis, angle);
        p.copy(s.bevelPivot).applyQuaternion(q).negate().add(s.bevelPivot)
          .add(s.homePos).addScaledVector(s.slipAxis, tension + weight * opening)
          .addScaledVector(s.shearDirection, shear);
        if (this._stageReturn && !this.reducedMotion) {
          p.lerp(s.stagingPos, 1 - smoothstep(elapsed - this._seatStart, 0, 0.72));
        } else if (!this.reducedMotion) {
          const blend = smoothstep(elapsed, 0, 0.35);
          p.lerp(s.entryPos, 1 - blend);
          q.slerp(s.entryQuat, 1 - blend);
          return;
        }
      }
    } else {
      const breathing = this.mode === "locked" ? 0 : 0.0015 + 0.003 * this._breath;
      const lift = this.mode === "standby" ? 0.085 * this.typingImpulse : 0;
      // Align the unloaded shell at a larger radius so returning stones can pass
      // one another. Close only after every normal and socket direction line up.
      p.copy(s.homePos);
      if (this._stageReturn && !this.reducedMotion) {
        const closing = this._seatStart === null ? 0 : smoothstep(elapsed - this._seatStart, 0, 0.68);
        p.lerp(s.stagingPos, 1 - closing);
      }
      p.addScaledVector(s.slipAxis, breathing + lift);
    }

    if (this.reducedMotion) return;
    // Guide distant blocks around the core before drawing them into their sockets.
    // Use a quaternion arc even when a block approaches from the opposite hemisphere.
    const duration = this.mode === "locked" ? 0.44 : 0.83;
    const delay = this.mode === "genesis" ? (s.index % 5) * 0.045 : 0;
    const t = smoothstep(elapsed - delay, 0, duration);
    this._blendFromEntry(s, s.entryRadius, t);
  }

  _blendFromEntry(s, radiusAtEntry, t) {
    if (t >= 1) return;
    const p = this._position;
    const radius = p.distanceTo(NUCLEUS);
    this._direction.subVectors(p, NUCLEUS).normalize();
    this._rotation.setFromUnitVectors(s.entryDir, this._direction).slerp(IDENTITY, 1 - t);
    const interpolated = radiusAtEntry + (radius - radiusAtEntry) * t;
    const turning = Math.max(0, 1 - s.entryDir.dot(this._direction));
    const clearance = Math.max(0.24, CORE_CLEARANCE + s.hull.radius + 0.14 - interpolated);
    const detour = Math.sin(Math.PI * t) * Math.min(1, turning) * clearance;
    p.copy(s.entryDir).applyQuaternion(this._rotation).multiplyScalar(interpolated + detour).add(NUCLEUS);
  }

  _advanceShard(s, h) {
    this._target(s, this.modeElapsed);
    const captured = this._stageReturn && this._seatStart !== null && this.mode === "purify";
    if (this.mode === "purify" && (captured || !this._stageReturn)) {
      if (captured && this.modeElapsed - this._seatStart < 0.32) {
        const aligned = smoothstep(this.modeElapsed - this._seatStart, 0, 0.32);
        this._position.lerpVectors(s.capturedPos, s.stagingPos, aligned);
        this._orientation.copy(s.capturedQuat).slerp(IDENTITY, aligned);
      }
      // Once the field captures the facets, guide their complementary cuts back
      // at one radial scale. This keeps oblique faces from wedging across neighbors.
      s.vel.subVectors(this._position, s.pos).divideScalar(h);
      this._rotation.copy(s.quat).invert().premultiply(this._orientation);
      s.angVel.set(this._rotation.x, this._rotation.y, this._rotation.z)
        .multiplyScalar((this._rotation.w < 0 ? -2 : 2) / h);
      s.pos.copy(this._position);
      s.quat.copy(this._orientation);
      return;
    }
    const stiffness = this.mode === "surge" ? 460 : this.mode === "disassembled" ? 65 : 96;
    const frequency = Math.sqrt(stiffness / Math.max(0.65, s.mass * this.shards.length / this.totalMass));
    this._delta.subVectors(this._position, s.pos);
    s.vel.addScaledVector(this._delta, frequency * frequency * h);
    s.vel.multiplyScalar(Math.exp(-1.6 * frequency * h));
    this._rotation.copy(s.quat).invert().premultiply(this._orientation);
    const sign = this._rotation.w < 0 ? -1 : 1;
    this._axis.set(this._rotation.x, this._rotation.y, this._rotation.z).multiplyScalar(2 * sign);
    s.angVel.addScaledVector(this._axis, frequency * frequency * h);
    s.angVel.multiplyScalar(Math.exp(-1.75 * frequency * h));

    if (s === this._hover) {
      const force = 4.2 * s.mass;
      s.vel.addScaledVector(s.normal, (force / s.mass) * h);
      this._axis.crossVectors(this._lever, s.normal);
      s.angVel.addScaledVector(this._axis, force * h / s.inertia);
    }
    s.pos.addScaledVector(s.vel, h);
    const angularSpeed = s.angVel.length();
    if (angularSpeed > 0.00001) {
      this._axis.copy(s.angVel).divideScalar(angularSpeed);
      this._rotation.setFromAxisAngle(this._axis, angularSpeed * h);
      s.quat.premultiply(this._rotation).normalize();
    }

    const offset = this._delta.subVectors(s.pos, s.homePos).dot(s.slipAxis);
    s.seated = s.pos.distanceToSquared(s.homePos) < 0.0036;
    if (s.seated && offset < 0) {
      // Hard stop on the local seating plane. Only apply this close to the socket.
      s.pos.addScaledVector(s.slipAxis, -offset);
      const speed = s.vel.dot(s.slipAxis);
      if (speed < 0) {
        const rebound = speed < -0.12 ? 0.13 : 0;
        s.vel.addScaledVector(s.slipAxis, -speed * (1 + rebound));
      }
    }
  }

  _resolveContact(pair, pushout) {
    const { a, b, normal } = pair;
    const invA = 1 / a.mass, invB = 1 / b.mass;
    const spinA = 1 / a.inertia, spinB = 1 / b.inertia;
    // Find the facing vertex, edge or face on each hull. Their midpoint gives
    // a shared lever arm for equal and opposite normal impulses.
    supportCenter(a.hull.vertices, normal, -1, this._armA).add(a.pos);
    supportCenter(b.hull.vertices, normal, 1, this._armB).add(b.pos);
    this._position.addVectors(this._armA, this._armB).multiplyScalar(0.5);
    this._armA.subVectors(this._position, a.pos);
    this._armB.subVectors(this._position, b.pos);
    this._torqueA.crossVectors(this._armA, normal);
    this._torqueB.crossVectors(this._armB, normal);
    const speed = this._delta.subVectors(a.vel, b.vel).dot(normal)
      + this._torqueA.dot(a.angVel) - this._torqueB.dot(b.angVel);
    if (speed < 0) {
      const effectiveMass = invA + invB
        + this._torqueA.lengthSq() * spinA + this._torqueB.lengthSq() * spinB;
      const impulse = -speed * (speed < -0.20 ? 1.10 : 1) / effectiveMass;
      a.vel.addScaledVector(normal, impulse * invA);
      b.vel.addScaledVector(normal, -impulse * invB);
      a.angVel.addScaledVector(this._torqueA, impulse * spinA);
      b.angVel.addScaledVector(this._torqueB, -impulse * spinB);
    }
    const correction = pushout / (invA + invB);
    this._delta.copy(normal).multiplyScalar(correction * invA);
    a.pos.add(this._delta);
    a.hull.bounds.translate(this._delta);
    this._delta.copy(normal).multiplyScalar(-correction * invB);
    b.pos.add(this._delta);
    b.hull.bounds.translate(this._delta);
  }

  _protectNucleus(s) {
    if (s.pos.distanceTo(NUCLEUS) > CORE_CLEARANCE + s.hull.radius) return false;
    const center = this._coreLocal.subVectors(NUCLEUS, s.pos).applyQuaternion(this._rotation.copy(s.quat).invert());
    // An outward supporting plane already guarantees separation for almost all
    // frames. At a corner, use the actual closest point across the cut triangles.
    let inside = true;
    for (const plane of s.cutPlanes) {
      const gap = center.dot(plane) + plane.w;
      if (gap >= CORE_CLEARANCE) return false;
      if (gap > 0) inside = false;
    }
    let shortest = Infinity;
    for (const triangle of s.hull.triangles) {
      triangle.closestPointToPoint(center, this._surface);
      const distance = center.distanceToSquared(this._surface);
      if (distance < shortest) {
        shortest = distance;
        this._nearest.copy(this._surface);
      }
    }
    const distance = Math.sqrt(shortest);
    if (!inside && distance >= CORE_CLEARANCE) return false;
    if (distance > 0.000001) {
      this._axis.subVectors(this._nearest, center).multiplyScalar((inside ? -1 : 1) / distance)
        .applyQuaternion(s.quat);
    } else {
      this._axis.subVectors(s.pos, NUCLEUS).normalize();
    }
    const gap = inside ? -distance : distance;
    this._delta.copy(this._axis).multiplyScalar(CORE_CLEARANCE - gap + 0.000015);
    s.pos.add(this._delta);
    s.hull.bounds.translate(this._delta);
    // Apply the normal impulse at the actual inner facet, including angular response.
    this._armA.copy(this._nearest).applyQuaternion(s.quat);
    this._torqueA.crossVectors(this._armA, this._axis);
    const speed = s.vel.dot(this._axis) + s.angVel.dot(this._torqueA);
    if (speed < 0) {
      const impulse = -1.08 * speed / (1 / s.mass + this._torqueA.lengthSq() / s.inertia);
      s.vel.addScaledVector(this._axis, impulse / s.mass);
      s.angVel.addScaledVector(this._torqueA, impulse / s.inertia);
    }
    return true;
  }

  _contacts(staticPose = false) {
    for (const s of this.shards) orientHull(s);
    const maxPasses = staticPose ? 24 : 8;
    const tolerance = staticPose ? 0 : 0.00024;
    for (let pass = 0; pass < maxPasses; pass++) {
      let changed = false;
      for (const pair of this._pairs) {
        const depth = contactDepth(pair, this._delta, this._axis);
        if (depth <= tolerance) continue;
        this._resolveContact(pair, depth + (staticPose ? 0.0005 : -0.00012));
        changed = true;
      }
      for (const s of this.shards) {
        if (this._protectNucleus(s)) changed = true;
      }
      if (!changed) break;
    }
  }

  _updateEffects(h, immediate = false) {
    const elapsed = this.modeElapsed;
    let stress = 0, cool = 0, front = -0.2, failure = 0;
    if (this.mode === "surge") {
      const age = this._stageReturn ? elapsed - (this._seatStart ?? elapsed) : elapsed;
      this._loadPhase = stressPhase(immediate ? 1.47 : age);
      const phase = this._loadPhase;
      const loaded = smoothstep(phase, 0.04, 1.4);
      front = -0.2 + 1.2 * loaded * (1 - smoothstep(phase, 5.2, 7.6));
      failure = slipPulse(phase, 1.29, 0.13, 0.63) + 0.41 * slipPulse(phase, 2.1, 0.16, 0.72);
      const held = (1 - smoothstep(phase, 4.8, 7.6)) * loaded;
      stress = 0.22 * smoothstep(age, 0, 0.65) + 0.40 * held + 0.38 * failure;
    }
    const approach = immediate ? 1 : -Math.expm1(-14 * h);
    this.front += (front - this.front) * approach;
    this.failure += (failure - this.failure) * approach;
    if (front === -0.2 && this.front + 0.2 < 0.0001) this.front = -0.2;
    if (failure === 0 && this.failure < 0.0003) this.failure = 0;
    if (this.mode === "purify") {
      if (immediate || this._purified) this.wash = 1;
      else if (this._stageReturn) {
        const seatTime = this._seatStart === null ? 0 : elapsed - this._seatStart;
        this.wash = 0.12 * smoothstep(elapsed, 0, 0.95) + 0.88 * smoothstep(seatTime, 0, 2.15);
      } else {
        this.wash = smoothstep(elapsed, 0.04, 3.18);
      }
      cool = 0.22 + 0.78 * this.wash;
    }
    const follow = immediate ? 1 : -Math.expm1(-5 * h);
    this.surge += (stress - this.surge) * follow;
    this.purity += (cool - this.purity) * follow;
    if (stress === 0 && this.surge < 0.0005) this.surge = 0;
    if (cool === 1 && this.wash === 1) this.purity = 1;
    if (cool === 0 && this.purity < 0.0005) {
      this.purity = 0;
      this.wash = 0;
    }
  }

  _finishPurification() {
    this._purified = true;
    this.purity = this.wash = 1;
    for (const s of this.shards) {
      s.pos.copy(s.homePos);
      s.quat.identity();
      s.vel.set(0, 0, 0);
      s.angVel.set(0, 0, 0);
      s.seated = true;
    }
  }

  update(_time, dt, camera) {
    // Subdivide slow frames, discard time spent while the tab or GPU was suspended.
    const frameDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    if (camera) camera.getWorldQuaternion(this._viewOrientation);
    this.reducedMotion = Boolean(this.motionPreference?.matches);
    if (this.reducedMotion && this.mode === "genesis") this.setMode("standby");
    const frozen = this.mode === "frozen";
    this._dragIdle += frameDt;
    this.engagedDepth += (this._wantEngaged - this.engagedDepth)
      * (this.reducedMotion ? 1 : -Math.expm1(-3.5 * frameDt));
    const previousTime = this.visualTime;

    if (!frozen && this.reducedMotion) {
      this._stageReturn = false;
      this._parallax.set(0, 0);
      this.typingImpulse = 0;
      this.corePulse = 0;
      this._remainder = 0;
      this._updateEffects(0, true);
      if (this._staticMode !== this.mode) {
        for (const s of this.shards) {
          this._target(s, this.modeElapsed);
          s.pos.copy(this._position);
          s.quat.copy(this._orientation);
          s.vel.set(0, 0, 0);
          s.angVel.set(0, 0, 0);
        }
        this._contacts(true);
        if (this.mode === "purify") this._finishPurification();
        this._staticMode = this.mode;
      }
    } else if (!frozen) {
      if (this._staticMode !== null) {
        if (this._staticMode === "surge") this.modeElapsed = 1.47;
        this._staticMode = null;
        this._unlockSeats = false;
        this._rememberPositions();
      }
      this._pickFace(camera);
      this._remainder += frameDt;
      while (this._remainder >= STEP - 1e-10) {
        this._remainder -= STEP;
        this.visualTime += STEP;
        this._breath = mantleBreath(this.visualTime);
        this.modeElapsed += STEP;
        this.typingImpulse *= Math.exp(-4.8 * STEP);
        this.corePulse *= Math.exp(-2.9 * STEP);
        this._updateFrame(STEP);
        this._updateEffects(STEP);
        if (!this._purified) {
          for (const s of this.shards) this._advanceShard(s, STEP);
          this._contacts();
          if (this.mode === "purify" && this.wash === 1 && this.shards.every(s =>
            s.pos.distanceToSquared(s.homePos) < 0.000009 && Math.abs(s.quat.w) > 0.99999)) {
            this._finishPurification();
          }
        }
        if (this._stageReturn && this._seatStart === null && this.modeElapsed > 0.8
          && this.shards.every(s => s.stagingPos.distanceToSquared(s.pos) < 0.02
            && Math.abs(s.quat.w) > 0.996)) {
          this._seatStart = this.modeElapsed;
          for (const s of this.shards) {
            s.capturedPos.copy(s.pos);
            s.capturedQuat.copy(s.quat);
          }
        }
        if (this.mode === "genesis") {
          this.genesisElapsed = this.modeElapsed;
          if (this.genesisElapsed >= 1.7) this.setMode("standby");
        }
      }
    }

    const t = this.visualTime;
    const drift = 1 - this.purity;
    const sway = drift * 0.50;
    this.group.rotation.set(
      this.monumentRotX - sway * (this._parallax.y * 0.040 - Math.sin(t * 0.21) * 0.035),
      this.monumentRotY + sway * (this._parallax.x * 0.055 + Math.sin(t * 0.24) * 0.16),
      sway * Math.sin(t * 0.17) * 0.014
    );
    // Inspection turns the floating housing about the fixed nucleus.
    this.group.position.copy(NUCLEUS).applyQuaternion(this.group.quaternion).negate().add(NUCLEUS);
    this.group.position.y += this.engagedDepth * 0.18;
    this.group.position.z -= this.engagedDepth * 1.15;

    let displacement = 0;
    for (const s of this.shards) {
      s.mesh.position.copy(s.pos);
      s.mesh.quaternion.copy(s.quat);
      displacement += s.pos.distanceTo(s.homePos);
    }
    this.explodeAmount = clamp(displacement / (this.shards.length * 0.83), 0, 1);
    return {
      visualTime: t,
      visualDelta: t - previousTime,
      explodeAmount: this.explodeAmount,
      surge: this.surge,
      front: this.front,
      failure: this.failure,
      purity: this.purity,
      wash: this.wash,
      pulse: drift * (this.corePulse + this._breath * 0.05),
      alertMix: (frozen ? this._pausedMode : this.mode) === "locked" ? 1 : 0,
    };
  }
}
