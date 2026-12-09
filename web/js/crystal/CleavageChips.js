import * as THREE from "../../vendor/three.module.min.js";

const capacity = 12;
const nucleus = new THREE.Vector3(0, 0.03, 0);
const gravity = 4.6;

// Two nearby points just inside the rims of adjoining natural faces.
function findLoadedBevel(host) {
  if (!host) return [];
  const positions = host.mesh.geometry.getAttribute("position");
  const vertices = [];
  const p = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    p.fromBufferAttribute(positions, i);
    if (!vertices.some(v => v.distanceToSquared(p) < 1e-10)) vertices.push(p.clone());
  }
  const faces = host.cutPlanes.map(plane => {
    const normal = new THREE.Vector3(plane.x, plane.y, plane.z);
    const points = vertices.filter(v => Math.abs(normal.dot(v) + plane.w) < 0.000025);
    const center = new THREE.Vector3();
    for (const v of points) center.add(v);
    center.divideScalar(Math.max(1, points.length));
    return { normal, points, center };
  }).filter(face => face.points.length >= 3);

  // Choose a real shared bevel near the inner window. At least one adjacent
  // facet should vent towards the viewer rather than into the closed pavilion.
  let best = -Infinity, sockets = [];
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i];
    for (const b of faces.slice(i + 1)) {
      if (a.normal.dot(b.normal) > 0.97) continue;
      const common = a.points.filter(v => b.points.includes(v));
      if (common.length < 2) continue;
      const edge = common[0].clone().lerp(common[1], 0.54);
      const radial = edge.clone().add(host.homePos).sub(nucleus);
      const radius = radial.length();
      const visibility = Math.max(a.normal.z, b.normal.z);
      const score = 0.8 * visibility + 0.5 * radial.z - 1.8 * Math.abs(radius - 0.66);
      if (score <= best) continue;
      best = score;
      sockets = [a, b].map(face => ({ point: edge.clone().lerp(face.center, 0.14), normal: face.normal }));
    }
  }
  return sockets;
}

// An irregular four-sided mineral spall; three flat fracture facets catch the studio strips.
function flakeGeometry() {
  const points = [
    new THREE.Vector3(-0.58, -0.13, -0.29), new THREE.Vector3(0.67, -0.04, -0.17),
    new THREE.Vector3(-0.24, 0.01, 0.48), new THREE.Vector3(-0.17, 0.27, -0.03),
  ];
  const positions = [];
  for (const indices of [[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]]) {
    for (const index of indices) positions.push(...points[index].toArray());
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

export function createCleavageChips(shards) {
  const host = shards.find(s => s.role === "spear");
  const sockets = findLoadedBevel(host);
  const group = new THREE.Group();
  group.name = "Cleavage chips";
  group.visible = false;
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.29, metalness: 0.05, envMapIntensity: 1.10,
  });
  const mesh = new THREE.InstancedMesh(flakeGeometry(), material, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  group.add(mesh);

  const grains = [0xe1c7a4, 0xa67246, 0x795135, 0xb59470, 0xefdbc0, 0x57453d].map(c => new THREE.Color(c));
  const chips = Array.from({ length: capacity }, () => ({
    active: false, age: 0, taper: 0, spin: 0, tint: 0, hits: 0, floor: 0,
    position: new THREE.Vector3(), velocity: new THREE.Vector3(), axis: new THREE.Vector3(),
    rotation: new THREE.Quaternion(), size: new THREE.Vector3(),
  }));
  const floor = Math.min(...shards.map(s => {
    const bounds = s.mesh.geometry;
    if (!bounds.boundingBox) bounds.computeBoundingBox();
    return bounds.boundingBox.min.y + s.homePos.y;
  }));
  const normal = new THREE.Vector3(), tangent = new THREE.Vector3(), next = new THREE.Vector3();
  const localA = new THREE.Vector3(), localB = new THREE.Vector3(), hitNormal = new THREE.Vector3();
  const q = new THREE.Quaternion(), model = new THREE.Object3D();
  const worldToShell = new THREE.Matrix4(), rotationMatrix = new THREE.Matrix4();
  const shellRotation = new THREE.Quaternion();
  const base = new THREE.Vector3();
  let seed = 4381;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  function emit(echo) {
    const count = echo ? 3 : 9;
    for (let i = 0; i < count; i++) {
      const chip = chips.find(c => !c.active);
      if (!chip) break;
      const socket = sockets[i % sockets.length];
      normal.copy(socket.normal).applyQuaternion(host.quat);
      chip.position.copy(socket.point).applyQuaternion(host.quat).add(host.pos).addScaledVector(normal, 0.010);
      tangent.subVectors(chip.position, nucleus);
      tangent.addScaledVector(normal, -tangent.dot(normal)).normalize();
      chip.velocity.copy(normal).multiplyScalar((echo ? 0.30 : 0.44) + random() * 0.38)
        .addScaledVector(tangent, 0.45 + random() * 0.50);
      chip.velocity.x += 0.10 + 0.24 * random();
      chip.velocity.z += (random() - 0.5) * 0.50;
      chip.axis.set(random() - 0.5, random() - 0.5, random() - 0.5).normalize();
      chip.spin = (2.5 + random() * 7) * (random() < 0.5 ? -1 : 1);
      chip.rotation.setFromAxisAngle(chip.axis, random() * Math.PI * 2).premultiply(shellRotation);
      chip.position.applyMatrix4(group.matrixWorld);
      chip.velocity.applyQuaternion(shellRotation);
      chip.axis.applyQuaternion(shellRotation);
      chip.floor = base.set(0, floor, 0).applyMatrix4(group.matrixWorld).y;
      const size = (echo ? 0.016 : 0.021) + 0.028 * random();
      chip.size.set(size * (0.92 + random() * 0.36), size * (0.44 + random() * 0.58), size * (0.37 + random() * 0.50));
      chip.tint = Math.floor(random() * grains.length);
      chip.active = true;
      chip.age = chip.taper = chip.hits = 0;
    }
  }

  // Clip the traveled segment against each moving prism's convex half spaces.
  // Keep the earliest impact, including very thin blades struck between frames.
  function contact(chip) {
    let nearest = 1;
    localA.copy(chip.position).applyMatrix4(worldToShell).sub(nucleus);
    localB.copy(next).applyMatrix4(worldToShell).sub(nucleus);
    tangent.subVectors(localB, localA);
    const lengthSq = tangent.lengthSq();
    const approach = localA.dot(tangent);
    const discriminant = approach * approach - lengthSq * (localA.lengthSq() - 0.425 ** 2);
    if (approach < 0 && discriminant > 0 && lengthSq > 1e-10) {
      const t = (-approach - Math.sqrt(discriminant)) / lengthSq;
      if (t >= 0 && t < 1) {
        nearest = t;
        hitNormal.copy(localA).addScaledVector(tangent, t).normalize().applyQuaternion(shellRotation);
      }
    }
    for (const s of shards) {
      if (s === host && chip.age < 0.06) continue;
      q.copy(s.quat).invert();
      localA.copy(chip.position).applyMatrix4(worldToShell).sub(s.pos).applyQuaternion(q);
      localB.copy(next).applyMatrix4(worldToShell).sub(s.pos).applyQuaternion(q);
      let enter = 0, exit = nearest, plane = null;
      for (const f of s.cutPlanes) {
        const a = localA.dot(f) + f.w, b = localB.dot(f) + f.w;
        if (a > 0 && b > 0) { exit = -1; break; }
        if (a <= 0 && b <= 0) continue;
        const t = a / (a - b);
        if (a > b && t >= enter) { enter = t; plane = f; }
        else if (b > a) exit = Math.min(exit, t);
        if (enter > exit) break;
      }
      if (plane && enter <= exit && enter < nearest) {
        nearest = enter;
        hitNormal.set(plane.x, plane.y, plane.z).applyQuaternion(s.quat).applyQuaternion(shellRotation);
      }
    }
    return nearest;
  }

  let previousFailure = 0, lastBurst = -Infinity;
  function update(pose) {
    const dt = THREE.MathUtils.clamp(pose.visualDelta || 0, 0, 0.10);
    const failure = pose.failure || 0;
    if (!sockets.length) return;
    if (pose.surge < 0.20 || pose.purity > 0.24) lastBurst = -Infinity;
    // A reduced-motion jump changes the signal without advancing its clock.
    // Genuine stasis preserves the airborne world transforms, even during inspection.
    const release = dt > 0 && failure >= 0.23 && previousFailure < 0.23
      && pose.surge > 0.27 && pose.purity < 0.12;
    if (dt === 0 && (failure !== previousFailure || pose.purity === 1)) {
      for (const chip of chips) chip.active = false;
      mesh.count = 0;
      group.visible = false;
    }
    previousFailure = failure;
    if (!release && !group.visible) return;
    group.updateWorldMatrix(true, false);
    worldToShell.copy(group.matrixWorld).invert();
    shellRotation.setFromRotationMatrix(rotationMatrix.extractRotation(group.matrixWorld));
    if (release) {
      emit(pose.visualTime - lastBurst < 1.72);
      lastBurst = pose.visualTime;
    }
    let drawn = 0;
    for (const chip of chips) {
      if (!chip.active) continue;
      if (dt > 0) {
        chip.age += dt;
        next.copy(chip.position).addScaledVector(chip.velocity, dt);
        next.y -= 0.5 * gravity * dt * dt;
        chip.velocity.y -= gravity * dt;
        const hit = contact(chip);
        if (hit < 1) {
          chip.position.lerp(next, hit).addScaledVector(hitNormal, 0.0025);
          chip.velocity.addScaledVector(hitNormal, -1.23 * Math.min(0, chip.velocity.dot(hitNormal))).multiplyScalar(0.62);
          chip.spin *= 0.57;
          chip.hits++;
        } else {
          chip.position.copy(next);
        }
        if (chip.position.y < chip.floor + 0.06 || chip.hits > 1 || chip.age > 1.50 || pose.purity > 0.6) {
          chip.taper = Math.min(1, chip.taper + 7 * dt);
        }
        if (chip.taper >= 1 || chip.position.y < chip.floor - 0.24) { chip.active = false; continue; }
        q.setFromAxisAngle(chip.axis, chip.spin * dt);
        chip.rotation.premultiply(q);
      }
      model.position.copy(chip.position);
      model.quaternion.copy(chip.rotation);
      model.scale.copy(chip.size).multiplyScalar(1 - chip.taper);
      model.updateMatrix();
      mesh.setMatrixAt(drawn, model.matrix.premultiply(worldToShell));
      mesh.setColorAt(drawn, grains[chip.tint]);
      drawn++;
    }
    mesh.count = drawn;
    group.visible = drawn > 0;
    if (drawn) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
  }
  return { group, update };
}
