// The single geometry entry point for every 3D writer (glTF, GLB, OBJ). It
// tessellates a mesh part and applies its deformers, so deformation happens
// once, in one place, identically across formats (ADR-004). SVG does not use
// this — it works from 2D outlines and rejects deformed/3D content.

import { tessellate } from './geometry.mjs';
import { mesh2d } from './shape2d.mjs';
import { applyDeformers } from './deform.mjs';
import { booleanGeometry, BOOLEAN_TYPES } from './csg.mjs';

const SHAPE_2D_TYPES = ['polygon', 'circle', 'roundedRect'];

export function geometryFor(part) {
  // A CSG boolean is the one leaf whose geometry is computed, not tessellated:
  // it re-enters here so every 3D writer picks up the merged mesh through this
  // single path (ADR-005). geometryFor is passed in so csg.mjs can bake each
  // operand subtree without importing this module back (no import cycle).
  if (BOOLEAN_TYPES.includes(part.type)) return booleanGeometry(part, geometryFor);
  // An imported `mesh` carries its parsed geometry on part.mesh (attached by
  // compose from the .obj file, C111). It flows through the same deform path
  // as a primitive, so transforms, arrays, mirror, and deformers compose over
  // it for free (C114). part.mesh is shared across instances; applyDeformers
  // builds fresh arrays, so deforming one copy never mutates another.
  const geom = part.type === 'mesh'
    ? part.mesh
    : SHAPE_2D_TYPES.includes(part.type) ? mesh2d(part) : tessellate(part);
  if (Array.isArray(part.deform) && part.deform.length > 0) {
    return applyDeformers(geom, part.deform);
  }
  return geom;
}
