// Oracles for scripts/lib/texture.mjs. The decode path is INDEPENDENT of the
// encoder: PNG chunks are walked by hand, CRCs are recomputed bit-by-bit (no
// table, unlike the implementation), and the zlib stream is inflated with
// node:zlib (dev-side only — the engine itself never imports zlib, pinned
// below). Pixel oracles assert the C83 closed forms at computed coordinates.

import { describe, it, expect } from 'vitest';
import { inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import {
  checkTexture, generatePattern, rasterizePattern, encodePng, zlibStored,
  crc32, adler32, sniffImage, textureKey, resolveTexture, mulberry32,
  PATTERN_TYPES, MAX_TEXTURE_SIZE, MAX_IMAGE_FILE_BYTES, DEFAULTS,
} from '../scripts/lib/texture.mjs';

// --- independent decode helpers ---------------------------------------------

// bit-by-bit CRC-32 (no lookup table — implementation-independent)
function crc32Slow(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

// Walk a PNG by hand: signature + chunks, verifying every CRC independently.
function parsePng(bytes) {
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [];
  let o = 8;
  while (o < bytes.length) {
    const length = bytes.readUInt32BE(o);
    const type = bytes.subarray(o + 4, o + 8).toString('ascii');
    const data = bytes.subarray(o + 8, o + 8 + length);
    const crc = bytes.readUInt32BE(o + 8 + length);
    expect(crc, `${type} crc`).toBe(crc32Slow(bytes.subarray(o + 4, o + 8 + length)));
    chunks.push({ type, data });
    o += 12 + length;
  }
  return chunks;
}

// Full independent decode to RGB pixels: parse chunks, inflate IDAT with
// node:zlib, require filter 0 on every scanline, return { size, pixels }.
function decodePng(bytes) {
  const chunks = parsePng(bytes);
  expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
  const ihdr = chunks[0].data;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  expect(width).toBe(height);
  expect(ihdr[8]).toBe(8); // bit depth
  expect(ihdr[9]).toBe(2); // truecolor RGB
  expect(ihdr[10]).toBe(0);
  expect(ihdr[11]).toBe(0);
  expect(ihdr[12]).toBe(0); // no interlace
  const raw = inflateSync(chunks[1].data);
  const stride = width * 3;
  expect(raw.length).toBe(height * (stride + 1));
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)]).toBe(0); // filter 0 on every scanline
    raw.copy(pixels, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
  }
  return { size: width, pixels };
}

function pixelAt({ pixels, size }, px, py) {
  const o = (py * size + px) * 3;
  return [pixels[o], pixels[o + 1], pixels[o + 2]];
}

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const RB = { colors: ['#ff0000', '#0000ff'] };

// --- checksums & container ----------------------------------------------------

describe('checksums and PNG container (C83, C84)', () => {
  it('crc32 and adler32 match published test vectors', () => {
    expect(crc32(Buffer.from('IEND', 'ascii'))).toBe(0xae426082);
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
    expect(adler32(Buffer.from('Wikipedia', 'ascii'))).toBe(0x11e60398);
  });

  it('zlibStored streams inflate back byte-identical, across the 65535 stored-block boundary', () => {
    for (const n of [1, 100, 65535, 65536, 140000]) {
      const raw = Buffer.alloc(n);
      for (let i = 0; i < n; i++) raw[i] = (i * 7 + 13) & 0xff;
      expect(inflateSync(zlibStored(raw)).equals(raw)).toBe(true);
    }
  });

  // @clause C83
  it('encodePng emits a structurally valid PNG (chunk grammar, independent CRCs, IHDR fields)', () => {
    const { size, pixels } = rasterizePattern({ pattern: 'checker', size: 10, tiles: 2, ...RB });
    const decoded = decodePng(encodePng(size, pixels));
    expect(decoded.size).toBe(10);
    expect([...decoded.pixels]).toEqual([...pixels]);
  });

  // @clause C84
  it('the same declaration generates byte-identical PNGs on repeat, and the engine never imports zlib', () => {
    const tex = { pattern: 'noise', size: 32, seed: 7, ...RB };
    const a = generatePattern(tex);
    const b = generatePattern(tex);
    expect(a.bytes.equals(b.bytes)).toBe(true);
    expect(a.mimeType).toBe('image/png');
    // C84's across-Node-versions promise rests on not using zlib's compressor.
    // Guard the guard: the sibling stored-block encoder must be present, so an
    // empty/renamed file can't green this vacuously — and the module import
    // of node:zlib must not be.
    const source = readFileSync(new URL('../scripts/lib/texture.mjs', import.meta.url), 'utf8');
    expect(source).toContain('function zlibStored'); // the owned encoder exists here
    expect(source).not.toMatch(/from\s+['"]node:zlib['"]|require\(['"]zlib/); // the module is never imported
  });
});

// --- pattern pixels (C83, C85) --------------------------------------------------

describe('pattern pixels are the C83 closed forms', () => {
  // @clause C83
  it('checker: cell (i,j) is colors[(i+j)%2], boundaries at exact pixel columns (non-divisible size)', () => {
    const img = decodePng(generatePattern({ pattern: 'checker', size: 10, tiles: 4, ...RB }).bytes);
    // cell index = floor(px·tiles/size): cell k's first pixel is ceil(k·10/4),
    // so the spans are [0,3), [3,5), [5,8), [8,10)
    const cellOf = (p) => Math.floor((p * 4) / 10);
    for (const [px, py] of [[0, 0], [1, 0], [2, 0], [4, 9], [5, 5], [6, 2], [7, 7], [9, 9], [2, 4], [4, 2]]) {
      const expected = (cellOf(px) + cellOf(py)) % 2 === 0 ? RED : BLUE;
      expect(pixelAt(img, px, py), `pixel (${px},${py})`).toEqual(expected);
    }
    // boundary exactness: px=2 is still cell 0, px=3 is cell 1
    expect(pixelAt(img, 2, 0)).toEqual(RED);
    expect(pixelAt(img, 3, 0)).toEqual(BLUE);
  });

  // @clause C83
  it('stripes run ALONG the declared direction and alternate perpendicular to it', () => {
    const h = decodePng(generatePattern({ pattern: 'stripes', size: 8, tiles: 4, direction: 'horizontal', ...RB }).bytes);
    // horizontal bands: row band = floor(py*4/8), constant across a row
    for (let px = 0; px < 8; px++) {
      expect(pixelAt(h, px, 0)).toEqual(RED);
      expect(pixelAt(h, px, 2)).toEqual(BLUE);
      expect(pixelAt(h, px, 4)).toEqual(RED);
      expect(pixelAt(h, px, 7)).toEqual(BLUE);
    }
    const v = decodePng(generatePattern({ pattern: 'stripes', size: 8, tiles: 4, direction: 'vertical', ...RB }).bytes);
    for (let py = 0; py < 8; py++) {
      expect(pixelAt(v, 0, py)).toEqual(RED);
      expect(pixelAt(v, 3, py)).toEqual(BLUE);
    }
  });

  // @clause C83
  it('gradient: endpoints exactly the declared colors, midpoint the exact rounded lerp', () => {
    const img = decodePng(generatePattern({ pattern: 'gradient', size: 5, direction: 'horizontal', ...RB }).bytes);
    expect(pixelAt(img, 0, 0)).toEqual(RED);
    expect(pixelAt(img, 4, 4)).toEqual(BLUE);
    // t = 2/4 = 0.5 → round(255*0.5) = 128 red, 128 blue
    expect(pixelAt(img, 2, 3)).toEqual([128, 0, 128]);
    // vertical: varies along y instead
    const vert = decodePng(generatePattern({ pattern: 'gradient', size: 5, direction: 'vertical', ...RB }).bytes);
    expect(pixelAt(vert, 3, 0)).toEqual(RED);
    expect(pixelAt(vert, 3, 4)).toEqual(BLUE);
  });

  // @clause C85
  it('noise: same seed ⇒ identical pixels; different seed ⇒ different pixels; all inside the color envelope', () => {
    const a1 = generatePattern({ pattern: 'noise', size: 16, seed: 42, ...RB });
    const a2 = generatePattern({ pattern: 'noise', size: 16, seed: 42, ...RB });
    const b = generatePattern({ pattern: 'noise', size: 16, seed: 43, ...RB });
    expect(a1.bytes.equals(a2.bytes)).toBe(true);
    expect(a1.bytes.equals(b.bytes)).toBe(false);
    const img = decodePng(a1.bytes);
    let sawMid = false;
    for (let i = 0; i < img.pixels.length; i += 3) {
      const [r, g, b] = [img.pixels[i], img.pixels[i + 1], img.pixels[i + 2]];
      expect(g).toBe(0); // green stays 0 between pure red and pure blue
      // every pixel is an exact lerp between #ff0000 and #0000ff:
      // r = round(255(1-v)), b = round(255v) ⇒ r + b ∈ {254, 255, 256}
      expect(Math.abs(r + b - 255)).toBeLessThanOrEqual(1);
      if (r > 32 && b > 32) sawMid = true;
    }
    expect(sawMid).toBe(true); // the noise actually interpolates, not a 2-color checker
  });

  it('mulberry32 is a pure function of its seed', () => {
    const r1 = mulberry32(123);
    const r2 = mulberry32(123);
    const seq1 = [r1(), r1(), r1()];
    const seq2 = [r2(), r2(), r2()];
    expect(seq1).toEqual(seq2);
    for (const v of seq1) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

// --- validation (C92, C93) -------------------------------------------------------

describe('checkTexture (C92, C93)', () => {
  const check = (tex, opts) => {
    const errors = [];
    checkTexture(tex, 'parts[0].material.texture', errors, opts);
    return errors;
  };

  // @clause C93
  it('accepts each bare pattern kind and a bare image declaration', () => {
    for (const pattern of PATTERN_TYPES) expect(check({ pattern })).toEqual([]);
    expect(check({ image: 'wood.png' })).toEqual([]);
  });

  // @clause C93
  it('rejects neither/both of pattern and image, unknown kinds, and non-objects — naming the path', () => {
    expect(check({})[0].message).toContain('exactly one');
    expect(check({ pattern: 'checker', image: 'x.png' })[0].message).toContain('exactly one');
    expect(check({ pattern: 'plaid' })[0]).toMatchObject({ path: 'parts[0].material.texture.pattern' });
    expect(check('checker')[0].path).toBe('parts[0].material.texture');
    expect(check(null)[0].path).toBe('parts[0].material.texture');
  });

  // @clause C93
  it('rejects a field the declared kind does not take, naming that field', () => {
    expect(check({ pattern: 'checker', direction: 'horizontal' })[0].path).toBe('parts[0].material.texture.direction');
    expect(check({ pattern: 'gradient', tiles: 4 })[0].path).toBe('parts[0].material.texture.tiles');
    expect(check({ pattern: 'checker', seed: 3 })[0].path).toBe('parts[0].material.texture.seed');
    expect(check({ image: 'a.png', size: 64 })[0].path).toBe('parts[0].material.texture.size');
  });

  // @clause C93
  it('rejects malformed colors, non-integer/non-positive tiles, fractional seeds, unknown directions', () => {
    expect(check({ pattern: 'checker', colors: ['#ff0000'] })[0].path).toContain('.colors');
    expect(check({ pattern: 'checker', colors: ['#ff0000', 'blue'] })[0].path).toContain('.colors');
    expect(check({ pattern: 'checker', tiles: 0 })[0].path).toContain('.tiles');
    expect(check({ pattern: 'checker', tiles: 2.5 })[0].path).toContain('.tiles');
    expect(check({ pattern: 'noise', seed: 1.5 })[0].path).toContain('.seed');
    expect(check({ pattern: 'stripes', direction: 'diagonal' })[0].path).toContain('.direction');
    expect(check({ image: '' })[0].path).toContain('.image');
  });

  // @clause C92
  it('size budget boundary: accepted AT the injected ceiling, rejected one past it, naming the budget', () => {
    expect(check({ pattern: 'checker', size: 64 }, { maxTextureSize: 64 })).toEqual([]);
    const errors = check({ pattern: 'checker', size: 65 }, { maxTextureSize: 64 });
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toContain('.size');
    expect(errors[0].message).toContain('budget');
    // the default ceiling is the contracted 2048
    expect(MAX_TEXTURE_SIZE).toBe(2048);
    expect(check({ pattern: 'checker', size: 2048 })).toEqual([]);
    expect(check({ pattern: 'checker', size: 2049 })).not.toEqual([]);
  });
});

// --- image files & resolution (C86, C87, C89, C92) ---------------------------------

describe('resolveTexture and image acceptance', () => {
  const PNG_BYTES = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('fake-body')]);
  const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake-jpeg')]);

  // @clause C86
  it('sniffs PNG and JPEG by magic bytes; anything else is unrecognized', () => {
    expect(sniffImage(PNG_BYTES)).toBe('image/png');
    expect(sniffImage(JPEG_BYTES)).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('GIF89a'))).toBe(null);
    expect(sniffImage(Buffer.from([137, 80]))).toBe(null); // truncated magic
  });

  // @clause C86
  it('embeds a user file byte-verbatim with the sniffed MIME type', () => {
    const result = resolveTexture({ image: 'wood.png' }, {
      resolvedImagePath: '/abs/wood.png',
      readBinary: (p) => (p === '/abs/wood.png' ? PNG_BYTES : null),
    });
    expect(result.ok).toBe(true);
    expect(result.data.bytes.equals(PNG_BYTES)).toBe(true); // verbatim, no re-encoding
    expect(result.data.mimeType).toBe('image/png');
  });

  // @clause C87
  it('missing, unrecognized, and over-budget files fail with a naming message (boundary at the injected cap)', () => {
    const missing = resolveTexture({ image: 'gone.png' }, { resolvedImagePath: '/abs/gone.png' });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('/abs/gone.png');

    const garbage = resolveTexture({ image: 'a.bin' }, {
      resolvedImagePath: '/abs/a.bin',
      readBinary: () => Buffer.from('not an image at all'),
    });
    expect(garbage.ok).toBe(false);
    expect(garbage.message).toContain('unrecognized');

    // @clause C92 — at the cap passes, one past fails
    const atCap = resolveTexture({ image: 'a.png' }, {
      resolvedImagePath: '/abs/a.png',
      readBinary: () => PNG_BYTES,
      maxImageFileBytes: PNG_BYTES.length,
    });
    expect(atCap.ok).toBe(true);
    const overCap = resolveTexture({ image: 'a.png' }, {
      resolvedImagePath: '/abs/a.png',
      readBinary: () => PNG_BYTES,
      maxImageFileBytes: PNG_BYTES.length - 1,
    });
    expect(overCap.ok).toBe(false);
    expect(overCap.message).toContain('budget');
    expect(MAX_IMAGE_FILE_BYTES).toBe(4 * 1024 * 1024);
  });

  // @clause C89
  it('textureKey: identical declarations (defaults filled) share a key; different ones do not', () => {
    expect(textureKey({ pattern: 'checker' })).toBe(textureKey({ pattern: 'checker', size: DEFAULTS.size, tiles: DEFAULTS.tiles, colors: DEFAULTS.colors }));
    expect(textureKey({ pattern: 'checker' })).not.toBe(textureKey({ pattern: 'checker', tiles: 4 }));
    expect(textureKey({ pattern: 'checker' })).not.toBe(textureKey({ pattern: 'stripes' }));
    expect(textureKey({ image: 'a.png' }, '/x/a.png')).toBe(textureKey({ image: 'a.png' }, '/x/a.png'));
    expect(textureKey({ image: 'a.png' }, '/x/a.png')).not.toBe(textureKey({ image: 'a.png' }, '/y/a.png'));
  });

  it('resolving a pattern yields PNG bytes with its dedup key', () => {
    const result = resolveTexture({ pattern: 'checker', size: 4, tiles: 2 });
    expect(result.ok).toBe(true);
    expect(sniffImage(result.data.bytes)).toBe('image/png');
    expect(result.data.key).toContain('checker');
  });
});

// --- code-review fix: tiles shares the size ceiling (C92) -----------------------

describe('tiles budget (C92, review finding)', () => {
  // @clause C92 — the noise lattice allocates (tiles+1)² doubles, so tiles
  // must be bounded like size: accepted at the injected ceiling, rejected one
  // past it, decided BEFORE any generation.
  it('tiles is accepted at the ceiling and rejected one past it, for every pattern that takes it', () => {
    const check = (tex, opts) => {
      const errors = [];
      checkTexture(tex, 't', errors, opts);
      return errors;
    };
    for (const pattern of ['checker', 'stripes', 'noise']) {
      expect(check({ pattern, tiles: 64 }, { maxTextureSize: 64 })).toEqual([]);
      const errors = check({ pattern, tiles: 65 }, { maxTextureSize: 64 });
      expect(errors).toHaveLength(1);
      expect(errors[0].path).toBe('t.tiles');
      expect(errors[0].message).toContain('budget');
    }
    // default ceiling is the contracted 2048
    expect(check({ pattern: 'noise', tiles: 2048 })).toEqual([]);
    expect(check({ pattern: 'noise', tiles: 2049 })).not.toEqual([]);
  });
});

// --- mutation-audit strengthening: exact noise recomputation + validator pins ----

describe('noise closed form (mutation audit)', () => {
  // @clause C83, C85 — the envelope oracle let ~25 interpolation mutants
  // survive. Pin the DEFINITION: an independent reimplementation of the
  // documented noise (mulberry32 lattice, smoothstep, bilinear) must match
  // the decoded pixels EXACTLY.
  it('every pixel equals an independent reimplementation of the seeded value noise', () => {
    const tex = { pattern: 'noise', size: 8, tiles: 2, seed: 11, ...RB };
    const img = decodePng(generatePattern(tex).bytes);
    // independent PRNG copy (the algorithm is the documented definition)
    let a = 11 >>> 0;
    const rand = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const tiles = 2;
    const lattice = [];
    for (let i = 0; i < (tiles + 1) * (tiles + 1); i++) lattice.push(rand());
    const at = (gx, gy) => lattice[gy * (tiles + 1) + gx];
    const smooth = (t) => t * t * (3 - 2 * t);
    for (let py = 0; py < 8; py++) {
      for (let px = 0; px < 8; px++) {
        const fx = ((px + 0.5) / 8) * tiles;
        const fy = ((py + 0.5) / 8) * tiles;
        const x0 = Math.min(tiles - 1, Math.floor(fx));
        const y0 = Math.min(tiles - 1, Math.floor(fy));
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const v = at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty)
          + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty;
        const expected = [Math.round(255 * (1 - v)), 0, Math.round(255 * v)];
        expect(pixelAt(img, px, py), `pixel (${px},${py})`).toEqual(expected);
      }
    }
  });

  // @clause C83 — the default palette is contractual surface: white → black
  it('defaults: colors white→black, size 256, tiles 8, direction horizontal, seed 1', () => {
    expect(DEFAULTS).toEqual({ colors: ['#ffffff', '#000000'], size: 256, tiles: 8, direction: 'horizontal', seed: 1 });
    const img = decodePng(generatePattern({ pattern: 'checker', size: 4, tiles: 2 }).bytes);
    expect(pixelAt(img, 0, 0)).toEqual([255, 255, 255]); // cell (0,0) = colors[0] = white
    expect(pixelAt(img, 2, 0)).toEqual([0, 0, 0]); // cell (1,0) = colors[1] = black
  });
});

describe('validator pins (mutation audit)', () => {
  const check = (tex, opts) => {
    const errors = [];
    checkTexture(tex, 't', errors, opts);
    return errors;
  };

  // @clause C93 — every kind ACCEPTS its full legal field set (kills
  // allowed-list mutants that drop a field)
  it('each pattern kind accepts every field it takes', () => {
    expect(check({ pattern: 'checker', colors: ['#112233', '#AABBCC'], size: 16, tiles: 4 })).toEqual([]);
    expect(check({ pattern: 'stripes', colors: ['#112233', '#aabbcc'], size: 16, tiles: 4, direction: 'vertical' })).toEqual([]);
    expect(check({ pattern: 'gradient', colors: ['#112233', '#aabbcc'], size: 16, direction: 'horizontal' })).toEqual([]);
    expect(check({ pattern: 'noise', colors: ['#112233', '#aabbcc'], size: 16, tiles: 4, seed: -3 })).toEqual([]);
  });

  // @clause C93 — size must be an INTEGER ≥ 1 (not just under the ceiling)
  it('fractional, zero, and non-finite sizes/tiles/seeds are rejections', () => {
    expect(check({ pattern: 'checker', size: 8.5 })[0].path).toBe('t.size');
    expect(check({ pattern: 'checker', size: 0 })[0].path).toBe('t.size');
    expect(check({ pattern: 'checker', size: Infinity })[0].path).toBe('t.size');
    expect(check({ pattern: 'checker', tiles: Infinity })[0].path).toBe('t.tiles');
    expect(check({ pattern: 'noise', seed: NaN })[0].path).toBe('t.seed');
  });

  // @clause C93 — the rejection messages name the legal sets exactly
  it('rejection messages enumerate the legal alternatives', () => {
    expect(check({ pattern: 'plaid' })[0].message).toBe('must be one of: checker, stripes, gradient, noise');
    expect(check({ pattern: 'stripes', direction: 'diagonal' })[0].message).toBe('must be one of: horizontal, vertical');
    expect(check({ pattern: 'gradient', tiles: 2 })[0].message).toContain('gradient texture takes: pattern, colors, size, direction');
  });

  // @clause C93 — hex color grammar boundaries
  it('hex color grammar: 6 hex digits exactly, case-insensitive', () => {
    expect(check({ pattern: 'checker', colors: ['#AABBCC', '#001122'] })).toEqual([]);
    for (const bad of ['#12345', '#1234567', '112233', '#12g455']) {
      expect(check({ pattern: 'checker', colors: [bad, '#001122'] }), bad).not.toEqual([]);
    }
  });

  // @clause C89 — every field participates in the dedup key
  it('changing any single field changes the texture key', () => {
    const base = { pattern: 'noise', colors: ['#ff0000', '#0000ff'], size: 16, tiles: 4, seed: 1 };
    const baseKey = textureKey(base);
    expect(textureKey({ ...base, colors: ['#ff0000', '#0000fe'] })).not.toBe(baseKey);
    expect(textureKey({ ...base, size: 17 })).not.toBe(baseKey);
    expect(textureKey({ ...base, tiles: 5 })).not.toBe(baseKey);
    expect(textureKey({ ...base, seed: 2 })).not.toBe(baseKey);
    const stripes = { pattern: 'stripes', direction: 'horizontal' };
    expect(textureKey(stripes)).not.toBe(textureKey({ ...stripes, direction: 'vertical' }));
  });

  // @clause C86 — sniff length guards
  it('sniffing needs the FULL magic: truncated prefixes are unrecognized', () => {
    expect(sniffImage(Buffer.from([137, 80, 78, 71, 13, 10, 26]))).toBe(null); // 7 of 8 PNG bytes
    expect(sniffImage(Buffer.from([0xff, 0xd8]))).toBe(null); // 2 of 3 JPEG bytes
    expect(sniffImage(Buffer.from([]))).toBe(null);
  });
});
