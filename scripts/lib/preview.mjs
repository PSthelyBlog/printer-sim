// Standalone HTML preview (contract C27–C28): one file that renders the
// printed model when opened directly from disk. The glTF JSON is embedded
// in the page (file:// fetch is blocked by browsers, inlining is what makes
// it double-click-openable); only the Three.js library loads from a CDN,
// pinned to the version the test suite verifies against.

export const THREE_VERSION = '0.170.0';
const CDN = `https://cdn.jsdelivr.net/npm/three@${THREE_VERSION}`;

export function buildPreview(gltfJson, { title = 'printer-sim preview' } = {}) {
  // </script> (or any tag) inside the embedded JSON must not close the block
  const safeJson = gltfJson.replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #1b1d21; }
  #label { position: fixed; top: 10px; left: 12px; color: #9aa0a8;
           font: 12px system-ui, sans-serif; user-select: none; }
</style>
<script type="importmap">
{"imports":{"three":"${CDN}/build/three.module.js","three/addons/":"${CDN}/examples/jsm/"}}
</script>
</head>
<body>
<div id="label">${escapeHtml(title)} — printer-sim</div>
<script type="application/json" id="model">
${safeJson}
</script>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1d21);
// A PBR metallic surface (metalness > 0) reflects its surroundings, so with no
// environment it renders black. A neutral PMREM environment gives metals
// something to reflect while leaving matte materials essentially unchanged.
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x33383f, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(4, 8, 5);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.001, 1000);
const controls = new OrbitControls(camera, renderer.domElement);

const json = document.getElementById('model').textContent;
new GLTFLoader().parse(json, '', (gltf) => {
  scene.add(gltf.scene);
  const sphere = new THREE.Box3().setFromObject(gltf.scene).getBoundingSphere(new THREE.Sphere());
  const r = Math.max(sphere.radius, 0.001);
  camera.position.copy(sphere.center).add(new THREE.Vector3(r * 1.6, r * 1.2, r * 1.6));
  camera.near = r / 100;
  camera.far = r * 100;
  camera.updateProjectionMatrix();
  controls.target.copy(sphere.center);
  controls.update();
  const grid = new THREE.GridHelper(r * 6, 24, 0x3c424b, 0x2a2f36);
  scene.add(grid);
}, (err) => {
  document.getElementById('label').textContent = 'failed to load model: ' + err;
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
renderer.setAnimationLoop(() => renderer.render(scene, camera));
</script>
</body>
</html>
`;
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
