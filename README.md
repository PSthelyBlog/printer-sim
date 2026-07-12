# printer-sim — 2D/3D Printer Simulator plugin for Claude Code

Ask Claude to *print* a model; get a Three.js-ready asset back.

Claude authors a small declarative **blueprint** (JSON); the plugin's bundled
**printer engine** — zero-dependency Node.js — validates it and prints a
self-contained **glTF 2.0** file that Three.js loads with its stock
`GLTFLoader`. Complex models compose from sub-model blueprints, each
instanced any number of times. The blueprint is the source of truth: "make
the base wider" is a one-number edit and a reprint, not a regeneration.

```
you:    /print a wooden cart with four wheels and a red-tipped handle
claude: writes blueprints/cart/cart.blueprint.json (+ wheel.blueprint.json)
        runs the printer -> assets/cart/cart.gltf
        hands you the loader snippet and the part names
```

## Installation

```bash
claude plugin marketplace add PSthelyBlog/printer-sim
claude plugin install printer-sim@printer-sim
```

Then, in any project, ask Claude to `/print <something>`. No npm install
needed — the engine has zero runtime dependencies.

## Why blueprints instead of generated geometry code

- **Reviewable & revisable** — a 30-line JSON diff, not a wall of vertices.
- **Deterministic** — the same blueprint prints byte-identical output, every time.
- **Composable** — `ref` parts instance other blueprints (4 wheels, 1 file).
- **Self-correcting** — rejections name the exact JSON path and constraint, so
  Claude repairs its own blueprints without you debugging.
- **Loud failures** — invalid input never prints a partial or silently "fixed" model.

## Components

| piece | what it does |
|---|---|
| `/print <description>` | command: request → blueprint(s) → printed asset → integration snippet |
| `blueprint-authoring` skill | teaches Claude the format, conventions, and workflow |
| `scripts/print.mjs` | the printer CLI: `node scripts/print.mjs <blueprint> [-o out.gltf\|.glb\|.obj\|.svg] [--param name=value]... [--preview]` |
| `scripts/lib/` | the engine: params → validate → compose → tessellate → export |

Output formats follow the output extension: **glTF 2.0** (default), **GLB**
(binary glTF), **OBJ** (geometry-only, world-space baked), **SVG** (flat 2D
blueprints; +y renders up). `--preview` also writes a double-clickable HTML
viewer with the model embedded. Blueprints can declare `"params"` with
numeric defaults and use arithmetic expressions (`"height * 0.9"`) in any
numeric field — override per print with `--param height=3`, or per sub-model
instance via `ref` params. Repeat a part with an **`array`** modifier —
`linear`, `grid`, or `radial` (gear teeth, fences, bolt circles) — one edit
scales the count. Reflect a part with a **`mirror`** for symmetry, and shape
one with a **`deform`** — `twist`, `taper`, or `bend` (a twisted, tapered
part in a radial array is a turbine or auger). Cut and combine solids with a
**CSG boolean** — `subtract` a cylinder from a plate to drill a hole, `union`
parts into one watertight mesh, or `intersect` to trim to a bound.

## Blueprint at a glance

```json
{
  "blueprint": 1,
  "name": "cart",
  "parts": [
    { "type": "box", "name": "bed", "size": [1.6, 0.12, 0.9], "translate": [0, 0.45, 0] },
    { "type": "ref", "name": "wheel_fl", "file": "wheel.blueprint.json", "translate": [-0.6, 0.25, 0.5] }
  ]
}
```

Primitives: `box, sphere, cylinder, cone, torus, plane, capsule, tube, wedge,
prism` · 2D (flat or extruded): `polygon, circle, roundedRect` · structure:
`group, ref, array, mirror` · shaping: `deform` (twist/taper/bend) · CSG:
`union, subtract, intersect`.
Conventions: meters, +Y up, degrees, XYZ rotation order — all matching
Three.js defaults. Full reference: `skills/blueprint-authoring/SKILL.md`.

## Development

```bash
npm install        # dev-only deps (vitest, fast-check, Stryker, three for tests)
npm test           # 311 oracles: analytic geometry, differential-vs-Three.js,
                   # property-based, golden masters, GLTFLoader integration
npm run mutation   # StrykerJS over scripts/lib — the falsifiability gate
```

The engine itself has **zero runtime dependencies**; `three` is used only in
tests as the independent oracle. Development followed an intent-contract
workflow: every behavioral promise (byte-determinism, path-precise
rejections, correct deformed normals, mirror solidity, array bounds, …) is
enforced by a `@clause`-tagged test, and the suite is held falsifiable by
mutation testing (score ≥ 80 gate).

## License

MIT
