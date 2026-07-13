// Textures (contract C82–C93). Procedural patterns are rasterized pixel-exact
// to their definitions (C83) and encoded as PNG from scratch — 8-bit RGB, no
// interlace, filter 0, and a zlib stream hand-assembled from STORED deflate
// blocks with our own adler32/crc32. No compressor means no compressor
// heuristics: the same declaration yields identical bytes on every supported
// Node version by construction (C84). User image files are accepted by magic
// bytes (PNG/JPEG) and embedded verbatim, never re-encoded (C86). Budgets are
// injectable parameters so their boundaries are cheaply testable (C92).

export const PATTERN_TYPES = ['checker', 'stripes', 'gradient', 'noise'];
export const DIRECTIONS = ['horizontal', 'vertical'];
export const MAX_TEXTURE_SIZE = 2048;
export const MAX_IMAGE_FILE_BYTES = 4 * 1024 * 1024;
export const DEFAULTS = {
  colors: ['#ffffff', '#000000'],
  size: 256,
  tiles: 8,
  direction: 'horizontal',
  seed: 1,
};

// Fields each pattern kind takes (C93: a field the kind does not take is a
// rejection). `image` textures take only `image`.
const PATTERN_FIELDS = {
  checker: ['pattern', 'colors', 'size', 'tiles'],
  stripes: ['pattern', 'colors', 'size', 'tiles', 'direction'],
  gradient: ['pattern', 'colors', 'size', 'direction'],
  noise: ['pattern', 'colors', 'size', 'tiles', 'seed'],
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// --- validation (called by validate.mjs's checkMaterial) --------------------

// Structural validation of a material.texture declaration. Pushes
// { path, message } entries; file existence/size is checked at resolve time
// (compose), where the blueprint's directory and the reader are known (C87).
export function checkTexture(tex, path, errors, { maxTextureSize = MAX_TEXTURE_SIZE } = {}) {
  if (tex === null || typeof tex !== 'object' || Array.isArray(tex)) {
    errors.push({ path, message: 'must be an object declaring a "pattern" or an "image"' });
    return;
  }
  const hasPattern = tex.pattern !== undefined;
  const hasImage = tex.image !== undefined;
  if (hasPattern === hasImage) {
    errors.push({ path, message: 'must declare exactly one of "pattern" or "image"' });
    return;
  }
  if (hasImage) {
    for (const key of Object.keys(tex)) {
      if (key !== 'image') {
        errors.push({ path: `${path}.${key}`, message: 'unknown field (an image texture takes only: image)' });
      }
    }
    if (typeof tex.image !== 'string' || tex.image.length === 0) {
      errors.push({ path: `${path}.image`, message: 'must be a non-empty file path string' });
    }
    return;
  }
  if (!PATTERN_TYPES.includes(tex.pattern)) {
    errors.push({ path: `${path}.pattern`, message: `must be one of: ${PATTERN_TYPES.join(', ')}` });
    return;
  }
  const allowed = PATTERN_FIELDS[tex.pattern];
  for (const key of Object.keys(tex)) {
    if (!allowed.includes(key)) {
      errors.push({ path: `${path}.${key}`, message: `unknown field (a ${tex.pattern} texture takes: ${allowed.join(', ')})` });
    }
  }
  if (tex.colors !== undefined) {
    if (!Array.isArray(tex.colors) || tex.colors.length !== 2 || !tex.colors.every((c) => typeof c === 'string' && HEX_COLOR.test(c))) {
      errors.push({ path: `${path}.colors`, message: 'must be an array of exactly 2 hex color strings like "#4488ff"' });
    }
  }
  if (tex.size !== undefined && (!isFiniteNumber(tex.size) || !Number.isInteger(tex.size) || tex.size < 1 || tex.size > maxTextureSize)) {
    errors.push({ path: `${path}.size`, message: `must be an integer between 1 and ${maxTextureSize} (texture size budget)` });
  }
  // tiles shares the size ceiling: the noise lattice allocates (tiles+1)²
  // doubles, so an unbounded tiles would dodge the pixel budget entirely and
  // OOM before any rejection (the standing adversarial-ceiling pattern, C92)
  if (tex.tiles !== undefined && (!isFiniteNumber(tex.tiles) || !Number.isInteger(tex.tiles) || tex.tiles < 1 || tex.tiles > maxTextureSize)) {
    errors.push({ path: `${path}.tiles`, message: `must be an integer between 1 and ${maxTextureSize} (texture size budget)` });
  }
  if (tex.seed !== undefined && (!isFiniteNumber(tex.seed) || !Number.isInteger(tex.seed))) {
    errors.push({ path: `${path}.seed`, message: 'must be an integer' });
  }
  if (tex.direction !== undefined && !DIRECTIONS.includes(tex.direction)) {
    errors.push({ path: `${path}.direction`, message: `must be one of: ${DIRECTIONS.join(', ')}` });
  }
}

// --- checksums ---------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// --- PNG encoding -------------------------------------------------------------

// zlib stream from stored (uncompressed) deflate blocks: 2-byte header,
// blocks of at most 65535 bytes (BFINAL on the last), adler32 trailer.
export function zlibStored(raw) {
  const blocks = [];
  const blockCount = Math.max(1, Math.ceil(raw.length / 65535));
  for (let i = 0; i < blockCount; i++) {
    const chunk = raw.subarray(i * 65535, Math.min((i + 1) * 65535, raw.length));
    const header = Buffer.alloc(5);
    header[0] = i === blockCount - 1 ? 1 : 0; // BFINAL, BTYPE=00 (stored)
    header.writeUInt16LE(chunk.length, 1);
    header.writeUInt16LE(~chunk.length & 0xffff, 3);
    blocks.push(header, chunk);
  }
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(adler32(raw), 0);
  return Buffer.concat([Buffer.from([0x78, 0x01]), ...blocks, trailer]);
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// pixels: Uint8Array of size*size*3 RGB bytes, row-major from the image top.
export function encodePng(size, pixels) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace
  // raw scanlines: filter byte 0 + RGB row
  const stride = size * 3;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibStored(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- pattern rasterization (C83, C85) -----------------------------------------

export function hexToRgbBytes(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

// Deterministic PRNG in [0, 1): integer arithmetic only, identical on every
// platform. The seed — not chance or time — is the only source of variation (C85).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rasterize a validated pattern declaration to size×size RGB pixels.
export function rasterizePattern(tex) {
  const size = tex.size ?? DEFAULTS.size;
  const tiles = tex.tiles ?? DEFAULTS.tiles;
  const direction = tex.direction ?? DEFAULTS.direction;
  const seed = tex.seed ?? DEFAULTS.seed;
  const [c0, c1] = (tex.colors ?? DEFAULTS.colors).map(hexToRgbBytes);
  const pixels = new Uint8Array(size * size * 3);
  const put = (px, py, rgb) => {
    const o = (py * size + px) * 3;
    pixels[o] = rgb[0];
    pixels[o + 1] = rgb[1];
    pixels[o + 2] = rgb[2];
  };
  const lerpColor = (t) => [0, 1, 2].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * t));

  if (tex.pattern === 'checker') {
    // cell (i, j) is colors[(i+j) % 2]; a pixel's cell is floor(px·tiles/size),
    // so cell k's first pixel column/row is ceil(k·size/tiles) — exact boundaries
    for (let py = 0; py < size; py++) {
      const j = Math.floor((py * tiles) / size);
      for (let px = 0; px < size; px++) {
        const i = Math.floor((px * tiles) / size);
        put(px, py, (i + j) % 2 === 0 ? c0 : c1);
      }
    }
  } else if (tex.pattern === 'stripes') {
    // bands RUN along `direction` and alternate perpendicular to it
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const band = Math.floor(((direction === 'horizontal' ? py : px) * tiles) / size);
        put(px, py, band % 2 === 0 ? c0 : c1);
      }
    }
  } else if (tex.pattern === 'gradient') {
    // linear interpolation of the endpoint colors; endpoints exact (C83)
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const along = direction === 'horizontal' ? px : py;
        const t = size === 1 ? 0 : along / (size - 1);
        put(px, py, lerpColor(t));
      }
    }
  } else {
    // noise: seeded value noise on a (tiles+1)² lattice, bilinear with smoothstep
    const rand = mulberry32(seed);
    const lattice = new Float64Array((tiles + 1) * (tiles + 1));
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
    const at = (gx, gy) => lattice[gy * (tiles + 1) + gx];
    const smooth = (t) => t * t * (3 - 2 * t);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const fx = ((px + 0.5) / size) * tiles;
        const fy = ((py + 0.5) / size) * tiles;
        const x0 = Math.min(tiles - 1, Math.floor(fx));
        const y0 = Math.min(tiles - 1, Math.floor(fy));
        const tx = smooth(fx - x0);
        const ty = smooth(fy - y0);
        const v =
          at(x0, y0) * (1 - tx) * (1 - ty) +
          at(x0 + 1, y0) * tx * (1 - ty) +
          at(x0, y0 + 1) * (1 - tx) * ty +
          at(x0 + 1, y0 + 1) * tx * ty;
        put(px, py, lerpColor(v));
      }
    }
  }
  return { size, pixels };
}

export function generatePattern(tex) {
  const { size, pixels } = rasterizePattern(tex);
  return { bytes: encodePng(size, pixels), mimeType: 'image/png' };
}

// --- user image files (C86, C87) ----------------------------------------------

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

export function sniffImage(bytes) {
  const starts = (magic) => magic.every((b, i) => bytes[i] === b);
  if (bytes.length >= PNG_MAGIC.length && starts(PNG_MAGIC)) return 'image/png';
  if (bytes.length >= JPEG_MAGIC.length && starts(JPEG_MAGIC)) return 'image/jpeg';
  return null;
}

// Content-addressed dedup key (C89): one image per distinct declaration.
export function textureKey(tex, resolvedImagePath) {
  if (tex.image !== undefined) return `image:${resolvedImagePath}`;
  const filled = { pattern: tex.pattern };
  for (const key of ['colors', 'size', 'tiles', 'direction', 'seed']) {
    if (PATTERN_FIELDS[tex.pattern].includes(key)) filled[key] = tex[key] ?? DEFAULTS[key];
  }
  return `pattern:${JSON.stringify(filled)}`;
}

// Resolve a validated texture declaration to embeddable image data.
// readBinary(absolutePath) -> Buffer | null. Returns { ok, data | message }.
export function resolveTexture(tex, { resolvedImagePath = null, readBinary = () => null, maxImageFileBytes = MAX_IMAGE_FILE_BYTES } = {}) {
  const key = textureKey(tex, resolvedImagePath);
  if (tex.image === undefined) {
    const { bytes, mimeType } = generatePattern(tex);
    return { ok: true, data: { bytes, mimeType, key } };
  }
  const bytes = readBinary(resolvedImagePath);
  if (bytes === null) {
    return { ok: false, message: `texture image file not found or unreadable: ${resolvedImagePath}` };
  }
  if (bytes.length > maxImageFileBytes) {
    return { ok: false, message: `texture image file is ${bytes.length} bytes, exceeding the ${maxImageFileBytes}-byte budget` };
  }
  const mimeType = sniffImage(bytes);
  if (mimeType === null) {
    return { ok: false, message: `texture image file is not a PNG or JPEG (unrecognized format signature): ${resolvedImagePath}` };
  }
  return { ok: true, data: { bytes, mimeType, key } };
}
