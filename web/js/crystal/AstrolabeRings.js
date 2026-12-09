import * as THREE from "../../vendor/three.module.min.js";

// A lathed cross-section, wound around the optical axis. UVs unwrap the
// dial in angular order so minute engravings keep their spacing at the seam.
function turnedRing(profile) {
  const segments = 512;
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const angle = 2 * Math.PI * i / segments;
    for (let j = 0; j < profile.length; j++) {
      const [r, z] = profile[j];
      positions.push(r * Math.sin(angle), r * Math.cos(angle), z);
      uvs.push(i / segments, j / (profile.length - 1));
      const start = i * profile.length + j;
      if (i < segments && j < profile.length - 1) {
        indices.push(start, start + profile.length, start + 1);
        indices.push(start + 1, start + profile.length, start + profile.length + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function engravedScale() {
  const canvas = document.createElement("canvas");
  canvas.width = 4096;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#393738";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Circumferential tool marks cut into the face of the chapter ring.
  for (let y = 0; y < canvas.height; y += 2) {
    ctx.fillStyle = 'rgba(204,185,167,' + (0.025 + 0.025 * Math.sin(y * 1.71)) + ')';
    ctx.fillRect(0, y, canvas.width, 1);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "500 44px Menlo, monospace";
  // Draw the seam number twice so both halves wrap cleanly.
  for (let degree = 0; degree <= 360; degree++) {
    const x = degree / 360 * canvas.width;
    const major = degree % 30 === 0;
    const mid = degree % 5 === 0;
    const height = major ? 46 : mid ? 30 : 14;
    ctx.fillStyle = major ? "#d7b99a" : mid ? "#aa927e" : "#786d66";
    ctx.fillRect(x - (major ? 2 : 1), canvas.height - height - 8, major ? 4 : 2, height);
    if (major) {
      ctx.save();
      ctx.translate(x, 36);
      ctx.scale(0.64, 1);
      ctx.fillText(String(degree % 360) + "°", 0, 0);
      ctx.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

export function createAstrolabeRings() {
  const group = new THREE.Group();
  const bronze = new THREE.MeshStandardMaterial({
    color: 0x76533c, metalness: 0.82, roughness: 0.34,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: 0x493a33, metalness: 0.65, roughness: 0.43,
  });
  const dialFace = new THREE.MeshStandardMaterial({
    map: engravedScale(), metalness: 0.37, roughness: 0.53,
  });
  function bead(radius, width, height, material, parent = group) {
    const geometry = turnedRing([
      [radius - width, -height], [radius - width * 0.45, height * 0.65],
      [radius + width * 0.22, height], [radius + width, -height],
    ]);
    parent.add(new THREE.Mesh(geometry, material));
  }
  const dial = new THREE.Mesh(turnedRing([[2.12, 0], [2.29, 0]]), dialFace);
  group.add(dial);
  bead(2.118, 0.0055, 0.007, bronze);
  bead(2.296, 0.0048, 0.007, darkMetal);
  bead(2.58, 0.0055, 0.006, bronze);
  bead(2.68, 0.004, 0.005, darkMetal);
  bead(3.52, 0.004, 0.006, darkMetal);

  const carriage = new THREE.Group();
  group.add(carriage);
  const pointerMaterial = new THREE.MeshStandardMaterial({
    color: 0xd9ad80, metalness: 0.58, roughness: 0.37,
  });
  const shape = new THREE.Shape();
  shape.moveTo(0, 2.305);
  shape.lineTo(-0.026, 2.37);
  shape.lineTo(0.026, 2.37);
  shape.closePath();
  const needle = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {
    depth: 0.009, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1,
  }), pointerMaterial);
  carriage.add(needle);
  for (let i = -4; i <= 4; i++) {
    const tick = new THREE.Mesh(new THREE.BoxGeometry(0.006, i === 0 ? 0.063 : 0.027, 0.008), bronze);
    const a = i * 0.01745;
    tick.position.set(Math.sin(a) * 2.397, Math.cos(a) * 2.397, 0.005);
    tick.rotation.z = -a;
    carriage.add(tick);
  }

  // The fixed scale measures inspection angle. The moving index follows the
  // crystal itself, including a frozen pose and a hand-driven inspection.
  function update(azimuth) {
    carriage.rotation.z = -0.76 - azimuth;
  }
  return { group, update };
}
