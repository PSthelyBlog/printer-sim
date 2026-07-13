// Oracles for scripts/lib/params.mjs — the expression evaluator (C30, C31),
// substitution placement guarantees (C32 via compose), literal-only defaults
// (C35), and the field-table consistency pin against validate.mjs.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  evaluateExpression, declaredParams, substituteParams, SCALAR_FIELDS, VEC_FIELDS,
} from '../scripts/lib/params.mjs';
import { TYPE_FIELDS } from '../scripts/lib/validate.mjs';

describe('evaluateExpression (C30)', () => {
  // @clause C30
  it('applies standard precedence and parentheses', () => {
    const cases = [
      ['1 + 2 * 3', 7],
      ['(1 + 2) * 3', 9],
      ['height * (1 + 1/2)', 3, { height: 2 }], // the contract example
      ['10 - 2 - 3', 5], // left associative
      ['12 / 3 / 2', 2], // left associative
      ['2 * 3 / 4', 1.5],
      ['-2 * 3', -6],
      ['-(2 + 3)', -5],
      ['--2', 2],
      ['.5 + 1', 1.5],
      ['0.25', 0.25],
      ['h', 4.5, { h: 4.5 }],
      ['a*b + c', 11, { a: 2, b: 4, c: 3 }],
    ];
    for (const [src, expected, scope = {}] of cases) {
      const result = evaluateExpression(src, scope);
      expect(result.error, `${src}: ${result.error}`).toBeUndefined();
      expect(result.value, src).toBeCloseTo(expected, 12);
    }
  });

  it('matches an independent tree-walking evaluator on random expression trees', () => {
    const { tree } = fc.letrec((rec) => ({
      tree: fc.oneof(
        { maxDepth: 6, withCrossShrink: true },
        fc.integer({ min: 0, max: 999 }).map((n) => ({ kind: 'num', value: n / 10 })),
        fc.constantFrom('a', 'b', 'c').map((name) => ({ kind: 'param', name })),
        fc.record({ kind: fc.constant('add'), l: rec('tree'), r: rec('tree') }),
        fc.record({ kind: fc.constant('sub'), l: rec('tree'), r: rec('tree') }),
        fc.record({ kind: fc.constant('mul'), l: rec('tree'), r: rec('tree') }),
        // divisor is a nonzero literal so results stay finite
        fc.record({ kind: fc.constant('div'), l: rec('tree'), r: fc.integer({ min: 1, max: 9 }).map((n) => ({ kind: 'num', value: n })) }),
        fc.record({ kind: fc.constant('neg'), l: rec('tree') }),
      ),
    }));
    const scope = { a: 2, b: -1.5, c: 10 };
    const render = (t) => {
      switch (t.kind) {
        case 'num': return String(t.value);
        case 'param': return t.name;
        case 'add': return `(${render(t.l)} + ${render(t.r)})`;
        case 'sub': return `(${render(t.l)} - ${render(t.r)})`;
        case 'mul': return `(${render(t.l)} * ${render(t.r)})`;
        case 'div': return `(${render(t.l)} / ${render(t.r)})`;
        case 'neg': return `(-${render(t.l)})`;
      }
    };
    const walk = (t) => {
      switch (t.kind) {
        case 'num': return t.value;
        case 'param': return scope[t.name];
        case 'add': return walk(t.l) + walk(t.r);
        case 'sub': return walk(t.l) - walk(t.r);
        case 'mul': return walk(t.l) * walk(t.r);
        case 'div': return walk(t.l) / walk(t.r);
        case 'neg': return -walk(t.l);
      }
    };
    fc.assert(
      fc.property(tree, (t) => {
        const expected = walk(t);
        fc.pre(Number.isFinite(expected));
        const result = evaluateExpression(render(t), scope);
        expect(result.error).toBeUndefined();
        expect(result.value).toBeCloseTo(expected, 8);
      }),
      { numRuns: 200 },
    );
  });

  // @clause C31
  it('rejects the failure classes with specific messages', () => {
    const cases = [
      ['width', {}, /unknown parameter "width"/],
      ['heigth + 1', { height: 2 }, /unknown parameter "heigth"/],
      ['2 +', {}, /unexpected end/],
      ['(2', {}, /expected "\)"/],
      ['2 ^ 3', {}, /unexpected character "\^"/],
      ['^ 2', {}, /unexpected character "\^" at position 0/],
      ['2 2', {}, /unexpected character "2"/],
      ['', {}, /non-empty/],
      ['   ', {}, /non-empty/],
      ['.', {}, /invalid number/],
      ['2 + .', {}, /invalid number/],
      ['1 / 0', {}, /not a finite number/],
      ['0 / 0', {}, /not a finite number/],
    ];
    for (const [src, scope, re] of cases) {
      const result = evaluateExpression(src, scope);
      expect(result.error, src).toMatch(re);
      expect(result.value).toBeUndefined();
    }
  });

  // @clause C31
  it('adversarially deep nesting is a normal rejection, not a stack overflow', () => {
    // exactly at the bound: 99 paren levels evaluate (depth 100)…
    expect(evaluateExpression('('.repeat(99) + '7' + ')'.repeat(99), {}).value).toBe(7);
    // …one more level fails through the ordinary error path
    expect(evaluateExpression('('.repeat(100) + '7' + ')'.repeat(100), {}).error).toMatch(/too deeply nested/);
    // unary-minus chains hit the same guard, even at pathological lengths
    expect(evaluateExpression('-'.repeat(50000) + '1', {}).error).toMatch(/too deeply nested/);
    // and through substitution the failure keeps its exact field path
    const { errors } = substituteParams({
      blueprint: 1, name: 'm',
      parts: [{ type: 'sphere', name: 's', radius: '('.repeat(5000) + '1' + ')'.repeat(5000) }],
    });
    expect(errors).toEqual([{ path: 'parts[0].radius', message: expect.stringMatching(/too deeply nested/) }]);
  });

  it('tolerates tabs and surrounding whitespace exactly like spaces', () => {
    expect(evaluateExpression('\th\t+\t1\t', { h: 2 }).value).toBe(3);
    expect(evaluateExpression('  2  ', {}).value).toBe(2);
  });
});

describe('substituteParams', () => {
  const doc = (over = {}) => ({
    blueprint: 1,
    name: 'model',
    params: { h: 2, r: 0.5 },
    parts: [
      {
        type: 'cylinder', name: 'body', radius: 'r', height: 'h',
        translate: [0, 'h / 2', 0],
        material: { color: '#112233', opacity: 'r + 0.25' },
      },
    ],
    ...over,
  });

  // @clause C30
  it('replaces expressions in every numeric position, leaving string fields alone', () => {
    const { doc: out, errors } = substituteParams(doc());
    expect(errors).toEqual([]);
    expect(out.parts[0].radius).toBe(0.5);
    expect(out.parts[0].height).toBe(2);
    expect(out.parts[0].translate).toEqual([0, 1, 0]);
    expect(out.parts[0].material.opacity).toBe(0.75);
    expect(out.parts[0].material.color).toBe('#112233'); // never evaluated
    expect(out.parts[0].name).toBe('body'); // never evaluated
    expect(out.name).toBe('model');
  });

  it('a part named like a param is untouched; polygon points and nested groups substitute', () => {
    const { doc: out, errors } = substituteParams({
      blueprint: 1, name: 'm', params: { s: 3 },
      parts: [{
        type: 'group', name: 's',
        children: [{ type: 'polygon', name: 'p', points: [[0, 0], ['s', 0], [0, 's']] }],
      }],
    });
    expect(errors).toEqual([]);
    expect(out.parts[0].name).toBe('s');
    expect(out.parts[0].children[0].points).toEqual([[0, 0], [3, 0], [0, 3]]);
  });

  // @clause C31
  it('reports expression failures at the exact field path', () => {
    const { errors } = substituteParams(doc({
      parts: [
        { type: 'box', name: 'b', size: [1, 'nope * 2', 1] },
        { type: 'sphere', name: 's', radius: 'h +' },
      ],
    }));
    expect(errors).toEqual([
      { path: 'parts[0].size[1]', message: 'unknown parameter "nope"' },
      { path: 'parts[1].radius', message: expect.stringMatching(/unexpected end/) },
    ]);
  });

  // @clause C33 (mechanism; the rejection of undeclared names lives in compose)
  it('overrides replace declared defaults before evaluation', () => {
    const { doc: out } = substituteParams(doc(), { h: 6 });
    expect(out.parts[0].height).toBe(6);
    expect(out.parts[0].translate[1]).toBe(3);
    expect(out.parts[0].radius).toBe(0.5); // untouched default
  });

  // @clause C35
  it('rejects non-literal parameter defaults (expressions, strings, null)', () => {
    for (const bad of ['h * 2', 'abc', null, true]) {
      const { errors } = substituteParams({ blueprint: 1, name: 'm', params: { h: 2, w: bad }, parts: [] });
      expect(errors, JSON.stringify(bad)).toEqual([
        { path: 'params.w', message: 'parameter defaults must be numeric literals' },
      ]);
    }
  });

  it('rejects non-identifier parameter names and non-object params', () => {
    expect(substituteParams({ blueprint: 1, name: 'm', params: { '2x': 1 }, parts: [] }).errors[0].path).toBe('params.2x');
    // trailing junk after a valid identifier prefix must also reject
    expect(substituteParams({ blueprint: 1, name: 'm', params: { 'a b': 1 }, parts: [] }).errors[0].path).toBe('params.a b');
    expect(substituteParams({ blueprint: 1, name: 'm', params: { 'ab#': 1 }, parts: [] }).errors[0].path).toBe('params.ab#');
    expect(substituteParams({ blueprint: 1, name: 'm', params: [1], parts: [] }).errors[0]).toEqual({
      path: 'params', message: 'must be an object of numeric defaults',
    });
  });

  it('substitutes expressions in every vector and material position', () => {
    const { doc: out, errors } = substituteParams({
      blueprint: 1, name: 'm', params: { k: 2 },
      parts: [{
        type: 'box', name: 'b',
        size: ['k', 'k + 1', 'k * 2'],
        rotate: [0, 'k * 45', 0],
        scale: ['k', 1, 1],
        material: { metalness: 'k / 4', roughness: 'k / 2', opacity: 'k / 2 - 0.1' },
      }],
    });
    expect(errors).toEqual([]);
    expect(out.parts[0].size).toEqual([2, 3, 4]);
    expect(out.parts[0].rotate).toEqual([0, 90, 0]);
    expect(out.parts[0].scale).toEqual([2, 1, 1]);
    expect(out.parts[0].material).toEqual({ metalness: 0.5, roughness: 1, opacity: 0.9 });
  });

  it('an undeclared override never enters scope: expressions referencing it still fail', () => {
    // compose rejects undeclared overrides up front; this pins the defensive
    // layer underneath — the value must not silently become usable
    const { errors } = substituteParams(
      { blueprint: 1, name: 'm', params: { h: 1 }, parts: [{ type: 'sphere', name: 's', radius: 'ghost' }] },
      { ghost: 5 },
    );
    expect(errors).toEqual([{ path: 'parts[0].radius', message: 'unknown parameter "ghost"' }]);
  });

  it('tolerates non-object documents without throwing', () => {
    for (const junk of [null, 42, 'x', [1]]) {
      const { doc, errors } = substituteParams(junk);
      expect(doc).toEqual(junk);
      expect(errors).toEqual([]);
    }
  });

  // @clause C34 (evaluation side: ref params evaluate in the PARENT scope)
  it('evaluates ref params in the parent scope', () => {
    const { doc: out, errors } = substituteParams({
      blueprint: 1, name: 'm', params: { scale: 2 },
      parts: [{ type: 'ref', name: 'r', file: 'sub.json', params: { len: 'scale * 3', fixed: 1 } }],
    });
    expect(errors).toEqual([]);
    expect(out.parts[0].params).toEqual({ len: 6, fixed: 1 });
    expect(out.parts[0].file).toBe('sub.json'); // file path never evaluated
  });

  // @clause C30 (deform amounts are expressions), C62
  it('substitutes deformer amounts and new-primitive dimensions from params', () => {
    const { doc: out, errors } = substituteParams({
      blueprint: 1, name: 'm', params: { tw: 90, ir: 0.3, n: 6 },
      parts: [
        { type: 'box', name: 'b', size: [1, 1, 1], deform: [{ twist: 'tw * 0.5', axis: 'y' }, { taper: 'ir + 0.2' }] },
        { type: 'tube', name: 't', innerRadius: 'ir', outerRadius: 'ir * 2', height: 1 },
        { type: 'prism', name: 'p', sides: 'n', radius: 1, height: 1 },
        { type: 'mirror', name: 'mi', axis: 'x', child: { type: 'cone', name: 'c', radius: 'ir', height: 'tw / 90' } },
      ],
    });
    expect(errors).toEqual([]);
    expect(out.parts[0].deform).toEqual([{ twist: 45, axis: 'y' }, { taper: 0.5 }]);
    expect(out.parts[1]).toMatchObject({ innerRadius: 0.3, outerRadius: 0.6 });
    expect(out.parts[2].sides).toBe(6);
    expect(out.parts[3].child).toMatchObject({ radius: 0.3, height: 1 });
  });

  // @clause C36
  it('a blueprint with no params and no expressions passes through unchanged', () => {
    const plain = {
      blueprint: 1, name: 'm',
      parts: [{ type: 'box', name: 'b', size: [1, 2, 3], translate: [0, 1, 0] }],
    };
    const { doc: out, errors } = substituteParams(plain);
    expect(errors).toEqual([]);
    expect(out).toEqual(plain);
  });

  it('declaredParams reads names and tolerates junk shapes', () => {
    expect(declaredParams({ params: { a: 1, b: 2 } })).toEqual(['a', 'b']);
    expect(declaredParams({})).toEqual([]);
    expect(declaredParams({ params: null })).toEqual([]);
    expect(declaredParams(null)).toEqual([]);
    expect(declaredParams({ params: [1] })).toEqual([]);
  });
});

describe('field-table consistency with validate.mjs', () => {
  it('every numeric field the validator knows is covered by the substitution walk', () => {
    // fields that are not numeric positions: structure, strings, and points
    // (points has its own dedicated walk); array's mode/child/axis are
    // string/part fields and orient is a boolean — none are expressions
    const nonNumeric = ['children', 'file', 'params', 'points', 'mode', 'child', 'axis', 'orient'];
    const validatorNumeric = new Set(
      Object.values(TYPE_FIELDS).flat().filter((f) => !nonNumeric.includes(f)),
    );
    const substitutionCovered = new Set([...SCALAR_FIELDS, ...VEC_FIELDS]);
    for (const field of validatorNumeric) {
      expect(substitutionCovered.has(field), `validator field "${field}" missing from substitution walk`).toBe(true);
    }
    for (const field of SCALAR_FIELDS) {
      expect(validatorNumeric.has(field), `substitution field "${field}" unknown to the validator`).toBe(true);
    }
  });
});

// --- v0.6 texture fields in the substitution walk (C90) ------------------------

describe('texture numeric substitution (C90)', () => {
  // @clause C90
  it('size, tiles, and seed evaluate in the blueprint scope; strings elsewhere in the texture are untouched', () => {
    const { doc, errors } = substituteParams({
      blueprint: 1,
      name: 'm',
      params: { n: 4 },
      parts: [{
        type: 'box', name: 'b', size: [1, 1, 1],
        material: { texture: { pattern: 'noise', size: 'n * 8', tiles: 'n', seed: 'n + 1' } },
      }],
    });
    expect(errors).toEqual([]);
    expect(doc.parts[0].material.texture).toEqual({ pattern: 'noise', size: 32, tiles: 4, seed: 5 });
  });

  // @clause C90
  it('an undeclared param inside a texture field is a rejection naming the exact path', () => {
    const { errors } = substituteParams({
      blueprint: 1, name: 'm',
      parts: [{ type: 'box', name: 'b', size: [1, 1, 1], material: { texture: { pattern: 'checker', tiles: 'ghost' } } }],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('parts[0].material.texture.tiles');
  });
});
