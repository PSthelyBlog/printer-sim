// Oracles for scripts/lib/svg.mjs. Three.js's SVGLoader needs a browser
// DOMParser, so the differential oracle is independent recomputation: path
// data re-derived in the test from outlines × world transform × y-flip and
// compared exactly. Flatness rejections cover C24; y-up rendering, order,
// and fills cover C25; the viewBox hug covers C26; determinism covers C1.

import { describe, it, expect } from 'vitest';
import { buildSvg } from '../scripts/lib/svg.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';
import { outlineFor } from '../scripts/lib/shape2d.mjs';
import { degToRad } from '../scripts/lib/transform.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bp = (name, parts, extra = {}) => JSON.stringify({ blueprint: 1, name, parts, ...extra });

function scene(parts, name = 'drawing') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return result.root;
}

const extractPaths = (text) =>
  [...text.matchAll(/<path d="([^"]+)" fill="([^"]+)"( fill-opacity="([^"]+)")?\/>/g)]
    .map((m) => ({ d: m[1], fill: m[2], fillOpacity: m[4] }));

describe('path data recomputation (C25)', () => {
  // @clause C25
  it('emits exactly the outline points through translate/rotate, y-flipped, in blueprint order', () => {
    const tri = { type: 'polygon', name: 'tri', points: [[0, 0], [2, 0], [0, 1]], translate: [1, 5, 0], rotate: [0, 0, 30], material: { color: '#ff0000' } };
    const disc = { type: 'circle', name: 'disc', radius: 0.5, segments: 6 };
    const svg = buildSvg(scene([tri, disc]));
    expect(svg.ok).toBe(true);
    const paths = extractPaths(svg.text);
    expect(paths.length).toBe(2);
    // independent recomputation for the transformed triangle
    const angle = degToRad(30);
    const expected = outlineFor(tri).map(([x, y]) => {
      const rx = x * Math.cos(angle) - y * Math.sin(angle) + 1;
      const ry = x * Math.sin(angle) + y * Math.cos(angle) + 5;
      return [rx, -ry];
    });
    expect(paths[0].d).toBe(`M ${expected.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`);
    expect(paths[0].fill).toBe('#ff0000'); // sRGB hex passes through unlinearized
    // blueprint order: tri first, disc second
    expect(paths[1].fill).toBe('#9e9e9e'); // default gray for material-less parts
  });

  // @clause C25
  it('blueprint +y renders up: a part above the origin gets negative SVG y', () => {
    const svg = buildSvg(scene([{ type: 'circle', name: 'high', radius: 0.2, segments: 8, translate: [0, 5, 0] }]));
    // pull coordinate pairs from the path data only (not the viewBox)
    const d = extractPaths(svg.text)[0].d;
    const ys = [...d.matchAll(/(-?[\d.eE+-]+) (-?[\d.eE+-]+)/g)].map((m) => Number(m[2]));
    expect(ys.length).toBe(8);
    // every emitted point sits near y = -5 in SVG space
    for (const y of ys) {
      expect(y).toBeLessThan(-4.5);
      expect(y).toBeGreaterThan(-5.5);
    }
  });

  it('fill-opacity appears only when opacity < 1', () => {
    const svg = buildSvg(scene([
      { type: 'circle', name: 'glass', radius: 1, material: { opacity: 0.4 } },
      { type: 'circle', name: 'solid', radius: 1, translate: [3, 0, 0], material: { opacity: 1 } },
    ]));
    const paths = extractPaths(svg.text);
    expect(paths[0].fillOpacity).toBe('0.4');
    expect(paths[1].fillOpacity).toBeUndefined();
  });
});

describe('flatness rejections (C24)', () => {
  // @clause C24
  it('rejects 3D primitives, extruded shapes, tilts, and lifts — naming every offender', () => {
    const result = buildSvg(scene([
      { type: 'box', name: 'solid3d', size: [1, 1, 1] },
      { type: 'circle', name: 'coin', radius: 1, extrude: 0.1 },
      { type: 'polygon', name: 'tilted', points: [[0, 0], [1, 0], [0, 1]], rotate: [30, 0, 0] },
      { type: 'circle', name: 'lifted', radius: 1, translate: [0, 0, 2] },
      { type: 'circle', name: 'fine', radius: 1 },
    ]));
    expect(result.ok).toBe(false);
    const parts = result.errors.map((e) => e.part);
    expect(parts).toEqual(['solid3d', 'coin', 'tilted', 'lifted']);
    expect(result.errors[0].message).toMatch(/"box".*only flat 2D/);
    expect(result.errors[1].message).toMatch(/extruded/);
    expect(result.errors[2].message).toMatch(/lifts or tilts/);
    expect(result.errors[3].message).toMatch(/lifts or tilts/);
  });

  // @clause C24
  it('the plane primitive is a 3D type and is rejected too', () => {
    const result = buildSvg(scene([{ type: 'plane', name: 'sheet', size: [1, 1] }]));
    expect(result.ok).toBe(false);
    expect(result.errors[0].part).toBe('sheet');
  });

  // @clause C78 — a CSG boolean is 3D content and is rejected naming the part
  it('rejects a CSG boolean as 3D content', () => {
    const result = buildSvg(scene([{
      type: 'subtract', name: 'cut',
      children: [{ type: 'box', name: 'a', size: [1, 1, 1] }, { type: 'box', name: 'b', size: [0.5, 2, 0.5] }],
    }]));
    expect(result.ok).toBe(false);
    expect(result.errors[0].part).toBe('cut');
    expect(result.errors[0].message).toMatch(/"subtract".*only flat 2D/);
  });

  // @clause C24, C59 — a deformer reshapes 3D geometry the flat outline can't show
  it('a deformed 2D shape is rejected naming the part', () => {
    const result = buildSvg(scene([{ type: 'circle', name: 'warped', radius: 1, deform: [{ twist: 30, axis: 'z' }] }]));
    expect(result.ok).toBe(false);
    expect(result.errors[0].part).toBe('warped');
    expect(result.errors[0].message).toMatch(/deformed/);
  });

  it('z-rotations and in-plane group transforms stay legal', () => {
    const result = buildSvg(scene([{
      type: 'group', name: 'g', translate: [4, -2, 0], rotate: [0, 0, -80],
      children: [{ type: 'roundedRect', name: 'card', size: [2, 1], cornerRadius: 0.2 }],
    }]));
    expect(result.ok).toBe(true);
    expect(result.stats.paths).toBe(1);
  });
});

describe('document shape (C26, C1)', () => {
  // @clause C26
  it('the viewBox hugs the content with a 5% margin (unit circle: exactly -1.1 -1.1 2.2 2.2)', () => {
    const svg = buildSvg(scene([{ type: 'circle', name: 'c', radius: 1, segments: 4 }]));
    // 4-segment circle outline touches ±1 on both axes
    expect(svg.text).toContain('viewBox="-1.1 -1.1 2.2 2.2"');
  });

  it('is well-formed enough: one svg root with xmlns, one path element per part', () => {
    const svg = buildSvg(scene([
      { type: 'circle', name: 'a', radius: 1 },
      { type: 'circle', name: 'b', radius: 1, translate: [3, 0, 0] },
    ]));
    expect(svg.text.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="')).toBe(true);
    expect(svg.text.trimEnd().endsWith('</svg>')).toBe(true);
    expect((svg.text.match(/<path /g) ?? []).length).toBe(2);
    expect(svg.stats.paths).toBe(2);
  });

  // @clause C1
  it('builds byte-identically twice and matches the committed golden', () => {
    const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
    const entry = join(here, 'fixtures', 'badge', 'badge.blueprint.json');
    const a = buildSvg(composeScene(entry, diskReader).root);
    const b = buildSvg(composeScene(entry, diskReader).root);
    expect(a.text).toBe(b.text);
    expect(a.text).toBe(readFileSync(join(here, 'goldens', 'badge.svg'), 'utf8'));
  });
});

// --- v0.6: SVG keeps flat fills (C94) -------------------------------------------

describe('textures do not exist in SVG (C94)', () => {
  // @clause C94
  it('a textured 2D blueprint prints byte-identically to its untextured twin', () => {
    const textured = scene([{ type: 'circle', name: 'dot', radius: 1, material: { color: '#22aa44', texture: { pattern: 'stripes' } } }]);
    const plain = scene([{ type: 'circle', name: 'dot', radius: 1, material: { color: '#22aa44' } }]);
    const a = buildSvg(textured);
    const b = buildSvg(plain);
    expect(a.ok).toBe(true);
    expect(a.text).toBe(b.text);
    expect(a.text).not.toContain('<pattern');
  });
});
