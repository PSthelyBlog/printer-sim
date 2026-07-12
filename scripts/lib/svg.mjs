// SVG writer (contract C24–C26). Accepts only flat content: every mesh part
// must be a 2D shape without extrusion, and its world transform must keep
// it in the xy-plane at z=0 — anything else is a rejection naming the part
// (C24). Blueprint +y renders up (coordinates emit y-flipped into SVG's
// y-down space, C25); one path per part in blueprint order; fills come from
// the declared sRGB hex (SVG-native, no linearization) or the neutral
// default. The viewBox hugs the drawing with a 5% margin (C26).

import { outlineFor } from './shape2d.mjs';
import { trsMatrix, multiply } from './transform.mjs';
import { DEFAULT_MATERIAL } from './gltf.mjs';

const SHAPE_2D_TYPES = ['polygon', 'circle', 'roundedRect'];
const FLAT_EPSILON = 1e-12;

export function buildSvg(root) {
  const errors = [];
  const paths = [];
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const stats = { paths: 0, points: 0 };

  function walk(node, parentMatrix) {
    const world = multiply(parentMatrix, trsMatrix(node));
    if (node.kind === 'mesh') {
      const part = node.part;
      if (!SHAPE_2D_TYPES.includes(part.type)) {
        errors.push({ part: node.name, message: `3D part type "${part.type}" cannot print to SVG — only flat 2D shapes can` });
      } else if (part.extrude !== undefined) {
        errors.push({ part: node.name, message: 'extruded shapes cannot print to SVG — remove "extrude" for a flat print' });
      } else if (Array.isArray(part.deform) && part.deform.length > 0) {
        errors.push({ part: node.name, message: 'deformed shapes cannot print to SVG — a deformer reshapes 3D geometry the flat outline cannot represent' });
      } else if (
        Math.abs(world[2]) > FLAT_EPSILON || Math.abs(world[6]) > FLAT_EPSILON ||
        Math.abs(world[14]) > FLAT_EPSILON
      ) {
        errors.push({ part: node.name, message: 'transform lifts or tilts the part out of the xy-plane — SVG requires flat content' });
      } else {
        // 2D affine restriction of the world matrix, with the y-flip baked in
        const segments = outlineFor(part).map(([x, y]) => {
          const px = world[0] * x + world[4] * y + world[12];
          const py = world[1] * x + world[5] * y + world[13];
          return [px, -py];
        });
        for (const [px, py] of segments) {
          bounds.minX = Math.min(bounds.minX, px);
          bounds.minY = Math.min(bounds.minY, py);
          bounds.maxX = Math.max(bounds.maxX, px);
          bounds.maxY = Math.max(bounds.maxY, py);
        }
        const d = `M ${segments.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;
        const fill = part.material?.color ?? DEFAULT_MATERIAL.color;
        const opacity = part.material?.opacity ?? 1;
        paths.push({ d, fill, opacity });
        stats.paths += 1;
        stats.points += segments.length;
      }
    }
    for (const child of node.children ?? []) walk(child, world);
  }

  walk(root, trsMatrix({}));
  if (errors.length > 0) return { ok: false, errors };

  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const margin = 0.05 * Math.max(width, height);
  const viewBox = [bounds.minX - margin, bounds.minY - margin, width + 2 * margin, height + 2 * margin];

  const body = paths
    .map(({ d, fill, opacity }) => {
      const fillOpacity = opacity < 1 ? ` fill-opacity="${opacity}"` : '';
      return ` <path d="${d}" fill="${fill}"${fillOpacity}/>`;
    })
    .join('\n');
  const text = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(' ')}">\n${body}\n</svg>\n`;
  return { ok: true, text, stats };
}
