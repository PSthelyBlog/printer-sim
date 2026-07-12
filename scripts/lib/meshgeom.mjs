// The single geometry entry point for every 3D writer (glTF, GLB, OBJ). It
// tessellates a mesh part and applies its deformers, so deformation happens
// once, in one place, identically across formats (ADR-004). SVG does not use
// this — it works from 2D outlines and rejects deformed/3D content.

import { tessellate } from './geometry.mjs';
import { mesh2d } from './shape2d.mjs';
import { applyDeformers } from './deform.mjs';

const SHAPE_2D_TYPES = ['polygon', 'circle', 'roundedRect'];

export function geometryFor(part) {
  const geom = SHAPE_2D_TYPES.includes(part.type) ? mesh2d(part) : tessellate(part);
  if (Array.isArray(part.deform) && part.deform.length > 0) {
    return applyDeformers(geom, part.deform);
  }
  return geom;
}
