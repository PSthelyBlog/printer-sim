// Integration oracle: the printed asset must load with the STOCK Three.js
// GLTFLoader — no plugin runtime code (C11) — and behave in Three.js exactly
// as the blueprint declares: every part addressable by name (C7), sub-model
// instances at independently recomputed world positions (C8), degree
// rotations landing as the equivalent radians (C5), and a visible material
// when none was declared (C13).

import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vector3, DoubleSide, FrontSide } from 'three';

// GLTFLoader's FileLoader emits ProgressEvent, a browser global Node lacks.
globalThis.ProgressEvent ??= class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    Object.assign(this, init);
  }
};
const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'scripts', 'print.mjs');

function loadGltf(json) {
  return new Promise((resolveP, rejectP) => {
    new GLTFLoader().parse(json, '', resolveP, rejectP);
  });
}

let scene;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'printer-sim-three-'));
  writeFileSync(join(dir, 'wheel.blueprint.json'), JSON.stringify({
    blueprint: 1,
    name: 'wheel',
    parts: [{ type: 'cylinder', name: 'tire', radius: 0.5, height: 0.2, rotate: [0, 0, 90] }],
  }));
  writeFileSync(join(dir, 'cart.blueprint.json'), JSON.stringify({
    blueprint: 1,
    name: 'cart',
    parts: [
      { type: 'box', name: 'bed', size: [2, 0.2, 1], translate: [0, 0.6, 0] },
      { type: 'ref', name: 'wheel_left', file: 'wheel.blueprint.json', translate: [-0.8, 0.25, 0.6] },
      { type: 'ref', name: 'wheel_right', file: 'wheel.blueprint.json', translate: [0.8, 0.25, 0.6] },
      { type: 'plane', name: 'flag', size: [0.4, 0.3], translate: [0, 1.2, 0], rotate: [0, 90, 0] },
    ],
  }));
  const out = join(dir, 'cart.gltf');
  const res = spawnSync(process.execPath, [CLI, join(dir, 'cart.blueprint.json'), '-o', out], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  const gltf = await loadGltf(readFileSync(out, 'utf8'));
  scene = gltf.scene;
});

describe('stock GLTFLoader round-trip', () => {
  // @clause C11
  it('loads without errors and yields a scene', () => {
    expect(scene).toBeDefined();
    expect(scene.children.length).toBeGreaterThan(0);
  });

  // @clause C7
  it('every blueprint part name resolves via getObjectByName, case-preserved', () => {
    for (const name of ['cart', 'bed', 'wheel_left', 'wheel_right', 'flag', 'tire']) {
      expect(scene.getObjectByName(name), `name "${name}"`).toBeDefined();
    }
    expect(scene.getObjectByName('Bed')).toBeUndefined(); // case matters
  });

  // @clause C8
  it('two wheel instances sit at their own declared world positions', () => {
    scene.updateMatrixWorld(true);
    const left = new Vector3();
    const right = new Vector3();
    scene.getObjectByName('wheel_left').getWorldPosition(left);
    scene.getObjectByName('wheel_right').getWorldPosition(right);
    expect(left.toArray().map((v) => +v.toFixed(6))).toEqual([-0.8, 0.25, 0.6]);
    expect(right.toArray().map((v) => +v.toFixed(6))).toEqual([0.8, 0.25, 0.6]);
    // both instances contain their own tire mesh; GLTFLoader deduplicates
    // colliding names across instances with _N suffixes (tire, tire_1)
    for (const wheel of ['wheel_left', 'wheel_right']) {
      const tires = [];
      scene.getObjectByName(wheel).traverse((o) => /^tire(_\d+)?$/.test(o.name) && tires.push(o));
      expect(tires.length, `${wheel} carries its own tire instance`).toBe(1);
    }
  });

  // @clause C5
  it('a 90-degree blueprint rotation arrives as a quarter-turn in Three.js', () => {
    const flag = scene.getObjectByName('flag');
    expect(flag.rotation.y).toBeCloseTo(Math.PI / 2, 6);
    const tire = scene.getObjectByName('tire');
    expect(tire.rotation.z).toBeCloseTo(Math.PI / 2, 6);
  });

  // @clause C13
  it('parts without a declared material are visibly renderable: gray, opaque, non-metallic', () => {
    const bed = scene.getObjectByName('bed');
    const mat = bed.material;
    const { r, g, b } = mat.color;
    expect(r).toBeGreaterThan(0.05); // not black
    expect(r).toBeCloseTo(g, 10); // neutral
    expect(g).toBeCloseTo(b, 10);
    expect(mat.transparent).toBe(false);
    expect(mat.metalness).toBe(0);
    expect(mat.visible).toBe(true);
  });

  // @clause C14
  it('the flat 2D part renders double-sided', () => {
    expect(scene.getObjectByName('flag').material.side).toBe(DoubleSide);
    expect(scene.getObjectByName('bed').material.side).toBe(FrontSide); // solids stay single-sided
  });

  // @clause C15
  it('up is +Y: the cart bed sits above the wheels, no axis conversion applied', () => {
    scene.updateMatrixWorld(true);
    const bed = new Vector3();
    const wheel = new Vector3();
    scene.getObjectByName('bed').getWorldPosition(bed);
    scene.getObjectByName('wheel_left').getWorldPosition(wheel);
    expect(bed.y).toBeGreaterThan(wheel.y);
  });
});

describe('v0.4 features load and render correctly', () => {
  let s;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'printer-sim-v04-'));
    writeFileSync(join(dir, 'm.blueprint.json'), JSON.stringify({
      blueprint: 1,
      name: 'm',
      params: { tw: 90 },
      parts: [
        { type: 'capsule', name: 'pill', radius: 0.4, height: 1, translate: [-2, 0, 0] },
        { type: 'prism', name: 'hex', sides: 6, radius: 0.6, height: 1 },
        { type: 'box', name: 'twisted', size: [0.5, 2, 0.5], translate: [2, 0, 0], deform: [{ twist: 'tw', axis: 'y' }] },
        { type: 'mirror', name: 'sym', axis: 'x', child: { type: 'cone', name: 'spike', radius: 0.3, height: 1, translate: [4, 0, 0] } },
      ],
    }));
    const out = join(dir, 'm.gltf');
    const res = spawnSync(process.execPath, [CLI, join(dir, 'm.blueprint.json'), '-o', out], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    s = (await loadGltf(readFileSync(out, 'utf8'))).scene;
    s.updateMatrixWorld(true);
  });

  // @clause C54
  it('the new primitives load and are addressable', () => {
    for (const n of ['pill', 'hex']) expect(s.getObjectByName(n), n).toBeDefined();
  });

  // @clause C51
  it('the mirror produces both halves at reflected positions', () => {
    const a = new Vector3();
    const b = new Vector3();
    s.getObjectByName('spike').getWorldPosition(a);
    s.getObjectByName('spike_mirror').getWorldPosition(b);
    expect(a.x).toBeCloseTo(4, 5);
    expect(b.x).toBeCloseTo(-4, 5);
  });

  // @clause C52 — the reflected half must render outward, not inside-out.
  // Three.js flips front-face when the world matrix determinant is negative;
  // assert the mirror node carries that negative determinant (and the original
  // does not), which is what makes the render correct.
  it('the reflected half has a negative-determinant world matrix (renders as a solid)', () => {
    expect(s.getObjectByName('spike').matrixWorld.determinant()).toBeGreaterThan(0);
    expect(s.getObjectByName('spike_mirror').matrixWorld.determinant()).toBeLessThan(0);
  });

  // @clause C55, C58 — a twisted part loads with unit normals (not inverted)
  it('the twisted part loads with unit-length normals', () => {
    const mesh = s.getObjectByName('twisted');
    const n = mesh.geometry.getAttribute('normal');
    for (let i = 0; i < n.count; i++) {
      expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 5);
    }
  });
});

describe('v0.5 CSG booleans load and render as solids', () => {
  let s;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'printer-sim-v05-'));
    writeFileSync(join(dir, 'm.blueprint.json'), JSON.stringify({
      blueprint: 1,
      name: 'm',
      parts: [
        // a drilled plate (subtract)
        { type: 'subtract', name: 'holed', translate: [-2, 0, 0], children: [
          { type: 'box', name: 'plate', size: [1.5, 0.4, 1.5] },
          { type: 'cylinder', name: 'bore', radius: 0.3, height: 1 },
        ] },
        // a union whose second operand is a MIRROR: the reflected sphere must
        // render outward. Three disjoint spheres, so a correct result's volume
        // is core + 2 ears; an inside-out reflected ear would cancel one ear.
        { type: 'union', name: 'sym', translate: [2, 0, 0], children: [
          { type: 'sphere', name: 'core', radius: 0.5, widthSegments: 24, heightSegments: 12 },
          { type: 'mirror', name: 'ears', axis: 'x',
            child: { type: 'sphere', name: 'ear', radius: 0.3, widthSegments: 24, heightSegments: 12, translate: [0.9, 0, 0] } },
        ] },
      ],
    }));
    const out = join(dir, 'm.gltf');
    const res = spawnSync(process.execPath, [CLI, join(dir, 'm.blueprint.json'), '-o', out], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    s = (await loadGltf(readFileSync(out, 'utf8'))).scene;
    s.updateMatrixWorld(true);
  });

  const meshSignedVolume = (mesh) => {
    const g = mesh.geometry;
    const pos = g.getAttribute('position');
    const idx = g.getIndex();
    const n = idx ? idx.count : pos.count;
    const at = (i) => { const j = idx ? idx.getX(i) : i; return new Vector3(pos.getX(j), pos.getY(j), pos.getZ(j)); };
    let V = 0;
    for (let i = 0; i < n; i += 3) V += at(i).dot(at(i + 1).clone().cross(at(i + 2)));
    return V / 6;
  };

  // @clause C66 — each boolean is one addressable mesh; operands are gone
  it('booleans load as single named meshes with operands swallowed', () => {
    expect(s.getObjectByName('holed')).toBeDefined();
    expect(s.getObjectByName('sym')).toBeDefined();
    for (const gone of ['plate', 'bore', 'core', 'ear', 'ears']) {
      expect(s.getObjectByName(gone), gone).toBeUndefined();
    }
  });

  // @clause C69 — the drilled plate loads outward (positive volume) + unit normals
  it('the drilled plate is a positive-volume solid with unit normals', () => {
    const mesh = s.getObjectByName('holed');
    expect(meshSignedVolume(mesh)).toBeGreaterThan(0);
    const nrm = mesh.geometry.getAttribute('normal');
    for (let i = 0; i < nrm.count; i++) {
      expect(Math.hypot(nrm.getX(i), nrm.getY(i), nrm.getZ(i))).toBeCloseTo(1, 5);
    }
  });

  // @clause C69 — the mirrored operand renders OUTWARD (winding reversal on
  // merge). Core+2 ears ≈ 0.73; an inside-out reflected ear would cancel one
  // and drop it toward core-only (~0.51). > 0.6 proves the reflection is solid.
  it('a mirrored operand merges outward, not inside-out', () => {
    expect(meshSignedVolume(s.getObjectByName('sym'))).toBeGreaterThan(0.6);
  });
});

describe('v0.8 hybrid: imported mesh + emissive materials load', () => {
  let s;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'printer-sim-v08-'));
    // an octahedral gem with no vn/vt — normals are computed on import
    writeFileSync(join(dir, 'gem.obj'), [
      'v 1 0 0', 'v -1 0 0', 'v 0 1 0', 'v 0 -1 0', 'v 0 0 1', 'v 0 0 -1',
      'f 3 5 1', 'f 3 1 6', 'f 3 6 2', 'f 3 2 5', 'f 4 1 5', 'f 4 5 2', 'f 4 2 6', 'f 4 6 1', '',
    ].join('\n'));
    writeFileSync(join(dir, 'm.blueprint.json'), JSON.stringify({
      blueprint: 1,
      name: 'm',
      parts: [
        { type: 'mesh', name: 'gem', file: 'gem.obj', material: { color: '#0e7a4a', emissive: '#54ffa6', emissiveIntensity: 3 } },
        { type: 'box', name: 'lamp', size: [0.5, 0.5, 0.5], translate: [2, 0, 0], material: { emissive: '#ff8800' } },
      ],
    }));
    const out = join(dir, 'm.gltf');
    const res = spawnSync(process.execPath, [CLI, join(dir, 'm.blueprint.json'), '-o', out], { encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
    s = (await loadGltf(readFileSync(out, 'utf8'))).scene;
  });

  // @clause C110/C114 — the imported mesh is an addressable, real mesh
  it('the imported mesh loads, is addressable, and carries its parsed geometry', () => {
    const gem = s.getObjectByName('gem');
    expect(gem).toBeDefined();
    expect(gem.geometry.getAttribute('position').count).toBe(6); // octahedron, deduped
  });

  // @clause C114 — computed import normals arrive unit-length (not zero/NaN)
  it('the imported mesh has unit-length normals', () => {
    const n = s.getObjectByName('gem').geometry.getAttribute('normal');
    for (let i = 0; i < n.count; i++) {
      expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 5);
    }
  });

  // @clause C115 — emissive color + KHR_materials_emissive_strength intensity
  it('emissive with intensity > 1 loads as a glowing material (strength applied)', () => {
    const mat = s.getObjectByName('gem').material;
    expect(mat.emissive.g).toBeGreaterThan(0.5); // #54ffa6 is green-dominant
    expect(mat.emissiveIntensity).toBe(3); // KHR_materials_emissive_strength
  });

  // @clause C115 — a plain emissive (default intensity) needs no extension
  it('a default-intensity emissive loads with intensity 1', () => {
    const mat = s.getObjectByName('lamp').material;
    expect(mat.emissive.r).toBeGreaterThan(0.3); // #ff8800 is red/orange
    expect(mat.emissiveIntensity).toBe(1);
  });
});
