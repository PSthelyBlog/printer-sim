// Structural oracles for the plugin itself (spec R1) and the documented
// project-layout convention (C19): manifest well-formed, components in the
// auto-discovered locations, docs teach the blueprints/ + assets/ split and
// the engine invocation.

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

describe('plugin structure (R1)', () => {
  it('manifest exists at .claude-plugin/plugin.json with a kebab-case name', () => {
    const manifest = JSON.parse(read('.claude-plugin/plugin.json'));
    expect(manifest.name).toBe('printer-sim');
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.description.length).toBeGreaterThan(10);
  });

  it('the /print command exists with frontmatter and uses ${CLAUDE_PLUGIN_ROOT}', () => {
    const cmd = read('commands/print.md');
    expect(cmd).toMatch(/^---\n/);
    expect(cmd).toContain('description:');
    expect(cmd).toContain('${CLAUDE_PLUGIN_ROOT}/scripts/print.mjs');
    expect(cmd).toContain('$ARGUMENTS');
    expect(cmd).not.toMatch(/\/Users\//); // no hardcoded absolute paths
  });

  it('the blueprint-authoring skill exists with name and description frontmatter', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toMatch(/^---\n/);
    expect(skill).toContain('name: blueprint-authoring');
    expect(skill).toMatch(/description: .{50,}/); // rich enough to trigger on
    expect(skill).not.toMatch(/\/Users\//);
    expect(existsSync(join(root, 'skills/blueprint-authoring/references/example-cart.md'))).toBe(true);
  });

  it('the engine the docs point at actually exists and is the CLI edge', () => {
    expect(existsSync(join(root, 'scripts/print.mjs'))).toBe(true);
    for (const mod of ['validate', 'compose', 'geometry', 'shape2d', 'transform', 'gltf']) {
      expect(existsSync(join(root, `scripts/lib/${mod}.mjs`)), `scripts/lib/${mod}.mjs`).toBe(true);
    }
  });
});

describe('documented conventions (C19)', () => {
  // @clause C19
  it('command and skill both teach the blueprints/ + assets/ split', () => {
    for (const doc of ['commands/print.md', 'skills/blueprint-authoring/SKILL.md']) {
      const text = read(doc);
      expect(text, doc).toMatch(/blueprints\/</);
      expect(text, doc).toMatch(/assets\/</);
    }
  });

  // @clause C5, C15, C18 — the documented conventions must match the engine's
  it('skill documents degrees, +Y up, and X-then-Y-then-Z rotation order', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toMatch(/degrees/);
    expect(skill).toMatch(/\+Y is up/);
    expect(skill).toMatch(/X then Y then Z/);
  });

  it('skill documents the self-repair contract: path-named errors, all-or-nothing output', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toMatch(/exits 1/);
    expect(skill).toMatch(/writes nothing/);
    expect(skill).toMatch(/byte-identical/);
  });

  // @clause C20, C27, C30 — the P1 surfaces must be taught, not just implemented
  it('skill and command document the P1 surfaces: formats, --param, --preview', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    for (const marker of ['.obj', '.svg', '--param', '--preview', '"params"']) {
      expect(skill, `skill missing ${marker}`).toContain(marker);
    }
    const cmd = read('commands/print.md');
    for (const marker of ['.obj', '.svg', '--param', '--preview']) {
      expect(cmd, `command missing ${marker}`).toContain(marker);
    }
  });

  // @clause C37, C46 — the v0.3.0 surfaces must be taught too
  it('skill and command document arrays and .glb', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    for (const marker of ['array', 'linear', 'grid', 'radial', 'orient', '.glb']) {
      expect(skill, `skill missing ${marker}`).toContain(marker);
    }
    const cmd = read('commands/print.md');
    expect(cmd).toContain('array');
    expect(cmd).toContain('.glb');
  });

  // @clause C51, C54, C55 — the v0.4.0 surfaces must be taught too
  it('skill and command document mirror, deformers, and the new primitives', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    for (const marker of ['mirror', 'deform', 'twist', 'taper', 'bend', 'capsule', 'tube', 'wedge', 'prism']) {
      expect(skill, `skill missing ${marker}`).toContain(marker);
    }
    const cmd = read('commands/print.md');
    for (const marker of ['mirror', 'deform', 'capsule']) {
      expect(cmd, `command missing ${marker}`).toContain(marker);
    }
  });

  // @clause C65 — the v0.5.0 CSG surfaces must be taught in both places
  it('skill and command document union, subtract, and intersect', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    for (const marker of ['union', 'subtract', 'intersect', 'CSG', 'children']) {
      expect(skill, `skill missing ${marker}`).toContain(marker);
    }
    const cmd = read('commands/print.md');
    for (const marker of ['union', 'subtract', 'intersect']) {
      expect(cmd, `command missing ${marker}`).toContain(marker);
    }
  });
});

// --- v0.6: the texture surface is taught in BOTH plugin surfaces ----------------

describe('textures are taught (v0.6 surfaces)', () => {
  // @clause C83
  it('the skill documents all four patterns, image files, budgets, and the UV table', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    for (const p of ['checker', 'stripes', 'gradient', 'noise']) expect(skill, p).toContain(`\`${p}\``);
    expect(skill).toContain('"image"');
    expect(skill).toContain('TEXCOORD_0');
    expect(skill).toContain('2048'); // generated-size budget (C92)
    expect(skill).toContain('4 MiB'); // image-file budget (C92)
    expect(skill.toLowerCase()).toContain('seam'); // UV conventions documented (C80)
    expect(skill).toContain('seed'); // noise determinism surface (C85)
  });

  // @clause C91, C94
  it('the skill documents the boolean-texture rejection and the OBJ/SVG line', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toMatch(/texture.*(on or inside a boolean|inside a boolean is rejected)/i);
    expect(skill).toMatch(/OBJ and SVG print exactly as if the\s+texture were absent/);
  });

  // @clause C90
  it('the skill documents that deformers never change UVs and texture fields take expressions', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toMatch(/[Dd]eformers reshape a part but never change its UVs/);
    expect(skill).toMatch(/`size`, `tiles`, and `seed` accept parameter expressions/);
  });

  it('the /print command teaches the texture surface too', () => {
    const cmd = read('commands/print.md');
    expect(cmd).toContain('texture');
    for (const p of ['checker', 'stripes', 'gradient', 'noise']) expect(cmd).toContain(p);
  });
});

// --- v0.7: STL is taught in BOTH plugin surfaces --------------------------------

describe('STL export is taught (v0.7 surfaces)', () => {
  // @clause C96, C102, C105
  it('the skill documents .stl, the --stl-ascii flag, geometry-only, and the meters→mm unit note', () => {
    const skill = read('skills/blueprint-authoring/SKILL.md');
    expect(skill).toContain('.stl');
    expect(skill).toContain('--stl-ascii');
    expect(skill.toLowerCase()).toContain('slicer'); // the 3D-printing context
    expect(skill).toMatch(/\bmeters?\b/); // the unit gap is stated
    expect(skill).toMatch(/1000|mm/); // and how to bridge it (scale to mm)
  });

  // @clause C96, C105
  it('the /print command mentions .stl and the unit note', () => {
    const cmd = read('commands/print.md');
    expect(cmd).toContain('.stl');
    expect(cmd).toContain('--stl-ascii');
    expect(cmd).toMatch(/1000|mm/);
  });
});
