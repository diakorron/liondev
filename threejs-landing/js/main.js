import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loopedBlenderScale } from './noise4d.js';

// Seamless 100-frame loop matching Blender's 24 FPS timeline (100 frames = ~4.17s)
const LOOP_FRAMES = 100;
const BLENDER_FPS = 24;
const LOOP_DURATION_SEC = LOOP_FRAMES / BLENDER_FPS;

// Exact parameters from the Blender Geometry Nodes setup
const NOISE_PARAMS = {
  wSpan: 1.64,       // Mix A = 1.640 -> B = 0.000
  noiseScale: 0.8,   // Noise Texture Scale = 0.800
  distortion: 1.0,   // Noise Texture Distortion = 1.000
  toMin: -0.4,       // Map Range To Min = -0.400 (clamped >= 0)
  toMax: 1.65,       // Map Range To Max = 1.650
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
renderer.toneMappingExposure = 1.15;

const scene = new THREE.Scene();

// Studio PBR environment + crisp 3-point lighting so dark-blue metallic facets gleam cleanly
const pmrem = new THREE.PMREMGenerator(renderer);
const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTexture;
scene.environmentIntensity = 1.35;
pmrem.dispose();

const keyLight = new THREE.DirectionalLight('#ffffff', 2.8);
keyLight.position.set(4, 6, 5);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight('#7ea8ff', 1.6);
fillLight.position.set(-5, 2, -3);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight('#4f7cff', 2.0);
rimLight.position.set(0, -4, -5);
scene.add(rimLight);

const camera = new THREE.PerspectiveCamera(
  40,
  window.innerWidth / window.innerHeight,
  0.01,
  1000
);
camera.position.set(1.75, 1.25, 2.15);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.enablePan = true;

const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');

const loader = new GLTFLoader();
loader.setDRACOLoader(dracoLoader);

/**
 * Extracts unique vertex positions from a base shape mesh (e.g. 600 face verts -> 488 unique cube points)
 * centered around (0, 0, 0).
 */
function extractUniquePoints(baseMesh) {
  baseMesh.updateMatrixWorld(true);
  const posAttr = baseMesh.geometry.getAttribute('position');
  if (!posAttr) return null;

  const seen = new Set();
  const unique = [];
  const v = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(baseMesh.matrixWorld);
    const key = `${Math.round(v.x * 10000)},${Math.round(v.y * 10000)},${Math.round(v.z * 10000)}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(v.x, v.y, v.z);
    }
  }

  // Center point cloud cleanly at origin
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

  const centers = new Float32Array(unique.length);
  for (let i = 0; i < count; i++) {
    centers[i * 3] = unique[i * 3] - cx;
    centers[i * 3 + 1] = unique[i * 3 + 1] - cy;
    centers[i * 3 + 2] = unique[i * 3 + 2] - cz;
  }

  return { centers, count };
}

/**
 * Identifies BaseShape (point carrier) and Element (single instance template) in the loaded GLB.
 */
function resolveBaseAndElement(root) {
  const meshes = [];
  root.traverse((child) => {
    if (child.isMesh) meshes.push(child);
  });
  if (meshes.length < 2) return null;

  const byName = (pattern) => meshes.find((m) => pattern.test(m.name));
  let elemMesh = byName(/^(element|ico|sphere|instance|unit)/i);
  let baseMesh = byName(/^(baseshape|base|cube|grid|points)$/i);

  // Fallback by vertex count: base point carrier has more vertices than single element template
  if (!baseMesh || !elemMesh || baseMesh === elemMesh) {
    const sorted = [...meshes].sort(
      (a, b) =>
        (b.geometry.getAttribute('position')?.count || 0) -
        (a.geometry.getAttribute('position')?.count || 0)
    );
    baseMesh = sorted[0];
    elemMesh = sorted[1];
  }

  return { baseMesh, elemMesh };
}

let animatedCube = null;
const tmpMat = new THREE.Matrix4();

function updateInstancedNoise(phase) {
  if (!animatedCube) return;
  const { instancedMesh, centers, count } = animatedCube;
  const e = tmpMat.elements;

  for (let i = 0; i < count; i++) {
    const cx = centers[i * 3];
    const cy = centers[i * 3 + 1];
    const cz = centers[i * 3 + 2];

    const s = loopedBlenderScale(cx, cy, cz, phase, NOISE_PARAMS);

    // Direct 4x4 uniform scale + translation matrix write (zero quaternion overhead)
    e[0] = s;  e[4] = 0;  e[8]  = 0;  e[12] = cx;
    e[1] = 0;  e[5] = s;  e[9]  = 0;  e[13] = cy;
    e[2] = 0;  e[6] = 0;  e[10] = s;  e[14] = cz;
    e[3] = 0;  e[7] = 0;  e[11] = 0;  e[15] = 1;

    instancedMesh.setMatrixAt(i, tmpMat);
  }
  instancedMesh.instanceMatrix.needsUpdate = true;
}

loader.load(
  './clearlyCube2.glb',
  (gltf) => {
    const pair = resolveBaseAndElement(gltf.scene);
    if (!pair) {
      scene.add(gltf.scene);
      return;
    }

    const { baseMesh, elemMesh } = pair;
    const extracted = extractUniquePoints(baseMesh);
    if (!extracted || extracted.count === 0) return;

    // Clone element geometry centered at its own local origin so instancing aligns cleanly
    const elemGeo = elemMesh.geometry.clone();
    elemGeo.center();

    const instancedMesh = new THREE.InstancedMesh(elemGeo, elemMesh.material, extracted.count);
    instancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    animatedCube = {
      instancedMesh,
      centers: extracted.centers,
      count: extracted.count,
    };

    updateInstancedNoise(0);
    scene.add(instancedMesh);

    // Frame camera automatically based on BaseShape bounds
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (let i = 0; i < extracted.count; i++) {
      p.set(
        extracted.centers[i * 3],
        extracted.centers[i * 3 + 1],
        extracted.centers[i * 3 + 2]
      );
      box.expandByPoint(p);
    }

    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const fovRad = THREE.MathUtils.degToRad(camera.fov);
    const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.65;

    camera.near = Math.max(0.001, dist / 100);
    camera.far = dist * 100;
    camera.position.set(dist * 0.72, dist * 0.5, dist * 0.92);
    camera.updateProjectionMatrix();

    controls.target.set(0, 0, 0);
    controls.minDistance = maxDim * 0.35;
    controls.maxDistance = dist * 6;
    controls.update();

    // Free unused source base geometry
    baseMesh.geometry.dispose();
  },
  undefined,
  (err) => {
    console.error('Failed to load clearlyCube2.glb:', err);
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
  updateInstancedNoise(loopPhase);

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
