// Oracles for scripts/lib/validate.mjs — every rejection clause of the
// contract that lives at the format layer: C2 (unknown field / wrong type /
// out of range rejected), C3 (JSON path named), C4 (zero-or-negative
// dimensions rejected, never clamped), C17 (null means absent).

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { validateBlueprint, normalize, PART_TYPES } from '../scripts/lib/validate.mjs';

const valid = (parts) => ({ blueprint: 1, name: 'model', parts });
const boxPart = (over = {}) => ({ type: 'box', name: 'b', size: [1, 2, 3], ...over });

function expectError(doc, path, messageRe) {
  const { ok, errors } = validateBlueprint(doc);
  expect(ok).toBe(false);
  const hit = errors.find((e) => e.path === path);
  expect(hit, `expected an error at ${path}; got ${JSON.stringify(errors)}`).toBeDefined();
  if (messageRe) expect(hit.message).toMatch(messageRe);
}

describe('valid blueprints pass', () => {
  it('accepts every part type', () => {
    const doc = valid([
      boxPart(),
      { type: 'sphere', name: 's', radius: 1 },
      { type: 'cylinder', name: 'cy', radius: 1, height: 2 },
      { type: 'cone', name: 'co', radius: 1, height: 2 },
      { type: 'torus', name: 't', radius: 2, tube: 0.5 },
      { type: 'plane', name: 'pl', size: [1, 1] },
      { type: 'polygon', name: 'po', points: [[0, 0], [1, 0], [0, 1]] },
      { type: 'circle', name: 'ci', radius: 1 },
      { type: 'roundedRect', name: 'rr', size: [2, 1], cornerRadius: 0.25 },
      { type: 'group', name: 'g', children: [boxPart({ name: 'inner' })] },
      { type: 'ref', name: 'r', file: 'wheel.blueprint.json' },
    ]);
    const res = validateBlueprint(doc);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
  });

  it('accepts every documented optional field (kills allowed-list drift)', () => {
    const res = validateBlueprint({
      blueprint: 1,
      name: 'full',
      unit: 'meter',
      parts: [
        { type: 'sphere', name: 's', radius: 1, widthSegments: 8, heightSegments: 4 },
        { type: 'cylinder', name: 'cy', radius: 1, height: 2, radialSegments: 12 },
        { type: 'cone', name: 'co', radius: 1, height: 2, radialSegments: 12 },
        { type: 'torus', name: 't', radius: 2, tube: 0.5, radialSegments: 8, tubularSegments: 16 },
        { type: 'polygon', name: 'po', points: [[0, 0], [1, 0], [0, 1]], extrude: 0.5 },
        { type: 'circle', name: 'ci', radius: 1, segments: 12, extrude: 0.2 },
        { type: 'roundedRect', name: 'rr', size: [2, 1], cornerRadius: 0.25, cornerSegments: 4, extrude: 0.1 },
      ],
    });
    expect(res.errors).toEqual([]);
  });

  it('accepts transforms and materials in range', () => {
    const res = validateBlueprint(valid([boxPart({
      translate: [1, -2, 3.5],
      rotate: [0, 45, -90],
      scale: [1, 2, 0.5],
      material: { color: '#4488ff', metalness: 0.5, roughness: 1, opacity: 0.25 },
    })]));
    expect(res.errors).toEqual([]);
  });
});

describe('rejections name the JSON path and constraint (C2, C3)', () => {
  // @clause C2, C3
  it('unknown root field', () => {
    expectError({ ...valid([boxPart()]), extra: 1 }, 'extra', /unknown field/);
  });

  // @clause C2, C3
  it('unknown part field points at parts[i].<field>', () => {
    expectError(valid([boxPart(), boxPart({ name: 'b2', sise: [1, 1, 1] })]), 'parts[1].sise', /unknown field/);
  });

  // @clause C2, C3
  it('unknown part type lists the allowed ones', () => {
    expectError(valid([{ type: 'teapot', name: 'x' }]), 'parts[0].type', new RegExp(PART_TYPES.join(', ')));
  });

  it('wrong version, missing name, empty parts', () => {
    expectError({ blueprint: 2, name: 'm', parts: [boxPart()] }, 'blueprint');
    expectError({ blueprint: 1, name: '', parts: [boxPart()] }, 'name');
    expectError({ blueprint: 1, name: 'm', parts: [] }, 'parts');
  });

  it('non-object blueprints and parts are rejected, not crashed on', () => {
    for (const doc of [null, 42, 'blueprint', [1, 2]]) {
      const { ok, errors } = validateBlueprint(doc);
      expect(ok).toBe(false);
      expect(errors).toEqual([{ path: '$', message: 'blueprint must be a JSON object' }]);
    }
    expectError(valid(['not-a-part']), 'parts[0]', /must be a JSON object/);
    expectError(valid([[]]), 'parts[0]', /must be a JSON object/);
  });

  it('unknown unit is rejected; "meter" is the only unit in v1', () => {
    expectError({ ...valid([boxPart()]), unit: 'feet' }, 'unit', /"meter"/);
    expect(validateBlueprint({ ...valid([boxPart()]), unit: 'meter' }).errors).toEqual([]);
  });

  it('group children must be a non-empty array; ref file must be a non-empty string', () => {
    expectError(valid([{ type: 'group', name: 'g', children: 'nope' }]), 'parts[0].children', /non-empty array/);
    expectError(valid([{ type: 'group', name: 'g', children: [] }]), 'parts[0].children', /non-empty array/);
    expectError(valid([{ type: 'ref', name: 'r', file: '' }]), 'parts[0].file', /non-empty string/);
    expectError(valid([{ type: 'ref', name: 'r' }]), 'parts[0].file');
  });

  it('transform vectors must have exactly 3 finite numbers', () => {
    expectError(valid([boxPart({ translate: [1, 2] })]), 'parts[0].translate', /array of 3 numbers/);
    expectError(valid([boxPart({ rotate: 'north' })]), 'parts[0].rotate', /array of 3 numbers/);
    expectError(valid([boxPart({ size: { w: 1 } })]), 'parts[0].size', /array of 3 numbers/);
  });

  it('nested group children get full paths', () => {
    const doc = valid([{
      type: 'group', name: 'g',
      children: [{ type: 'group', name: 'g2', children: [boxPart({ size: [1, 1, 'x'] })] }],
    }]);
    expectError(doc, 'parts[0].children[0].children[0].size[2]', /finite number greater than 0/);
  });

  it('material constraints: color format and 0..1 ranges, both ends', () => {
    expectError(valid([boxPart({ material: { color: 'red' } })]), 'parts[0].material.color', /hex color/);
    expectError(valid([boxPart({ material: { opacity: 1.5 } })]), 'parts[0].material.opacity', /between 0 and 1/);
    expectError(valid([boxPart({ material: { metalness: -0.1 } })]), 'parts[0].material.metalness', /between 0 and 1/);
    expectError(valid([boxPart({ material: { roughness: -1 } })]), 'parts[0].material.roughness', /between 0 and 1/);
    expectError(valid([boxPart({ material: { shiny: 1 } })]), 'parts[0].material.shiny', /unknown field/);
    expectError(valid([boxPart({ material: 'shiny' })]), 'parts[0].material', /must be an object/);
    // exact boundaries are legal
    expect(validateBlueprint(valid([boxPart({ material: { metalness: 0, roughness: 1, opacity: 0 } })])).errors).toEqual([]);
  });

  it('collects every error, not just the first — each at its own path', () => {
    const { errors } = validateBlueprint(valid([
      boxPart({ size: [0, 1, 1] }),
      { type: 'sphere', name: '' },
    ]));
    const paths = errors.map((e) => e.path);
    expect(paths).toContain('parts[0].size[0]');
    expect(paths).toContain('parts[1].name');
    expect(paths).toContain('parts[1].radius');
  });

  // Property: injecting one unknown key into a valid part is always caught
  // at exactly that part's path.
  it('any unknown key on any part is rejected at its own path', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 }),
        fc.stringMatching(/^[a-z]{3,10}$/),
        (idx, key) => {
          const parts = [boxPart({ name: 'a' }), boxPart({ name: 'b' }), boxPart({ name: 'c' })];
          fc.pre(!['type', 'name', 'translate', 'rotate', 'scale', 'material', 'size'].includes(key));
          parts[idx] = { ...parts[idx], [key]: 1 };
          const { ok, errors } = validateBlueprint(valid(parts));
          expect(ok).toBe(false);
          expect(errors.some((e) => e.path === `parts[${idx}].${key}`)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('dimensions must be > 0 — rejected, never clamped (C4)', () => {
  // @clause C4
  it('zero and negative dimensions are rejected at their exact path', () => {
    expectError(valid([boxPart({ size: [1, 0, 1] })]), 'parts[0].size[1]', /greater than 0/);
    expectError(valid([{ type: 'cylinder', name: 'c', radius: -1, height: 1 }]), 'parts[0].radius', /greater than 0/);
    expectError(valid([{ type: 'sphere', name: 's', radius: 0 }]), 'parts[0].radius', /greater than 0/);
    expectError(valid([boxPart({ scale: [1, 0, 1] })]), 'parts[0].scale[1]', /greater than 0/);
    expectError(valid([{ type: 'circle', name: 'ci', radius: 1, extrude: 0 }]), 'parts[0].extrude', /greater than 0/);
  });

  // @clause C4
  it('any non-positive value in any box size slot is rejected', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 }),
        fc.oneof(fc.constant(0), fc.integer({ min: -1000, max: -1 }).map((v) => v / 10)),
        (slot, bad) => {
          const size = [1, 1, 1];
          size[slot] = bad;
          const { ok, errors } = validateBlueprint(valid([boxPart({ size })]));
          expect(ok).toBe(false);
          expect(errors.some((e) => e.path === `parts[0].size[${slot}]`)).toBe(true);
        },
      ),
      { numRuns: 60 },
    );
  });

  it('non-finite numbers are rejected (NaN, Infinity)', () => {
    expectError(valid([boxPart({ size: [1, Infinity, 1] })]), 'parts[0].size[1]');
    expectError(valid([boxPart({ translate: [NaN, 0, 0] })]), 'parts[0].translate[0]');
  });

  it('segment counts out of range are rejected', () => {
    expectError(valid([{ type: 'sphere', name: 's', radius: 1, widthSegments: 2 }]), 'parts[0].widthSegments', /between 3 and 256/);
    expectError(valid([{ type: 'sphere', name: 's', radius: 1, widthSegments: 2.5 }]), 'parts[0].widthSegments');
  });

  it('roundedRect corner radius larger than half the smaller side is rejected', () => {
    expectError(
      valid([{ type: 'roundedRect', name: 'r', size: [2, 1], cornerRadius: 0.6 }]),
      'parts[0].cornerRadius',
      /half of the smaller side/,
    );
  });

  it('accepts the v0.4 primitives and modifiers', () => {
    const res = validateBlueprint(valid([
      { type: 'capsule', name: 'c', radius: 0.5, height: 1, radialSegments: 16, capSegments: 4 },
      { type: 'tube', name: 't', innerRadius: 0.3, outerRadius: 0.6, height: 1 },
      { type: 'wedge', name: 'w', size: [1, 1, 1] },
      { type: 'prism', name: 'p', sides: 6, radius: 1, height: 2 },
      { type: 'box', name: 'd', size: [1, 1, 1], deform: [{ twist: 90, axis: 'y' }, { taper: 0.5 }] },
      { type: 'mirror', name: 'm', axis: 'x', child: { type: 'box', name: 'inner', size: [1, 1, 1] } },
    ]));
    expect(res.errors).toEqual([]);
  });

  it('rejects degenerate v0.4 primitive dimensions at their paths (C54)', () => {
    expectError(valid([{ type: 'capsule', name: 'c', radius: 0, height: 1 }]), 'parts[0].radius', /greater than 0/);
    expectError(valid([{ type: 'tube', name: 't', innerRadius: 0.6, outerRadius: 0.5, height: 1 }]), 'parts[0].innerRadius', /less than outerRadius/);
    expectError(valid([{ type: 'tube', name: 't', innerRadius: 0.5, outerRadius: 1 }]), 'parts[0].height', /missing/);
    expectError(valid([{ type: 'prism', name: 'p', sides: 2, radius: 1, height: 1 }]), 'parts[0].sides', /greater than or equal to 3/);
    expectError(valid([{ type: 'prism', name: 'p', sides: 5.5, radius: 1, height: 1 }]), 'parts[0].sides', /integer/);
    expectError(valid([{ type: 'wedge', name: 'w', size: [1, 0, 1] }]), 'parts[0].size[1]', /greater than 0/);
  });

  it('deformers are rejected on non-mesh parts (C59)', () => {
    expectError(
      valid([{ type: 'group', name: 'g', deform: [{ twist: 45 }], children: [boxPart()] }]),
      'parts[0].deform',
      /unknown field for type "group"/,
    );
    expectError(
      valid([{ type: 'array', name: 'a', mode: 'linear', count: 2, offset: [1, 0, 0], deform: [{ twist: 45 }], child: boxPart() }]),
      'parts[0].deform',
      /unknown field for type "array"/,
    );
    expectError(
      valid([{ type: 'mirror', name: 'm', axis: 'x', deform: [{ twist: 45 }], child: boxPart() }]),
      'parts[0].deform',
      /unknown field for type "mirror"/,
    );
  });

  it('deformer contents are validated (C61)', () => {
    expectError(valid([boxPart({ deform: 'twist' })]), 'parts[0].deform', /must be an array/);
    expectError(valid([boxPart({ deform: [{ swirl: 45 }] })]), 'parts[0].deform[0]', /exactly one of: twist, taper, bend/);
    expectError(valid([boxPart({ deform: [{ twist: 45, taper: 2 }] })]), 'parts[0].deform[0]', /exactly one/);
    expectError(valid([boxPart({ deform: [{ twist: 'lots' }] })]), 'parts[0].deform[0].twist', /finite number/);
    expectError(valid([boxPart({ deform: [{ twist: 45, axis: 'w' }] })]), 'parts[0].deform[0].axis', /x, y, z/);
    expectError(valid([boxPart({ deform: [{ twist: 45, speed: 3 }] })]), 'parts[0].deform[0].speed', /unknown field/);
  });

  it('material on group or ref parts is rejected, never a silent no-op', () => {
    expectError(
      valid([{ type: 'group', name: 'g', material: { color: '#ff0000' }, children: [boxPart()] }]),
      'parts[0].material',
      /unknown field for type "group"/,
    );
    expectError(
      valid([{ type: 'ref', name: 'r', file: 'w.json', material: { color: '#ff0000' } }]),
      'parts[0].material',
      /unknown field for type "ref"/,
    );
  });

  it('self-intersecting polygons are rejected, not silently mis-printed', () => {
    // edges (5,1)-(2,4) and (6,2)-(0,0) cross at (4.5, 1.5); shoelace area is nonzero
    expectError(
      valid([{ type: 'polygon', name: 'p', points: [[0, 0], [5, 1], [2, 4], [6, 2]] }]),
      'parts[0].points',
      /must be simple: edge \d+ intersects edge \d+/,
    );
    // a spike: the boundary walks out to (2,0) and exactly back over itself
    expectError(
      valid([{ type: 'polygon', name: 'p', points: [[0, 0], [2, 0], [1, 0], [1, 1]] }]),
      'parts[0].points[1]',
      /reverses onto itself/,
    );
    // a pinch: vertex (2,0) lies exactly ON edge 0 mid-span — touching
    // counts as non-simple too
    expectError(
      valid([{ type: 'polygon', name: 'p', points: [[0, 0], [4, 0], [4, 4], [2, 0], [1, 2]] }]),
      'parts[0].points',
      /must be simple: edge 0 intersects edge 2/,
    );
    // concave but simple stays legal (the showcase arrow shape)
    expect(validateBlueprint(valid([
      { type: 'polygon', name: 'arrow', points: [[0, 0.5], [-0.4, -0.3], [0, -0.1], [0.4, -0.3]] },
    ])).errors).toEqual([]);
  });

  it('degenerate polygons are rejected: too few points, repeated points, zero area', () => {
    expectError(valid([{ type: 'polygon', name: 'p', points: [[0, 0], [1, 1]] }]), 'parts[0].points');
    expectError(valid([{ type: 'polygon', name: 'p', points: [[0, 0], [0, 0], [1, 1]] }]), 'parts[0].points[0]', /identical/);
    expectError(valid([{ type: 'polygon', name: 'p', points: [[0, 0], [1, 1], [2, 2]] }]), 'parts[0].points', /non-zero area/);
  });
});

describe('explicit null means absent (C17)', () => {
  // @clause C17
  it('null optional fields validate exactly like omitted ones', () => {
    const withNulls = valid([boxPart({ material: null, translate: null, rotate: null })]);
    const res = validateBlueprint(withNulls);
    expect(res.errors).toEqual([]);
    expect(res.doc.parts[0]).toEqual(boxPart());
  });

  // @clause C17
  it('null required fields are rejected as missing, same as omission', () => {
    const omitted = validateBlueprint(valid([{ type: 'sphere', name: 's' }]));
    const nulled = validateBlueprint(valid([{ type: 'sphere', name: 's', radius: null }]));
    expect(omitted.ok).toBe(false);
    expect(nulled.ok).toBe(false);
    expect(nulled.errors).toEqual(omitted.errors);
  });

  it('normalize strips nulls recursively but keeps array elements', () => {
    expect(normalize({ a: null, b: { c: null, d: 1 }, e: [1, null] })).toEqual({ b: { d: 1 }, e: [1, null] });
  });
});

// CSG booleans at the format layer (contract C65, C72, C74, C76).
describe('CSG boolean validation', () => {
  const boolPart = (type, children, over = {}) => ({ type, name: 'bool', children, ...over });
  const twoBoxes = () => [boxPart({ name: 'a' }), boxPart({ name: 'b' })];

  // @clause C65
  it('a boolean with two or more operands is valid', () => {
    for (const t of ['union', 'subtract', 'intersect']) {
      expect(validateBlueprint(valid([boolPart(t, twoBoxes())])).ok, t).toBe(true);
    }
    expect(validateBlueprint(valid([boolPart('union', [boxPart({ name: 'a' }), boxPart({ name: 'b' }), boxPart({ name: 'c' })])])).ok).toBe(true);
  });

  // @clause C65
  it('fewer than two operands is rejected at .children', () => {
    expectError(valid([boolPart('union', [boxPart({ name: 'a' })])]), 'parts[0].children', /at least 2/);
    expectError(valid([boolPart('subtract', [])]), 'parts[0].children', /at least 2/);
  });

  // @clause C72
  it('a plane operand is rejected as an open surface, naming its path', () => {
    expectError(
      valid([boolPart('subtract', [boxPart({ name: 'a' }), { type: 'plane', name: 'p', size: [1, 1] }])]),
      'parts[0].children[1]', /plane .*open surface/,
    );
  });

  // @clause C72
  it('a flat 2D operand is rejected; an extruded 2D operand is accepted', () => {
    expectError(
      valid([boolPart('union', [boxPart({ name: 'a' }), { type: 'circle', name: 'c', radius: 1 }])]),
      'parts[0].children[1]', /flat 2D circle/,
    );
    expect(validateBlueprint(valid([boolPart('union', [boxPart({ name: 'a' }), { type: 'circle', name: 'c', radius: 1, extrude: 0.5 }])])).ok).toBe(true);
  });

  // @clause C72 — the open-operand check recurses to the offending leaf
  it('a plane nested in a group operand is rejected at its nested path', () => {
    const grp = { type: 'group', name: 'g', children: [boxPart({ name: 'a' }), { type: 'plane', name: 'p', size: [1, 1] }] };
    expectError(valid([boolPart('intersect', [grp, boxPart({ name: 'b' })])]), 'parts[0].children[0].children[1]', /plane/);
  });

  // @clause C74
  it('a boolean carries a material field', () => {
    expect(validateBlueprint(valid([boolPart('union', twoBoxes(), { material: { color: '#ff0000' } })])).ok).toBe(true);
  });

  // @clause C76
  it('a deform on a boolean is rejected — deformers are mesh-part-only', () => {
    expectError(
      valid([boolPart('union', twoBoxes(), { deform: [{ twist: 30, axis: 'y' }] })]),
      'parts[0].deform', /unknown field for type "union"/,
    );
  });
});

// --- v0.6 textures (C91, C93) -------------------------------------------------

describe('texture validation placement (C91, C93)', () => {
  const doc = (parts) => ({ blueprint: 1, name: 'm', parts });
  const solidBox = (name, material) => ({ type: 'box', name, size: [1, 1, 1], ...(material ? { material } : {}) });
  const CHECKER = { texture: { pattern: 'checker' } };

  // @clause C93
  it('a texture is a legal material field on a mesh part; its inner faults name their exact path', () => {
    expect(validateBlueprint(doc([solidBox('a', CHECKER)])).ok).toBe(true);
    const bad = validateBlueprint(doc([solidBox('a', { texture: { pattern: 'plaid' } })]));
    expect(bad.ok).toBe(false);
    expect(bad.errors[0].path).toBe('parts[0].material.texture.pattern');
  });

  // @clause C91
  it('a texture on a boolean part itself is a rejection naming the material path', () => {
    const r = validateBlueprint(doc([{
      type: 'union', name: 'u', material: CHECKER,
      children: [solidBox('a'), solidBox('b')],
    }]));
    expect(r.ok).toBe(false);
    expect(r.errors[0].path).toBe('parts[0].material.texture');
    expect(r.errors[0].message).toContain('union/subtract/intersect');
  });

  // @clause C91
  it('a texture anywhere inside a boolean subtree is a rejection — direct operand, and nested through group/array/mirror', () => {
    const direct = validateBlueprint(doc([{
      type: 'subtract', name: 's',
      children: [solidBox('base'), solidBox('tool', CHECKER)],
    }]));
    expect(direct.ok).toBe(false);
    expect(direct.errors[0].path).toBe('parts[0].children[1].material.texture');

    const nested = validateBlueprint(doc([{
      type: 'intersect', name: 'i',
      children: [
        solidBox('base'),
        { type: 'group', name: 'g', children: [
          { type: 'mirror', name: 'mir', axis: 'x', child: { type: 'array', name: 'arr', mode: 'linear', count: 2, offset: [1, 0, 0], child: solidBox('leaf', CHECKER) } },
        ] },
      ],
    }]));
    expect(nested.ok).toBe(false);
    expect(nested.errors[0].path).toBe('parts[0].children[1].children[0].child.child.material.texture');
  });

  // @clause C91
  it('the same texture is fine on a sibling OUTSIDE the boolean', () => {
    const r = validateBlueprint(doc([
      { type: 'union', name: 'u', children: [solidBox('a'), solidBox('b')] },
      solidBox('floor', CHECKER),
    ]));
    expect(r.ok).toBe(true);
  });

  // @clause C92
  it('validateBlueprint forwards the injectable texture-size ceiling', () => {
    const sized = (size) => doc([solidBox('a', { texture: { pattern: 'checker', size } })]);
    expect(validateBlueprint(sized(32), { maxTextureSize: 32 }).ok).toBe(true);
    const over = validateBlueprint(sized(33), { maxTextureSize: 32 });
    expect(over.ok).toBe(false);
    expect(over.errors[0].message).toContain('budget');
  });
});
