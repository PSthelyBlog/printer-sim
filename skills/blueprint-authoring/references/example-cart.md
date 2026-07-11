# Worked example — a cart with reusable wheels

Three files: the cart assembly, a reusable wheel sub-model, and the print
commands. Demonstrates refs (instancing), groups, 2D shapes with extrusion,
materials, and revision-by-edit.

## blueprints/cart/wheel.blueprint.json

A sub-model, centered at its own origin, lying in the plane it will roll in
(cylinder axis is +Y, so rotate 90° about Z to make it a wheel on the x-axis):

```json
{
  "blueprint": 1,
  "name": "wheel",
  "parts": [
    { "type": "cylinder", "name": "tire", "radius": 0.25, "height": 0.1, "rotate": [0, 0, 90],
      "material": { "color": "#222222", "roughness": 0.95 } },
    { "type": "cylinder", "name": "hub", "radius": 0.08, "height": 0.12, "rotate": [0, 0, 90],
      "material": { "color": "#bbbbbb", "metalness": 1, "roughness": 0.3 } }
  ]
}
```

## blueprints/cart/cart.blueprint.json

The assembly. Four instances of the wheel via `ref`, a grouped handle, and an
extruded 2D badge:

```json
{
  "blueprint": 1,
  "name": "cart",
  "unit": "meter",
  "parts": [
    { "type": "box", "name": "bed", "size": [1.6, 0.12, 0.9], "translate": [0, 0.45, 0],
      "material": { "color": "#7a5230", "roughness": 0.8 } },
    { "type": "ref", "name": "wheel_fl", "file": "wheel.blueprint.json", "translate": [-0.6, 0.25, 0.5] },
    { "type": "ref", "name": "wheel_fr", "file": "wheel.blueprint.json", "translate": [0.6, 0.25, 0.5] },
    { "type": "ref", "name": "wheel_bl", "file": "wheel.blueprint.json", "translate": [-0.6, 0.25, -0.5] },
    { "type": "ref", "name": "wheel_br", "file": "wheel.blueprint.json", "translate": [0.6, 0.25, -0.5] },
    { "type": "group", "name": "handle", "translate": [-0.85, 0.5, 0], "rotate": [0, 0, -30],
      "children": [
        { "type": "cylinder", "name": "handle_bar", "radius": 0.02, "height": 0.7, "translate": [0, 0.35, 0] },
        { "type": "sphere", "name": "handle_grip", "radius": 0.04, "translate": [0, 0.72, 0],
          "material": { "color": "#cc3344" } }
      ] },
    { "type": "polygon", "name": "badge", "points": [[0, 0.09], [-0.08, -0.06], [0, -0.02], [0.08, -0.06]],
      "extrude": 0.01, "translate": [0, 0.55, 0.46], "material": { "color": "#ddaa33", "metalness": 1 } }
  ]
}
```

## Printing and revising

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/print.mjs" blueprints/cart/cart.blueprint.json -o assets/cart/cart.gltf
```

- "Make the bed wider" → edit `size[0]` of `bed`, reprint. One-line diff.
- "Bigger wheels" → edit `wheel.blueprint.json` once; all four instances update.
- Names inside instances repeat (`tire` in each wheel); Three.js's GLTFLoader
  deduplicates them with suffixes (`tire`, `tire_1`, `tire_2`, …). To address
  a specific instance's part reliably, search within the instance node:
  `scene.getObjectByName('wheel_fl').getObjectByName(...)` matching the
  `tire` prefix, or simply traverse `wheel_fl`'s children.

## Sizing guidance

Pick real-world meters (a door ≈ 2m, a person ≈ 1.7m, a table ≈ 0.75m high).
Segment counts trade smoothness for triangles: the defaults are fine for
props; raise them only for hero objects (`sphere` 32/16 → 48/24).
