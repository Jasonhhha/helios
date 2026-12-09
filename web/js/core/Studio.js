import * as THREE from "../../vendor/three.module.min.js";

// The set: a dark stage with a few soft sources. The crystal is lit the way a
// product would be shot on film: one broad key, thin strips that draw the
// bevels, a cool rim from behind, and a wall far enough back to fall off.
export function buildStudioEnvironment(renderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x0b0b0d);
  const size = 128;
  const soft = new Uint8Array(size * size * 4);
  const strip = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      const feather = THREE.MathUtils.smoothstep(Math.min(u, 1 - u, v, 1 - v), 0, 0.12);
      // Diffusion silk: brighter where the lamp sits behind it.
      const wash = 0.08 + 0.92 * Math.exp(-5.0 * ((u - 0.3) ** 2 + (v - 0.62) ** 2));
      const light = 255 * feather * wash;
      const i = 4 * (y * size + x);
      soft[i] = soft[i + 1] = soft[i + 2] = light;
      soft[i + 3] = 255;
      const across = (u - 0.5) / 0.16;
      const line = 255 * feather * (0.02 + 0.98 * Math.exp(-across * across));
      strip[i] = strip[i + 1] = strip[i + 2] = line;
      strip[i + 3] = 255;
    }
  }
  const [softMap, stripMap] = [soft, strip].map(pixels => {
    const map = new THREE.DataTexture(pixels, size, size);
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    return map;
  });
  const plane = new THREE.PlaneGeometry();
  const card = (position, scale, color, radiance, roll = 0, map = softMap) => {
    const panel = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({
      map, color: new THREE.Color(color).multiplyScalar(radiance),
    }));
    panel.scale.set(scale[0], scale[1], 1);
    panel.position.set(...position);
    panel.lookAt(0, 0, 0);
    panel.rotateZ(roll);
    room.add(panel);
  };
  // A dark room. Each source is small and hot, so a facet is either black or
  // carries a clean, bright shape: that contrast is what reads as cut crystal.
  card([-4.6, 3.6, 3.6], [1.3, 5.6], 0xf4efe8, 15.0, -0.16);           // key, camera left: a tall strip bank
  card([-3.4, 0.6, -4.2], [0.8, 7.6], 0xdfe7f2, 36.0, 0.10, stripMap);  // back-left edge strip
  card([4.6, 1.4, -2.6], [0.9, 7.6], 0xb6d2f0, 42.0, 0.05, stripMap);   // cool rim, back right
  card([4.8, -0.6, 3.0], [1.4, 4.2], 0xc9d3e0, 1.4, 0.0);              // faint fill, camera right
  card([0.4, 5.4, -0.4], [3.6, 1.2], 0xffe2c4, 9.0, -0.3);             // warm top light
  card([1.6, -4.8, 1.2], [3.2, 0.9], 0xdc9a6c, 4.0, 0.4, stripMap);    // low warm kicker
  card([-0.9, -0.6, 5.8], [0.5, 2.6], 0xe9edf2, 1.2, 0.0, stripMap);   // eye light near the lens
  // Practicals: bare points that only ever show as glints.
  for (const [position, color, radiance] of [
    [[-2.2, 4.4, 2.6], 0xfff4e6, 70], [[3.0, 3.2, 3.4], 0xe6f0ff, 50], [[-4.2, -1.6, 2.2], 0xffe9d2, 40],
    [[2.4, -3.4, 3.0], 0xdde8ff, 36], [[0.6, 2.2, -5.0], 0xffffff, 60], [[-1.4, -3.8, -3.2], 0xffd9b0, 40],
  ]) card(position, [0.16, 0.16], color, radiance);

  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(room, 0.012);
  generator.dispose();
  for (const panel of room.children) panel.material.dispose();
  plane.dispose();
  softMap.dispose();
  stripMap.dispose();
  return target;
}

// Lights that exist as lights (they cast shadows and fall on the wall), and
// the wall itself. The core's own light is added by the scene.
export function createSet(scene) {
  const key = new THREE.DirectionalLight(0xffeedd, 1.5);
  key.position.set(-4.8, 3.4, 3.8);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { near: 0.5, far: 22, left: -5, right: 5, top: 5, bottom: -5 });
  key.shadow.radius = 8;
  key.shadow.bias = -0.0004;
  key.shadow.intensity = 0.4;
  scene.add(key);

  const rim = new THREE.DirectionalLight(0xb9d4f0, 0.9);
  rim.position.set(4.6, 1.6, -2.4);
  scene.add(rim);

  // The wall carries the shadow of the crystal and the spill of the core.
  // Trowelled plaster: uneven enough that raking light has something to show.
  const plaster = new THREE.MeshStandardMaterial({ color: 0x3d4048, roughness: 0.92, metalness: 0 });
  plaster.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vWall;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWall = position.xy;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec2 vWall;
        float wallHash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }
        float wallNoise(vec2 x) {
          vec2 i = floor(x), f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(wallHash(i), wallHash(i + vec2(1, 0)), f.x), mix(wallHash(i + vec2(0, 1)), wallHash(i + vec2(1, 1)), f.x), f.y);
        }
        float wallRelief(vec2 p) {
          return 0.50 * wallNoise(p * 0.9) + 0.28 * wallNoise(p * vec2(2.3, 1.7) + 4.0)
               + 0.14 * wallNoise(p * 5.1 + 9.0) + 0.08 * wallNoise(p * 13.0);
        }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        float wallTone = wallRelief(vWall * 0.6 + 20.0);
        diffuseColor.rgb *= 0.8 + 0.4 * wallTone;`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
        {
          float e = 0.05;
          float hx = wallRelief(vWall + vec2(e, 0.0)) - wallRelief(vWall - vec2(e, 0.0));
          float hy = wallRelief(vWall + vec2(0.0, e)) - wallRelief(vWall - vec2(0.0, e));
          normal = normalize(normal - 0.45 * (viewMatrix * vec4(hx, hy, 0.0, 0.0)).xyz);
        }`);
  };
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(90, 60), plaster);
  wall.position.z = -5.2;
  wall.receiveShadow = true;
  scene.add(wall);

  // A raking slash of light across the wall behind the subject. The crystal
  // has nothing of its own to show against black; this is what it bends, and
  // one side of it falls against light, the other against dark.
  const slash = new THREE.SpotLight(0xd4dbea, 90, 30, 0.34, 1, 1.4);
  slash.position.set(-5.0, 4.6, -0.8);
  slash.target.position.set(-0.5, 0.9, -5.2);
  scene.add(slash, slash.target);

  return { key, rim, wall, slash };
}
