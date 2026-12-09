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

// Exact parameters from the Blender Geometry Nodes screenshot
const NOISE_PARAMS = {
  wSpan: 1.64,       // Mix A = 1.640 -> B = 0.000
  noiseScale: 0.8,   // Noise Texture Scale = 0.800
  distortion: 1.0,   // Noise Texture Distortion = 1.000
  toMin: -0.4,       // Map Range To Min = -0.400 (clamped >= 0)
  toMax: 1.65,       // Map Range To Max = 1.650
};

const BASE_ICOSPHERE_RADIUS = 0.05; // Blender Ico Sphere Radius = 0.05 m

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
renderer.toneMappingExposure = 1.06;

const scene = new THREE.Scene();

const pmrem = new THREE.PMREMGenerator(renderer);
const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environment = envTexture;
pmrem.dispose();

const keyLight = new THREE.DirectionalLight('#ffffff', 2.2);
keyLight.position.set(4, 6, 5);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight('#9ab4ff', 0.95);
fillLight.position.set(-5, 2, -3);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight('#6d88ff', 1.15);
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
 * Extracts individual realized icosphere instances (centers + normalized 0.05m unit geometry)
 * directly from cube5.glb so all 488 spheres can be animated in 1 GPU draw call via InstancedMesh.
 */
function buildInstancedSpheresFromMesh(sourceMesh) {
  const geo = sourceMesh.geometry;
  const posAttr = geo.getAttribute('position');
  const normAttr = geo.getAttribute('normal');
  const indexAttr = geo.getIndex();
  if (!posAttr || !indexAttr) return null;

  const vertCount = posAttr.count;
  const parent = new Int32Array(vertCount).fill(-1);

  const find = (x) => {
    while (parent[x] >= 0) x = parent[x];
    return x;
  };
  const union = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) {
      if (parent[a] > parent[b]) {
        const tmp = a;
        a = b;
        b = tmp;
      }
      parent[a] += parent[b];
      parent[b] = a;
    }
  };

  // Group triangles belonging to the same sphere
  for (let i = 0; i < indexAttr.count; i += 3) {
    const i0 = indexAttr.getX(i);
    const i1 = indexAttr.getX(i + 1);
    const i2 = indexAttr.getX(i + 2);
    union(i0, i1);
    union(i1, i2);
  }

  // Merge split flat-shaded vertices sharing identical 3D positions
  const posMap = new Map();
  for (let i = 0; i < vertCount; i++) {
    const key = `${posAttr.getX(i).toFixed(5)},${posAttr.getY(i).toFixed(5)},${posAttr.getZ(i).toFixed(5)}`;
    const prev = posMap.get(key);
    if (prev !== undefined) union(i, prev);
    else posMap.set(key, i);
  }

  const groups = new Map();
  for (let i = 0; i < vertCount; i++) {
    const root = find(i);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(i);
  }

  const sphereCount = groups.size;
  if (sphereCount < 2) return null;

  const centers = new Float32Array(sphereCount * 3);
  let bestVerts = null;
  let bestRadius = 0;
  let bestCenter = [0, 0, 0];

  let sIdx = 0;
  for (const verts of groups.values()) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < verts.length; k++) {
      const v = verts[k];
      cx += posAttr.getX(v);
      cy += posAttr.getY(v);
      cz += posAttr.getZ(v);
    }
    cx /= verts.length;
    cy /= verts.length;
    cz /= verts.length;

    centers[sIdx * 3] = cx;
    centers[sIdx * 3 + 1] = cy;
    centers[sIdx * 3 + 2] = cz;

    let maxR = 0;
    for (let k = 0; k < verts.length; k++) {
      const v = verts[k];
      const r = Math.hypot(posAttr.getX(v) - cx, posAttr.getY(v) - cy, posAttr.getZ(v) - cz);
      if (r > maxR) maxR = r;
    }

    if (maxR > bestRadius) {
      bestRadius = maxR;
      bestVerts = verts;
      bestCenter = [cx, cy, cz];
    }
    sIdx++;
  }

  // Reconstruct 1 clean normalized 0.05m faceted icosphere directly from the largest sphere in cube5.glb
  const vertSet = new Map();
  bestVerts.forEach((origIdx, localIdx) => vertSet.set(origIdx, localIdx));

  const normScale = BASE_ICOSPHERE_RADIUS / (bestRadius || BASE_ICOSPHERE_RADIUS);
  const unitPositions = new Float32Array(bestVerts.length * 3);
  const unitNormals = normAttr ? new Float32Array(bestVerts.length * 3) : null;

  for (let k = 0; k < bestVerts.length; k++) {
    const v = bestVerts[k];
    unitPositions[k * 3] = (posAttr.getX(v) - bestCenter[0]) * normScale;
    unitPositions[k * 3 + 1] = (posAttr.getY(v) - bestCenter[1]) * normScale;
    unitPositions[k * 3 + 2] = (posAttr.getZ(v) - bestCenter[2]) * normScale;

    if (unitNormals) {
      unitNormals[k * 3] = normAttr.getX(v);
      unitNormals[k * 3 + 1] = normAttr.getY(v);
      unitNormals[k * 3 + 2] = normAttr.getZ(v);
    }
  }

  const localIndices = [];
  for (let i = 0; i < indexAttr.count; i += 3) {
    const a = vertSet.get(indexAttr.getX(i));
    const b = vertSet.get(indexAttr.getX(i + 1));
    const c = vertSet.get(indexAttr.getX(i + 2));
    if (a !== undefined && b !== undefined && c !== undefined) {
      localIndices.push(a, b, c);
    }
  }

  const unitGeo = new THREE.BufferGeometry();
  unitGeo.setAttribute('position', new THREE.BufferAttribute(unitPositions, 3));
  if (unitNormals) {
    unitGeo.setAttribute('normal', new THREE.BufferAttribute(unitNormals, 3));
  } else {
    unitGeo.computeVertexNormals();
  }
  unitGeo.setIndex(localIndices);

  const instancedMesh = new THREE.InstancedMesh(unitGeo, sourceMesh.material, sphereCount);
  instancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  return { instancedMesh, centers, count: sphereCount };
}

let animatedCube = null;
let mixer = null;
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

    // Direct 4x4 uniform scale + translation matrix write (zero trig/quaternion overhead)
    e[0] = s;  e[4] = 0;  e[8]  = 0;  e[12] = cx;
    e[1] = 0;  e[5] = s;  e[9]  = 0;  e[13] = cy;
    e[2] = 0;  e[6] = 0;  e[10] = s;  e[14] = cz;
    e[3] = 0;  e[7] = 0;  e[11] = 0;  e[15] = 1;

    instancedMesh.setMatrixAt(i, tmpMat);
  }
  instancedMesh.instanceMatrix.needsUpdate = true;
}

loader.load(
  './cube5.glb',
  (gltf) => {
    const root = gltf.scene;

    // Center & frame camera around the loaded model
    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      root.position.sub(center);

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
    }

    // Find main mesh in cube5.glb and upgrade it to real-time 100-frame looped InstancedMesh
    let targetMesh = null;
    root.traverse((child) => {
      if (child.isMesh && !targetMesh) targetMesh = child;
    });

    if (targetMesh) {
      const built = buildInstancedSpheresFromMesh(targetMesh);
      if (built) {
        animatedCube = built;
        built.instancedMesh.position.copy(targetMesh.position);
        built.instancedMesh.quaternion.copy(targetMesh.quaternion);
        built.instancedMesh.scale.copy(targetMesh.scale);
        targetMesh.parent.add(built.instancedMesh);
        targetMesh.parent.remove(targetMesh);
        targetMesh.geometry.dispose();
        updateInstancedNoise(0);
      }
    }

    scene.add(root);

    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(root);
      gltf.animations.forEach((clip) => mixer.clipAction(clip).play());
    }
  },
  undefined,
  (err) => {
    console.error('Failed to load cube5.glb:', err);
  }
);

const clock = new THREE.Clock();
let elapsed = 0;

function animate() {
  requestAnimationFrame(animate);
  if (document.hidden) return;

  const dt = Math.min(clock.getDelta(), 0.05);
  elapsed += dt;

  // Seamless 100-frame loop (0.0 -> 1.0 every 100 frames at 24 FPS)
  const loopPhase = (elapsed / LOOP_DURATION_SEC) % 1.0;
  updateInstancedNoise(loopPhase);

  if (mixer) mixer.update(dt);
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
