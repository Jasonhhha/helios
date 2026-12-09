import * as THREE from "../../vendor/three.module.min.js";

const SEGMENTS = 14;
const POINTS = SEGMENTS + 1;
const _p = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _next = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _side = new THREE.Vector3();
const _view = new THREE.Vector3();

// Ribbons of light between two points. The first `tethers` slots are steady
// feeds from the core to each rune; the rest are short-lived arcs that crackle
// to a plate and die.
export function createFilaments(shared, tethers = 6, arcs = 22) {
  const capacity = tethers + arcs;
  const positions = new Float32Array(capacity * POINTS * 2 * 3);
  const across = new Float32Array(capacity * POINTS * 2);
  const fade = new Float32Array(capacity * POINTS * 2);
  const along = new Float32Array(capacity * POINTS * 2);
  const index = [];
  for (let f = 0; f < capacity; f++) {
    for (let s = 0; s < POINTS; s++) {
      const v = (f * POINTS + s) * 2;
      across[v] = -1; across[v + 1] = 1;
      along[v] = along[v + 1] = s / SEGMENTS;
      if (s < SEGMENTS) index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  const positionAttribute = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const fadeAttribute = new THREE.BufferAttribute(fade, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", positionAttribute);
  geometry.setAttribute("aAcross", new THREE.BufferAttribute(across, 1));
  geometry.setAttribute("aAlong", new THREE.BufferAttribute(along, 1));
  geometry.setAttribute("aFade", fadeAttribute);
  geometry.setIndex(index);

  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: /* glsl */`
      attribute float aAcross;
      attribute float aAlong;
      attribute float aFade;
      varying float vAcross;
      varying float vAlong;
      varying float vFade;
      void main() {
        vAcross = aAcross;
        vAlong = aAlong;
        vFade = aFade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uEnergy;
      uniform float uFlowPhase;
      varying float vAcross;
      varying float vAlong;
      varying float vFade;
      void main() {
        // A thread of the core's own colour, hot only at its very centre.
        float core = exp(-vAcross * vAcross * 14.0);
        float sheath = exp(-vAcross * vAcross * 1.8) * 0.3;
        // Brightness travels outward from the core end.
        float travel = 0.72 + 0.28 * sin(vAlong * 16.0 - uFlowPhase * 5.0);
        vec3 color = mix(uEnergy, vec3(1.0), core * 0.4) * (core * 2.2 + sheath) * travel;
        gl_FragColor = vec4(color * vFade, 1.0);
      }
    `,
    // Additive, but in the opaque queue: arcs inside the crystal are then
    // part of what the plates refract.
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  }));
  mesh.frustumCulled = false;

  const filaments = Array.from({ length: capacity }, (_, i) => ({
    a: new THREE.Vector3(), b: new THREE.Vector3(),
    offsets: Array.from({ length: POINTS }, () => new THREE.Vector3()),
    age: 0, life: 0, bright: 0, jag: 0, width: 0.02, crackle: 0, steady: i < tethers, seed: i * 1.91,
  }));
  let cursor = tethers;

  function reshuffle(f) {
    for (const o of f.offsets) o.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(2);
  }

  return {
    mesh,
    setTether(i, a, b, bright, jag) {
      const f = filaments[i];
      f.a.copy(a); f.b.copy(b);
      f.bright = bright; f.jag = jag; f.width = 0.018 + 0.02 * jag;
    },
    spawn(a, b, { bright = 1, jag = 0.5, life = 0.22, width = 0.022 } = {}) {
      const f = filaments[cursor];
      cursor = cursor + 1 < capacity ? cursor + 1 : tethers;
      f.a.copy(a); f.b.copy(b);
      f.age = 0; f.life = life * (0.7 + 0.6 * Math.random());
      f.bright = bright; f.jag = jag; f.width = width * 1.5;
      f.crackle = 0;
      reshuffle(f);
    },
    update(dt, time, camera, build = true) {
      for (let i = 0; i < capacity; i++) {
        const f = filaments[i];
        let level;
        if (f.steady) {
          level = f.bright * 0.4;
        } else {
          f.age += dt;
          level = f.age < f.life ? f.bright * Math.pow(1 - f.age / f.life, 0.7) : 0;
        }
        if (!build) continue;
        const base = i * POINTS * 2;
        if (level <= 0.002) {
          fade.fill(0, base, base + POINTS * 2);
          continue;
        }
        f.crackle -= dt;
        if (f.crackle <= 0) {
          f.crackle = f.steady ? 0.09 : 0.045;
          if (!f.steady || f.jag > 0.25) reshuffle(f);
        }
        const span = f.a.distanceTo(f.b);
        for (let s = 0; s < POINTS; s++) {
          const t = s / SEGMENTS;
          const envelope = Math.sin(Math.PI * t);
          const point = (tt, ss, out) => {
            out.lerpVectors(f.a, f.b, tt);
            const env = Math.sin(Math.PI * tt);
            if (f.steady) {
              // A slow standing wave, roughened as the tier climbs.
              out.y += env * 0.05 * Math.sin(tt * 9.0 - time * 2.2 + f.seed);
              out.z += env * 0.05 * Math.cos(tt * 7.0 - time * 1.7 + f.seed);
              out.addScaledVector(f.offsets[ss], env * span * 0.05 * Math.max(0, f.jag - 0.25));
            } else {
              out.addScaledVector(f.offsets[ss], env * span * 0.13 * f.jag);
            }
            return out;
          };
          point(t, s, _p);
          point(Math.max(0, t - 1 / SEGMENTS), Math.max(0, s - 1), _prev);
          point(Math.min(1, t + 1 / SEGMENTS), Math.min(SEGMENTS, s + 1), _next);
          _tangent.subVectors(_next, _prev);
          _view.subVectors(camera.position, _p);
          _side.crossVectors(_tangent, _view).normalize().multiplyScalar(f.width * (0.35 + 0.65 * envelope));
          const v = base + s * 2;
          positions[v * 3] = _p.x - _side.x; positions[v * 3 + 1] = _p.y - _side.y; positions[v * 3 + 2] = _p.z - _side.z;
          positions[v * 3 + 3] = _p.x + _side.x; positions[v * 3 + 4] = _p.y + _side.y; positions[v * 3 + 5] = _p.z + _side.z;
          const flicker = f.steady ? 1 : 0.6 + 0.4 * Math.sin(time * 90 + f.seed * 7 + s);
          fade[v] = fade[v + 1] = level * flicker * (0.25 + 0.75 * Math.pow(envelope, 0.35));
        }
      }
      positionAttribute.needsUpdate = true;
      fadeAttribute.needsUpdate = true;
    },
  };
}
