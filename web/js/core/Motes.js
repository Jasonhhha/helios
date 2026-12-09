import * as THREE from "../../vendor/three.module.min.js";

// Dust in the air of the set, and sparks. Motion is a pure function of time
// and a per-point seed, so nothing is simulated. Dust is only visible where
// the core's light reaches it, and anything away from the focal plane opens
// into a soft disc, the way it would through a real lens.
export function createMotes(shared, count = 420) {
  const seeds = new Float32Array(count * 4);
  const positions = new Float32Array(count * 3);
  let s = 12345;
  const random = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < count * 4; i++) seeds[i] = random();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));

  const points = new THREE.Points(geometry, new THREE.ShaderMaterial({
    uniforms: {
      ...shared, uPixelRatio: { value: 1 }, uFocus: { value: 10 },
      uRisePhase: { value: 0 }, uSwirlPhase: { value: 0 }, uEjectPhase: { value: 0 },
    },
    vertexShader: /* glsl */`
      attribute vec4 aSeed;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uFocus;
      uniform float uRisePhase;
      uniform float uSwirlPhase;
      uniform float uEjectPhase;
      uniform float uEject;
      uniform float uMotes;
      uniform float uPower;
      uniform float uFormMix;
      varying float vLight;
      varying float vHot;
      varying float vBokeh;
      void main() {
        vec3 p;
        float light;
        float thrown = step(aSeed.w, uEject * 0.6);
        if (thrown > 0.5) {
          // Sparks leaving the core, slowing and sinking as they cool.
          float life = fract(aSeed.x * 13.0 + uEjectPhase * (0.35 + 0.65 * aSeed.y));
          float theta = aSeed.y * 6.2831853;
          float z = aSeed.z * 2.0 - 1.0;
          vec3 dir = vec3(sqrt(1.0 - z * z) * cos(theta), sqrt(1.0 - z * z) * sin(theta), z);
          float travel = 1.0 - (1.0 - life) * (1.0 - life);
          p = dir * (0.24 + travel * (1.6 + 2.4 * aSeed.x));
          p.y -= life * life * 0.7;
          light = (1.0 - life) * (1.0 - life) * 3.0;
          vHot = 1.0 - life;
        } else {
          // Dust hanging in a loose column, widening out to the rune ring.
          float height = 5.4;
          float y = mod(aSeed.y * height + uRisePhase * (0.4 + aSeed.z), height) - height * 0.5;
          float radius = mix(0.9 + 1.9 * aSeed.x, 1.1 + 2.8 * aSeed.x, uFormMix);
          float angle = aSeed.w * 43.0 + uSwirlPhase * (0.35 + aSeed.z) + y * 0.4;
          p = vec3(radius * cos(angle), y, radius * sin(angle) * 1.3);
          float ends = smoothstep(height * 0.5, height * 0.5 - 0.9, abs(y));
          float present = step(aSeed.x * 0.999, 0.3 + 0.7 * uMotes);
          // Lit by the core, with a trace from the room lights.
          float lit = 0.05 + 0.9 * uPower / (0.35 + dot(p, p));
          light = ends * present * lit;
          vHot = 0.0;
        }
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        float depth = max(-mv.z, 0.5);
        float base = 1.3 + 1.7 * aSeed.z * aSeed.z + 1.3 * thrown;
        float blur = 11.0 * abs(depth - uFocus) / depth;
        float size = (base + blur) * uPixelRatio * 9.0 / depth;
        // The same light spread over a larger disc.
        vLight = light * min(1.0, (base * base) / ((base + blur) * (base + blur)) * 3.0);
        vBokeh = clamp(blur / 6.0, 0.0, 1.0);
        gl_PointSize = size;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uEnergy;
      varying float vLight;
      varying float vHot;
      varying float vBokeh;
      void main() {
        vec2 c = gl_PointCoord * 2.0 - 1.0;
        float d = dot(c, c);
        if (d > 1.0) discard;
        float sharp = exp(-d * 3.5);
        float disc = smoothstep(1.0, 0.82, d) * (0.55 + 0.45 * d);
        vec3 color = mix(mix(vec3(0.85, 0.9, 1.0), uEnergy, 0.7), vec3(1.0), 0.6 * vHot);
        gl_FragColor = vec4(color * mix(sharp, disc, vBokeh) * vLight, 1.0);
      }
    `,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  }));
  points.frustumCulled = false;
  return {
    points,
    update(dt, params, pixelRatio, focus) {
      const u = points.material.uniforms;
      u.uPixelRatio.value = pixelRatio;
      u.uFocus.value = focus;
      u.uRisePhase.value += params.rise * dt;
      u.uSwirlPhase.value += params.swirl * dt;
      u.uEjectPhase.value += (0.5 + 1.2 * params.eject) * dt;
    },
  };
}
