// Canonical glTF 2.0 writer. One self-contained .gltf JSON with a single
// embedded base64 buffer (contract C11). Everything is constructed in a
// fixed order with deterministic number formatting, so the same scene tree
// always serializes to identical bytes (C1, C16). Node names, hierarchy,
// and TRS transforms mirror the blueprint exactly (C7). Parts without a
// material get a visible neutral gray, non-metallic one (C13).

import { geometryFor } from './meshgeom.mjs';
import { quaternionXYZ } from './transform.mjs';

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
// imageMode decides where texture images live (C88): 'dataUri' embeds each
// as a base64 data: URI in images[].uri (self-contained .gltf JSON, C11);
// 'bufferView' packs the bytes into the binary buffer (.glb BIN chunk).
// Texture structures (TEXCOORD_0, samplers/textures/images) are emitted only
// when a material declares a texture — no texture, no new bytes (C95).
export function assembleGltf(root, { generator = 'printer-sim', imageMode = 'dataUri' } = {}) {
  const nodes = [];
  const meshes = [];
  const materials = [];
  const materialIndex = new Map();
  const accessors = [];
  const bufferViews = [];
  const samplers = [];
  const textures = [];
  const images = [];
  const textureIndex = new Map(); // registry key -> textures[] index
  const registry = root.textures ?? {};
  const extensionsUsed = new Set(); // glTF extensions any material actually used
  const chunks = [];
  let byteOffset = 0;
  const stats = { nodes: 0, meshes: 0, vertices: 0, triangles: 0 };

  function addBufferView(buf, target) {
    const padding = (4 - (byteOffset % 4)) % 4;
    if (padding > 0) {
      chunks.push(Buffer.alloc(padding));
      byteOffset += padding;
    }
    const view = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target !== undefined) view.target = target;
    bufferViews.push(view);
    chunks.push(buf);
    byteOffset += buf.length;
    return bufferViews.length - 1;
  }

  // One image entry per distinct texture key however many parts use it (C89);
  // one shared sampler (linear filtering, repeat wrap).
  function addTexture(key) {
    if (textureIndex.has(key)) return textureIndex.get(key);
    const { bytes, mimeType } = registry[key];
    if (samplers.length === 0) {
      samplers.push({ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 });
    }
    const image =
      imageMode === 'bufferView'
        ? { bufferView: addBufferView(bytes), mimeType }
        : { uri: `data:${mimeType};base64,${bytes.toString('base64')}` };
    images.push(image);
    textures.push({ sampler: 0, source: images.length - 1 });
    textureIndex.set(key, textures.length - 1);
    return textures.length - 1;
  }

  function addVec2Accessor(values) {
    const arr = new Float32Array(values);
    accessors.push({
      bufferView: addBufferView(Buffer.from(arr.buffer), ARRAY_BUFFER),
      componentType: FLOAT,
      count: arr.length / 2,
      type: 'VEC2',
    });
    return accessors.length - 1;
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
      emissive: mat?.emissive ?? null,
      emissiveIntensity: mat?.emissiveIntensity ?? 1,
      textureRef: mat?.textureRef ?? null,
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
    // C82: the texture multiplies baseColorFactor (glTF semantics) — the
    // declared color keeps riding in the factor, texCoord is set 0 explicitly
    if (resolved.textureRef !== null) {
      material.pbrMetallicRoughness.baseColorTexture = { index: addTexture(resolved.textureRef), texCoord: 0 };
    }
    // C115: emissive light. emissiveFactor is linear like baseColorFactor, and
    // the glTF core clamps it to [0,1]; an intensity other than 1 (dim or, for
    // glow, > 1) is carried by KHR_materials_emissive_strength — the standard,
    // widely-loaded extension for exactly this. Absent an emissive color the
    // material is byte-for-byte unchanged, so existing assets never shift.
    if (resolved.emissive !== null) {
      material.emissiveFactor = hexToLinearRgb(resolved.emissive);
      if (resolved.emissiveIntensity !== 1) {
        material.extensions = { KHR_materials_emissive_strength: { emissiveStrength: resolved.emissiveIntensity } };
        extensionsUsed.add('KHR_materials_emissive_strength');
      }
    }
    if (resolved.opacity < 1) material.alphaMode = 'BLEND';
    if (resolved.doubleSided) material.doubleSided = true;
    materials.push(material);
    materialIndex.set(key, materials.length - 1);
    return materials.length - 1;
  }

  function addMesh(sceneNode) {
    const part = sceneNode.part;
    const geom = geometryFor(part);
    const attributes = {
      POSITION: addVec3Accessor(geom.positions, true),
      NORMAL: addVec3Accessor(geom.normals, false),
    };
    // C95: TEXCOORD_0 only when this part's material declares a texture
    if (part.material?.textureRef !== undefined && geom.uvs !== undefined) {
      attributes.TEXCOORD_0 = addVec2Accessor(geom.uvs);
    }
    meshes.push({
      name: sceneNode.name,
      primitives: [
        {
          attributes,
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
    // listed only when a material actually used one (C95's no-unused-bytes
    // principle) so a scene with no extensions serializes exactly as before
    ...(extensionsUsed.size > 0 ? { extensionsUsed: [...extensionsUsed] } : {}),
    scene: 0,
    scenes: [{ name: root.name, nodes: [0] }],
    nodes,
    meshes,
    materials,
    // texture arrays appear only when textures were declared (C95)
    ...(textures.length > 0 ? { textures, images, samplers } : {}),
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
