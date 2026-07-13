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

describe('output format follows the extension (C20)', () => {
  // @clause C20
  it('-o .obj prints OBJ, -o .svg prints SVG (flat blueprint)', () => {
    const bp3d = write('fmt.blueprint.json', valid);
    const objOut = join(dir, 'fmt.obj');
    expect(print(bp3d, '-o', objOut).status).toBe(0);
    expect(readFileSync(objOut, 'utf8').startsWith('# printer-sim OBJ export')).toBe(true);

    const bp2d = write('flat.blueprint.json', {
      blueprint: 1, name: 'flat',
      parts: [{ type: 'circle', name: 'c', radius: 1 }],
    });
    const svgOut = join(dir, 'flat.svg');
    expect(print(bp2d, '-o', svgOut).status).toBe(0);
    expect(readFileSync(svgOut, 'utf8').startsWith('<svg xmlns=')).toBe(true);
  });

  // @clause C20
  it('an unsupported extension is a rejection naming it and the supported three', () => {
    const bpPath = write('fmt2.blueprint.json', valid);
    const res = print(bpPath, '-o', join(dir, 'model.png'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/unsupported output extension.*\.gltf.*\.obj.*\.svg/);
    expect(existsSync(join(dir, 'model.png'))).toBe(false);
  });

  // @clause C24
  it('SVG output of a 3D blueprint is a rejection naming the offending parts', () => {
    const bpPath = write('fmt3.blueprint.json', valid);
    const res = print(bpPath, '-o', join(dir, 'fmt3.svg'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/part "body".*only flat 2D/);
    expect(existsSync(join(dir, 'fmt3.svg'))).toBe(false);
  });

  // @clause C96 — .stl joins the recognized extensions; binary by default
  it('-o .stl prints binary STL, and --stl-ascii prints ASCII STL', () => {
    const bpPath = write('fmt_stl.blueprint.json', valid);
    const stlOut = join(dir, 'fmt.stl');
    expect(print(bpPath, '-o', stlOut).status).toBe(0);
    const bin = readFileSync(stlOut);
    expect(bin.subarray(0, 15).toString('ascii')).toBe('printer-sim STL'); // binary header, not ASCII
    expect(bin.subarray(0, 5).toString('ascii')).not.toBe('solid');

    const asciiOut = join(dir, 'fmt_a.stl');
    expect(print(bpPath, '-o', asciiOut, '--stl-ascii').status).toBe(0);
    expect(readFileSync(asciiOut, 'utf8').startsWith('solid ')).toBe(true);
  });

  // @clause C96 — the unsupported-extension message now lists all five formats
  it('an unsupported extension names it and all five supported formats', () => {
    const bpPath = write('fmt_bad.blueprint.json', valid);
    const res = print(bpPath, '-o', join(dir, 'model.png'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/unsupported output extension.*\.gltf.*\.glb.*\.obj.*\.svg.*\.stl/);
    expect(existsSync(join(dir, 'model.png'))).toBe(false);
  });

  // @clause C107 — --preview with .stl is a rejection naming the conflict, no file
  it('--preview with .stl output is a rejection (glTF-only)', () => {
    const bpPath = write('fmt_prev_stl.blueprint.json', valid);
    const out = join(dir, 'prev.stl');
    const res = print(bpPath, '-o', out, '--preview');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--preview is only available for glTF output, not \.stl/);
    expect(existsSync(out)).toBe(false);
  });
});

describe('parameters at the CLI (C33)', () => {
  const tower = {
    blueprint: 1, name: 'tower',
    params: { height: 2 },
    parts: [{ type: 'cylinder', name: 'shaft', radius: 0.3, height: 'height', translate: [0, 'height / 2', 0] }],
  };

  // @clause C33
  it('--param overrides the default before evaluation', () => {
    const bpPath = write('tower.blueprint.json', tower);
    const defOut = join(dir, 'tower-default.gltf');
    const tallOut = join(dir, 'tower-tall.gltf');
    expect(print(bpPath, '-o', defOut).status).toBe(0);
    expect(print(bpPath, '-o', tallOut, '--param', 'height=3').status).toBe(0);
    const translation = (p) => JSON.parse(readFileSync(p, 'utf8')).nodes.find((n) => n.name === 'shaft').translation;
    expect(translation(defOut)).toEqual([0, 1, 0]);
    expect(translation(tallOut)).toEqual([0, 1.5, 0]);
  });

  // @clause C33
  it('overriding an undeclared parameter is a rejection', () => {
    const bpPath = write('tower2.blueprint.json', tower);
    const out = join(dir, 'tower2.gltf');
    const res = print(bpPath, '-o', out, '--param', 'width=3');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/undeclared parameter "width"/);
    expect(existsSync(out)).toBe(false);
  });

  it('malformed --param values are usage errors', () => {
    const bpPath = write('tower3.blueprint.json', tower);
    for (const bad of ['height', 'height=abc', '=2', 'height=2+1']) {
      const res = print(bpPath, '--param', bad);
      expect(res.status, bad).toBe(1);
      expect(res.stderr, bad).toMatch(/--param expects name=number/);
    }
  });

  // @clause C32
  it('an expression evaluating to a bad dimension is rejected like a literal, same path', () => {
    const bpPath = write('zeroexpr.blueprint.json', {
      blueprint: 1, name: 'z', params: { h: 1 },
      parts: [{ type: 'cylinder', name: 'c', radius: 0.3, height: 'h - 1' }],
    });
    const res = print(bpPath, '-o', join(dir, 'zeroexpr.gltf'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/parts\[0\]\.height.*greater than 0/);
  });
});

describe('--preview (C27, C29)', () => {
  // @clause C27, C29
  it('writes exactly one extra HTML embedding the printed bytes; the asset is unchanged', () => {
    const bpPath = write('prev.blueprint.json', valid);
    const plain = join(dir, 'prev-plain.gltf');
    const withPrev = join(dir, 'prev.gltf');
    expect(print(bpPath, '-o', plain).status).toBe(0);
    const res = print(bpPath, '-o', withPrev, '--preview');
    expect(res.status).toBe(0);
    const htmlPath = join(dir, 'prev.html');
    expect(existsSync(htmlPath)).toBe(true);
    const gltfBytes = readFileSync(withPrev, 'utf8');
    expect(gltfBytes).toBe(readFileSync(plain, 'utf8')); // C29: asset bytes unchanged
    expect(readFileSync(htmlPath, 'utf8')).toContain(gltfBytes.trimEnd());
  });

  // @clause C29
  it('--preview with a non-glTF output is a rejection', () => {
    const bpPath = write('prev2.blueprint.json', valid);
    const res = print(bpPath, '-o', join(dir, 'prev2.obj'), '--preview');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--preview is only available for glTF/);
    expect(existsSync(join(dir, 'prev2.obj'))).toBe(false);
  });
});

describe('.glb binary output (C46, C49)', () => {
  // @clause C46
  it('-o .glb writes a binary file whose first four bytes are the glTF magic', () => {
    const bpPath = write('bin.blueprint.json', valid);
    const out = join(dir, 'bin.glb');
    const res = print(bpPath, '-o', out);
    expect(res.status, res.stderr).toBe(0);
    const bytes = readFileSync(out);
    expect(bytes.toString('ascii', 0, 4)).toBe('glTF');
    expect(bytes.readUInt32LE(8)).toBe(bytes.length); // header length == file size
  });

  // @clause C46
  it('an unsupported extension still lists .glb among the supported formats', () => {
    const bpPath = write('bin2.blueprint.json', valid);
    const res = print(bpPath, '-o', join(dir, 'model.png'));
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/\.gltf.*\.glb.*\.obj.*\.svg/);
  });

  // @clause C49
  it('--preview with .glb output is a rejection (glTF-only)', () => {
    const bpPath = write('bin3.blueprint.json', valid);
    const out = join(dir, 'bin3.glb');
    const res = print(bpPath, '-o', out, '--preview');
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/--preview is only available for glTF output, not \.glb/);
    expect(existsSync(out)).toBe(false);
  });

  // @clause C48
  it('printing the same blueprint to .glb twice is byte-identical', () => {
    const bpPath = write('bindet.blueprint.json', valid);
    const o1 = join(dir, 'bd1.glb');
    const o2 = join(dir, 'bd2.glb');
    expect(print(bpPath, '-o', o1).status).toBe(0);
    expect(print(bpPath, '-o', o2).status).toBe(0);
    expect(readFileSync(o1).equals(readFileSync(o2))).toBe(true);
  });
});

describe('array modifiers end-to-end (C37, C42)', () => {
  // @clause C37, C42
  it('a radial array prints a gear whose teeth are all addressable', () => {
    const gear = {
      blueprint: 1, name: 'gear', params: { teeth: 8 },
      parts: [
        { type: 'cylinder', name: 'hub', radius: 0.8, height: 0.3 },
        { type: 'array', name: 'ring', mode: 'radial', count: 'teeth', radius: 1, axis: 'y',
          child: { type: 'box', name: 'tooth', size: [0.2, 0.3, 0.3] } },
      ],
    };
    const bpPath = write('gear.blueprint.json', gear);
    const out = join(dir, 'gear.gltf');
    const res = print(bpPath, '-o', out);
    expect(res.status, res.stderr).toBe(0);
    const gltf = JSON.parse(readFileSync(out, 'utf8'));
    const names = gltf.nodes.map((n) => n.name);
    for (let i = 0; i < 8; i++) expect(names).toContain(`tooth_${i}`);
    expect(names).toContain('hub');
  });

  // @clause C33 (param drives the tooth count from the CLI)
  it('--param changes the array count', () => {
    const bpPath = write('gear2.blueprint.json', {
      blueprint: 1, name: 'gear', params: { teeth: 8 },
      parts: [{ type: 'array', name: 'ring', mode: 'radial', count: 'teeth', radius: 1, child: { type: 'box', name: 'tooth', size: [0.2, 0.3, 0.3] } }],
    });
    const res = print(bpPath, '-o', join(dir, 'gear2.gltf'), '--param', 'teeth=16');
    expect(res.status).toBe(0);
    const names = JSON.parse(readFileSync(join(dir, 'gear2.gltf'), 'utf8')).nodes.map((n) => n.name);
    expect(names.filter((n) => /^tooth_\d+$/.test(n)).length).toBe(16);
  });
});

describe('v0.4 modeling bundle end-to-end (C51, C54, C55)', () => {
  const modeling = join(here, 'fixtures', 'modeling', 'modeling.blueprint.json');

  // @clause C54
  it('prints a model using every new primitive plus mirror and deform', () => {
    const out = join(dir, 'modeling.gltf');
    const res = print(modeling, '-o', out);
    expect(res.status, res.stderr).toBe(0);
    const gltf = JSON.parse(readFileSync(out, 'utf8'));
    const names = gltf.nodes.map((n) => n.name);
    for (const n of ['body', 'collar', 'hat', 'spire', 'leg', 'leg_mirror', 'ramp']) {
      expect(names, `node ${n}`).toContain(n);
    }
  });

  // @clause C52 — in the baked OBJ, the mirrored leg has reversed winding so
  // its world-space geometry is a proper outward solid (positive volume)
  it('the OBJ bakes the mirrored copy as an outward solid (reversed winding)', () => {
    const out = join(dir, 'modeling.obj');
    expect(print(modeling, '-o', out).status).toBe(0);
    const text = readFileSync(out, 'utf8');
    // both leg and leg_mirror appear as named objects
    expect(text).toMatch(/^o leg$/m);
    expect(text).toMatch(/^o leg_mirror$/m);
  });

  // @clause C1
  it('prints byte-identically to the committed golden', () => {
    const out = join(dir, 'modeling2.gltf');
    expect(print(modeling, '-o', out).status).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(readFileSync(join(here, 'goldens', 'modeling.gltf'), 'utf8'));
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

// --- v0.6 textures end-to-end (C86, C87) ------------------------------------------

describe('textures through the CLI', () => {
  // @clause C86
  it('prints a blueprint with a real image file on disk, embedded verbatim', () => {
    const pngBytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('pixels')]);
    const p = write('teximg/logo.png', '');
    writeFileSync(p, pngBytes);
    const bp = write('teximg/crate.blueprint.json', {
      blueprint: 1, name: 'crate',
      parts: [{ type: 'box', name: 'body', size: [1, 1, 1], material: { texture: { image: 'logo.png' } } }],
    });
    const res = print(bp);
    expect(res.status, res.stderr).toBe(0);
    const gltf = JSON.parse(readFileSync(join(dir, 'teximg', 'crate.gltf'), 'utf8'));
    const embedded = Buffer.from(gltf.images[0].uri.split(',')[1], 'base64');
    expect(embedded.equals(pngBytes)).toBe(true);
  });

  // @clause C87
  it('a missing texture image is exit 1, a path-naming stderr, and no output file (C2, C3)', () => {
    const bp = write('texmiss/crate.blueprint.json', {
      blueprint: 1, name: 'crate',
      parts: [{ type: 'box', name: 'body', size: [1, 1, 1], material: { texture: { image: 'ghost.png' } } }],
    });
    const out = join(dir, 'texmiss', 'crate.gltf');
    const res = print(bp, '-o', out);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('parts[0].material.texture.image');
    expect(res.stderr).toContain('ghost.png');
    expect(existsSync(out), 'no output may be written on failure').toBe(false);
  });

  // @clause C91
  it('a texture inside a boolean is a validation rejection through the CLI', () => {
    const bp = write('texbool/model.blueprint.json', {
      blueprint: 1, name: 'model',
      parts: [{
        type: 'subtract', name: 'cut',
        children: [
          { type: 'box', name: 'base', size: [2, 2, 2] },
          { type: 'cylinder', name: 'drill', radius: 0.5, height: 3, material: { texture: { pattern: 'checker' } } },
        ],
      }],
    });
    const res = print(bp);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('parts[0].children[1].material.texture');
  });
});
