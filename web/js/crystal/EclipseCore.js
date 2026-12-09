import * as THREE from "../../vendor/three.module.min.js";
import { spiritMedium } from "./CoreFlux.js";

export const inclusionCenter = new THREE.Vector3(0, 0.03, 0);
const halfExtent = new THREE.Vector3(0.268, 0.397, 0.180);

function createSpiritVolume(uniforms) {
  const material = new THREE.ShaderMaterial({
    uniforms,
    depthWrite: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      varying vec3 vEye, vRay;
      void main() {
        vEye = (inverse(modelMatrix)*vec4(cameraPosition,1.0)).xyz;
        vRay = position-vEye;
        gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uBound;
      uniform mat4 modelViewMatrix, projectionMatrix;
      varying vec3 vEye, vRay;
      ${spiritMedium}
      void main() {
        vec3 ray = normalize(vRay);
        vec3 safeRay = mix(vec3(0.000001),ray,greaterThan(abs(ray),vec3(0.000001)));
        vec3 slabA = (-uBound-vEye)/safeRay;
        vec3 slabB = ( uBound-vEye)/safeRay;
        vec3 nearT = min(slabA,slabB), farT = max(slabA,slabB);
        float entry = max(max(nearT.x,nearT.y),max(nearT.z,0.0));
        float exitT = min(min(farT.x,farT.y),farT.z);
        if (exitT<=entry) discard;

        const int steps = 40;
        float stepSize = (exitT-entry)/float(steps);
        float transmittance = 1.0;
        float frontT = -1.0;
        vec3 light = vec3(0.0);
        for (int i=0;i<steps;i++) {
          float t = entry+(float(i)+0.5)*stepSize;
          vec4 medium = spiritMedium(vEye+t*ray);
          float opacity = 1.0-exp(-medium.a*stepSize);
          light += transmittance*opacity*medium.rgb;
          transmittance *= 1.0-opacity;
          if (frontT<0.0 && transmittance<0.984) frontT=t;
          if (transmittance<0.012) break;
        }
        if (frontT<0.0) discard;
        // Depth belongs to the first appreciable optical thickness, rather
        // than to an invisible side of the supporting box.
        vec4 cameraPoint = modelViewMatrix*vec4(vEye+frontT*ray,1.0);
        vec4 clip = projectionMatrix*cameraPoint;
        gl_FragDepth = 0.5+0.5*clip.z/clip.w;
        gl_FragColor = vec4(light,1.0-transmittance);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2*halfExtent.x,2*halfExtent.y,2*halfExtent.z),material);
  mesh.name = "Suspended guardian medium";
  // Include the premultiplied volume when Three.js builds the opaque input
  // to its transmission render target, after the dark studio backdrop.
  mesh.renderOrder = 3;
  return mesh;
}

export function createEclipseCore() {
  const group = new THREE.Group();
  group.name = "Guardian apparition";
  group.position.copy(inclusionCenter);
  const uniforms = {
    uClock: { value: 0 }, uSurge: { value: 0 }, uFailure: { value: 0 },
    uPurity: { value: 0 }, uPulse: { value: 0 }, uBound: { value: halfExtent },
  };
  group.add(createSpiritVolume(uniforms));
  const amber = new THREE.Color(0xffcd91);
  const ember = new THREE.Color(0xffab72);
  const mint = new THREE.Color(0xc5f3e0);
  const emitter = new THREE.PointLight(amber,0.25,2.45,2);
  emitter.position.set(0.028,0.092,0.045);
  group.add(emitter);
  function update(time, dt, explodeAmount, pulse, alertMix = 0, pose = {}) {
    const { surge = 0, failure = 0, purity = 0 } = pose;
    uniforms.uClock.value = time;
    uniforms.uSurge.value = surge;
    uniforms.uFailure.value = failure;
    uniforms.uPurity.value = purity;
    uniforms.uPulse.value = pulse;
    emitter.color.copy(amber).lerp(ember,surge).lerp(mint,purity);
    emitter.intensity = (0.25 + 0.47*surge + 0.21*failure + 0.13*purity) * (1.0+0.15*pulse);
  }
  return { group, update, uniforms };
}
