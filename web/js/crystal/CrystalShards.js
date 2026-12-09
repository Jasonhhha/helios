import * as THREE from "../../vendor/three.module.min.js";
import { createVeilTexture, veilOptics } from "./MineralVeil.js";
import { createOpposingFacetField, opposingFacetOptics } from "./OpposingFacets.js";
import { makeGrowthFabric } from "./GrowthFabric.js";
import { createCleavageChips } from "./CleavageChips.js";
import { buildSpecimenCuts } from "./SpecimenCuts.js";
import { spiritMedium } from "./CoreFlux.js";
import { inclusionCenter } from "./EclipseCore.js";

// Cloudy inclusions follow folded growth zones inside the stone. Bake the
// density once so all shards sample the same volume when they are seated.
function mineralDensity() {
  const size = 80;
  const data = new Uint8Array(size ** 3);
  const hash = (x, y, z) => {
    let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 15)) >>> 0) / 4294967295;
  };
  const blend = (a, b, f) => a + (b - a) * f;
  function noise(x, y, z) {
    const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z);
    const smooth = f => f * f * (3 - 2 * f);
    const u = smooth(x - a), v = smooth(y - b), w = smooth(z - c);
    const row = (iy, iz) => blend(hash(a, iy, iz), hash(a + 1, iy, iz), u);
    return blend(blend(row(b,c),row(b+1,c),v), blend(row(b,c+1),row(b+1,c+1),v), w);
  }
  for (let iz = 0; iz < size; iz++) {
    for (let iy = 0; iy < size; iy++) {
      for (let ix = 0; ix < size; ix++) {
        const x = (ix / (size - 1) - 0.5) * 3.2;
        const y = (iy / (size - 1) - 0.5) * 3.2;
        const z = (iz / (size - 1) - 0.5) * 3.2;
        const fold = noise(x * 2.8 + 1, y * 2.0, z * 2.7);
        const clouds = noise(x * 3.1 - 3, y * 4.0, z * 3.3 + 2);
        const fine = noise(x * 11, y * 16, z * 14);
        const beds = Math.sin((y + x * 0.54 - z * 0.34 + fold * 0.17 + fine * 0.016) * 8.7);
        const wisps = Math.exp(-beds * beds * 28) * THREE.MathUtils.smoothstep(clouds, 0.26, 0.75);
        data[ix + size * (iy + size * iz)] = Math.round(255 *
          (0.56 * wisps * (0.4 + 0.6 * fine) + 0.25 * clouds ** 3));
      }
    }
  }
  const texture = new THREE.Data3DTexture(data, size, size, size);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const studioProjection = /* glsl */ `
  varying vec3 vStudioPosition;
  vec3 studioDirection(vec3 origin, vec3 ray) {
    vec3 box = vec3(4.6, 4.2, 4.4);
    vec3 t = (box - sign(ray) * origin) / max(abs(ray), vec3(0.00001));
    return normalize(origin + ray * min(t.x, min(t.y, t.z)));
  }
`;

// Trace the ray to the next polished surface of the cut stone. Each supporting
// plane is in shard-local space so the optical path follows the tumbling wedge.
const opticalFunctions = /* glsl */ `
  uniform vec4 cutPlanes[CUT_COUNT];
  uniform vec3 coreCenter, homeOffset;
  uniform vec4 effectState; // surge, purity, wash progress, failure pulse
  uniform float stressFront, grainSeed, faultGain;
  uniform sampler2D growthFabric;
  uniform vec3 growthAxis, beddingAxis;
  uniform vec4 habit; // min axial position, axial length, cross radius, root fraction
  uniform vec4 washAxis;
  uniform highp sampler3D inclusions;
  varying vec3 vCutPosition;

  // Use crystallographic coordinates for structures that must remain embedded
  // when a crystal is rotated or separated from its neighbors.
  vec3 lattice(vec3 p) {
    vec3 side = cross(growthAxis, beddingAxis);
    return vec3(dot(p, beddingAxis) / habit.z,
                (dot(p, growthAxis) - habit.x) / habit.y,
                dot(p, side) / habit.z);
  }

  float cloudAt(vec3 p) {
    return texture(inclusions, clamp((p + homeOffset) / 3.6 + 0.5, 0.0, 1.0)).r;
  }

  // A family of nested, faceted growth zones. The thicker interval is the
  // pigment laid down while that face was growing; the thin edge scatters.
  vec2 growthZones(vec3 h) {
    float flank = max(abs(h.x), max(abs(h.x * 0.5 + h.z * 0.866), abs(h.x * 0.5 - h.z * 0.866)));
    vec2 fabric = texture(growthFabric, vec2(h.x * 0.22 + grainSeed, h.y * 1.4 + 0.29 * h.z)).rg;
    float layer = h.y + (0.17 + grainSeed * 0.15) * flank + 0.022 * fabric.x;
    float band = fract(layer * (2.6 + grainSeed * 1.95) + grainSeed);
    float thickness = smoothstep(0.02, 0.15, band) * (1.0 - smoothstep(0.19, 0.41, band));
    float edge = 1.0 - smoothstep(0.006, 0.022 + fwidth(layer), abs(band - 0.20));
    float mask = smoothstep(0.32, 0.73, fabric.x);
    return vec2(thickness * mask, edge * mask * 0.45);
  }

  vec3 buriedFabric(vec3 light, vec3 entry, vec3 ray, float path, float layer, float cool) {
    vec3 third = cross(growthAxis, beddingAxis);
    vec3 plane = normalize(third + beddingAxis * (layer * 0.93 - 0.42) + growthAxis * 0.095);
    float incidence = dot(ray,plane);
    if (abs(incidence) < 0.001) return light;
    float t = (habit.z * mix(-0.20, 0.34, layer) - dot(entry, plane)) / incidence;
    if (t < 0.0 || t > path) return light;
    vec3 h = lattice(entry + t * ray);
    vec2 uv = vec2(h.x * habit.z * 1.22 + grainSeed * 1.71 + 0.41 * layer,
                   h.y * habit.y * 0.83 + 0.2 * h.z + grainSeed * 2.59 + 0.73 * layer);
    vec4 fabric = texture(growthFabric, uv);
    float shadow = smoothstep(0.52, 0.72, fabric.r) * (0.42 + 0.46 * (1.0 - h.y));
    vec3 mineral = mix(vec3(0.022, 0.013, 0.008), vec3(0.066, 0.072, 0.067), cool);
    light = mix(light, mineral, shadow * (0.27 - cool * 0.16));
    float incidenceLight = abs(dot(plane, normalize(vec3(-0.43,0.79,0.51))));
    vec3 reflected = mix(vec3(0.70,0.52,0.30), vec3(0.73,0.86,0.79), cool);
    vec3 glints = reflected * (0.32 + 1.36 * incidenceLight);
    light += glints * fabric.b * (0.05 + 0.19 * h.y);
    light = mix(light, mix(vec3(.20,.085,.016), glints, incidenceLight * 0.58), 0.29 * fabric.a);
    return light + reflected * fabric.g * 0.014;
  }

  // Ray/cleavage-plane intersection. The exposed trace has steps and one
  // secondary branch that arrests before reaching the edge of its host.
  float stressCleavage(vec3 entry, vec3 ray, float path, float sheet) {
    vec3 side = cross(growthAxis, beddingAxis);
    vec3 plane = normalize(side + beddingAxis * mix(0.24, -0.47, sheet) - growthAxis * 0.055);
    float incidence = dot(plane, ray);
    if (abs(incidence) < 0.0002) return 0.0;
    float t = (habit.z * mix(0.26, -0.22, sheet) - dot(entry, plane)) / incidence;
    if (t <= 0.0 || t >= path) return 0.0;
    vec3 point = entry + ray * t;
    vec3 h = lattice(point);
    float y = h.y;
    float trunk = -0.40 + grainSeed * 0.32 + y * 0.87
                - 1.53 * clamp(y - 0.26, 0.0, 0.12)
                - 1.88 * clamp(y - 0.55, 0.0, 0.15)
                + 0.8 * max(0.0, y - 0.76);
    trunk += sheet * (0.25 - 0.62 * y);
    vec2 fabricUV = vec2(h.x * 0.26 + grainSeed + sheet, y * 2.1 + grainSeed);
    vec2 fabric = texture(growthFabric, fabricUV).rg;
    trunk += 0.017 * (fabric.x - 0.5);
    float width = 0.0025 + 0.007 * (1.0 - y);
    float branch = trunk + 1.85 * (y - 0.49) - 2.55 * max(0.0, y - 0.68);
    float dx = abs(h.x - trunk);
    float antialias = min(0.04, 0.6 * fwidth(h.x - trunk));
    float line = 1.0 - smoothstep(width, width + antialias + 0.008, dx);
    line += 0.55 * (1.0 - smoothstep(0.005, antialias + 0.014, abs(h.x - branch)))
          * smoothstep(0.49, 0.52, y) * (1.0 - smoothstep(0.70, 0.76, y));
    float halo = exp(-22.0 * dx) * 0.18;
    float termination = smoothstep(0.015, 0.16, y) * (1.0 - smoothstep(0.71 + 0.18 * grainSeed, 0.94, y));
    float activeBed = 0.14 + 0.86 * smoothstep(0.30, 0.67, fabric.x);
    float height = (distance((modelMatrix * vec4(point, 1.0)).xyz, coreCenter) - 0.425) / 1.14;
    float passed = 1.0 - smoothstep(stressFront - 0.035, stressFront + 0.055, height);
    float crest = exp(-12.0 * abs(height - stressFront));
    return (line + halo) * activeBed * termination * passed * (0.20 + 1.15 * effectState.w + 1.7 * crest) * (1.0 - sheet * 0.79);
  }

  vec3 studioRadiance(vec3 origin, vec3 direction, float rough) {
    #ifdef ENVMAP_TYPE_CUBE_UV
      return textureCubeUV(envMap, envMapRotation * studioDirection(origin, direction), rough + 0.035).rgb * envMapIntensity;
    #else
      return vec3(0.0);
    #endif
  }

  uniform mat4 worldToSpirit;
  uniform vec3 uBound;

  // A tight slab intersection bounds the density samples to the chamber.
  bool spiritInterval(vec3 origin, vec3 ray, out float enter, out float exit) {
    vec3 safe = max(abs(ray), vec3(0.00001)) * mix(vec3(-1.0), vec3(1.0), step(0.0, ray));
    vec3 a = (-uBound - origin) / safe;
    vec3 b = (uBound - origin) / safe;
    vec3 near = min(a, b), far = max(a, b);
    enter = max(0.0, max(near.x, max(near.y, near.z)));
    exit = min(far.x, min(far.y, far.z));
    return exit > enter;
  }

  vec4 spiritAlong(vec3 origin, vec3 direction, float maxDistance) {
    vec3 from = (worldToSpirit * vec4(origin, 1.)).xyz;
    vec3 ray = mat3(worldToSpirit) * direction;
    float enter, exit;
    if (!spiritInterval(from, ray, enter, exit)) return vec4(0.);
    exit = min(exit, maxDistance);
    if (exit <= enter) return vec4(0.);
    const int sampleCount = 12;
    float ds = (exit - enter) / float(sampleCount);
    vec3 p = from + ray * (enter + 0.5 * ds);
    float throughLight = 1.0;
    vec3 light = vec3(0.);
    for (int i = 0; i < sampleCount; ++i) {
      vec4 medium = spiritMedium(p);
      float absorbed = 1.0 - exp(-medium.a * ds);
      light += throughLight * absorbed * medium.rgb;
      throughLight *= 1.0 - absorbed;
      p += ray * ds;
      if (throughLight < 0.008) break;
    }
    return vec4(light, 1.0 - throughLight);
  }

  vec2 screenUv(vec3 p) {
    vec4 clip = projectionMatrix * viewMatrix * vec4(p, 1.);
    return 0.5 * (clip.xy / clip.w + 1.);
  }

  vec3 backdropRadiance(vec3 origin, vec3 direction, float rough) {
    vec3 studio = studioRadiance(origin, direction, rough);
    float towardBackdrop = -direction.z;
    if (towardBackdrop < 0.12) return studio;
    vec3 target = origin + direction * max(0.0, (origin.z + 6.3) / towardBackdrop);
    vec2 uv = screenUv(target);
    float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    // Replace the part of the opaque capture occupied by the spirit. Its
    // image is calculated by tracing the real refracted ray through the mist.
    vec3 cameraInChamber = (worldToSpirit * vec4(cameraPosition, 1.)).xyz;
    vec3 towardTarget = mat3(worldToSpirit) * normalize(target - cameraPosition);
    float enter, exit;
    if (spiritInterval(cameraInChamber, towardTarget, enter, exit)) {
      return mix(vec3(0.015, 0.014, 0.019), studio, 0.16);
    }
    float valid = smoothstep(0.0, 0.035, edge) * smoothstep(0.14, 0.68, towardBackdrop);
    vec3 screen = textureLod(transmissionSamplerMap, clamp(uv, 0.0, 1.0), 0.8).rgb;
    return mix(studio, screen, valid);
  }

  vec3 distantRadiance(vec3 origin, vec3 direction, float rough) {
    vec4 mist = spiritAlong(origin, direction, 100.);
    return mist.rgb + (1.0 - mist.a) * backdropRadiance(origin, direction, rough);
  }

  float nextSurface(vec3 origin, vec3 direction, out vec3 hitNormal) {
    float distanceToExit = 100.0;
    hitNormal = -direction;
    for (int i = 0; i < CUT_COUNT; i++) {
      vec4 plane = cutPlanes[i];
      float incidence = dot(direction, plane.xyz);
      if (incidence > 0.0001) {
        float distanceToPlane = -(dot(origin, plane.xyz) + plane.w) / incidence;
        if (distanceToPlane > 0.00005 && distanceToPlane < distanceToExit) {
          distanceToExit = distanceToPlane;
          hitNormal = plane.xyz;
        }
      }
    }
    return distanceToExit;
  }

  // Integrate the light sheet along the first refracted segment. Its image
  // changes thickness with the optical path through each moving cut.
  float washExposure(float start, float end, float front) {
    const float width = 0.115;
    float lo = min(start, end);
    float hi = max(start, end);
    if (hi - lo < 0.001) return 1.0 - smoothstep(0.0, width, abs(front - lo));
    // Integral of a triangular irradiance profile, with unit height.
    vec3 a = max(vec3(0.0), hi - front + vec3(width, 0.0, -width));
    vec3 b = max(vec3(0.0), lo - front + vec3(width, 0.0, -width));
    return clamp(dot(a * a - b * b, vec3(1.0, -2.0, 1.0)) / (2.0 * width * (hi - lo)), 0.0, 1.0);
  }
`;

const opticalTransmission = /* glsl */ `
  material.transmission = transmission;
  material.transmissionAlpha = 1.0;
  vec3 n = inverseTransformDirection(normal, viewMatrix);
  vec3 v = normalize(cameraPosition - vWorldPosition);
  vec3 ray = refract(-v, n, 1.0 / ior);
  mat3 shardBasis = mat3(modelMatrix);
  vec3 localRay = normalize(ray * shardBasis);
  vec3 entry = vCutPosition;
  vec3 localExit = entry;
  vec3 entryDirection = localRay;
  float firstLength = 0.0;
  float pathLength = 0.0;
  bool escaped = false;
  bool straightPath = false;
  vec3 finalWall = vec3(0.);
  for (int bounce = 0; bounce < 3; bounce++) {
    vec3 exitNormal;
    float stepLength = nextSurface(localExit - localRay * 0.00001, localRay, exitNormal);
    if (stepLength > 10.0) break;
    if (bounce == 0) firstLength = stepLength;
    pathLength += stepLength;
    localExit += localRay * stepLength;
    vec3 outgoing = refract(localRay, -exitNormal, ior);
    if (dot(outgoing, outgoing) > 0.0) {
      localRay = outgoing;
      finalWall = exitNormal;
      straightPath = bounce == 0;
      escaped = true;
      break;
    }
    localRay = reflect(localRay, exitNormal);
    localExit += localRay * 0.00015;
  }
  vec3 exitWorld = (modelMatrix * vec4(localExit, 1.0)).xyz;
  vec3 lightDir = normalize(shardBasis * localRay);
  vec3 firstExit = entry + entryDirection * firstLength;
  float startHeight = dot(washAxis, vec4(vWorldPosition, 1.0));
  float endHeight = dot(washAxis, modelMatrix * vec4(firstExit, 1.0));
  float front = mix(-1.65, 1.95, effectState.z);
  float clearFraction = effectState.y * (1.0 - smoothstep(front - 0.07, front + 0.07, 0.5 * (startHeight + endHeight)));
  vec3 point = mix(entry, firstExit, 0.46);
  vec3 h = lattice(point);
  vec2 zones = growthZones(h);
  float dusty = (cloudAt(mix(entry, firstExit, 0.18)) + 2.0 * cloudAt(point) +
                 cloudAt(mix(entry, firstExit, 0.82))) * 0.25;
  float crown = 0.18 + 0.68 * smoothstep(0.10, 0.91, h.y) - 0.09 * habit.w;
  float body = 1.0 - crown;
  vec3 bodyColor = mix(vec3(0.14, 0.13, 0.14), attenuationColor, 0.10 + crown * 0.90);
  vec3 filterColor = mix(bodyColor, vec3(0.73, 0.90, 0.87), clearFraction * (1.0 - 0.65 * habit.w));
  vec3 behind = backdropRadiance(exitWorld, lightDir, material.roughness);
  if (straightPath) {
    // Visible quartz dispersion. Refract each side of the spectrum at both
    // interfaces, so two parallel faces give parallel emergent rays.
    vec3 incident = normalize((-v) * shardBasis);
    vec3 cutNormal = normalize(n * shardBasis);
    vec3 red = refract(refract(incident, cutNormal, 1. / (ior - 0.003)),
                       -finalWall, ior - 0.003);
    vec3 blue = refract(refract(incident, cutNormal, 1. / (ior + 0.005)),
                        -finalWall, ior + 0.005);
    if (dot(red, red) > 0.5 && dot(blue, blue) > 0.5) {
      behind.r = backdropRadiance(exitWorld, normalize(shardBasis * red), material.roughness).r;
      behind.b = backdropRadiance(exitWorld, normalize(shardBasis * blue), material.roughness).b;
    }
  }
  if (escaped) {
    behind = opposingRadiance(exitWorld + 0.00012 * lightDir, lightDir, behind,
                              ior, roughness, filterColor, attenuationDistance);
  }
  vec3 absorption = volumeAttenuation(pathLength * (0.77 + zones.x * 0.36 + body * 0.75),
                                       filterColor, attenuationDistance);
  vec3 fresnel = EnvironmentBRDF(n, v, material.specularColor, material.specularF90, material.roughness);
  vec3 toCore = coreCenter - 0.5 * (vWorldPosition + exitWorld);
  vec3 internalLight = mix(mix(vec3(0.13, 0.145, 0.215), vec3(0.40, 0.13, 0.03), effectState.x),
                           vec3(0.13, 0.41, 0.34), clearFraction);
  vec3 scatterLight = totalDiffuse * 0.20 + internalLight / (0.45 + dot(toCore, toCore));
  // Clouding catches the scrim in the deep cuts and thins at the polished arrises.
  vec3 fill = mix(vec3(0.12, 0.12, 0.14), vec3(0.47, 0.45, 0.43), crown);
  fill = mix(fill, vec3(0.56, 0.90, 0.77), clearFraction);
  // The longer return path in the pavilion absorbs more of that same light.
  float tip = smoothstep(0.62, 1.0, h.y) * (1.0 - habit.w);
  fill += mix(vec3(0.38,0.37,0.35),vec3(0.57,0.78,0.70),clearFraction) * tip;
  float milk = 0.07 + 0.10 * tip + 0.80 * dusty + 0.18 * zones.x + 0.13 * zones.y;
  float scattered = 1.0 - exp(-firstLength * milk * mix(1.0, 0.55, clearFraction));
  vec3 transmitted = mix(behind * absorption * (escaped ? 1.0 : 0.24),
                         scatterLight + fill * (0.34 + 0.66 * crown), scattered);
  transmitted = buriedFabric(transmitted, entry, entryDirection, firstLength, 0.0, clearFraction);
  transmitted = buriedFabric(transmitted, entry, entryDirection, firstLength, 1.0, clearFraction);
  if (effectState.x * faultGain > 0.001) {
    float cleavage = stressCleavage(entry, entryDirection, firstLength, 0.0)
                   + stressCleavage(entry, entryDirection, firstLength, 1.0);
    vec3 heat = mix(vec3(1.12, 0.31, 0.095), vec3(2.90, 1.19, 0.40), effectState.w);
    transmitted += heat * effectState.x * cleavage * faultGain;
    float height = (distance((modelMatrix * vec4(point, 1.0)).xyz, coreCenter) - 0.425) / 1.14;
    float compression = exp(-8.0 * abs(height - stressFront));
    transmitted += vec3(1.15, 0.41, 0.060) * effectState.x * compression * (dusty + 0.10 * zones.x)
                  * (1.0 - exp(-firstLength * 4.0));
  }
  if (effectState.y > 0.001 && effectState.z < 0.999) {
    float sheet = washExposure(startHeight, endHeight, front);
    float depth = 1.0 - exp(-firstLength * 5.0);
    transmitted += vec3(0.54, 1.48, 1.27) * sheet * depth * (0.28 + 4.0 * dusty) * effectState.y;
  }
  transmitted = sampleVeil(transmitted, entry, entryDirection, firstLength, shardBasis, scatterLight) * (1.0 - fresnel);
  // Clouded growth ends and the lower keystones pass less light.
  float crystalTrans = transmission * mix(0.88, 1.0, crown) * (1.0 - 0.045 * habit.w);
  totalDiffuse = mix(totalDiffuse, transmitted, crystalTrans);
  vec3 specRay = reflect(-v, n);
  vec4 reflectedMist = spiritAlong(vWorldPosition + 0.0002 * n, specRay, 100.);
  totalSpecular += reflectedMist.rgb * fresnel;
`;

function setCutOptics(shard, coreCenter, density, field, veilMap, washAxis, fabric, worldToSpirit, coreUniforms) {
  const { mesh: { material }, cutPlanes: planes, homePos: center, index: stoneIndex } = shard;
  material.defines = { ...material.defines, CUT_COUNT: field.faceCount, STONE_COUNT: field.bounds.length };
  const faultDirection = new THREE.Vector3(-0.44, 0.89, -0.12).normalize();
  const opticalPlanes = planes.slice();
  while (opticalPlanes.length < field.faceCount) opticalPlanes.push(new THREE.Vector4(0, 0, 0, -1));
  shard.stressFront = { value: -0.2 };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, coreUniforms);
    shader.uniforms.worldToSpirit = { value: worldToSpirit };
    shader.uniforms.cutPlanes = { value: opticalPlanes };
    shader.uniforms.stressFront = shard.stressFront;
    shader.uniforms.habit = { value: shard.habit };
    shader.uniforms.growthAxis = { value: shard.growthAxis };
    shader.uniforms.beddingAxis = { value: shard.beddingAxis };
    shader.uniforms.growthFabric = { value: fabric };
    // The leading shoot bears the primary fracture. Other grains share
    // its load according to their alignment with that cleavage family.
    const orientation = Math.max(0, shard.growthAxis.dot(faultDirection));
    const gain = shard.role === "spear" ? 1 : 0.05 + 0.58 * orientation ** 7;
    shader.uniforms.faultGain = { value: shard.role === "root" ? 0 : gain };
    shader.uniforms.grainSeed = { value: ((stoneIndex * 0.618034 + 0.29) % 1) };
    shader.uniforms.coreCenter = { value: coreCenter };
    shader.uniforms.homeOffset = { value: center };
    shader.uniforms.effectState = { value: shard.effectState };
    shader.uniforms.washAxis = { value: washAxis };
    shader.uniforms.inclusions = { value: density };
    shader.uniforms.veilMap = { value: veilMap };
    shader.uniforms.veilStrength = { value: shard.role === "spear" ? 0.39 : 0.16 };
    shader.uniforms.opposingPlanes = { value: field.texture };
    shader.uniforms.shardBounds = { value: field.bounds };
    shader.uniforms.primaryStone = { value: stoneIndex };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCutPosition, vStudioPosition;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCutPosition = position; vStudioPosition = (modelMatrix * vec4(position, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + studioProjection)
      .replace("#include <envmap_physical_pars_fragment>", THREE.ShaderChunk.envmap_physical_pars_fragment
        .replace("envMapRotation * reflectVec", "envMapRotation * studioDirection(vStudioPosition, reflectVec)"))
      .replace("#include <transmission_pars_fragment>", "#include <transmission_pars_fragment>\n" + spiritMedium + opticalFunctions + opposingFacetOptics + veilOptics)
      .replace("#include <color_fragment>", `#include <color_fragment>
        vec3 surfaceHabit = lattice(vCutPosition);
        float polish = smoothstep(0.04, 0.83, surfaceHabit.y) * (1.0 - habit.w);
        vec2 surfaceZone = growthZones(surfaceHabit);
        vec2 skinUv = vec2(surfaceHabit.x * habit.z + surfaceHabit.z * 0.24 + grainSeed,
                           surfaceHabit.y * habit.y * 0.78 + grainSeed * 1.62);
        vec4 skin = texture(growthFabric, skinUv);
        float deposit = cloudAt(vCutPosition) * 0.65 + skin.r * 0.45;
        vec3 hostColor = mix(vec3(0.16,0.15,0.15), vec3(0.80,0.78,0.77), polish);
        hostColor = mix(hostColor, vec3(0.53,0.76,0.69), effectState.y * polish);
        diffuseColor.rgb = hostColor * (0.76 + 0.44 * skin.r - 0.15 * surfaceZone.x + 0.23 * deposit);
        diffuseColor.rgb += habit.w * (skin.b * 0.17 + skin.g * 0.026);`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        // Microterraces leave interrupted cross-striae on the long growth faces.
        float lamina = dot(vCutPosition, growthAxis) * 123.0 + surfaceHabit.x * 2.7;
        float narrow = abs(fract(lamina) - 0.5);
        float groove = (1.0 - smoothstep(0.025, 0.09 + min(0.22, fwidth(lamina)), narrow))
                     * (1.0 - smoothstep(0.18, 0.65, fwidth(lamina)));
        float striation = groove * smoothstep(0.13, 0.52, deposit + surfaceZone.x * 0.25);
        roughnessFactor = clamp(roughnessFactor + (1.0 - polish) * 0.035 + 0.070 * deposit
                              + striation * 0.09 + habit.w * 0.032 - 0.06 * skin.g, 0.07, 0.60);`)
      .replace("#include <transmission_fragment>", opticalTransmission);
  };
}

/**
 * Volume and centroid of a closed triangle mesh by summing signed tetrahedra.
 */
function computeExactPolyhedronVolumeAndCentroid(positions) {
  let totalVolume = 0;
  const weightedCentroid = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const cross = new THREE.Vector3();

  for (let i = 0; i < positions.length; i += 9) {
    a.set(positions[i], positions[i + 1], positions[i + 2]);
    b.set(positions[i + 3], positions[i + 4], positions[i + 5]);
    c.set(positions[i + 6], positions[i + 7], positions[i + 8]);

    cross.crossVectors(b, c);
    const tetVol = a.dot(cross) / 6.0;
    totalVolume += tetVol;

    weightedCentroid.x += (a.x + b.x + c.x) * 0.25 * tetVol;
    weightedCentroid.y += (a.y + b.y + c.y) * 0.25 * tetVol;
    weightedCentroid.z += (a.z + b.z + c.z) * 0.25 * tetVol;
  }

  const vol = Math.abs(totalVolume);
  if (vol > 1e-6) {
    weightedCentroid.divideScalar(totalVolume);
  }
  return { volume: vol, centroid: weightedCentroid };
}

// All optics and collision planes use the same closed polyhedra.
export function createSmokyQuartzShards(envMap, coreUniforms) {
  const group = new THREE.Group();
  const coreCenter = new THREE.Vector3();
  const density = mineralDensity();
  const veilMap = createVeilTexture();
  const fabric = makeGrowthFabric();
  const quartzMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xe6e2df, metalness: 0, roughness: 0.056, transmission: 0.98,
    ior: 1.548, thickness: 0.5, attenuationColor: 0xa49b97,
    attenuationDistance: 0.99, envMap, envMapIntensity: 1.0,
  });
  const shards = buildSpecimenCuts().map(({ positions, planes, growthAxis, role, tier }, index) => {
    const { volume, centroid } = computeExactPolyhedronVolumeAndCentroid(positions);
    const radialDir = centroid.clone().normalize();
    const point = new THREE.Vector3();
    let minAxis = Infinity, maxAxis = -Infinity, radius = 0, meanRSq = 0;
    for (let i = 0; i < positions.length; i += 3) {
      point.fromArray(positions, i).sub(centroid).toArray(positions, i);
      const axial = point.dot(growthAxis);
      minAxis = Math.min(minAxis, axial);
      maxAxis = Math.max(maxAxis, axial);
      meanRSq += point.lengthSq();
      radius = Math.max(radius, point.addScaledVector(growthAxis, -axial).length());
    }
    for (const plane of planes) {
      plane.w += plane.x * centroid.x + plane.y * centroid.y + plane.z * centroid.z;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geom.computeVertexNormals();
    const material = index === 0 ? quartzMaterial : quartzMaterial.clone();
    const mesh = new THREE.Mesh(geom, material);
    mesh.position.copy(centroid);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    const mass = 2.65 * volume;
    return {
      index, mesh, growthAxis, tier, role, volume, mass,
      inertia: Math.max(0.001, 0.45 * mass * meanRSq / (positions.length / 3)),
      cutPlanes: planes, homePos: centroid, pos: centroid.clone(), radialDir, normal: radialDir.clone(),
      vel: new THREE.Vector3(), quat: new THREE.Quaternion(), angVel: new THREE.Vector3(),
      orbitalInclination: ((index % 5) - 2) * 0.24, orbitalDirection: tier === 1 ? -1 : 1,
      seated: false, effectState: new THREE.Vector4(),
      beddingAxis: new THREE.Vector3().crossVectors(growthAxis, new THREE.Vector3(0, 0, 1)).normalize(),
      habit: new THREE.Vector4(minAxis, maxAxis - minAxis, radius, role === "root" ? 1 : 0),
    };
  });
  const field = createOpposingFacetField(shards, group);
  const worldToShell = new THREE.Matrix4();
  const washAxis = new THREE.Vector4(0, 1, 0, 0);
  const worldToSpirit = new THREE.Matrix4();
  const offsetToSpirit = new THREE.Matrix4().makeTranslation(
    -inclusionCenter.x, -inclusionCenter.y, -inclusionCenter.z);
  for (const s of shards) {
    setCutOptics(s, coreCenter, density, field, veilMap, washAxis, fabric, worldToSpirit, coreUniforms);
  }
  const chips = createCleavageChips(shards);
  group.add(chips.group);
  function updateOptics(pose) {
    field.update();
    coreCenter.copy(inclusionCenter).applyMatrix4(group.matrixWorld);
    worldToShell.copy(group.matrixWorld).invert();
    worldToSpirit.multiplyMatrices(offsetToSpirit, worldToShell);
    if (!pose) return;
    chips.update(pose);
    const inverse = worldToShell.elements;
    washAxis.set(inverse[1], inverse[5], inverse[9], inverse[13]);
    for (const s of shards) {
      s.effectState.set(pose.surge, pose.purity, pose.wash, pose.failure);
      s.stressFront.value = pose.front;
    }
  }
  updateOptics();
  return { group, shards, quartzMaterial, updateOptics };
}
