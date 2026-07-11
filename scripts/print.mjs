#!/usr/bin/env node
// Printer Simulator CLI — the I/O edge. All behavior lives in scripts/lib.
// Usage: node print.mjs <blueprint.json> [-o <output.gltf>]
// On any rejection: exit 1, errors on stderr, and no output file is written
// (atomic temp-file + rename — contract C2, C3).

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { composeScene } from './lib/compose.mjs';
import { buildGltf } from './lib/gltf.mjs';

const args = process.argv.slice(2);
let input = null;
let output = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-o' || args[i] === '--out') output = args[++i];
  else if (input === null) input = args[i];
  else {
    console.error(`error: unexpected argument "${args[i]}"`);
    process.exit(1);
  }
}
if (!input || output === undefined) {
  console.error('usage: node print.mjs <blueprint.json> [-o <output.gltf>]');
  process.exit(1);
}
if (output === null) output = input.replace(/(\.blueprint)?\.json$/, '') + '.gltf';

// Never throws (compose requires string|null): directories, permission
// errors, and races all degrade to null -> a clean, named rejection (C2, C3).
const readFile = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
let result;
try {
  result = composeScene(input, readFile);
} catch (e) {
  console.error(`error: ${input}: $: ${e.message}`);
  process.exit(1);
}
if (!result.ok) {
  for (const e of result.errors) console.error(`error: ${e.file}: ${e.path}: ${e.message}`);
  process.exit(1);
}

let printed;
try {
  printed = buildGltf(result.root);
} catch (e) {
  console.error(`error: ${input}: $: ${e.message}`);
  process.exit(1);
}

mkdirSync(dirname(output) || '.', { recursive: true });
const tmp = `${output}.tmp`;
writeFileSync(tmp, printed.json);
renameSync(tmp, output);
const { nodes, meshes, vertices, triangles } = printed.stats;
console.log(`printed ${output} (${nodes} nodes, ${meshes} meshes, ${vertices} vertices, ${triangles} triangles)`);
