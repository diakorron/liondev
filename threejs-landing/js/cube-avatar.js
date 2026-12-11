import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loopedBlenderScale, loopedColorBurst } from './noise4d.js';

const LOOP_FRAMES = 100;
const BURST_FRAMES = 160;
const BLENDER_FPS = 24;
const LOOP_DURATION_SEC = LOOP_FRAMES / BLENDER_FPS;
const BURST_DURATION_SEC = LOOP_DURATION_SEC * 2;

const INNER_STATIC_SCALE = 0.045;

const OUTER_NOISE_PARAMS = {
  wSpan: 2.4,
  noiseScale: 1.5,
  distortion: 0.0,
  toMin: -0.009,
  toMax: 0.064,
};

const MOUSE_PARAMS = {
  radius: 0.48,
  maxBoost: 0.038,
  burstBoost: 0.016,
  maxScale: 0.078,
  hotColor: '#ff1f38',
  coreFlareColor: '#ff8a1e',
};

function extractLocalGridPoints(gridMesh) {
  const posAttr = gridMesh.geometry.getAttribute('position');
  if (!posAttr) return null;

  const sx = gridMesh.scale.x;
  const sy = gridMesh.scale.y;
  const sz = gridMesh.scale.z;

  const seen = new Set();
  const unique = [];

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i) * sx;
    const y = posAttr.getY(i) * sy;
    const z = posAttr.getZ(i) * sz;
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(x, y, z);
    }
  }

  const count = unique.length / 3;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < count; i++) {
    cx += unique[i * 3];
    cy += unique[i * 3 + 1];
    cz += unique[i * 3 + 2];
  }
  cx /= count;
  cy /= count;
  cz /= count;

  const points = new Float32Array(unique.length);
  for (let i = 0; i < count; i++) {
    points[i * 3] = unique[i * 3] - cx;
    points[i * 3 + 1] = unique[i * 3 + 1] - cy;
    points[i * 3 + 2] = unique[i * 3 + 2] - cz;
  }

  return { points, count };
}

function bakeAnimationTables(innerPoints, innerCount, outerPoints, outerCount) {
  const outerScaleTable = new Float32Array(LOOP_FRAMES * outerCount);
  for (let f = 0; f < LOOP_FRAMES; f++) {
    const phase = f / LOOP_FRAMES;
    const row = f * outerCount;
    for (let i = 0; i < outerCount; i++) {
      outerScaleTable[row + i] = loopedBlenderScale(
        outerPoints[i * 3],
        outerPoints[i * 3 + 1],
        outerPoints[i * 3 + 2],
        phase,
        OUTER_NOISE_PARAMS
      );
    }
  }

  const innerBurstTable = new Float32Array(BURST_FRAMES * innerCount);
  const outerBurstTable = new Float32Array(BURST_FRAMES * outerCount);
  for (let f = 0; f < BURST_FRAMES; f++) {
    const bPhase = f / BURST_FRAMES;
    const inRow = f * innerCount;
    const outRow = f * outerCount;
    for (let i = 0; i < innerCount; i++) {
      innerBurstTable[inRow + i] =
        loopedColorBurst(innerPoints[i * 3], innerPoints[i * 3 + 1], innerPoints[i * 3 + 2], bPhase) * 0.85;
    }
    for (let i = 0; i < outerCount; i++) {
      outerBurstTable[outRow + i] = loopedColorBurst(
        outerPoints[i * 3],
        outerPoints[i * 3 + 1],
        outerPoints[i * 3 + 2],
        bPhase
      );
    }
  }

  return { outerScaleTable, innerBurstTable, outerBurstTable };
}

export function mountCubeAvatar(canvas, modelUrl) {
  if (!canvas) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rect = canvas.getBoundingClientRect();
  const initW = Math.max(1, Math.round(rect.width || 210));
  const initH = Math.max(1, Math.round(rect.height || 210));

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(initW, initH, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();

  const pmrem = new THREE.PMREMGenerator(renderer);
  const roomEnv = new RoomEnvironment();
  scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
  scene.environmentIntensity = 0.95;
  roomEnv.dispose();
  pmrem.dispose();

  const keyLight = new THREE.DirectionalLight('#ffffff', 2.6);
  keyLight.position.set(4, 6, 5);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight('#b8d0ff', 1.4);
  fillLight.position.set(-5, 2, 3);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight('#6c92ff', 1.5);
  rimLight.position.set(0, -5, -4);
  scene.add(rimLight);

  const camera = new THREE.PerspectiveCamera(36, initW / initH, 0.05, 50);
  camera.position.set(1.9, 1.35, 2.35);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enableZoom = false;
  controls.enablePan = false;
  controls.autoRotate = !reducedMotion;
  controls.autoRotateSpeed = 1.1;

  let nestedSculpture = null;
  const tmpMat = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const baseBlueColor = new THREE.Color(0.0, 0.1845, 1.0);
  const hotRedColor = new THREE.Color(MOUSE_PARAMS.hotColor);
  const coreFlareColor = new THREE.Color(MOUSE_PARAMS.coreFlareColor);

  const applyHeatColor = (heat) => {
    if (heat <= 0.72) {
      tmpColor.lerpColors(baseBlueColor, hotRedColor, heat / 0.72);
    } else {
      tmpColor.lerpColors(hotRedColor, coreFlareColor, (heat - 0.72) / 0.28);
    }
  };

  const raycaster = new THREE.Raycaster();
  const localRay = new THREE.Ray();
  const invMeshMatrix = new THREE.Matrix4();
  const pointerNDC = new THREE.Vector2(99, 99);
  const pointerSmooth = new THREE.Vector2(99, 99);
  const viewPlane = new THREE.Plane();
  const camForward = new THREE.Vector3();
  const originVec = new THREE.Vector3(0, 0, 0);
  const hoverLocal3D = new THREE.Vector3();
  const tmpCubePos = new THREE.Vector3();
  const localHitBox = new THREE.Box3(
    new THREE.Vector3(-0.54, -0.54, -0.54),
    new THREE.Vector3(0.54, 0.54, 0.54)
  );

  let pointerActive = false;
  let pointerStrength = 0;

  canvas.addEventListener(
    'pointermove',
    (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const nx = ((e.clientX - r.left) / r.width) * 2 - 1;
      const ny = -((e.clientY - r.top) / r.height) * 2 + 1;
      pointerNDC.set(nx, ny);
      if (!pointerActive) {
        pointerSmooth.set(nx, ny);
        pointerActive = true;
      }
    },
    { passive: true }
  );

  const releasePointer = () => {
    pointerActive = false;
  };
  canvas.addEventListener('pointerleave', releasePointer);
  window.addEventListener('blur', releasePointer);

  const computeHoverLocalPoint = (instancedMesh) => {
    raycaster.setFromCamera(pointerSmooth, camera);
    instancedMesh.updateMatrixWorld();
    invMeshMatrix.copy(instancedMesh.matrixWorld).invert();
    localRay.copy(raycaster.ray).applyMatrix4(invMeshMatrix);

    if (localRay.intersectBox(localHitBox, hoverLocal3D)) {
      return true;
    }

    camera.getWorldDirection(camForward);
    viewPlane.setFromNormalAndCoplanarPoint(camForward, originVec);
    if (raycaster.ray.intersectPlane(viewPlane, hoverLocal3D)) {
      hoverLocal3D.applyMatrix4(invMeshMatrix);
      return true;
    }
    return false;
  };

  const updateCubes = (phase, burstPhase, dt = 0.016) => {
    if (!nestedSculpture) return;
    const {
      instancedMesh,
      innerPoints,
      innerCount,
      innerHeats,
      outerPoints,
      outerCount,
      outerHeats,
      outerScaleBoosts,
      outerScaleTable,
      innerBurstTable,
      outerBurstTable,
    } = nestedSculpture;
    const e = tmpMat.elements;

    const smoothFactor = 1 - Math.exp(-12 * dt);
    pointerStrength += ((pointerActive ? 1 : 0) - pointerStrength) * (1 - Math.exp(-8 * dt));
    if (pointerActive) {
      pointerSmooth.lerp(pointerNDC, 1 - Math.exp(-18 * dt));
    }

    const hasHover = pointerStrength > 0.002 && computeHoverLocalPoint(instancedMesh);
    const invRadius = 1 / MOUSE_PARAMS.radius;
    let colorsDirty = false;

    const fExact = phase * LOOP_FRAMES;
    const f0 = Math.floor(fExact) % LOOP_FRAMES;
    const f1 = (f0 + 1) % LOOP_FRAMES;
    const fFrac = fExact - Math.floor(fExact);
    const scaleRow0 = f0 * outerCount;
    const scaleRow1 = f1 * outerCount;

    const bExact = burstPhase * BURST_FRAMES;
    const b0 = Math.floor(bExact) % BURST_FRAMES;
    const b1 = (b0 + 1) % BURST_FRAMES;
    const bFrac = bExact - Math.floor(bExact);
    const inBurstRow0 = b0 * innerCount;
    const inBurstRow1 = b1 * innerCount;
    const outBurstRow0 = b0 * outerCount;
    const outBurstRow1 = b1 * outerCount;

    for (let i = 0; i < innerCount; i++) {
      let mouseHeat = 0;
      if (hasHover) {
        tmpCubePos.set(innerPoints[i * 3], innerPoints[i * 3 + 1], innerPoints[i * 3 + 2]);
        const dist = tmpCubePos.distanceTo(hoverLocal3D);
        if (dist < MOUSE_PARAMS.radius) {
          const t = 1 - dist * invRadius;
          mouseHeat = t * t * (3 - 2 * t) * pointerStrength * 0.85;
        }
      }

      const bA = innerBurstTable[inBurstRow0 + i];
      const bB = innerBurstTable[inBurstRow1 + i];
      const burstHeat = bA + (bB - bA) * bFrac;
      const targetHeat = mouseHeat > burstHeat ? mouseHeat : burstHeat;

      if (targetHeat > 0.0005 || innerHeats[i] > 0.0005) {
        innerHeats[i] += (targetHeat - innerHeats[i]) * smoothFactor;
        if (innerHeats[i] < 0.0005 && targetHeat === 0) innerHeats[i] = 0;
        applyHeatColor(innerHeats[i]);
        instancedMesh.setColorAt(i, tmpColor);
        colorsDirty = true;
      }
    }

    for (let i = 0; i < outerCount; i++) {
      const cx = outerPoints[i * 3];
      const cy = outerPoints[i * 3 + 1];
      const cz = outerPoints[i * 3 + 2];

      const s0 = outerScaleTable[scaleRow0 + i];
      const s1 = outerScaleTable[scaleRow1 + i];
      const baseScale = s0 + (s1 - s0) * fFrac;

      let mouseHeat = 0;
      if (hasHover) {
        tmpCubePos.set(cx, cy, cz);
        const dist = tmpCubePos.distanceTo(hoverLocal3D);
        if (dist < MOUSE_PARAMS.radius) {
          const t = 1 - dist * invRadius;
          mouseHeat = t * t * (3 - 2 * t) * pointerStrength;
        }
      }

      const bA = outerBurstTable[outBurstRow0 + i];
      const bB = outerBurstTable[outBurstRow1 + i];
      const burstHeat = bA + (bB - bA) * bFrac;
      const targetHeat = Math.min(1, mouseHeat + burstHeat * (1 - mouseHeat * 0.65));

      const prevHeat = outerHeats[i];
      if (targetHeat > 0.0005 || prevHeat > 0.0005) {
        outerHeats[i] += (targetHeat - prevHeat) * smoothFactor;
        if (outerHeats[i] < 0.0005 && targetHeat === 0) outerHeats[i] = 0;
        applyHeatColor(outerHeats[i]);
        instancedMesh.setColorAt(innerCount + i, tmpColor);
        colorsDirty = true;
      }

      const targetScaleBoost =
        mouseHeat * MOUSE_PARAMS.maxBoost + burstHeat * MOUSE_PARAMS.burstBoost;
      outerScaleBoosts[i] += (targetScaleBoost - outerScaleBoosts[i]) * smoothFactor;

      const s = Math.min(MOUSE_PARAMS.maxScale, baseScale + outerScaleBoosts[i]);

      e[0] = s;  e[4] = 0;  e[8]  = 0;  e[12] = cx;
      e[1] = 0;  e[5] = s;  e[9]  = 0;  e[13] = cy;
      e[2] = 0;  e[6] = 0;  e[10] = s;  e[14] = cz;
      e[3] = 0;  e[7] = 0;  e[11] = 0;  e[15] = 1;

      instancedMesh.setMatrixAt(innerCount + i, tmpMat);
    }

    instancedMesh.instanceMatrix.needsUpdate = true;
    if (colorsDirty && instancedMesh.instanceColor) {
      instancedMesh.instanceColor.needsUpdate = true;
    }
  };

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  loader.load(
    modelUrl,
    (gltf) => {
      let unitMesh = null;
      let coreMesh = null;
      let innerMesh = null;
      let outerMesh = null;

      gltf.scene.traverse((child) => {
        if (!child.isMesh) return;
        if (/unitcube/i.test(child.name)) unitMesh = child;
        else if (/solidcore/i.test(child.name)) coreMesh = child;
        else if (/innergrid/i.test(child.name)) innerMesh = child;
        else if (/outergrid/i.test(child.name)) outerMesh = child;
      });

      if (!unitMesh || !innerMesh || !outerMesh) return;

      const innerData = extractLocalGridPoints(innerMesh);
      const outerData = extractLocalGridPoints(outerMesh);
      if (!innerData || !outerData) return;

      const instMat = unitMesh.material.clone();
      baseBlueColor.copy(instMat.color);
      instMat.color.setRGB(1, 1, 1);

      instMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          #ifdef USE_INSTANCING_COLOR
            totalEmissiveRadiance += vec3(0.28, 0.015, 0.03) * smoothstep(0.05, 1.0, vColor.r);
          #endif`
        );
      };

      const unitGeo = unitMesh.geometry.clone();
      outerMesh.updateMatrixWorld(true);
      const tiltQuat = outerMesh.getWorldQuaternion(new THREE.Quaternion());

      const solidGeo = coreMesh
        ? coreMesh.geometry.clone()
        : new THREE.BoxGeometry(0.82, 0.82, 0.82);
      const solidMat = unitMesh.material.clone();
      solidMat.color.copy(baseBlueColor).multiplyScalar(0.55);
      const solidCoreObj = new THREE.Mesh(solidGeo, solidMat);
      solidCoreObj.quaternion.copy(tiltQuat);
      if (coreMesh) solidCoreObj.scale.copy(coreMesh.scale);
      scene.add(solidCoreObj);

      const totalInstances = innerData.count + outerData.count;
      const instancedMesh = new THREE.InstancedMesh(unitGeo, instMat, totalInstances);
      instancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      instancedMesh.quaternion.copy(tiltQuat);

      const e = tmpMat.elements;
      const sIn = INNER_STATIC_SCALE;
      for (let i = 0; i < innerData.count; i++) {
        const cx = innerData.points[i * 3];
        const cy = innerData.points[i * 3 + 1];
        const cz = innerData.points[i * 3 + 2];

        e[0] = sIn; e[4] = 0;   e[8]  = 0;   e[12] = cx;
        e[1] = 0;   e[5] = sIn; e[9]  = 0;   e[13] = cy;
        e[2] = 0;   e[6] = 0;   e[10] = sIn; e[14] = cz;
        e[3] = 0;   e[7] = 0;   e[11] = 0;   e[15] = 1;

        instancedMesh.setMatrixAt(i, tmpMat);
        instancedMesh.setColorAt(i, baseBlueColor);
      }

      for (let i = 0; i < outerData.count; i++) {
        instancedMesh.setColorAt(innerData.count + i, baseBlueColor);
      }
      if (instancedMesh.instanceColor) {
        instancedMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        instancedMesh.instanceColor.needsUpdate = true;
      }

      const tables = bakeAnimationTables(
        innerData.points,
        innerData.count,
        outerData.points,
        outerData.count
      );

      nestedSculpture = {
        instancedMesh,
        innerPoints: innerData.points,
        innerCount: innerData.count,
        innerHeats: new Float32Array(innerData.count),
        outerPoints: outerData.points,
        outerCount: outerData.count,
        outerHeats: new Float32Array(outerData.count),
        outerScaleBoosts: new Float32Array(outerData.count),
        ...tables,
      };

      updateCubes(0, 0, 0.016);
      scene.add(instancedMesh);

      const box = new THREE.Box3();
      const p = new THREE.Vector3();
      for (let i = 0; i < outerData.count; i++) {
        p.set(
          outerData.points[i * 3],
          outerData.points[i * 3 + 1],
          outerData.points[i * 3 + 2]
        );
        box.expandByPoint(p);
      }
      localHitBox.copy(box).expandByScalar(0.06);

      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z) * 1.38 || 1.38;
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.48;

      camera.position.set(dist * 0.68, dist * 0.46, dist * 0.88);
      camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0);
      controls.update();

      unitMesh.geometry.dispose();
      innerMesh.geometry.dispose();
      outerMesh.geometry.dispose();
      if (coreMesh) coreMesh.geometry.dispose();

      canvas.classList.add('is-ready');
      if (reducedMotion) {
        renderer.render(scene, camera);
      }
    },
    undefined,
    (err) => {
      console.error('Failed to load cube avatar:', err);
    }
  );

  const clock = new THREE.Clock();
  let elapsed = 0;

  const renderLoop = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (!reducedMotion) {
      elapsed += dt;
      const loopPhase = (elapsed / LOOP_DURATION_SEC) % 1.0;
      const burstPhase = (elapsed / BURST_DURATION_SEC) % 1.0;
      updateCubes(loopPhase, burstPhase, dt);
    }
    controls.update();
    renderer.render(scene, camera);
  };

  if (!reducedMotion) {
    renderer.setAnimationLoop(renderLoop);
  }

  document.addEventListener('visibilitychange', () => {
    if (reducedMotion) return;
    if (document.hidden) {
      renderer.setAnimationLoop(null);
    } else {
      clock.getDelta();
      renderer.setAnimationLoop(renderLoop);
    }
  });

  const resizeObserver = new ResizeObserver((entries) => {
    const entry = entries[0];
    if (!entry) return;
    const w = Math.max(1, Math.round(entry.contentRect.width));
    const h = Math.max(1, Math.round(entry.contentRect.height));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    if (reducedMotion) renderer.render(scene, camera);
  });
  resizeObserver.observe(canvas);
}
