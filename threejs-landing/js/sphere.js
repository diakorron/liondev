import * as THREE from 'three';

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function detectQuality(reducedMotion) {
  const isMobile = window.innerWidth < 860;
  const cores = navigator.hardwareConcurrency || 8;
  const mem = navigator.deviceMemory || 8;

  if (reducedMotion) {
    return {
      dpr: Math.min(window.devicePixelRatio || 1, 1.5),
      particles: isMobile ? 1200 : 2400,
      useBloom: false,
      isMobile,
    };
  }

  if (isMobile || cores <= 4 || mem <= 4) {
    return {
      dpr: Math.min(window.devicePixelRatio || 1, 1.25),
      particles: isMobile ? 1450 : 2200,
      useBloom: false,
      isMobile,
    };
  }

  if (cores <= 6 || window.innerWidth < 1280) {
    return {
      dpr: Math.min(window.devicePixelRatio || 1, 1.4),
      particles: 2700,
      useBloom: true,
      isMobile: false,
    };
  }

  return {
    dpr: Math.min(window.devicePixelRatio || 1, 1.5),
    particles: 3500,
    useBloom: true,
    isMobile: false,
  };
}

// Ashima 3D Simplex Noise + shared organic surface / mouse side influence functions
const SHARED_GLSL = /* glsl */ `
  vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
  vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

    vec3 i  = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);

    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);

    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;

    i = mod(i, 289.0);
    vec4 p = permute(permute(permute(
              i.z + vec4(0.0, i1.z, i2.z, 1.0))
            + i.y + vec4(0.0, i1.y, i2.y, 1.0))
            + i.x + vec4(0.0, i1.x, i2.x, 1.0));

    float n_ = 1.0 / 7.0;
    vec3 ns = n_ * D.wyz - D.xzx;

    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);

    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);

    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);

    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));

    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);

    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x;
    p1 *= norm.y;
    p2 *= norm.z;
    p3 *= norm.w;

    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }

  // Gentle organic breathing undulation of the sphere surface
  float organicSurface(vec3 dir, float t) {
    float n1 = snoise(dir * 1.42 + vec3(t * 0.16, -t * 0.12, t * 0.14));
    float n2 = snoise(dir * 2.65 - vec3(t * 0.21, t * 0.17, -t * 0.13));
    return n1 * 0.72 + n2 * 0.28;
  }

  // Dual drifting coral-red heat zones + smooth directional mouse-side heat
  float computeHeat(vec3 dir, float t, vec3 mouseDirLocal, float mouseProx) {
    // Two organic hotspots slowly drifting along opposite arcs (matches close-up screenshot)
    vec3 hotA = normalize(vec3(cos(t * 0.24 + 0.5), 0.55 + sin(t * 0.19) * 0.25, sin(t * 0.24 + 0.5)));
    vec3 hotB = normalize(vec3(-cos(t * 0.21 + 0.9), -0.58 + cos(t * 0.17) * 0.22, -sin(t * 0.21 + 0.9)));

    float warp = snoise(dir * 2.15 + vec3(t * 0.14, -t * 0.11, t * 0.09)) * 0.26;
    float ambientA = smoothstep(0.38, 0.92, dot(dir, hotA) + warp);
    float ambientB = smoothstep(0.42, 0.94, dot(dir, hotB) - warp * 0.75);
    float idleHeat = clamp(ambientA + ambientB * 0.88, 0.0, 1.0);

    // Directional mouse approach glow: lights up the exact side the cursor approaches from
    float mouseAlign = dot(dir, mouseDirLocal);
    float mouseZone = smoothstep(0.22, 0.94, mouseAlign + warp * 0.55) * mouseProx;

    // Blend gracefully: idle hotspots soften slightly when mouse takes focus
    return clamp(idleHeat * mix(1.0, 0.45, mouseProx) + mouseZone * 1.15, 0.0, 1.0);
  }
`;

export class LivingSphere {
  constructor(canvas, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.reducedMotion = reducedMotion;
    this.quality = detectQuality(reducedMotion);
    this.isDisposed = false;
    this.isPaused = false;
    this.rafId = null;

    // FPS monitor (auto-disables Bloom only if sustained FPS < 38)
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.lowFpsStrikes = 0;

    this.elapsed = 1.6;
    this.lastTime = 0;

    // Raw & silky-damped inputs
    this.pointerTarget = { nx: 0, ny: 0, active: false };
    this.pointerSmooth = { nx: 0, ny: 0 };
    this.mouseProxTarget = 0;
    this.mouseProxSmooth = 0;

    // Double-damped scroll progress (0..1) for maximal liquid smoothness
    this.scrollTarget = 0;
    this.scrollSmooth = 0;
    this.scrollVelSmooth = 0;

    // Continuous idle spin angle (accumulated smoothly)
    this.idleSpinY = 0;
    this.idleSpinX = 0;

    // Pre-allocated math objects (0 GC allocations in render loop)
    this.tmpMouseWorld = new THREE.Vector3(0.7, 0.45, 0.55);
    this.tmpMouseLocal = new THREE.Vector3(0.7, 0.45, 0.55);
    this.tmpInvQuat = new THREE.Quaternion();

    this.composer = null;
    this.bloomPass = null;
    this.bloomEnabled = false;

    this._onResize = this._onResize.bind(this);
    this._onVisibility = this._onVisibility.bind(this);
    this._onContextLost = this._onContextLost.bind(this);
    this._tick = this._tick.bind(this);
  }

  async init() {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: !this.quality.useBloom,
        alpha: false,
        powerPreference: 'high-performance',
        stencil: false,
      });
    } catch {
      return false;
    }

    this.renderer.setPixelRatio(this.quality.dpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.setClearColor('#05060a', 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      40,
      window.innerWidth / window.innerHeight,
      0.1,
      40
    );
    this.camera.position.set(0, 0, 5.25);

    this._buildBackdrop();
    this._buildSphere();

    if (this.quality.useBloom) {
      await this._initBloom();
    }

    window.addEventListener('resize', this._onResize, { passive: true });
    document.addEventListener('visibilitychange', this._onVisibility);
    this.canvas.addEventListener('webglcontextlost', this._onContextLost, false);

    document.documentElement.classList.add('webgl-ready');

    this.lastTime = performance.now();
    this._renderFrame(0.016);

    if (!this.reducedMotion) {
      this.rafId = requestAnimationFrame(this._tick);
    }

    return true;
  }

  async _initBloom() {
    try {
      const [{ EffectComposer }, { RenderPass }, { UnrealBloomPass }, { OutputPass }] = await Promise.all([
        import('three/addons/postprocessing/EffectComposer.js'),
        import('three/addons/postprocessing/RenderPass.js'),
        import('three/addons/postprocessing/UnrealBloomPass.js'),
        import('three/addons/postprocessing/OutputPass.js'),
      ]);

      const w = window.innerWidth;
      const h = window.innerHeight;
      this.composer = new EffectComposer(this.renderer);
      this.composer.setPixelRatio(Math.min(this.quality.dpr, 1.3));
      this.composer.setSize(w, h);
      this.composer.addPass(new RenderPass(this.scene, this.camera));

      // Half-res Bloom tuned for the fiery coral-red glow & luminous ice-blue edges in the close-up
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
        0.68,
        0.72,
        0.22
      );
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.bloomEnabled = true;
    } catch {
      this.bloomEnabled = false;
    }
  }

  _buildBackdrop() {
    const geo = new THREE.PlaneGeometry(2, 2);
    this.bgMaterial = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uMouse: { value: new THREE.Vector2(0, 0) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.9999, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec2 uMouse;
        varying vec2 vUv;

        void main() {
          vec3 pureDark = vec3(0.021, 0.023, 0.036);
          vec3 deepIndigo = vec3(0.075, 0.105, 0.28);

          // Soft cobalt atmosphere rising subtly from the bottom + subtle aura behind the sphere
          float bottomGlow = pow(smoothstep(0.58, 0.0, vUv.y), 1.8) * 0.72;
          float centerDist = length((vUv - vec2(0.5 + uMouse.x * 0.025, 0.5 - uMouse.y * 0.025)) * vec2(1.35, 1.0));
          float centerAura = smoothstep(0.58, 0.0, centerDist) * 0.16;

          vec3 col = mix(pureDark, deepIndigo, clamp(bottomGlow + centerAura, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const bg = new THREE.Mesh(geo, this.bgMaterial);
    bg.frustumCulled = false;
    bg.renderOrder = -10;
    this.scene.add(bg);
  }

  _buildSphere() {
    this.sphereRoot = new THREE.Group();
    this.scene.add(this.sphereRoot);

    // 1. Subtle dark interior occlusion core so far-side dots look naturally deeper
    const occGeo = new THREE.SphereGeometry(1.25, 28, 20);
    const occMat = new THREE.MeshBasicMaterial({
      color: '#06070d',
      transparent: true,
      opacity: 0.74,
      depthWrite: true,
    });
    this.sphereRoot.add(new THREE.Mesh(occGeo, occMat));

    // 2. Dense organic particle sphere (Fibonacci distribution + gentle tangential drift over time)
    const count = this.quality.particles;
    const dirs = new Float32Array(count * 3);
    const seeds = new Float32Array(count * 4);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const i4 = i * 4;

      const y = 1 - (i / (count - 1)) * 2;
      const rSlice = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;

      // Subtle organic jitter so points never form rigid mechanical rows
      const ux = Math.cos(theta) * rSlice + (Math.random() - 0.5) * 0.048;
      const uy = y + (Math.random() - 0.5) * 0.048;
      const uz = Math.sin(theta) * rSlice + (Math.random() - 0.5) * 0.048;
      const invLen = 1 / Math.hypot(ux, uy, uz);

      dirs[i3] = ux * invLen;
      dirs[i3 + 1] = uy * invLen;
      dirs[i3 + 2] = uz * invLen;

      seeds[i4] = Math.random(); // size & luminance variation
      seeds[i4 + 1] = Math.random() * Math.PI * 2; // gentle drift phase
      seeds[i4 + 2] = Math.random(); // shell depth variance
      seeds[i4 + 3] = 0.4 + Math.random() * 0.9; // individual drift speed
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(dirs, 3));
    pGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));

    this.particleMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.quality.dpr },
        uMouseDirLocal: { value: new THREE.Vector3(0.7, 0.45, 0.55) },
        uMouseProx: { value: 0 },
        uScrollVel: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;

        uniform float uTime;
        uniform float uPixelRatio;
        uniform vec3 uMouseDirLocal;
        uniform float uMouseProx;
        uniform float uScrollVel;

        varying float vFacing;
        varying float vRim;
        varying float vHeat;
        varying float vMouseFocus;
        varying float vSeed;

        ${SHARED_GLSL}

        void main() {
          vec3 baseDir = normalize(position);

          // Build smooth tangent basis for gentle per-point living drift along the sphere surface
          vec3 upRef = abs(baseDir.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 tangentA = normalize(cross(upRef, baseDir));
          vec3 tangentB = cross(baseDir, tangentA);

          float driftPhase = aSeed.y + uTime * 0.28 * aSeed.w;
          float driftA = sin(driftPhase) * 0.026;
          float driftB = cos(driftPhase * 0.83 + aSeed.x * 4.0) * 0.026;
          vec3 dir = normalize(baseDir + tangentA * driftA + tangentB * driftB);

          // Continuous organic 3D surface hills & valleys
          float h = organicSurface(dir, uTime);
          float shellSpread = (aSeed.z - 0.5) * 0.055;

          // Directional mouse-side organic wave & bulge (reacts to BOTH proximity and exact side!)
          float mouseAlign = dot(dir, uMouseDirLocal);
          float mouseFocus = smoothstep(0.28, 0.98, mouseAlign) * uMouseProx;
          float mouseRipple = sin(mouseAlign * 10.5 - uTime * 3.2) * 0.045 * mouseFocus;
          float mouseBulge = mouseFocus * 0.145 + mouseRipple;

          // Subtle tangential parting right at the closest point of mouse approach
          vec3 pushFromMouse = dir - uMouseDirLocal * mouseAlign;
          float pushLen = length(pushFromMouse);
          if (pushLen > 0.001) {
            dir = normalize(dir + (pushFromMouse / pushLen) * mouseFocus * 0.055);
          }

          float radius = 1.44 + h * 0.175 + shellSpread + mouseBulge;
          vec3 pos = dir * radius;

          // Subtle silky liquid twist when scrolling smoothly
          float twist = clamp(uScrollVel, -1.2, 1.2) * 0.16 * (dir.y + 0.3);
          float cs = cos(twist);
          float sn = sin(twist);
          pos.xz = mat2(cs, -sn, sn, cs) * pos.xz;

          // View-space facing & Fresnel rim
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * dir);
          float facing = dot(viewNormal, normalize(-mvPos.xyz));
          float rim = pow(1.0 - clamp(abs(facing), 0.0, 1.0), 1.45);

          float heat = computeHeat(dir, uTime, uMouseDirLocal, uMouseProx);

          vFacing = facing;
          vRim = rim;
          vHeat = heat;
          vMouseFocus = mouseFocus;
          vSeed = aSeed.x;

          gl_Position = projectionMatrix * mvPos;

          // Pinpoint dots: crisp ice dots normally, swelling warmly in coral-red & mouse zones
          float twinkle = 0.88 + 0.12 * sin(uTime * 1.9 + aSeed.y);
          float sz = (1.6 + aSeed.x * 1.55 + rim * 1.1 + heat * 1.65 + mouseFocus * 0.9) * twinkle;
          gl_PointSize = clamp(sz * uPixelRatio * (5.25 / max(1.0, -mvPos.z)), 1.4, 11.5);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vFacing;
        varying float vRim;
        varying float vHeat;
        varying float vMouseFocus;
        varying float vSeed;

        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;

          // Sharp bright pinpoint core with soft luminous halo
          float dotBody = smoothstep(0.5, 0.06, d);
          float hotNucleus = smoothstep(0.24, 0.0, d);

          // Exact close-up palette:
          // soft slate-blue interior -> pale icy blue-white rim -> lavender bridge -> fiery coral-red neon
          vec3 deepBlue   = vec3(0.46, 0.56, 0.88);
          vec3 iceWhite   = vec3(0.88, 0.93, 1.00);
          vec3 lavender   = vec3(0.84, 0.44, 0.86);
          vec3 neonCoral  = vec3(1.00, 0.24, 0.36);
          vec3 hotPeach   = vec3(1.00, 0.72, 0.76);

          vec3 coolCol = mix(deepBlue, iceWhite, clamp(vRim * 0.82 + vSeed * 0.25, 0.0, 1.0));

          // Smooth lavender bridge between cool ice-blue and fiery coral-red
          vec3 warmCol = mix(lavender, neonCoral, smoothstep(0.25, 0.78, vHeat));
          warmCol = mix(warmCol, hotPeach, hotNucleus * smoothstep(0.55, 1.0, vHeat) * 0.85);

          vec3 col = mix(coolCol, warmCol, smoothstep(0.10, 0.82, vHeat));
          col += vec3(0.32, 0.38, 0.50) * hotNucleus * (0.38 + vRim * 0.5 + vMouseFocus * 0.45);

          // Authentic 3D depth attenuation between front and far hemispheres
          float depthMask = mix(0.20, 1.0, smoothstep(-0.32, 0.42, vFacing));
          float densityContrast = mix(0.68, 1.0, clamp(vRim * 0.95 + vHeat * 0.65 + vMouseFocus * 0.35, 0.0, 1.0));

          float alpha = dotBody * depthMask * densityContrast * (0.72 + vSeed * 0.28);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      `,
    });

    this.particlePoints = new THREE.Points(pGeo, this.particleMaterial);
    this.sphereRoot.add(this.particlePoints);

    // 3. Outer Architectural Geodesic Wireframe Hull (IcosahedronGeometry detail=1 -> exact 4-edge scale!)
    const hullBase = new THREE.IcosahedronGeometry(1.68, 1);
    const wireGeo = new THREE.WireframeGeometry(hullBase);

    this.wireMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uMouseDirLocal: { value: new THREE.Vector3(0.7, 0.45, 0.55) },
        uMouseProx: { value: 0 },
        uScrollEnergy: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uMouseDirLocal;
        uniform float uMouseProx;

        varying float vFacing;
        varying float vHeat;
        varying float vMouseFocus;
        varying float vEnergy;

        ${SHARED_GLSL}

        void main() {
          vec3 dir = normalize(position);
          float h = organicSurface(dir, uTime);

          float mouseAlign = dot(dir, uMouseDirLocal);
          float mouseFocus = smoothstep(0.22, 0.95, mouseAlign) * uMouseProx;

          // Outer faceted hull gently breathes and subtly flexes toward the approaching mouse side
          float r = 1.68 + h * 0.065 + mouseFocus * 0.095;
          vec3 pos = dir * r;

          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * dir);
          float facing = dot(viewNormal, normalize(-mvPos.xyz));

          // Slow traveling crystalline highlight sweeping across the front triangles
          vec3 waveAxis = normalize(vec3(sin(uTime * 0.28), cos(uTime * 0.22) * 0.7, cos(uTime * 0.28)));
          float wave = smoothstep(0.15, 0.92, dot(dir, waveAxis) + snoise(dir * 1.8 + uTime * 0.2) * 0.35);

          vFacing = facing;
          vHeat = computeHeat(dir, uTime, uMouseDirLocal, uMouseProx);
          vMouseFocus = mouseFocus;
          vEnergy = wave;

          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uScrollEnergy;

        varying float vFacing;
        varying float vHeat;
        varying float vMouseFocus;
        varying float vEnergy;

        void main() {
          vec3 outerMuted = vec3(0.50, 0.56, 0.78);
          vec3 frontIce   = vec3(0.82, 0.92, 1.00);
          vec3 warmRose   = vec3(1.00, 0.38, 0.54);

          float frontMask = smoothstep(-0.25, 0.65, vFacing);
          float highlight = clamp(frontMask * (0.48 + vEnergy * 0.52) + vMouseFocus * 0.55 + uScrollEnergy * 0.25, 0.0, 1.15);

          vec3 col = mix(outerMuted, frontIce, clamp(highlight, 0.0, 1.0));
          col = mix(col, warmRose, smoothstep(0.28, 0.92, vHeat) * 0.72);

          // Crisp luminous front triangles, delicate outer perimeter lines (exact match to close-up)
          float alpha = mix(0.14, 0.62, clamp(highlight, 0.0, 1.0)) * mix(0.42, 1.0, frontMask);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
        }
      `,
    });

    this.wireHull = new THREE.LineSegments(wireGeo, this.wireMaterial);
    this.sphereRoot.add(this.wireHull);

    // 4. Geodesic Vertex Star Glints (42 unique vertices of detail=1 hull -> tiny crisp intersection flares!)
    const posAttr = hullBase.getAttribute('position');
    const seen = new Set();
    const verts = [];
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      if (!seen.has(key)) {
        seen.add(key);
        verts.push(x, y, z);
      }
    }
    hullBase.dispose();

    const flareGeo = new THREE.BufferGeometry();
    flareGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));

    this.flareMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.quality.dpr },
        uMouseDirLocal: { value: new THREE.Vector3(0.7, 0.45, 0.55) },
        uMouseProx: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPixelRatio;
        uniform vec3 uMouseDirLocal;
        uniform float uMouseProx;

        varying float vFlare;
        varying float vHeat;

        ${SHARED_GLSL}

        void main() {
          vec3 dir = normalize(position);
          float h = organicSurface(dir, uTime);
          float mouseAlign = dot(dir, uMouseDirLocal);
          float mouseFocus = smoothstep(0.22, 0.95, mouseAlign) * uMouseProx;

          vec3 pos = dir * (1.68 + h * 0.065 + mouseFocus * 0.095);
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * dir);
          float facing = dot(viewNormal, normalize(-mvPos.xyz));

          float heat = computeHeat(dir, uTime, uMouseDirLocal, uMouseProx);
          vec3 waveAxis = normalize(vec3(sin(uTime * 0.28), cos(uTime * 0.22) * 0.7, cos(uTime * 0.28)));
          float wave = smoothstep(0.32, 0.95, dot(dir, waveAxis));

          float flare = smoothstep(0.15, 0.75, facing) * clamp(wave * 0.75 + heat * 0.65 + mouseFocus * 0.8, 0.0, 1.15);

          vFlare = flare;
          vHeat = heat;

          gl_Position = projectionMatrix * mvPos;
          gl_PointSize = clamp((flare * 24.0) * uPixelRatio * (5.1 / max(1.0, -mvPos.z)), 0.0, 38.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vFlare;
        varying float vHeat;

        void main() {
          if (vFlare < 0.03) discard;
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;

          float core = exp(-r * r * 15.0);
          float crossH = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 3.2);
          float crossV = exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 3.2);
          float halo = exp(-r * r * 3.5) * 0.34;

          float alpha = (core + (crossH + crossV) * 0.58 + halo) * vFlare;
          vec3 col = mix(vec3(0.86, 0.94, 1.0), vec3(1.0, 0.58, 0.70), smoothstep(0.35, 0.9, vHeat) * 0.65);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      `,
    });

    this.vertexFlares = new THREE.Points(flareGeo, this.flareMaterial);
    this.sphereRoot.add(this.vertexFlares);
  }

  // Called by main.js when mouse moves or leaves viewport
  setPointer(nx, ny, active) {
    this.pointerTarget.nx = clamp(nx, -1, 1);
    this.pointerTarget.ny = clamp(ny, -1, 1);
    this.pointerTarget.active = active;

    if (!active) {
      this.mouseProxTarget = 0;
      return;
    }

    // Distance from screen center adjusted for aspect ratio so proximity feels circular around the sphere
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const dx = this.pointerTarget.nx * aspect;
    const dy = this.pointerTarget.ny;
    const dist = Math.hypot(dx, dy);

    // Smooth proximity ramp that scales naturally as the sphere enlarges on scroll
    const reach = 0.88 + this.scrollSmooth * 0.52;
    this.mouseProxTarget = clamp(1.0 - (dist - 0.12) / reach, 0, 1);
  }

  // Raw normalized scroll progress (0..1); smoothly double-damped inside _renderFrame
  setScrollProgress(progress) {
    this.scrollTarget = clamp(progress, 0, 1);
    if (this.reducedMotion) {
      this.scrollSmooth = this.scrollTarget;
      this._renderFrame(0.016);
    }
  }

  _renderFrame(dt) {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;

    // 1. Ultra-silky exponential damping for scroll, pointer, and proximity
    // Low decay rate (2.1) ensures even a single wheel click glides like liquid without ever stepping!
    const scrollDamp = this.reducedMotion ? 1 : 1 - Math.exp(-2.1 * safeDt);
    const pointerDamp = this.reducedMotion ? 1 : 1 - Math.exp(-3.4 * safeDt);
    const proxDamp = this.reducedMotion ? 1 : 1 - Math.exp(-2.8 * safeDt);

    const prevScroll = this.scrollSmooth;
    this.scrollSmooth = lerp(this.scrollSmooth, this.scrollTarget, scrollDamp);

    const instVel = safeDt > 0.0001 ? (this.scrollSmooth - prevScroll) / safeDt : 0;
    this.scrollVelSmooth = lerp(this.scrollVelSmooth, instVel * 1.4, pointerDamp);

    this.pointerSmooth.nx = lerp(this.pointerSmooth.nx, this.pointerTarget.nx, pointerDamp);
    this.pointerSmooth.ny = lerp(this.pointerSmooth.ny, this.pointerTarget.ny, pointerDamp);
    this.mouseProxSmooth = lerp(this.mouseProxSmooth, this.mouseProxTarget, proxDamp);

    // 2. Smooth idle rotation + ultra-smooth scroll-driven rotation & enlargement
    if (!this.reducedMotion) {
      this.idleSpinY += safeDt * 0.11;
      this.idleSpinX = Math.sin(this.elapsed * 0.22) * 0.14;
    }

    const s = this.scrollSmooth;
    // Smooth eased enlargement as user scrolls down (1.0 -> 2.15x on desktop, 0.78 -> 1.68x on mobile)
    const baseScale = this.quality.isMobile ? 0.78 : 1.02;
    const growth = this.quality.isMobile ? 0.92 : 1.15;
    const scale = baseScale + s * growth;

    // Smooth subtle lean toward the approaching mouse side
    const leanX = this.pointerSmooth.nx * 0.18 * this.mouseProxSmooth;
    const leanY = -this.pointerSmooth.ny * 0.14 * this.mouseProxSmooth;
    this.sphereRoot.position.set(leanX, leanY, 0);
    this.sphereRoot.scale.setScalar(scale);

    // Smooth continuous rotation: idle spin + fluid scroll turn + gentle tilt toward cursor side
    this.sphereRoot.rotation.set(
      this.idleSpinX + s * 0.55 + this.pointerSmooth.ny * 0.28 * (0.35 + this.mouseProxSmooth * 0.65),
      this.idleSpinY + s * Math.PI * 2.15 + this.pointerSmooth.nx * 0.34 * (0.35 + this.mouseProxSmooth * 0.65),
      -this.pointerSmooth.nx * 0.06
    );
    this.sphereRoot.updateMatrixWorld();

    // Subtle camera push-in on scroll & soft parallax
    this.camera.position.set(
      this.pointerSmooth.nx * 0.18,
      -this.pointerSmooth.ny * 0.14,
      lerp(5.25, 4.45, s)
    );
    this.camera.lookAt(0, 0, 0);

    // 3. Transform cursor approach direction into sphere LOCAL space
    // so approaching from top-right ALWAYS lights & morphs the top-right side of the rotating sphere!
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const wx = this.pointerSmooth.nx * aspect;
    const wy = -this.pointerSmooth.ny;
    const wz = 0.72; // Biased slightly toward the front-facing hemisphere
    this.tmpMouseWorld.set(wx, wy, wz).normalize();
    this.tmpInvQuat.copy(this.sphereRoot.quaternion).invert();
    this.tmpMouseLocal.copy(this.tmpMouseWorld).applyQuaternion(this.tmpInvQuat).normalize();

    // 4. Push uniforms to GPU shaders
    this.bgMaterial.uniforms.uMouse.value.set(this.pointerSmooth.nx, this.pointerSmooth.ny);

    const pu = this.particleMaterial.uniforms;
    pu.uTime.value = this.elapsed;
    pu.uMouseDirLocal.value.copy(this.tmpMouseLocal);
    pu.uMouseProx.value = this.mouseProxSmooth;
    pu.uScrollVel.value = this.scrollVelSmooth;

    const wu = this.wireMaterial.uniforms;
    wu.uTime.value = this.elapsed;
    wu.uMouseDirLocal.value.copy(this.tmpMouseLocal);
    wu.uMouseProx.value = this.mouseProxSmooth;
    wu.uScrollEnergy.value = clamp(Math.abs(this.scrollVelSmooth) * 1.1, 0, 1);

    const fu = this.flareMaterial.uniforms;
    fu.uTime.value = this.elapsed;
    fu.uMouseDirLocal.value.copy(this.tmpMouseLocal);
    fu.uMouseProx.value = this.mouseProxSmooth;

    // 5. Render (Bloom or fast direct path)
    if (this.bloomEnabled && this.composer && this.bloomPass) {
      this.bloomPass.strength = 0.66 + this.mouseProxSmooth * 0.14;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _tick(now) {
    if (this.isDisposed || this.isPaused) return;
    this.rafId = requestAnimationFrame(this._tick);

    const dt = (now - this.lastTime) / 1000;
    this.lastTime = now;

    // Rolling FPS monitor — seamlessly disables Bloom if sustained FPS drops below 38
    if (this.bloomEnabled && dt > 0 && dt < 0.25) {
      this.fpsAccum += dt;
      this.fpsFrames += 1;
      if (this.fpsAccum >= 1.5) {
        const avgFps = this.fpsFrames / this.fpsAccum;
        if (avgFps < 38) {
          this.lowFpsStrikes += 1;
          if (this.lowFpsStrikes >= 2) {
            this.bloomEnabled = false;
            this.renderer.setPixelRatio(1);
            this.particleMaterial.uniforms.uPixelRatio.value = 1;
            this.flareMaterial.uniforms.uPixelRatio.value = 1;
          }
        } else {
          this.lowFpsStrikes = 0;
        }
        this.fpsAccum = 0;
        this.fpsFrames = 0;
      }
    }

    this._renderFrame(dt);
  }

  _onVisibility() {
    if (document.hidden) {
      this.isPaused = true;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    } else {
      this.isPaused = false;
      this.lastTime = performance.now();
      if (!this.reducedMotion && !this.isDisposed && !this.rafId) {
        this.rafId = requestAnimationFrame(this._tick);
      }
    }
  }

  _onContextLost(e) {
    e.preventDefault();
    this.isPaused = true;
    document.documentElement.classList.remove('webgl-ready');
  }

  _onResize() {
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      if (this.isDisposed || !this.renderer) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.quality.isMobile = w < 860;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      if (this.composer && this.bloomPass) {
        this.composer.setSize(w, h);
        this.bloomPass.setSize(
          Math.max(1, Math.floor(w * 0.5)),
          Math.max(1, Math.floor(h * 0.5))
        );
      }
      if (this.reducedMotion) this._renderFrame(0.016);
    }, 120);
  }
}
