// Binary glTF (.glb) writer (contract C46–C48). Reuses the exact scene
// assembly buildGltf uses (assembleGltf), repackaged into the binary
// container: a 12-byte header + a JSON chunk + a BIN chunk. The geometry
// lives in the BIN chunk (no base64 data URI), so the same scene graph as
// the .gltf loads via the stock GLTFLoader. Deterministic bytes (C48) from
// canonical JSON and fixed padding.

import { assembleGltf } from './gltf.mjs';

const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

function pad4(length) {
  return (4 - (length % 4)) % 4;
}

export function buildGlb(root, options = {}) {
  // texture images pack into the BIN chunk as bufferViews (C88)
  const { scene, buffer, stats } = assembleGltf(root, { ...options, imageMode: 'bufferView' });
  // the JSON references buffer[0] by length only — its bytes are the BIN chunk
  const gltf = { ...scene, buffers: [{ byteLength: buffer.length }] };
  const jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8');

  // chunks are padded to a 4-byte boundary: JSON with spaces, BIN with zeros
  const jsonPad = pad4(jsonBytes.length);
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = pad4(buffer.length);
  const binChunk = Buffer.concat([buffer, Buffer.alloc(binPad, 0x00)]);

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);
  let o = 0;
  out.writeUInt32LE(GLB_MAGIC, o); o += 4;
  out.writeUInt32LE(GLB_VERSION, o); o += 4;
  out.writeUInt32LE(totalLength, o); o += 4;
  out.writeUInt32LE(jsonChunk.length, o); o += 4;
  out.writeUInt32LE(CHUNK_JSON, o); o += 4;
  jsonChunk.copy(out, o); o += jsonChunk.length;
  out.writeUInt32LE(binChunk.length, o); o += 4;
  out.writeUInt32LE(CHUNK_BIN, o); o += 4;
  binChunk.copy(out, o);

  return { buffer: out, stats };
}
