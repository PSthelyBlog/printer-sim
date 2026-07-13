// Oracles for scripts/lib/compose.mjs — assembly semantics over an
// in-memory file map: duplicate names (C6), instancing (C8), cycles (C9),
// missing files (C10). World transforms of instanced parts are recomputed
// independently with matrix composition.

import { describe, it, expect } from 'vitest';
import { composeScene } from '../scripts/lib/compose.mjs';
import { trsMatrix, multiply, applyMatrix } from '../scripts/lib/transform.mjs';

const bp = (name, parts) => JSON.stringify({ blueprint: 1, name, parts });
const box = (name, over = {}) => ({ type: 'box', name, size: [1, 1, 1], ...over });

function reader(files) {
  return (absPath) => files[absPath] ?? null;
}

function findNode(node, name) {
  if (node.name === name) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, name);
    if (hit) return hit;
  }
  return null;
}

function collect(node, out = []) {
  out.push(node);
  for (const child of node.children ?? []) collect(child, out);
  return out;
}

describe('single-file composition', () => {
  it('builds a root group named after the blueprint with one node per part (C7 naming source)', () => {
    const result = composeScene('/m/model.json', reader({
      '/m/model.json': bp('robot', [box('body'), { type: 'group', name: 'arm', children: [box('hand')] }]),
    }));
    expect(result.ok).toBe(true);
    expect(result.root.name).toBe('robot');
    expect(findNode(result.root, 'body').kind).toBe('mesh');
    expect(findNode(result.root, 'arm').kind).toBe('group');
    expect(findNode(result.root, 'hand').kind).toBe('mesh');
  });

  it('applies transform defaults: identity translate/rotate/scale', () => {
    const { root } = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [box('b')]) }));
    const node = findNode(root, 'b');
    expect(node.translate).toEqual([0, 0, 0]);
    expect(node.rotate).toEqual([0, 0, 0]);
    expect(node.scale).toEqual([1, 1, 1]);
  });

  it('rejects invalid JSON with the file named', () => {
    const result = composeScene('/m/m.json', reader({ '/m/m.json': '{ not json' }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].file).toBe('/m/m.json');
    expect(result.errors[0].message).toMatch(/invalid JSON/);
  });

  it('rejects a missing entry blueprint at path $ naming the file', () => {
    const result = composeScene('/m/nope.json', reader({}));
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toEqual({ file: '/m/nope.json', path: '$', message: 'blueprint file not found' });
  });

  // @clause C3
  it('validation errors pass through with the offending file attached', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': bp('m', [{ type: 'box', name: 'b', size: [1, -1, 1] }]),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].file).toBe('/m/m.json');
    expect(result.errors[0].path).toBe('parts[0].size[1]');
    expect(result.errors[0].message).toMatch(/greater than 0/);
  });

  it('a sub-model with an invalid blueprint is rejected naming the sub-model file', () => {
    const result = composeScene('/m/main.json', reader({
      '/m/main.json': bp('main', [{ type: 'ref', name: 'r', file: 'sub.json' }]),
      '/m/sub.json': bp('sub', [{ type: 'sphere', name: 's', radius: 0 }]),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].file).toBe('/m/sub.json');
    expect(result.errors[0].path).toBe('parts[0].radius');
  });
});

describe('duplicate part names are rejected (C6)', () => {
  // @clause C6
  it('two parts named "wheel" in one blueprint: rejection naming "wheel" and its path', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': bp('cart', [box('wheel'), box('wheel')]),
    }));
    expect(result.ok).toBe(false);
    const err = result.errors.find((e) => e.message.includes('"wheel"'));
    expect(err).toBeDefined();
    expect(err.path).toBe('parts[1].name');
    expect(err.message).toMatch(/duplicate part name/);
  });

  // @clause C6
  it('duplicates hidden inside groups are still caught (per-blueprint scope)', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': bp('m', [box('a'), { type: 'group', name: 'g', children: [box('a')] }]),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].path).toBe('parts[1].children[0].name');
  });

  it('the same names in different blueprint files do not collide', () => {
    const result = composeScene('/m/main.json', reader({
      '/m/main.json': bp('main', [box('core'), { type: 'ref', name: 'sub', file: 'part.json' }]),
      '/m/part.json': bp('part', [box('core')]),
    }));
    expect(result.ok).toBe(true);
  });
});

describe('sub-model instancing (C8)', () => {
  // @clause C8
  it('referencing the same file twice yields two separate instances at their own transforms', () => {
    const result = composeScene('/m/cart.json', reader({
      '/m/cart.json': bp('cart', [
        { type: 'ref', name: 'wheel_left', file: 'wheel.json', translate: [-1, 0, 0] },
        { type: 'ref', name: 'wheel_right', file: 'wheel.json', translate: [1, 0, 0], rotate: [0, 180, 0] },
      ]),
      '/m/wheel.json': bp('wheel', [{ type: 'cylinder', name: 'tire', radius: 0.5, height: 0.2 }]),
    }));
    expect(result.ok).toBe(true);
    const left = findNode(result.root, 'wheel_left');
    const right = findNode(result.root, 'wheel_right');
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    // each instance carries its own full copy of the wheel scene
    expect(findNode(left, 'tire')).not.toBeNull();
    expect(findNode(right, 'tire')).not.toBeNull();
    expect(findNode(left, 'tire')).not.toBe(findNode(right, 'tire'));
    expect(left.translate).toEqual([-1, 0, 0]);
    expect(right.rotate).toEqual([0, 180, 0]);
  });

  // @clause C8
  it('world transforms of nested instances equal independent matrix composition', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [{ type: 'ref', name: 'r1', file: 'b.json', translate: [10, 0, 0], rotate: [0, 0, 90] }]),
      '/m/b.json': bp('b', [box('leaf', { translate: [1, 2, 3], rotate: [45, 0, 0], scale: [2, 2, 2] })]),
    }));
    expect(result.ok).toBe(true);
    // walk down accumulating matrices exactly as a scene graph would
    let world = trsMatrix({});
    let node = result.root;
    const pathDown = ['a', 'r1', 'b', 'leaf'];
    for (const name of pathDown) {
      node = name === node.name ? node : node.children.find((c) => c.name === name);
      world = multiply(world, trsMatrix(node));
    }
    // independent recomputation: T(10,0,0)·Rz(90) then T(1,2,3)·Rx(45)·S(2)
    const expected = multiply(
      trsMatrix({ translate: [10, 0, 0], rotate: [0, 0, 90] }),
      trsMatrix({ translate: [1, 2, 3], rotate: [45, 0, 0], scale: [2, 2, 2] }),
    );
    const p = [0.5, -0.25, 1];
    const got = applyMatrix(world, p);
    const want = applyMatrix(expected, p);
    for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(want[i], 10);
  });

  it('refs resolve relative to the file that references them', () => {
    const result = composeScene('/proj/models/car.json', reader({
      '/proj/models/car.json': bp('car', [{ type: 'ref', name: 'w', file: '../shared/wheel.json' }]),
      '/proj/shared/wheel.json': bp('wheel', [box('rim')]),
    }));
    expect(result.ok).toBe(true);
    expect(findNode(result.root, 'rim')).not.toBeNull();
  });
});

describe('reference cycles are rejected with the chain named (C9)', () => {
  // @clause C9
  it('direct cycle A -> B -> A', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [{ type: 'ref', name: 'rb', file: 'b.json' }]),
      '/m/b.json': bp('b', [{ type: 'ref', name: 'ra', file: 'a.json' }]),
    }));
    expect(result.ok).toBe(false);
    const err = result.errors[0];
    expect(err.message).toMatch(/reference cycle/);
    expect(err.message).toContain('/m/a.json -> /m/b.json -> /m/a.json');
    expect(err.file).toBe('/m/b.json');
    expect(err.path).toBe('parts[0].file');
  });

  // @clause C9
  it('a cycle entered mid-chain lists exactly the looping files, not the entry', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [{ type: 'ref', name: 'rb', file: 'b.json' }]),
      '/m/b.json': bp('b', [{ type: 'ref', name: 'rc', file: 'c.json' }]),
      '/m/c.json': bp('c', [{ type: 'ref', name: 'rb2', file: 'b.json' }]),
    }));
    expect(result.ok).toBe(false);
    // the chain starts at the first file of the loop (b), not at the entry (a)
    expect(result.errors[0].message).toBe('reference cycle: /m/b.json -> /m/c.json -> /m/b.json');
  });

  // @clause C9
  it('self-reference A -> A', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [{ type: 'ref', name: 'me', file: 'a.json' }]),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].message).toContain('/m/a.json -> /m/a.json');
  });

  it('diamond reuse is NOT a cycle: A refs B and C, both ref D', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [
        { type: 'ref', name: 'rb', file: 'b.json' },
        { type: 'ref', name: 'rc', file: 'c.json' },
      ]),
      '/m/b.json': bp('b', [{ type: 'ref', name: 'rd', file: 'd.json' }]),
      '/m/c.json': bp('c', [{ type: 'ref', name: 'rd', file: 'd.json' }]),
      '/m/d.json': bp('d', [box('leaf')]),
    }));
    expect(result.ok).toBe(true);
    expect(collect(result.root).filter((n) => n.name === 'leaf').length).toBe(2);
  });
});

describe('missing sub-model files are rejected naming both sides (C10)', () => {
  // @clause C10
  it('names the referencing blueprint and the missing path', () => {
    const result = composeScene('/m/main.json', reader({
      '/m/main.json': bp('main', [{ type: 'ref', name: 'ghost', file: 'missing.json' }]),
    }));
    expect(result.ok).toBe(false);
    const err = result.errors[0];
    expect(err.file).toBe('/m/main.json');
    expect(err.path).toBe('parts[0].file');
    expect(err.message).toContain('/m/missing.json');
    expect(err.message).toMatch(/not found/);
  });
});

describe('parameters through composition (C30–C35)', () => {
  // @clause C34
  it('two refs to one file with different params produce different geometry', () => {
    const result = composeScene('/m/cart.json', reader({
      '/m/cart.json': bp('cart', [
        { type: 'ref', name: 'small', file: 'rod.json', params: { len: 1 } },
        { type: 'ref', name: 'big', file: 'rod.json', params: { len: 4 } },
        { type: 'ref', name: 'default', file: 'rod.json' },
      ]),
      '/m/rod.json': JSON.stringify({
        blueprint: 1, name: 'rod', params: { len: 2 },
        parts: [{ type: 'cylinder', name: 'shaft', radius: 0.1, height: 'len' }],
      }),
    }));
    expect(result.ok).toBe(true);
    const heightOf = (instance) => findNode(findNode(result.root, instance), 'shaft').part.height;
    expect(heightOf('small')).toBe(1);
    expect(heightOf('big')).toBe(4);
    expect(heightOf('default')).toBe(2); // untouched default
  });

  // @clause C34
  it('ref params evaluate in the parent scope before flowing down', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': JSON.stringify({
        blueprint: 1, name: 'a', params: { s: 3 },
        parts: [{ type: 'ref', name: 'r', file: 'b.json', params: { len: 's * 2' } }],
      }),
      '/m/b.json': JSON.stringify({
        blueprint: 1, name: 'b', params: { len: 1 },
        parts: [{ type: 'cylinder', name: 'shaft', radius: 0.1, height: 'len' }],
      }),
    }));
    expect(result.ok).toBe(true);
    expect(findNode(result.root, 'shaft').part.height).toBe(6);
  });

  // @clause C34
  it('passing a param the sub-blueprint does not declare is a rejection at the ref path', () => {
    const result = composeScene('/m/a.json', reader({
      '/m/a.json': bp('a', [{ type: 'ref', name: 'r', file: 'b.json', params: { girth: 2 } }]),
      '/m/b.json': JSON.stringify({
        blueprint: 1, name: 'b', params: { len: 1 },
        parts: [{ type: 'cylinder', name: 's', radius: 0.1, height: 'len' }],
      }),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].file).toBe('/m/a.json');
    expect(result.errors[0].path).toBe('parts[0].params.girth');
    expect(result.errors[0].message).toMatch(/does not declare parameter "girth"/);
  });

  // @clause C33
  it('entry overrides apply to the entry blueprint; undeclared ones reject', () => {
    const files = {
      '/m/t.json': JSON.stringify({
        blueprint: 1, name: 't', params: { h: 2 },
        parts: [{ type: 'box', name: 'b', size: [1, 'h', 1] }],
      }),
    };
    const ok = composeScene('/m/t.json', reader(files), { h: 7 });
    expect(ok.ok).toBe(true);
    expect(findNode(ok.root, 'b').part.size).toEqual([1, 7, 1]);
    const bad = composeScene('/m/t.json', reader(files), { nope: 1 });
    expect(bad.ok).toBe(false);
    expect(bad.errors[0].message).toMatch(/undeclared parameter "nope"/);
  });

  // @clause C31
  it('expression failures surface with file and field path', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': JSON.stringify({
        blueprint: 1, name: 'm', params: { h: 2 },
        parts: [{ type: 'sphere', name: 's', radius: 'h *' }],
      }),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toEqual({
      file: '/m/m.json', path: 'parts[0].radius', message: expect.stringMatching(/unexpected end/),
    });
  });

  // @clause C35
  it('an expression as a param default is a rejection', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': JSON.stringify({
        blueprint: 1, name: 'm', params: { h: '2 * 2' },
        parts: [{ type: 'box', name: 'b', size: [1, 1, 1] }],
      }),
    }));
    expect(result.ok).toBe(false);
    expect(result.errors[0].path).toBe('params.h');
    expect(result.errors[0].message).toMatch(/numeric literals/);
  });
});

describe('null fields flow through as absent (C17)', () => {
  // @clause C17
  it('a part with null transform fields composes with defaults', () => {
    const result = composeScene('/m/m.json', reader({
      '/m/m.json': JSON.stringify({
        blueprint: 1, name: 'm', unit: null,
        parts: [{ type: 'box', name: 'b', size: [1, 1, 1], translate: null, material: null }],
      }),
    }));
    expect(result.ok).toBe(true);
    expect(findNode(result.root, 'b').translate).toEqual([0, 0, 0]);
  });
});

// CSG booleans at the compose layer (contract C66, C74, C77, C6).
describe('CSG boolean composition', () => {
  const boolBp = (over = {}) => bp('m', [{
    type: 'subtract', name: 'bracket',
    children: [box('plate', { size: [2, 0.4, 2] }), box('bore')],
    ...over,
  }]);

  // @clause C66
  it('collapses to one mesh node under its own name; operands are swallowed', () => {
    const { ok, root } = composeScene('/m/m.json', reader({ '/m/m.json': boolBp() }));
    expect(ok).toBe(true);
    const nodes = collect(root);
    const bracket = nodes.find((n) => n.name === 'bracket');
    expect(bracket.kind).toBe('mesh');
    expect(bracket.part.type).toBe('subtract');
    expect(bracket.part.operands.length).toBe(2);
    expect(nodes.some((n) => n.name === 'plate')).toBe(false);
    expect(nodes.some((n) => n.name === 'bore')).toBe(false);
  });

  // @clause C74
  it('material resolves own -> first operand -> default (undefined)', () => {
    const own = composeScene('/m/m.json', reader({ '/m/m.json': boolBp({ material: { color: '#112233' } }) }));
    expect(findNode(own.root, 'bracket').part.material).toEqual({ color: '#112233' });

    const inherit = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'union', name: 'u', children: [box('a', { material: { color: '#aabbcc' } }), box('b')],
    }]) }));
    expect(findNode(inherit.root, 'u').part.material).toEqual({ color: '#aabbcc' });

    const none = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'union', name: 'u', children: [box('a'), box('b')],
    }]) }));
    expect(findNode(none.root, 'u').part.material).toBeUndefined();
  });

  // @clause C74 — the first declared material deep in operand 0 is used
  it('inherits the first declared material inside the first operand subtree', () => {
    const r = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'subtract', name: 's',
      children: [{ type: 'group', name: 'g', children: [box('a'), box('a2', { material: { color: '#00ff00' } })] }, box('t')],
    }]) }));
    expect(findNode(r.root, 's').part.material).toEqual({ color: '#00ff00' });
  });

  // @clause C77 — the expansion budget recurses through a boolean operand
  it('rejects a boolean whose array operand exceeds the copy budget', () => {
    const result = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'union', name: 'u',
      children: [
        { type: 'array', name: 'many', mode: 'linear', count: 200000, offset: [1, 0, 0], child: box('c') },
        box('b'),
      ],
    }]) }));
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /exceed/.test(e.message))).toBe(true);
  });

  // @clause C6/C66 — operand names are still validated for uniqueness
  it('rejects duplicate operand names within a boolean', () => {
    const result = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'intersect', name: 'x', children: [box('dup'), box('dup')],
    }]) }));
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => /duplicate part name "dup"/.test(e.message))).toBe(true);
  });

  // @clause C42/C66 — an array of a boolean names copies by the boolean only
  it('an array of a boolean suffixes only the boolean name; operands stay swallowed', () => {
    const { ok, root } = composeScene('/m/m.json', reader({ '/m/m.json': bp('m', [{
      type: 'array', name: 'row', mode: 'linear', count: 2, offset: [3, 0, 0],
      child: { type: 'subtract', name: 'cell', children: [box('a'), box('b')] },
    }]) }));
    expect(ok).toBe(true);
    const meshNames = collect(root).filter((n) => n.kind === 'mesh').map((n) => n.name);
    expect(meshNames).toContain('cell_0');
    expect(meshNames).toContain('cell_1');
    expect(meshNames.every((n) => n.startsWith('cell'))).toBe(true);
  });
});

// --- v0.6 texture resolution (C86, C87, C89, C90, C92) -----------------------

describe('texture resolution at compose (C86–C92)', () => {
  const bp = (parts, extra = {}) => JSON.stringify({ blueprint: 1, name: 'm', parts, ...extra });
  const memory = (files) => (p) => files[p] ?? null;
  const PNG_BYTES = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('body')]);
  const CHECKER = { pattern: 'checker', size: 8, tiles: 2 };
  const boxWith = (texture, name = 'b') => ({ type: 'box', name, size: [1, 1, 1], material: { texture } });

  // @clause C89
  it('resolves each declared pattern once into the root registry and stamps textureRef', () => {
    const r = composeScene('/m/m.json', memory({ '/m/m.json': bp([boxWith(CHECKER, 'a'), boxWith(CHECKER, 'b'), boxWith({ ...CHECKER, tiles: 4 }, 'c')]) }));
    expect(r.ok).toBe(true);
    const keys = Object.keys(r.root.textures);
    expect(keys).toHaveLength(2); // two distinct declarations, three uses
    const [a, b, c] = r.root.children.map((n) => n.part.material.textureRef);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(r.root.textures[a].mimeType).toBe('image/png');
    expect(r.root.textures[a].bytes.length).toBeGreaterThan(0);
  });

  // @clause C86
  it('embeds a user image file byte-verbatim, resolved relative to the declaring blueprint', () => {
    const r = composeScene(
      '/proj/m.json',
      memory({ '/proj/m.json': bp([boxWith({ image: 'textures/wood.png' })]) }),
      {},
      { readBinary: (p) => (p === '/proj/textures/wood.png' ? PNG_BYTES : null) },
    );
    expect(r.ok).toBe(true);
    const entry = Object.values(r.root.textures)[0];
    expect(entry.bytes.equals(PNG_BYTES)).toBe(true);
    expect(entry.mimeType).toBe('image/png');
  });

  // @clause C87
  it('missing, unrecognized, and over-budget image files are rejections naming the path, producing no scene', () => {
    const make = (readBinary, maxImageFileBytes) => composeScene(
      '/p/m.json', memory({ '/p/m.json': bp([boxWith({ image: 'x.png' })]) }), {},
      { readBinary, ...(maxImageFileBytes !== undefined ? { maxImageFileBytes } : {}) },
    );
    const missing = make(() => null);
    expect(missing.ok).toBe(false);
    expect(missing.errors[0].path).toBe('parts[0].material.texture.image');
    expect(missing.errors[0].message).toContain('/p/x.png');

    const garbage = make(() => Buffer.from('not an image'));
    expect(garbage.ok).toBe(false);
    expect(garbage.errors[0].message).toContain('unrecognized');

    // @clause C92 — boundary at the injected cap
    expect(make(() => PNG_BYTES, PNG_BYTES.length).ok).toBe(true);
    const over = make(() => PNG_BYTES, PNG_BYTES.length - 1);
    expect(over.ok).toBe(false);
    expect(over.errors[0].message).toContain('budget');
  });

  // @clause C92
  it('the generated-size ceiling is injectable end-to-end: accepted at the limit, rejected one past', () => {
    const make = (size, maxTextureSize) => composeScene(
      '/p/m.json', memory({ '/p/m.json': bp([boxWith({ pattern: 'checker', size })]) }), {}, { maxTextureSize },
    );
    expect(make(16, 16).ok).toBe(true);
    const over = make(17, 16);
    expect(over.ok).toBe(false);
    expect(over.errors[0].path).toBe('parts[0].material.texture.size');
    expect(over.errors[0].message).toContain('budget');
  });

  // @clause C90
  it('texture numeric fields accept parameter expressions, and constraints apply to the results (C32)', () => {
    const doc = (tiles) => bp([boxWith({ pattern: 'checker', size: 8, tiles })], { params: { n: 2 } });
    const good = composeScene('/p/m.json', memory({ '/p/m.json': doc('n * 2') }));
    expect(good.ok).toBe(true);
    const key = good.root.children[0].part.material.textureRef;
    expect(key).toContain('"tiles":4'); // the evaluated value, not the expression
    const bad = composeScene('/p/m.json', memory({ '/p/m.json': doc('n - 2') }));
    expect(bad.ok).toBe(false); // tiles 0 rejected exactly like a literal 0
    expect(bad.errors[0].path).toBe('parts[0].material.texture.tiles');
  });

  // @clause C89
  it('one texture across ref instances and array copies stays a single registry entry', () => {
    const files = {
      '/p/m.json': bp([
        { type: 'ref', name: 'r1', file: 'sub.json' },
        { type: 'ref', name: 'r2', file: 'sub.json' },
        { type: 'array', name: 'row', mode: 'linear', count: 3, offset: [2, 0, 0], child: boxWith(CHECKER, 'cell') },
      ]),
      '/p/sub.json': JSON.stringify({ blueprint: 1, name: 'sub', parts: [boxWith(CHECKER, 'inner')] }),
    };
    const r = composeScene('/p/m.json', memory(files));
    expect(r.ok).toBe(true);
    expect(Object.keys(r.root.textures)).toHaveLength(1);
  });
});

// --- code-review fix: C91 through a ref boundary --------------------------------

describe('textures cannot enter a boolean through a ref (C91, review finding)', () => {
  // @clause C91 — validation can't see across files (a ref target validates as
  // its own top-level blueprint), so compose must catch a textured operand on
  // the BUILT subtree; otherwise material promotion would put a textureRef on
  // a CSG mesh that has no UVs — an invalid asset written silently.
  it('a ref operand whose sub-blueprint declares a texture is a rejection naming the operand', () => {
    const files = {
      '/p/main.json': JSON.stringify({
        blueprint: 1, name: 'main',
        parts: [{
          type: 'subtract', name: 'result',
          children: [
            { type: 'ref', name: 'op1', file: 'textured.json' },
            { type: 'box', name: 'cutter', size: [0.5, 0.5, 0.5], translate: [0, 0, 0.5] },
          ],
        }],
      }),
      '/p/textured.json': JSON.stringify({
        blueprint: 1, name: 'textured',
        parts: [{ type: 'box', name: 'a', size: [1, 1, 1], material: { texture: { pattern: 'checker' } } }],
      }),
    };
    const r = composeScene('/p/main.json', (p) => files[p] ?? null);
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0].children[0]');
    expect(r.errors[0].message).toContain('union/subtract/intersect');
    expect(r.errors[0].message).toContain('"a"'); // names the textured part
  });

  // @clause C91
  it('the same ref prints fine OUTSIDE a boolean', () => {
    const files = {
      '/p/main.json': JSON.stringify({
        blueprint: 1, name: 'main',
        parts: [{ type: 'ref', name: 'op1', file: 'textured.json' }],
      }),
      '/p/textured.json': JSON.stringify({
        blueprint: 1, name: 'textured',
        parts: [{ type: 'box', name: 'a', size: [1, 1, 1], material: { texture: { pattern: 'checker' } } }],
      }),
    };
    expect(composeScene('/p/main.json', (p) => files[p] ?? null).ok).toBe(true);
  });
});
