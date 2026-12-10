import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loopedBlenderScale } from './noise4d.js';

// Seamless 100-frame loop (24 FPS = ~4.17s per cycle)
const LOOP_FRAMES = 100;
const BLENDER_FPS = 24;
const LOOP_DURATION_SEC = LOOP_FRAMES / BLENDER_FPS;

// Exact parameters extracted from project1.blend:
// - Inner static grid ('UNDER'): Size 0.85m, Scale = 0.045 on 2m beveled UnitCube
// - Outer animated grid ('Plane'): Size 1.00m, 4D Noise (Scale 1.5, Detail 0, Distortion 0)
//   -> ColorRamp (0.1136 -> 0.000, 0.9182 -> 0.066)
const INNER_STATIC_SCALE = 0.045;

const OUTER_NOISE_PARAMS = {
  wSpan: 2.4,        // Smooth 4D W travel across 100 frames
  noiseScale: 1.5,   // Noise Texture Scale = 1.500
  distortion: 0.0,   // Noise Texture Distortion = 0.000
  toMin: -0.009,     // Matches ColorRamp black stop at 0.1136 (clamped >= 0)
  toMax: 0.064,      // Matches ColorRamp white stop (0.066) at 0.9182
};

// Proportional mouse-radius growth on outer cubes (calibrated to 2.0m UnitCube scale)
const MOUSE_PARAMS = {
  radius: 0.46,      // 3D radius around cursor on cube face (cube size = 1.0m)
  maxBoost: 0.038,   // Proportional growth right under cursor
  maxScale: 0.078,   // Clean upper cap so neighboring beveled cubes stay distinct
};

const canvas = document.getElementById('canvas');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setClearColor('#08090d', 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();

const pmrem = new THREE.PMREMGenerator(renderer);
const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTexture;
scene.environmentIntensity = 0.95;
pmrem.dispose();

const keyLight = new THREE.DirectionalLight('#ffffff', 2.6);
keyLight.position.set(4, 6, 5);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight('#b8d0ff', 1.35);
fillLight.position.set(-5, 2, 3);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight('#6c92ff', 1.4);
rimLight.position.set(0, -5, -4);
scene.add(rimLight);

const camera = new THREE.PerspectiveCamera(
  38,
  window.innerWidth / window.innerHeight,
  0.01,
  1000
);
camera.position.set(1.85, 1.3, 2.25);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.enablePan = true;

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');

const loader = new GLTFLoader();
loader.setDRACOLoader(dracoLoader);

/**
 * Extracts deduplicated local-space vertex positions centered around (0, 0, 0)
 * so all instanced cubes align flush with the tilted grid's orientation.
 */
function extractLocalGridPoints(gridMesh) {
  const posAttr = gridMesh.geometry.getAttribute('position');
  if (!posAttr) return null;

  const seen = new Set();
  const unique = [];

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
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

let nestedSculpture = null;
const tmpMat = new THREE.Matrix4();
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

window.addEventListener(
  'pointermove',
  (e) => {
    const nx = (e.clientX / window.innerWidth) * 2 - 1;
    const ny = -(e.clientY / window.innerHeight) * 2 + 1;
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
document.addEventListener('pointerleave', releasePointer);
window.addEventListener('blur', releasePointer);

/**
 * Raycasts against the tilted cube in its local coordinate space so front-face hover
 * matches the exact tilted faces at any OrbitControls camera angle.
 */
function computeHoverLocalPoint(instancedMesh) {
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
}

function updateOuterCubes(phase, dt = 0.016) {
  if (!nestedSculpture) return;
  const { instancedMesh, innerCount, outerPoints, outerCount, hoverBoosts } = nestedSculpture;
  const e = tmpMat.elements;

  const smoothFactor = 1 - Math.exp(-12 * dt);
  pointerStrength += ((pointerActive ? 1 : 0) - pointerStrength) * (1 - Math.exp(-8 * dt));
  if (pointerActive) {
    pointerSmooth.lerp(pointerNDC, 1 - Math.exp(-18 * dt));
  }

  const hasHover = pointerStrength > 0.002 && computeHoverLocalPoint(instancedMesh);
  const invRadius = 1 / MOUSE_PARAMS.radius;

  // Only update the animated outer instances [innerCount .. innerCount + outerCount - 1];
  // static inner instances [0 .. innerCount - 1] stay untouched at 0 CPU cost!
  for (let i = 0; i < outerCount; i++) {
    const cx = outerPoints[i * 3];
    const cy = outerPoints[i * 3 + 1];
    const cz = outerPoints[i * 3 + 2];

    const baseScale = loopedBlenderScale(cx, cy, cz, phase, OUTER_NOISE_PARAMS);

    let targetBoost = 0;
    if (hasHover) {
      tmpCubePos.set(cx, cy, cz);
      const dist = tmpCubePos.distanceTo(hoverLocal3D);
      if (dist < MOUSE_PARAMS.radius) {
        const t = 1 - dist * invRadius;
        targetBoost = t * t * (3 - 2 * t) * MOUSE_PARAMS.maxBoost * pointerStrength;
      }
    }

    hoverBoosts[i] += (targetBoost - hoverBoosts[i]) * smoothFactor;
    const s = Math.min(MOUSE_PARAMS.maxScale, baseScale + hoverBoosts[i]);

    e[0] = s;  e[4] = 0;  e[8]  = 0;  e[12] = cx;
    e[1] = 0;  e[5] = s;  e[9]  = 0;  e[13] = cy;
    e[2] = 0;  e[6] = 0;  e[10] = s;  e[14] = cz;
    e[3] = 0;  e[7] = 0;  e[11] = 0;  e[15] = 1;

    instancedMesh.setMatrixAt(innerCount + i, tmpMat);
  }

  instancedMesh.instanceMatrix.needsUpdate = true;
}

loader.load(
  './clearlyCube3.glb',
  (gltf) => {
    let unitMesh = null;
    let innerMesh = null;
    let outerMesh = null;

    gltf.scene.traverse((child) => {
      if (!child.isMesh) return;
      if (/unitcube/i.test(child.name)) unitMesh = child;
      else if (/innergrid/i.test(child.name)) innerMesh = child;
      else if (/outergrid/i.test(child.name)) outerMesh = child;
    });

    if (!unitMesh || !innerMesh || !outerMesh) {
      scene.add(gltf.scene);
      return;
    }

    const innerData = extractLocalGridPoints(innerMesh);
    const outerData = extractLocalGridPoints(outerMesh);
    if (!innerData || !outerData) return;

    const unitGeo = unitMesh.geometry.clone();
    unitGeo.center();

    const totalInstances = innerData.count + outerData.count;

    // 1 single InstancedMesh = 1 GPU Draw Call for all 976 beveled cubes (488 static inner + 488 animated outer)
    const instancedMesh = new THREE.InstancedMesh(unitGeo, unitMesh.material, totalInstances);
    instancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Preserve the exact tilted orientation from Blender's scene
    outerMesh.updateMatrixWorld(true);
    instancedMesh.quaternion.copy(outerMesh.getWorldQuaternion(new THREE.Quaternion()));

    // Write static inner cubes once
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
    }

    nestedSculpture = {
      instancedMesh,
      innerCount: innerData.count,
      outerPoints: outerData.points,
      outerCount: outerData.count,
      hoverBoosts: new Float32Array(outerData.count),
    };

    updateOuterCubes(0, 0.016);
    scene.add(instancedMesh);

    // Fit local raycast box & camera distance cleanly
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
    const maxDim = Math.max(size.x, size.y, size.z) * 1.25 || 1.25;
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.55;

    camera.near = Math.max(0.001, dist / 100);
    camera.far = dist * 100;
    camera.position.set(dist * 0.68, dist * 0.48, dist * 0.88);
    camera.updateProjectionMatrix();

    controls.target.set(0, 0, 0);
    controls.minDistance = maxDim * 0.4;
    controls.maxDistance = dist * 6;
    controls.update();

    innerMesh.geometry.dispose();
    outerMesh.geometry.dispose();
  },
  undefined,
  (err) => {
    console.error('Failed to load clearlyCube3.glb:', err);
  }
);

const clock = new THREE.Clock();
let elapsed = 0;

function animate() {
  requestAnimationFrame(animate);
  if (document.hidden) return;

  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  const loopPhase = (elapsed / LOOP_DURATION_SEC) % 1.0;
  updateOuterCubes(loopPhase, dt);

  controls.update();
  renderer.render(scene, camera);
}

animate();

window.addEventListener(
  'resize',
  () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  },
  { passive: true }
);
