// Oracles for scripts/lib/transform.mjs.
// The independent oracle is Three.js itself (devDependency): blueprint
// rotation semantics are contractually "whatever Three.js does with its
// default Euler order" (C5, C18), so we compare against it element-by-element.

import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { Matrix3, Matrix4, Euler, Quaternion, Vector3 } from 'three';
import {
  degToRad, identity, multiply, rotationXYZ, trsMatrix, applyMatrix, quaternionXYZ,
  normalMatrix, applyMatrix3,
} from '../scripts/lib/transform.mjs';

const angleArb = fc.integer({ min: -7200, max: 7200 }).map((v) => v / 10); // -720.0..720.0 deg
const coordArb = fc.integer({ min: -1000, max: 1000 }).map((v) => v / 10);
const scaleArb = fc.integer({ min: 1, max: 500 }).map((v) => v / 100); // 0.01..5, > 0

function expectClose(actual, expected, eps = 1e-10) {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < actual.length; i++) {
    expect(Math.abs(actual[i] - expected[i]), `element ${i}: ${actual[i]} vs ${expected[i]}`).toBeLessThan(eps);
  }
}

describe('degToRad (C5)', () => {
  it('maps the named edge angles exactly', () => {
    expect(degToRad(0)).toBe(0);
    expect(degToRad(90)).toBe(Math.PI / 2);
    expect(degToRad(180)).toBe(Math.PI);
    expect(degToRad(-90)).toBe(-Math.PI / 2);
    expect(degToRad(360)).toBe(2 * Math.PI);
  });
});

describe('rotationXYZ (C5, C18)', () => {
  // @clause C5
  it('rotate [0,0,90] turns +x into +y: a quarter-turn counterclockwise seen from +z', () => {
    const m = rotationXYZ([0, 0, 90]);
    expectClose(applyMatrix(m, [1, 0, 0]), [0, 1, 0]);
  });

  it('rotate [90,0,0] turns +y into +z (right-handed about +x)', () => {
    const m = rotationXYZ([90, 0, 0]);
    expectClose(applyMatrix(m, [0, 1, 0]), [0, 0, 1]);
  });

  it('rotate [0,90,0] turns +z into +x (right-handed about +y)', () => {
    const m = rotationXYZ([0, 90, 0]);
    expectClose(applyMatrix(m, [0, 0, 1]), [1, 0, 0]);
  });

  // @clause C18
  it('matches Three.js default-order Euler matrices for any angles (differential oracle)', () => {
    fc.assert(
      fc.property(angleArb, angleArb, angleArb, (rx, ry, rz) => {
        const ours = rotationXYZ([rx, ry, rz]);
        const theirs = new Matrix4().makeRotationFromEuler(
          new Euler(degToRad(rx), degToRad(ry), degToRad(rz), 'XYZ'),
        );
        expectClose(ours, theirs.elements);
      }),
      { numRuns: 200 },
    );
  });

  // @clause C18
  it('multi-axis rotation order is XYZ (intrinsic), not ZYX: [90,90,0] sends +x to +y', () => {
    // R = Rx·Ry·Rz (Three.js 'XYZ'). For +x with rz=0: Ry(90) gives (0,0,-1),
    // then Rx(90) gives (0,1,0). Under the reversed (ZYX) order it would be
    // (0,0,-1) — this case discriminates the two.
    const m = rotationXYZ([90, 90, 0]);
    expectClose(applyMatrix(m, [1, 0, 0]), [0, 1, 0]);
  });
});

describe('quaternionXYZ (C18)', () => {
  it('matches Three.js setFromEuler for any angles (differential oracle)', () => {
    fc.assert(
      fc.property(angleArb, angleArb, angleArb, (rx, ry, rz) => {
        const ours = quaternionXYZ([rx, ry, rz]);
        const q = new Quaternion().setFromEuler(
          new Euler(degToRad(rx), degToRad(ry), degToRad(rz), 'XYZ'),
        );
        expectClose(ours, [q.x, q.y, q.z, q.w]);
      }),
      { numRuns: 200 },
    );
  });

  it('zero rotation is the identity quaternion', () => {
    expect(quaternionXYZ([0, 0, 0])).toEqual([0, 0, 0, 1]);
  });
});

describe('trsMatrix and multiply', () => {
  it('matches Three.js compose(T, R, S) for any transform (differential oracle)', () => {
    fc.assert(
      fc.property(
        fc.tuple(coordArb, coordArb, coordArb),
        fc.tuple(angleArb, angleArb, angleArb),
        fc.tuple(scaleArb, scaleArb, scaleArb),
        (translate, rotate, scale) => {
          const ours = trsMatrix({ translate, rotate, scale });
          const theirs = new Matrix4().compose(
            new Vector3(...translate),
            new Quaternion().setFromEuler(new Euler(...rotate.map(degToRad), 'XYZ')),
            new Vector3(...scale),
          );
          expectClose(ours, theirs.elements);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('multiply matches Three.js matrix multiplication (differential oracle)', () => {
    fc.assert(
      fc.property(
        fc.tuple(angleArb, angleArb, angleArb, coordArb, coordArb, coordArb),
        fc.tuple(angleArb, angleArb, angleArb, coordArb, coordArb, coordArb),
        ([ax, ay, az, tx, ty, tz], [bx, by, bz, ux, uy, uz]) => {
          const a = trsMatrix({ translate: [tx, ty, tz], rotate: [ax, ay, az] });
          const b = trsMatrix({ translate: [ux, uy, uz], rotate: [bx, by, bz] });
          const ours = multiply(a, b);
          const theirs = new Matrix4().fromArray(a).multiply(new Matrix4().fromArray(b));
          expectClose(ours, theirs.elements);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('identity leaves points unchanged', () => {
    expect(applyMatrix(identity(), [3, -4, 5])).toEqual([3, -4, 5]);
  });

  it('normalMatrix matches Three.js getNormalMatrix for any TRS (differential oracle)', () => {
    fc.assert(
      fc.property(
        fc.tuple(angleArb, angleArb, angleArb),
        fc.tuple(scaleArb, scaleArb, scaleArb),
        fc.tuple(coordArb, coordArb, coordArb),
        (rotate, scale, translate) => {
          const m = trsMatrix({ translate, rotate, scale });
          const ours = normalMatrix(m);
          const theirs = new Matrix3().getNormalMatrix(new Matrix4().fromArray(m));
          expectClose(ours, theirs.elements, 1e-9);
        },
      ),
      { numRuns: 150 },
    );
  });

  it('normal direction survives non-uniform scale: a +y face normal under scale [3,1,1] + rotate z 45', () => {
    // plain rotation of the normal would be wrong here; the normal matrix
    // must keep it perpendicular to the transformed surface
    const m = trsMatrix({ rotate: [0, 0, 45], scale: [3, 1, 1] });
    const [nx, ny, nz] = applyMatrix3(normalMatrix(m), [0, 1, 0]);
    // surface tangent of the +y face: object x-axis, transformed
    const tangent = applyMatrix(m, [1, 0, 0]);
    expect(nx * tangent[0] + ny * tangent[1] + nz * tangent[2]).toBeCloseTo(0, 10);
    expect(nz).toBeCloseTo(0, 12);
    expect(Math.hypot(nx, ny)).toBeGreaterThan(0);
  });

  it('applyMatrix3 matches Three.js Vector3.applyMatrix3 (differential oracle)', () => {
    fc.assert(
      fc.property(
        fc.tuple(angleArb, angleArb, angleArb),
        fc.tuple(scaleArb, scaleArb, scaleArb),
        fc.tuple(coordArb, coordArb, coordArb),
        (rotate, scale, point) => {
          const m3 = normalMatrix(trsMatrix({ rotate, scale }));
          const ours = applyMatrix3(m3, point);
          const theirs = new Vector3(...point).applyMatrix3(new Matrix3().fromArray(m3));
          expectClose(ours, theirs.toArray(), 1e-9);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('applyMatrix matches Three.js Vector3.applyMatrix4 for random points (differential oracle)', () => {
    fc.assert(
      fc.property(
        fc.tuple(coordArb, coordArb, coordArb),
        fc.tuple(angleArb, angleArb, angleArb),
        fc.tuple(coordArb, coordArb, coordArb),
        (translate, rotate, point) => {
          const m = trsMatrix({ translate, rotate });
          const ours = applyMatrix(m, point);
          const theirs = new Vector3(...point).applyMatrix4(new Matrix4().fromArray(m));
          expectClose(ours, theirs.toArray());
        },
      ),
      { numRuns: 100 },
    );
  });

  it('applies scale then rotation then translation (T·R·S order)', () => {
    // scale x2, rotate z 90 (x->y), translate +10x: (1,0,0) -> (2,0,0) -> (0,2,0) -> (10,2,0)
    const m = trsMatrix({ translate: [10, 0, 0], rotate: [0, 0, 90], scale: [2, 2, 2] });
    expectClose(applyMatrix(m, [1, 0, 0]), [10, 2, 0]);
  });
});
