---
name: blueprint-authoring
description: This skill should be used when the user asks to "print" a 2D/3D model, generate a Three.js asset, create a glTF model, or design/revise/compose printer-sim blueprints. Covers the blueprint JSON format, primitives, 2D shapes, sub-model composition via refs, arrays, mirror, deformers, CSG booleans (union/subtract/intersect), materials, textures (procedural patterns and image files, with per-primitive UV mapping), and the print/self-repair workflow.
version: 0.1.0
---

# Blueprint Authoring — 2D/3D Printer Simulator

Blueprints are small declarative JSON files describing a model. The bundled
engine ("the printer") turns a blueprint into a self-contained glTF 2.0 file
that Three.js loads with its stock `GLTFLoader` — no runtime library needed.
The blueprint is the source of truth: revise the model by editing the
blueprint and reprinting, never by editing the printed file.

## Printing

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/print.mjs" <blueprint.json> [-o <output>] [--param name=value]... [--preview] [--stl-ascii]
```

The output format follows the output extension: `.gltf` (default), `.glb`
(binary glTF, single compact file), `.obj` (geometry-only Wavefront,
world-space baked, for DCC/tooling interchange), `.svg` (flat 2D
blueprints only — any 3D or extruded part is a rejection naming it; blueprint
+y renders up), or `.stl` (for 3D printing — see below). `--preview` (glTF
only) writes an extra `<output>.html` that renders the model with orbit
controls when opened straight from disk — model embedded, Three.js from CDN.

**STL for 3D printing.** `-o model.stl` writes STL — the format every slicer
(Cura, PrusaSlicer, Bambu Studio) imports. Binary by default (compact);
`--stl-ascii` writes the human-readable/diff-able ASCII form. STL is baked
world-space triangles with outward per-facet normals — geometry only, no
materials/textures/colors (like OBJ). **Units:** STL is unitless and slicers
assume millimeters, but blueprints are in **meters** — a 1-meter box imports
as 1 mm, so **scale it ×1000 in your slicer** (or model in the size you want
the number to mean). A blueprint that removes nothing prints byte-identical
STL every time. `--preview` is glTF-only, so combining it with `.stl` is a
rejection.

Project convention: blueprints under `blueprints/<model>/`, printed assets
under `assets/<model>/` (generated — safe to gitignore).

The printer is deterministic (same blueprint → byte-identical output) and
all-or-nothing: on any violation it exits 1 with one stderr line per offense,
`error: <file>: <json.path>: <constraint>`, and writes nothing. Fix the named
path and re-run (up to 3 self-repair attempts before reporting failure).

## Format

```json
{
  "blueprint": 1,
  "name": "cart",
  "unit": "meter",
  "parts": [
    { "type": "box", "name": "bed", "size": [2, 0.2, 1], "translate": [0, 0.6, 0],
      "material": { "color": "#7a5230", "roughness": 0.8 } },
    { "type": "ref", "name": "wheel_left", "file": "wheel.blueprint.json", "translate": [-0.8, 0.25, 0.6] },
    { "type": "ref", "name": "wheel_right", "file": "wheel.blueprint.json", "translate": [0.8, 0.25, 0.6] }
  ]
}
```

Rules that reject a print if broken:
- `blueprint` must be `1`; `name` non-empty; `parts` non-empty.
- Part `name`s must be **unique within one blueprint file** — they become the
  Three.js node names for `scene.getObjectByName(...)`.
- Every dimension must be **> 0** (never auto-clamped).
- **Unknown fields are rejected** — no typo survives silently.
- `null` for an optional field means "absent, use the default".

Conventions: units are meters, **+Y is up**, angles are **degrees**, and
multi-axis `rotate: [x, y, z]` applies X then Y then Z — identical to
`object.rotation.set(...)` in Three.js. Solids are centered on their origin;
place them with `translate`.

Common part fields (all optional): `translate: [x,y,z]`, `rotate: [x,y,z]`
degrees, `scale: [x,y,z]` (> 0), and — on shape parts only, not `group`/`ref`
— `material: { "color": "#rrggbb", "metalness": 0-1, "roughness": 0-1,
"opacity": 0-1, "emissive": "#rrggbb", "emissiveIntensity": ≥0, "texture": {…} }`
(a material on a group would silently apply to nothing, so it is rejected).
Parts without a material print visibly neutral gray. `opacity < 1` renders
transparent. An `emissive` color makes the surface give off light (a glowing
brew, rune, or lamp); `emissiveIntensity` scales it — `> 1` drives real bloom
via the standard `KHR_materials_emissive_strength` extension. For `texture` see
[Textures](#textures--surface-appearance).

### Part types

| type | required | optional |
|---|---|---|
| `box` | `size: [w,h,d]` | |
| `sphere` | `radius` | `widthSegments` (32), `heightSegments` (16) |
| `cylinder` | `radius`, `height` | `radialSegments` (32) — axis +Y |
| `cone` | `radius`, `height` | `radialSegments` (32) — apex up |
| `torus` | `radius`, `tube` | `radialSegments` (24), `tubularSegments` (48) — lies flat |
| `plane` | `size: [w,h]` | — flat quad in xy at z=0, faces +z |
| `capsule` | `radius`, `height` | `radialSegments` (32), `capSegments` (8) — cylinder + 2 hemisphere caps; total height = height + 2·radius |
| `tube` | `innerRadius`, `outerRadius`, `height` | `radialSegments` (32) — hollow cylinder; inner < outer |
| `wedge` | `size: [w,h,d]` | — right triangular prism / ramp |
| `prism` | `sides` (≥3), `radius`, `height` | — regular n-gon prism (hex bolt, etc.) |
| `polygon` | `points: [[x,y],…]` (≥3, simple — self-intersection is rejected) | `extrude` |
| `circle` | `radius` | `segments` (48), `extrude` |
| `roundedRect` | `size: [w,h]`, `cornerRadius` | `cornerSegments` (8), `extrude` |
| `mesh` | `file` (path to a `.obj`, relative to this blueprint) | — imports an external triangle mesh; a first-class mesh part (takes its own `material` and `deform`) |
| `group` | `children: [parts…]` | — transform applies to all children |
| `ref` | `file` (path relative to this blueprint) | `params` — instances a sub-model, optionally with its own parameter values |
| `array` | `mode`, `child` | repeats `child` — see below. Carries its own transform, applied above all copies |
| `mirror` | `axis` (`x`/`y`/`z`), `child` | keeps `child` and adds its reflection across the plane ⊥ axis; reflected names get a `_mirror` suffix |
| `union` / `subtract` / `intersect` | `children: [parts…]` (≥2) | combine operand solids into one watertight mesh — merge / cut / keep-overlap (CSG). Carries its own transform and `material` |

2D shapes print as flat meshes in the xy-plane at z=0 (double-sided);
`extrude: <depth>` is the explicit opt-in that gives them depth, centered on
z=0. Rotate flat shapes with `rotate: [-90, 0, 0]` to lay them on the ground.

### Parametric blueprints

Declare numeric parameters with literal defaults; any numeric field may hold
an arithmetic expression over them (`+ - * / ( )`, unary minus, standard
precedence). Use them so "make it taller" is a one-parameter edit:

```json
{
  "blueprint": 1,
  "name": "tower",
  "params": { "height": 2, "radius": 0.4 },
  "parts": [
    { "type": "cylinder", "name": "shaft", "radius": "radius", "height": "height",
      "translate": [0, "height / 2", 0] },
    { "type": "cone", "name": "roof", "radius": "radius * 1.3", "height": "height * 0.35",
      "translate": [0, "height * 1.175", 0] }
  ]
}
```

- Override per print: `--param height=3` (repeatable). Overriding an
  undeclared name is a rejection.
- A `ref` may pass `"params": { "radius": 0.3 }` — evaluated in the parent's
  scope, so two instances of one sub-model can differ.
- Every constraint applies to the evaluated result: an expression yielding 0
  in a dimension is rejected at that field's path, like a literal 0.
- Defaults are literals only; expressions live in part fields.

### Repeating parts — the `array` modifier

An `array` repeats one `child` part into many placed copies. Use it for gears,
fences, staircases, bolt circles, grids — anything regular. Three modes:

```json
{ "type": "array", "name": "teeth", "mode": "radial", "count": 12, "radius": 1, "axis": "y",
  "child": { "type": "box", "name": "tooth", "size": [0.2, 0.3, 0.3] } }
```

- **linear** — `count`, `offset: [dx,dy,dz]`. Copy *i* is at `i × offset`.
- **grid** — `counts: [nx,ny,nz]`, `spacing: [sx,sy,sz]`. Every lattice point;
  `nx·ny·nz` copies. A count of 1 on an axis collapses it.
- **radial** — `count`, `radius`, `axis` (`x`/`y`/`z`, default `y`), `angle`
  (degrees, default 360), `orient` (default true). Copies are spaced around
  the axis; a full 360° array steps by `360/count` with no overlap. With
  `orient` each copy faces outward (gear teeth); `orient: false` keeps its
  orientation (a ring of upright posts).

Each copy's names are the child's names suffixed with the 0-based copy index:
a child `tooth` yields `tooth_0 … tooth_{count-1}`, all addressable in
Three.js. `count` (and each grid axis count) must be an integer ≥ 1 — a
count of 0, a radial `radius` of 0, or a missing `child` is a rejection. The
`child` may be any part — a primitive, a `group`, a `ref`, or another
`array` (nested arrays suffix twice: `leaf_2_1`). Counts and offsets can be
parameters, so a gear's tooth count is one `--param`.

### Deformers — shaping a part

Any mesh part may carry a `deform`: an ordered list of `twist`, `taper`, or
`bend`, each reshaping the part's own geometry along an axis (default `y`).
Order matters — they apply as written.

```json
{ "type": "box", "name": "blade", "size": [0.4, 2, 0.2],
  "deform": [{ "twist": 90, "axis": "y" }, { "taper": 0.6, "axis": "y" }] }
```

- **twist** — total degrees across the part's extent (90 = the far face is a
  quarter-turn from the near face).
- **taper** — the far-end cross-section scale (0.5 = half width at the far
  end, 1 = no taper).
- **bend** — total degrees the part curves over its extent.

Normals are recomputed so lit surfaces stay correct. Deformers apply to a
single mesh part (a primitive or 2D shape) — not to a `group`/`ref`/`array`/
`mirror` (that's a rejection). A twisted, tapered part inside a radial `array`
is a turbine or auger; amounts can be parameters.

### Symmetry — the `mirror` modifier

```json
{ "type": "mirror", "name": "arms", "axis": "x",
  "child": { "type": "capsule", "name": "arm", "radius": 0.2, "height": 1.5, "translate": [1, 0, 0] } }
```

Keeps the original and adds a reflected copy across the plane perpendicular to
`axis`. Model one half, get both — the reflection's names are `_mirror`-
suffixed (`arm` → `arm`, `arm_mirror`) and it renders as a proper solid.

For multi-axis symmetry (e.g. 4-way), don't nest `mirror` inside `mirror` —
the flat `_mirror` suffix collides, so it's rejected. Instead mirror once and
wrap the result in a `group`, or give the inner parts distinct names.

### Booleans — cutting and combining (CSG)

`union`, `subtract`, and `intersect` merge two or more operand solids
(`children`) into one new watertight mesh — the way real parts are defined by
what you cut and join. This is how you drill a hole, hollow a shell, weld two
solids into one, or trim a shape to a bound.

```json
{ "type": "subtract", "name": "bracket",
  "children": [
    { "type": "box", "name": "plate", "size": [2, 0.4, 2] },
    { "type": "cylinder", "name": "bore", "radius": 0.3, "height": 1 }
  ] }
```

- **union** — the combined volume of all children (weld solids into one).
- **subtract** — the first child minus the rest (drill/cut): `[A, B, C]` is
  `A − (B ∪ C)`.
- **intersect** — only the volume shared by every child (trim to a bound).

An operand may be **any solid subtree** — a primitive, a `group`, a `ref`, an
`array`, a `mirror`, a deformed part, or another boolean — so a drilled plate
radially arrayed, or a union of two mirrored halves, is a few lines. Operands
must be **closed solids**: a flat 2D shape or a `plane` is rejected (give a 2D
shape an `extrude` first). The result is one mesh under the boolean's own name;
the operands are merged away and are *not* separate scene nodes. Its material
is the boolean's own `material`, else the first operand's, else the default
gray.

A boolean that removes all geometry (a subtract that erases the base, an
intersect of disjoint solids) is a rejection, not an empty print — and a
boolean is 3D, so printing one to SVG is rejected. Exactly-coplanar faces
between operands are best-effort; nudge one operand slightly to avoid flush
faces if a seam looks off. A `texture` on or inside a boolean is rejected —
the cut surfaces a boolean creates have no UV mapping.

### Textures — surface appearance

A material may carry one `texture` — a procedurally generated pattern, or an
image file — applied as the surface's base color. The texture is *multiplied*
with the material's `color` (glTF semantics): use `"color": "#ffffff"` (or
omit color… the default gray tints!) to show texture pixels as-authored.
Textures appear in `.gltf`/`.glb` output; OBJ and SVG print exactly as if the
texture were absent.

Patterns — `"texture": { "pattern": "…", … }`, all fields optional:

| pattern | fields | pixels |
|---|---|---|
| `checker` | `colors` (2 hex, default white→black), `size` (256), `tiles` (8) | tiles×tiles cells; cell (i,j) is colors[(i+j)%2] |
| `stripes` | `colors`, `size`, `tiles`, `direction` (`horizontal`) | equal bands running along `direction`, alternating across it |
| `gradient` | `colors`, `size`, `direction` | linear blend colors[0] → colors[1], endpoints exact |
| `noise` | `colors`, `size`, `tiles` (lattice), `seed` (1) | smooth seeded value noise between the colors — same seed ⇒ same pixels, new seed ⇒ new pattern |

Image files — `"texture": { "image": "textures/logo.png" }`: a PNG or JPEG,
path relative to the blueprint file, embedded **verbatim** into the asset
(base64 data URI in `.gltf`, binary chunk in `.glb`) — the printed file stays
self-contained. One texture used by many parts, refs, or array copies is
embedded exactly once.

`size`, `tiles`, and `seed` accept parameter expressions. Budgets (rejections
past them): generated `size` and `tiles` ≤ 2048; image files ≤ 4 MiB, PNG/JPEG
only.

**UV mapping.** A textured part's mesh carries texture coordinates
(`TEXCOORD_0`), v = 0 at the image top, seam at the +x direction for all
revolved surfaces:

| surface | mapping |
|---|---|
| `box` faces | each face covers the full image, oriented so the image top is world **+Y** on all four side faces (a texture reads upright all the way around, not rotated on the +x/−z faces); the top cap's image-up is −Z, the bottom's is +Z |
| `wedge` faces, `prism` sides | each face covers the full image |
| `sphere` | u = longitude from +x toward +z; v = 0 at the +y pole |
| `cylinder` / `cone` / `tube` walls | u wraps the circumference; v = 0 top → 1 bottom |
| flat caps + `circle` | the disc inscribed in the image square |
| `torus` | u around the main ring; v around the tube |
| `capsule` | u wraps; v = arc length from top pole to bottom pole |
| `plane`, flat 2D shapes, extrusion caps | outline normalized to its bounding square, +y = image top |
| extrusion side walls | u = fraction of the outline perimeter; v = front → back |

Deformers reshape a part but never change its UVs — the texture rides the
bent/twisted/tapered surface.

### Importing external meshes

The constructive primitives excel at hard-surface and modular shapes, but some
assets are organic — a sculpted statue, a creature, a hero prop no combination
of boxes and booleans reaches. A `mesh` part imports one from an external
Wavefront `.obj` (the format every sculpt / DCC / image-to-3D tool exports):

```json
{ "type": "mesh", "name": "gem", "file": "gem.obj",
  "material": { "color": "#0e7a4a", "emissive": "#54ffa6", "emissiveIntensity": 3 } }
```

The `.obj` resolves relative to the blueprint (like a `ref` or an image
texture) and is read once per print. Only geometry is imported (`v`, `vt`,
`vn`, `f`; faces are fan-triangulated, and normals are computed when the file
omits them) — the mesh's appearance comes from the part's own `material`, not
any `.mtl`. An imported mesh is a **first-class mesh part**: it carries a
`material`, deformers ride its surface, and it composes through `array`,
`mirror`, and world transforms exactly like a primitive. This is the hybrid
workflow — keep the parametric, addressable primitives for everything they do
well, and drop in an imported mesh only where organic form demands it, with
both halves living in one blueprint and printing to one glTF.

### Composing complex models

Split anything repeated or logically separate into its own blueprint file and
instance it with `ref` parts — each `ref` produces an independent instance at
its own transform. Refs resolve relative to the referencing file, may nest to
any depth, and cycles are rejected with the file chain named. Design
sub-models centered at their own origin so instances place cleanly.

For a full worked example (multi-file model, 2D + extrusion + materials), see
[references/example-cart.md](references/example-cart.md).

## Integration in Three.js

```js
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
new GLTFLoader().load('assets/cart/cart.gltf', (gltf) => {
  scene.add(gltf.scene);
  gltf.scene.getObjectByName('wheel_left').rotation.x += 0.1; // parts are addressable
});
```

Every blueprint part name exists as a node in the loaded scene, case-preserved.
Materials are standard PBR (`MeshStandardMaterial`) — add lights to the scene.
