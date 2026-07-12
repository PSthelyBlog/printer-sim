// Wavefront OBJ writer (contract C21–C23). One single file, geometry and
// normals only (C23). Geometry is baked to world space (C22): positions go
// through each node's accumulated matrix, normals through its normal matrix
// (inverse-transpose — correct under non-uniform scale), renormalized.
// Deterministic bytes (C1): fixed line order, canonical JS number formatting.

import { geometryFor } from './meshgeom.mjs';
import { trsMatrix, multiply, applyMatrix, normalMatrix, applyMatrix3, determinant3 } from './transform.mjs';

export function buildObj(root, { generator = 'printer-sim' } = {}) {
  const lines = [`# ${generator} OBJ export`, `# model: ${root.name}`];
  const stats = { meshes: 0, vertices: 0, triangles: 0 };
  let indexBase = 1; // OBJ indices are 1-based and global across objects

  function walk(node, parentMatrix) {
    const world = multiply(parentMatrix, trsMatrix(node));
    if (node.kind === 'mesh') {
      const part = node.part;
      const geom = geometryFor(part);
      const nm = normalMatrix(world);
      // A reflection (negative-determinant world matrix, e.g. under a mirror)
      // turns CCW winding into CW; OBJ has no loader to compensate, so reverse
      // each triangle's winding to keep the baked geometry outward-facing (C52).
      const reflected = determinant3(world) < 0;
      lines.push(`o ${node.name}`);
      const vertexCount = geom.positions.length / 3;
      for (let i = 0; i < vertexCount; i++) {
        const [x, y, z] = applyMatrix(world, geom.positions.slice(i * 3, i * 3 + 3));
        lines.push(`v ${x} ${y} ${z}`);
      }
      for (let i = 0; i < vertexCount; i++) {
        const [nx, ny, nz] = applyMatrix3(nm, geom.normals.slice(i * 3, i * 3 + 3));
        const len = Math.hypot(nx, ny, nz);
        lines.push(`vn ${nx / len} ${ny / len} ${nz / len}`);
      }
      for (let i = 0; i < geom.indices.length; i += 3) {
        const tri = [geom.indices[i], geom.indices[i + 1], geom.indices[i + 2]];
        if (reflected) tri.reverse();
        const [a, b, c] = tri.map((j) => j + indexBase);
        lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
      }
      indexBase += vertexCount;
      stats.meshes += 1;
      stats.vertices += vertexCount;
      stats.triangles += geom.indices.length / 3;
    }
    for (const child of node.children ?? []) walk(child, world);
  }

  walk(root, trsMatrix({}));
  return { text: `${lines.join('\n')}\n`, stats };
}
