import * as THREE from "../../vendor/three.module.min.js";
import { createSmokyQuartzShards } from "./CrystalShards.js";
import { createEclipseCore } from "./EclipseCore.js";
import { createAstrolabeRings } from "./AstrolabeRings.js";
import { CrystalChoreographer } from "./CrystalChoreographer.js";

// All facets and the instrument share this stationary studio. A broad scrim
// gives the tables a gradient; the narrow edge lights register the bevels.
function buildStudioEnvironment(renderer) {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0x161619);
  const width = 128;
  const data = new Uint8Array(width * width * 4);
  const stripData = new Uint8Array(data.length);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / width;
      const distance = Math.min(u, 1 - u, v, 1 - v);
      const feather = THREE.MathUtils.smoothstep(distance, 0, 0.10);
      const wash = 0.18 + 0.82 * Math.exp(-2.1 * ((u - 0.22) ** 2 + (v - 0.68) ** 2));
      const light = 255 * feather * wash * (1 - 0.36 * u);
      const i = 4 * (y * width + x);
      data[i] = data[i + 1] = data[i + 2] = light;
      data[i + 3] = 255;
      // A narrow lamp behind diffusion silk, flagged across one end.
      const stripe = (u - 0.54 - (v - 0.5) * 0.24) / 0.21;
      const strip = light * (0.025 + 0.975 * Math.exp(-stripe * stripe));
      stripData[i] = stripData[i + 1] = stripData[i + 2] = strip;
      stripData[i + 3] = 255;
    }
  }
  const [diffuser, strip] = [data, stripData].map(pixels => {
    const map = new THREE.DataTexture(pixels, width, width);
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    return map;
  });
  const panelGeometry = new THREE.PlaneGeometry();
  function card(position, size, color, radiance, roll = 0, map = diffuser) {
    const material = new THREE.MeshBasicMaterial({
      map, color: new THREE.Color(color).multiplyScalar(radiance),
    });
    const panel = new THREE.Mesh(panelGeometry, material);
    panel.scale.set(size[0], size[1], 1);
    panel.position.set(...position);
    panel.lookAt(0, 0, 0);
    panel.rotateZ(roll);
    room.add(panel);
  }
  card([-4.8, 3.6, 3.6], [3.5, 6.8], 0xf4efeb, 4.4, -0.17);
  card([-4.0, 1.7, -3.6], [1.3, 6.4], 0xe8eaf0, 5.6, 0.11, strip);
  card([4.7, 1.5, 0.8], [1.7, 7.1], 0xcbdeec, 4.8, 0.06);
  card([1.2, 4.9, -0.4], [4.8, 2.1], 0xffe5c8, 4.1, -0.31);
  card([0.15, 3.9, -3.4], [2.9, 3.4], 0xf2ded2, 4.3, -0.32);
  card([3.35, 1.85, -3.9], [0.8, 4.9], 0xc9e3eb, 4.4, 0.27, strip);
  card([1.75, -3.45, -2.8], [3.8, 1.65], 0xe9ac86, 1.4, -0.47, strip);
  card([-1.85, -4.8, -2.85], [1.48, 3.35], 0xddd2c5, 1.85, 0.70, strip);
  card([-0.9, -2.8, 4.2], [4.6, 2.3], 0xc0aaa1, 0.62, 0.23);

  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(room, 0);
  generator.dispose();
  for (const panel of room.children) panel.material.dispose();
  panelGeometry.dispose();
  diffuser.dispose();
  strip.dispose();
  return target;
}

// A linear HDR scene and a quarter-resolution highlight buffer. Tone mapping
// and the display transfer are applied once, after the lens bloom composite.
const screenVertex = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0., 1.);
  }
`;
class CinemaPostPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    const opts = { type: THREE.HalfFloatType, depthBuffer: false };
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: Math.min(4, renderer.capabilities.maxSamples),
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.brightRT = new THREE.WebGLRenderTarget(1, 1, opts);
    this.blurRT = new THREE.WebGLRenderTarget(1, 1, opts);

    this.highlights = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: this.sceneRT.texture } },
      vertexShader: screenVertex,
      fragmentShader: `
        uniform sampler2D tScene;
        varying vec2 vUv;
        void main() {
          vec3 col = texture2D(tScene, vUv).rgb;
          float peak = max(max(col.r, col.g), col.b);
          gl_FragColor = vec4(col * smoothstep(0.85, 2.8, peak), 1.);
        }
      `,
    });
    this.diffusion = new THREE.ShaderMaterial({
      uniforms: { tSource: { value: null }, stepUv: { value: new THREE.Vector2() } },
      vertexShader: screenVertex,
      fragmentShader: `
        uniform sampler2D tSource;
        uniform vec2 stepUv;
        varying vec2 vUv;
        void main() {
          vec3 col = texture2D(tSource, vUv).rgb * 0.227027;
          col += (texture2D(tSource, vUv + stepUv * 1.384615).rgb
                + texture2D(tSource, vUv - stepUv * 1.384615).rgb) * 0.316216;
          col += (texture2D(tSource, vUv + stepUv * 3.230769).rgb
                + texture2D(tSource, vUv - stepUv * 3.230769).rgb) * 0.070270;
          gl_FragColor = vec4(col, 1.);
        }
      `,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.sceneRT.texture }, tBloom: { value: this.brightRT.texture },
        tDepth: { value: this.sceneRT.depthTexture },
        uPixel: { value: new THREE.Vector2() }, uClip: { value: new THREE.Vector2() },
        uFocus: { value: 1 }, uLens: { value: 0 },
      },
      vertexShader: screenVertex,
      fragmentShader: `
        uniform sampler2D tScene, tBloom, tDepth;
        uniform vec2 uPixel, uClip;
        uniform float uFocus, uLens;
        varying vec2 vUv;
        float distanceAt(vec2 uv) {
          float depth = texture2D(tDepth, uv).r;
          return uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x));
        }
        vec3 photograph() {
          vec3 color = texture2D(tScene, vUv).rgb;
          if (uLens < 0.01) return color;
          float z = distanceAt(vUv);
          float radius = min(0.009 / uPixel.y, uLens * abs(1.0 - uFocus / z));
          if (radius < 0.5) return color;
          vec3 sum = color;
          float weights = 1.0;
          for (int i = 0; i < 12; i++) {
            float index = float(i) + 0.5;
            float angle = index * 2.399963;
            vec2 tap = vUv + vec2(cos(angle), sin(angle)) * sqrt(index / 12.0) * radius * uPixel;
            // A sharp foreground bevel occludes the out-of-focus dial behind it.
            float weight = smoothstep(-0.13, -0.025, (distanceAt(tap) - z) / z);
            sum += weight * texture2D(tScene, tap).rgb;
            weights += weight;
          }
          return sum / weights;
        }
        void main() {
          vec3 light = photograph() + 0.115 * texture2D(tBloom, vUv).rgb;
          gl_FragColor = vec4(light, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          // Interleaved sub-LSB dither keeps the dark gradient smooth and still.
          float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          gl_FragColor.rgb += (grain - 0.5) / 255.0;
        }
      `,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.highlights);
    this.quad.frustumCulled = false;
    this.screen = new THREE.Scene();
    this.screen.add(this.quad);
    this.camera = new THREE.Camera();
  }

  resize(w, h, dpr) {
    this.sceneRT.setSize(Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)));
    this.composite.uniforms.uPixel.value.set(1 / this.sceneRT.width, 1 / this.sceneRT.height);
    const bw = Math.max(2, Math.round(this.sceneRT.width / 4));
    const bh = Math.max(2, Math.round(this.sceneRT.height / 4));
    this.brightRT.setSize(bw, bh);
    this.blurRT.setSize(bw, bh);
  }

  drawPass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.screen, this.camera);
  }

  render(scene, camera, magnification = 1, focusDistance = camera.position.z) {
    // A 24 mm high sensor and a 32° vertical field of view imply a 42 mm lens.
    // In the close shot the iris opens to f/8. All distances use 10 cm per unit.
    const gate = 0.24;
    const focal = 0.5 * gate / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const open = THREE.MathUtils.smoothstep(magnification, 1.01, 1.60);
    const lens = this.composite.uniforms;
    lens.uClip.value.set(camera.near, camera.far);
    lens.uFocus.value = focusDistance;
    lens.uLens.value = open * 0.5 * this.sceneRT.height / gate * focal * focal / (8 * (focusDistance - focal));
    this.renderer.setRenderTarget(this.sceneRT);
    this.renderer.render(scene, camera);
    this.drawPass(this.highlights, this.brightRT);
    const { tSource, stepUv } = this.diffusion.uniforms;
    tSource.value = this.brightRT.texture;
    stepUv.value.set(1.45 / this.brightRT.width, 0);
    this.drawPass(this.diffusion, this.blurRT);
    tSource.value = this.blurRT.texture;
    stepUv.value.set(0, 1.45 / this.blurRT.height);
    this.drawPass(this.diffusion, this.brightRT);
    this.drawPass(this.composite, null);
  }
}

export class EclipseCrystalScene {
  constructor(canvas, onTelemetryFrame) {
    this.canvas = canvas;
    this.onTelemetryFrame = onTelemetryFrame;
    this.renderer = new THREE.WebGLRenderer({ canvas, powerPreference: "high-performance" });
    if (!this.renderer.extensions.has("EXT_color_buffer_float")) {
      this.renderer.dispose();
      throw new Error("HDR rendering requires floating-point color buffers");
    }
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x111217);
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.15, 60);
    this.camera.position.set(0, -0.04, 8.1);
    this.studio = buildStudioEnvironment(this.renderer);
    this.scene.environment = this.studio.texture;

    const key = new THREE.DirectionalLight(0xffebda, 0.78);
    key.position.set(-4.8, 3.6, 3.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { near: 0.2, far: 15, left: -3.2, right: 3.2, top: 3.2, bottom: -3.2 });
    key.shadow.normalBias = 0.006;
    key.shadow.bias = -0.00015;
    this.scene.add(key);

    const edge = new THREE.DirectionalLight(0xd1dfec, 0.24);
    edge.position.set(4.7, 1.5, 0.8);
    this.scene.add(edge);

    // The backdrop also lives in the transmission pass. Its soft pool of
    // light gives the darkest facets something to refract besides black.
    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 65),
      new THREE.MeshStandardMaterial({ color: 0x222329, roughness: 1, metalness: 0 }),
    );
    backdrop.position.z = -6.3;
    backdrop.receiveShadow = true;
    this.scene.add(backdrop);
    const backlight = new THREE.SpotLight(0xc9becd, 17, 13, 1.18, 1, 2);
    backlight.position.set(-2.4, 2.8, -3.65);
    backlight.target.position.set(-0.4, 0.65, -6.3);
    this.scene.add(backlight, backlight.target);
    this.backlight = backlight;
    this.warmBounce = backlight.color.clone();
    this.coolBounce = new THREE.Color(0xc1dfdc);

    this.astrolabe = createAstrolabeRings();
    this.scene.add(this.astrolabe.group);
    this.monument = new THREE.Group();
    this.scene.add(this.monument);
    // Side illumination travels with the purification front. Once the scan
    // ends the light stays above the crown as a gentle cool rim.
    this.washLight = new THREE.PointLight(0xbbffeb, 0, 7, 2);
    this.monument.add(this.washLight);
    this.eclipseCore = createEclipseCore();
    this.monument.add(this.eclipseCore.group);
    this.quartz = createSmokyQuartzShards(this.studio.texture, this.eclipseCore.uniforms);
    this.monument.add(this.quartz.group);
    this.choreographer = new CrystalChoreographer(this.quartz.shards, this.monument);
    this.pipeline = new CinemaPostPipeline(this.renderer);
    this._clock = new THREE.Clock();
    this._paused = document.hidden;
    this.magnification = 1;
    this._lensScale = 1;
    this._framingMode = this.choreographer.mode;
    this._resize();
    this._bindInteractions();
    this._animate = this._animate.bind(this);
    requestAnimationFrame(this._animate);
  }

  _resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3800000 / (w * h)));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this._fitCamera(Infinity);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.pipeline.resize(w, h, dpr);
  }

  setMagnification(value) {
    if (!Number.isFinite(value)) return;
    const next = THREE.MathUtils.clamp(value, 1, 1.9);
    if (next === this.magnification) return;
    this.magnification = next;
    this.onTelemetryFrame?.({ magnification: next });
  }

  _fitCamera(dt, lensDt = dt) {
    // Dolly away from the opening mechanism using a fixed focal length.
    // The extra portrait clearance also covers a wedge rotating edge-on.
    const aspect = this.camera.aspect;
    const open = this._framingMode === "surge" ? 0.045 :
      THREE.MathUtils.smoothstep(this.choreographer.explodeAmount, 0.04, 0.92);
    const shortViewport = Math.max(1, 0.70 + 246 / window.innerHeight);
    const halfHeight = Math.max((2.30 + 1.41 * open) * shortViewport, (1.60 + 1.38 * open) / aspect);
    const distance = halfHeight / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const follow = this.choreographer.reducedMotion ? 1 : -Math.expm1(-6.5 * dt);
    this._overviewDistance ??= distance;
    this._overviewDistance += (distance - this._overviewDistance) * follow;
    // The lens remains operable when the mechanism is frozen. Move the camera
    // rather than magnifying a rendered frame so near and far faces separate.
    const lensFollow = this.choreographer.reducedMotion ? 1 : -Math.expm1(-8 * lensDt);
    this._lensScale += (this.magnification - this._lensScale) * lensFollow;
    this.camera.position.z = this._overviewDistance / this._lensScale;
    this.camera.updateMatrixWorld();
  }

  _bindInteractions() {
    const canvas = this.canvas;
    const motion = this.choreographer;
    const pointers = new Map();
    let pinchStart = null;
    let suppressDoubleClickUntil = 0;

    const forgetHover = () => motion.updatePointer(99, 99, false);
    const cancelGesture = () => {
      const ids = [...pointers.keys()];
      pointers.clear();
      pinchStart = null;
      motion.endDrag();
      for (const id of ids) {
        if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      }
      forgetHover();
    };
    const separation = () => {
      const [a, b] = pointers.values();
      return Math.hypot(b.x - a.x, b.y - a.y);
    };
    window.addEventListener("resize", () => this._resize());
    document.addEventListener("visibilitychange", () => {
      this._paused = document.hidden;
      this._clock.getDelta();
      if (this._paused) cancelGesture();
    });
    window.addEventListener("blur", cancelGesture);
    canvas.addEventListener("pointerleave", forgetHover);
    canvas.addEventListener("pointerdown", e => {
      if (e.button !== 0 || pointers.size >= 2) return;
      if (pointers.size && (e.pointerType !== "touch" || !pointers.values().next().value.touch)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, time: e.timeStamp, touch: e.pointerType === "touch" });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 1) {
        motion.beginDrag();
      } else {
        // Hold the orientation while the two fingers change the distance.
        motion.beginDrag();
        pinchStart = { span: Math.max(1, separation()), zoom: this.magnification };
        forgetHover();
      }
    });
    canvas.addEventListener("pointermove", e => {
      const point = pointers.get(e.pointerId);
      if (!pinchStart && e.pointerType !== "touch") {
        motion.updatePointer(2 * e.clientX / window.innerWidth - 1, 1 - 2 * e.clientY / window.innerHeight);
      }
      if (!point) return;
      const dx = e.clientX - point.x, dy = e.clientY - point.y;
      const elapsed = (e.timeStamp - point.time) / 1000;
      point.x = e.clientX;
      point.y = e.clientY;
      point.time = e.timeStamp;
      if (pinchStart) {
        this.setMagnification(pinchStart.zoom * separation() / pinchStart.span);
      } else {
        motion.applyDragTorque(dx, dy, elapsed);
      }
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
      canvas.addEventListener(event, e => {
        if (!pointers.delete(e.pointerId)) return;
        if (pinchStart) {
          suppressDoubleClickUntil = performance.now() + 400;
          pinchStart = null;
          motion.beginDrag();
          if (pointers.size) pointers.values().next().value.time = e.timeStamp;
        }
        if (!pointers.size) {
          motion.endDrag();
          forgetHover();
        }
      });
    }
    canvas.addEventListener("wheel", e => {
      // Leave browser zoom shortcuts intact. Native touch pinches are handled
      // by pointer events; trackpad scrolling dollies through the scene.
      if (e.ctrlKey || e.metaKey || !e.deltaY) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      const delta = THREE.MathUtils.clamp(e.deltaY * unit, -160, 160);
      this.setMagnification(this.magnification * Math.exp(-delta * 0.0028));
    }, { passive: false });
    canvas.addEventListener("dblclick", () => {
      if (performance.now() < suppressDoubleClickUntil) return;
      const disassembled = motion.toggleManualDisassembly();
      this.onTelemetryFrame?.({ manualToggle: true, disassembled });
    });
  }

  _animate() {
    requestAnimationFrame(this._animate);
    if (this._paused) return;
    const dt = this._clock.getDelta();
    const elapsed = this._clock.elapsedTime;
    const motion = this.choreographer;
    const pose = motion.update(elapsed, dt, this.camera);
    if (motion.mode !== "frozen" && this._framingMode !== motion.mode) {
      // Show the whole new formation when leaving a close inspection shot.
      if (motion.mode === "surge" || motion.mode === "disassembled") this.setMagnification(1);
      this._framingMode = motion.mode;
    }
    this._fitCamera(pose.visualDelta, Math.min(dt, 0.1));
    this.eclipseCore.update(pose.visualTime, pose.visualDelta, pose.explodeAmount, pose.pulse, pose.alertMix, pose);
    this.washLight.position.set(-1.28, -1.65 + 3.3 * pose.wash, 1.12);
    this.washLight.intensity = pose.purity * (2.1 + 4.9 * Math.sin(Math.PI * pose.wash));
    this.backlight.color.lerpColors(this.warmBounce, this.coolBounce, pose.purity);
    this.astrolabe.update(motion.group.rotation.y);
    this.astrolabe.group.position.z = -2.65 - motion.engagedDepth * 1.1;
    this.quartz.updateOptics(pose);
    const focus = this.camera.position.z - this.monument.position.z - 0.12;
    this.pipeline.render(this.scene, this.camera, this._lensScale, focus);
    const ember = Math.min(1, 0.3 + pose.explodeAmount * 0.26 + pose.pulse * 0.4 + pose.surge * 0.18 + pose.purity * 0.12);
    const level = Math.round(ember * 30);
    const surge = Math.round(pose.surge * 30);
    const purity = Math.round(pose.purity * 30);
    if (this._emberLevel !== level || this._surgeLevel !== surge || this._purityLevel !== purity) {
      this.onTelemetryFrame?.({ emberIntensity: level / 30, surge: surge / 30, purity: purity / 30 });
      this._emberLevel = level;
      this._surgeLevel = surge;
      this._purityLevel = purity;
    }
  }
}
