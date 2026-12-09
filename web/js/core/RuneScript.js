import * as THREE from "../../vendor/three.module.min.js";

// The script the plates write. Every rune is one stave with two branches, the
// way the plates come off the crystal: one prism plate and the two termination
// plates above and below it.
//
// A branch is { at, angle }:
//   at     — where it leaves the stave, -1 (foot) … 1 (head)
//   angle  — degrees from the stave's upward direction; positive grows to the
//            right of the stave, negative to the left
//
// Every branch stands at 45 degrees to its stave, rising or falling, so the six
// runes read as one hand of writing.
//
// The plates are solid glass, so a branch never passes through the stave: it
// is set against the stave's flank, its root just clear of it. Two branches on
// the same side are kept far enough apart that they cannot meet, and no glyph
// reaches into the rune beside it, whichever glyph that is: not even seen
// straight on, so a rune may lift or sink out of the ring's plane freely.
export const GLYPHS = [
  [{ at: 0.5, angle: 45 }, { at: -0.5, angle: 45 }],      // two flags
  [{ at: 1.0, angle: 135 }, { at: 0.0, angle: 135 }],     // two falling flags
  [{ at: 1.0, angle: 135 }, { at: 1.0, angle: -135 }],    // spear
  [{ at: 0.0, angle: 45 }, { at: 0.0, angle: -45 }],      // elk
  [{ at: 0.5, angle: 135 }, { at: 0.5, angle: -135 }],    // root
  [{ at: 0.5, angle: 45 }, { at: 0.0, angle: 135 }],      // torch
  [{ at: 1.0, angle: 135 }, { at: -1.0, angle: -45 }],    // bolt
  [{ at: 0.5, angle: 45 }, { at: -0.5, angle: -135 }],    // need
  [{ at: -1.0, angle: -45 }, { at: -1.0, angle: 45 }],    // fork
  [{ at: 0.5, angle: 135 }, { at: -0.5, angle: -45 }],    // hail
  [{ at: 1.0, angle: -135 }, { at: -1.0, angle: 45 }],    // yew
  [{ at: 1.0, angle: 45 }, { at: 1.0, angle: -45 }],      // crown
];

export const RUNE_COUNT = 6;
export const RING_RADIUS = 3.0;
const CLEARANCE = 0.014; // the hairline between a branch's root and the stave
const REACH = 0.34;      // how far along the stave a branch's root can touch it

const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _d = new THREE.Vector3();
const _m = new THREE.Vector3();
const _n = new THREE.Vector3();
const _w = new THREE.Vector3();
const _anchor = new THREE.Vector3();
const _z = new THREE.Vector3(0, 0, 1);
const _basis = new THREE.Matrix4();
const _roll = new THREE.Quaternion();
const _staveQuat = new THREE.Quaternion();
const _stavePos = new THREE.Vector3();

// Flat pose of a plate laid along `dir` in the ring plane, edge-on to the
// viewer, with the plate's point `along` (on its long axis) at `at`.
function layFlat(plate, dir, at, along, outPosition, outQuaternion) {
  _m.crossVectors(_z, dir);
  outPosition.copy(at).addScaledVector(dir, -along).addScaledVector(_m, -plate.faceMid);
  _basis.makeBasis(dir, _m, _z);
  outQuaternion.setFromRotationMatrix(_basis).multiply(plate.frameInverse);
}

// Extent of a posed plate along an axis.
function reach(plate, position, quaternion, axis, lowest) {
  let best = lowest ? Infinity : -Infinity;
  for (const c of plate.corners) {
    const d = _w.copy(c).applyQuaternion(quaternion).add(position).dot(axis);
    best = lowest ? Math.min(best, d) : Math.max(best, d);
  }
  return best;
}

// Writes the pose of one plate inside the rune ring. The ring lies in the XY
// plane facing +Z; rune heads point away from the centre. The rune is laid out
// flat, then turned as one rigid piece about its stave by `roll`, so the turn
// can never push one stroke into another.
// `outNormal`, if given, receives the rune's own facing (its plane's normal).
export function runeStrokePose(plate, stave, rune, glyph, roll, outPosition, outQuaternion, outNormal) {
  const turn = Math.PI / 2 - (rune / RUNE_COUNT) * Math.PI * 2;
  _u.set(Math.cos(turn), Math.sin(turn), 0);     // up the stave
  _v.set(_u.y, -_u.x, 0);                        // to the stave's right
  runeAnchor(rune, _anchor);
  const staveMid = (stave.lmin + stave.lmax) / 2;
  layFlat(stave, _u, _anchor, staveMid, _stavePos, _staveQuat);

  if (plate.kind === "stave") {
    outPosition.copy(_stavePos);
    outQuaternion.copy(_staveQuat);
  } else {
    const branch = glyph[plate.kind === "upper" ? 0 : 1];
    const a = THREE.MathUtils.degToRad(branch.angle);
    _d.copy(_u).multiplyScalar(Math.cos(a)).addScaledVector(_v, Math.sin(a));
    _w.copy(_anchor).addScaledVector(_u, branch.at * stave.length * 0.5);
    layFlat(plate, _d, _w, plate.lmin, outPosition, outQuaternion);
    // Slide the branch sideways until its nearest corner clears the stave's
    // flank: the flank where the branch meets it, not the stave's widest part.
    // (The stave's `face` lies to the left of its upward direction.)
    const side = Math.sign(branch.angle) || 1;
    _n.copy(_v).multiplyScalar(side);
    const flank = _stavePos.dot(_n) + stave.side(staveMid + branch.at * stave.length * 0.5, REACH, -side);
    const root = reach(plate, outPosition, outQuaternion, _n, true);
    outPosition.addScaledVector(_n, flank - root + CLEARANCE);
  }

  rollRune(rune, roll, outPosition, outQuaternion, outNormal);
}

// Turns a pose laid out in the ring's plane about rune `rune`'s stave, as part
// of the one rigid piece.
export function rollRune(rune, roll, position, quaternion, outNormal) {
  const turn = Math.PI / 2 - (rune / RUNE_COUNT) * Math.PI * 2;
  _u.set(Math.cos(turn), Math.sin(turn), 0);
  runeAnchor(rune, _anchor);
  _roll.setFromAxisAngle(_u, roll);
  position.sub(_anchor).applyQuaternion(_roll).add(_anchor);
  quaternion.premultiply(_roll);
  outNormal?.copy(_z).applyQuaternion(_roll);
}

export function runeAnchor(rune, out) {
  const turn = Math.PI / 2 - (rune / RUNE_COUNT) * Math.PI * 2;
  return out.set(Math.cos(turn) * RING_RADIUS, Math.sin(turn) * RING_RADIUS, 0);
}
