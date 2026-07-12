// Oracles for array modifiers (contract C37–C45), exercised through
// composeScene. World positions of copies are recomputed independently by
// accumulating trsMatrix down the built tree and comparing to a closed-form
// expectation — never by trusting the code's own numbers.

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeScene } from '../scripts/lib/compose.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { trsMatrix, multiply, applyMatrix, rotationXYZ } from '../scripts/lib/transform.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const reader = (files) => (p) => files[p] ?? null;
const single = (parts, name = 'm') => composeScene('/m/m.json', reader({ '/m/m.json': JSON.stringify({ blueprint: 1, name, parts }) }));

function collect(node, out = []) {
  out.push(node);
  for (const c of node.children ?? []) collect(c, out);
  return out;
}
function findNode(node, name) {
  if (node.name === name) return node;
  for (const c of node.children ?? []) {
    const hit = findNode(c, name);
    if (hit) return hit;
  }
  return null;
}
// world position of the named node's origin, by accumulating matrices from root
function worldOf(root, name) {
  function walk(node, m) {
    const wm = multiply(m, trsMatrix(node));
    if (node.name === name) return wm;
    for (const c of node.children ?? []) {
      const hit = walk(c, wm);
      if (hit) return hit;
    }
    return null;
  }
  const wm = walk(root, trsMatrix({}));
  return applyMatrix(wm, [0, 0, 0]);
}
const meshNames = (root) => collect(root).filter((n) => n.kind === 'mesh').map((n) => n.name);
const close = (a, b, eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);

const tooth = (over = {}) => ({ type: 'box', name: 'tooth', size: [0.2, 0.2, 0.2], ...over });

describe('linear mode (C37, C38, C42)', () => {
  // @clause C38
  it('places copy i at i × offset; copy 0 at origin, copy 3 at 3×offset', () => {
    const r = single([{ type: 'array', name: 'row', mode: 'linear', count: 4, offset: [2, 0, 0], child: tooth() }]);
    expect(r.ok).toBe(true);
    expect(close(worldOf(r.root, 'tooth_0'), [0, 0, 0])).toBe(true);
    expect(close(worldOf(r.root, 'tooth_3'), [6, 0, 0])).toBe(true);
    expect(close(worldOf(r.root, 'tooth_1'), [2, 0, 0])).toBe(true);
  });

  // @clause C37, C42
  it('expands to exactly count meshes, named child_0 … child_{n-1}, all distinct', () => {
    const r = single([{ type: 'array', name: 'row', mode: 'linear', count: 5, offset: [1, 0, 0], child: tooth() }]);
    const names = meshNames(r.root);
    expect(names.length).toBe(5);
    expect(new Set(names).size).toBe(5);
    expect(names.sort()).toEqual(['tooth_0', 'tooth_1', 'tooth_2', 'tooth_3', 'tooth_4']);
  });

  // @clause C43
  it('count 1 is a legal single copy', () => {
    const r = single([{ type: 'array', name: 'row', mode: 'linear', count: 1, offset: [1, 0, 0], child: tooth() }]);
    expect(r.ok).toBe(true);
    expect(meshNames(r.root)).toEqual(['tooth_0']);
    expect(close(worldOf(r.root, 'tooth_0'), [0, 0, 0])).toBe(true);
  });
});

describe('grid mode (C39)', () => {
  // @clause C39
  it('produces the product of the axis counts at lattice positions', () => {
    const r = single([{ type: 'array', name: 'g', mode: 'grid', counts: [4, 1, 3], spacing: [1, 1, 2], child: tooth() }]);
    expect(r.ok).toBe(true);
    expect(meshNames(r.root).length).toBe(12);
    // flattened index x-fastest: copy at (ix=3, iy=0, iz=2) is index 3 + 4*(0 + 1*2) = 11
    expect(close(worldOf(r.root, 'tooth_11'), [3, 0, 4])).toBe(true);
    expect(close(worldOf(r.root, 'tooth_0'), [0, 0, 0])).toBe(true);
    // index 4 = (ix=0, iy=0, iz=1)
    expect(close(worldOf(r.root, 'tooth_4'), [0, 0, 2])).toBe(true);
  });

  // @clause C39
  it('an axis with count 1 contributes no displacement on that axis', () => {
    const r = single([{ type: 'array', name: 'g', mode: 'grid', counts: [3, 1, 1], spacing: [5, 99, 99], child: tooth() }]);
    expect(meshNames(r.root).length).toBe(3);
    for (const i of [0, 1, 2]) {
      const p = worldOf(r.root, `tooth_${i}`);
      expect(p[1]).toBe(0);
      expect(p[2]).toBe(0);
      expect(p[0]).toBeCloseTo(i * 5, 12);
    }
  });

  // @clause C39 — the y-axis spacing must scale by the index (guards iy*sy)
  it('stacks along y when ny > 1: copies land at iy × sy', () => {
    const r = single([{ type: 'array', name: 'g', mode: 'grid', counts: [1, 3, 1], spacing: [9, 2, 9], child: tooth() }]);
    expect(meshNames(r.root).length).toBe(3);
    for (const iy of [0, 1, 2]) {
      const p = worldOf(r.root, `tooth_${iy}`);
      expect(p[0]).toBe(0);
      expect(p[2]).toBe(0);
      expect(p[1]).toBeCloseTo(iy * 2, 12);
    }
  });

  // @clause C42 — the produced-name enumeration must span the full product,
  // or a collision at the last index would slip past the unique-name check
  it('a literal part colliding with the grid array’s highest copy index is rejected', () => {
    const r = single([
      { type: 'box', name: 'unit_11', size: [1, 1, 1] }, // collides with copy 11 of a 12-cell grid
      { type: 'array', name: 'g', mode: 'grid', counts: [4, 1, 3], spacing: [1, 1, 1], child: { type: 'box', name: 'unit', size: [0.5, 0.5, 0.5] } },
    ]);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /duplicate name "unit_11"/.test(e.message))).toBe(true);
  });
});

describe('radial mode (C40, C41)', () => {
  // @clause C40
  it('a full 360 array of n steps by 360/n and does not duplicate at 360', () => {
    const n = 12;
    const r = single([{ type: 'array', name: 'ring', mode: 'radial', count: n, radius: 1, axis: 'y', child: tooth() }]);
    expect(r.ok).toBe(true);
    expect(meshNames(r.root).length).toBe(n);
    // copy i sits at angle i*30° around +y, on a radius-1 circle from +x
    for (let i = 0; i < n; i++) {
      const expected = applyMatrix(rotationXYZ([0, (i * 360) / n, 0]), [1, 0, 0]);
      expect(close(worldOf(r.root, `tooth_${i}`), expected), `tooth_${i}`).toBe(true);
    }
    // 0 and last are NOT coincident (no 0/360 overlap)
    expect(close(worldOf(r.root, 'tooth_0'), worldOf(r.root, 'tooth_11'))).toBe(false);
  });

  // @clause C40
  it('a partial span places copies at both ends: 90° over 3 copies → 0, 45, 90', () => {
    const r = single([{ type: 'array', name: 'ring', mode: 'radial', count: 3, radius: 1, axis: 'y', angle: 90, child: tooth() }]);
    for (const [i, deg] of [[0, 0], [1, 45], [2, 90]]) {
      const expected = applyMatrix(rotationXYZ([0, deg, 0]), [1, 0, 0]);
      expect(close(worldOf(r.root, `tooth_${i}`), expected), `tooth_${i}`).toBe(true);
    }
  });

  // @clause C41
  it('orient true rotates each copy to face outward; orient false keeps orientation', () => {
    const oriented = single([{ type: 'array', name: 'ring', mode: 'radial', count: 4, radius: 2, axis: 'y', child: tooth() }]);
    // copy at 90°: a local +x direction should have rotated to -z (outward-tangent frame)
    const node90 = findNode(oriented.root, 'tooth_1').parentWrapperRotate ?? null;
    // check via the wrapper: the copy node carrying rotate should be [0,90,0]
    const wrappers = collect(oriented.root).filter((n) => n.kind === 'group' && n.name === undefined);
    const rots = wrappers.map((w) => w.rotate[1]).sort((a, b) => a - b);
    expect(rots).toEqual([0, 90, 180, 270]);

    const flat = single([{ type: 'array', name: 'ring', mode: 'radial', count: 4, radius: 2, axis: 'y', orient: false, child: tooth() }]);
    const flatWrappers = collect(flat.root).filter((n) => n.kind === 'group' && n.name === undefined);
    expect(flatWrappers.every((w) => w.rotate.every((v) => v === 0))).toBe(true);
    // but positions still differ (they are placed around the circle)
    expect(close(worldOf(flat.root, 'tooth_0'), worldOf(flat.root, 'tooth_2'))).toBe(false);
  });

  it('respects the axis: axis x revolves in the yz-plane, axis z in the xy-plane', () => {
    const rx = single([{ type: 'array', name: 'ring', mode: 'radial', count: 4, radius: 1, axis: 'x', child: tooth() }]);
    // all copies have x=0 (they revolve around the x-axis in the yz-plane)
    for (let i = 0; i < 4; i++) expect(worldOf(rx.root, `tooth_${i}`)[0]).toBeCloseTo(0, 12);
    // and they actually spread over y and z (not all at one point)
    expect(worldOf(rx.root, 'tooth_0')[1]).toBeCloseTo(1, 12);
    expect(close(worldOf(rx.root, 'tooth_0'), worldOf(rx.root, 'tooth_1'))).toBe(false);

    const rz = single([{ type: 'array', name: 'ring', mode: 'radial', count: 4, radius: 1, axis: 'z', child: tooth() }]);
    // axis z: copies stay at z=0, spread over x/y
    for (let i = 0; i < 4; i++) expect(worldOf(rz.root, `tooth_${i}`)[2]).toBeCloseTo(0, 12);
    expect(worldOf(rz.root, 'tooth_0')[0]).toBeCloseTo(1, 12);
    expect(worldOf(rz.root, 'tooth_1')[1]).toBeCloseTo(1, 9); // quarter turn about z
  });

  // @clause C40 — a single-copy partial span must not divide by (n-1)=0
  it('a partial-span radial with count 1 places one copy at angle 0 (no divide-by-zero)', () => {
    const r = single([{ type: 'array', name: 'ring', mode: 'radial', count: 1, radius: 2, axis: 'y', angle: 90, child: tooth() }]);
    expect(r.ok).toBe(true);
    const p = worldOf(r.root, 'tooth_0');
    expect(p.every(Number.isFinite)).toBe(true);
    expect(close(p, [2, 0, 0])).toBe(true); // radius along +x at angle 0
  });

  // @clause C41 — pin the exact per-copy outward rotation, both defaults
  it('orient rotates copy i by exactly its angle about the axis', () => {
    const r = single([{ type: 'array', name: 'ring', mode: 'radial', count: 4, radius: 2, axis: 'y', child: tooth() }]);
    const wrappers = collect(r.root).filter((n) => n.kind === 'group' && n.name === undefined);
    // copy i wrapper carries rotate [0, i*90, 0]; match each to its index by position angle
    const byY = wrappers.map((w) => w.rotate).sort((a, b) => a[1] - b[1]);
    expect(byY).toEqual([[0, 0, 0], [0, 90, 0], [0, 180, 0], [0, 270, 0]]);
  });
});

describe('array transform above copies (C45)', () => {
  // @clause C45
  it('the array carries its own translate/rotate/scale, applied above all copies', () => {
    const r = single([{
      type: 'array', name: 'row', mode: 'linear', count: 3, offset: [1, 0, 0],
      translate: [0, 10, 0], child: tooth(),
    }]);
    // every copy lifted by the array's translate
    for (let i = 0; i < 3; i++) {
      const p = worldOf(r.root, `tooth_${i}`);
      expect(p[1]).toBeCloseTo(10, 12);
      expect(p[0]).toBeCloseTo(i, 12);
    }
  });

  it('a child transform composes under the copy placement', () => {
    const r = single([{
      type: 'array', name: 'row', mode: 'linear', count: 2, offset: [5, 0, 0],
      child: tooth({ translate: [0, 1, 0] }),
    }]);
    expect(close(worldOf(r.root, 'tooth_0'), [0, 1, 0])).toBe(true);
    expect(close(worldOf(r.root, 'tooth_1'), [5, 1, 0])).toBe(true);
  });
});

describe('composition and nesting (C44)', () => {
  // @clause C44
  it('array of a group repeats the whole group; every descendant is suffixed', () => {
    const r = single([{
      type: 'array', name: 'combos', mode: 'linear', count: 3, offset: [10, 0, 0],
      child: { type: 'group', name: 'pair', children: [tooth({ name: 'a' }), tooth({ name: 'b', translate: [1, 0, 0] })] },
    }]);
    expect(r.ok).toBe(true);
    const names = meshNames(r.root).sort();
    expect(names).toEqual(['a_0', 'a_1', 'a_2', 'b_0', 'b_1', 'b_2']);
    expect(close(worldOf(r.root, 'b_2'), [21, 0, 0])).toBe(true); // 2*10 + child +1
  });

  // @clause C44
  it('nested arrays suffix twice and expand to the product', () => {
    const r = single([{
      type: 'array', name: 'outer', mode: 'linear', count: 2, offset: [10, 0, 0],
      child: { type: 'array', name: 'inner', mode: 'linear', count: 3, offset: [1, 0, 0], child: tooth() },
    }]);
    expect(r.ok).toBe(true);
    expect(meshNames(r.root).length).toBe(6);
    // outer copy 1, inner copy 2: base 10 + 2 = 12
    expect(close(worldOf(r.root, 'tooth_2_1'), [12, 0, 0])).toBe(true);
  });

  // @clause C44
  it('array of a ref instances the sub-model per copy with parent-scoped params', () => {
    const r = composeScene('/m/main.json', reader({
      '/m/main.json': JSON.stringify({
        blueprint: 1, name: 'main', params: { len: 2 },
        parts: [{
          type: 'array', name: 'stack', mode: 'linear', count: 3, offset: [0, 3, 0],
          child: { type: 'ref', name: 'unit', file: 'unit.json', params: { h: 'len' } },
        }],
      }),
      '/m/unit.json': JSON.stringify({
        blueprint: 1, name: 'unit', params: { h: 1 },
        parts: [{ type: 'cylinder', name: 'post', radius: 0.2, height: 'h' }],
      }),
    }));
    expect(r.ok).toBe(true);
    // 3 posts, each named post suffixed by the copy index
    expect(meshNames(r.root).sort()).toEqual(['post_0', 'post_1', 'post_2']);
  });

  // @clause C44
  it('cycle detection still fires when the cycle is under an array', () => {
    const r = composeScene('/m/a.json', reader({
      '/m/a.json': JSON.stringify({
        blueprint: 1, name: 'a',
        parts: [{ type: 'array', name: 'arr', mode: 'linear', count: 2, offset: [1, 0, 0], child: { type: 'ref', name: 'rb', file: 'b.json' } }],
      }),
      '/m/b.json': JSON.stringify({ blueprint: 1, name: 'b', parts: [{ type: 'ref', name: 'ra', file: 'a.json' }] }),
    }));
    expect(r.ok).toBe(false);
    expect(r.errors[0].message).toMatch(/reference cycle/);
  });
});

describe('golden master (C1 for arrays)', () => {
  // @clause C1
  it('the gear fixture (radial arrays + params) prints byte-identically to its golden', () => {
    const result = composeScene(join(here, 'fixtures', 'gear', 'gear.blueprint.json'), diskReader);
    expect(result.ok).toBe(true);
    const a = buildGltf(result.root);
    const b = buildGltf(result.root);
    expect(a.json).toBe(b.json); // determinism
    expect(a.json).toBe(readFileSync(join(here, 'goldens', 'gear.gltf'), 'utf8'));
  });
});

describe('v0.2.0 compatibility (C50)', () => {
  // @clause C50 — a blueprint using no array modifiers prints identically to
  // its pre-v0.3.0 output. The committed goldens were generated before arrays
  // existed; re-printing them now must still match byte-for-byte.
  it('the showcase and badge fixtures (no arrays) match their pre-array goldens', () => {
    const showcase = composeScene(join(here, 'fixtures', 'showcase', 'showcase.blueprint.json'), diskReader);
    expect(showcase.ok).toBe(true);
    expect(buildGltf(showcase.root).json).toBe(readFileSync(join(here, 'goldens', 'showcase.gltf'), 'utf8'));

    const padding = composeScene(join(here, 'fixtures', 'padding', 'padding.blueprint.json'), diskReader);
    expect(padding.ok).toBe(true);
    expect(buildGltf(padding.root).json).toBe(readFileSync(join(here, 'goldens', 'padding.gltf'), 'utf8'));
  });
});

describe('v0.4.0 compatibility (C79)', () => {
  // @clause C79 — a blueprint using no boolean parts prints byte-identically to
  // its v0.4.0 output. The modeling fixture exercises the v0.4 features (mirror,
  // deformers, new primitives) and no CSG; its golden predates CSG, so adding
  // the boolean path must not shift a single byte.
  it('the modeling fixture (mirror + deform + primitives, no CSG) matches its pre-CSG golden', () => {
    const modeling = composeScene(join(here, 'fixtures', 'modeling', 'modeling.blueprint.json'), diskReader);
    expect(modeling.ok).toBe(true);
    expect(buildGltf(modeling.root).json).toBe(readFileSync(join(here, 'goldens', 'modeling.gltf'), 'utf8'));
  });
});

describe('mirror modifier (C51–C53, C63)', () => {
  const cone = (over = {}) => ({ type: 'cone', name: 'spike', radius: 0.3, height: 1, ...over });

  // @clause C51
  it('keeps the original and adds a reflection across the named axis', () => {
    const r = single([{ type: 'mirror', name: 'sym', axis: 'x', child: cone({ translate: [2, 0, 0] }) }]);
    expect(r.ok).toBe(true);
    expect(close(worldOf(r.root, 'spike'), [2, 0, 0])).toBe(true);
    expect(close(worldOf(r.root, 'spike_mirror'), [-2, 0, 0])).toBe(true);
  });

  // @clause C51
  it('mirrors across y and z too', () => {
    const ry = single([{ type: 'mirror', name: 'm', axis: 'y', child: cone({ translate: [0, 3, 0] }) }]);
    expect(close(worldOf(ry.root, 'spike_mirror'), [0, -3, 0])).toBe(true);
    const rz = single([{ type: 'mirror', name: 'm', axis: 'z', child: cone({ translate: [0, 0, 4] }) }]);
    expect(close(worldOf(rz.root, 'spike_mirror'), [0, 0, -4])).toBe(true);
  });

  // @clause C52 — the reflected wrapper carries a negative-axis scale, so its
  // world transform has negative determinant (loaders/OBJ flip winding → solid)
  it('the reflected copy has a negative-determinant transform (renders outward, not inside-out)', () => {
    const r = single([{ type: 'mirror', name: 'm', axis: 'x', child: cone({ translate: [2, 0, 0] }) }]);
    // find the nameless wrapper carrying the reflection
    const wrappers = collect(r.root).filter((n) => n.kind === 'group' && n.name === undefined);
    expect(wrappers.length).toBe(1);
    expect(wrappers[0].scale).toEqual([-1, 1, 1]);
  });

  // @clause C53
  it('reflected names are _mirror-suffixed and distinct; a collision is rejected', () => {
    const ok = single([{ type: 'mirror', name: 'm', axis: 'x', child: { type: 'group', name: 'arm', children: [cone(), { type: 'box', name: 'pad', size: [1, 1, 1] }] } }]);
    const names = meshNames(ok.root).sort();
    expect(names).toEqual(['pad', 'pad_mirror', 'spike', 'spike_mirror']);

    // a literal part named spike_mirror collides with the mirror's output
    const bad = single([
      { type: 'box', name: 'spike_mirror', size: [1, 1, 1] },
      { type: 'mirror', name: 'm', axis: 'x', child: cone() },
    ]);
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((e) => /duplicate name "spike_mirror"/.test(e.message))).toBe(true);
  });

  // @clause C62
  it('composes: a mirror may wrap a group, and a deformed part mirrors too', () => {
    const r = single([{
      type: 'mirror', name: 'm', axis: 'x',
      child: { type: 'box', name: 'blade', size: [0.4, 2, 0.2], translate: [1, 0, 0], deform: [{ twist: 45, axis: 'y' }] },
    }]);
    expect(r.ok).toBe(true);
    expect(meshNames(r.root).sort()).toEqual(['blade', 'blade_mirror']);
  });

  // @clause C63
  it('counts as a ×2 toward the expansion budget', () => {
    // a mirror of a 60000-copy array = 120000 > 100000 limit
    const r = single([{
      type: 'mirror', name: 'm', axis: 'x',
      child: { type: 'array', name: 'a', mode: 'linear', count: 60000, offset: [1, 0, 0], child: { type: 'box', name: 'u', size: [1, 1, 1] } },
    }]);
    expect(r.ok).toBe(false);
    expect(r.errors[0].message).toMatch(/exceeding the limit/);
  });

  // @clause C53 — documented limitation: a mirror nested directly in another
  // mirror collides on the flat `_mirror` suffix and is cleanly rejected (not
  // a crash). Multi-axis symmetry is done by mirroring once + wrapping/naming.
  it('a mirror nested in a mirror is a clean rejection (flat _mirror suffix limitation)', () => {
    const r = single([{
      type: 'mirror', name: 'mx', axis: 'x',
      child: { type: 'mirror', name: 'my', axis: 'y', child: { type: 'box', name: 'corner', size: [1, 1, 1], translate: [1, 1, 0] } },
    }]);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /duplicate name "corner_mirror"/.test(e.message))).toBe(true);
  });

  // @clause C61
  it('rejects a missing child and an unknown axis', () => {
    expect(single([{ type: 'mirror', name: 'm', axis: 'x' }]).errors.some((e) => e.path === 'parts[0].child')).toBe(true);
    expect(single([{ type: 'mirror', name: 'm', axis: 'w', child: cone() }]).errors.some((e) => e.path === 'parts[0].axis')).toBe(true);
    expect(single([{ type: 'mirror', name: 'm', child: cone() }]).errors.some((e) => e.path === 'parts[0].axis')).toBe(true);
  });
});

describe('deep-clone independence', () => {
  it('copies do not share mutable node objects with each other', () => {
    const r = single([{ type: 'array', name: 'row', mode: 'linear', count: 3, offset: [1, 0, 0], child: tooth() }]);
    const nodes = collect(r.root).filter((n) => /^tooth_\d+$/.test(n.name ?? ''));
    expect(nodes.length).toBe(3);
    // mutate one copy's transform array; siblings must be unaffected
    nodes[0].translate[0] = 999;
    expect(nodes[1].translate[0]).not.toBe(999);
    expect(nodes[2].translate).not.toBe(nodes[0].translate);
  });
});

describe('duplicate names from expansion (C42, C6)', () => {
  // @clause C42
  it('two sibling arrays with the same child name collide and are rejected', () => {
    const r = single([
      { type: 'array', name: 'a1', mode: 'linear', count: 2, offset: [1, 0, 0], child: tooth() },
      { type: 'array', name: 'a2', mode: 'linear', count: 2, offset: [0, 1, 0], child: tooth() },
    ]);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /duplicate name "tooth_0"/.test(e.message))).toBe(true);
  });

  // @clause C6
  it('an array child name colliding with a literal part is rejected', () => {
    const r = single([
      { type: 'box', name: 'tooth_0', size: [1, 1, 1] },
      { type: 'array', name: 'a', mode: 'linear', count: 2, offset: [1, 0, 0], child: tooth() },
    ]);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => /duplicate name "tooth_0"/.test(e.message))).toBe(true);
  });

  it('the same array child name in different sub-model files does not collide', () => {
    const r = composeScene('/m/main.json', reader({
      '/m/main.json': JSON.stringify({
        blueprint: 1, name: 'main',
        parts: [
          { type: 'array', name: 'a', mode: 'linear', count: 2, offset: [1, 0, 0], child: { type: 'box', name: 'unit', size: [1, 1, 1] } },
          { type: 'ref', name: 'sub', file: 'sub.json' },
        ],
      }),
      '/m/sub.json': JSON.stringify({
        blueprint: 1, name: 'sub',
        parts: [{ type: 'array', name: 'a', mode: 'linear', count: 2, offset: [1, 0, 0], child: { type: 'box', name: 'unit', size: [1, 1, 1] } }],
      }),
    }));
    expect(r.ok).toBe(true);
  });
});

describe('invalid arrays are rejections (C43)', () => {
  const cases = [
    ['count 0', { type: 'array', name: 'a', mode: 'linear', count: 0, offset: [1, 0, 0], child: tooth() }, 'parts[0].count'],
    ['count 2.5', { type: 'array', name: 'a', mode: 'linear', count: 2.5, offset: [1, 0, 0], child: tooth() }, 'parts[0].count'],
    ['negative count', { type: 'array', name: 'a', mode: 'linear', count: -3, offset: [1, 0, 0], child: tooth() }, 'parts[0].count'],
    ['grid count 0', { type: 'array', name: 'a', mode: 'grid', counts: [2, 0, 1], spacing: [1, 1, 1], child: tooth() }, 'parts[0].counts[1]'],
    ['radial radius 0', { type: 'array', name: 'a', mode: 'radial', count: 3, radius: 0, child: tooth() }, 'parts[0].radius'],
    ['unknown mode', { type: 'array', name: 'a', mode: 'spiral', count: 3, child: tooth() }, 'parts[0].mode'],
    ['missing child', { type: 'array', name: 'a', mode: 'linear', count: 3, offset: [1, 0, 0] }, 'parts[0].child'],
    ['missing offset', { type: 'array', name: 'a', mode: 'linear', count: 3, child: tooth() }, 'parts[0].offset'],
    ['bad axis', { type: 'array', name: 'a', mode: 'radial', count: 3, radius: 1, axis: 'w', child: tooth() }, 'parts[0].axis'],
    ['non-bool orient', { type: 'array', name: 'a', mode: 'radial', count: 3, radius: 1, orient: 'yes', child: tooth() }, 'parts[0].orient'],
  ];
  for (const [label, part, path] of cases) {
    // @clause C43
    it(`rejects ${label} at ${path}`, () => {
      const r = single([part]);
      expect(r.ok).toBe(false);
      expect(r.errors.some((e) => e.path === path), `expected error at ${path}, got ${JSON.stringify(r.errors)}`).toBe(true);
    });
  }

  it('an invalid child inside an array is rejected at the child path', () => {
    const r = single([{ type: 'array', name: 'a', mode: 'linear', count: 2, offset: [1, 0, 0], child: { type: 'box', name: 'b', size: [1, 0, 1] } }]);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.path === 'parts[0].child.size[1]')).toBe(true);
  });

  // @clause C32 (params meet arrays: a param-driven count that evaluates
  // non-integer is rejected like a literal)
  it('a parameter-driven count that evaluates to a non-integer is rejected', () => {
    const r = composeScene('/m/m.json', reader({
      '/m/m.json': JSON.stringify({
        blueprint: 1, name: 'm', params: { n: 5 },
        parts: [{ type: 'array', name: 'a', mode: 'linear', count: 'n / 2', offset: [1, 0, 0], child: tooth() }],
      }),
    }));
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.path === 'parts[0].count')).toBe(true);
  });
});

// A too-large expansion must be a clean rejection, not an OOM crash (C2):
// arrays multiply through nesting, so a tiny blueprint could otherwise ask
// for billions of copies. The guard runs before any copy or name is built.
describe('expansion budget (C2 — reject, do not OOM)', () => {
  // @clause C2
  it('a huge grid product is rejected without building anything', () => {
    const r = single([{ type: 'array', name: 'g', mode: 'grid', counts: [1000, 1000, 1000], spacing: [1, 1, 1], child: tooth() }]);
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0]');
    expect(r.errors[0].message).toMatch(/exceeding the limit|expands to 1000000000 copies/);
  });

  // @clause C2
  it('nested arrays multiply, and the product is what is bounded', () => {
    const nest = (depth) => {
      let child = { type: 'box', name: 'leaf', size: [1, 1, 1] };
      for (let d = 0; d < depth; d++) {
        child = { type: 'array', name: `a${d}`, mode: 'linear', count: 200, offset: [1, 0, 0], child };
      }
      return child;
    };
    const r = single([nest(3)]); // 200^3 = 8,000,000 > limit
    expect(r.ok).toBe(false);
    expect(r.errors[0].message).toMatch(/exceeding the limit/);
  });

  it('a single count just over the limit is rejected; a large-but-legal one is accepted', () => {
    const over = single([{ type: 'array', name: 'a', mode: 'linear', count: 100001, offset: [1, 0, 0], child: tooth() }]);
    expect(over.ok).toBe(false);
    expect(over.errors[0].message).toMatch(/exceeding the limit/);

    // 50×50 = 2500 copies — comfortably legal, actually builds
    const ok = single([{ type: 'array', name: 'a', mode: 'grid', counts: [50, 50, 1], spacing: [1, 1, 1], child: tooth() }]);
    expect(ok.ok).toBe(true);
    expect(meshNames(ok.root).length).toBe(2500);
  });

  // @clause C2 — the limit is inclusive: exactly MAX is allowed, one more rejects
  it('the boundary is exact: 100000 copies is accepted, 100001 is rejected', () => {
    const atLimit = single([{ type: 'array', name: 'a', mode: 'linear', count: 100000, offset: [1, 0, 0], child: { type: 'box', name: 'x', size: [1, 1, 1] } }]);
    expect(atLimit.ok).toBe(true);
    expect(meshNames(atLimit.root).length).toBe(100000);
    const overLimit = single([{ type: 'array', name: 'a', mode: 'linear', count: 100001, offset: [1, 0, 0], child: { type: 'box', name: 'x', size: [1, 1, 1] } }]);
    expect(overLimit.ok).toBe(false);
  });

  // @clause C2 — the budget must descend through groups, not only arrays
  it('an over-budget array wrapped in a group is still rejected', () => {
    const r = single([{
      type: 'group', name: 'wrap',
      children: [{ type: 'array', name: 'g', mode: 'grid', counts: [1000, 1000, 1000], spacing: [1, 1, 1], child: tooth() }],
    }]);
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0].children[0]');
    expect(r.errors[0].message).toMatch(/exceeding the limit/);
  });

  it('two sibling arrays under the limit individually are each fine (budget is per-path, not summed)', () => {
    const r = single([
      { type: 'array', name: 'a', mode: 'linear', count: 60000, offset: [1, 0, 0], child: { type: 'box', name: 'x', size: [1, 1, 1] } },
      { type: 'array', name: 'b', mode: 'linear', count: 60000, offset: [0, 1, 0], child: { type: 'box', name: 'y', size: [1, 1, 1] } },
    ]);
    expect(r.ok).toBe(true); // each 60k < 100k limit; they don't compound (siblings, not nested)
  });
});
