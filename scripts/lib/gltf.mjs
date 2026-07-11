// Canonical glTF 2.0 writer. One self-contained .gltf JSON with a single
// embedded base64 buffer (contract C11). Everything is constructed in a
// fixed order with deterministic number formatting, so the same scene tree
// always serializes to identical bytes (C1, C16). Node names, hierarchy,
// and TRS transforms mirror the blueprint exactly (C7). Parts without a
// material get a visible neutral gray, non-metallic one (C13).

import { tessellate } from './geometry.mjs';
import { mesh2d } from './shape2d.mjs';
import { quaternionXYZ } from './transform.mjs';

const SHAPE_2D_TYPES = ['polygon', 'circle', 'roundedRect'];
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;

export const DEFAULT_MATERIAL = { color: '#9e9e9e', metalness: 0, roughness: 0.8, opacity: 1 };

export function srgbChannelToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function hexToLinearRgb(hex) {
  return [1, 3, 5].map((i) => srgbChannelToLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
}

// Assembles the scene JSON and its concatenated binary buffer, leaving the
// buffer's container to the caller (.gltf embeds it, .glb chunks it).
export function assembleGltf(root, { generator = 'printer-sim' } = {}) {
  const nodes = [];
  const meshes = [];
  const materials = [];
  const materialIndex = new Map();
  const accessors = [];
  const bufferViews = [];
  const chunks = [];
  let byteOffset = 0;
  const stats = { nodes: 0, meshes: 0, vertices: 0, triangles: 0 };

  function addBufferView(buf, target) {
    const padding = (4 - (byteOffset % 4)) % 4;
    if (padding > 0) {
      chunks.push(Buffer.alloc(padding));
      byteOffset += padding;
    }
    bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.length, target });
    chunks.push(buf);
    byteOffset += buf.length;
    return bufferViews.length - 1;
  }

  function addVec3Accessor(values, withMinMax) {
    const arr = new Float32Array(values);
    const acc = {
      bufferView: addBufferView(Buffer.from(arr.buffer), ARRAY_BUFFER),
      componentType: FLOAT,
      count: arr.length / 3,
      type: 'VEC3',
    };
    if (withMinMax) {
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < arr.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (arr[i + k] < min[k]) min[k] = arr[i + k];
          if (arr[i + k] > max[k]) max[k] = arr[i + k];
        }
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  }

  function addIndexAccessor(indices, vertexCount) {
    const wide = vertexCount > 65535;
    const arr = wide ? new Uint32Array(indices) : new Uint16Array(indices);
    accessors.push({
      bufferView: addBufferView(Buffer.from(arr.buffer), ELEMENT_ARRAY_BUFFER),
      componentType: wide ? UNSIGNED_INT : UNSIGNED_SHORT,
      count: arr.length,
      type: 'SCALAR',
    });
    return accessors.length - 1;
  }

  function addMaterial(mat, doubleSided) {
    const resolved = {
      color: mat?.color ?? DEFAULT_MATERIAL.color,
      metalness: mat?.metalness ?? DEFAULT_MATERIAL.metalness,
      roughness: mat?.roughness ?? DEFAULT_MATERIAL.roughness,
      opacity: mat?.opacity ?? DEFAULT_MATERIAL.opacity,
      doubleSided,
    };
    const key = JSON.stringify(resolved);
    if (materialIndex.has(key)) return materialIndex.get(key);
    const [r, g, b] = hexToLinearRgb(resolved.color);
    const material = {
      pbrMetallicRoughness: {
        baseColorFactor: [r, g, b, resolved.opacity],
        metallicFactor: resolved.metalness,
        roughnessFactor: resolved.roughness,
      },
    };
    if (resolved.opacity < 1) material.alphaMode = 'BLEND';
    if (resolved.doubleSided) material.doubleSided = true;
    materials.push(material);
    materialIndex.set(key, materials.length - 1);
    return materials.length - 1;
  }

  function addMesh(sceneNode) {
    const part = sceneNode.part;
    const geom = SHAPE_2D_TYPES.includes(part.type) ? mesh2d(part) : tessellate(part);
    meshes.push({
      name: sceneNode.name,
      primitives: [
        {
          attributes: {
            POSITION: addVec3Accessor(geom.positions, true),
            NORMAL: addVec3Accessor(geom.normals, false),
          },
          indices: addIndexAccessor(geom.indices, geom.positions.length / 3),
          material: addMaterial(part.material, geom.doubleSided === true),
        },
      ],
    });
    stats.meshes += 1;
    stats.vertices += geom.positions.length / 3;
    stats.triangles += geom.indices.length / 3;
    return meshes.length - 1;
  }

  function addNode(sceneNode) {
    const index = nodes.length;
    const node = { name: sceneNode.name };
    nodes.push(node);
    const { translate, rotate, scale } = sceneNode;
    if (translate.some((v) => v !== 0)) node.translation = translate;
    if (rotate.some((v) => v !== 0)) node.rotation = quaternionXYZ(rotate);
    if (scale.some((v) => v !== 1)) node.scale = scale;
    if (sceneNode.kind === 'mesh') node.mesh = addMesh(sceneNode);
    if (sceneNode.kind === 'group' && sceneNode.children.length > 0) {
      node.children = sceneNode.children.map(addNode);
    }
    return index;
  }

  addNode(root);
  stats.nodes = nodes.length;

  const buffer = Buffer.concat(chunks);
  // The glTF JSON with everything but the buffer's storage decided. The
  // buffer entry is filled in per container: base64 data URI for .gltf,
  // or a uri-less length for the .glb BIN chunk. Isolating buffer packing
  // here (per ADR-001/ADR-003) is what lets .glb reuse this assembly.
  const scene = {
    asset: { version: '2.0', generator },
    scene: 0,
    scenes: [{ name: root.name, nodes: [0] }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
  };
  return { scene, buffer, stats };
}

// .gltf: one self-contained JSON with the buffer base64-embedded (C11, C1).
export function buildGltf(root, options = {}) {
  const { scene, buffer, stats } = assembleGltf(root, options);
  const gltf = {
    ...scene,
    buffers: [
      {
        byteLength: buffer.length,
        uri: `data:application/octet-stream;base64,${buffer.toString('base64')}`,
      },
    ],
  };
  return { json: `${JSON.stringify(gltf, null, 1)}\n`, stats };
}
