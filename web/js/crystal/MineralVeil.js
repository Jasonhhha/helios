import * as THREE from "../../vendor/three.module.min.js";

// Lines of small cavities trapped along a healed internal fracture. Mipmaps
// let the fine bubbles merge into a faint veil at the overview distance.
export function createVeilTexture() {
  const size = 256;
  const data = new Uint8Array(size * size);
  let seed = 173;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function cavity(x, y, width, height, density) {
    for (let j = Math.max(0, Math.floor(y - height)); j <= Math.min(size - 1, Math.ceil(y + height)); j++) {
      for (let i = Math.max(0, Math.floor(x - width)); i <= Math.min(size - 1, Math.ceil(x + width)); i++) {
        const r2 = ((i - x) / width) ** 2 + ((j - y) / height) ** 2;
        if (r2 >= 1) continue;
        const value = density * Math.sqrt(1 - r2);
        data[i + j * size] = Math.max(data[i + j * size], Math.round(255 * value));
      }
    }
  }
  let offset = -0.91;
  while (offset < 0.9) {
    const phase = random() * 6.28;
    const spread = Math.sqrt(1 - offset * offset);
    let x = 0.49 - 0.44 * spread + random() * 0.12;
    const end = 0.5 + 0.46 * spread - random() * 0.14;
    while (x < end) {
      const bend = 0.29 * (x - 0.4) ** 2 + 0.055 * Math.sin(7.3 * x + 1.4 * offset);
      const y = 0.45 + offset * 0.26 + bend + 0.016 * Math.sin(20 * x + phase);
      const radius = 0.4 + 1.8 * random() ** 2;
      cavity(x * size, y * size + random() * 1.8, radius * (1.5 + random()), radius, 0.35 + 0.65 * random());
      x += (radius + 0.8 + 4 * random()) / size;
    }
    offset += 0.055 + 0.17 * random();
  }
  const map = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export const veilOptics = /* glsl */ `
  uniform sampler2D veilMap;
  uniform float veilStrength;

  vec3 sampleVeil(vec3 light, vec3 entry, vec3 ray, float firstLength, mat3 basis, vec3 fill) {
    if (veilStrength == 0.0) return light;
    vec3 plane = normalize(vec3(-0.30, 0.75, 0.59));
    float incidence = dot(plane, ray);
    if (abs(incidence) < 0.001) return light;
    float t = (0.012 - dot(entry, plane)) / incidence;
    if (t <= 0.0 || t >= firstLength) return light;
    vec3 point = entry + ray * t;
    vec3 u = normalize(vec3(plane.y, -plane.x, 0.));
    vec3 v = cross(plane, u);
    vec2 uv = vec2(dot(point, u) / 0.57, dot(point, v) / 0.39) + 0.5;
    float cavities = texture(veilMap, uv).r;
    if (cavities < 0.002) return light;

    vec3 world = (modelMatrix * vec4(point, 1.)).xyz;
    vec3 reflected = normalize(basis * reflect(ray, plane));
    vec3 glint = studioRadiance(world, reflected, 0.17);
    // Grazing rays at a quartz / air boundary can be totally reflected.
    float sinSquared = 1.0 - incidence * incidence;
    float reflection = mix(0.048, 1.0, smoothstep(0.37, 0.45, sinSquared));
    return mix(light, glint * 0.82 + fill * 0.18, cavities * veilStrength * reflection);
  }
`;
