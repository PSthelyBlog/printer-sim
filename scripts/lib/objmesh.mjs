// Wavefront OBJ mesh import (contract C110–C114). Parses an external .obj file
// into the engine's indexed geometry { positions, normals, uvs, indices } — the
// same shape every tessellator returns (C12) — so an imported (sculpted,
// AI-generated, or DCC-authored) organic mesh can be placed, transformed,
// arrayed, mirrored, deformed, and textured exactly like a primitive. This is
// the composition half of the hybrid pipeline: geometry the constructive
// primitives cannot express, carried by the same declarative blueprint.
//
// Only geometry is read: `v`, `vt`, `vn`, and `f`. Grouping, smoothing, and
// material statements (o, g, s, usemtl, mtllib) are ignored — a `mesh` part's
// appearance comes from its own blueprint `material`, never the OBJ/MTL (C112).
//
// Deterministic (C1): output vertices are emitted in first-reference order,
// faces are fan-triangulated, and — when the file omits normals — smooth
// vertex normals are computed by area-weighted accumulation. Parsing never
// throws; malformed input returns { ok:false, message } naming the offending
// line so compose surfaces a clean rejection like any other (C2/C3, C113).

export function parseObj(text) {
  const vPos = []; // [x,y,z] per `v`
  const vTex = []; // [u,v] per `vt`
  const vNor = []; // [x,y,z] per `vn`
  const faces = []; // each: [{ v, t, n }, …] with 0-based indices (t/n = -1 if absent)

  const lines = text.split(/\r?\n/);
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].trim();
    if (line.length === 0 || line[0] === '#') continue;
    const tok = line.split(/\s+/);
    switch (tok[0]) {
      case 'v': {
        const p = tok.slice(1, 4).map(Number);
        if (p.length < 3 || !p.every(Number.isFinite)) return err(ln, 'malformed vertex (v) — expected three finite numbers');
        vPos.push(p);
        break;
      }
      case 'vt': {
        const u = Number(tok[1]);
        const v = tok[2] === undefined ? 0 : Number(tok[2]);
        if (!Number.isFinite(u) || !Number.isFinite(v)) return err(ln, 'malformed texture coordinate (vt)');
        vTex.push([u, v]);
        break;
      }
      case 'vn': {
        const n = tok.slice(1, 4).map(Number);
        if (n.length < 3 || !n.every(Number.isFinite)) return err(ln, 'malformed normal (vn)');
        vNor.push(n);
        break;
      }
      case 'f': {
        const refs = [];
        for (let i = 1; i < tok.length; i++) {
          const ref = parseRef(tok[i], vPos.length, vTex.length, vNor.length);
          if (ref === null) return err(ln, `malformed or out-of-range face index "${tok[i]}"`);
          refs.push(ref);
        }
        if (refs.length < 3) return err(ln, 'a face (f) needs at least three vertices');
        faces.push(refs);
        break;
      }
      // every other statement (o, g, s, usemtl, mtllib, …) is ignored
    }
  }

  if (vPos.length === 0) return { ok: false, message: 'OBJ contains no vertices (v)' };
  if (faces.length === 0) return { ok: false, message: 'OBJ contains no faces (f)' };

  // Build indexed vertices, deduping identical (v,t,n) triplets in first-seen order.
  const positions = [];
  const uvs = [];
  const normals = [];
  const indices = [];
  const keyToIndex = new Map();
  const computed = []; // per output vertex: true when the file supplied no normal
  const vertexFor = (ref) => {
    const key = `${ref.v}/${ref.t}/${ref.n}`;
    const hit = keyToIndex.get(key);
    if (hit !== undefined) return hit;
    const idx = positions.length / 3;
    const p = vPos[ref.v];
    positions.push(p[0], p[1], p[2]);
    const t = ref.t >= 0 ? vTex[ref.t] : null;
    // OBJ's vt origin is bottom-left; the engine's v runs 0 at the image top
    // (C80), so flip v to keep an imported UV set consistent with primitives.
    uvs.push(t ? t[0] : 0, t ? 1 - t[1] : 0);
    if (ref.n >= 0) {
      const n = vNor[ref.n];
      normals.push(n[0], n[1], n[2]);
      computed.push(false);
    } else {
      normals.push(0, 0, 0);
      computed.push(true);
    }
    keyToIndex.set(key, idx);
    return idx;
  };

  for (const face of faces) {
    const vi = face.map(vertexFor);
    for (let i = 1; i + 1 < vi.length; i++) indices.push(vi[0], vi[i], vi[i + 1]); // fan
  }

  // Fill in any missing normals: area-weighted (cross-product magnitude carries
  // the weight) accumulation over incident triangles, then normalize.
  if (computed.some(Boolean)) {
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      const fn = crossOfTri(positions, a, b, c);
      for (const v of [a, b, c]) {
        if (!computed[v]) continue;
        normals[v * 3] += fn[0];
        normals[v * 3 + 1] += fn[1];
        normals[v * 3 + 2] += fn[2];
      }
    }
  }
  // Normalize every vertex normal (file-provided ones may be non-unit; computed
  // ones certainly are). A vertex with no usable normal (isolated / degenerate
  // fan) falls back to +Y so we never emit a zero-length or NaN normal (C12).
  for (let v = 0; v < computed.length; v++) {
    let [nx, ny, nz] = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    let len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-12)) { nx = 0; ny = 1; nz = 0; len = 1; }
    normals[v * 3] = nx / len;
    normals[v * 3 + 1] = ny / len;
    normals[v * 3 + 2] = nz / len;
  }

  return { ok: true, geometry: { positions, normals, uvs, indices } };
}

// A single "v", "v/vt", "v/vt/vn", or "v//vn" face element to 0-based indices.
function parseRef(token, vCount, tCount, nCount) {
  const parts = token.split('/');
  const v = resolveIndex(parts[0], vCount);
  if (v === null) return null;
  let t = -1;
  let n = -1;
  if (parts.length >= 2 && parts[1] !== '') {
    t = resolveIndex(parts[1], tCount);
    if (t === null) return null;
  }
  if (parts.length >= 3 && parts[2] !== '') {
    n = resolveIndex(parts[2], nCount);
    if (n === null) return null;
  }
  return { v, t, n };
}

// OBJ indices are 1-based; a negative index counts back from the most recently
// declared element (its meaning is fixed at the point the face is parsed).
function resolveIndex(str, count) {
  if (str === undefined || str === '') return null;
  const i = Number(str);
  if (!Number.isInteger(i) || i === 0) return null;
  const zero = i > 0 ? i - 1 : count + i;
  return zero >= 0 && zero < count ? zero : null;
}

// (b−a) × (c−a): unnormalized triangle normal whose magnitude is twice the
// triangle area, so summing it area-weights the vertex-normal accumulation.
function crossOfTri(p, a, b, c) {
  const e1 = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]];
  const e2 = [p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]];
  return [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
}

function err(lineIndex, message) {
  return { ok: false, message: `${message} (line ${lineIndex + 1})` };
}
