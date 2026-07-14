// Blueprint validation. Collects every violation as { path, message } with
// the JSON path of the offense (contract C2, C3). Dimensions must be > 0
// (C4). Explicit null means "absent — use the default" (C17), applied by
// normalize() before the rules run.

import { checkTexture } from './texture.mjs';

export { TYPE_FIELDS };

export const BOOLEAN_TYPES = ['union', 'subtract', 'intersect'];

export const PART_TYPES = [
  'box', 'sphere', 'cylinder', 'cone', 'torus', 'plane',
  'polygon', 'circle', 'roundedRect',
  'capsule', 'tube', 'wedge', 'prism',
  'mesh',
  'group', 'ref', 'array', 'mirror',
  ...BOOLEAN_TYPES,
];

export const ARRAY_MODES = ['linear', 'grid', 'radial'];
export const DEFORM_KINDS = ['twist', 'taper', 'bend'];
const AXES = ['x', 'y', 'z'];
const SHAPE_2D_TYPES = ['polygon', 'circle', 'roundedRect'];

const COMMON_FIELDS = ['type', 'name', 'translate', 'rotate', 'scale'];

// Mesh parts (primitives, 2D shapes, and imported meshes) render geometry, so
// they alone accept a `material` and a `deform` — on a group/ref/array/mirror
// those would be silent no-ops, rejected as unknown fields (C2's principle;
// deform C59). An imported `mesh` is a first-class mesh part on both counts:
// it takes its own material (C112) and deformers ride its surface (C114).
const MESH_PART_TYPES = [
  'box', 'sphere', 'cylinder', 'cone', 'torus', 'plane',
  'polygon', 'circle', 'roundedRect', 'capsule', 'tube', 'wedge', 'prism',
  'mesh',
];
// A boolean result renders as one mesh, so it carries a `material` (C74) — but
// it is NOT a mesh part for `deform` purposes: deformers apply only to a single
// primitive's own geometry, so `deform` on a boolean is rejected (C76, as C59).
const MATERIAL_TYPES = [...MESH_PART_TYPES, ...BOOLEAN_TYPES];

const TYPE_FIELDS = {
  box: ['size'],
  sphere: ['radius', 'widthSegments', 'heightSegments'],
  cylinder: ['radius', 'height', 'radialSegments'],
  cone: ['radius', 'height', 'radialSegments'],
  torus: ['radius', 'tube', 'radialSegments', 'tubularSegments'],
  plane: ['size'],
  polygon: ['points', 'extrude'],
  circle: ['radius', 'segments', 'extrude'],
  roundedRect: ['size', 'cornerRadius', 'cornerSegments', 'extrude'],
  capsule: ['radius', 'height', 'radialSegments', 'capSegments'],
  tube: ['innerRadius', 'outerRadius', 'height', 'radialSegments'],
  wedge: ['size'],
  prism: ['sides', 'radius', 'height'],
  mesh: ['file'],
  group: ['children'],
  ref: ['file', 'params'],
  array: ['mode', 'child', 'count', 'offset', 'counts', 'spacing', 'radius', 'axis', 'angle', 'orient'],
  mirror: ['axis', 'child'],
  union: ['children'],
  subtract: ['children'],
  intersect: ['children'],
};

// C17: a property explicitly set to null is treated as absent.
export function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null) continue;
      out[k] = normalize(v);
    }
    return out;
  }
  return value;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

export function validateBlueprint(raw, options = {}) {
  const doc = normalize(raw);
  const errors = [];
  if (!isObject(doc)) {
    return { ok: false, errors: [{ path: '$', message: 'blueprint must be a JSON object' }], doc };
  }
  for (const key of Object.keys(doc)) {
    if (!['blueprint', 'name', 'unit', 'parts', 'params'].includes(key)) {
      errors.push({ path: key, message: 'unknown field (allowed: blueprint, name, unit, parts, params)' });
    }
  }
  if (doc.blueprint !== 1) {
    errors.push({ path: 'blueprint', message: 'must be the number 1 (format version)' });
  }
  if (typeof doc.name !== 'string' || doc.name.length === 0) {
    errors.push({ path: 'name', message: 'must be a non-empty string' });
  }
  if (doc.unit !== undefined && doc.unit !== 'meter') {
    errors.push({ path: 'unit', message: 'must be "meter" (the only unit in v1)' });
  }
  if (!Array.isArray(doc.parts) || doc.parts.length === 0) {
    errors.push({ path: 'parts', message: 'must be a non-empty array of parts' });
  } else {
    doc.parts.forEach((part, i) => validatePart(part, `parts[${i}]`, errors, options, false));
  }
  return { ok: errors.length === 0, errors, doc };
}

// inBoolean: true while inside a union/subtract/intersect subtree — textures
// are rejected there (C91): operands merge into one mesh whose cut surfaces
// have no UV parameterization, and C74's material inheritance must never
// smuggle a texture up onto the boolean result.
function validatePart(part, path, errors, options = {}, inBoolean = false) {
  if (!isObject(part)) {
    errors.push({ path, message: 'part must be a JSON object' });
    return;
  }
  if (typeof part.type !== 'string' || !PART_TYPES.includes(part.type)) {
    errors.push({ path: `${path}.type`, message: `must be one of: ${PART_TYPES.join(', ')}` });
    return;
  }
  const hasMaterial = MATERIAL_TYPES.includes(part.type);
  const isMesh = MESH_PART_TYPES.includes(part.type);
  const allowed = [
    ...COMMON_FIELDS,
    ...(hasMaterial ? ['material'] : []),
    ...(isMesh ? ['deform'] : []), // C59: deformers only on mesh parts
    ...TYPE_FIELDS[part.type],
  ];
  for (const key of Object.keys(part)) {
    if (!allowed.includes(key)) {
      errors.push({ path: `${path}.${key}`, message: `unknown field for type "${part.type}" (allowed: ${allowed.join(', ')})` });
    }
  }
  if (typeof part.name !== 'string' || part.name.length === 0) {
    errors.push({ path: `${path}.name`, message: 'must be a non-empty string' });
  }
  checkVec3(part.translate, `${path}.translate`, errors, {});
  checkVec3(part.rotate, `${path}.rotate`, errors, {});
  checkVec3(part.scale, `${path}.scale`, errors, { positive: true });
  const textureAllowed = !inBoolean && !BOOLEAN_TYPES.includes(part.type);
  if (hasMaterial && part.material !== undefined) checkMaterial(part.material, `${path}.material`, errors, options, textureAllowed);
  if (isMesh && part.deform !== undefined) checkDeform(part.deform, `${path}.deform`, errors);

  const dim = (field) => checkDimension(part[field], `${path}.${field}`, errors, field in requiredOf(part.type));
  const seg = (field, min, max) => checkSegments(part[field], `${path}.${field}`, errors, min, max);

  switch (part.type) {
    case 'box':
      checkSizeVec(part.size, `${path}.size`, errors, 3);
      break;
    case 'sphere':
      dim('radius');
      seg('widthSegments', 3, 256);
      seg('heightSegments', 2, 128);
      break;
    case 'cylinder':
    case 'cone':
      dim('radius');
      dim('height');
      seg('radialSegments', 3, 256);
      break;
    case 'torus':
      dim('radius');
      dim('tube');
      seg('radialSegments', 3, 256);
      seg('tubularSegments', 3, 256);
      break;
    case 'plane':
      checkSizeVec(part.size, `${path}.size`, errors, 2);
      break;
    case 'capsule':
      dim('radius');
      dim('height');
      seg('radialSegments', 3, 256);
      seg('capSegments', 1, 64);
      break;
    case 'tube':
      checkDimension(part.innerRadius, `${path}.innerRadius`, errors, true);
      checkDimension(part.outerRadius, `${path}.outerRadius`, errors, true);
      dim('height');
      seg('radialSegments', 3, 256);
      if (isFiniteNumber(part.innerRadius) && isFiniteNumber(part.outerRadius) && part.innerRadius >= part.outerRadius) {
        errors.push({ path: `${path}.innerRadius`, message: 'must be less than outerRadius' });
      }
      break;
    case 'wedge':
      checkSizeVec(part.size, `${path}.size`, errors, 3);
      break;
    case 'prism':
      if (!Number.isInteger(part.sides) || part.sides < 3) {
        errors.push({ path: `${path}.sides`, message: 'must be an integer greater than or equal to 3' });
      }
      dim('radius');
      dim('height');
      break;
    case 'mesh':
      // C110: the sole geometry source is an external .obj file, resolved and
      // parsed at compose time relative to this blueprint (like a ref/image).
      if (typeof part.file !== 'string' || part.file.length === 0) {
        errors.push({ path: `${path}.file`, message: 'must be a non-empty string (path to an .obj mesh file)' });
      }
      break;
    case 'polygon':
      checkPoints(part.points, `${path}.points`, errors);
      if (part.extrude !== undefined) checkDimension(part.extrude, `${path}.extrude`, errors, true);
      break;
    case 'circle':
      dim('radius');
      seg('segments', 3, 256);
      if (part.extrude !== undefined) checkDimension(part.extrude, `${path}.extrude`, errors, true);
      break;
    case 'roundedRect': {
      checkSizeVec(part.size, `${path}.size`, errors, 2);
      checkDimension(part.cornerRadius, `${path}.cornerRadius`, errors, true);
      seg('cornerSegments', 1, 64);
      if (part.extrude !== undefined) checkDimension(part.extrude, `${path}.extrude`, errors, true);
      if (
        Array.isArray(part.size) && part.size.length === 2 &&
        isFiniteNumber(part.cornerRadius) &&
        isFiniteNumber(part.size[0]) && isFiniteNumber(part.size[1]) &&
        part.cornerRadius > Math.min(part.size[0], part.size[1]) / 2
      ) {
        errors.push({ path: `${path}.cornerRadius`, message: 'must be at most half of the smaller side' });
      }
      break;
    }
    case 'group':
      if (!Array.isArray(part.children) || part.children.length === 0) {
        errors.push({ path: `${path}.children`, message: 'must be a non-empty array of parts' });
      } else {
        part.children.forEach((child, i) => validatePart(child, `${path}.children[${i}]`, errors, options, inBoolean));
      }
      break;
    case 'ref':
      if (typeof part.file !== 'string' || part.file.length === 0) {
        errors.push({ path: `${path}.file`, message: 'must be a non-empty string (path to a blueprint file)' });
      }
      // expressions were already evaluated in the parent's scope, so by the
      // time validation runs every passed param must be a finite number
      if (part.params !== undefined) {
        if (!isObject(part.params)) {
          errors.push({ path: `${path}.params`, message: 'must be an object of parameter values' });
        } else {
          for (const [name, value] of Object.entries(part.params)) {
            if (!isFiniteNumber(value)) {
              errors.push({ path: `${path}.params.${name}`, message: 'must be a finite number (or an expression evaluating to one)' });
            }
          }
        }
      }
      break;
    case 'array':
      validateArray(part, path, errors, options, inBoolean);
      break;
    case 'mirror':
      if (part.axis === undefined) {
        errors.push({ path: `${path}.axis`, message: 'required field is missing (x, y, or z)' });
      } else if (!AXES.includes(part.axis)) {
        errors.push({ path: `${path}.axis`, message: 'must be one of: x, y, z' });
      }
      if (part.child === undefined) {
        errors.push({ path: `${path}.child`, message: 'required field is missing (the part to mirror)' });
      } else {
        validatePart(part.child, `${path}.child`, errors, options, inBoolean);
      }
      break;
    case 'union':
    case 'subtract':
    case 'intersect':
      // C65: two or more operand subtrees. C72 (static half): each operand
      // must be a closed solid — a flat 2D shape or plane operand is rejected
      // at its own path (the dynamic non-manifold guard backstops the rest).
      if (!Array.isArray(part.children) || part.children.length < 2) {
        errors.push({ path: `${path}.children`, message: 'must be an array of at least 2 operand parts' });
      } else {
        part.children.forEach((child, i) => {
          validatePart(child, `${path}.children[${i}]`, errors, options, true); // C91: no textures below here
          checkOperandSolid(child, `${path}.children[${i}]`, errors);
        });
      }
      break;
  }
}

// C72 (static): a boolean operand must be a closed solid. A `plane` or a
// non-extruded 2D shape is an open surface — reject it (naming its JSON path,
// C3), recursing through group/array/mirror to the offending leaf. Primitives,
// extruded 2D shapes, nested booleans, and refs are treated as solid (a ref is
// opaque; the dynamic operand guard in csg.mjs backstops it).
function checkOperandSolid(part, path, errors) {
  if (!isObject(part) || typeof part.type !== 'string') return;
  if (part.type === 'plane') {
    errors.push({ path, message: 'a plane is a flat open surface and cannot be a boolean operand (operands must be closed solids)' });
    return;
  }
  if (SHAPE_2D_TYPES.includes(part.type) && part.extrude === undefined) {
    errors.push({ path, message: `a flat 2D ${part.type} is an open surface — give it an extrude to use it as a boolean operand` });
    return;
  }
  if (part.type === 'group' && Array.isArray(part.children)) {
    part.children.forEach((c, i) => checkOperandSolid(c, `${path}.children[${i}]`, errors));
  } else if ((part.type === 'array' || part.type === 'mirror') && part.child !== undefined) {
    checkOperandSolid(part.child, `${path}.child`, errors);
  }
}

// C55–C61: a deformer list; each entry names exactly one kind (twist/taper/
// bend) with a finite amount, plus an optional axis. Unknown kinds, missing
// amounts, and non-finite amounts are rejections at the entry's path.
function checkDeform(deform, path, errors) {
  if (!Array.isArray(deform)) {
    errors.push({ path, message: 'must be an array of deformers (e.g. [{ "twist": 90, "axis": "y" }])' });
    return;
  }
  deform.forEach((d, i) => {
    const p = `${path}[${i}]`;
    if (!isObject(d)) {
      errors.push({ path: p, message: 'must be an object naming one deformer (twist, taper, or bend)' });
      return;
    }
    const kinds = DEFORM_KINDS.filter((k) => k in d);
    if (kinds.length !== 1) {
      errors.push({ path: p, message: `must name exactly one of: ${DEFORM_KINDS.join(', ')}` });
      return;
    }
    const kind = kinds[0];
    if (!isFiniteNumber(d[kind])) {
      errors.push({ path: `${p}.${kind}`, message: 'must be a finite number' });
    }
    for (const key of Object.keys(d)) {
      if (key !== kind && key !== 'axis') {
        errors.push({ path: `${p}.${key}`, message: `unknown field for a ${kind} deformer (allowed: ${kind}, axis)` });
      }
    }
    if (d.axis !== undefined && !AXES.includes(d.axis)) {
      errors.push({ path: `${p}.axis`, message: 'must be one of: x, y, z' });
    }
  });
}

// C37–C45: an array repeats its child; per-mode fields are validated with
// path-precise errors. count/counts are integers >= 1 (C43).
function validateArray(part, path, errors, options = {}, inBoolean = false) {
  if (typeof part.mode !== 'string' || !ARRAY_MODES.includes(part.mode)) {
    errors.push({ path: `${path}.mode`, message: `must be one of: ${ARRAY_MODES.join(', ')}` });
  }
  if (part.child === undefined) {
    errors.push({ path: `${path}.child`, message: 'required field is missing (the part to repeat)' });
  } else {
    validatePart(part.child, `${path}.child`, errors, options, inBoolean);
  }
  switch (part.mode) {
    case 'linear':
      checkCount(part.count, `${path}.count`, errors);
      checkVec3(part.offset, `${path}.offset`, errors, {});
      if (part.offset === undefined) errors.push({ path: `${path}.offset`, message: 'required field is missing' });
      break;
    case 'grid':
      checkCountVec(part.counts, `${path}.counts`, errors);
      checkVec3(part.spacing, `${path}.spacing`, errors, {});
      if (part.spacing === undefined) errors.push({ path: `${path}.spacing`, message: 'required field is missing' });
      break;
    case 'radial':
      checkCount(part.count, `${path}.count`, errors);
      checkDimension(part.radius, `${path}.radius`, errors, true);
      if (part.axis !== undefined && !AXES.includes(part.axis)) {
        errors.push({ path: `${path}.axis`, message: 'must be one of: x, y, z' });
      }
      if (part.angle !== undefined) checkDimension(part.angle, `${path}.angle`, errors, true);
      if (part.orient !== undefined && typeof part.orient !== 'boolean') {
        errors.push({ path: `${path}.orient`, message: 'must be true or false' });
      }
      break;
  }
}

// C43: a repetition count is an integer >= 1.
function checkCount(value, path, errors) {
  if (value === undefined) {
    errors.push({ path, message: 'required field is missing' });
    return;
  }
  if (!Number.isInteger(value) || value < 1) {
    errors.push({ path, message: 'must be an integer greater than or equal to 1' });
  }
}

function checkCountVec(value, path, errors) {
  if (value === undefined) {
    errors.push({ path, message: 'required field is missing' });
    return;
  }
  if (!Array.isArray(value) || value.length !== 3) {
    errors.push({ path, message: 'must be an array of 3 integer counts' });
    return;
  }
  value.forEach((v, i) => {
    if (!Number.isInteger(v) || v < 1) {
      errors.push({ path: `${path}[${i}]`, message: 'must be an integer greater than or equal to 1' });
    }
  });
}

// Required scalar dimensions per type (everything listed here must be present).
function requiredOf(type) {
  return {
    sphere: { radius: true },
    cylinder: { radius: true, height: true },
    cone: { radius: true, height: true },
    torus: { radius: true, tube: true },
    circle: { radius: true },
    capsule: { radius: true, height: true },
    tube: { height: true },
    prism: { radius: true, height: true },
  }[type] ?? {};
}

// C4: dimensions are finite numbers strictly greater than 0.
function checkDimension(value, path, errors, required) {
  if (value === undefined) {
    if (required) errors.push({ path, message: 'required field is missing' });
    return;
  }
  if (!isFiniteNumber(value) || value <= 0) {
    errors.push({ path, message: 'must be a finite number greater than 0' });
  }
}

function checkSizeVec(value, path, errors, length) {
  if (value === undefined) {
    errors.push({ path, message: 'required field is missing' });
    return;
  }
  if (!Array.isArray(value) || value.length !== length) {
    errors.push({ path, message: `must be an array of ${length} numbers` });
    return;
  }
  value.forEach((v, i) => {
    if (!isFiniteNumber(v) || v <= 0) {
      errors.push({ path: `${path}[${i}]`, message: 'must be a finite number greater than 0' });
    }
  });
}

function checkSegments(value, path, errors, min, max) {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value < min || value > max) {
    errors.push({ path, message: `must be an integer between ${min} and ${max}` });
  }
}

function checkVec3(value, path, errors, { positive = false }) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length !== 3) {
    errors.push({ path, message: 'must be an array of 3 numbers' });
    return;
  }
  value.forEach((v, i) => {
    if (!isFiniteNumber(v) || (positive && v <= 0)) {
      errors.push({
        path: `${path}[${i}]`,
        message: positive ? 'must be a finite number greater than 0' : 'must be a finite number',
      });
    }
  });
}

function checkMaterial(mat, path, errors, options = {}, textureAllowed = true) {
  if (!isObject(mat)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  const allowed = ['color', 'metalness', 'roughness', 'opacity', 'texture', 'emissive', 'emissiveIntensity'];
  for (const key of Object.keys(mat)) {
    if (!allowed.includes(key)) {
      errors.push({ path: `${path}.${key}`, message: `unknown field (allowed: ${allowed.join(', ')})` });
    }
  }
  for (const key of ['color', 'emissive']) {
    if (mat[key] !== undefined && !/^#[0-9a-fA-F]{6}$/.test(mat[key])) {
      errors.push({ path: `${path}.${key}`, message: 'must be a hex color string like "#4488ff"' });
    }
  }
  for (const key of ['metalness', 'roughness', 'opacity']) {
    if (mat[key] !== undefined && (!isFiniteNumber(mat[key]) || mat[key] < 0 || mat[key] > 1)) {
      errors.push({ path: `${path}.${key}`, message: 'must be a number between 0 and 1' });
    }
  }
  // C115: emissive light output. Intensity is NOT clamped to [0,1] — values
  // above 1 drive real glow (bloom) via KHR_materials_emissive_strength — so
  // it is only required to be finite and non-negative.
  if (mat.emissiveIntensity !== undefined && (!isFiniteNumber(mat.emissiveIntensity) || mat.emissiveIntensity < 0)) {
    errors.push({ path: `${path}.emissiveIntensity`, message: 'must be a number greater than or equal to 0' });
  }
  if (mat.texture !== undefined) {
    if (!textureAllowed) {
      // C91: boolean cut surfaces have no UV parameterization
      errors.push({ path: `${path}.texture`, message: 'a texture cannot be declared on or inside a union/subtract/intersect part' });
    } else {
      checkTexture(mat.texture, `${path}.texture`, errors, options);
    }
  }
}

function checkPoints(points, path, errors) {
  if (!Array.isArray(points) || points.length < 3) {
    errors.push({ path, message: 'must be an array of at least 3 [x, y] points' });
    return;
  }
  let bad = false;
  points.forEach((p, i) => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(isFiniteNumber)) {
      errors.push({ path: `${path}[${i}]`, message: 'must be an [x, y] pair of finite numbers' });
      bad = true;
    }
  });
  if (bad) return;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    if (ax === bx && ay === by) {
      errors.push({ path: `${path}[${i}]`, message: 'consecutive points must not be identical' });
      return;
    }
  }
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    area += x0 * y1 - x1 * y0;
  }
  if (area === 0) {
    errors.push({ path, message: 'polygon must enclose a non-zero area' });
    return;
  }
  const n = points.length;
  // spikes: an edge that exactly reverses along its predecessor
  for (let i = 0; i < n; i++) {
    const prev = points[(i + n - 1) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const cross = (curr[0] - prev[0]) * (next[1] - curr[1]) - (curr[1] - prev[1]) * (next[0] - curr[0]);
    const dot = (curr[0] - prev[0]) * (next[0] - curr[0]) + (curr[1] - prev[1]) * (next[1] - curr[1]);
    if (cross === 0 && dot < 0) {
      errors.push({ path: `${path}[${i}]`, message: 'polygon must be simple: the boundary reverses onto itself here' });
      return;
    }
  }
  // simplicity: no two non-adjacent edges may intersect or touch
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // adjacent edges share a vertex by design
      if (segmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) {
        errors.push({ path, message: `polygon must be simple: edge ${i} intersects edge ${j}` });
        return;
      }
    }
  }
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a, b, p) {
  return (
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])
  );
}

function segmentsIntersect(p1, p2, p3, p4) {
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  if (d1 === 0 && onSegment(p3, p4, p1)) return true;
  if (d2 === 0 && onSegment(p3, p4, p2)) return true;
  if (d3 === 0 && onSegment(p1, p2, p3)) return true;
  if (d4 === 0 && onSegment(p1, p2, p4)) return true;
  return false;
}
