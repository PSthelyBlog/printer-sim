// Oracles for scripts/lib/preview.mjs (C27–C29): the emitted page embeds the
// exact printed glTF (double-click-openable from disk), pins the Three.js
// version the suite verifies against, contains no template residue, and is
// deterministic. Browser-load behavior is verified interactively at the
// verify phase (spec R4).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPreview, THREE_VERSION } from '../scripts/lib/preview.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const bp = (name, parts) => JSON.stringify({ blueprint: 1, name, parts });

function gltfJson(parts, name = 'model') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return buildGltf(result.root).json;
}

const extractModel = (html) => /<script type="application\/json" id="model">\n([\s\S]*?)\n<\/script>/.exec(html)[1];

describe('embedded model (C27)', () => {
  // @clause C27
  it('embeds the printed glTF byte-for-byte (modulo the mandatory < escape)', () => {
    const json = gltfJson([{ type: 'box', name: 'b', size: [1, 1, 1] }]);
    const html = buildPreview(json, { title: 'box' });
    // byte-for-byte modulo surrounding whitespace (our glTF contains no '<')
    expect(extractModel(html).trimEnd()).toBe(json.trimEnd());
    expect(JSON.parse(extractModel(html)).asset.version).toBe('2.0');
  });

  // @clause C27
  it('a </script> inside a part name cannot break out of the embed block', () => {
    const json = gltfJson([{ type: 'box', name: 'x</script><script>alert(1)', size: [1, 1, 1] }]);
    const html = buildPreview(json, { title: 't' });
    // exactly three script blocks: importmap, model, module
    expect((html.match(/<\/script>/g) ?? []).length).toBe(3);
    expect(JSON.parse(extractModel(html)).nodes.some((n) => n.name.includes('</script>'))).toBe(true);
  });

  // @clause C27
  it('only Three.js loads from a CDN, pinned to the tested version', () => {
    const html = buildPreview(gltfJson([{ type: 'box', name: 'b', size: [1, 1, 1] }]), {});
    const urls = [...html.matchAll(/https:\/\/[^"' ]+/g)].map((m) => m[0]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toContain(`three@${THREE_VERSION}`);
    }
    // and the pin matches the version the test suite runs against
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    expect(pkg.devDependencies.three).toContain(THREE_VERSION);
  });
});

describe('page structure (C28)', () => {
  const html = buildPreview(gltfJson([{ type: 'box', name: 'b', size: [1, 1, 1] }]), { title: 'my <model> & co' });

  // @clause C28
  it('wires framing, controls, lights, and grid', () => {
    expect(html).toContain('OrbitControls');
    expect(html).toContain('getBoundingSphere');
    expect(html).toContain('HemisphereLight');
    expect(html).toContain('DirectionalLight');
    expect(html).toContain('GridHelper');
    expect(html).toContain('GLTFLoader');
  });

  // @clause C28 — a PBR environment so metallic materials (metalness > 0)
  // reflect something instead of rendering black in the preview
  it('installs a neutral PMREM environment for PBR reflectance', () => {
    expect(html).toContain('RoomEnvironment');
    expect(html).toContain('PMREMGenerator');
    expect(html).toContain('scene.environment');
    // the addon import still resolves through the pinned CDN importmap, adding
    // no new external origin (C27)
    const urls = [...html.matchAll(/https:\/\/[^"' ]+/g)].map((m) => m[0]);
    for (const url of urls) expect(url).toContain(`three@${THREE_VERSION}`);
  });

  it('escapes the title and leaves no template residue', () => {
    expect(html).toContain('my &lt;model&gt; &amp; co');
    expect(html).not.toContain('my <model>');
    expect(html).not.toContain('${');
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
  });

  // @clause C1
  it('is deterministic', () => {
    const json = gltfJson([{ type: 'torus', name: 't', radius: 2, tube: 0.4 }]);
    expect(buildPreview(json, { title: 'x' })).toBe(buildPreview(json, { title: 'x' }));
  });
});
