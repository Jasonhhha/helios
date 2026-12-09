import * as THREE from "../../vendor/three.module.min.js";

// Each row is a convex mineral's supporting planes in world space. Unused
// columns have a zero normal and a negative offset, an unrestricted half-space.
export function createOpposingFacetField(shards, group) {
  const faceCount = Math.max(...shards.map(s => s.cutPlanes.length));
  const values = new Float32Array(shards.length * faceCount * 4);
  for (let i = 3; i < values.length; i += 4) values[i] = -1;
  const texture = new THREE.DataTexture(values, faceCount, shards.length, THREE.RGBAFormat, THREE.FloatType);
  const bounds = shards.map(({ mesh }) => {
    mesh.geometry.computeBoundingSphere();
    return new THREE.Vector4();
  });
  const previousMatrices = shards.map(() => new THREE.Matrix4());
  let initialized = false;
  const normalMatrix = new THREE.Matrix3();
  const plane = new THREE.Plane();
  const sphere = new THREE.Sphere();

  function update() {
    group.updateWorldMatrix(true, true);
    let changed = false;
    for (const shard of shards) {
      const world = shard.mesh.matrixWorld;
      const previous = previousMatrices[shard.index];
      if (initialized && previous.equals(world)) continue;
      previous.copy(world);
      changed = true;
      sphere.copy(shard.mesh.geometry.boundingSphere).applyMatrix4(world);
      bounds[shard.index].set(sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius);
      normalMatrix.getNormalMatrix(world);
      for (let i = 0; i < shard.cutPlanes.length; i++) {
        const local = shard.cutPlanes[i];
        plane.normal.set(local.x, local.y, local.z);
        plane.constant = local.w;
        plane.applyMatrix4(world, normalMatrix);
        const offset = (shard.index * faceCount + i) * 4;
        plane.normal.toArray(values, offset);
        values[offset + 3] = plane.constant;
      }
    }
    if (changed) texture.needsUpdate = true;
    initialized = true;
  }

  return { texture, bounds, faceCount, update };
}

export const opposingFacetOptics = /* glsl */ `
  uniform highp sampler2D opposingPlanes;
  uniform vec4 shardBounds[STONE_COUNT];
  uniform int primaryStone;

  bool enterStone(int stone, vec3 origin, vec3 ray, float depthPlane, inout float nearest, out vec3 entryNormal) {
    float entry = -10.0;
    float exit = 10.0;
    for (int i = 0; i < CUT_COUNT; i++) {
      vec4 plane = texelFetch(opposingPlanes, ivec2(i, stone), 0);
      float side = dot(plane.xyz, origin) + plane.w;
      float velocity = dot(plane.xyz, ray);
      if (abs(velocity) < 0.00001) {
        if (side > 0.00001) return false;
      } else {
        float t = -side / velocity;
        if (velocity > 0.0) {
          exit = min(exit, t);
        } else if (t > entry) {
          entry = t;
          entryNormal = plane.xyz;
        }
      }
      if (exit <= max(entry, 0.0001) || entry >= nearest) return false;
    }
    if (entry <= max(0.0001, depthPlane) || entry >= nearest) return false;
    nearest = entry;
    return true;
  }

  float leaveStone(int stone, vec3 origin, vec3 ray, out vec3 exitNormal) {
    float travel = 10.0;
    exitNormal = -ray;
    for (int i = 0; i < CUT_COUNT; i++) {
      vec4 plane = texelFetch(opposingPlanes, ivec2(i, stone), 0);
      float velocity = dot(plane.xyz, ray);
      if (velocity > 0.00001) {
        float t = -(dot(plane.xyz, origin) + plane.w) / velocity;
        if (t > 0.00001 && t < travel) {
          travel = t;
          exitNormal = plane.xyz;
        }
      }
    }
    return travel;
  }

  vec3 opposingRadiance(vec3 origin, vec3 ray, vec3 background, float indexOfRefraction,
                        float rough, vec3 filterColor, float filterDistance) {
    // Another prism can intercept the ray as soon as it leaves this one.
    const float depthPlane = 0.0;
    float nearest = 10.0;
    int stone = -1;
    vec3 surfaceNormal = -ray;
    for (int i = 0; i < STONE_COUNT; i++) {
      if (i == primaryStone) continue;
      vec4 bound = shardBounds[i];
      vec3 toCenter = bound.xyz - origin;
      float along = dot(toCenter, ray);
      if (along + bound.w <= depthPlane || along - bound.w > nearest) continue;
      float offAxisSq = dot(toCenter, toCenter) - along * along;
      if (offAxisSq > bound.w * bound.w) continue;
      vec3 candidateNormal;
      if (enterStone(i, origin, ray, depthPlane, nearest, candidateNormal)) {
        stone = i;
        surfaceNormal = candidateNormal;
      }
    }
    if (stone < 0) {
      vec4 mist = spiritAlong(origin, ray, 100.);
      return mist.rgb + (1.0 - mist.a) * background;
    }

    vec3 contact = origin + ray * nearest;
    vec3 inside = refract(ray, surfaceNormal, 1.0 / indexOfRefraction);
    vec3 exitNormal;
    float travel = leaveStone(stone, contact, inside, exitNormal);
    if (travel > 9.0) return background;
    vec3 end = contact + inside * travel;
    vec3 outRay = refract(inside, -exitNormal, indexOfRefraction);
    if (dot(outRay, outRay) < 0.1) {
      inside = reflect(inside, exitNormal);
      float bounce = leaveStone(stone, end + inside * 0.00015, inside, exitNormal);
      if (bounce < 9.0) {
        travel += bounce;
        end += inside * bounce;
        outRay = refract(inside, -exitNormal, indexOfRefraction);
      }
    }

    float f0 = pow((indexOfRefraction - 1.0) / (indexOfRefraction + 1.0), 2.0);
    float reflectance = f0 + (1.0 - f0) * pow(1.0 - clamp(-dot(ray, surfaceNormal), 0.0, 1.0), 5.0);
    vec3 reflected = studioRadiance(contact, reflect(ray, surfaceNormal), rough);
    vec3 passing = vec3(0.0);
    if (dot(outRay, outRay) > 0.1) {
      passing = distantRadiance(end, outRay, rough);
      float exitCos = clamp(dot(outRay, exitNormal), 0.0, 1.0);
      float exitFresnel = f0 + (1.0 - f0) * pow(1.0 - exitCos, 5.0);
      passing *= (1.0 - exitFresnel) * volumeAttenuation(travel, filterColor, filterDistance);
    }
    vec4 foreground = spiritAlong(origin, ray, nearest);
    return foreground.rgb + (1.0 - foreground.a) * mix(passing, reflected, reflectance);
  }
`;
