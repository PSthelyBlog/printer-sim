// Oracles for scripts/lib/obj.mjs. The independent oracle is Three.js's
// OBJLoader (pure string parsing — Node-safe): census and world bounds must
// match the same scene's glTF (C21). World-space baking is checked with
// exact translated bounds (C22); the file is single, geometry-only (C23);
// bytes are deterministic (C1). All in-process, so mutation testing sees it.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Box3, Vector3 } from 'three';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { buildObj } from '../scripts/lib/obj.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';

globalThis.ProgressEvent ??= class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    Object.assign(this, init);
  }
};
const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const bp = (name, parts) => JSON.stringify({ blueprint: 1, name, parts });

function scene(parts, name = 'model') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return result.root;
}

function loadGltf(json) {
  return new Promise((res, rej) => new GLTFLoader().parse(json, '', res, rej));
}

describe('OBJ matches the glTF of the same scene (C21)', () => {
  let root;
  let obj;
  let objGroup;
  let gltfScene;
  beforeAll(async () => {
    root = (() => {
      const result = composeScene(join(here, 'fixtures', 'showcase', 'showcase.blueprint.json'), diskReader);
      expect(result.ok).toBe(true);
      return result.root;
    })();
    obj = buildObj(root);
    objGroup = new OBJLoader().parse(obj.text);
    gltfScene = (await loadGltf(buildGltf(root).json)).scene;
  });

  // @clause C21
  it('mesh, vertex, and triangle censuses equal the glTF stats', () => {
    const gltfStats = buildGltf(root).stats;
    expect(obj.stats.meshes).toBe(gltfStats.meshes);
    expect(obj.stats.vertices).toBe(gltfStats.vertices);
    expect(obj.stats.triangles).toBe(gltfStats.triangles);
    // and the OBJ text itself agrees with its own reported stats
    expect((obj.text.match(/^o /gm) ?? []).length).toBe(obj.stats.meshes);
    expect((obj.text.match(/^v /gm) ?? []).length).toBe(obj.stats.vertices);
    expect((obj.text.match(/^vn /gm) ?? []).length).toBe(obj.stats.vertices);
    expect((obj.text.match(/^f /gm) ?? []).length).toBe(obj.stats.triangles);
  });

  // @clause C21
  it('world bounding box equals the loaded glTF scene box (loader differential)', () => {
    const objBox = new Box3().setFromObject(objGroup);
    const gltfBox = new Box3().setFromObject(gltfScene);
    for (const axis of ['x', 'y', 'z']) {
      expect(objBox.min[axis]).toBeCloseTo(gltfBox.min[axis], 4); // glTF stores float32
      expect(objBox.max[axis]).toBeCloseTo(gltfBox.max[axis], 4);
    }
  });

  it('triangle count survives the OBJLoader round-trip', () => {
    let tris = 0;
    objGroup.traverse((o) => {
      if (o.isMesh) tris += o.geometry.getAttribute('position').count / 3;
    });
    expect(tris).toBe(obj.stats.triangles);
  });
});

describe('world-space baking (C22)', () => {
  // @clause C22
  it('a translated part has translated vertices in the file, under its own name', () => {
    const obj = buildObj(scene([{ type: 'box', name: 'crate', size: [1, 1, 1], translate: [2, 0, 0] }]));
    expect(obj.text).toContain('o crate');
    const xs = [...obj.text.matchAll(/^v (\S+) /gm)].map((m) => Number(m[1]));
    expect(Math.min(...xs)).toBeCloseTo(1.5, 12);
    expect(Math.max(...xs)).toBeCloseTo(2.5, 12);
  });

  // @clause C22
  it('nested group transforms accumulate into the baked vertices', () => {
    const obj = buildObj(scene([{
      type: 'group', name: 'g', translate: [0, 10, 0],
      children: [{ type: 'box', name: 'b', size: [2, 2, 2], translate: [0, 1, 0] }],
    }]));
    const ys = [...obj.text.matchAll(/^v \S+ (\S+) /gm)].map((m) => Number(m[1]));
    expect(Math.min(...ys)).toBeCloseTo(10, 12);
    expect(Math.max(...ys)).toBeCloseTo(12, 12);
  });

  it('normals stay unit under rotation with non-uniform scale (normal matrix)', () => {
    const obj = buildObj(scene([{
      type: 'box', name: 'b', size: [1, 1, 1], rotate: [0, 0, 45], scale: [3, 1, 1],
    }]));
    const lines = [...obj.text.matchAll(/^vn (\S+) (\S+) (\S+)$/gm)];
    expect(lines.length).toBe(24);
    for (const [, x, y, z] of lines) {
      expect(Math.hypot(Number(x), Number(y), Number(z))).toBeCloseTo(1, 10);
    }
    // OBJLoader de-indexes into per-triangle vertices: 12 tris x 3 corners
    const group = new OBJLoader().parse(obj.text);
    let checked = 0;
    group.traverse((o) => {
      if (!o.isMesh) return;
      const n = o.geometry.getAttribute('normal');
      for (let i = 0; i < n.count; i++) {
        expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 5);
        checked++;
      }
    });
    expect(checked).toBe(12 * 3);
  });
});

describe('file format (C23, C1)', () => {
  // @clause C23
  it('is one self-contained file: no mtllib/usemtl material references', () => {
    const obj = buildObj(scene([{ type: 'sphere', name: 's', radius: 1, material: { color: '#ff0000' } }]));
    expect(obj.text).not.toMatch(/mtllib|usemtl/);
    expect(obj.text.startsWith('# printer-sim OBJ export')).toBe(true);
  });

  it('face indices are 1-based and within the vertex count', () => {
    const obj = buildObj(scene([
      { type: 'box', name: 'a', size: [1, 1, 1] },
      { type: 'plane', name: 'p', size: [1, 1], translate: [3, 0, 0] },
    ]));
    const indices = [...obj.text.matchAll(/(\d+)\/\/(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...indices)).toBe(1);
    expect(Math.max(...indices)).toBe(obj.stats.vertices);
  });

  // @clause C1
  it('builds byte-identically twice and matches the committed golden', () => {
    const result = composeScene(join(here, 'fixtures', 'showcase', 'showcase.blueprint.json'), diskReader);
    const a = buildObj(result.root);
    const b = buildObj(result.root);
    expect(a.text).toBe(b.text);
    expect(a.text).toBe(readFileSync(join(here, 'goldens', 'showcase.obj'), 'utf8'));
  });
});

// --- v0.6: OBJ is untouched by textures (C94) ----------------------------------

describe('textures do not exist in OBJ (C94)', () => {
  // @clause C94
  it('a textured blueprint prints byte-identically to its untextured twin — single file, v/vn/f only', () => {
    const textured = scene([{ type: 'box', name: 'crate', size: [1, 2, 3], material: { color: '#ff0000', texture: { pattern: 'checker' } } }]);
    const plain = scene([{ type: 'box', name: 'crate', size: [1, 2, 3], material: { color: '#ff0000' } }]);
    const a = buildObj(textured).text;
    expect(a).toBe(buildObj(plain).text);
    expect(a).not.toMatch(/^vt /m); // no texture coordinates
    expect(a).not.toContain('mtllib'); // no material sidecar (C23)
  });
});
