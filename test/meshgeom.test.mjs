// Oracle for scripts/lib/meshgeom.mjs — the single geometry entry point every
// 3D writer shares. It must route 3D primitives and 2D shapes correctly and
// apply deformers only when present (leaving undeformed parts byte-identical
// to the raw tessellation, so no-deform output never changes — C64).

import { describe, it, expect } from 'vitest';
import { geometryFor } from '../scripts/lib/meshgeom.mjs';
import { tessellate } from '../scripts/lib/geometry.mjs';
import { mesh2d } from '../scripts/lib/shape2d.mjs';
import { applyDeformers } from '../scripts/lib/deform.mjs';

describe('geometryFor routing', () => {
  it('routes a 3D primitive to tessellate, unchanged when undeformed', () => {
    const part = { type: 'box', name: 'b', size: [1, 2, 3] };
    expect(geometryFor(part)).toEqual(tessellate(part));
  });

  it('routes a 2D shape to mesh2d, unchanged when undeformed', () => {
    const part = { type: 'circle', name: 'c', radius: 1, segments: 12 };
    expect(geometryFor(part)).toEqual(mesh2d(part));
  });

  it('applies deformers when present, matching applyDeformers exactly', () => {
    const part = { type: 'box', name: 'b', size: [1, 2, 1], deform: [{ twist: 90, axis: 'y' }] };
    const expected = applyDeformers(tessellate({ type: 'box', name: 'b', size: [1, 2, 1] }), part.deform);
    expect(geometryFor(part)).toEqual(expected);
  });

  it('an empty deform list is a no-op (byte-identical to raw geometry)', () => {
    const part = { type: 'box', name: 'b', size: [1, 1, 1], deform: [] };
    expect(geometryFor(part)).toEqual(tessellate({ type: 'box', name: 'b', size: [1, 1, 1] }));
  });

  it('deforming actually changes the geometry (guards the "when present" branch)', () => {
    const raw = geometryFor({ type: 'box', name: 'b', size: [1, 2, 1] });
    const deformed = geometryFor({ type: 'box', name: 'b', size: [1, 2, 1], deform: [{ twist: 90, axis: 'y' }] });
    expect(deformed.positions).not.toEqual(raw.positions);
  });
});
