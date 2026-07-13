// Oracles for scripts/lib/glb.mjs — binary glTF container (C46–C48). The
// structural checks read the container spec directly (magic, version,
// lengths, chunk framing, 4-byte alignment); the differential oracle parses
// both .glb and .gltf of the same blueprint with the stock GLTFLoader and
// requires identical scene graphs. In-process, so mutation testing sees it.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGlb } from '../scripts/lib/glb.mjs';
import { buildGltf } from '../scripts/lib/gltf.mjs';
import { composeScene } from '../scripts/lib/compose.mjs';

globalThis.ProgressEvent ??= class ProgressEvent extends Event {
  constructor(type, init = {}) {
    super(type);
    Object.assign(this, init);
  }
};
const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');

const here = dirname(fileURLToPath(import.meta.url));
const diskReader = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const bp = (name, parts, extra = {}) => JSON.stringify({ blueprint: 1, name, parts, ...extra });

function scene(parts, name = 'model') {
  const result = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp(name, parts) : null));
  expect(result.ok).toBe(true);
  return result.root;
}

function parseContainer(buf) {
  const magic = buf.toString('ascii', 0, 4);
  const version = buf.readUInt32LE(4);
  const total = buf.readUInt32LE(8);
  const chunks = [];
  let o = 12;
  while (o < buf.length) {
    const len = buf.readUInt32LE(o);
    const type = buf.readUInt32LE(o + 4);
    chunks.push({ type, len, start: o + 8 });
    o += 8 + len;
  }
  return { magic, version, total, chunks };
}
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

function glbToArrayBuffer(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
function loadGltf(data) {
  return new Promise((res, rej) => new GLTFLoader().parse(data, '', res, rej));
}

describe('container structure (C47)', () => {
  // NOTE: build inside each test, not in the describe body — Stryker activates
  // a mutant during a test's run, so a buffer built at collection time would
  // be pre-mutation and hide the defect.
  const build = () => buildGlb(scene([
    { type: 'box', name: 'a', size: [1, 2, 3], translate: [4, 0, 0] },
    { type: 'sphere', name: 'b', radius: 1, material: { color: '#ff0000' } },
  ])).buffer;

  // @clause C47
  it('starts with the glTF magic, version 2, and a length equal to the file size', () => {
    const buffer = build();
    const parsed = parseContainer(buffer);
    expect(parsed.magic).toBe('glTF');
    expect(parsed.version).toBe(2);
    expect(parsed.total).toBe(buffer.length);
    // independent of the header field: the length must equal 12-byte header +
    // two 8-byte chunk headers + both chunk payloads (kills a header-length
    // mutation, which moves buffer.length in lockstep and hides otherwise)
    const independent = 12 + 8 + parsed.chunks[0].len + 8 + parsed.chunks[1].len;
    expect(parsed.total).toBe(independent);
    // exact magic bytes, and the little-endian version/length fields by hand
    expect([...buffer.subarray(0, 4)]).toEqual([0x67, 0x6c, 0x54, 0x46]);
    expect([...buffer.subarray(4, 8)]).toEqual([2, 0, 0, 0]);
  });

  // @clause C47
  it('has exactly a JSON chunk then a BIN chunk, both 4-byte aligned', () => {
    const parsed = parseContainer(build());
    expect(parsed.chunks.length).toBe(2);
    expect(parsed.chunks[0].type).toBe(JSON_CHUNK);
    expect(parsed.chunks[1].type).toBe(BIN_CHUNK);
    for (const c of parsed.chunks) expect(c.len % 4).toBe(0);
    // JSON chunk padded with spaces (0x20), BIN chunk with zeros (0x00)
    const buffer = build();
    const p = parseContainer(buffer);
    const jsonEnd = p.chunks[0].start + p.chunks[0].len;
    expect(buffer[jsonEnd - 1]).toBe(0x20); // canonical JSON never ends in a space, so this is padding
  });

  it('the JSON chunk references the buffer by length with no data URI', () => {
    const buffer = build();
    const parsed = parseContainer(buffer);
    const jsonText = buffer.toString('utf8', parsed.chunks[0].start, parsed.chunks[0].start + parsed.chunks[0].len);
    const gltf = JSON.parse(jsonText);
    expect(gltf.buffers.length).toBe(1);
    expect(gltf.buffers[0].uri).toBeUndefined();
    expect(gltf.buffers[0].byteLength).toBe(parsed.chunks[1].len - trailingZeros(buffer, parsed.chunks[1]));
  });

  it('the BIN chunk is exactly the accessor bytes (modulo alignment padding)', () => {
    const buffer = build();
    const parsed = parseContainer(buffer);
    const jsonText = buffer.toString('utf8', parsed.chunks[0].start, parsed.chunks[0].start + parsed.chunks[0].len);
    const gltf = JSON.parse(jsonText);
    const declared = gltf.buffers[0].byteLength;
    expect(parsed.chunks[1].len - declared).toBeLessThan(4); // only padding differs
    expect(parsed.chunks[1].len - declared).toBeGreaterThanOrEqual(0);
  });
});

function trailingZeros(buf, chunk) {
  let z = 0;
  for (let i = chunk.start + chunk.len - 1; i >= chunk.start && buf[i] === 0; i--) z++;
  return z;
}

describe('same scene as .gltf (C47)', () => {
  const parts = [
    { type: 'box', name: 'crate', size: [1, 1, 1], translate: [2, 0, 0] },
    { type: 'array', name: 'row', mode: 'linear', count: 3, offset: [1, 0, 0], child: { type: 'sphere', name: 'ball', radius: 0.3 } },
  ];

  // @clause C47
  it('GLTFLoader parses .glb and .gltf of the same blueprint to identical node names and mesh counts', async () => {
    const root = scene(parts);
    const glb = buildGlb(root);
    const gltf = buildGltf(root);
    const glbScene = (await loadGltf(glbToArrayBuffer(glb.buffer))).scene;
    const gltfScene = (await loadGltf(gltf.json)).scene;
    const names = (s) => {
      const out = [];
      s.traverse((o) => o.name && out.push(o.name));
      return out.sort();
    };
    const meshes = (s) => {
      let n = 0;
      s.traverse((o) => o.isMesh && n++);
      return n;
    };
    expect(names(glbScene)).toEqual(names(gltfScene));
    expect(meshes(glbScene)).toBe(meshes(gltfScene));
    expect(glb.stats).toEqual(gltf.stats);
    // the array's copies survived into the binary
    expect(names(glbScene)).toContain('ball_0');
    expect(names(glbScene)).toContain('ball_2');
  });
});

describe('determinism and golden (C48)', () => {
  // @clause C48
  it('builds byte-identical binaries twice', () => {
    const root = scene([{ type: 'torus', name: 't', radius: 2, tube: 0.4, rotate: [15, 30, 45] }]);
    expect(buildGlb(root).buffer.equals(buildGlb(root).buffer)).toBe(true);
  });

  // @clause C48
  it('matches the committed golden .glb', () => {
    const result = composeScene(join(here, 'fixtures', 'showcase', 'showcase.blueprint.json'), diskReader);
    expect(result.ok).toBe(true);
    const { buffer } = buildGlb(result.root);
    const golden = readFileSync(join(here, 'goldens', 'showcase.glb'));
    expect(buffer.equals(golden)).toBe(true);
  });
});

// --- v0.6 textures in the binary container (C88) --------------------------------

import { generatePattern, sniffImage } from '../scripts/lib/texture.mjs';

describe('textured GLB (C88)', () => {
  const texturedScene = (texture) => {
    const bp = JSON.stringify({
      blueprint: 1, name: 'm',
      parts: [{ type: 'box', name: 'crate', size: [1, 1, 1], material: { texture } }],
    });
    const r = composeScene('/m/m.json', (p) => (p === '/m/m.json' ? bp : null));
    expect(r.ok).toBe(true);
    return r.root;
  };

  function parseGlb(buf) {
    const jsonLen = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    const binStart = 20 + jsonLen + 8;
    return { json, bin: buf.subarray(binStart) };
  }

  // @clause C88
  it('packs the image into the BIN chunk as a bufferView whose bytes are exactly the generated PNG', () => {
    const CHECKER = { pattern: 'checker', size: 8, tiles: 2, colors: ['#ff0000', '#0000ff'] };
    const { buffer } = buildGlb(texturedScene(CHECKER));
    const { json, bin } = parseGlb(buffer);
    expect(json.images).toHaveLength(1);
    expect(json.images[0].uri).toBeUndefined(); // in the container, not a data URI
    expect(json.images[0].mimeType).toBe('image/png');
    const view = json.bufferViews[json.images[0].bufferView];
    const bytes = bin.subarray(view.byteOffset, view.byteOffset + view.byteLength);
    expect(sniffImage(bytes)).toBe('image/png');
    expect(Buffer.from(bytes).equals(generatePattern(CHECKER).bytes)).toBe(true);
    // the texture chain resolves inside the binary too
    const tex = json.materials[0].pbrMetallicRoughness.baseColorTexture;
    expect(json.textures[tex.index].source).toBe(0);
  });

  // @clause C48
  it('a textured .glb is byte-deterministic on repeat', () => {
    const noise = { pattern: 'noise', size: 16, seed: 3 };
    expect(buildGlb(texturedScene(noise)).buffer.equals(buildGlb(texturedScene(noise)).buffer)).toBe(true);
  });
});
