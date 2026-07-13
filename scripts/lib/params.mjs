// Parametric blueprints (contract C30–C36). A blueprint may declare
// "params" with numeric literal defaults (C35); any numeric field may hold
// a string expression over declared params, numeric literals, + - * / ( )
// and unary minus with standard precedence (C30). Substitution runs BEFORE
// validation, so every constraint applies to the evaluated result exactly
// as to a literal (C32). No eval/Function — a small recursive-descent
// parser keeps evaluation deterministic and inert.

// --- expression evaluation ---

// Returns { value } or { error } — never throws.
export function evaluateExpression(src, scope) {
  if (typeof src !== 'string' || src.trim() === '') {
    return { error: 'expression must be a non-empty string' };
  }
  let pos = 0;
  const s = src;
  const skipWs = () => {
    while (pos < s.length && (s[pos] === ' ' || s[pos] === '\t')) pos++;
  };
  let failed = null;
  const fail = (message) => {
    if (failed === null) failed = message;
    return 0;
  };

  function parseExpr() {
    let v = parseTerm();
    skipWs();
    while (failed === null && (s[pos] === '+' || s[pos] === '-')) {
      const op = s[pos++];
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
      skipWs();
    }
    return v;
  }

  function parseTerm() {
    let v = parseFactor();
    skipWs();
    while (failed === null && (s[pos] === '*' || s[pos] === '/')) {
      const op = s[pos++];
      const r = parseFactor();
      v = op === '*' ? v * r : v / r;
      skipWs();
    }
    return v;
  }

  // Nesting bound: every recursion level passes through parseFactor, so a
  // depth cap turns adversarially deep input (thousands of parens or unary
  // minuses) into a normal path-named rejection instead of a stack overflow.
  let depth = 0;
  function parseFactor() {
    depth++;
    const v = parseFactorInner();
    depth--;
    return v;
  }

  function parseFactorInner() {
    skipWs();
    if (failed !== null) return 0;
    if (depth > 100) return fail('expression too deeply nested (max 100 levels)');
    if (pos >= s.length) return fail('unexpected end of expression');
    const ch = s[pos];
    if (ch === '-') {
      pos++;
      return -parseFactor();
    }
    if (ch === '(') {
      pos++;
      const v = parseExpr();
      skipWs();
      if (s[pos] !== ')') return fail('expected ")"');
      pos++;
      return v;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^[0-9]*\.?[0-9]+/.exec(s.slice(pos));
      if (m === null) return fail(`invalid number at position ${pos}`);
      pos += m[0].length;
      return Number(m[0]);
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(pos));
      pos += m[0].length;
      if (!(m[0] in scope)) return fail(`unknown parameter "${m[0]}"`);
      return scope[m[0]];
    }
    return fail(`unexpected character "${ch}" at position ${pos}`);
  }

  const value = parseExpr();
  skipWs();
  if (failed === null && pos < s.length) {
    failed = `unexpected character "${s[pos]}" at position ${pos}`;
  }
  if (failed !== null) return { error: failed };
  if (!Number.isFinite(value)) return { error: 'expression result is not a finite number' };
  return { value };
}

// --- parameter scope ---

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function declaredParams(rawDoc) {
  const params = rawDoc !== null && typeof rawDoc === 'object' ? rawDoc.params : undefined;
  if (params === null || params === undefined || typeof params !== 'object' || Array.isArray(params)) return [];
  return Object.keys(params);
}

// Validates the params block and merges overrides (already checked to be
// declared by the caller, which knows the right error site — C33, C34).
function buildScope(rawDoc, overrides, errors) {
  const scope = {};
  const params = rawDoc.params;
  if (params === undefined || params === null) {
    return scope;
  }
  if (typeof params !== 'object' || Array.isArray(params)) {
    errors.push({ path: 'params', message: 'must be an object of numeric defaults' });
    return scope;
  }
  for (const [name, value] of Object.entries(params)) {
    if (!IDENT_RE.test(name)) {
      errors.push({ path: `params.${name}`, message: 'parameter names must be identifiers (letters, digits, _)' });
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      // C35: defaults are numeric literals only — expressions included
      errors.push({ path: `params.${name}`, message: 'parameter defaults must be numeric literals' });
      continue;
    }
    scope[name] = value;
  }
  for (const [name, value] of Object.entries(overrides)) {
    if (name in scope) scope[name] = value;
  }
  return scope;
}

// --- substitution walk ---

// Numeric positions per part type; kept consistent with validate.mjs's
// field lists (pinned by an oracle). Values listed here that hold a string
// are evaluated; string fields (name, color, file, unit) never are.
export const SCALAR_FIELDS = [
  'radius', 'height', 'tube', 'extrude', 'cornerRadius',
  'widthSegments', 'heightSegments', 'radialSegments', 'tubularSegments',
  'segments', 'cornerSegments',
  'innerRadius', 'outerRadius', 'sides', 'capSegments', // new primitives
  'count', 'angle', // array modifiers
];
export const VEC_FIELDS = ['translate', 'rotate', 'scale', 'size', 'offset', 'counts', 'spacing'];
const MATERIAL_NUMERIC_FIELDS = ['metalness', 'roughness', 'opacity'];
// texture numeric fields join the walk (C90), so C32's constraints apply to
// their evaluated results exactly as to literals
export const TEXTURE_NUMERIC_FIELDS = ['size', 'tiles', 'seed'];

// Substitute expressions throughout a raw parsed blueprint. Returns
// { doc, errors } — doc has every expression replaced by its value.
export function substituteParams(rawDoc, overrides = {}) {
  const errors = [];
  if (rawDoc === null || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) {
    return { doc: rawDoc, errors }; // validate.mjs rejects the shape itself
  }
  const scope = buildScope(rawDoc, overrides, errors);
  if (errors.length > 0) return { doc: rawDoc, errors };

  const evalAt = (value, path) => {
    if (typeof value !== 'string') return value;
    const result = evaluateExpression(value, scope);
    if ('error' in result) {
      errors.push({ path, message: result.error });
      return value;
    }
    return result.value;
  };

  const doc = { ...rawDoc };
  if (Array.isArray(doc.parts)) {
    doc.parts = doc.parts.map((part, i) => substitutePart(part, `parts[${i}]`, evalAt));
  }
  return { doc, errors };
}

function substitutePart(part, path, evalAt) {
  if (part === null || typeof part !== 'object' || Array.isArray(part)) return part;
  const out = { ...part };
  for (const field of SCALAR_FIELDS) {
    if (field in out) out[field] = evalAt(out[field], `${path}.${field}`);
  }
  for (const field of VEC_FIELDS) {
    if (Array.isArray(out[field])) {
      out[field] = out[field].map((v, i) => evalAt(v, `${path}.${field}[${i}]`));
    }
  }
  if (out.material !== null && typeof out.material === 'object' && !Array.isArray(out.material)) {
    const material = { ...out.material };
    for (const field of MATERIAL_NUMERIC_FIELDS) {
      if (field in material) material[field] = evalAt(material[field], `${path}.material.${field}`);
    }
    if (material.texture !== null && typeof material.texture === 'object' && !Array.isArray(material.texture)) {
      const texture = { ...material.texture };
      for (const field of TEXTURE_NUMERIC_FIELDS) {
        if (field in texture) texture[field] = evalAt(texture[field], `${path}.material.texture.${field}`);
      }
      material.texture = texture;
    }
    out.material = material;
  }
  if (Array.isArray(out.points)) {
    out.points = out.points.map((point, i) =>
      Array.isArray(point) ? point.map((v, j) => evalAt(v, `${path}.points[${i}][${j}]`)) : point,
    );
  }
  // ref params evaluate in the PARENT's scope (C34), becoming the child's
  // concrete overrides before the child file is loaded
  if (out.type === 'ref' && out.params !== null && typeof out.params === 'object' && !Array.isArray(out.params)) {
    const refParams = { ...out.params };
    for (const [name, value] of Object.entries(refParams)) {
      refParams[name] = evalAt(value, `${path}.params.${name}`);
    }
    out.params = refParams;
  }
  if (Array.isArray(out.children)) {
    out.children = out.children.map((child, i) => substitutePart(child, `${path}.children[${i}]`, evalAt));
  }
  // an array or mirror modifier's child is a nested part — recurse so its
  // expressions evaluate in this same scope
  if ((out.type === 'array' || out.type === 'mirror') && out.child !== undefined) {
    out.child = substitutePart(out.child, `${path}.child`, evalAt);
  }
  // deformer amounts (twist/taper/bend) may be expressions
  if (Array.isArray(out.deform)) {
    out.deform = out.deform.map((d, i) => {
      if (d === null || typeof d !== 'object' || Array.isArray(d)) return d;
      const nd = { ...d };
      for (const kind of ['twist', 'taper', 'bend']) {
        if (kind in nd) nd[kind] = evalAt(nd[kind], `${path}.deform[${i}].${kind}`);
      }
      return nd;
    });
  }
  return out;
}
