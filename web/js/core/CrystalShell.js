import * as THREE from "../../vendor/three.module.min.js";

// The crystal is a cut kite: a short crown above the waist and a long point
// below it, four broad faces each way, the waist's corners taken off by a
// lozenge facet each. It is symmetric about its axis; the core sits at the
// waist, where the stone is widest.
//
// It is one stone that was broken and set back together: eighteen solid
// pieces, split along planes that take no notice of that symmetry. Six lie
// around the core ("staves") and six close each end ("branches"). Seen from
// outside a stave is a long bar and a branch a tapered spike, which is the
// stroke set a rune needs.
export const SHELL = {
  fold: 4,            // main faces around the axis
  waist: 0.66,        // from the axis to the middle of a main face, at the waist
  crown: 1.45,        // the upper tip stands this far above the waist…
  point: 2.55,        // …and the lower one hangs this far below it
  corner: 0.80,       // from the axis to a corner facet, at the waist
  cornerRun: 1.3,     // the corner facets would meet the axis this much past the tips, so they run out before them
  cavity: 0.20,       // room left around the core
  grain: 0.5,         // how much more readily the stone splits along its axis than across it
  reach: 0.12,        // how far the pieces about the core run on toward the tips
  ring: 0.76,         // how far from the axis those pieces' middles lie, in waists
  sink: -0.15,        // and how far below the core
  stray: 0.55,        // how unevenly the pieces share the way round, in sixths of a turn
  stagger: 0.5,       // and how far up or down the axis they sit from one another
  tipFrom: 0.53,      // the pieces that close an end lie between here, as a part of that end's length…
  tipSpan: 0.12,      // …and this much further out
  seed: 297,          // which way it happened to break
  seam: 1.0015,       // the pieces are bedded a hair into one another: no light gets between them
};

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function mulberry(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// A convex body is a list of planes { n, d }: a point x is inside when
// n·x <= d for every one of them.
function clip(points, n, d) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const da = n.dot(a) - d, db = n.dot(b) - d;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) out.push(a.clone().lerp(b, da / (da - db)));
  }
  return out;
}

// The faces of a convex body: each plane's own polygon, counter-clockwise
// seen from outside. Planes that do not touch the body give none.
function facesOf(planes) {
  const faces = [];
  for (const plane of planes) {
    const n = plane.n;
    const u = (Math.abs(n.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0)).cross(n).normalize();
    const v = V().crossVectors(n, u);
    const o = n.clone().multiplyScalar(plane.d);
    let points = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => o.clone().addScaledVector(u, a * 40).addScaledVector(v, b * 40));
    for (const other of planes) {
      if (other === plane) continue;
      points = clip(points, other.n, other.d);
      if (points.length < 3) break;
    }
    const tidy = [];
    for (const q of points) if (!tidy.length || tidy[tidy.length - 1].distanceToSquared(q) > 1e-10) tidy.push(q);
    if (tidy.length > 1 && tidy[0].distanceToSquared(tidy[tidy.length - 1]) < 1e-10) tidy.pop();
    if (tidy.length < 3) continue;
    let area = 0;
    for (let k = 1; k < tidy.length - 1; k++) {
      area += V().subVectors(tidy[k], tidy[0]).cross(V().subVectors(tidy[k + 1], tidy[0])).length() / 2;
    }
    if (area > 2e-5) faces.push({ plane, points: tidy, area });
  }
  return faces;
}

function solidOf(faces) {
  const all = faces.flatMap(f => f.points);
  const ref = all.reduce((s, q) => s.add(q), V()).multiplyScalar(1 / all.length);
  const centre = V();
  let volume = 0;
  for (const face of faces) {
    for (let k = 1; k < face.points.length - 1; k++) {
      const a = V().subVectors(face.points[0], ref), b = V().subVectors(face.points[k], ref), c = V().subVectors(face.points[k + 1], ref);
      const vol = Math.abs(a.dot(V().crossVectors(b, c))) / 6;
      volume += vol;
      centre.addScaledVector(a.add(b).add(c).multiplyScalar(0.25), vol);
    }
  }
  return { volume, centroid: centre.multiplyScalar(1 / volume).add(ref) };
}

// The crystal's own faces.
export function crystalPlanes() {
  const planes = [];
  const pair = (turn, reach, run) => {
    for (const [side, apex] of [[1, SHELL.crown * run], [-1, SHELL.point * run]]) {
      const n = V(apex * Math.cos(turn), side * reach, apex * Math.sin(turn)).normalize();
      planes.push({ n, d: reach * apex / Math.hypot(apex, reach), hull: true });
    }
  };
  for (let j = 0; j < SHELL.fold; j++) {
    const turn = (j / SHELL.fold) * Math.PI * 2;
    pair(turn, SHELL.waist, 1);
    pair(turn + Math.PI / SHELL.fold, SHELL.corner, SHELL.cornerRun);
  }
  return planes;
}

// Where it broke. Eighteen points are scattered through the stone, six about
// the core and six toward each tip; every piece is the part of the stone
// nearer to its own point than to any other. Distance along the axis counts
// for less, so the pieces run long, and the six about the core are given a
// start, so they run on well toward the tips: those are the long strokes.
export function fracture(hull) {
  const rand = mulberry(SHELL.seed);
  const at = (radius, turn, y) => V(radius * Math.cos(turn), y, radius * Math.sin(turn));
  const girth = y => SHELL.waist * (1 - (y > 0 ? y / SHELL.crown : -y / SHELL.point));
  const seeds = [];
  for (let j = 0; j < 6; j++) {
    const turn = ((j + SHELL.stray * (rand() - 0.5)) / 6) * Math.PI * 2 + 0.35;
    seeds.push({ kind: "stave", column: j, start: SHELL.reach, at: at(SHELL.ring * SHELL.waist, turn, SHELL.sink + SHELL.stagger * (rand() - 0.5)) });
    for (const [kind, side] of [["upper", 1], ["lower", -1]]) {
      const y = side * (side > 0 ? SHELL.crown : SHELL.point) * (SHELL.tipFrom + SHELL.tipSpan * rand());
      seeds.push({ kind, column: j, start: 0, at: at(0.55 * girth(y), turn + 0.9 * (rand() - 0.5), y) });
    }
  }
  const metric = q => V(q.x, q.y * SHELL.grain * SHELL.grain, q.z);
  return seeds.map((seed, i) => {
    const planes = hull.slice();
    seeds.forEach((other, j) => {
      if (j === i) return;
      const n = metric(V().subVectors(other.at, seed.at));
      const d = (other.at.dot(metric(other.at)) - seed.at.dot(metric(seed.at)) + seed.start - other.start) / 2;
      const length = n.length();
      planes.push({ n: n.multiplyScalar(1 / length), d: d / length, other: j });
    });
    let faces = facesOf(planes);
    // The pieces around the core stand back from it.
    if (Math.max(...planes.map(q => -q.d)) < SHELL.cavity) {
      const toward = solidOf(faces).centroid.normalize();
      planes.push({ n: toward.negate(), d: -SHELL.cavity, inner: true });
      faces = facesOf(planes);
    }
    return { ...seed, planes, faces };
  });
}

function principalAxis(points) {
  const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const q of points) {
    const e = [q.x, q.y, q.z];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) c[a][b] += e[a] * e[b];
  }
  let axis = [0.2, 1, 0.1];
  for (let k = 0; k < 60; k++) {
    const next = c.map(row => row[0] * axis[0] + row[1] * axis[1] + row[2] * axis[2]);
    const length = Math.hypot(...next);
    axis = next.map(e => e / length);
  }
  return V(...axis);
}

export function buildPiece(cell) {
  const { faces } = cell;
  const { centroid, volume } = solidOf(faces);
  const positions = [], normals = [], edges = [], kinds = [], cracks = [];
  const inward = [[], [], []];
  const outward = V();
  const unique = [];
  for (const face of faces) {
    const { plane, points } = face;
    const count = points.length;
    for (const q of points) if (!unique.some(u => u.distanceToSquared(q) < 1e-8)) unique.push(q);
    if (plane.hull) outward.addScaledVector(plane.n, face.area);
    // The in-plane direction away from each edge, and whether the edge is one
    // of the crystal's own (another of its faces meets this one there) or a
    // crack that only shows once the pieces part.
    const away = points.map((q, k) => V().crossVectors(plane.n, V().subVectors(points[(k + 1) % count], q)).normalize());
    const crack = points.map((q, k) => {
      if (!plane.hull) return 1;
      const r = points[(k + 1) % count];
      const own = faces.some(g => g !== face && g.plane.hull
        && Math.abs(g.plane.n.dot(q) - g.plane.d) < 1e-5 && Math.abs(g.plane.n.dot(r) - g.plane.d) < 1e-5);
      return own ? 0 : 1;
    });
    const middle = points.reduce((s, q) => s.add(q), V()).multiplyScalar(1 / count);
    // A fan about the middle. Distance to an edge is linear across the face,
    // so it survives interpolation; each triangle carries the edge it stands
    // on and the one to either side, which are the only ones near it.
    for (let k = 0; k < count; k++) {
      const trio = [(k + count - 1) % count, k, (k + 1) % count];
      for (const q of [middle, points[k], points[(k + 1) % count]]) {
        const local = V().subVectors(q, centroid).multiplyScalar(SHELL.seam);
        positions.push(local.x, local.y, local.z);
        normals.push(plane.n.x, plane.n.y, plane.n.z);
        kinds.push(plane.hull ? 1 : plane.inner ? 0.5 : 0); // outer, core wall, joint
        trio.forEach((e, t) => {
          edges.push(away[e].dot(V().subVectors(q, points[e])) * SHELL.seam);
          cracks.push(crack[e]);
          inward[t].push(away[e].x, away[e].y, away[e].z);
        });
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute("aEdge", new THREE.Float32BufferAttribute(edges, 3));
  geometry.setAttribute("aCrack", new THREE.Float32BufferAttribute(cracks, 3));
  geometry.setAttribute("aOuter", new THREE.Float32BufferAttribute(kinds, 1));
  inward.forEach((list, e) => geometry.setAttribute("aIn" + e, new THREE.Float32BufferAttribute(list, 3)));
  geometry.computeBoundingSphere();

  const corners = unique.map(q => V().subVectors(q, centroid).multiplyScalar(SHELL.seam));
  // Stroke frame: `long` runs along the piece (a branch's toward its tip),
  // `width` looks out of the crystal, and `face` is the direction left over.
  // Laid in a rune, `width` is turned to the viewer: the cut faces show.
  const long = principalAxis(corners);
  if (long.y * (cell.kind === "lower" ? -1 : 1) < 0) long.negate();
  let width = null;
  for (const hint of [outward, V(centroid.x, 0, centroid.z), V(1, 0, 0), V(0, 0, 1)]) {
    const q = hint.clone().addScaledVector(long, -hint.dot(long));
    if (q.length() > 0.25 * Math.max(hint.length(), 1e-6) && q.length() > 1e-4) { width = q.normalize(); break; }
  }
  const face = V().crossVectors(width, long).normalize();
  let lmin = Infinity, lmax = -Infinity, fmin = Infinity, fmax = -Infinity, radius = 0;
  for (const q of corners) {
    lmin = Math.min(lmin, q.dot(long)); lmax = Math.max(lmax, q.dot(long));
    fmin = Math.min(fmin, q.dot(face)); fmax = Math.max(fmax, q.dot(face));
    radius = Math.max(radius, q.length());
  }
  // The way out: a direction that leads away from every piece it touches.
  const walls = cell.planes.filter(q => !q.hull && !q.inner);
  let free = outward.clone().normalize(), best = -Infinity, bestFree = V();
  for (let k = 0; k < 200; k++) {
    let worst = null, most = -Infinity;
    for (const wall of walls) {
      const along = wall.n.dot(free);
      if (along > most) { most = along; worst = wall; }
    }
    if (-most > best) { best = -most; bestFree.copy(free); }
    free.addScaledVector(worst.n, -0.06).normalize();
  }
  // Its outline as a stroke: at stations along its length, how far it
  // reaches to either side.
  const stations = 40, sideLow = [], sideHigh = [];
  for (let k = 0; k < stations; k++) {
    const t = lmin + (lmax - lmin) * (k + 0.5) / stations;
    let low = Infinity, high = -Infinity;
    for (const { points } of faces) {
      for (let e = 0; e < points.length; e++) {
        const a = V().subVectors(points[e], centroid).multiplyScalar(SHELL.seam);
        const b = V().subVectors(points[(e + 1) % points.length], centroid).multiplyScalar(SHELL.seam);
        const la = a.dot(long) - t, lb = b.dot(long) - t;
        if (la * lb > 0 || la === lb) continue;
        const f = a.lerp(b, la / (la - lb)).dot(face);
        low = Math.min(low, f); high = Math.max(high, f);
      }
    }
    sideLow.push(low); sideHigh.push(high);
  }
  const frame = new THREE.Matrix4().makeBasis(long, face, width);
  return {
    kind: cell.kind, column: cell.column, geometry, cell,
    home: centroid, volume,
    long, face, width,
    lmin, lmax,
    faceMid: (fmin + fmax) / 2,
    thickness: fmax - fmin,
    // The furthest it reaches along ±face within `half` of the point `t` on its length.
    side(t, half, sign) {
      let most = 0;
      for (let k = 0; k < stations; k++) {
        const at = lmin + (lmax - lmin) * (k + 0.5) / stations;
        if (Math.abs(at - t) > half + (lmax - lmin) / stations) continue;
        const reach = sign > 0 ? sideHigh[k] : -sideLow[k];
        if (Number.isFinite(reach)) most = Math.max(most, reach);
      }
      return most;
    },
    // The piece's corners about its centroid, for keeping pieces out of each other.
    corners, radius,
    length: lmax - lmin,
    free: best >= 0 ? bestFree : V(),
    frameInverse: new THREE.Quaternion().setFromRotationMatrix(frame).invert(),
  };
}

// --- The tracery ---
// Lines of gold inlaid in the crystal's own faces, each face the same to left
// and right. The crystal has a front and a back, which are alike, and two
// sides, which are alike.
//
// On the front, about the place nearest the core, stands a halo, half of it
// on the face above the waist and half on the face below: two rings with a
// row of pearls between them, and a glory of rays about them, long and short
// by turns, each tapering to a point. The sides are left clear there, and
// carry a small star on the axis instead. (A halo on every side would show,
// from the corner, as two rounds side by side with the core between: a pair
// of eyes. So would anything else that closed about the core.) A double
// border keeps the shape of every face, like the leading of a lancet window.
// On the long axis is a four-pointed star; in the long faces below, it is set
// in an almond of its own.
//
// What the stone keeps of all this is a map: for every place on a face, how
// far it is to the edge of the nearest line, and how far that line lies from
// the halo's centre, which is the way the light goes out.
export const TRACERY = {
  texels: 600,      // of the map, per unit of length
  pad: 3,
  reach: 0.05,      // how far from a line the map still knows of it
  bold: 0.0052,     // half the width of the heaviest lines,
  line: 0.0038,     // of the ordinary ones,
  hair: 0.0028,     // and of the finest
};

function traceFace(outline, emblem) {
  const n = outline.length;
  let cx = 0, cy = 0, top = 0;
  for (const q of outline) { cx += q[0] / n; cy += q[1] / n; top = Math.max(top, q[1]); }
  // The face's edges in order from one end of the waist round to the other,
  // each turned inward. (The waist itself is no bound: the halo stands on it.)
  const waist = outline.findIndex((q, i) => Math.abs(q[1]) < 1e-4 && Math.abs(outline[(i + 1) % n][1]) < 1e-4);
  const edges = [];
  for (let k = 1; k < n; k++) {
    const p = outline[(waist + k) % n], q = outline[(waist + k + 1) % n];
    let nx = p[1] - q[1], ny = q[0] - p[0];
    const l = Math.hypot(nx, ny);
    nx /= l; ny /= l;
    let d = nx * p[0] + ny * p[1];
    if (nx * cx + ny * cy - d < 0) { nx = -nx; ny = -ny; d = -d; }
    edges.push({ nx, ny, d });
  }
  const strokes = [];
  // (A stroke may taper: `half` is half its width where it starts, `last` where it ends.)
  const put = (ax, ay, bx, by, half, last = half) => strokes.push([ax, ay, bx, by, half, last, Math.hypot(ax, ay), Math.hypot(bx, by)]);
  // How far along a ray from the halo's centre one may go and still be
  // `keep` inside the face.
  const room = (x, y, keep) => {
    let far = Infinity;
    for (const e of edges) {
      const along = e.nx * x + e.ny * y;
      if (along < -1e-6) far = Math.min(far, (e.d + keep) / along);
    }
    return far;
  };
  const arc = (x, y, r, from, to, half) => {
    const steps = Math.max(4, Math.ceil(Math.abs(to - from) * r / 0.01));
    for (let k = 0; k < steps; k++) {
      const a = from + (to - from) * k / steps, b = from + (to - from) * (k + 1) / steps;
      put(x + r * Math.cos(a), y + r * Math.sin(a), x + r * Math.cos(b), y + r * Math.sin(b), half);
    }
  };
  // The face's own outline, drawn in by a given distance. Returns its points,
  // from the waist round to the waist.
  const border = (inset, half) => {
    const meet = (e, f, c1, c2) => {
      const det = e.nx * f.ny - e.ny * f.nx;
      return [(c1 * f.ny - c2 * e.ny) / det, (e.nx * c2 - f.nx * c1) / det];
    };
    const floor = { nx: 0, ny: 1 };
    const points = [meet(floor, edges[0], 0, edges[0].d + inset)];
    for (let k = 0; k + 1 < edges.length; k++) points.push(meet(edges[k], edges[k + 1], edges[k].d + inset, edges[k + 1].d + inset));
    points.push(meet(edges[edges.length - 1], floor, edges[edges.length - 1].d + inset, 0));
    for (let k = 0; k + 1 < points.length; k++) put(...points[k], ...points[k + 1], half);
    return points;
  };
  const lozenge = (y, tall, wide, half) => {
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) put(0, y + sy * tall, sx * wide, y, half);
  };
  const { bold, line: fair, hair } = TRACERY;

  if (edges.length < 4) {
    // A corner facet: its border, and a staff with one bead on it.
    const inner = border(0.034, hair);
    const peak = Math.max(...inner.map(q => q[1]));
    put(0, 0.045, 0, peak - 0.07, hair);
    lozenge(0.36 * top, 0.034, 0.016, hair);
    return strokes;
  }

  // The border, double.
  border(0.055, fair);
  const inner = border(0.08, hair);
  const peak = Math.max(...inner.map(q => q[1]));
  const pearl = (x, y, r = 0.0078) => put(x, y - 1e-4, x, y + 1e-4, r);
  // A star of four points on the axis, its sides drawn in toward its heart.
  const star = (at, long, wide, half) => {
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      let last = [0, long];
      for (let k = 1; k <= 7; k++) {
        const t = k / 7, u = 1 - t;
        const here = [2 * u * t * 0.16 * wide + t * t * wide, u * u * long + 2 * u * t * 0.16 * long];
        put(sx * last[0], at + sy * last[1], sx * here[0], at + sy * here[1], half);
        last = here;
      }
    }
    pearl(0, at, 0.0075 * long / 0.10);
  };
  // Where the staff on the axis starts from.
  let foot = 0.30;
  if (emblem === "halo") {
    // The halo: two rings, and pearls between them.
    arc(0, 0, 0.205, 0, Math.PI, bold);
    arc(0, 0, 0.27, 0, Math.PI, fair);
    for (let k = 0; k < 18; k++) {
      const a = (5 + 10 * k) * Math.PI / 180;
      pearl(0.2385 * Math.cos(a), 0.2385 * Math.sin(a));
    }
    // The glory about it: rays long and short by turns, each as long as the
    // face lets it be and no longer than its kind.
    for (let k = 1; k < 12; k++) {
      if (k === 6) continue;          // (on the axis stands the staff)
      const a = k * Math.PI / 12, x = Math.cos(a), y = Math.sin(a);
      const far = Math.min(k % 2 ? 0.47 : 0.74, room(x, y, 0.105));
      if (far > 0.36) put(0.30 * x, 0.30 * y, far * x, far * y, k % 2 ? 0.0062 : 0.0085, 0);
    }
  } else {
    // A side: a lesser star, clear of the core.
    star(0.46, 0.075, 0.03, fair);
    foot = 0.46 + 0.075 + 0.03;
  }
  // The star on the axis, and the staff it stands on.
  const tall = top > 2;
  const at = (tall ? 0.62 : 0.60) * top, long = tall ? 0.15 : 0.10, wide = tall ? 0.06 : 0.042;
  star(at, long, wide, bold);
  put(0, foot, 0, at - long - 0.03, emblem === "halo" ? 0.0085 : fair, hair);
  put(0, at + long + 0.03, 0, peak - 0.085, hair);
  lozenge(peak - 0.085, 0.03, 0.013, hair);
  if (tall) {
    // The almond about the star: two arcs of one circle, set face to face.
    const high = 0.33, broad = 0.11, r = (high * high + broad * broad) / (2 * broad), turn = Math.asin(high / r);
    arc(-(r - broad), at, r, -turn, turn, fair);
    arc(r - broad, at, r, Math.PI - turn, Math.PI + turn, fair);
  }
  return strokes;
}

export function layTracery(hullPlanes) {
  // Each face laid flat: across it, and along it from the waist toward the tip.
  const flats = facesOf(hullPlanes).map(face => {
    const n = face.plane.n;
    const across = V(-n.z, 0, n.x).normalize();
    const along = V().crossVectors(n, across);
    if (along.y * n.y < 0) along.negate();
    let low = Infinity;
    for (const q of face.points) low = Math.min(low, along.dot(q));
    const outline = face.points.map(q => [across.dot(q), along.dot(q) - low]);
    let u0 = Infinity, u1 = -Infinity, v1 = 0;
    for (const q of outline) { u0 = Math.min(u0, q[0]); u1 = Math.max(u1, q[0]); v1 = Math.max(v1, q[1]); }
    const turn = Math.round(Math.atan2(n.z, n.x) / (Math.PI / SHELL.fold) + 2 * SHELL.fold) % (2 * SHELL.fold);
    const emblem = turn % 2 ? "" : turn % 4 ? "side" : "halo";
    return { index: hullPlanes.indexOf(face.plane), across, along, low, outline, u0, u1, v1, emblem, kind: (emblem || "corner") + (n.y > 0 ? " upper" : " lower") };
  });
  // Faces of a kind are alike, so one drawing serves them all.
  const k = TRACERY.texels;
  const sheets = [];
  for (const flat of flats) {
    let sheet = sheets.find(q => q.kind === flat.kind);
    if (!sheet) {
      const half = Math.max(-flat.u0, flat.u1);
      sheet = { kind: flat.kind, half, strokes: traceFace(flat.outline, flat.emblem), w: Math.ceil(2 * half * k) + 2 * TRACERY.pad, h: Math.ceil(flat.v1 * k) + 2 * TRACERY.pad };
      sheets.push(sheet);
    }
    flat.sheet = sheet;
  }
  // The map: the drawings side by side.
  let width = 0, height = 0;
  for (const sheet of sheets) { sheet.x = width; width += sheet.w; height = Math.max(height, sheet.h); }
  const edge = new Float32Array(width * height).fill(TRACERY.reach);
  const run = new Float32Array(width * height);
  const span = Math.ceil(TRACERY.reach * k) + 1;
  for (const sheet of sheets) {
    const tx = u => (u + sheet.half) * k + TRACERY.pad - 0.5, ty = v => v * k + TRACERY.pad - 0.5;
    for (const [x0, y0, x1, y1, half, last, r0, r1] of sheet.strokes) {
      const ax = tx(x0), ay = ty(y0), bx = tx(x1) - ax, by = ty(y1) - ay;
      const bb = bx * bx + by * by || 1e-9;
      const i0 = Math.max(0, Math.floor(Math.min(ax, ax + bx)) - span), i1 = Math.min(sheet.w - 1, Math.ceil(Math.max(ax, ax + bx)) + span);
      const j0 = Math.max(0, Math.floor(Math.min(ay, ay + by)) - span), j1 = Math.min(sheet.h - 1, Math.ceil(Math.max(ay, ay + by)) + span);
      for (let j = j0; j <= j1; j++) {
        const row = j * width + sheet.x;
        for (let i = i0; i <= i1; i++) {
          const px = i - ax, py = j - ay;
          const h = Math.min(1, Math.max(0, (px * bx + py * by) / bb));
          const d = Math.hypot(px - bx * h, py - by * h) / k - (half + (last - half) * h);
          if (d < edge[row + i]) { edge[row + i] = d; run[row + i] = r0 + (r1 - r0) * h; }
        }
      }
    }
  }
  const data = new Uint16Array(width * height * 2);
  for (let i = 0; i < width * height; i++) {
    data[2 * i] = THREE.DataUtils.toHalfFloat(edge[i]);
    data[2 * i + 1] = THREE.DataUtils.toHalfFloat(run[i]);
  }
  const map = new THREE.DataTexture(data, width, height, THREE.RGFormat, THREE.HalfFloatType);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  // For each of the crystal's faces, what takes a point on it to its place in the map.
  const frames = hullPlanes.map((_, index) => {
    const flat = flats.find(f => f.index === index);
    if (!flat) return { u: [0, 0, 0, 0], v: [0, 0, 0, 0] };
    return {
      u: [...flat.across.clone().multiplyScalar(k / width).toArray(), (flat.sheet.x + TRACERY.pad + flat.sheet.half * k) / width],
      v: [...flat.along.clone().multiplyScalar(k / height).toArray(), (TRACERY.pad - flat.low * k) / height],
    };
  });
  return { map, frames, flats, sheets, width, height };
}

export function createCrystalShell(shared) {
  const hullPlanes = crystalPlanes();
  const plates = fracture(hullPlanes).map(buildPiece);
  const tracery = layTracery(hullPlanes);
  // Parting: every piece moves away from the core by a multiple of a point
  // of its own. The stone then only ever grows about its centre, and no piece
  // can meet another. (A branch is reckoned from nearer its root, or the
  // points would leave the crystal far behind.)
  let mean = 0;
  for (const plate of plates) {
    const root = plate.corners.reduce((a, q) => (V().addVectors(q, plate.home).lengthSq() < V().addVectors(a, plate.home).lengthSq() ? q : a)).clone().add(plate.home);
    plate.out = plate.kind === "stave" ? plate.home.clone() : root.lerp(plate.home, 0.3);
    if (plate.kind === "stave") mean += plate.out.length() / 6;
  }
  for (const plate of plates) plate.out.multiplyScalar(1 / mean);
  // How far a piece may turn on the spot for each unit the stone has parted,
  // and still not reach the piece across any of its cracks.
  plates.forEach(plate => {
    let gap = Infinity;
    for (const face of plate.cell.faces) {
      if (face.plane.other === undefined) continue;
      gap = Math.min(gap, face.plane.n.dot(V().subVectors(plates[face.plane.other].out, plate.out)));
    }
    plate.slack = Math.max(0, gap) / (2 * plate.radius);
  });

  // Every piece is drawn as the solid it is. Only the faces turned to the eye
  // are rasterised; what is seen in them is found by following the eye's ray
  // into the glass: it gathers the light the stone holds and the core sheds,
  // is mirrored wherever it meets a face past the critical angle, and leaves,
  // split into colours, to wherever it then points.
  //
  // Seated, the eighteen pieces are in optical contact and the ray is followed
  // through the whole crystal; the cracks between them are not surfaces. Once
  // they part, each is followed through its own body.
  //
  // Added to that: a rounded bevel along every true edge, and light escaping
  // along the cracks.
  const CELL_MAX = Math.max(...plates.map(plate => plate.cell.faces.length));
  const hull = /* glsl */`
    // Outward normal and distance from the centre of each of its faces.
    const int RC_FACES = ${hullPlanes.length};
    const vec4 RC_PLANE[${hullPlanes.length}] = vec4[${hullPlanes.length}](${hullPlanes.map(q => `vec4(${[q.n.x, q.n.y, q.n.z, q.d].map(v => v.toFixed(5)).join(", ")})`).join(", ")});
    const int RC_WALLS = ${Math.max(CELL_MAX, hullPlanes.length)};
    const float RC_BEVEL = 0.020;     // width of the arris along every true edge
    const float RC_IOR = 1.70;
    const float RC_F0 = 0.0672;
    // What takes a point on each face to its place in the map of the tracery.
    const vec4 RC_INLAY_U[${hullPlanes.length}] = vec4[${hullPlanes.length}](${tracery.frames.map(f => `vec4(${f.u.map(v => v.toFixed(7)).join(", ")})`).join(", ")});
    const vec4 RC_INLAY_V[${hullPlanes.length}] = vec4[${hullPlanes.length}](${tracery.frames.map(f => `vec4(${f.v.map(v => v.toFixed(7)).join(", ")})`).join(", ")});
  `;
  const declarations = /* glsl */`
    uniform vec3 uEnergy;
    uniform vec3 uCorePos;
    uniform float uFrame;
    uniform float uPower;
    uniform float uFlowPhase;
    uniform float uVein;
    uniform float uFlash;
    uniform float uCharge;
    uniform float uSelf;
    uniform float uSeed;
    uniform float uContact;
    uniform vec3 uBody;
    uniform vec3 uHome;
    uniform float uHeart;
    uniform float uPulse;
    uniform vec4 uCell[${CELL_MAX}];  // this piece's own faces, as the crystal's are given above
    uniform int uCellN;
    uniform vec3 uCoreAt;             // the core, as this piece sees it
    uniform sampler2D uInlay;
    varying vec3 vEdge;
    varying vec3 vCrack;
    varying float vOuter;
    centroid varying vec3 vCrystal;
    centroid varying vec3 vWorldP;
    varying vec3 vIn0;
    varying vec3 vIn1;
    varying vec3 vIn2;
    varying vec3 vOut;
    // (Edge distance and position are taken inside the face even on a pixel it
    // only partly covers: read past its rim, the ray would start outside the glass.)
    ${hull}
    float rcPath = 0.24;
    bool rcFront = true;
    // Distance to the nearest edge that is, as things stand, an edge.
    float rcEdge = 9.0;
    float rcJoint = 0.0;
    // Where and in which direction the eye's ray enters the glass (in the
    // crystal's frame), and how much of it gets in.
    vec3 rcFrom = vec3(0.0);
    vec3 rcDir = vec3(0.0, 0.0, -1.0);
    float rcEntry = 0.0;
    float rcHash(vec3 p) {
      p = fract(p * 0.3183099 + 0.1);
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }
    float rcNoise(vec3 x);
    // --- The tracery ---
    const vec3 RC_GOLD = vec3(1.0, 0.77, 0.34);     // what gold leaf mirrors
    const vec3 RC_GLORY = vec3(1.0, 0.78, 0.42);    // the light it is lit by
    // Given a point on one of the crystal's faces and that face's outward
    // normal, in the crystal's frame: how far the point is from the edge of
    // the nearest line of the inlay (less than nothing inside one), and how
    // far that line lies from the centre of the face's halo.
    vec2 rcInlay(vec3 p, vec3 n) {
      int face = 0;
      float most = -2.0;
      for (int i = 0; i < RC_FACES; i++) {
        float facing = dot(n, RC_PLANE[i].xyz);
        if (facing > most) { most = facing; face = i; }
      }
      vec4 at = vec4(p, 1.0);
      return textureLod(uInlay, vec2(dot(at, RC_INLAY_U[face]), dot(at, RC_INLAY_V[face])), 0.0).rg;
    }
    // The light that goes out along it from the halo: one slow swell after
    // another, each rising and falling away like a struck bell…
    float rcSwell(float s) {
      float beat = pow(fract(s / 1.5 - uFlowPhase * 0.4), 2.2);
      float crest = sin(3.14159 * beat);
      return crest * crest * crest * crest;
    }
    // …over what stands in the gold all the time, which is most in the halo
    // itself; and the halo flares for every token.
    // (x: what stands; y: what is passing.) Driven hard, the light no longer
    // dies away between swells: what is left surges and gutters.
    vec2 rcCurrent(float s) {
      float strain = smoothstep(0.55, 1.1, uVein);
      float surge = strain * rcNoise(vec3(s * 5.0 - uFlowPhase * 1.1, uFlowPhase * 0.7, 3.7));
      return vec2(0.02 + 0.05 * uVein + (0.05 + 0.28 * uPower) * exp(-s * s / 0.12) + 0.5 * surge * surge,
        (0.2 + 1.0 * uPower * uPower) * rcSwell(s) + 1.2 * uPulse * exp(-s / 0.45) + 0.8 * uFlash);
    }
    // What of it shows at this pixel: the line itself, the glow about it, and
    // how far out from the halo it lies.
    float rcEtch = 0.0;
    float rcHalo = 0.0;
    float rcRun = 0.0;
    float rcLean = 0.0;       // which way the line's own surface leans here: toward the key lamp, or away
    vec3 rcWorldN = vec3(0.0, 0.0, 1.0);
    float rcNoise(vec3 x) {
      vec3 i = floor(x), f = fract(x);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(mix(rcHash(i), rcHash(i + vec3(1, 0, 0)), f.x),
                     mix(rcHash(i + vec3(0, 1, 0)), rcHash(i + vec3(1, 1, 0)), f.x), f.y),
                 mix(mix(rcHash(i + vec3(0, 0, 1)), rcHash(i + vec3(1, 0, 1)), f.x),
                     mix(rcHash(i + vec3(0, 1, 1)), rcHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
    }
  `;
  const relief = /* glsl */`
    {
      // Which side of the face is seen. (The winding is flipped for back-side
      // passes, so this is taken from the face's own outward normal.)
      rcFront = dot(vOut, vViewPosition) > 0.0;
      // Only the faces turned to the eye are drawn.
      if (!rcFront) discard;
      // The faces a crack runs between, and the wall about the core. While the
      // pieces sit together these are no surfaces of the glass: all that can
      // be seen of one, down a crack that has opened a hair, is the core's
      // light standing in the gap.
      rcJoint = vOuter < 0.75 ? smoothstep(0.3, 0.7, uContact) : 0.0;
      // A rounded bevel along every edge. Each edge tilts the normal away
      // from the face by the slope of the rounding at this distance from it.
      // A crack between seated pieces is no edge of the crystal: it is given
      // its bevel only as the pieces part.
      vec3 rcReal = 1.0 - vCrack * uContact;
      // (Never narrower than the picture can hold: a bevel thinner than a
      // pixel breaks up into beads along the edge.)
      vec3 rcGrain = fwidth(vEdge);
      vec3 rcRim = (1.0 - clamp(vEdge / max(vec3(RC_BEVEL), 1.6 * rcGrain), 0.0, 1.0)) * rcReal;
      // (The bevel turns what the face mirrors. What is seen through the face
      // is taken through the face as cut: across a rounding a few pixels wide
      // the view inside would swing through half the stone, and break up into
      // beads along every edge.)
      vec3 rcCut = normal;
      normal = normalize(normal - 1.1 * (vIn0 * rcRim.x + vIn1 * rcRim.y + vIn2 * rcRim.z));
      vec3 rcOff = vEdge + 9.0 * (1.0 - rcReal);
      rcEdge = min(rcOff.x, min(rcOff.y, rcOff.z));
      // The tracery, if this is one of the crystal's own faces. (No line is
      // drawn finer than the picture can hold.)
      rcWorldN = inverseTransformDirection(rcCut, viewMatrix);
      if (vOuter > 0.75) {
        vec2 rcWire = rcInlay(vCrystal, normalize((vec4(rcWorldN, 0.0) * modelMatrix).xyz));
        float rcDot = max(rcGrain.x, max(rcGrain.y, rcGrain.z));
        float rcGrow = max(0.0, 0.6 * rcDot - ${TRACERY.hair.toFixed(4)});
        rcEtch = 1.0 - smoothstep(rcGrow - 0.7 * rcDot, rcGrow + 0.7 * rcDot, rcWire.x);
        rcHalo = max(0.0, exp(-max(rcWire.x, 0.0) / 0.03) - ${Math.exp(-TRACERY.reach / 0.03).toFixed(4)});
        rcRun = rcWire.y;
        // (The leaf has some body: it stands a little proud of the glass and
        // is rounded, so the side of a line turned to the key lamp, up and to
        // the left, is the brighter.)
        vec2 rcSlope = vec2(dFdx(rcWire.x), dFdy(rcWire.x));
        rcLean = dot(rcSlope, vec2(-0.6, 0.8)) / max(length(rcSlope), 1e-7);
      }
      // The eye's ray, bent into the glass.
      vec3 rcEye = normalize(vViewPosition);
      vec3 rcBent = refract(-rcEye, rcCut, 1.0 / RC_IOR);
      rcDir = normalize((vec4(inverseTransformDirection(rcBent, viewMatrix), 0.0) * modelMatrix).xyz);
      rcFrom = vCrystal + rcDir * 0.006;
      rcEntry = 1.0 - (RC_F0 + (1.0 - RC_F0) * pow(1.0 - clamp(dot(rcCut, rcEye), 0.0, 1.0), 5.0));
    }
  `;
  const conduction = /* glsl */`
    {
      float rcToCore = length(vWorldP - uCorePos);
      float rcStroke = clamp(uSelf / 0.55, 0.0, 1.0);
      // Light escapes along the cracks between seated pieces. A loose piece's
      // every edge is its own: it glows with what the core throws on it, and
      // with whatever charge the piece carries.
      vec3 rcLeak = max(vEdge, 0.0) + 9.0 * (1.0 - max(vCrack, vec3(1.0 - uContact)));
      vec3 rcLine = exp(-rcLeak / max(vec3(0.014), 1.4 * fwidth(vEdge))) + 0.22 * exp(-rcLeak / 0.06);
      float rcSeam = max(rcLine.x, max(rcLine.y, rcLine.z));
      // What the core throws into the cracks: strongest by the core, gone by the tips.
      vec3 rcGap = uEnergy * uPower * 1.1 / (0.35 + rcToCore * rcToCore);
      // (Along the cracks, too, the light goes out from the core in waves.)
      float rcWave = rcSwell(length(vCrystal));
      totalEmissiveRadiance += uEnergy * rcSeam * (
        uContact * uVein * uPower * (0.05 + 0.35 * rcWave)
        + (1.0 - uContact) * 0.35 * uPower / (0.25 + rcToCore * rcToCore)
        + 0.9 * uFlash + (0.22 + 0.25 * uPower) * rcStroke + 1.4 * uCharge)
        + uContact * rcSeam * uVein * rcGap * (0.15 + 0.4 * rcWave);
      // The faces inside a crack stand in that light.
      if (vOuter < 0.75) totalEmissiveRadiance += rcGap * mix(0.3, 1.0, rcJoint) + uEnergy * 0.6 * uFlash * rcJoint;
      // The tracery. It is gold leaf, and gold is metal: with no light in it
      // it shows what it mirrors of the lamps, so a whole face of it kindles
      // and goes dark again as the crystal turns; and it stands in the core's
      // light. The light that goes out along it is added to that, and spills
      // a little into the glass to either side.
      #ifdef USE_TRANSMISSION
      if (rcEtch + rcHalo > 0.002) {
        vec3 rcFacing = normalize(cameraPosition - vWorldP);
        vec3 rcGilt = RC_GOLD * (0.78 + 0.42 * rcLean) * (0.8 * rcLamps(reflect(-rcFacing, rcWorldN), 0.3)
          + 0.28 * rcLamps(rcWorldN, 1.0) + uEnergy * uPower * 0.25 / (0.3 + rcToCore * rcToCore));
        vec2 rcLive = rcCurrent(rcRun) + vec2(0.14 * rcStroke, 1.5 * uCharge);
        vec3 rcShine = mix(uEnergy, RC_GLORY, 0.8);
        totalEmissiveRadiance += rcEtch * rcGilt
          + rcShine * (rcEtch * (rcLive.x + rcLive.y) + 0.13 * rcHalo * (0.4 * rcLive.x + rcLive.y));
      }
      #endif
    }
  `;
  const inside = /* glsl */`
    {
      // A bevel narrower than a pixel would sparkle; widen its highlight instead.
      vec3 rcTurn = max(abs(dFdx(normal)), abs(dFdy(normal)));
      material.roughness = min(1.0, material.roughness + 0.7 * max(max(rcTurn.x, rcTurn.y), rcTurn.z));
    }
  `;
  const solid = /* glsl */`
    #ifdef USE_TRANSMISSION
    // Healed fractures: a few flat sheets lying obliquely in the stone, each
    // a normal and a distance from the centre. They are the only flaws it
    // has, and they are where its light shows.
    const vec4 RC_FLAW[4] = vec4[4](
      vec4(0.5488, 0.6187, 0.5621, 0.26), vec4(-0.7006, 0.3503, 0.6217, -0.30),
      vec4(0.2494, -0.7981, -0.5487, 0.62), vec4(-0.3015, 0.9045, 0.3015, 0.98));
    const float RC_SPREAD = 0.008;    // how far red and blue part on leaving
    // From a point inside the glass (the whole crystal, or this piece of it):
    // how far along a ray to the face it leaves by, and that face's outward normal.
    float rcExit(vec3 o, vec3 d, bool whole, out vec3 n) {
      float t = 1e3;
      n = vec3(0.0, 1.0, 0.0);
      int count = whole ? RC_FACES : uCellN;
      for (int i = 0; i < RC_WALLS; i++) {
        if (i >= count) break;
        vec4 face = whole ? RC_PLANE[i] : uCell[i];
        float along = dot(d, face.xyz);
        if (along > 1e-5) {
          float reach = (face.w - dot(o, face.xyz)) / along;
          if (reach < t) { t = reach; n = face.xyz; }
        }
      }
      return max(t, 0.0);
    }
    // What a ray sees once it is out of the crystal. The lamps of the studio
    // come from the environment; the wall behind, and whatever stands before
    // it, from the picture the camera has already drawn of them.
    vec3 rcLamps(vec3 heading, float blur) {
      vec3 sky = vec3(0.0);
      #ifdef ENVMAP_TYPE_CUBE_UV
        sky = textureCubeUV(envMap, envMapRotation * heading, blur).rgb * envMapIntensity;
        // A lamp filling a whole facet would be a blank white card: its
        // brightness is rolled off, so it stays a lamp with a shape.
        sky /= 1.0 + 0.55 * max(sky.r, max(sky.g, sky.b));
      #endif
      return sky;
    }
    vec3 rcSky(vec3 at, vec3 d, float blur) {
      vec3 heading = normalize((modelMatrix * vec4(d, 0.0)).xyz);
      vec3 sky = rcLamps(heading, blur);
      vec3 world = (modelMatrix * vec4(at - uHome, 1.0)).xyz;
      float reach = (-5.2 - world.z) / min(heading.z, -1e-3);
      vec4 clip = projectionMatrix * viewMatrix * vec4(world + heading * reach, 1.0);
      vec2 uv = clip.xy / max(clip.w, 1e-3) * 0.5 + 0.5;
      float margin = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
      float seen = smoothstep(0.02, 0.3, -heading.z) * smoothstep(0.0, 0.06, margin);
      if (seen > 0.0) sky += seen * textureLod(transmissionSamplerMap, uv, 1.0).rgb;
      return sky;
    }
    vec3 rcTrace(vec3 o, vec3 d, bool whole) {
      vec3 light = vec3(0.0);
      vec3 through = vec3(1.0);
      vec3 absorb = -log(clamp(uBody, 0.02, 1.0)) / 1.1;
      // The stone holds a little light of its own, more the harder it is
      // driven: every stretch of glass the ray crosses adds to what is seen,
      // so the thick of the crystal glows and its points stay clear.
      vec3 held_light = uEnergy * (0.012 + 0.030 * uPower + 0.11 * uSelf + 0.8 * uCharge + 0.25 * uFlash);
      bool held = true;
      for (int bounce = 0; bounce < 5; bounce++) {
        vec3 n;
        float t = rcExit(o, d, whole, n);
        vec3 oc = o - uCoreAt;
        float mid = -dot(oc, d);
        float miss = max(dot(oc, oc) - mid * mid, 0.0);
        if (bounce < 2) {
          for (int k = 0; k < 4; k++) {
            vec4 sheet = RC_FLAW[k];
            float along = dot(d, sheet.xyz);
            float reach = (sheet.w - dot(o, sheet.xyz)) / (abs(along) < 1e-4 ? 1e-4 : along);
            if (reach <= 0.0 || reach >= t) continue;
            vec3 here = o + d * reach;
            // A fracture is a patch, not a whole plane, and its surface is a
            // fingerprint of fine ripples.
            float spot = rcNoise(here * 2.1 + float(k) * 9.1);
            float grain = rcNoise(here * vec3(13.0, 8.0, 13.0) + float(k) * 3.7);
            float film = smoothstep(0.52, 0.74, spot + 0.16 * grain) * (0.4 + 0.6 * grain);
            if (film < 0.004) continue;
            // Seen edge-on it is nearly a mirror; face-on, nearly nothing.
            float glance = 1.0 - abs(along);
            glance *= glance;
            // A film thin enough to split light: its colour turns with the angle.
            vec3 hue = 0.5 + 0.5 * cos(6.2831853 * (1.6 * spot + 1.1 * abs(along) + 0.21 * float(k) + vec3(0.0, 0.33, 0.67)));
            vec3 tint = mix(vec3(1.0), hue, 0.45);
            float lamp = uPower / (0.08 + dot(here - uCoreAt, here - uCoreAt));
            vec3 mirrored = normalize((modelMatrix * vec4(reflect(d, sheet.xyz), 0.0)).xyz);
            light += through * film * tint * (
              uEnergy * lamp * (0.05 + 0.25 * glance) * (0.6 + 1.4 * uVein)
              + rcLamps(mirrored, 0.25) * (0.03 + 0.5 * glance));
            through *= 1.0 - 0.35 * film * (0.3 + 0.7 * glance);
          }
        }
        // Even clear stone scatters a little of the light passing through it,
        // and the core's light falls off with the square of the distance:
        // gathered along this stretch of the ray, that has a closed form.
        // (Twice over: a tight glow close about the star, and a broad one
        // that fills the body.)
        float tight = sqrt(miss + 0.004), wide = sqrt(miss + 0.10);
        // (Mirrored in a facet, the tight glow is let fade: a stone full of
        // little lamps is a chandelier, not a crystal.)
        light += through * uEnergy * uPower * (
          (bounce == 0 ? 0.010 : 0.0025) * (atan((t - mid) / tight) + atan(mid / tight)) / tight
          + (bounce == 0 ? 0.034 : 0.014) * (atan((t - mid) / wide) + atan(mid / wide)) / wide);
        light += through * held_light * t;
        through *= exp(-absorb * t);
        vec3 at = o + d * t;
        // The tracery of the far faces is seen from inside, straight through
        // the stone: faintly, and softened by the depth of glass between.
        // (Not again in every facet: that would fill the stone with wire.)
        if (whole && bounce == 0) {
          vec2 wire = rcInlay(at, n);
          float cut = 1.0 - smoothstep(-0.003, 0.022, wire.x);
          if (cut > 0.0) {
            vec3 to = at - uCoreAt;
            vec2 live = rcCurrent(wire.y);
            light += through * mix(uEnergy, RC_GLORY, 0.8) * cut * 0.09 * (live.x + live.y + uPower * 0.06 / (0.3 + dot(to, to)));
          }
        }
        // Leaving for air: past the critical angle nothing leaves at all.
        float mirror = 1.0;
        vec3 green = refract(d, -n, RC_IOR);
        if (dot(green, green) > 0.0) {
          mirror = RC_F0 + (1.0 - RC_F0) * pow(1.0 - clamp(dot(green, n), 0.0, 1.0), 5.0);
          vec3 red = refract(d, -n, RC_IOR - RC_SPREAD);
          vec3 blue = refract(d, -n, RC_IOR + RC_SPREAD);
          // (Each mirror the ray has met leaves the lamps a little softer.)
          float blur = 0.05 + 0.06 * float(bounce);
          vec3 seen = rcSky(at, green, blur);
          seen.r = rcSky(at, red, blur).r;
          if (dot(blue, blue) > 0.0) seen.b = rcSky(at, blue, blur).b;
          light += through * (1.0 - mirror) * seen;
        }
        through *= mirror;
        if (max(through.r, max(through.g, through.b)) < 0.012) { held = false; break; }
        d = reflect(d, n);
        o = at - n * 0.002;
      }
      // Whatever is still inside after that leaves the way it is going.
      if (held) light += through * rcSky(o, d, 0.35);
      return light;
    }
    #endif
  `;
  const transmission = THREE.ShaderChunk.transmission_fragment.replace("material.thickness = thickness;", "material.thickness = rcPath;") + /* glsl */`
    #ifdef USE_TRANSMISSION
    {
      // What is seen through the face replaces the stock refraction outright.
      float rcWhole = vOuter > 0.75 ? uContact : 0.0;
      vec3 rcSeen = vec3(0.0);
      if (rcJoint < 0.999) {
        if (rcWhole < 0.999) rcSeen += (1.0 - rcWhole) * rcTrace(rcFrom, rcDir, false);
        if (rcWhole > 0.001) rcSeen += rcWhole * rcTrace(rcFrom, rcDir, true);
      }
      // (Gold leaf lets nothing of the inside through.)
      totalDiffuse = (1.0 - rcJoint) * (1.0 - 0.9 * rcEtch) * rcEntry * rcSeen;
      totalSpecular *= 1.0 - rcJoint;
    }
    #endif
  `;
  if (!transmission.includes("rcPath")) throw new Error("transmission chunk changed");

  const group = new THREE.Group();
  plates.forEach((plate, index) => {
    const own = {
      uHome: { value: plate.home },
      uCharge: { value: 0 },
      uSelf: { value: 0 },
      uSeed: { value: index * 3.17 },
      uContact: { value: 0 },
      uCell: { value: Array.from({ length: CELL_MAX }, (_, k) => {
        const face = plate.cell.faces[k];
        return face ? new THREE.Vector4(face.plane.n.x, face.plane.n.y, face.plane.n.z, face.plane.d) : new THREE.Vector4(0, 1, 0, 1e3);
      }) },
      uCellN: { value: plate.cell.faces.length },
      uCoreAt: { value: new THREE.Vector3() },
    };
    const material = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0,
      roughness: 0.03,
      transmission: 1,
      ior: 1.55,
      thickness: 0.24,
      dispersion: 3.0,
      attenuationColor: shared.uBody.value,
      attenuationDistance: 1.6,
      specularIntensity: 1,
      envMapIntensity: 1.5,
      side: THREE.DoubleSide,
    });
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, {
        uEnergy: shared.uEnergy, uCorePos: shared.uCorePos, uPower: shared.uPower, uFrame: shared.uFrame,
        uFlowPhase: shared.uFlowPhase, uVein: shared.uVein, uFlash: shared.uFlash,
        uBody: shared.uBody, uHeart: shared.uHeart, uPulse: shared.uPulse,
        uInlay: { value: tracery.map },
      }, own);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
          attribute vec3 aEdge;
          attribute vec3 aCrack;
          attribute float aOuter;
          attribute vec3 aIn0;
          attribute vec3 aIn1;
          attribute vec3 aIn2;
          uniform vec3 uHome;
          varying vec3 vEdge;
          varying vec3 vCrack;
          varying float vOuter;
          varying vec3 vIn0;
          varying vec3 vIn1;
          varying vec3 vIn2;
          varying vec3 vOut;
          centroid varying vec3 vCrystal;
          centroid varying vec3 vWorldP;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vEdge = aEdge;
          vCrack = aCrack;
          vOuter = aOuter;
          vIn0 = normalMatrix * aIn0;
          vIn1 = normalMatrix * aIn1;
          vIn2 = normalMatrix * aIn2;
          vOut = normalMatrix * normal;
          vCrystal = position + uHome;
          vWorldP = (modelMatrix * vec4(position, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${declarations}`)
        .replace("#include <clipping_planes_pars_fragment>", `#include <clipping_planes_pars_fragment>\n${solid}`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${relief}`)
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${conduction}`)
        .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>\n${inside}`)
        // A facet that mirrors a lamp shows the lamp, not a point of infinite
        // brightness: analytic lights are held to what a softbox would give.
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(5.0));
          // A flat face turned the right way mirrors a whole lamp and burns out
          // to a blank white card. Its table is held to a bright silver, which
          // keeps the grain of the face; the bevels keep their glint. A plate
          // standing alone is all table, and is held lower still.
          float rcFlat = smoothstep(RC_BEVEL, 2.2 * RC_BEVEL, rcEdge);
          float rcAlone = clamp(uSelf / 0.55, 0.0, 1.0);
          reflectedLight.indirectSpecular = min(reflectedLight.indirectSpecular,
            vec3(mix(mix(5.0, 0.85, rcFlat), mix(3.0, 0.8, rcFlat), rcAlone)));`)
        .replace("#include <transmission_fragment>", transmission)
        // A glint finer than a pixel, many times brighter than white, lands on
        // one pixel in three along a slanting edge and reads as a string of
        // beads. Past a knee the stone's brightness is rolled off: bright
        // enough to bloom, never enough to bead.
        .replace("#include <opaque_fragment>", `{
            float rcPeak = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
            if (rcPeak > 1.6) outgoingLight *= (1.6 + (rcPeak - 1.6) / (1.0 + (rcPeak - 1.6) / 1.8)) / rcPeak;
          }
          #include <opaque_fragment>`);
    };
    const mesh = new THREE.Mesh(plate.geometry, material);
    mesh.castShadow = true;
    group.add(mesh);
    plate.node = mesh;
    plate.material = material;
    plate.uniforms = own;
  });
  return { group, plates, tracery };
}
