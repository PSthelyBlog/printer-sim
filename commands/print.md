---
name: print
description: Print a 2D/3D model — Claude writes a blueprint and the Printer Simulator generates a Three.js-ready glTF asset
argument-hint: <description of the model to print>
---

Print a model for the user: turn their description into blueprint file(s), run
the Printer Simulator engine, and hand back a Three.js-ready asset.

The blueprint format, primitives, and composition rules are documented in the
`blueprint-authoring` skill — follow it. Summary of the workflow:

1. **Understand the model.** Extract the shape, key dimensions (default to
   meters, +Y up), colors/materials, and whether it decomposes into reusable
   sub-models. If the user gave no dimensions, choose sensible real-world ones
   and say what you chose. Do not ask questions for simple objects.

2. **Author the blueprint(s).** Write to `blueprints/<model>/<model>.blueprint.json`
   in the user's project. Reusable or repeated parts (wheels, legs, columns)
   get their own blueprint files next to it, included via `ref` parts — one
   blueprint per sub-model.

3. **Print.** Run:
   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/print.mjs" blueprints/<model>/<model>.blueprint.json -o assets/<model>/<model>.gltf
   ```
   Blueprints live in `blueprints/`, printed assets in `assets/` — sources you
   edit vs generated files you load. Variants: `-o <model>.glb` for binary
   glTF, `-o <model>.obj` for Wavefront OBJ, `-o <model>.svg` for flat 2D
   blueprints, `-o <model>.stl` for 3D printing (binary; add `--stl-ascii` for
   the text form — geometry only, and note STL is meter-space so scale ×1000
   in your slicer for mm), `--param name=value` to override declared
   parameters, `--preview` to also emit a double-clickable HTML viewer. For anything
   regular and repeated (gear teeth, fence pickets, a grid of crates), use an
   `array` part rather than copy-pasting; for symmetric models use a `mirror`;
   to shape a part (twisted column, tapered leg, bent pipe) add a `deform`; to
   cut or combine solids (drill a hole, hollow a shell, weld parts, trim to a
   bound) use a `subtract`/`union`/`intersect` boolean; to give a surface an
   appearance (chessboard floor, wooden crate, striped pole, a logo decal) add
   a material `texture` — procedural `checker`/`stripes`/`gradient`/`noise`
   patterns or a PNG/JPEG `image` file, embedded into the asset; and reach for
   the `capsule`/`tube`/`wedge`/`prism` primitives — see the skill. If the user asks to "see" the model, print with `--preview` and
   point them at the HTML file.

4. **Self-repair.** If the printer rejects the blueprint (exit 1), the stderr
   names the JSON path and violated constraint for every offense. Fix the
   blueprint and re-run — up to 3 attempts before reporting the failure.

5. **Report.** On success, tell the user: the blueprint path(s) (source of
   truth for future edits), the printed asset path, the part names they can
   address in code, and this integration snippet:
   ```js
   import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
   new GLTFLoader().load('assets/<model>/<model>.gltf', (gltf) => {
     scene.add(gltf.scene);
     const part = gltf.scene.getObjectByName('<part-name>'); // any blueprint part
   });
   ```

To revise a model later ("make the base wider"), edit the number in the
blueprint and re-run step 3 — never regenerate from scratch.

Model to print: $ARGUMENTS
