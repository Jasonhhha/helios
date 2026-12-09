import * as THREE from "../../vendor/three.module.min.js";

// A small, mipmapped patch of growth fabric. R stores pigment density, G the
// relief at a growth boundary, B trapped lamellae and A iron-oxide needles.
export function makeGrowthFabric() {
  const size = 512;
  const data = new Uint8Array(size * size * 4);
  let rng = 514781;
  const random = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296);
  const grid = Float32Array.from({ length: 128 * 128 }, random);
  function noise(x, y) {
    const i = Math.floor(x), j = Math.floor(y);
    let u = x - i, v = y - j;
    u *= u * (3 - 2 * u);
    v *= v * (3 - 2 * v);
    const a = grid[(i & 127) + ((j & 127) << 7)];
    const b = grid[((i + 1) & 127) + ((j & 127) << 7)];
    const c = grid[(i & 127) + (((j + 1) & 127) << 7)];
    const d = grid[((i + 1) & 127) + (((j + 1) & 127) << 7)];
    return (a + u * (b - a)) * (1 - v) + (c + u * (d - c)) * v;
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = 4 * (x + y * size);
      const u = x / size, v = y / size;
      const drift = noise(u * 4.5, v * 7);
      const warped = v + 0.05 * drift + 0.016 * noise(11 * u, 14 * v) - 0.12 * u;
      const beds = noise(12 * u + drift, 53 * warped);
      const fines = noise(32 * u, 160 * warped);
      const pigment = 0.36 * drift + 0.40 * beds + 0.18 * fines + 0.06 * random();
      data[i] = 255 * pigment;
      const lamination = Math.max(0, 1 - 12 * Math.abs(beds + 0.18 * fines - 0.68));
      data[i + 1] = 255 * lamination * THREE.MathUtils.smoothstep(drift, 0.26, 0.78);
    }
  }
  // Finite, optically oriented needle packets and thin reflective flakes.
  // Patches have clear margins so a clear face can sit beside an included one.
  function mark(x, y, channel, strength) {
    const i = Math.round(x), j = Math.round(y);
    if (i < 0 || i >= size || j < 0 || j >= size) return;
    const at = 4 * (i + size * j) + channel;
    data[at] = Math.max(data[at], Math.min(255, strength * 255));
  }
  for (let field = 0; field < 18; field++) {
    const cx = size * random(), cy = size * random();
    const angle = -1.17 + 0.89 * random();
    for (let k = 0; k < 16; k++) {
      const a = angle + (random() - 0.5) * 0.29;
      const sx = cx + 46 * (random() - random()), sy = cy + 58 * (random() - random());
      const length = 3 + 40 * random() ** 2, strength = 0.28 + 0.67 * random();
      for (let t = 0; t < length; t += 0.65) {
        mark(sx + t * Math.cos(a), sy + t * Math.sin(a), 3, strength * Math.min(1, t * 0.55, (length - t) * 0.33));
      }
    }
  }
  for (let i = 0; i < 1450; i++) {
    const x = size * random(), y = size * random();
    if (noise(x * 0.013, y * 0.028) < 0.54) continue;
    const width = 0.7 + 3.05 * random() ** 4, height = width * (0.22 + 0.58 * random());
    for (let dy = -height; dy <= height; dy += 0.48) {
      for (let dx = -width; dx <= width; dx += 0.65) {
        const edge = 1 - Math.abs(dx) / width - Math.abs(dy) / height;
        if (edge > 0) mark(x + dx, y + dy - dx * 0.36, 2, Math.min(1, 2.3 * edge));
      }
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
