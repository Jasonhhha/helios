import * as THREE from "../../vendor/three.module.min.js";
import { SHELL } from "./CrystalShell.js";

const NOISE = /* glsl */`
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
                   mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
                   mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
`;

// How large the seed is beside the crystal, how far its rings would open if
// nothing stood in their way, and what they keep clear of whatever does.
const SEED = 0.03;
const OPEN = 0.30;
const KEEP = 0.014;
const RINGS = [
  { size: 1.0, tilt: 1.08, turn: 0.5, run: 2.1 },
  { size: 0.86, tilt: 1.92, turn: -0.37, run: -1.7 },
  { size: 0.72, tilt: 0.42, turn: 0.23, run: 1.3 },
];

// The seed is the crystal in little: the same cut, the same proportions.
function seedGeometry() {
  const w = SHELL.waist, c = SHELL.corner * Math.SQRT2 - SHELL.waist;
  const rim = [];
  for (let j = 0; j < SHELL.fold; j++) {
    const t = (j / SHELL.fold) * Math.PI * 2, t2 = t + (Math.PI * 2) / SHELL.fold;
    const a = [Math.cos(t), Math.sin(t)], b = [Math.cos(t2), Math.sin(t2)];
    rim.push(new THREE.Vector3(w * a[0] + c * b[0], 0, w * a[1] + c * b[1]));
    rim.push(new THREE.Vector3(c * a[0] + w * b[0], 0, c * a[1] + w * b[1]));
  }
  const tips = [new THREE.Vector3(0, SHELL.crown, 0), new THREE.Vector3(0, -SHELL.point, 0)];
  const positions = [];
  const side = new THREE.Vector3(), other = new THREE.Vector3();
  for (let i = 0; i < rim.length; i++) {
    for (const tip of tips) {
      const face = [rim[i], rim[(i + 1) % rim.length], tip];
      side.subVectors(face[1], face[0]).cross(other.subVectors(face[2], face[0]));
      if (side.dot(face[0]) + side.dot(face[2]) < 0) face.reverse();
      for (const q of face) positions.push(q.x * SEED, q.y * SEED, q.z * SEED);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

// A camera-facing card centred on the core, a given distance across.
const CARD = /* glsl */`
  uniform float uSpan;
  varying vec2 vAt;       // where on the card, from the core, in the scene's units
  varying vec3 vView;     // this point of it, from the eye
  varying vec3 vCentre;   // the core, from the eye
`;
const CARD_PLACE = /* glsl */`
  vec4 centre = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vAt = position.xy * uSpan;
  vCentre = centre.xyz;
  centre.xy += vAt;
  vView = centre.xyz;
  gl_Position = projectionMatrix * centre;
`;

// The energy core. Not a lamp: a seed crystal burning white, the crystal's
// own cut in little, turning slowly against it. Three rings of light stand
// about it, each tilted its own way and turning at its own rate, each with a
// spark running round it; a thin bubble of air holds them. It sits at the
// centre of the crystal and stays behind when the plates leave to write runes.
//
// The seed, the rings and the bubble are as large as the room they are given.
// Shut inside the crystal they are close about the seed; as the stone parts,
// or the plates leave, they open out, and they draw in again ahead of the
// plates coming home. They never touch a plate.
export function createEnergyHeart(shared) {
  const group = new THREE.Group();
  const over = material => {
    // The core is seen through whatever glass stands before it. It is drawn
    // last and over everything, once, at its own place, and is no part of
    // the picture the glass refracts: a cut stone would otherwise show it
    // again in every facet, as a string of little lamps.
    material.transparent = true;
    material.depthTest = false;
    material.depthWrite = false;
    material.toneMapped = false;
    return material;
  };

  // What the lens makes of it: a tight veil, and the thin star a bright point
  // draws through an iris. No fog.
  const glare = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    over(new THREE.ShaderMaterial({
      uniforms: { ...shared, uSpan: { value: 4 } },
      vertexShader: /* glsl */`
        ${CARD}
        void main() {
          ${CARD_PLACE}
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 uEnergy;
        uniform float uTime;
        uniform float uPower;
        uniform float uRays;
        uniform float uPulse;
        uniform float uCorona;
        uniform float uSpan;
        varying vec2 vAt;
        ${NOISE}
        // One arm of the star: a hairline, however near the eye is, dying
        // away along its length.
        float arm(vec2 at, vec2 along, float reach, float fine) {
          float a = dot(at, along), b = abs(dot(at, vec2(-along.y, along.x)));
          float line = exp(-b / fine) + 0.12 * exp(-b / (7.0 * fine));
          return line / pow(1.0 + (a * a) / (reach * reach), 1.3);
        }
        void main() {
          float r = length(vAt);
          float drive = 0.12 + 0.8 * uPower + uPulse;
          // Light scattered in the glass of the lens: gone almost at once.
          float veil = 0.0013 / (r * r + 0.0016) + 0.045 * exp(-r / (0.26 + 0.3 * uCorona));
          float fine = 0.75 * max(fwidth(vAt.x), fwidth(vAt.y));
          float reach = 0.12 + 0.34 * uCorona + 0.15 * uPulse;
          float star = arm(vAt, vec2(1.0, 0.0), 1.5 * reach, fine) + arm(vAt, vec2(0.0, 1.0), reach, fine)
            + 0.3 * (arm(vAt, vec2(0.7071, 0.7071), 0.42 * reach, fine) + arm(vAt, vec2(-0.7071, 0.7071), 0.42 * reach, fine));
          // Driven past its limit it throws rays as well.
          float angle = atan(vAt.y, vAt.x);
          vec3 ring = vec3(cos(angle), sin(angle), 0.0);
          float streak = pow(noise(ring * 3.2 + vec3(0.0, 0.0, uTime * 0.9)), 3.0)
                       + 0.6 * pow(noise(ring * 9.0 - vec3(0.0, 0.0, uTime * 1.7)), 5.0);
          float rays = streak * exp(-r * 1.6) * uRays * 0.5;
          float fade = smoothstep(0.5, 0.3, r / uSpan);
          vec3 color = mix(uEnergy, vec3(1.0), exp(-r * 9.0) * 0.75 * clamp(uPower, 0.0, 1.0));
          gl_FragColor = vec4(color * (veil + 0.42 * star + rays) * fade * drive, 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
    })),
  );
  glare.renderOrder = 3;
  glare.frustumCulled = false;
  group.add(glare);

  // The bubble: nothing but its rim shows.
  const bubble = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1, 5),
    over(new THREE.ShaderMaterial({
      uniforms: shared,
      vertexShader: /* glsl */`
        varying vec3 vNormalV;
        varying vec3 vToEye;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vToEye = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 uEnergy;
        uniform float uHeart;
        uniform float uPulse;
        varying vec3 vNormalV;
        varying vec3 vToEye;
        void main() {
          float facing = clamp(dot(normalize(vNormalV), normalize(vToEye)), 0.0, 1.0);
          float rim = pow(1.0 - facing, 5.0);
          gl_FragColor = vec4(uEnergy * rim * (0.10 + 0.5 * uHeart + 1.2 * uPulse), 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
    })),
  );
  bubble.renderOrder = 4;
  group.add(bubble);

  // The seed. Lit from within: brightest where the eye looks deepest into it,
  // its colour at the edges, and a flash from any facet that turns to a lamp.
  const seed = new THREE.Mesh(
    seedGeometry(),
    over(new THREE.ShaderMaterial({
      uniforms: shared,
      vertexShader: /* glsl */`
        varying vec3 vNormalV;
        varying vec3 vToEye;
        varying vec3 vPlace;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vToEye = normalize(-mv.xyz);
          vPlace = position;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 uEnergy;
        uniform float uHeart;
        uniform float uPulse;
        varying vec3 vNormalV;
        varying vec3 vToEye;
        varying vec3 vPlace;
        void main() {
          vec3 n = normalize(vNormalV), eye = normalize(vToEye);
          float facing = clamp(dot(n, eye), 0.0, 1.0);
          vec3 mirrored = reflect(-eye, n);
          float flash = pow(max(dot(mirrored, vec3(0.42, 0.68, 0.60)), 0.0), 48.0)
                      + pow(max(dot(mirrored, vec3(-0.70, 0.30, 0.65)), 0.0), 48.0)
                      + 0.5 * pow(max(dot(mirrored, vec3(0.05, -0.62, 0.78)), 0.0), 24.0);
          // The fire is at its middle, and thins toward the points.
          float depth = exp(-dot(vPlace, vPlace) / ${(1.6 * SEED * SEED).toFixed(7)});
          vec3 hot = mix(uEnergy, vec3(1.0), 0.25 + 0.6 * facing * depth);
          // (Each facet takes the key lamp at its own angle, so the cut reads.)
          float lit = 0.45 + 0.85 * max(dot(n, vec3(-0.46, 0.55, 0.69)), 0.0);
          vec3 color = hot * lit * (0.30 + 0.95 * facing * facing * (0.35 + 0.65 * depth))
            + uEnergy * 0.9 * pow(1.0 - facing, 3.0) + vec3(5.0) * flash;
          gl_FragColor = vec4(color * (0.8 + 2.3 * uHeart + 3.0 * uPulse), 1.0);
        }
      `,
    })),
  );
  seed.renderOrder = 5;
  group.add(seed);

  // The point the seed burns from: small enough to be a point, bright enough
  // for the lens to bloom and streak on.
  const spark = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.008, 3),
    over(new THREE.ShaderMaterial({
      uniforms: shared,
      vertexShader: /* glsl */`
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 uEnergy;
        uniform float uHeart;
        uniform float uPulse;
        void main() {
          gl_FragColor = vec4(mix(uEnergy, vec3(1.0), 0.7) * (8.0 + 70.0 * uHeart + 40.0 * uPulse), 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
    })),
  );
  spark.renderOrder = 6;
  group.add(spark);

  // The rings. Each is the line where a plane through the core meets a sphere
  // about it, found for every point of a card that faces the eye: a hairline
  // at any distance, with nothing to shimmer.
  const orbits = {
    uSpan: { value: 2 * (OPEN + 0.08) },
    uRingAxis: { value: RINGS.map(() => new THREE.Vector3(0, 1, 0)) },
    uRingArm: { value: RINGS.map(() => new THREE.Vector3(1, 0, 0)) },
    uRingSize: { value: RINGS.map(() => 0) },
    uRingAt: { value: RINGS.map(() => 0) },
  };
  const rings = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    over(new THREE.ShaderMaterial({
      uniforms: { ...shared, ...orbits },
      vertexShader: /* glsl */`
        ${CARD}
        uniform vec3 uRingAxis[${RINGS.length}];
        uniform vec3 uRingArm[${RINGS.length}];
        varying vec3 vAxis[${RINGS.length}];
        varying vec3 vArm[${RINGS.length}];
        void main() {
          ${CARD_PLACE}
          for (int i = 0; i < ${RINGS.length}; i++) {
            vAxis[i] = mat3(modelViewMatrix) * uRingAxis[i];
            vArm[i] = mat3(modelViewMatrix) * uRingArm[i];
          }
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 uEnergy;
        uniform float uPower;
        uniform float uPulse;
        uniform float uRingSize[${RINGS.length}];
        uniform float uRingAt[${RINGS.length}];
        varying vec2 vAt;
        varying vec3 vView;
        varying vec3 vCentre;
        varying vec3 vAxis[${RINGS.length}];
        varying vec3 vArm[${RINGS.length}];
        void main() {
          vec3 ray = normalize(vView);
          // The point of this line of sight nearest the core, from the core.
          vec3 nearest = ray * dot(vCentre, ray) - vCentre;
          float miss = dot(nearest, nearest);
          // How much of the scene one dot of the picture covers, out here.
          float dot1 = max(fwidth(vAt.x), fwidth(vAt.y));
          vec3 light = vec3(0.0);
          for (int i = 0; i < ${RINGS.length}; i++) {
            vec3 axis = normalize(vAxis[i]), arm = normalize(vArm[i]);
            float size = uRingSize[i];
            // The line of sight enters the ring's sphere and leaves it (or
            // only passes by). At each of those places: the point of the ring
            // nearest, and how far that point is from the line of sight.
            float span = sqrt(max(size * size - miss, 0.0));
            for (int pass = 0; pass < 2; pass++) {
              vec3 here = nearest + ray * (pass == 0 ? -span : span);
              vec3 level = here - axis * dot(here, axis);
              vec3 on = size * level / max(length(level), 1e-6);
              vec3 gap = on - nearest;
              float dots = length(gap - ray * dot(gap, ray)) / dot1;
              float line = exp(-dots * dots / 0.7) + 0.10 * exp(-dots / 5.0);
              // The spark that runs round it, and the light it leaves behind.
              float angle = atan(dot(on, cross(axis, arm)), dot(on, arm));
              float back = mod(uRingAt[i] - angle, 6.2831853);
              float spark = exp(-back / 1.1) + 2.5 * exp(-pow(min(back, 6.2831853 - back) / 0.09, 2.0));
              // (The half behind the core is the fainter.)
              light += mix(uEnergy, vec3(1.0), 0.2 + 0.25 * min(spark, 1.0)) * line * (pass == 0 ? 1.0 : 0.4)
                * (0.16 + 0.75 * spark) * step(1e-4, size);
            }
          }
          gl_FragColor = vec4(light * (0.5 + 1.6 * uPower + 1.5 * uPulse), 1.0);
        }
      `,
      blending: THREE.AdditiveBlending,
    })),
  );
  rings.renderOrder = 7;
  rings.frustumCulled = false;
  group.add(rings);

  // The core is a real light: it falls on the plates and the wall, and throws
  // the plates' shadows outward.
  // (Falloff is gentler than inverse-square, as if the source were larger.)
  const light = new THREE.PointLight(0xffffff, 0, 0, 1.25);
  light.castShadow = true;
  light.shadow.mapSize.set(512, 512);
  light.shadow.camera.near = 0.45;
  light.shadow.camera.far = 14;
  light.shadow.radius = 6;
  light.shadow.bias = -0.002;
  light.shadow.intensity = 0.42;
  group.add(light);

  const far = SHELL.point * SEED;       // the seed's farthest point from its middle
  const state = { reach: 0.05, grown: 0.6, clock: 0, at: RINGS.map((_, i) => i * 2.1), size: RINGS.map(() => 0), seed: 0 };
  return {
    group,
    light,
    state,
    update(dt, params, energyColor, level, motion) {
      light.color.copy(energyColor);
      light.intensity = level;
      // How far it is from the core to the nearest plate.
      const room = Math.max(0.02, (Number.isFinite(motion?.clear) ? motion.clear : 0.11) - KEEP);
      const still = Boolean(motion?.reducedMotion);
      const pace = (still ? 0.12 : 1) * (0.3 + 0.55 * params.flow);
      const ease = 1 - Math.exp(-dt / 0.4);
      const pulse = shared.uPulse.value;
      state.clock += dt * pace;
      // They open out slowly, and give way at once.
      state.reach = Math.min(state.reach + (OPEN - state.reach) * ease, room);
      const shake = still ? 0 : shared.uAgitation.value;
      RINGS.forEach((ring, i) => {
        const tilt = ring.tilt + 0.22 * shake * Math.sin(state.clock * (5.3 + 1.9 * i) + 1.7 * i);
        const turn = ring.turn * state.clock + 2.1 * i;
        orbits.uRingAxis.value[i].set(Math.sin(tilt) * Math.cos(turn), Math.cos(tilt), Math.sin(tilt) * Math.sin(turn));
        orbits.uRingArm.value[i].set(-Math.sin(turn), 0, Math.cos(turn));
        state.at[i] += ring.run * dt * (still ? 0.12 : 1) * (0.45 + 0.9 * params.flow);
        orbits.uRingAt.value[i] = state.at[i] % (Math.PI * 2);
        state.size[i] = Math.min(state.reach * ring.size * (1 + 0.05 * pulse), room);
        orbits.uRingSize.value[i] = state.size[i];
      });
      bubble.scale.setScalar(0.93 * state.size[0]);
      // The seed, too, is as large as its room: it swells with every beat,
      // and never past what the plates leave it.
      state.grown = Math.min(state.grown + (1.7 - state.grown) * ease, 0.86 * state.reach / far);
      state.seed = Math.min(state.grown * (1 + 0.14 * pulse + 0.05 * shake * Math.sin(state.clock * 31)), room / far);
      seed.scale.setScalar(state.seed);
      seed.rotation.set(0.10 * Math.cos(state.clock * 0.47), -0.9 * state.clock, 0.12 * Math.sin(state.clock * 0.6));
      spark.scale.setScalar(Math.min(1.4, state.seed));
    },
  };
}
