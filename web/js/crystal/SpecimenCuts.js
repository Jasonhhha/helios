import * as THREE from "../../vendor/three.module.min.js";

const vec = (x, y, z) => new THREE.Vector3(x, y, z);
const up = vec(0, 1, 0);
const clearance = 0.004;

function through(point, direction) {
  const n = direction.clone().normalize();
  return new THREE.Vector4(n.x, n.y, n.z, -n.dot(point));
}

function reverse(plane) {
  return plane.clone().multiplyScalar(-1);
}

// Intersect the supporting half-spaces, then wind each surviving polygon
// outwards. The optics and contact solver receive the same trimmed faces.
function polyhedron(halfSpaces) {
  const normals = halfSpaces.map(p => vec(p.x, p.y, p.z));
  const vertices = [];
  const crossAB = vec(0, 0, 0), crossBC = vec(0, 0, 0), crossCA = vec(0, 0, 0);
  const point = vec(0, 0, 0);
  for (let a = 0; a < normals.length; a++) {
    for (let b = a + 1; b < normals.length; b++) {
      crossAB.crossVectors(normals[a], normals[b]);
      for (let c = b + 1; c < normals.length; c++) {
        const determinant = crossAB.dot(normals[c]);
        if (Math.abs(determinant) < 1e-8) continue;
        crossBC.crossVectors(normals[b], normals[c]);
        crossCA.crossVectors(normals[c], normals[a]);
        point.copy(crossBC).multiplyScalar(-halfSpaces[a].w)
          .addScaledVector(crossCA, -halfSpaces[b].w)
          .addScaledVector(crossAB, -halfSpaces[c].w).divideScalar(determinant);
        if (normals.some((n, i) => n.dot(point) + halfSpaces[i].w > 2e-7)) continue;
        if (!vertices.some(v => v.distanceToSquared(point) < 1e-14)) vertices.push(point.clone());
      }
    }
  }
  const positions = [], planes = [];
  for (const [i, normal] of normals.entries()) {
    const polygon = vertices.filter(v => Math.abs(normal.dot(v) + halfSpaces[i].w) < 5e-7);
    if (polygon.length < 3) continue;
    const center = polygon.reduce((v,p) => v.add(p), vec(0,0,0)).divideScalar(polygon.length);
    const tangent = vec(0,0,0).crossVectors(normal, Math.abs(normal.y) < 0.8 ? up : vec(1,0,0)).normalize();
    const across = vec(0,0,0).crossVectors(normal,tangent);
    const angle = p => Math.atan2(across.dot(p) - across.dot(center), tangent.dot(p) - tangent.dot(center));
    polygon.sort((a,b) => angle(a) - angle(b));
    planes.push(halfSpaces[i]);
    for (let j = 1; j < polygon.length - 1; j++) {
      for (const p of [polygon[0], polygon[j], polygon[j+1]]) positions.push(p.x, p.y, p.z);
    }
  }
  return { positions, planes };
}

// One continuous outline: a short, skewed prismatic belt and two unequal
// pyramidal terminations. Trimming selected corners of the belt produces
// narrow longitudinal facets that carry through to the apex of each crown.
function outside() {
  const perimeter = [
    [-.948,.018],[-.68,-.41],[-.06,-.586],[.69,-.44],
    [.95,-.025],[.71,.414],[.07,.611],[-.61,.462],
  ];
  const ring = [];
  for (let i=0; i<perimeter.length; i++) {
    const a = perimeter[i];
    if ([0,3,4,6].includes(i)) {
      for (const offset of [-1,1]) {
        const b = perimeter[(i+offset+perimeter.length)%perimeter.length];
        ring.push([a[0]*.934+b[0]*.066, a[1]*.934+b[1]*.066]);
      }
    } else {
      ring.push(a);
    }
  }
  const shoulder = ([x,z]) => vec(x, .43 + .11*x - .07*z, z);
  const haunch = ([x,z]) => vec(x, -.44 + .045*x + .09*z, z);
  const upper = vec(.045, 1.57, -.066), lower = vec(-.042, -1.558, .016);
  const faces = [];
  function face(a,b,c) {
    const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const p = through(a,normal);
    faces.push(p.w > 0 ? reverse(p) : p);
  }
  for (let i=0; i<ring.length; i++) {
    const a = ring[i], b = ring[(i+1)%ring.length];
    face(shoulder(a),shoulder(b),upper);
    face(shoulder(a),shoulder(b),haunch(a));
    face(haunch(a),haunch(b),lower);
  }
  // Tiny terminal cleavage facets put a finite polished surface on the two tips.
  faces.push(through(vec(.045,1.54,-.066),vec(.18,1,-.22)));
  faces.push(through(vec(-.042,-1.531,.016),vec(-.16,-1,.26)));
  return faces;
}

const center = vec(0,.03,0);
// The corners turn around a soft lozenge. The two short side returns keep the
// reveal faceted when the observer looks obliquely into the opening.
const opening = [[.026,.73],[-.557,.086],[-.558,-.091],[-.018,-.728],[.566,-.092],[.566,.100]];

function inset(plane, amount) {
  const shifted = plane.clone();
  shifted.w += amount;
  return shifted;
}

function windowSector(i) {
  const [ax,ay] = opening[i], [bx,by] = opening[(i+1)%opening.length];
  const a = vec(ax,center.y+ay,0);
  const outward = vec(by-ay, ax-bx, 0).normalize();
  const inside = outward.clone().negate();
  const lip = (z,slope) => through(vec(a.x,a.y,z),vec(inside.x,inside.y,slope));
  return [
    inset(through(center,vec(ay,-ax,0)),clearance/2),
    inset(through(center,vec(-by,bx,0)),clearance/2),
    lip(0,0),        // the short bore through the waist
    lip(.13,.23),    // inner gallery
    lip(.31,.54),    // outward-facing polished bevel
    lip(-.12,-.22),  // rear gallery, slightly narrower than the front
  ];
}

// A bevel along a fracture is a real additional plane. Only edges shared by
// that fracture and a visible exterior facet receive this narrow polish.
function bevelFracture(shape, face, outerPlanes, width) {
  const planes = shape.planes;
  if (!planes.includes(face)) return shape;
  const trims = [];
  for (const surface of planes) {
    if (surface.z < .22 || !outerPlanes.includes(surface)) continue;
    let edge = null;
    for (let i = 0; i < shape.positions.length; i += 3) {
      const v = vec().fromArray(shape.positions,i);
      if (Math.abs(v.dot(face)+face.w) > 1e-6 || Math.abs(v.dot(surface)+surface.w) > 1e-6) continue;
      if (!edge) edge=v;
      else if (v.distanceToSquared(edge) > 0.003) {
        const sum = face.clone().add(surface);
        sum.w += width;
        sum.multiplyScalar(1 / Math.hypot(sum.x,sum.y,sum.z));
        trims.push(sum);
        break;
      }
    }
  }
  return trims.length ? polyhedron([...planes,...trims]) : shape;
}

export function buildSpecimenCuts() {
  const outer = outside();
  const pieces = [];
  function cut(sector, joints, role, tier, axis, step = 0) {
    const skin = outer.map(p => {
      // Short growth ledges at the terminations interrupt two longitudinal
      // faces; the bordering leaf retains the parent crystal's full surface.
      const recess = Math.max(0, p.z) * (p.y > .07 || p.y < -.06 ? 1 : .42);
      return step ? inset(p,step*recess) : p;
    });
    let shape = polyhedron([...skin,...windowSector(sector),...joints]);
    for (const joint of joints) shape = bevelFracture(shape,joint,skin,.013);
    // Facets share construction planes only while the bevels are being cut.
    // The renderer translates each finished stone's optical planes into its own frame.
    pieces.push({positions: shape.positions, planes: shape.planes.map(p => p.clone()),
      role, tier, growthAxis: vec(...axis).normalize()});
  }
  const fracture = (point, normal) => through(vec(...point),vec(...normal));
  const part = (plane, side) => inset(side ? reverse(plane) : plane, clearance/2);

  // These front leaves cross the crown at different angles. Their narrow
  // polished seams terminate at the inner reveal instead of encircling the gem.
  const northwest = fracture([-.34,.88,.235],[-.82,.30,.74]);
  const northeast = fracture([.36,.85,.215],[.77,.22,.81]);
  cut(5,[part(northeast,true)],'spear',0,[.27,.96,.12]);
  cut(5,[part(northeast,false)],'twin',1,[.26,.95,-.19],.024);
  cut(0,[part(northwest,true)],'blade',0,[-.20,.97,.12],.012);
  cut(0,[part(northwest,false)],'twin',1,[-.22,.96,-.18]);

  // Continuous side rails provide a return in profile, with no stone crossing
  // the centerline of the open chamber.
  cut(1,[],'blade',1,[-.96,.18,-.04],.012);
  cut(4,[],'blade',1,[.97,.16,.02]);

  // The lower halves meet at an oblique keystone seam. Two small rear leaves
  // interlock above that seam, while the last two pieces close the lower tip.
  const westKeel = fracture([-.25,-.87,.015],[-.28,1,.22]);
  const eastKeel = fracture([.25,-.87,-.035],[-.28,1,.22]);
  const southwest = fracture([-.49,-.39,.18],[-.47,-.55,.80]);
  const southeast = fracture([.45,-.43,.24],[.60,-.41,.86]);
  cut(2,[part(westKeel,true),part(southwest,true)],'blade',1,[-.67,-.71,.12]);
  cut(2,[part(westKeel,true),part(southwest,false)],'twin',2,[-.52,-.83,-.16],.019);
  cut(3,[part(eastKeel,true),part(southeast,true)],'blade',1,[.63,-.74,.16],.014);
  cut(3,[part(eastKeel,true),part(southeast,false)],'twin',2,[.51,-.84,-.15]);
  cut(2,[part(westKeel,false)],'root',2,[-.11,-.99,.04]);
  cut(3,[part(eastKeel,false)],'root',2,[.08,-.99,-.05],.010);
  return pieces;
}
