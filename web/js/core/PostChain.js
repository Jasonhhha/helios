import * as THREE from "../../vendor/three.module.min.js";

const VERTEX = /* glsl */`
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;
const LEVELS = 6;

// The camera side of the picture. The scene is rendered in linear HDR and then
// treated the way a lens and a film stock would treat it: depth of field for
// the close shot, halation around true highlights only, a horizontal streak
// from the brightest points, a filmic curve, a slight vignette and grain.
export class PostChain {
  constructor(renderer) {
    this.renderer = renderer;
    const half = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: Math.min(4, renderer.capabilities.maxSamples),
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.down = Array.from({ length: LEVELS }, () => new THREE.WebGLRenderTarget(1, 1, half));
    this.up = Array.from({ length: LEVELS - 1 }, () => new THREE.WebGLRenderTarget(1, 1, half));
    this.streakA = new THREE.WebGLRenderTarget(1, 1, half);
    this.streakB = new THREE.WebGLRenderTarget(1, 1, half);
    this.shaftA = new THREE.WebGLRenderTarget(1, 1, half);
    this.shaftB = new THREE.WebGLRenderTarget(1, 1, half);
    // The whole picture thrown out of focus, for when it is only a background.
    this.soft = Array.from({ length: 3 }, () => new THREE.WebGLRenderTarget(1, 1, half));

    this.downsample = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uKnee: { value: 0 } },
      vertexShader: VERTEX,
      fragmentShader: /* glsl */`
        uniform sampler2D tSource;
        uniform vec2 uTexel;
        uniform float uKnee;
        varying vec2 vUv;
        vec3 tap(vec2 o) { return texture2D(tSource, vUv + o * uTexel).rgb; }
        void main() {
          // 13-tap filter: stable under motion, no pulsing on thin edges.
          vec3 a = tap(vec2(-2, 2)), b = tap(vec2(0, 2)), c = tap(vec2(2, 2));
          vec3 d = tap(vec2(-2, 0)), e = tap(vec2(0, 0)), f = tap(vec2(2, 0));
          vec3 g = tap(vec2(-2, -2)), h = tap(vec2(0, -2)), i = tap(vec2(2, -2));
          vec3 j = tap(vec2(-1, 1)), k = tap(vec2(1, 1)), l = tap(vec2(-1, -1)), m = tap(vec2(1, -1));
          vec3 color = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
          if (uKnee > 0.0) {
            // One bad or runaway pixel must not spread through every level.
            color = min(max(color, vec3(0.0)), vec3(40.0));
            // Only what is brighter than paper white glows.
            float peak = max(max(color.r, color.g), color.b);
            color *= smoothstep(uKnee, uKnee * 3.0, peak);
          }
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    this.upsample = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null }, tBase: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERTEX,
      fragmentShader: /* glsl */`
        uniform sampler2D tSource, tBase;
        uniform vec2 uTexel;
        varying vec2 vUv;
        void main() {
          vec2 o = uTexel;
          vec3 wide = texture2D(tSource, vUv).rgb * 4.0;
          wide += (texture2D(tSource, vUv + vec2(o.x, 0.0)).rgb + texture2D(tSource, vUv - vec2(o.x, 0.0)).rgb
                 + texture2D(tSource, vUv + vec2(0.0, o.y)).rgb + texture2D(tSource, vUv - vec2(0.0, o.y)).rgb) * 2.0;
          wide += texture2D(tSource, vUv + o).rgb + texture2D(tSource, vUv - o).rgb
                + texture2D(tSource, vUv + vec2(o.x, -o.y)).rgb + texture2D(tSource, vUv + vec2(-o.x, o.y)).rgb;
          gl_FragColor = vec4(texture2D(tBase, vUv).rgb + wide / 16.0 * 0.8, 1.0);
        }
      `,
    });
    // Anamorphic streak: the hottest points smear sideways, as through a
    // cylindrical front element.
    this.streak = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null }, uStep: { value: 0 }, uThreshold: { value: 0 } },
      vertexShader: VERTEX,
      fragmentShader: /* glsl */`
        uniform sampler2D tSource;
        uniform float uStep;
        uniform float uThreshold;
        varying vec2 vUv;
        void main() {
          vec3 sum = vec3(0.0);
          float total = 0.0;
          for (int i = -8; i <= 8; i++) {
            float x = float(i);
            float w = exp(-x * x / 22.0);
            vec3 c = texture2D(tSource, vUv + vec2(x * uStep, 0.0)).rgb;
            if (uThreshold > 0.0) {
              float peak = max(max(c.r, c.g), c.b);
              c *= smoothstep(uThreshold, uThreshold * 3.0, peak);
            }
            sum += c * w;
            total += w;
          }
          gl_FragColor = vec4(sum / total, 1.0);
        }
      `,
    });
    // Light shafts: the air on the set is dusty, so anything bright throws
    // beams away from itself, and whatever stands in the way cuts them. Two
    // passes of the same radial gather; the first fills the gaps of the second.
    this.shafts = new THREE.ShaderMaterial({
      uniforms: {
        tSource: { value: null }, uCenter: { value: new THREE.Vector2(0.5, 0.5) }, uReach: { value: 0.8 },
        uAspect: { value: 1 }, uFalloff: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: /* glsl */`
        uniform sampler2D tSource;
        uniform vec2 uCenter;
        uniform float uReach;
        uniform float uAspect;
        uniform float uFalloff;
        varying vec2 vUv;
        void main() {
          vec2 away = vUv - uCenter;
          vec3 sum = vec3(0.0);
          float total = 0.0;
          float scale = 1.0;
          float weight = 1.0;
          for (int i = 0; i < 16; i++) {
            sum += texture2D(tSource, uCenter + away * scale).rgb * weight;
            total += weight;
            scale *= uReach;
            weight *= 0.94;
          }
          // The beam thins out with distance from its source.
          float span = length(away * vec2(uAspect, 1.0));
          gl_FragColor = vec4(sum / total / (1.0 + uFalloff * span * span), 1.0);
        }
      `,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.sceneRT.texture }, tBloom: { value: null }, tStreak: { value: this.streakB.texture },
        tShafts: { value: this.shaftB.texture }, uShafts: { value: 0 }, uShaftTint: { value: new THREE.Color(1, 1, 1) },
        tDepth: { value: this.sceneRT.depthTexture },
        tSoft: { value: this.soft[2].texture }, uSoftTexel: { value: new THREE.Vector2() }, uRack: { value: 0 },
        uPixel: { value: new THREE.Vector2() }, uClip: { value: new THREE.Vector2() },
        uFocus: { value: 1 }, uLens: { value: 0 },
        uBloom: { value: 1 }, uStreak: { value: 1 }, uAberration: { value: 0 }, uDim: { value: 1 },
        uAspect: { value: 1 }, uTime: { value: 0 }, uGrain: { value: 1 },
      },
      vertexShader: VERTEX,
      fragmentShader: /* glsl */`
        uniform sampler2D tScene, tBloom, tStreak, tDepth, tShafts, tSoft;
        uniform vec2 uSoftTexel;
        uniform float uRack;
        uniform float uShafts;
        uniform vec3 uShaftTint;
        uniform vec2 uPixel, uClip;
        uniform float uFocus, uLens, uBloom, uStreak, uAberration, uDim, uAspect, uTime, uGrain;
        varying vec2 vUv;

        float hash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }
        float distanceAt(vec2 uv) {
          float depth = texture2D(tDepth, uv).r;
          return uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x));
        }
        // Scene colour as the lens resolves it at this point of the frame.
        vec3 resolve(vec2 uv) {
          vec3 color = texture2D(tScene, uv).rgb;
          if (uLens < 0.01) return color;
          float z = distanceAt(uv);
          float radius = min(0.011 / uPixel.y, uLens * abs(1.0 - uFocus / z));
          if (radius < 0.5) return color;
          vec3 sum = color;
          float weights = 1.0;
          for (int i = 0; i < 16; i++) {
            float index = float(i) + 0.5;
            float angle = index * 2.399963;
            vec2 tap = uv + vec2(cos(angle), sin(angle)) * sqrt(index / 16.0) * radius * uPixel;
            // A sharp foreground edge still occludes the blur behind it.
            float weight = smoothstep(-0.13, -0.025, (distanceAt(tap) - z) / z);
            sum += weight * texture2D(tScene, tap).rgb;
            weights += weight;
          }
          return sum / weights;
        }
        // ACES filmic fit (Hill): long shoulder, highlights roll to white.
        vec3 film(vec3 color) {
          const mat3 inputMatrix = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
          const mat3 outputMatrix = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
          color = inputMatrix * color;
          vec3 a = color * (color + 0.0245786) - 0.000090537;
          vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
          return clamp(outputMatrix * (a / b), 0.0, 1.0);
        }
        void main() {
          float r = length((vUv - 0.5) * vec2(uAspect, 1.0));
          // Lateral colour grows toward the corners, as on a fast lens.
          vec2 spread = (vUv - 0.5) * (0.0016 + 0.010 * uAberration) * (0.4 + r * r * 2.0);
          vec3 scene = resolve(vUv);
          vec3 sharp = texture2D(tScene, vUv).rgb;
          // (Where the fringe takes light away it takes a share of what is
          // there, so a glint softened by the lens is not punched out to black.)
          float fringeR = texture2D(tScene, vUv + spread).r - sharp.r;
          float fringeB = texture2D(tScene, vUv - spread).b - sharp.b;
          scene.r += fringeR > 0.0 ? fringeR : fringeR * min(1.0, scene.r / max(sharp.r, 1e-4));
          scene.b += fringeB > 0.0 ? fringeB : fringeB * min(1.0, scene.b / max(sharp.b, 1e-4));
          scene = max(scene, 0.0);
          if (uRack > 0.001) {
            vec2 o = 0.75 * uSoftTexel;
            vec3 soft = 0.25 * (texture2D(tSoft, vUv + o).rgb + texture2D(tSoft, vUv - o).rgb
                              + texture2D(tSoft, vUv + vec2(o.x, -o.y)).rgb + texture2D(tSoft, vUv + vec2(-o.x, o.y)).rgb);
            scene = mix(scene, soft, uRack);
          }
          vec3 bloom = texture2D(tBloom, vUv).rgb;
          vec3 streak = texture2D(tStreak, vUv).rgb;
          vec3 light = scene + bloom * uBloom * 0.075 + streak * vec3(0.75, 0.9, 1.25) * uStreak * 0.5;
          light += texture2D(tShafts, vUv).rgb * uShaftTint * uShafts * 0.05;
          light *= uDim;
          // Natural falloff toward the corners.
          float falloff = 1.0 / (1.0 + 0.9 * r * r);
          light *= falloff * falloff;
          vec3 color = film(light * 1.2);
          // Print: a touch of cool in the shadows, warmth held in the highlights.
          float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
          color = mix(color * vec3(0.94, 1.0, 1.07), color * vec3(1.03, 1.0, 0.96), smoothstep(0.0, 0.7, luma));
          color = mix(vec3(luma), color, 0.96);
          color = pow(max(color, 0.0), vec3(1.0 / 2.2));
          // Grain sits in the mid-tones and moves every frame.
          float grain = hash(gl_FragCoord.xy + fract(uTime * 7.31) * 517.0) - 0.5;
          color += grain * uGrain * 0.045 * (0.35 + 0.65 * (1.0 - abs(2.0 * luma - 1.0)));
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.composite);
    this.quad.frustumCulled = false;
    this.screen = new THREE.Scene();
    this.screen.add(this.quad);
    this.camera = new THREE.Camera();
  }

  resize(width, height, pixelRatio) {
    let w = Math.max(1, Math.round(width * pixelRatio));
    let h = Math.max(1, Math.round(height * pixelRatio));
    this.sceneRT.setSize(w, h);
    this.composite.uniforms.uPixel.value.set(1 / w, 1 / h);
    this.composite.uniforms.uAspect.value = w / h;
    for (let i = 0; i < LEVELS; i++) {
      w = Math.max(2, Math.round(w / 2));
      h = Math.max(2, Math.round(h / 2));
      this.down[i].setSize(w, h);
      if (i < LEVELS - 1) this.up[i].setSize(w, h);
      if (i === 2) {
        this.streakA.setSize(w, h);
        this.streakB.setSize(w, h);
        this.shaftA.setSize(w, h);
        this.shaftB.setSize(w, h);
      }
      if (i < 3) this.soft[i].setSize(w, h);
      if (i === 2) this.composite.uniforms.uSoftTexel.value.set(1 / w, 1 / h);
    }
  }

  _pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.screen, this.camera);
  }

  // `lens` is the magnification of the shot (1 = full view), `focus` the
  // distance from the camera to the subject. `rack` (0…1) throws the whole
  // picture out of focus, for when it is only the background to something else.
  render(scene, camera, lens, focus, rack = 0) {
    this.renderer.setRenderTarget(this.sceneRT);
    this.renderer.render(scene, camera);

    let source = this.sceneRT;
    for (let i = 0; i < LEVELS; i++) {
      const u = this.downsample.uniforms;
      u.tSource.value = source.texture;
      u.uTexel.value.set(1 / source.width, 1 / source.height);
      u.uKnee.value = i === 0 ? 1.0 : 0;
      this._pass(this.downsample, this.down[i]);
      source = this.down[i];
    }
    let wide = this.down[LEVELS - 1];
    for (let i = LEVELS - 2; i >= 0; i--) {
      const u = this.upsample.uniforms;
      u.tSource.value = wide.texture;
      u.tBase.value = this.down[i].texture;
      u.uTexel.value.set(1 / wide.width, 1 / wide.height);
      this._pass(this.upsample, this.up[i]);
      wide = this.up[i];
    }

    const s = this.streak.uniforms;
    s.tSource.value = this.down[2].texture;
    s.uStep.value = 2.2 / this.streakA.width;
    s.uThreshold.value = 9.0;
    this._pass(this.streak, this.streakA);
    s.tSource.value = this.streakA.texture;
    s.uStep.value = 6.5 / this.streakA.width;
    s.uThreshold.value = 0;
    this._pass(this.streak, this.streakB);

    const r = this.shafts.uniforms;
    r.tSource.value = this.down[2].texture;
    r.uReach.value = Math.pow(0.8, 1 / 16);
    r.uAspect.value = this.composite.uniforms.uAspect.value;
    r.uFalloff.value = 0;
    this._pass(this.shafts, this.shaftA);
    r.tSource.value = this.shaftA.texture;
    r.uReach.value = 0.8;
    r.uFalloff.value = 9;
    this._pass(this.shafts, this.shaftB);

    // A 24 mm gate at this field of view is about a 42 mm lens; the close
    // shot is taken near f/5.6. Scene units are 10 cm.
    const c = this.composite.uniforms;
    const gate = 0.24;
    const focal = 0.5 * gate / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const open = 0.12 + 0.88 * THREE.MathUtils.smoothstep(lens, 1.01, 1.6);
    c.uClip.value.set(camera.near, camera.far);
    c.uFocus.value = focus;
    c.uLens.value = open * 0.5 * this.sceneRT.height / gate * focal * focal / (5.6 * Math.max(0.1, focus - focal));
    c.uRack.value = THREE.MathUtils.smootherstep(rack, 0, 1);
    if (rack > 0.001) {
      let from = this.sceneRT;
      for (const target of this.soft) {
        const u = this.downsample.uniforms;
        u.tSource.value = from.texture;
        u.uTexel.value.set(1 / from.width, 1 / from.height);
        u.uKnee.value = 0;
        this._pass(this.downsample, target);
        from = target;
      }
    }
    c.tBloom.value = wide.texture;
    this._pass(this.composite, null);
  }
}
