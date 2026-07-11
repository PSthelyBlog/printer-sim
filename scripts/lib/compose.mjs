// Assembly: resolves a blueprint file and its sub-model references into a
// single scene tree. Pure over an injected readFile(absolutePath) -> string|null.
// Rejections (never partial output, C2): invalid blueprint (C3), duplicate
// part names within one blueprint (C6), reference cycles with the file chain
// named (C9), missing sub-model files naming the referencing blueprint (C10).

import { dirname, resolve } from 'node:path';
import { validateBlueprint } from './validate.mjs';

const MESH_TYPES = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'polygon', 'circle', 'roundedRect'];

export function composeScene(entryPath, readFile) {
  const errors = [];
  const root = loadBlueprint(resolve(entryPath), [], readFile, errors, null);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, root };
}

function loadBlueprint(absPath, ancestors, readFile, errors, refSite) {
  if (ancestors.includes(absPath)) {
    const chain = [...ancestors.slice(ancestors.indexOf(absPath)), absPath];
    errors.push({
      file: refSite.file,
      path: refSite.path,
      message: `reference cycle: ${chain.join(' -> ')}`,
    });
    return null;
  }
  const text = readFile(absPath);
  if (text === null) {
    errors.push(
      refSite
        ? { file: refSite.file, path: refSite.path, message: `sub-model file not found: ${absPath}` }
        : { file: absPath, path: '$', message: 'blueprint file not found' },
    );
    return null;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    errors.push({ file: absPath, path: '$', message: `invalid JSON: ${e.message}` });
    return null;
  }
  const { ok, errors: validationErrors, doc } = validateBlueprint(raw);
  if (!ok) {
    for (const e of validationErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  checkUniqueNames(doc.parts, 'parts', absPath, errors);

  const children = doc.parts
    .map((part, i) => buildNode(part, `parts[${i}]`, absPath, ancestors, readFile, errors))
    .filter((n) => n !== null);
  return {
    kind: 'group',
    name: doc.name,
    translate: [0, 0, 0],
    rotate: [0, 0, 0],
    scale: [1, 1, 1],
    children,
  };
}

// C6: part names must be unique within one blueprint file (across nested
// groups). Instances of a referenced blueprint may repeat internally — that
// is inherent to reuse (C8) — but each blueprint's own names are unambiguous.
function checkUniqueNames(parts, pathPrefix, file, errors, seen = new Map()) {
  parts.forEach((part, i) => {
    const partPath = `${pathPrefix}[${i}]`;
    if (typeof part.name === 'string') {
      if (seen.has(part.name)) {
        errors.push({
          file,
          path: `${partPath}.name`,
          message: `duplicate part name "${part.name}" (names must be unique within a blueprint)`,
        });
      } else {
        seen.set(part.name, partPath);
      }
    }
    if (part.type === 'group' && Array.isArray(part.children)) {
      checkUniqueNames(part.children, `${partPath}.children`, file, errors, seen);
    }
  });
}

function buildNode(part, path, filePath, ancestors, readFile, errors) {
  const base = {
    name: part.name,
    translate: part.translate ?? [0, 0, 0],
    rotate: part.rotate ?? [0, 0, 0],
    scale: part.scale ?? [1, 1, 1],
  };
  if (MESH_TYPES.includes(part.type)) {
    return { kind: 'mesh', ...base, part };
  }
  if (part.type === 'group') {
    const children = part.children
      .map((child, i) => buildNode(child, `${path}.children[${i}]`, filePath, ancestors, readFile, errors))
      .filter((n) => n !== null);
    return { kind: 'group', ...base, children };
  }
  // ref: resolve relative to the file that references it (C8, C9, C10)
  const target = resolve(dirname(filePath), part.file);
  const loaded = loadBlueprint(target, [...ancestors, filePath], readFile, errors, {
    file: filePath,
    path: `${path}.file`,
  });
  if (loaded === null) return null;
  return { kind: 'group', ...base, children: [loaded] };
}
