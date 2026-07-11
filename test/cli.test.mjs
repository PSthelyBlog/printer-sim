// End-to-end oracles for the printer CLI (scripts/print.mjs): success path,
// every rejection class observable at the process boundary (exit code,
// stderr content, and — critically — no output file, C2/C3), determinism
// across runs (C1), and the committed golden master.

import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'scripts', 'print.mjs');

let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'printer-sim-'));
});

function print(...args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

function write(name, doc) {
  const p = join(dir, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return p;
}

const valid = {
  blueprint: 1,
  name: 'widget',
  parts: [
    { type: 'box', name: 'body', size: [2, 1, 1] },
    { type: 'cylinder', name: 'knob', radius: 0.2, height: 0.5, translate: [0, 0.75, 0] },
  ],
};

describe('success path', () => {
  it('prints a .gltf next to the blueprint by default and reports stats', () => {
    const bp = write('widget.blueprint.json', valid);
    const res = print(bp);
    expect(res.status, res.stderr).toBe(0);
    const out = join(dir, 'widget.gltf');
    expect(existsSync(out)).toBe(true);
    expect(res.stdout).toContain('widget.gltf');
    expect(res.stdout).toMatch(/\d+ nodes, \d+ meshes, \d+ vertices, \d+ triangles/);
    expect(JSON.parse(readFileSync(out, 'utf8')).asset.version).toBe('2.0');
  });

  it('honors -o including creating parent directories (assets/ convention, C19)', () => {
    const bp = write('widget2.blueprint.json', valid);
    const out = join(dir, 'assets', 'widget', 'widget.gltf');
    const res = print(bp, '-o', out);
    expect(res.status).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  // @clause C1
  it('printing the same blueprint twice produces byte-identical output', () => {
    const bp = write('det.blueprint.json', valid);
    const o1 = join(dir, 'det1.gltf');
    const o2 = join(dir, 'det2.gltf');
    expect(print(bp, '-o', o1).status).toBe(0);
    expect(print(bp, '-o', o2).status).toBe(0);
    expect(readFileSync(o1)).toEqual(readFileSync(o2));
  });
});

describe('rejections: exit 1, path-precise stderr, no output file (C2, C3)', () => {
  function expectRejected(bpPath, outPath, stderrRe) {
    const res = print(bpPath, '-o', outPath);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(stderrRe);
    expect(existsSync(outPath), 'no output may be written on failure').toBe(false);
    expect(existsSync(`${outPath}.tmp`), 'no partial temp file may remain').toBe(false);
  }

  // @clause C2, C3, C4
  it('zero dimension: rejected at its JSON path', () => {
    const bp = write('zero.json', { blueprint: 1, name: 'z', parts: [{ type: 'box', name: 'b', size: [1, 0, 1] }] });
    expectRejected(bp, join(dir, 'zero.gltf'), /parts\[0\]\.size\[1\].*greater than 0/);
  });

  // @clause C2, C3
  it('unknown field: rejected naming the field path', () => {
    const bp = write('unk.json', { blueprint: 1, name: 'u', parts: [{ type: 'box', name: 'b', size: [1, 1, 1], glow: true }] });
    expectRejected(bp, join(dir, 'unk.gltf'), /parts\[0\]\.glow.*unknown field/);
  });

  // @clause C6
  it('duplicate part names: rejected naming the duplicate', () => {
    const bp = write('dup.json', {
      blueprint: 1, name: 'd',
      parts: [{ type: 'box', name: 'wheel', size: [1, 1, 1] }, { type: 'sphere', name: 'wheel', radius: 1 }],
    });
    expectRejected(bp, join(dir, 'dup.gltf'), /duplicate part name "wheel"/);
  });

  // @clause C9
  it('reference cycle: rejected listing the file chain', () => {
    write('cycle/a.json', { blueprint: 1, name: 'a', parts: [{ type: 'ref', name: 'rb', file: 'b.json' }] });
    const a = join(dir, 'cycle', 'a.json');
    write('cycle/b.json', { blueprint: 1, name: 'b', parts: [{ type: 'ref', name: 'ra', file: 'a.json' }] });
    expectRejected(a, join(dir, 'cycle.gltf'), /reference cycle:.*a\.json -> .*b\.json -> .*a\.json/);
  });

  // @clause C10
  it('missing sub-model: rejected naming the referencing blueprint and missing path', () => {
    const bp = write('orphan.json', { blueprint: 1, name: 'o', parts: [{ type: 'ref', name: 'r', file: 'ghost.json' }] });
    const res = print(bp, '-o', join(dir, 'orphan.gltf'));
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('orphan.json');
    expect(res.stderr).toContain('ghost.json');
    expect(res.stderr).toMatch(/not found/);
    expect(existsSync(join(dir, 'orphan.gltf'))).toBe(false);
  });

  it('invalid JSON and missing input file are rejected', () => {
    const bad = write('badjson.json', '{ nope');
    expectRejected(bad, join(dir, 'badjson.gltf'), /invalid JSON/);
    const res = print(join(dir, 'does-not-exist.json'), '-o', join(dir, 'x.gltf'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/not found/);
  });

  it('no arguments: usage error', () => {
    const res = print();
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('usage');
  });

  // @clause C2, C3
  it('a directory as input is a clean one-line rejection, not a crash', () => {
    const res = print(dir, '-o', join(dir, 'dir.gltf'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/^error: .*: \$: .*not found/);
    expect(res.stderr).not.toMatch(/at .*\(node:/); // no stack trace
    expect(existsSync(join(dir, 'dir.gltf'))).toBe(false);
  });

  // @clause C10
  it('a ref pointing at a directory is a clean rejection naming both sides', () => {
    mkdirSync(join(dir, 'refdir', 'wheel'), { recursive: true });
    const bpPath = write('refdir/main.json', {
      blueprint: 1, name: 'm',
      parts: [{ type: 'ref', name: 'r', file: 'wheel' }],
    });
    const res = print(bpPath, '-o', join(dir, 'refdir.gltf'));
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('main.json');
    expect(res.stderr).toMatch(/not found/);
    expect(existsSync(join(dir, 'refdir.gltf'))).toBe(false);
  });
});

describe('golden master (C1 across code changes)', () => {
  // @clause C1, C16
  it('the committed fixture prints byte-identically to the committed golden', () => {
    const fixture = join(here, 'fixtures', 'showcase', 'showcase.blueprint.json');
    const golden = join(here, 'goldens', 'showcase.gltf');
    const out = join(dir, 'showcase.gltf');
    const res = print(fixture, '-o', out);
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(readFileSync(golden, 'utf8'));
  });
});
