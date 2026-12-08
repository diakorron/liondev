import * as THREE from 'three';

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

function detectQualityTier(reducedMotion) {
  const isMobile = window.innerWidth < 960;
  const cores = navigator.hardwareConcurrency || 8;
  const mem = navigator.deviceMemory || 8;

  if (reducedMotion) {
    return {
      tier: 'reduced',
      dpr: Math.min(window.devicePixelRatio || 1, 1.5),
      particles: isMobile ? 1200 : 2400,
      useBloom: false,
      isMobile,
    };
  }

  if (isMobile || cores <= 4 || mem <= 4) {
    return {
      tier: 'low',
      dpr: Math.min(window.devicePixelRatio || 1, 1.2),
      particles: isMobile ? 1600 : 2200,
      useBloom: false,
      isMobile,
    };
  }

  if (cores <= 6 || window.innerWidth < 1280) {
    return {
      tier: 'medium',
      dpr: Math.min(window.devicePixelRatio || 1, 1.4),
      particles: 3000,
      useBloom: true,
      isMobile: false,
    };
  }

  return {
    tier: 'high',
    dpr: Math.min(window.devicePixelRatio || 1, 1.5),
    particles: 4000,
    useBloom: true,
    isMobile: false,
  };
}

// Compact Ashima 3D Simplex Noise — fast pure-GPU organic flow (zero texture lookups)
const SIMPLEX_3D_GLSL = /* glsl */ `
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

  // Shared organic surface displacement used by particles, geodesic cage, and vertex star glints
  float organicHeight(vec3 dir, float t) {
    float n1 = snoise(dir * 1.48 + vec3(t * 0.22, -t * 0.16, t * 0.18));
    float n2 = snoise(dir * 2.75 - vec3(t * 0.28, t * 0.21, -t * 0.17));
    return n1 * 0.72 + n2 * 0.28;
  }

  // Traveling triangular energy surge field (sweeps organically across the sphere)
  float energyWaveField(vec3 dir, float t, float surgeLevel) {
    vec3 sweepAxis = normalize(vec3(
      sin(t * 0.42),
      cos(t * 0.31) * 0.85,
      cos(t * 0.42)
    ));
    float band = dot(dir, sweepAxis);
    float warp = snoise(dir * 2.1 + vec3(0.0, t * 0.35, -t * 0.25)) * 0.45;
    float focus = smoothstep(0.18, 0.86, band + warp);
    // Natural breathing cycle so triangulation periodically flares up then relaxes
    float breathe = 0.5 + 0.5 * sin(t * 0.58 - 0.8);
    float cycle = smoothstep(0.15, 0.92, breathe);
    return focus * clamp(cycle * 0.95 + surgeLevel, 0.0, 1.35);
  }
`;

export class SphereSceneController {
  constructor(canvas, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.reducedMotion = reducedMotion;
    this.quality = detectQualityTier(reducedMotion);
    this.isDisposed = false;
    this.isPaused = false;
    this.isObscuredByLight = false;
    this.rafId = null;

    // Auto FPS guard (gracefully disables Bloom if sustained FPS < 38)
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.lowFpsStrikes = 0;

    this.activeMode = null;
    this.modeTime = 0;
    this.elapsed = 1.8; // Start at an already expressive visual phase
    this.lastTime = 0;

    // Input state
    this.mouseTarget = { x: 0, y: 0 };
    this.mouseCurrent = { x: 0, y: 0 };
    this.scrollVelocityTarget = 0;
    this.scrollVelocity = 0;

    // Scroll choreography state (centered in Hero right behind the title!)
    this.scrollState = {
      posX: 0.0,
      posY: 0.02,
      posZ: 0.0,
      scale: this.quality.isMobile ? 0.74 : 1.0,
      rotY: 0.0,
      rotX: 0.08,
      camZ: 5.2,
      camY: 0.0,
      camFov: 42,
      globalOpacity: 1.0,
      dimFactor: 1.0,
      wireSpread: 1.0,
      surgeBase: 0.0,
      horizonIntensity: 1.0,
    };

    // Smoothed runtime state (zero per-frame GC)
    this.cur = {
      posX: 0.0,
      posY: 0.02,
      posZ: 0.0,
      scale: this.scrollState.scale,
      rotY: 0.0,
      camX: 0.0,
      camY: 0.0,
      camZ: 5.2,
      camFov: 42,
      noiseAmp: 0.175,
      wireOpacity: 0.14,
      wireScale: 1.0,
      surgeLevel: 0.0,
      pinkIntensity: 1.0,
      scanActive: 0.0,
      explode: 0.0,
      globeMorph: 0.0,
      gridOpacity: 0.0,
      orbitalOpacity: 0.0,
      arcsOpacity: 0.0,
      bloomStrength: 0.56,
      globalOpacity: 1.0,
      horizonIntensity: 1.0,
      spinSpeed: 0.11,
      pointScaleBoost: 1.0,
    };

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
    this.renderer.setClearColor('#06070b', 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      42,
      window.innerWidth / window.innerHeight,
      0.1,
      40
    );
    this.camera.position.set(0, 0, 5.2);

    this._buildBackgroundBackdrop();
    this._buildParticleSphere();
    this._buildGeodesicCageAndFlares();
    this._buildOnDemandGuides();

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
      this.composer.setPixelRatio(Math.min(this.quality.dpr, 1.25));
      this.composer.setSize(w, h);

      this.composer.addPass(new RenderPass(this.scene, this.camera));

      // Half-resolution bloom: ~75% lower fill-rate cost + velvety photographic glow
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
        0.56,
        0.68,
        0.24
      );
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.bloomEnabled = true;
    } catch {
      this.bloomEnabled = false;
    }
  }

  // Fullscreen dark-space + bottom cobalt-indigo horizon glow rendered directly in WebGL
  // so Bloom blends seamlessly with zero alpha artifacts
  _buildBackgroundBackdrop() {
    const bgGeo = new THREE.PlaneGeometry(2, 2);
    this.bgMaterial = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uHorizon: { value: 1.0 },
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
        uniform float uHorizon;
        uniform vec2 uMouse;
        varying vec2 vUv;

        void main() {
          vec3 deepBlack = vec3(0.023, 0.025, 0.038);
          vec3 cobaltGlow = vec3(0.115, 0.162, 0.44);
          vec3 softIndigo = vec3(0.06, 0.082, 0.24);

          // Rich bottom horizon glow like bynar.io screenshots 2-5
          float horizonY = smoothstep(0.56, 0.0, vUv.y);
          float centerBias = 1.0 - abs(vUv.x - (0.5 + uMouse.x * 0.04)) * 0.55;
          float glow = pow(horizonY, 1.65) * clamp(centerBias, 0.45, 1.0) * uHorizon;

          // Subtle ambient halo right behind sphere center
          float haloDist = length((vUv - vec2(0.5, 0.5)) * vec2(1.4, 1.0));
          float halo = smoothstep(0.62, 0.0, haloDist) * 0.14 * uHorizon;

          vec3 col = mix(deepBlack, softIndigo, glow * 0.85 + halo);
          col = mix(col, cobaltGlow, pow(horizonY, 2.5) * uHorizon * 0.72);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const bgMesh = new THREE.Mesh(bgGeo, this.bgMaterial);
    bgMesh.frustumCulled = false;
    bgMesh.renderOrder = -10;
    this.scene.add(bgMesh);
  }

  _buildParticleSphere() {
    this.sphereRoot = new THREE.Group();
    this.scene.add(this.sphereRoot);

    // Subtle dark occlusion core inside the dot shell so front-facing particles pop with 3D depth
    const occGeo = new THREE.SphereGeometry(1.24, 28, 20);
    this.occMaterial = new THREE.MeshBasicMaterial({
      color: '#06070d',
      transparent: true,
      opacity: 0.78,
      depthWrite: true,
    });
    this.occCore = new THREE.Mesh(occGeo, this.occMaterial);
    this.sphereRoot.add(this.occCore);

    // Dense uniform Fibonacci sphere particle shell (exact bynar.io look!)
    const count = this.quality.particles;
    const dirs = new Float32Array(count * 3);
    const globeDirs = new Float32Array(count * 3);
    const seeds = new Float32Array(count * 3);
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const y = 1 - (i / (count - 1)) * 2;
      const rSlice = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;

      // Tiny organic jitter so dots look natural rather than rigid machine spirals
      const jx = (Math.random() - 0.5) * 0.032;
      const jy = (Math.random() - 0.5) * 0.032;
      const jz = (Math.random() - 0.5) * 0.032;

      const ux = Math.cos(theta) * rSlice;
      const uy = y;
      const uz = Math.sin(theta) * rSlice;

      const nx = ux + jx;
      const ny = uy + jy;
      const nz = uz + jz;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      dirs[i3] = nx * invLen;
      dirs[i3 + 1] = ny * invLen;
      dirs[i3 + 2] = nz * invLen;

      // Clean unjittered latitude/longitude globe target
      globeDirs[i3] = ux;
      globeDirs[i3 + 1] = uy;
      globeDirs[i3 + 2] = uz;

      seeds[i3] = Math.random(); // brightness/size jitter
      seeds[i3 + 1] = Math.random() * Math.PI * 2; // twinkle phase
      seeds[i3 + 2] = Math.random(); // radial thickness variance
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(dirs, 3));
    geo.setAttribute('aGlobeDir', new THREE.BufferAttribute(globeDirs, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

    this.particleMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.quality.dpr },
        uNoiseAmp: { value: 0.175 },
        uScrollVel: { value: 0 },
        uPinkIntensity: { value: 1.0 },
        uSurgeLevel: { value: 0.0 },
        uScanActive: { value: 0.0 },
        uScanY: { value: 0.0 },
        uExplode: { value: 0.0 },
        uGlobeMorph: { value: 0.0 },
        uPointBoost: { value: 1.0 },
        uGlobalOpacity: { value: 1.0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aGlobeDir;
        attribute vec3 aSeed;

        uniform float uTime;
        uniform float uPixelRatio;
        uniform float uNoiseAmp;
        uniform float uScrollVel;
        uniform float uPinkIntensity;
        uniform float uSurgeLevel;
        uniform float uScanActive;
        uniform float uScanY;
        uniform float uExplode;
        uniform float uGlobeMorph;
        uniform float uPointBoost;

        varying float vFacing;
        varying float vRim;
        varying float vPink;
        varying float vCrest;
        varying float vScanBand;
        varying float vSeed;

        ${SIMPLEX_3D_GLSL}

        void main() {
          vec3 unitDir = normalize(mix(position, aGlobeDir, uGlobeMorph));

          // Continuous flowing simplex surface waves (reduces cleanly when morphed to globe)
          float h = organicHeight(unitDir, uTime);
          float amp = mix(uNoiseAmp, 0.025, uGlobeMorph);
          float shellOffset = (aSeed.z - 0.5) * 0.055 * (1.0 - uGlobeMorph);
          float radius = 1.44 + h * amp + shellOffset + uExplode * (0.28 + aSeed.z * 0.35);

          vec3 pos = unitDir * radius;

          // Subtle elastic twist on fast scroll
          float twist = clamp(uScrollVel, -1.5, 1.5) * 0.22 * (unitDir.y + 0.35);
          float cs = cos(twist);
          float sn = sin(twist);
          pos.xz = mat2(cs, -sn, sn, cs) * pos.xz;

          // Traveling dual rose-pink / magenta hotspots sweeping around opposite rims (screenshots 3, 4, 5)
          vec3 pinkDirA = normalize(vec3(cos(uTime * 0.36), sin(uTime * 0.27) * 0.72, sin(uTime * 0.36)));
          vec3 pinkDirB = normalize(vec3(-cos(uTime * 0.29 + 1.2), -sin(uTime * 0.34) * 0.65, sin(uTime * 0.29 + 1.2)));
          float patchNoise = snoise(unitDir * 2.2 + vec3(uTime * 0.18, -uTime * 0.14, 0.0)) * 0.28;
          float hotA = smoothstep(0.32, 0.92, dot(unitDir, pinkDirA) + patchNoise);
          float hotB = smoothstep(0.38, 0.94, dot(unitDir, pinkDirB) - patchNoise * 0.8);
          float pinkHeat = clamp((hotA + hotB * 0.85) * uPinkIntensity, 0.0, 1.0);

          // View-space facing & Fresnel rim
          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * unitDir);
          vec3 viewDir = normalize(-mvPos.xyz);
          float facing = dot(viewNormal, viewDir);
          float rim = pow(1.0 - clamp(abs(facing), 0.0, 1.0), 1.45);

          // Energy wave & renderer scanline boost
          float surge = energyWaveField(unitDir, uTime, uSurgeLevel);
          float scanBand = smoothstep(0.16, 0.0, abs(pos.y - uScanY)) * uScanActive;

          vFacing = facing;
          vRim = rim;
          vPink = pinkHeat;
          vCrest = clamp(h * 0.5 + 0.5 + surge * 0.35, 0.0, 1.35);
          vScanBand = scanBand;
          vSeed = aSeed.x;

          gl_Position = projectionMatrix * mvPos;

          // Crisp pinpoint dots that brighten and grow slightly along ridges, rim, and pink heat patches
          float twinkle = 0.88 + 0.12 * sin(uTime * 2.2 + aSeed.y);
          float baseSize = (1.55 + aSeed.x * 1.35 + rim * 1.15 + pinkHeat * 0.85 + scanBand * 1.4) * twinkle * uPointBoost;
          gl_PointSize = clamp(baseSize * uPixelRatio * (5.2 / max(1.0, -mvPos.z)), 1.3, 8.5);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uGlobalOpacity;

        varying float vFacing;
        varying float vRim;
        varying float vPink;
        varying float vCrest;
        varying float vScanBand;
        varying float vSeed;

        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;

          // Tight luminous pinpoint dot core with soft micro-halo
          float dotCore = smoothstep(0.5, 0.08, d);
          float hotCore = smoothstep(0.24, 0.0, d);

          // Palette directly sampled from bynar.io screenshots:
          // soft slate-blue interior -> bright ice periwinkle rim -> warm rose/coral pink energy waves
          vec3 innerBlue = vec3(0.42, 0.52, 0.86);
          vec3 rimIce    = vec3(0.84, 0.90, 1.00);
          vec3 rosePink  = vec3(1.00, 0.34, 0.56);
          vec3 warmCoral = vec3(1.00, 0.62, 0.78);

          vec3 baseCol = mix(innerBlue, rimIce, clamp(vRim * 0.82 + vCrest * 0.28, 0.0, 1.0));
          vec3 pinkCol = mix(rosePink, warmCoral, clamp(vRim * 0.6 + hotCore * 0.4, 0.0, 1.0));
          vec3 col = mix(baseCol, pinkCol, smoothstep(0.12, 0.88, vPink));

          // Bright white pinpoint spark on crests & scanline
          col += vec3(0.28, 0.34, 0.45) * hotCore * (0.35 + vRim * 0.55);
          col += vec3(0.45, 0.68, 1.0) * vScanBand * 0.95;

          // Front hemisphere crisp, far hemisphere softly attenuated for genuine 3D spherical volume
          float depthFade = mix(0.22, 1.0, smoothstep(-0.35, 0.42, vFacing));
          // Slightly dimmer right in the center so hero typography stays razor-sharp
          float centerReadability = mix(0.58, 1.0, clamp(vRim * 1.15 + vPink * 0.45 + vCrest * 0.2, 0.0, 1.0));

          float alpha = dotCore * depthFade * centerReadability * (0.72 + vSeed * 0.28) * uGlobalOpacity;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      `,
    });

    this.particlePoints = new THREE.Points(geo, this.particleMaterial);
    this.sphereRoot.add(this.particlePoints);
  }

  // Outer geodesic wireframe cage + sweeping triangular energy surges + glowing vertex star glints
  _buildGeodesicCageAndFlares() {
    const baseIco = new THREE.IcosahedronGeometry(1.56, 2);

    // 1. Geodesic Wireframe Lines
    const wireGeo = new THREE.WireframeGeometry(baseIco);
    this.wireMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uNoiseAmp: { value: 0.175 },
        uBaseOpacity: { value: 0.14 },
        uSurgeLevel: { value: 0.0 },
        uPinkIntensity: { value: 1.0 },
        uScanActive: { value: 0.0 },
        uScanY: { value: 0.0 },
        uGlobalOpacity: { value: 1.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uNoiseAmp;
        uniform float uSurgeLevel;
        uniform float uPinkIntensity;

        varying float vWave;
        varying float vPink;
        varying float vFacing;
        varying float vLocalY;

        ${SIMPLEX_3D_GLSL}

        void main() {
          vec3 dir = normalize(position);
          float h = organicHeight(dir, uTime);
          vec3 pos = dir * (1.56 + h * uNoiseAmp * 0.58);
          vLocalY = pos.y;

          vWave = energyWaveField(dir, uTime, uSurgeLevel);

          vec3 pinkDirA = normalize(vec3(cos(uTime * 0.36), sin(uTime * 0.27) * 0.72, sin(uTime * 0.36)));
          vPink = smoothstep(0.32, 0.9, dot(dir, pinkDirA)) * uPinkIntensity;

          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * dir);
          vFacing = dot(viewNormal, normalize(-mvPos.xyz));

          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uBaseOpacity;
        uniform float uScanActive;
        uniform float uScanY;
        uniform float uGlobalOpacity;

        varying float vWave;
        varying float vPink;
        varying float vFacing;
        varying float vLocalY;

        void main() {
          vec3 cageCol   = vec3(0.45, 0.56, 0.88);
          vec3 surgeCol  = vec3(0.76, 0.88, 1.00);
          vec3 pinkEdge  = vec3(1.00, 0.42, 0.66);

          float frontMask = mix(0.28, 1.0, smoothstep(-0.3, 0.45, vFacing));
          float scanHighlight = 0.0;
          if (uScanActive > 0.01) {
            float above = smoothstep(uScanY - 0.12, uScanY + 0.12, vLocalY);
            float line = smoothstep(0.11, 0.0, abs(vLocalY - uScanY));
            scanHighlight = (above * 0.65 + line * 0.9) * uScanActive;
          }

          float energy = clamp(vWave * 0.78 + scanHighlight, 0.0, 1.25);
          vec3 col = mix(cageCol, surgeCol, clamp(energy, 0.0, 1.0));
          col = mix(col, pinkEdge, vPink * 0.55);

          float alpha = (uBaseOpacity + energy * 0.52) * frontMask * uGlobalOpacity;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
        }
      `,
    });
    this.wireframeCage = new THREE.LineSegments(wireGeo, this.wireMaterial);
    this.sphereRoot.add(this.wireframeCage);

    // 2. Deduplicated Geodesic Vertices (~162 points) -> 4-point Star Glints (exact match to Screenshots 3 & 4!)
    const posAttr = baseIco.getAttribute('position');
    const uniqueMap = new Map();
    const uniqueVerts = [];
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const key = `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, true);
        uniqueVerts.push(x, y, z);
      }
    }
    baseIco.dispose();

    const flareGeo = new THREE.BufferGeometry();
    flareGeo.setAttribute('position', new THREE.Float32BufferAttribute(uniqueVerts, 3));

    this.flareMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.quality.dpr },
        uNoiseAmp: { value: 0.175 },
        uSurgeLevel: { value: 0.0 },
        uPinkIntensity: { value: 1.0 },
        uGlobalOpacity: { value: 1.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPixelRatio;
        uniform float uNoiseAmp;
        uniform float uSurgeLevel;
        uniform float uPinkIntensity;

        varying float vFlare;
        varying float vPink;

        ${SIMPLEX_3D_GLSL}

        void main() {
          vec3 dir = normalize(position);
          float h = organicHeight(dir, uTime);
          vec3 pos = dir * (1.56 + h * uNoiseAmp * 0.58);

          vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
          vec3 viewNormal = normalize(normalMatrix * dir);
          float facing = dot(viewNormal, normalize(-mvPos.xyz));

          float wave = energyWaveField(dir, uTime, uSurgeLevel);
          // Only peak vertices on the front hemisphere flare into bright star-glints
          float flare = smoothstep(0.46, 1.02, wave) * smoothstep(0.05, 0.55, facing);

          vec3 pinkDirA = normalize(vec3(cos(uTime * 0.36), sin(uTime * 0.27) * 0.72, sin(uTime * 0.36)));
          vPink = smoothstep(0.35, 0.9, dot(dir, pinkDirA)) * uPinkIntensity;
          vFlare = flare;

          gl_Position = projectionMatrix * mvPos;
          gl_PointSize = clamp((flare * 26.0 + 0.01) * uPixelRatio * (5.0 / max(1.0, -mvPos.z)), 0.0, 44.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uGlobalOpacity;
        varying float vFlare;
        varying float vPink;

        void main() {
          if (vFlare < 0.02) discard;
          vec2 p = (gl_PointCoord - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;

          // Crisp 4-point star glint + bright luminous nucleus (matches intersections in screenshots 3 & 4)
          float core = exp(-r * r * 14.0);
          float crossH = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 3.0);
          float crossV = exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 3.0);
          float halo = exp(-r * r * 3.2) * 0.38;

          float intensity = (core + (crossH + crossV) * 0.65 + halo) * vFlare;
          vec3 starCol = mix(vec3(0.84, 0.92, 1.0), vec3(1.0, 0.72, 0.86), vPink * 0.45);

          gl_FragColor = vec4(starCol, clamp(intensity * uGlobalOpacity, 0.0, 1.0));
        }
      `,
    });

    this.vertexFlares = new THREE.Points(flareGeo, this.flareMaterial);
    this.sphereRoot.add(this.vertexFlares);
  }

  // On-demand guides (0 draw calls when invisible)
  _buildOnDemandGuides() {
    // A. Scene coordinate grid & XYZ axes (01 / Scene)
    this.sceneGuides = new THREE.Group();
    this.sceneGuides.visible = false;

    const gridHelper = new THREE.GridHelper(5.2, 14, '#3b5bfe', '#1c2345');
    gridHelper.position.y = -1.85;
    const gridMats = Array.isArray(gridHelper.material)
      ? gridHelper.material
      : [gridHelper.material];
    gridMats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0;
      m.depthWrite = false;
    });
    this.gridMaterials = gridMats;
    this.sceneGuides.add(gridHelper);

    const axisDefs = [
      { pts: [new THREE.Vector3(-2.5, 0, 0), new THREE.Vector3(2.5, 0, 0)], color: '#ff5a82' },
      { pts: [new THREE.Vector3(0, -2.2, 0), new THREE.Vector3(0, 2.2, 0)], color: '#45e5a0' },
      { pts: [new THREE.Vector3(0, 0, -2.5), new THREE.Vector3(0, 0, 2.5)], color: '#5377ff' },
    ];
    this.axisMaterials = [];
    axisDefs.forEach(({ pts, color }) => {
      const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.axisMaterials.push(mat);
      this.sceneGuides.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
    });
    this.sphereRoot.add(this.sceneGuides);

    // B. Orbital trajectories (Education / Simulations)
    this.orbitalGuides = new THREE.Group();
    this.orbitalGuides.visible = false;
    this.orbitalMaterials = [];
    this.orbitSatellites = [];

    const ringCfgs = [
      { r: 1.98, rx: Math.PI * 0.36, rz: 0.25, speed: 0.85, phase: 0 },
      { r: 2.24, rx: -Math.PI * 0.28, rz: -0.62, speed: -0.65, phase: 2.0 },
      { r: 2.48, rx: Math.PI * 0.54, rz: 0.92, speed: 0.5, phase: 4.1 },
    ];
    const satGeo = new THREE.SphereGeometry(0.05, 10, 10);
    ringCfgs.forEach((cfg) => {
      const grp = new THREE.Group();
      grp.rotation.set(cfg.rx, 0, cfg.rz);
      const rMat = new THREE.MeshBasicMaterial({
        color: '#6b88ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.orbitalMaterials.push(rMat);
      grp.add(new THREE.Mesh(new THREE.TorusGeometry(cfg.r, 0.0045, 6, 72), rMat));

      const sMat = new THREE.MeshBasicMaterial({
        color: '#dce6ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.orbitalMaterials.push(sMat);
      const sat = new THREE.Mesh(satGeo, sMat);
      grp.add(sat);
      this.orbitSatellites.push({ sat, r: cfg.r, speed: cfg.speed, phase: cfg.phase });
      this.orbitalGuides.add(grp);
    });
    this.sphereRoot.add(this.orbitalGuides);

    // C. Data globe arcs (Data & Maps)
    this.globeGuides = new THREE.Group();
    this.globeGuides.visible = false;
    this.arcMaterials = [];
    const arcPairs = [
      [new THREE.Vector3(1.5, 0.65, 0.35), new THREE.Vector3(-0.9, 1.1, 0.85)],
      [new THREE.Vector3(-1.3, 0.4, -0.9), new THREE.Vector3(0.8, -0.9, 1.15)],
      [new THREE.Vector3(0.2, 1.55, -0.5), new THREE.Vector3(1.1, -0.8, -0.95)],
      [new THREE.Vector3(-1.1, -0.9, 0.85), new THREE.Vector3(1.3, 0.8, -0.6)],
    ];
    arcPairs.forEach(([a, b]) => {
      const start = a.clone().normalize().multiplyScalar(1.48);
      const end = b.clone().normalize().multiplyScalar(1.48);
      const mid = start.clone().add(end).multiplyScalar(0.5).normalize().multiplyScalar(2.15);
      const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
      const mat = new THREE.LineBasicMaterial({
        color: '#7da2ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.arcMaterials.push(mat);
      this.globeGuides.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(28)), mat));
    });
    this.sphereRoot.add(this.globeGuides);
  }

  // Public API
  setScrollTarget(partial) {
    Object.assign(this.scrollState, partial);
    if (this.reducedMotion) this._renderFrame(0.016);
  }

  setPointer(nx, ny) {
    this.mouseTarget.x = clamp(nx, -1, 1);
    this.mouseTarget.y = clamp(ny, -1, 1);
  }

  setScrollVelocity(vel) {
    this.scrollVelocityTarget = clamp(vel, -1.6, 1.6);
  }

  setInteractiveMode(mode) {
    if (this.activeMode === mode) return;
    this.activeMode = mode || null;
    this.modeTime = 0;
    if (this.reducedMotion) this._renderFrame(0.016);
  }

  // Smart GPU optimization: skip rendering WebGL completely while fully hidden under light #eceefa band
  setObscuredByLight(obscured) {
    if (this.isObscuredByLight === obscured) return;
    this.isObscuredByLight = obscured;
    if (!obscured && !this.isPaused && !this.reducedMotion && !this.rafId && !this.isDisposed) {
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this._tick);
    }
  }

  _computeTargets() {
    const s = this.scrollState;
    const m = this.activeMode;

    const t = {
      posX: s.posX,
      posY: s.posY,
      posZ: s.posZ,
      scale: s.scale,
      camX: 0,
      camY: s.camY,
      camZ: s.camZ,
      camFov: s.camFov,
      noiseAmp: 0.175,
      wireOpacity: 0.14 * s.dimFactor,
      wireScale: s.wireSpread,
      surgeLevel: s.surgeBase,
      pinkIntensity: 1.0,
      scanActive: 0.0,
      explode: 0.0,
      globeMorph: 0.0,
      gridOpacity: 0.0,
      orbitalOpacity: 0.0,
      arcsOpacity: 0.0,
      bloomStrength: 0.56 * s.dimFactor,
      globalOpacity: s.globalOpacity,
      horizonIntensity: s.horizonIntensity,
      spinSpeed: 0.11,
      pointScaleBoost: 1.0,
    };

    if (!m) return t;

    switch (m) {
      case 'hero-cta':
        t.surgeLevel = 0.72;
        t.wireOpacity = 0.34;
        t.bloomStrength = 0.72;
        t.spinSpeed = 0.24;
        break;
      case 'about-abstraction':
        t.wireOpacity = 0.36;
        t.wireScale = 1.08;
        t.surgeLevel = 0.55;
        break;
      case 'about-devices':
        t.orbitalOpacity = 0.45;
        t.noiseAmp = 0.11;
        t.pinkIntensity = 0.75;
        break;
      case 'about-webgpu':
        t.noiseAmp = 0.28;
        t.surgeLevel = 0.85;
        t.pinkIntensity = 1.4;
        t.bloomStrength = 0.78;
        break;

      // Architecture 6 live demos (all preserving the exact particle-sphere DNA)
      case 'arch-scene':
        t.gridOpacity = 0.75;
        t.camY = 0.62;
        t.camZ = 5.95;
        t.wireOpacity = 0.2;
        break;
      case 'arch-camera':
        t.camX = 1.4;
        t.camY = 1.3;
        t.camZ = 6.2;
        t.camFov = 31;
        t.orbitalOpacity = 0.35;
        break;
      case 'arch-geometry':
        t.wireOpacity = 0.46;
        t.surgeLevel = 0.92;
        t.wireScale = 1.05;
        t.noiseAmp = 0.12;
        break;
      case 'arch-lights':
        t.pinkIntensity = 1.65;
        t.pointScaleBoost = 1.18;
        t.bloomStrength = 0.8;
        t.spinSpeed = 0.26;
        break;
      case 'arch-renderer':
        t.scanActive = 1.0;
        t.wireOpacity = 0.28;
        t.surgeLevel = 0.35;
        t.bloomStrength = 0.68;
        break;
      case 'arch-shaders':
        t.noiseAmp = 0.34;
        t.surgeLevel = 0.82;
        t.pinkIntensity = 1.35;
        t.bloomStrength = 0.82;
        break;

      // Finale resources subtle interactive accents
      case 'case-configurator':
        t.pinkIntensity = 1.45;
        t.surgeLevel = 0.65;
        t.spinSpeed = 0.22;
        break;
      case 'case-exploded':
        t.explode = 0.85;
        t.wireScale = 1.24;
        t.wireOpacity = 0.32;
        t.surgeLevel = 0.55;
        break;
      case 'case-globe':
        t.globeMorph = 1.0;
        t.arcsOpacity = 0.82;
        t.pinkIntensity = 0.35;
        t.wireOpacity = 0.08;
        break;
      case 'case-orbits':
        t.orbitalOpacity = 0.85;
        t.noiseAmp = 0.12;
        t.spinSpeed = 0.2;
        break;
    }

    return t;
  }

  _renderFrame(dt) {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;
    if (this.activeMode) this.modeTime += safeDt;

    // Silky framerate-independent exponential damping
    const damp = this.reducedMotion ? 1 : 1 - Math.exp(-4.2 * safeDt);
    const fastDamp = this.reducedMotion ? 1 : 1 - Math.exp(-7.0 * safeDt);

    this.mouseCurrent.x = lerp(this.mouseCurrent.x, this.mouseTarget.x, fastDamp);
    this.mouseCurrent.y = lerp(this.mouseCurrent.y, this.mouseTarget.y, fastDamp);
    this.scrollVelocity = lerp(this.scrollVelocity, this.scrollVelocityTarget, fastDamp);
    this.scrollVelocityTarget = lerp(this.scrollVelocityTarget, 0, fastDamp * 0.55);

    const tgt = this._computeTargets();
    const c = this.cur;

    c.posX = lerp(c.posX, tgt.posX, damp);
    c.posY = lerp(c.posY, tgt.posY, damp);
    c.posZ = lerp(c.posZ, tgt.posZ, damp);
    c.scale = lerp(c.scale, tgt.scale, damp);
    c.camX = lerp(c.camX, tgt.camX, damp);
    c.camY = lerp(c.camY, tgt.camY, damp);
    c.camZ = lerp(c.camZ, tgt.camZ, damp);
    c.camFov = lerp(c.camFov, tgt.camFov, damp);

    c.noiseAmp = lerp(c.noiseAmp, tgt.noiseAmp, damp);
    c.wireOpacity = lerp(c.wireOpacity, tgt.wireOpacity, damp);
    c.wireScale = lerp(c.wireScale, tgt.wireScale, damp);
    c.surgeLevel = lerp(c.surgeLevel, tgt.surgeLevel, damp);
    c.pinkIntensity = lerp(c.pinkIntensity, tgt.pinkIntensity, damp);
    c.scanActive = lerp(c.scanActive, tgt.scanActive, damp);
    c.explode = lerp(c.explode, tgt.explode, damp);
    c.globeMorph = lerp(c.globeMorph, tgt.globeMorph, damp);
    c.gridOpacity = lerp(c.gridOpacity, tgt.gridOpacity, damp);
    c.orbitalOpacity = lerp(c.orbitalOpacity, tgt.orbitalOpacity, damp);
    c.arcsOpacity = lerp(c.arcsOpacity, tgt.arcsOpacity, damp);
    c.bloomStrength = lerp(c.bloomStrength, tgt.bloomStrength, damp);
    c.globalOpacity = lerp(c.globalOpacity, tgt.globalOpacity, damp);
    c.horizonIntensity = lerp(c.horizonIntensity, tgt.horizonIntensity, damp);
    c.spinSpeed = lerp(c.spinSpeed, tgt.spinSpeed, damp);
    c.pointScaleBoost = lerp(c.pointScaleBoost, tgt.pointScaleBoost, damp);

    // Background horizon glow
    this.bgMaterial.uniforms.uHorizon.value = c.horizonIntensity;
    this.bgMaterial.uniforms.uMouse.value.set(this.mouseCurrent.x, this.mouseCurrent.y);

    // Smooth sphere placement & mouse follow
    this.sphereRoot.position.set(
      c.posX + this.mouseCurrent.x * 0.14,
      c.posY - this.mouseCurrent.y * 0.1,
      c.posZ
    );
    this.sphereRoot.scale.setScalar(c.scale);

    if (!this.reducedMotion) {
      c.rotY += safeDt * c.spinSpeed;
    }
    this.sphereRoot.rotation.set(
      this.scrollState.rotX + this.mouseCurrent.y * 0.28,
      this.scrollState.rotY + c.rotY + this.mouseCurrent.x * 0.34,
      this.mouseCurrent.x * -0.06
    );

    // Camera parallax + angle/FOV
    this.camera.position.set(
      c.camX + this.mouseCurrent.x * 0.2,
      c.camY - this.mouseCurrent.y * 0.14,
      c.camZ
    );
    this.camera.lookAt(c.posX * 0.28, c.posY * 0.28, 0);

    if (Math.abs(this.camera.fov - c.camFov) > 0.02) {
      this.camera.fov = c.camFov;
      this.camera.updateProjectionMatrix();
    }

    const scanY = Math.sin(this.elapsed * 2.0) * 1.55;

    // Occlusion core opacity
    this.occMaterial.opacity = 0.78 * c.globalOpacity;
    this.occCore.visible = c.globalOpacity > 0.02;

    // Particle sphere uniforms
    const pu = this.particleMaterial.uniforms;
    pu.uTime.value = this.elapsed;
    pu.uNoiseAmp.value = c.noiseAmp;
    pu.uScrollVel.value = this.scrollVelocity;
    pu.uPinkIntensity.value = c.pinkIntensity;
    pu.uSurgeLevel.value = c.surgeLevel;
    pu.uScanActive.value = c.scanActive;
    pu.uScanY.value = scanY;
    pu.uExplode.value = c.explode;
    pu.uGlobeMorph.value = c.globeMorph;
    pu.uPointBoost.value = c.pointScaleBoost;
    pu.uGlobalOpacity.value = c.globalOpacity;

    // Geodesic wireframe cage & star glints
    this.wireframeCage.scale.setScalar(c.wireScale);
    this.vertexFlares.scale.setScalar(c.wireScale);

    const wu = this.wireMaterial.uniforms;
    wu.uTime.value = this.elapsed;
    wu.uNoiseAmp.value = c.noiseAmp;
    wu.uBaseOpacity.value = c.wireOpacity;
    wu.uSurgeLevel.value = c.surgeLevel;
    wu.uPinkIntensity.value = c.pinkIntensity;
    wu.uScanActive.value = c.scanActive;
    wu.uScanY.value = scanY;
    wu.uGlobalOpacity.value = c.globalOpacity;

    const fu = this.flareMaterial.uniforms;
    fu.uTime.value = this.elapsed;
    fu.uNoiseAmp.value = c.noiseAmp;
    fu.uSurgeLevel.value = c.surgeLevel;
    fu.uPinkIntensity.value = c.pinkIntensity;
    fu.uGlobalOpacity.value = c.globalOpacity;

    // On-demand guides (0 draw calls when hidden)
    const gridEff = c.gridOpacity * c.globalOpacity;
    this.sceneGuides.visible = gridEff > 0.008;
    if (this.sceneGuides.visible) {
      for (let i = 0; i < this.gridMaterials.length; i++) {
        this.gridMaterials[i].opacity = gridEff * 0.55;
      }
      for (let i = 0; i < this.axisMaterials.length; i++) {
        this.axisMaterials[i].opacity = gridEff * 0.85;
      }
    }

    const orbEff = c.orbitalOpacity * c.globalOpacity;
    this.orbitalGuides.visible = orbEff > 0.008;
    if (this.orbitalGuides.visible) {
      for (let i = 0; i < this.orbitalMaterials.length; i++) {
        this.orbitalMaterials[i].opacity = orbEff * (i % 2 === 0 ? 0.5 : 0.92);
      }
      for (let i = 0; i < this.orbitSatellites.length; i++) {
        const sObj = this.orbitSatellites[i];
        const a = this.elapsed * sObj.speed + sObj.phase;
        sObj.sat.position.set(Math.cos(a) * sObj.r, Math.sin(a) * sObj.r, 0);
      }
    }

    const arcsEff = c.arcsOpacity * c.globalOpacity;
    this.globeGuides.visible = arcsEff > 0.008;
    if (this.globeGuides.visible) {
      for (let i = 0; i < this.arcMaterials.length; i++) {
        this.arcMaterials[i].opacity = arcsEff * 0.72;
      }
    }

    if (this.bloomEnabled && this.composer && this.bloomPass) {
      this.bloomPass.strength = c.bloomStrength;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _tick(now) {
    if (this.isDisposed || this.isPaused) return;
    if (this.isObscuredByLight) {
      this.rafId = null;
      return;
    }

    this.rafId = requestAnimationFrame(this._tick);

    const dt = (now - this.lastTime) / 1000;
    this.lastTime = now;

    // Rolling FPS monitor — auto-downgrades Bloom if sustained FPS drops < 38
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
      if (!this.reducedMotion && !this.isDisposed && !this.isObscuredByLight && !this.rafId) {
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
      this.quality.isMobile = w < 960;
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
