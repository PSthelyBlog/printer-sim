#!/usr/bin/env node
// Printer Simulator CLI — the I/O edge. All behavior lives in scripts/lib.
// Usage: node print.mjs <blueprint.json> [-o <out.gltf|.obj|.svg>]
//                       [--param name=value]... [--preview]
// Output format follows the output extension (C20). On any rejection:
// exit 1, errors on stderr, and no output file is written (C2, C3).

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { composeScene } from './lib/compose.mjs';
import { buildGltf } from './lib/gltf.mjs';
import { buildGlb } from './lib/glb.mjs';
import { buildObj } from './lib/obj.mjs';
import { buildStl } from './lib/stl.mjs';
import { buildSvg } from './lib/svg.mjs';
import { buildPreview } from './lib/preview.mjs';

const usage = 'usage: node print.mjs <blueprint.json> [-o <out.gltf|.glb|.obj|.svg|.stl>] [--param name=value]... [--preview] [--stl-ascii]';
const args = process.argv.slice(2);
let input = null;
let output = null;
let preview = false;
let stlAscii = false;
const params = {};
let argError = null;
for (let i = 0; i < args.length && argError === null; i++) {
  if (args[i] === '-o' || args[i] === '--out') {
    output = args[++i];
    if (output === undefined) argError = 'missing value after -o';
  } else if (args[i] === '--preview') {
    preview = true;
  } else if (args[i] === '--stl-ascii') {
    stlAscii = true;
  } else if (args[i] === '--param') {
    const kv = args[++i];
    const m = kv === undefined ? null : /^([A-Za-z_][A-Za-z0-9_]*)=(-?[0-9]*\.?[0-9]+)$/.exec(kv);
    if (m === null) argError = `--param expects name=number, got "${kv}"`;
    else params[m[1]] = Number(m[2]);
  } else if (input === null) {
    input = args[i];
  } else {
    argError = `unexpected argument "${args[i]}"`;
  }
}
if (argError !== null || !input) {
  if (argError) console.error(`error: ${argError}`);
  console.error(usage);
  process.exit(1);
}
if (output === null) output = input.replace(/(\.blueprint)?\.json$/, '') + '.gltf';

// C20/C46/C96: format follows the output extension
const extMatch = /\.(gltf|glb|obj|svg|stl)$/.exec(output);
if (extMatch === null) {
  console.error(`error: ${output}: $: unsupported output extension — use .gltf, .glb, .obj, .svg, or .stl`);
  process.exit(1);
}
const format = extMatch[1];
if (preview && format !== 'gltf') {
  // C107: --preview is glTF-only; combined with .stl (or .glb/.obj/.svg) it is a rejection
  console.error(`error: ${output}: $: --preview is only available for glTF output, not .${format}`);
  process.exit(1);
}

// Never throws (compose requires string|null): directories, permission
// errors, and races all degrade to null -> a clean, named rejection (C2, C3).
const readFile = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
// binary twin for texture image files (C86): same degrade-to-null contract
const readBinary = (p) => {
  try {
    return readFileSync(p);
  } catch {
    return null;
  }
};
let result;
try {
  result = composeScene(input, readFile, params, { readBinary });
} catch (e) {
  console.error(`error: ${input}: $: ${e.message}`);
  process.exit(1);
}
if (!result.ok) {
  for (const e of result.errors) console.error(`error: ${e.file}: ${e.path}: ${e.message}`);
  process.exit(1);
}

let printed;
let previewHtml = null;
try {
  if (format === 'gltf') {
    printed = buildGltf(result.root);
    printed.content = printed.json;
    if (preview) previewHtml = buildPreview(printed.json, { title: result.root.name });
  } else if (format === 'glb') {
    printed = buildGlb(result.root);
    printed.content = printed.buffer; // binary
  } else if (format === 'obj') {
    printed = buildObj(result.root);
    printed.content = printed.text;
  } else if (format === 'stl') {
    printed = buildStl(result.root, { ascii: stlAscii }); // content is a Buffer (binary) or string (ASCII)
  } else {
    const svg = buildSvg(result.root);
    if (!svg.ok) {
      for (const e of svg.errors) console.error(`error: ${input}: part "${e.part}": ${e.message}`);
      process.exit(1);
    }
    printed = svg;
    printed.content = svg.text;
  }
} catch (e) {
  console.error(`error: ${input}: $: ${e.message}`);
  process.exit(1);
}

mkdirSync(dirname(output) || '.', { recursive: true });
const tmp = `${output}.tmp`;
writeFileSync(tmp, printed.content);
renameSync(tmp, output);
const statLine = Object.entries(printed.stats)
  .map(([k, v]) => `${v} ${k}`)
  .join(', ');
console.log(`printed ${output} (${statLine})`);
if (previewHtml !== null) {
  const previewPath = output.replace(/\.gltf$/, '.html');
  writeFileSync(`${previewPath}.tmp`, previewHtml);
  renameSync(`${previewPath}.tmp`, previewPath);
  console.log(`preview ${previewPath}`);
}
