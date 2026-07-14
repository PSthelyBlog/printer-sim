// Assembly: resolves a blueprint file and its sub-model references into a
// single scene tree. Pure over an injected readFile(absolutePath) -> string|null.
// Rejections (never partial output, C2): invalid blueprint (C3), duplicate
// part names within one blueprint (C6), reference cycles with the file chain
// named (C9), missing sub-model files naming the referencing blueprint (C10).

import { dirname, resolve } from 'node:path';
import { validateBlueprint, BOOLEAN_TYPES } from './validate.mjs';
import { declaredParams, substituteParams } from './params.mjs';
import { rotationXYZ, applyMatrix } from './transform.mjs';
import { resolveTexture, textureKey } from './texture.mjs';
import { parseObj } from './objmesh.mjs';

const MESH_TYPES = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'polygon', 'circle', 'roundedRect', 'capsule', 'tube', 'wedge', 'prism', 'mesh'];

// Ceiling on total expanded copies per blueprint. Arrays multiply through
// nesting, so a small blueprint (counts [1000,1000,1000], or nested counts)
// could otherwise expand to billions of nodes and OOM the process — an
// uncatchable crash that would bypass the clean-rejection guarantee (C2).
// A too-large expansion is rejected like any other invalid array (C43-style).
const MAX_COPIES = 100000;

// entryParams: overrides for the entry blueprint's declared params (C33).
// options: { readBinary(absPath) -> Buffer|null, maxTextureSize,
// maxImageFileBytes } — texture ceilings are injectable (C92), and image
// bytes resolve here, once, into a root-level registry keyed by content
// (C89): scene nodes carry only the key, so array/mirror clones stay cheap.
export function composeScene(entryPath, readFile, entryParams = {}, options = {}) {
  const errors = [];
  const ctx = { ...options, textures: {}, meshes: {} };
  const root = loadBlueprint(resolve(entryPath), [], readFile, errors, null, entryParams, ctx);
  if (errors.length > 0) return { ok: false, errors };
  root.textures = ctx.textures;
  return { ok: true, root };
}

function loadBlueprint(absPath, ancestors, readFile, errors, refSite, overrides = {}, ctx = { textures: {} }) {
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
  // params: overrides must all be declared by this blueprint (C33, C34) —
  // reported at the referencing site so the author fixes the right file
  const declared = declaredParams(raw);
  let badOverride = false;
  for (const name of Object.keys(overrides)) {
    if (!declared.includes(name)) {
      badOverride = true;
      errors.push(
        refSite
          ? { file: refSite.file, path: `${refSite.partPath}.params.${name}`, message: `sub-model ${absPath} does not declare parameter "${name}"` }
          : { file: absPath, path: 'params', message: `override of undeclared parameter "${name}"` },
      );
    }
  }
  if (badOverride) return null;
  // expressions evaluate before validation, so every constraint applies to
  // the result exactly as to a literal (C30, C32)
  const { doc: substituted, errors: paramErrors } = substituteParams(raw, overrides);
  if (paramErrors.length > 0) {
    for (const e of paramErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  const { ok, errors: validationErrors, doc } = validateBlueprint(substituted, { maxTextureSize: ctx.maxTextureSize });
  if (!ok) {
    for (const e of validationErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  // Textures resolve AFTER validation (C92: budget rejections precede any
  // generation) and BEFORE node building: patterns are generated / image
  // files read exactly once per declaration into the shared registry (C89);
  // parts keep only the registry key. Image paths resolve relative to the
  // declaring blueprint file, like refs (C86); failures reject cleanly (C87).
  const textureErrors = [];
  doc.parts.forEach((part, i) => resolveTextures(part, `parts[${i}]`, absPath, ctx, textureErrors));
  if (textureErrors.length > 0) {
    for (const e of textureErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  // Imported .obj meshes resolve here too (C111): each is read and parsed once
  // per declaration into a per-run cache keyed by absolute path, and the parsed
  // geometry is attached to the part. Paths resolve relative to the declaring
  // blueprint, like refs and image textures (C86). A missing or malformed file
  // rejects cleanly, naming the referencing part's path (C113).
  const meshErrors = [];
  doc.parts.forEach((part, i) => resolveMeshes(part, `parts[${i}]`, absPath, readFile, ctx, meshErrors));
  if (meshErrors.length > 0) {
    for (const e of meshErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  // Bound the total expansion before anything materializes copies or names
  // (both checkUniqueNames and buildArrayNode would blow up first, otherwise).
  const budgetErrors = [];
  doc.parts.forEach((part, i) => checkExpansionBudget(part, `parts[${i}]`, 1, budgetErrors));
  if (budgetErrors.length > 0) {
    for (const e of budgetErrors) errors.push({ file: absPath, ...e });
    return null;
  }
  checkUniqueNames(doc.parts, 'parts', absPath, errors);

  const children = doc.parts
    .map((part, i) => buildNode(part, `parts[${i}]`, absPath, ancestors, readFile, errors, ctx))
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

// Resolve every material.texture in a validated part subtree to image bytes
// in ctx.textures (key -> { bytes, mimeType }), leaving `textureRef: key` on
// the material for the writers. Validation has already rejected textures
// inside boolean subtrees (C91), so booleans need no special casing here.
function resolveTextures(part, path, filePath, ctx, errors) {
  if (part === null || typeof part !== 'object') return;
  const tex = part.material?.texture;
  if (tex !== undefined) {
    const resolvedImagePath = tex.image !== undefined ? resolve(dirname(filePath), tex.image) : null;
    const key = textureKey(tex, resolvedImagePath);
    if (!(key in ctx.textures)) {
      const result = resolveTexture(tex, {
        resolvedImagePath,
        readBinary: ctx.readBinary ?? (() => null),
        ...(ctx.maxImageFileBytes !== undefined ? { maxImageFileBytes: ctx.maxImageFileBytes } : {}),
      });
      if (!result.ok) {
        errors.push({ path: `${path}.material.texture.image`, message: result.message });
        return;
      }
      ctx.textures[key] = { bytes: result.data.bytes, mimeType: result.data.mimeType };
    }
    part.material.textureRef = key;
  }
  if (Array.isArray(part.children)) {
    part.children.forEach((child, i) => resolveTextures(child, `${path}.children[${i}]`, filePath, ctx, errors));
  }
  if ((part.type === 'array' || part.type === 'mirror') && part.child !== undefined) {
    resolveTextures(part.child, `${path}.child`, filePath, ctx, errors);
  }
}

// Resolve every `mesh` part in a validated subtree: read its .obj relative to
// the declaring blueprint, parse once per distinct absolute path into
// ctx.meshes, and attach the shared geometry as part.mesh for geometryFor to
// pick up (C111). Same recursion shape as resolveTextures — reach through
// group children and array/mirror children. A `mesh` cannot appear inside a
// boolean's operands as a *textured* mesh (booleans reject textures, C91), but
// an untextured imported solid is a valid operand and flows through normally.
function resolveMeshes(part, path, filePath, readFile, ctx, errors) {
  if (part === null || typeof part !== 'object') return;
  if (part.type === 'mesh') {
    const resolvedPath = resolve(dirname(filePath), part.file);
    const key = `mesh:${resolvedPath}`;
    if (!(key in ctx.meshes)) {
      const text = readFile(resolvedPath);
      if (text === null) {
        errors.push({ path: `${path}.file`, message: `mesh file not found or unreadable: ${resolvedPath}` });
        return;
      }
      const parsed = parseObj(text);
      if (!parsed.ok) {
        errors.push({ path: `${path}.file`, message: `invalid OBJ mesh (${resolvedPath}): ${parsed.message}` });
        return;
      }
      ctx.meshes[key] = parsed.geometry;
    }
    part.mesh = ctx.meshes[key];
  }
  if (Array.isArray(part.children)) {
    part.children.forEach((child, i) => resolveMeshes(child, `${path}.children[${i}]`, filePath, readFile, ctx, errors));
  }
  if ((part.type === 'array' || part.type === 'mirror') && part.child !== undefined) {
    resolveMeshes(part.child, `${path}.child`, filePath, readFile, ctx, errors);
  }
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
    // C66: a boolean's operands are swallowed into one mesh, but their names
    // are still validated for uniqueness within the blueprint (C6) — recurse
    // like a group. Only the boolean's own name becomes a scene node.
    if (BOOLEAN_TYPES.includes(part.type) && Array.isArray(part.children)) {
      checkUniqueNames(part.children, `${partPath}.children`, file, errors, seen);
    }
    // C42: an array's copies are named <childname>_<i>; those expanded names
    // must be unique within the blueprint too (catches two sibling arrays
    // with the same child, or an array child colliding with a literal part).
    if (part.type === 'array' && part.child !== undefined) {
      for (const nm of arrayCopyNames(part)) {
        if (seen.has(nm)) {
          errors.push({ file, path: partPath, message: `array expansion produces duplicate name "${nm}" (names must be unique within a blueprint)` });
        } else {
          seen.set(nm, partPath);
        }
      }
    }
    // C53: a mirror produces the child's names plus their `_mirror` variants;
    // all must be unique within the blueprint.
    if (part.type === 'mirror' && part.child !== undefined) {
      const childNames = structuralNames(part.child);
      for (const nm of [...childNames, ...childNames.map((n) => `${n}_mirror`)]) {
        if (seen.has(nm)) {
          errors.push({ file, path: partPath, message: `mirror expansion produces duplicate name "${nm}" (names must be unique within a blueprint)` });
        } else {
          seen.set(nm, partPath);
        }
      }
    }
  });
}

// Reject a blueprint whose arrays would expand past MAX_COPIES total,
// accounting for nesting (each array multiplies the running factor). Only
// multiplies already-validated integer counts — no copies or names are
// materialized, so this is cheap even for the pathological inputs it guards
// against. Reports at the array whose cumulative expansion crosses the line.
function checkExpansionBudget(part, path, multiplier, errors) {
  if ((part.type === 'group' || BOOLEAN_TYPES.includes(part.type)) && Array.isArray(part.children)) {
    // operands are combined, not copied, so they carry the same multiplier
    part.children.forEach((child, i) => checkExpansionBudget(child, `${path}.children[${i}]`, multiplier, errors));
    return;
  }
  if (part.type === 'array' && part.child !== undefined) {
    const total = multiplier * copyCount(part);
    if (total > MAX_COPIES) {
      errors.push({ path, message: `array expands to ${total} copies, exceeding the limit of ${MAX_COPIES} — reduce the count or split the model` });
      return; // don't recurse: the factor only grows deeper
    }
    checkExpansionBudget(part.child, `${path}.child`, total, errors);
  }
  // a mirror keeps the original and a reflected copy — a ×2 on its child (C63)
  if (part.type === 'mirror' && part.child !== undefined) {
    const total = multiplier * 2;
    if (total > MAX_COPIES) {
      errors.push({ path, message: `mirror expands to ${total} copies, exceeding the limit of ${MAX_COPIES} — reduce the count or split the model` });
      return;
    }
    checkExpansionBudget(part.child, `${path}.child`, total, errors);
  }
}

// Number of copies an array produces (grid = product of axis counts).
function copyCount(part) {
  if (part.mode === 'grid') {
    const [a, b, c] = part.counts;
    return a * b * c;
  }
  return part.count;
}

// Node names a part contributes within its own file scope (refs are opaque —
// their internals are a separate scope, C8).
function structuralNames(part) {
  if (part.type === 'group' && Array.isArray(part.children)) {
    return [part.name, ...part.children.flatMap(structuralNames)];
  }
  if (part.type === 'array' && part.child !== undefined) {
    return [part.name, ...arrayCopyNames(part)];
  }
  if (part.type === 'mirror' && part.child !== undefined) {
    const childNames = structuralNames(part.child);
    return [part.name, ...childNames, ...childNames.map((n) => `${n}_mirror`)];
  }
  // A leaf, or a boolean: a boolean falls through here and contributes only its
  // own name — its operands are merged away and are not scene nodes (C66),
  // unlike a group whose children each surface a name.
  return typeof part.name === 'string' ? [part.name] : [];
}

// The full list of names an array produces: every child-subtree name suffixed
// with each copy's 0-based index (C42).
function arrayCopyNames(part) {
  const childNames = structuralNames(part.child);
  const out = [];
  const n = copyCount(part);
  for (let i = 0; i < n; i++) {
    for (const nm of childNames) out.push(`${nm}_${i}`);
  }
  return out;
}

function buildNode(part, path, filePath, ancestors, readFile, errors, ctx) {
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
      .map((child, i) => buildNode(child, `${path}.children[${i}]`, filePath, ancestors, readFile, errors, ctx))
      .filter((n) => n !== null);
    return { kind: 'group', ...base, children };
  }
  if (part.type === 'array') {
    return buildArrayNode(part, path, filePath, ancestors, readFile, errors, base, ctx);
  }
  if (part.type === 'mirror') {
    return buildMirrorNode(part, path, filePath, ancestors, readFile, errors, base, ctx);
  }
  if (BOOLEAN_TYPES.includes(part.type)) {
    return buildBooleanNode(part, path, filePath, ancestors, readFile, errors, base, ctx);
  }
  // ref: resolve relative to the file that references it (C8, C9, C10);
  // per-instance params already evaluated in this file's scope (C34)
  const target = resolve(dirname(filePath), part.file);
  const loaded = loadBlueprint(
    target,
    [...ancestors, filePath],
    readFile,
    errors,
    { file: filePath, path: `${path}.file`, partPath: path },
    part.params ?? {},
    ctx,
  );
  if (loaded === null) return null;
  return { kind: 'group', ...base, children: [loaded] };
}

// C37–C45: build the child subtree once, then emit `count` placed copies.
// The array lowers to a group carrying its own transform (C45); each copy is
// a nameless wrapper group holding the copy's placement transform over a
// deep clone of the child subtree whose names are suffixed with the copy
// index (C42). Copy placement is a pure rigid transform, so no matrix
// decomposition is needed — the wrapper carries it directly.
function buildArrayNode(part, path, filePath, ancestors, readFile, errors, base, ctx) {
  const template = buildNode(part.child, `${path}.child`, filePath, ancestors, readFile, errors, ctx);
  if (template === null) return null;
  const placements = copyPlacements(part);
  const copies = placements.map(({ translate, rotate }, i) => ({
    kind: 'group',
    name: undefined, // structural wrapper — copy's addressable name is on the clone
    translate,
    rotate,
    scale: [1, 1, 1],
    children: [suffixNames(structuredClone(template), i)],
  }));
  return { kind: 'group', ...base, children: copies };
}

// The placement transform for each copy, in array-local space.
function copyPlacements(part) {
  const n = copyCount(part);
  const out = [];
  if (part.mode === 'linear') {
    const [ox, oy, oz] = part.offset;
    for (let i = 0; i < n; i++) out.push({ translate: [i * ox, i * oy, i * oz], rotate: [0, 0, 0] });
    return out;
  }
  if (part.mode === 'grid') {
    const [nx, ny, nz] = part.counts;
    const [sx, sy, sz] = part.spacing;
    // flattened index: x fastest, then y, then z
    for (let iz = 0; iz < nz; iz++) {
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          out.push({ translate: [ix * sx, iy * sy, iz * sz], rotate: [0, 0, 0] });
        }
      }
    }
    return out;
  }
  // radial (C40, C41)
  const axis = part.axis ?? 'y';
  const angle = part.angle ?? 360;
  const orient = part.orient ?? true;
  const full = angle === 360;
  const step = full ? 360 / n : n > 1 ? angle / (n - 1) : 0;
  const base = { x: [0, part.radius, 0], y: [part.radius, 0, 0], z: [part.radius, 0, 0] }[axis];
  const eulerFor = (theta) => ({ x: [theta, 0, 0], y: [0, theta, 0], z: [0, 0, theta] }[axis]);
  for (let i = 0; i < n; i++) {
    const theta = i * step;
    const translate = applyMatrix(rotationXYZ(eulerFor(theta)), base);
    out.push({ translate, rotate: orient ? eulerFor(theta) : [0, 0, 0] });
  }
  return out;
}

// Suffix every node name in a built subtree with _<i> (C42).
function suffixNames(node, i) {
  return suffixNamesWith(node, `_${i}`);
}

function suffixNamesWith(node, suffix) {
  if (typeof node.name === 'string') node.name = `${node.name}${suffix}`;
  for (const child of node.children ?? []) suffixNamesWith(child, suffix);
  return node;
}

// C51–C53, C63: build the child subtree once, keep it as-is, and add a
// reflected clone. The reflection is a negative-axis scale on a nameless
// wrapper (handles the full spatial reflection of the subtree via matrix
// math); the clone's names are suffixed `_mirror`. The negative determinant
// makes conformant loaders (and our OBJ writer) reverse winding so the
// mirrored solid renders outward-facing, not inside-out (C52).
function buildMirrorNode(part, path, filePath, ancestors, readFile, errors, base, ctx) {
  const template = buildNode(part.child, `${path}.child`, filePath, ancestors, readFile, errors, ctx);
  if (template === null) return null;
  const axis = { x: 0, y: 1, z: 2 }[part.axis];
  const scale = [1, 1, 1];
  scale[axis] = -1;
  const reflected = {
    kind: 'group',
    name: undefined, // structural wrapper carrying the reflection
    translate: [0, 0, 0],
    rotate: [0, 0, 0],
    scale,
    children: [suffixNamesWith(structuredClone(template), '_mirror')],
  };
  return { kind: 'group', ...base, children: [template, reflected] };
}

// C65–C74: a boolean lowers to ONE mesh node bearing the boolean's own name.
// Its operands are built as ordinary composed subtrees (so nested array/mirror/
// ref/boolean expansion and cycle detection come for free) and carried, fully
// expanded, on the synthetic part's `operands` field — geometryFor merges them
// via the CSG kernel. Unlike a group, the operands do NOT become scene nodes
// (C66). Material resolves own -> first operand's -> default (C74).
function buildBooleanNode(part, path, filePath, ancestors, readFile, errors, base, ctx) {
  const operands = part.children.map((child, i) =>
    buildNode(child, `${path}.children[${i}]`, filePath, ancestors, readFile, errors, ctx));
  if (operands.some((n) => n === null)) return null; // an operand failed to build
  // C91's "no texture inside a boolean" is validated statically within one
  // file, but a `ref` operand's target validates as its own top-level file
  // where a texture is legal. Catch the smuggle here, on the BUILT subtree:
  // otherwise firstDeclaredMaterial would promote the textureRef onto the
  // merged result, whose CSG geometry has no UVs — an invalid asset
  // (a material referencing texCoord 0 with no TEXCOORD_0 attribute).
  let textured = null;
  operands.forEach((op, i) => {
    if (textured === null) textured = findTexturedMesh(op, `${path}.children[${i}]`);
  });
  if (textured !== null) {
    errors.push({
      file: filePath,
      path: textured.path,
      message: `operand contains a textured material (part "${textured.name}") — a texture cannot be used inside a union/subtract/intersect`,
    });
    return null;
  }
  const material = part.material ?? firstDeclaredMaterial(operands[0]);
  const synthetic = { type: part.type, name: part.name, operands };
  if (material !== undefined) synthetic.material = material;
  return { kind: 'mesh', ...base, part: synthetic };
}

// First mesh node in a built operand subtree whose material carries a
// resolved texture (C91 dynamic half — reaches through ref boundaries).
function findTexturedMesh(node, path) {
  if (node.kind === 'mesh' && node.part.material?.textureRef !== undefined) {
    return { path, name: node.part.name ?? node.name };
  }
  for (const child of node.children ?? []) {
    const found = findTexturedMesh(child, path);
    if (found !== null) return found;
  }
  return null;
}

// The first material declared anywhere in an operand subtree, depth-first
// (C74's "first operand's material", well-defined even when the operand is a
// group/array/mirror that cannot itself carry one). undefined -> the writer's
// neutral default (C13).
function firstDeclaredMaterial(node) {
  if (node.kind === 'mesh') return node.part.material;
  for (const child of node.children ?? []) {
    const m = firstDeclaredMaterial(child);
    if (m !== undefined) return m;
  }
  return undefined;
}
