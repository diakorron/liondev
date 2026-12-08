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
      particles: isMobile ? 450 : 900,
      sphereDetail: 2,
      useBloom: false,
      isMobile,
    };
  }

  if (isMobile || cores <= 4 || mem <= 4) {
    return {
      tier: 'low',
      dpr: Math.min(window.devicePixelRatio || 1, 1.15),
      particles: isMobile ? 520 : 850,
      sphereDetail: 2,
      useBloom: false,
      isMobile,
    };
  }

  if (cores <= 6 || window.innerWidth < 1280) {
    return {
      tier: 'medium',
      dpr: Math.min(window.devicePixelRatio || 1, 1.35),
      particles: 1100,
      sphereDetail: 3,
      useBloom: true,
      isMobile: false,
    };
  }

  return {
    tier: 'high',
    dpr: Math.min(window.devicePixelRatio || 1, 1.5),
    particles: 1550,
    sphereDetail: 3,
    useBloom: true,
    isMobile: false,
  };
}

// Shared GLSL simplex-style 3D trigonometric displacement (fast, zero texture lookups)
const DISPLACE_GLSL = /* glsl */ `
  vec3 computeDisplace(vec3 p, float t, float amp) {
    if (amp <= 0.0001) return p;
    float w1 = sin(p.x * 3.1 + t * 2.2) * cos(p.y * 3.1 - t * 1.7);
    float w2 = sin(p.z * 3.7 + t * 1.9) * cos((p.x + p.y) * 2.4 - t * 1.3);
    float disp = (w1 + w2) * 0.5 * amp;
    return p + normalize(p) * disp;
  }
`;

export class SphereSceneController {
  constructor(canvas, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.reducedMotion = reducedMotion;
    this.quality = detectQualityTier(reducedMotion);
    this.isDisposed = false;
    this.isPaused = false;
    this.rafId = null;

    // Performance guard state (auto-downgrades bloom if sustained FPS < 38)
    this.fpsAccum = 0;
    this.fpsFrames = 0;
    this.lowFpsStrikes = 0;

    // Active section scroll target + interactive hover/tap mode override
    this.activeMode = null;
    this.modeTime = 0;
    this.elapsed = 0;
    this.lastTime = 0;
    this.gsapSpinBoost = 0;
    this.rapierImpulse = 0;

    // Input state (normalized -1..1)
    this.mouseTarget = { x: 0, y: 0 };
    this.mouseCurrent = { x: 0, y: 0 };
    this.scrollVelocityTarget = 0;
    this.scrollVelocity = 0;

    // Base scroll-driven choreography targets (set by scroll controller)
    this.scrollState = {
      posX: this.quality.isMobile ? 0 : 1.75,
      posY: this.quality.isMobile ? 0.35 : 0.05,
      posZ: 0,
      scale: this.quality.isMobile ? 0.78 : 1.04,
      rotY: 0,
      rotX: 0.12,
      camZ: 5.4,
      camY: 0.0,
      camFov: 44,
      dimFactor: 1.0,
      globalOpacity: 1.0,
      shellSpread: 1.0,
      ringOpacity: 0.18,
    };

    // Smoothed runtime state (zero allocations during RAF)
    this.cur = {
      posX: this.scrollState.posX,
      posY: this.scrollState.posY,
      posZ: 0,
      scale: this.scrollState.scale,
      rotX: 0.12,
      rotY: 0,
      camZ: 5.4,
      camY: 0,
      camX: 0,
      camFov: 44,
      coreOpacity: 0.96,
      coreMetalness: 0.78,
      coreRoughness: 0.28,
      fresnelIntensity: 0.95,
      displace: 0.0,
      wireOpacity: 0.34,
      wireScale: 1.0,
      innerScale: 1.0,
      innerOpacity: 0.14,
      explode: 0.0,
      globeMorph: 0.0,
      scatter: 0.0,
      scanActive: 0.0,
      gridOpacity: 0.0,
      orbitalOpacity: 0.18,
      r3fOpacity: 0.0,
      arcsOpacity: 0.0,
      orbitLightMode: 0.0,
      ambientIntensity: 0.55,
      bloomStrength: 0.42,
      globalOpacity: 1.0,
      spinSpeed: 0.14,
    };

    // Pre-allocated color objects (avoid GC in render loop)
    this.tmpCoreColor = new THREE.Color('#0c0f1a');
    this.tmpTargetCoreColor = new THREE.Color('#0c0f1a');
    this.tmpAccentColor = new THREE.Color('#3b5bfe');
    this.tmpTargetAccentColor = new THREE.Color('#3b5bfe');
    this.tmpRimColor = new THREE.Color('#6f8bff');
    this.tmpTargetRimColor = new THREE.Color('#6f8bff');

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
        antialias: !this.quality.useBloom, // MSAA when not using composer, lighter when bloom runs
        alpha: true,
        powerPreference: 'high-performance',
        stencil: false,
      });
    } catch {
      return false;
    }

    this.renderer.setPixelRatio(this.quality.dpr);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.setClearColor('#070709', 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2('#070709', 0.06);
    this.camera = new THREE.PerspectiveCamera(
      44,
      window.innerWidth / window.innerHeight,
      0.1,
      40
    );
    this.camera.position.set(0, 0, 5.4);

    this._buildLights();
    this._buildSphereSculpture();
    this._buildParticles();
    this._buildGuides();

    if (this.quality.useBloom) {
      await this._initBloom();
    }

    window.addEventListener('resize', this._onResize, { passive: true });
    document.addEventListener('visibilitychange', this._onVisibility);
    this.canvas.addEventListener('webglcontextlost', this._onContextLost, false);

    document.documentElement.classList.add('webgl-ready');

    // Render first frame immediately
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

      const renderPass = new RenderPass(this.scene, this.camera);
      this.composer.addPass(renderPass);

      // Half-resolution bloom cuts fill-rate cost by ~75% while keeping glow silky smooth
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
        0.42,
        0.65,
        0.24
      );
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(new OutputPass());
      this.bloomEnabled = true;
    } catch {
      this.bloomEnabled = false;
    }
  }

  _buildLights() {
    this.ambientLight = new THREE.AmbientLight('#1f2848', 0.55);
    this.scene.add(this.ambientLight);

    this.keyLight = new THREE.DirectionalLight('#dce6ff', 1.35);
    this.keyLight.position.set(3.5, 4.0, 4.5);
    this.scene.add(this.keyLight);

    this.accentLight = new THREE.PointLight('#3b5bfe', 4.2, 16, 1.5);
    this.accentLight.position.set(-2.8, -1.6, 2.8);
    this.scene.add(this.accentLight);

    this.rimLight = new THREE.PointLight('#7c4dff', 2.8, 16, 1.6);
    this.rimLight.position.set(2.4, 2.6, -2.8);
    this.scene.add(this.rimLight);

    // Dynamic pointer / orbit spotlight
    this.pointerLight = new THREE.PointLight('#8aa4ff', 3.4, 14, 1.5);
    this.pointerLight.position.set(1.5, 1.0, 3.4);
    this.scene.add(this.pointerLight);
  }

  _buildSphereSculpture() {
    this.sphereRoot = new THREE.Group();
    this.scene.add(this.sphereRoot);

    // 1. Core PBR sphere
    const coreGeo = new THREE.IcosahedronGeometry(1.26, this.quality.sphereDetail);
    this.coreMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0c0f1a'),
      emissive: new THREE.Color('#0a1230'),
      emissiveIntensity: 0.45,
      metalness: 0.78,
      roughness: 0.28,
      transparent: true,
      opacity: 0.96,
    });
    this.coreMesh = new THREE.Mesh(coreGeo, this.coreMaterial);
    this.sphereRoot.add(this.coreMesh);

    // 1b. GPU Fresnel Energy & Shader Displacement Shell (very close to core surface)
    const energyGeo = new THREE.IcosahedronGeometry(1.29, this.quality.sphereDetail);
    this.energyMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uDisplace: { value: 0 },
        uColor: { value: new THREE.Color('#3b5bfe') },
        uRimColor: { value: new THREE.Color('#809cff') },
        uIntensity: { value: 0.95 },
        uScanActive: { value: 0 },
        uScanY: { value: 0 },
        uGlobalOpacity: { value: 1 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uDisplace;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vWave;
        ${DISPLACE_GLSL}

        void main() {
          vec3 displaced = computeDisplace(position, uTime, uDisplace);
          vWave = length(displaced) - length(position);
          vLocalPos = displaced;
          vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
          vNormalView = normalize(normalMatrix * normalize(displaced));
          vViewDir = normalize(-mvPos.xyz);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform vec3 uRimColor;
        uniform float uIntensity;
        uniform float uScanActive;
        uniform float uScanY;
        uniform float uGlobalOpacity;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vLocalPos;
        varying float vWave;

        void main() {
          float ndotv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
          float fresnel = pow(1.0 - ndotv, 2.75);
          float crest = smoothstep(0.01, 0.14, abs(vWave)) * 0.75;

          // Renderer scanline laser band
          float scanDist = abs(vLocalPos.y - uScanY);
          float scanBand = smoothstep(0.11, 0.0, scanDist) * uScanActive;

          vec3 col = mix(uColor, uRimColor, fresnel + crest * 0.6);
          col += vec3(0.45, 0.68, 1.0) * scanBand * 1.65;

          float alpha = (fresnel * uIntensity + crest * 0.65 + scanBand * 0.95) * uGlobalOpacity;
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
        }
      `,
    });
    this.energyShell = new THREE.Mesh(energyGeo, this.energyMaterial);
    this.sphereRoot.add(this.energyShell);

    // 2a. Inner structural lattice (revealed during Exploded View & Architecture)
    const innerGeo = new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(1.05, 1));
    this.innerMaterial = new THREE.LineBasicMaterial({
      color: '#5c78ff',
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.innerLattice = new THREE.LineSegments(innerGeo, this.innerMaterial);
    this.sphereRoot.add(this.innerLattice);

    // 2b. Outer geodesic wireframe shell (GPU shader supports scanline split & displacement)
    const wireGeo = new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(1.44, 2));
    this.wireMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uDisplace: { value: 0 },
        uColor: { value: new THREE.Color('#5a77ff') },
        uOpacity: { value: 0.34 },
        uScanActive: { value: 0 },
        uScanY: { value: 0 },
        uGlobalOpacity: { value: 1 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uDisplace;
        varying vec3 vLocalPos;
        ${DISPLACE_GLSL}

        void main() {
          vec3 p = computeDisplace(position, uTime, uDisplace * 0.85);
          vLocalPos = p;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uScanActive;
        uniform float uScanY;
        uniform float uGlobalOpacity;
        varying vec3 vLocalPos;

        void main() {
          // When renderer scan is active, highlight wireframe strongly above scan line and dim below
          float scanMask = 1.0;
          if (uScanActive > 0.01) {
            float above = smoothstep(uScanY - 0.08, uScanY + 0.08, vLocalPos.y);
            float line = smoothstep(0.09, 0.0, abs(vLocalPos.y - uScanY));
            scanMask = mix(1.0, 0.12 + above * 2.1 + line * 1.4, uScanActive);
          }
          float alpha = clamp(uOpacity * scanMask * uGlobalOpacity, 0.0, 0.95);
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    this.wireframeShell = new THREE.LineSegments(wireGeo, this.wireMaterial);
    this.sphereRoot.add(this.wireframeShell);
  }

  _buildParticles() {
    const count = this.quality.particles;
    const positions = new Float32Array(count * 3);
    const globePositions = new Float32Array(count * 3);
    const randoms = new Float32Array(count * 3);

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;

      // Cloud position (layered orbital shell around sphere)
      const u = Math.random();
      const v = Math.random();
      const theta = u * Math.PI * 2;
      const phi = Math.acos(2 * v - 1);
      const radius = 1.62 + Math.pow(Math.random(), 1.35) * 1.25;

      positions[i3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i3 + 1] = radius * Math.cos(phi);
      positions[i3 + 2] = radius * Math.sin(phi) * Math.sin(theta);

      // Fibonacci data-globe position (crisp structured sphere for Data & Maps)
      const y = 1 - (i / (count - 1)) * 2;
      const rSlice = Math.sqrt(Math.max(0, 1 - y * y));
      const gTheta = goldenAngle * i;
      const globeR = 1.66;
      globePositions[i3] = Math.cos(gTheta) * rSlice * globeR;
      globePositions[i3 + 1] = y * globeR;
      globePositions[i3 + 2] = Math.sin(gTheta) * rSlice * globeR;

      // Random seed: phase, size, color tint
      randoms[i3] = Math.random() * Math.PI * 2;
      randoms[i3 + 1] = 0.55 + Math.random() * 1.15;
      randoms[i3 + 2] = Math.random();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aGlobePos', new THREE.BufferAttribute(globePositions, 3));
    geo.setAttribute('aRandom', new THREE.BufferAttribute(randoms, 3));

    this.particleMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: this.quality.dpr },
        uScrollVel: { value: 0 },
        uGlobeMorph: { value: 0 },
        uExplode: { value: 0 },
        uScatter: { value: 0 },
        uAccent: { value: new THREE.Color('#3b5bfe') },
        uGlobalOpacity: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aGlobePos;
        attribute vec3 aRandom;

        uniform float uTime;
        uniform float uPixelRatio;
        uniform float uScrollVel;
        uniform float uGlobeMorph;
        uniform float uExplode;
        uniform float uScatter;

        varying float vTint;
        varying float vAlpha;

        void main() {
          vec3 basePos = mix(position, aGlobePos, uGlobeMorph);

          // Organic idle float (reduces cleanly when morphed into crisp data globe)
          float floatAmp = mix(0.08, 0.015, uGlobeMorph);
          float phase = aRandom.x + uTime * (0.45 + aRandom.y * 0.25);
          basePos.x += sin(phase) * floatAmp;
          basePos.y += cos(phase * 0.9) * floatAmp;
          basePos.z += sin(phase * 0.7) * floatAmp;

          // Exploded view & Rapier physics radial scatter
          vec3 dir = normalize(basePos + vec3(0.0001));
          basePos += dir * (uExplode * 0.42 + uScatter * (0.55 + aRandom.z * 0.65));

          // Elastic swirl reaction to scroll velocity
          float twist = clamp(uScrollVel, -1.6, 1.6) * 0.34 * length(basePos);
          float cs = cos(twist);
          float sn = sin(twist);
          basePos.xz = mat2(cs, -sn, sn, cs) * basePos.xz;
          basePos.y -= clamp(uScrollVel, -1.6, 1.6) * 0.18 * aRandom.y;

          vec4 mvPosition = modelViewMatrix * vec4(basePos, 1.0);
          gl_Position = projectionMatrix * mvPosition;

          float size = (2.2 + aRandom.y * 2.1) * uPixelRatio;
          gl_PointSize = clamp(size * (4.6 / max(1.0, -mvPosition.z)), 1.5, 11.0);

          vTint = aRandom.z;
          vAlpha = mix(0.42, 0.88, aRandom.z);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uAccent;
        uniform float uGlobalOpacity;
        varying float vTint;
        varying float vAlpha;

        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float strength = smoothstep(0.5, 0.08, d);
          vec3 whiteCol = vec3(0.86, 0.91, 1.0);
          vec3 cyanCol = vec3(0.45, 0.72, 1.0);
          vec3 col = mix(uAccent, mix(cyanCol, whiteCol, vTint), smoothstep(0.35, 0.9, vTint));
          gl_FragColor = vec4(col, strength * vAlpha * uGlobalOpacity);
        }
      `,
    });

    this.particlePoints = new THREE.Points(geo, this.particleMaterial);
    this.sphereRoot.add(this.particlePoints);
  }

  _buildGuides() {
    // A. Scene coordinate grid & XYZ axes (01 / Scene)
    this.sceneGuides = new THREE.Group();
    this.sceneGuides.visible = false;

    const gridHelper = new THREE.GridHelper(4.8, 12, '#3b5bfe', '#222844');
    gridHelper.position.y = -1.75;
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

    const axisData = [
      { pts: [new THREE.Vector3(-2.3, 0, 0), new THREE.Vector3(2.3, 0, 0)], color: '#ff5c7a' },
      { pts: [new THREE.Vector3(0, -2.1, 0), new THREE.Vector3(0, 2.1, 0)], color: '#43e59e' },
      { pts: [new THREE.Vector3(0, 0, -2.3), new THREE.Vector3(0, 0, 2.3)], color: '#4c72ff' },
    ];
    this.axisMaterials = [];
    axisData.forEach(({ pts, color }) => {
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

    // B. Orbital rings & satellites (Hero subtle accent + Education / Simulations)
    this.orbitalGuides = new THREE.Group();
    this.orbitalMaterials = [];
    this.orbitSatellites = [];

    const ringConfigs = [
      { r: 1.92, rx: Math.PI * 0.38, rz: 0.28, speed: 0.9, phase: 0 },
      { r: 2.18, rx: -Math.PI * 0.28, rz: -0.62, speed: -0.7, phase: 2.1 },
      { r: 2.42, rx: Math.PI * 0.52, rz: 0.95, speed: 0.55, phase: 4.2 },
    ];

    const satGeo = new THREE.SphereGeometry(0.055, 10, 10);
    ringConfigs.forEach((cfg) => {
      const ringGroup = new THREE.Group();
      ringGroup.rotation.set(cfg.rx, 0, cfg.rz);

      const ringGeo = new THREE.TorusGeometry(cfg.r, 0.0045, 6, 72);
      const ringMat = new THREE.MeshBasicMaterial({
        color: '#5a78ff',
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.orbitalMaterials.push(ringMat);
      ringGroup.add(new THREE.Mesh(ringGeo, ringMat));

      const satMat = new THREE.MeshBasicMaterial({
        color: '#a8beff',
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
      });
      this.orbitalMaterials.push(satMat);
      const sat = new THREE.Mesh(satGeo, satMat);
      ringGroup.add(sat);

      this.orbitSatellites.push({ sat, r: cfg.r, speed: cfg.speed, phase: cfg.phase });
      this.orbitalGuides.add(ringGroup);
    });
    this.sphereRoot.add(this.orbitalGuides);

    // C. React Three Fiber modular component nodes
    this.r3fGuides = new THREE.Group();
    this.r3fGuides.visible = false;
    this.r3fMaterials = [];
    this.r3fNodeMeshes = [];

    const nodeGeo = new THREE.WireframeGeometry(new THREE.OctahedronGeometry(0.24, 0));
    const nodeAngles = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
    nodeAngles.forEach((ang, idx) => {
      const mat = new THREE.LineBasicMaterial({
        color: idx % 2 === 0 ? '#6684ff' : '#96b0ff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.r3fMaterials.push(mat);
      const mesh = new THREE.LineSegments(nodeGeo, mat);
      const y = (idx % 2 === 0 ? 1 : -1) * 0.48;
      mesh.position.set(Math.cos(ang) * 2.15, y, Math.sin(ang) * 2.15);
      this.r3fNodeMeshes.push({ mesh, ang, y });
      this.r3fGuides.add(mesh);

      // Tether line to core
      const tetherGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        mesh.position.clone(),
      ]);
      const tetherMat = new THREE.LineBasicMaterial({
        color: '#3b5bfe',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      this.r3fMaterials.push(tetherMat);
      this.r3fGuides.add(new THREE.Line(tetherGeo, tetherMat));
    });
    this.sphereRoot.add(this.r3fGuides);

    // D. Data globe network arcs (Data & Maps)
    this.globeGuides = new THREE.Group();
    this.globeGuides.visible = false;
    this.arcMaterials = [];

    const arcPairs = [
      [new THREE.Vector3(1.5, 0.65, 0.35), new THREE.Vector3(-0.9, 1.1, 0.85)],
      [new THREE.Vector3(-1.3, 0.4, -0.9), new THREE.Vector3(0.8, -0.9, 1.15)],
      [new THREE.Vector3(0.2, 1.55, -0.5), new THREE.Vector3(1.1, -0.8, -0.95)],
      [new THREE.Vector3(-1.1, -0.9, 0.85), new THREE.Vector3(1.3, 0.8, -0.6)],
      [new THREE.Vector3(-0.3, -1.5, -0.6), new THREE.Vector3(0.5, 1.2, 1.05)],
    ];

    arcPairs.forEach(([a, b]) => {
      const start = a.clone().normalize().multiplyScalar(1.68);
      const end = b.clone().normalize().multiplyScalar(1.68);
      const mid = start.clone().add(end).multiplyScalar(0.5).normalize().multiplyScalar(2.24);
      const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
      const pts = curve.getPoints(28);
      const mat = new THREE.LineBasicMaterial({
        color: '#6b8dff',
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      this.arcMaterials.push(mat);
      this.globeGuides.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
    });
    this.sphereRoot.add(this.globeGuides);
  }

  // Public API called by scroll choreography and UI effects
  setScrollTarget(partial) {
    Object.assign(this.scrollState, partial);
    if (this.reducedMotion) {
      this._renderFrame(0.016);
    }
  }

  setPointer(nx, ny) {
    this.mouseTarget.x = clamp(nx, -1, 1);
    this.mouseTarget.y = clamp(ny, -1, 1);
  }

  setScrollVelocity(vel) {
    this.scrollVelocityTarget = clamp(vel, -1.8, 1.8);
  }

  setInteractiveMode(mode) {
    if (this.activeMode === mode) return;
    this.activeMode = mode || null;
    this.modeTime = 0;

    if (mode === 'eco-gsap') {
      this.gsapSpinBoost = Math.PI * 1.15;
    }
    if (mode === 'eco-rapier') {
      this.rapierImpulse = 1.0;
    }

    if (this.reducedMotion) {
      this._renderFrame(0.016);
    }
  }

  _computeModeTargets() {
    const s = this.scrollState;
    const m = this.activeMode;

    // Defaults derived from current scroll section
    const t = {
      posX: s.posX,
      posY: s.posY,
      posZ: s.posZ,
      scale: s.scale,
      camX: 0,
      camY: s.camY,
      camZ: s.camZ,
      camFov: s.camFov,
      coreOpacity: 0.96,
      coreMetalness: 0.78,
      coreRoughness: 0.28,
      fresnelIntensity: 0.95 * s.dimFactor,
      displace: 0.0,
      wireOpacity: 0.34 * s.dimFactor,
      wireScale: s.shellSpread,
      innerScale: 1.0,
      innerOpacity: 0.14 * s.dimFactor,
      explode: 0.0,
      globeMorph: 0.0,
      scatter: 0.0,
      scanActive: 0.0,
      gridOpacity: 0.0,
      orbitalOpacity: s.ringOpacity,
      r3fOpacity: 0.0,
      arcsOpacity: 0.0,
      orbitLightMode: 0.0,
      ambientIntensity: 0.55,
      bloomStrength: 0.42 * s.dimFactor,
      globalOpacity: s.globalOpacity,
      spinSpeed: 0.14,
    };

    this.tmpTargetCoreColor.set('#0c0f1a');
    this.tmpTargetAccentColor.set('#3b5bfe');
    this.tmpTargetRimColor.set('#6f8bff');

    if (!m) return t;

    switch (m) {
      case 'hero-cta':
        t.wireOpacity = 0.72;
        t.fresnelIntensity = 1.4;
        t.spinSpeed = 0.45;
        t.bloomStrength = 0.62;
        break;

      // Section 01: About
      case 'about-abstraction':
        t.wireOpacity = 0.75;
        t.wireScale = 1.12;
        t.innerOpacity = 0.45;
        break;
      case 'about-devices':
        t.orbitalOpacity = 0.45;
        t.fresnelIntensity = 1.15;
        t.spinSpeed = 0.08;
        break;
      case 'about-webgpu':
        t.displace = 0.11;
        t.fresnelIntensity = 1.5;
        t.bloomStrength = 0.68;
        this.tmpTargetAccentColor.set('#5a7aff');
        break;

      // Section 02: Architecture (6 live demos)
      case 'arch-scene':
        t.gridOpacity = 0.68;
        t.camY = 0.65;
        t.camZ = 6.1;
        t.wireOpacity = 0.42;
        t.fresnelIntensity = 1.0;
        break;
      case 'arch-camera':
        t.camX = 1.35;
        t.camY = 1.35;
        t.camZ = 6.35;
        t.camFov = 32; // Isometric-like telephoto shift
        t.orbitalOpacity = 0.36;
        t.fresnelIntensity = 1.15;
        break;
      case 'arch-geometry': {
        // Cycles gently between wireframe reveal & metallic chrome sheen
        const cycle = (Math.sin(this.modeTime * 1.9) + 1) * 0.5;
        t.coreMetalness = lerp(0.95, 0.25, cycle);
        t.coreRoughness = lerp(0.08, 0.62, cycle);
        t.wireOpacity = lerp(0.22, 0.92, cycle);
        t.coreOpacity = lerp(0.98, 0.36, cycle);
        this.tmpTargetCoreColor.set(cycle > 0.5 ? '#12182b' : '#263052');
        t.fresnelIntensity = 1.25;
        break;
      }
      case 'arch-lights':
        t.orbitLightMode = 1.0;
        t.ambientIntensity = 0.12;
        t.coreMetalness = 0.92;
        t.coreRoughness = 0.16;
        t.fresnelIntensity = 0.65;
        t.wireOpacity = 0.16;
        break;
      case 'arch-renderer':
        t.scanActive = 1.0;
        t.wireOpacity = 0.68;
        t.fresnelIntensity = 1.1;
        t.bloomStrength = 0.58;
        break;
      case 'arch-shaders':
        t.displace = 0.24;
        t.fresnelIntensity = 1.75;
        t.bloomStrength = 0.78;
        t.coreOpacity = 0.42;
        t.wireOpacity = 0.52;
        this.tmpTargetAccentColor.set('#4f6dff');
        this.tmpTargetRimColor.set('#a875ff');
        break;

      // Section 03: Ecosystem (5 row reactions)
      case 'eco-blender':
        t.wireOpacity = 0.85;
        t.innerOpacity = 0.48;
        t.coreOpacity = 0.45;
        this.tmpTargetAccentColor.set('#ff8f4c');
        this.tmpTargetRimColor.set('#ffb480');
        break;
      case 'eco-r3f':
        t.r3fOpacity = 0.82;
        t.wireOpacity = 0.45;
        this.tmpTargetAccentColor.set('#48b9ff');
        this.tmpTargetRimColor.set('#8cd7ff');
        break;
      case 'eco-gsap':
        t.orbitalOpacity = 0.5;
        t.fresnelIntensity = 1.3;
        t.spinSpeed = 0.35;
        this.tmpTargetAccentColor.set('#46e38f');
        this.tmpTargetRimColor.set('#8af5bb');
        break;
      case 'eco-rapier':
        t.scatter = 0.55;
        t.wireScale = 1.12;
        t.spinSpeed = 0.28;
        break;
      case 'eco-spline':
        t.coreMetalness = 0.32;
        t.coreRoughness = 0.14;
        t.fresnelIntensity = 1.35;
        t.wireOpacity = 0.12;
        this.tmpTargetCoreColor.set('#1c1738');
        this.tmpTargetAccentColor.set('#8b5cf6');
        this.tmpTargetRimColor.set('#f472b6');
        break;

      // Section 04: Use cases (4 transformations)
      case 'case-configurator': {
        const idx = Math.floor(this.modeTime * 0.75) % 3;
        if (idx === 0) {
          this.tmpTargetCoreColor.set('#141724');
          this.tmpTargetAccentColor.set('#3b5bfe');
          t.coreMetalness = 0.88;
          t.coreRoughness = 0.18;
        } else if (idx === 1) {
          this.tmpTargetCoreColor.set('#2b3348');
          this.tmpTargetAccentColor.set('#9ab4ff');
          t.coreMetalness = 0.98;
          t.coreRoughness = 0.08;
        } else {
          this.tmpTargetCoreColor.set('#0e2144');
          this.tmpTargetAccentColor.set('#38bdf8');
          t.coreMetalness = 0.72;
          t.coreRoughness = 0.22;
        }
        t.fresnelIntensity = 1.3;
        t.wireOpacity = 0.22;
        t.spinSpeed = 0.34;
        break;
      }
      case 'case-exploded':
        t.explode = 1.0;
        t.wireScale = 1.34;
        t.innerScale = 0.74;
        t.innerOpacity = 0.78;
        t.wireOpacity = 0.78;
        t.coreOpacity = 0.58;
        t.orbitalOpacity = 0.55;
        t.fresnelIntensity = 1.25;
        break;
      case 'case-globe':
        t.globeMorph = 1.0;
        t.arcsOpacity = 0.82;
        t.coreOpacity = 0.34;
        t.wireOpacity = 0.12;
        t.fresnelIntensity = 0.65;
        t.spinSpeed = 0.22;
        this.tmpTargetAccentColor.set('#38bdf8');
        this.tmpTargetRimColor.set('#60a5fa');
        break;
      case 'case-orbits':
        t.orbitalOpacity = 0.92;
        t.coreOpacity = 0.72;
        t.wireOpacity = 0.25;
        t.fresnelIntensity = 1.15;
        t.spinSpeed = 0.24;
        break;

      // Section 05: Resources hover
      case 'resource-focus':
        t.fresnelIntensity = 1.25;
        t.wireOpacity = 0.45;
        t.spinSpeed = 0.24;
        break;
    }

    return t;
  }

  _renderFrame(dt) {
    const safeDt = Math.min(dt, 0.05);
    this.elapsed += safeDt;
    if (this.activeMode) {
      this.modeTime += safeDt;
    }

    // Damping coefficient independent of framerate
    const damp = this.reducedMotion ? 1 : 1 - Math.exp(-5.2 * safeDt);
    const fastDamp = this.reducedMotion ? 1 : 1 - Math.exp(-8.5 * safeDt);

    // Smooth input signals
    this.mouseCurrent.x = lerp(this.mouseCurrent.x, this.mouseTarget.x, fastDamp);
    this.mouseCurrent.y = lerp(this.mouseCurrent.y, this.mouseTarget.y, fastDamp);
    this.scrollVelocity = lerp(this.scrollVelocity, this.scrollVelocityTarget, fastDamp);
    this.scrollVelocityTarget = lerp(this.scrollVelocityTarget, 0, fastDamp * 0.6);

    // Impulse decay for GSAP & Rapier
    this.gsapSpinBoost = lerp(this.gsapSpinBoost, 0, damp * 0.85);
    this.rapierImpulse = lerp(this.rapierImpulse, 0, damp * 0.65);

    const tgt = this._computeModeTargets();
    const c = this.cur;

    c.posX = lerp(c.posX, tgt.posX, damp);
    c.posY = lerp(c.posY, tgt.posY, damp);
    c.posZ = lerp(c.posZ, tgt.posZ, damp);
    c.scale = lerp(c.scale, tgt.scale, damp);
    c.camX = lerp(c.camX, tgt.camX, damp);
    c.camY = lerp(c.camY, tgt.camY, damp);
    c.camZ = lerp(c.camZ, tgt.camZ, damp);
    c.camFov = lerp(c.camFov, tgt.camFov, damp);

    c.coreOpacity = lerp(c.coreOpacity, tgt.coreOpacity, damp);
    c.coreMetalness = lerp(c.coreMetalness, tgt.coreMetalness, damp);
    c.coreRoughness = lerp(c.coreRoughness, tgt.coreRoughness, damp);
    c.fresnelIntensity = lerp(c.fresnelIntensity, tgt.fresnelIntensity, damp);
    c.displace = lerp(c.displace, tgt.displace, damp);
    c.wireOpacity = lerp(c.wireOpacity, tgt.wireOpacity, damp);
    c.wireScale = lerp(c.wireScale, tgt.wireScale, damp);
    c.innerScale = lerp(c.innerScale, tgt.innerScale, damp);
    c.innerOpacity = lerp(c.innerOpacity, tgt.innerOpacity, damp);
    c.explode = lerp(c.explode, tgt.explode, damp);
    c.globeMorph = lerp(c.globeMorph, tgt.globeMorph, damp);
    c.scatter = lerp(c.scatter, tgt.scatter + this.rapierImpulse * 0.85, fastDamp);
    c.scanActive = lerp(c.scanActive, tgt.scanActive, damp);
    c.gridOpacity = lerp(c.gridOpacity, tgt.gridOpacity, damp);
    c.orbitalOpacity = lerp(c.orbitalOpacity, tgt.orbitalOpacity, damp);
    c.r3fOpacity = lerp(c.r3fOpacity, tgt.r3fOpacity, damp);
    c.arcsOpacity = lerp(c.arcsOpacity, tgt.arcsOpacity, damp);
    c.orbitLightMode = lerp(c.orbitLightMode, tgt.orbitLightMode, damp);
    c.ambientIntensity = lerp(c.ambientIntensity, tgt.ambientIntensity, damp);
    c.bloomStrength = lerp(c.bloomStrength, tgt.bloomStrength, damp);
    c.globalOpacity = lerp(c.globalOpacity, tgt.globalOpacity, damp);
    c.spinSpeed = lerp(c.spinSpeed, tgt.spinSpeed, damp);

    this.tmpCoreColor.lerp(this.tmpTargetCoreColor, damp);
    this.tmpAccentColor.lerp(this.tmpTargetAccentColor, damp);
    this.tmpRimColor.lerp(this.tmpTargetRimColor, damp);

    // Apply transforms to root sculpture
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
      this.scrollState.rotY + c.rotY + this.gsapSpinBoost + this.mouseCurrent.x * 0.36,
      this.mouseCurrent.x * -0.08
    );

    // Camera parallax + mode angle/FOV
    this.camera.position.set(
      c.camX + this.mouseCurrent.x * 0.24,
      c.camY - this.mouseCurrent.y * 0.16,
      c.camZ
    );
    this.camera.lookAt(c.posX * 0.32, c.posY * 0.32, 0);

    if (Math.abs(this.camera.fov - c.camFov) > 0.02) {
      this.camera.fov = c.camFov;
      this.camera.updateProjectionMatrix();
    }

    // Update core PBR material
    this.coreMaterial.color.copy(this.tmpCoreColor);
    this.coreMaterial.metalness = c.coreMetalness;
    this.coreMaterial.roughness = c.coreRoughness;
    this.coreMaterial.opacity = c.coreOpacity * c.globalOpacity;

    // Update energy Fresnel & shader displacement
    const scanY = Math.sin(this.elapsed * 2.1) * 1.45;
    this.energyMaterial.uniforms.uTime.value = this.elapsed;
    this.energyMaterial.uniforms.uDisplace.value = c.displace;
    this.energyMaterial.uniforms.uColor.value.copy(this.tmpAccentColor);
    this.energyMaterial.uniforms.uRimColor.value.copy(this.tmpRimColor);
    this.energyMaterial.uniforms.uIntensity.value = c.fresnelIntensity;
    this.energyMaterial.uniforms.uScanActive.value = c.scanActive;
    this.energyMaterial.uniforms.uScanY.value = scanY;
    this.energyMaterial.uniforms.uGlobalOpacity.value = c.globalOpacity;

    // Wireframe & inner lattice layers (with slight rotational lag + Exploded View spread)
    this.wireframeShell.scale.setScalar(c.wireScale);
    this.wireframeShell.rotation.y = -this.elapsed * 0.05;
    this.wireMaterial.uniforms.uTime.value = this.elapsed;
    this.wireMaterial.uniforms.uDisplace.value = c.displace;
    this.wireMaterial.uniforms.uColor.value.copy(this.tmpRimColor);
    this.wireMaterial.uniforms.uOpacity.value = c.wireOpacity;
    this.wireMaterial.uniforms.uScanActive.value = c.scanActive;
    this.wireMaterial.uniforms.uScanY.value = scanY;
    this.wireMaterial.uniforms.uGlobalOpacity.value = c.globalOpacity;

    this.innerLattice.scale.setScalar(c.innerScale);
    this.innerLattice.rotation.x = this.elapsed * 0.08;
    this.innerMaterial.opacity = c.innerOpacity * c.globalOpacity;
    this.innerLattice.visible = this.innerMaterial.opacity > 0.01;

    // Update GPU particle uniforms (zero CPU particle loops!)
    const pu = this.particleMaterial.uniforms;
    pu.uTime.value = this.elapsed;
    pu.uScrollVel.value = this.scrollVelocity;
    pu.uGlobeMorph.value = c.globeMorph;
    pu.uExplode.value = c.explode;
    pu.uScatter.value = c.scatter;
    pu.uAccent.value.copy(this.tmpAccentColor);
    pu.uGlobalOpacity.value = c.globalOpacity;

    // Update lights (pointer follow vs orbit light demo in 04 Lights)
    this.ambientLight.intensity = c.ambientIntensity;
    this.accentLight.color.copy(this.tmpAccentColor);

    const orbitAngle = this.elapsed * 2.4;
    const pointerX = c.posX + this.mouseCurrent.x * 3.0;
    const pointerY = c.posY - this.mouseCurrent.y * 2.2;
    const orbitX = c.posX + Math.cos(orbitAngle) * 3.1;
    const orbitY = c.posY + Math.sin(orbitAngle * 0.7) * 1.6;
    const orbitZ = Math.sin(orbitAngle) * 3.1 + 1.2;

    this.pointerLight.position.set(
      lerp(pointerX, orbitX, c.orbitLightMode),
      lerp(pointerY, orbitY, c.orbitLightMode),
      lerp(3.2, orbitZ, c.orbitLightMode)
    );
    this.pointerLight.intensity = lerp(3.2, 8.5, c.orbitLightMode);

    // Update on-demand guides (skip draw calls when invisible)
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
        this.orbitalMaterials[i].opacity = orbEff * (i % 2 === 0 ? 0.55 : 0.95);
      }
      for (let i = 0; i < this.orbitSatellites.length; i++) {
        const sObj = this.orbitSatellites[i];
        const a = this.elapsed * sObj.speed + sObj.phase;
        sObj.sat.position.set(Math.cos(a) * sObj.r, Math.sin(a) * sObj.r, 0);
      }
    }

    const r3fEff = c.r3fOpacity * c.globalOpacity;
    this.r3fGuides.visible = r3fEff > 0.008;
    if (this.r3fGuides.visible) {
      this.r3fGuides.rotation.y = this.elapsed * 0.35;
      for (let i = 0; i < this.r3fMaterials.length; i++) {
        this.r3fMaterials[i].opacity = r3fEff * (i % 2 === 0 ? 0.9 : 0.35);
      }
      for (let i = 0; i < this.r3fNodeMeshes.length; i++) {
        this.r3fNodeMeshes[i].mesh.rotation.x = this.elapsed * 0.9;
        this.r3fNodeMeshes[i].mesh.rotation.y = this.elapsed * 0.7;
      }
    }

    const arcsEff = c.arcsOpacity * c.globalOpacity;
    this.globeGuides.visible = arcsEff > 0.008;
    if (this.globeGuides.visible) {
      for (let i = 0; i < this.arcMaterials.length; i++) {
        this.arcMaterials[i].opacity = arcsEff * 0.72;
      }
    }

    // Render with adaptive Bloom or direct fast path
    if (this.bloomEnabled && this.composer && this.bloomPass) {
      this.bloomPass.strength = c.bloomStrength;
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

    // Rolling FPS monitor — auto-downgrade Bloom if sustained frame rate drops below 38 FPS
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
      if (this.reducedMotion) {
        this._renderFrame(0.016);
      }
    }, 120);
  }
}
