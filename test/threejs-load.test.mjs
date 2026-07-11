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
