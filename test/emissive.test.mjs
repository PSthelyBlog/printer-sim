// Oracles for emissive materials (C115): validation of `emissive` /
// `emissiveIntensity`, the glTF emissiveFactor (linear, like baseColorFactor),
// the KHR_materials_emissive_strength extension for intensity ≠ 1, and the
// no-emissive-is-byte-unchanged guarantee that keeps every existing asset
// stable.

import { describe, it, expect } from 'vitest';
import { validateBlueprint } from '../scripts/lib/validate.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';
import { buildGltf, hexToLinearRgb } from '../scripts/lib/gltf.mjs';

const bp = (parts) => JSON.stringify({ blueprint: 1, name: 'model', parts });
function gltfOf(parts) {
  const r = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(parts) : null));
  expect(r.ok, JSON.stringify(r.errors)).toBe(true);
  return JSON.parse(buildGltf(r.root).json);
}
const box = (mat) => ({ type: 'box', name: 'b', size: [1, 1, 1], material: mat });

describe('emissive validation (C115)', () => {
  const err = (mat, path) => {
    const { ok, errors } = validateBlueprint({ blueprint: 1, name: 'm', parts: [box(mat)] });
    expect(ok).toBe(false);
    expect(errors.find((e) => e.path === path), JSON.stringify(errors)).toBeDefined();
  };
  it('accepts a hex emissive with an intensity above 1 (glow is not clamped)', () => {
    const { ok } = validateBlueprint({ blueprint: 1, name: 'm', parts: [box({ emissive: '#33ff88', emissiveIntensity: 4 })] });
    expect(ok).toBe(true);
  });
  it('rejects a non-hex emissive', () => err({ emissive: 'green' }, 'parts[0].material.emissive'));
  it('rejects a negative intensity', () => err({ emissive: '#333333', emissiveIntensity: -1 }, 'parts[0].material.emissiveIntensity'));
  it('rejects a non-number intensity', () => err({ emissive: '#333333', emissiveIntensity: 'bright' }, 'parts[0].material.emissiveIntensity'));
});

describe('emissive glTF emission (C115)', () => {
  it('emits emissiveFactor in linear space (matching the baseColor convention)', () => {
    const g = gltfOf([box({ color: '#000000', emissive: '#54ffa6' })]);
    expect(g.materials[0].emissiveFactor).toEqual(hexToLinearRgb('#54ffa6'));
  });
  it('intensity ≠ 1 rides KHR_materials_emissive_strength and is declared in extensionsUsed', () => {
    const g = gltfOf([box({ emissive: '#ffffff', emissiveIntensity: 2.5 })]);
    expect(g.materials[0].extensions.KHR_materials_emissive_strength.emissiveStrength).toBe(2.5);
    expect(g.extensionsUsed).toContain('KHR_materials_emissive_strength');
  });
  it('a dim intensity below 1 also uses the extension', () => {
    const g = gltfOf([box({ emissive: '#ffffff', emissiveIntensity: 0.4 })]);
    expect(g.materials[0].extensions.KHR_materials_emissive_strength.emissiveStrength).toBe(0.4);
  });
  it('intensity exactly 1 emits the factor but no extension (the default needs no strength)', () => {
    const g = gltfOf([box({ emissive: '#54ffa6' })]);
    expect(g.materials[0].emissiveFactor).toBeDefined();
    expect(g.materials[0].extensions).toBeUndefined();
    expect(g.extensionsUsed).toBeUndefined();
  });
  it('a material with no emissive gets no emissiveFactor and no extensionsUsed (assets stay stable)', () => {
    const g = gltfOf([box({ color: '#804020' })]);
    expect(g.materials[0].emissiveFactor).toBeUndefined();
    expect(g.extensionsUsed).toBeUndefined();
  });
  it('deduplicates identical emissive materials but keeps emissive and non-emissive apart', () => {
    const g = gltfOf([
      { type: 'box', name: 'a', size: [1, 1, 1], material: { color: '#222222', emissive: '#00ff00' } },
      { type: 'box', name: 'b', size: [1, 1, 1], material: { color: '#222222', emissive: '#00ff00' } },
      { type: 'box', name: 'c', size: [1, 1, 1], material: { color: '#222222' } },
    ]);
    expect(g.materials.length).toBe(2); // a & b merge; c (no emissive) is distinct
  });
});
