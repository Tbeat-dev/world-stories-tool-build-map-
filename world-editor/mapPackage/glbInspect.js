/**
 * Pure-JS GLB (glTF 2.0 binary) inspector & extractor.
 * Runs cleanly in Node.js (unit tests) and Browser without WebGL/DOM dependencies.
 */

const GLTF_TYPE_COMPONENTS = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT4: 16,
};

export function parseGlbBinary(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.byteLength < 20) throw new Error('GLB quá ngắn.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) throw new Error('Header GLB không hợp lệ (không phải glTF).');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`Chỉ hỗ trợ glTF v2 (nhận v${version}).`);

  let offset = 12;
  let json = null;
  let bin = new Uint8Array(0);

  while (offset + 8 <= bytes.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = Math.min(bytes.byteLength, start + chunkLen);
    const slice = bytes.subarray(start, end);
    if (chunkType === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder('utf-8').decode(slice));
    } else if (chunkType === 0x004e4942) {
      bin = slice;
    }
    offset = end + ((4 - (chunkLen % 4)) % 4);
    if (offset <= start) break;
  }

  if (!json) throw new Error('GLB thiếu JSON chunk.');
  return { json, bin };
}

function mulMat4(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    const c = col * 4;
    for (let row = 0; row < 4; row += 1) {
      out[c + row] =
        a[row] * b[c] +
        a[4 + row] * b[c + 1] +
        a[8 + row] * b[c + 2] +
        a[12 + row] * b[c + 3];
    }
  }
  return out;
}

function nodeLocalMatrix(node) {
  if (Array.isArray(node?.matrix) && node.matrix.length === 16) {
    return Float64Array.from(node.matrix);
  }
  const t = node?.translation || [0, 0, 0];
  const r = node?.rotation || [0, 0, 0, 1];
  const s = node?.scale || [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return Float64Array.from([
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]);
}

function readAccessorFloats(json, bin, accessorIndex) {
  const acc = json.accessors?.[accessorIndex];
  if (!acc || acc.bufferView === undefined) return null;
  const bv = json.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const comps = GLTF_TYPE_COMPONENTS[acc.type] || 1;
  const count = acc.count || 0;
  const stride = bv.byteStride || comps * 4;
  const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const out = new Float32Array(count * comps);
  if (acc.componentType !== 5126) return null; // FLOAT only for positions
  for (let i = 0; i < count; i += 1) {
    const off = baseOffset + i * stride;
    if (off + comps * 4 > bin.byteLength) break;
    for (let k = 0; k < comps; k += 1) {
      out[i * comps + k] = view.getFloat32(off + k * 4, true);
    }
  }
  return out;
}

/**
 * Extracts world-transformed vertex positions (x, y, z) from GLB meshes.
 */
export function extractGlbMeshPositions(glbBytes, meshName = null) {
  const { json, bin } = parseGlbBinary(glbBytes);
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const sceneIdx = Number.isInteger(json.scene) ? json.scene : 0;
  const rootIndices = json.scenes?.[sceneIdx]?.nodes || nodes.map((_, i) => i);

  const chunks = [];
  let totalFloats = 0;
  const identity = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  const visit = (nodeIdx, parentMat) => {
    const node = nodes[nodeIdx];
    if (!node) return;
    const worldMat = mulMat4(parentMat, nodeLocalMatrix(node));
    if (Number.isInteger(node.mesh) && meshes[node.mesh]) {
      const mesh = meshes[node.mesh];
      if (!meshName || mesh.name === meshName || node.name === meshName) {
        for (const prim of mesh.primitives || []) {
          const posIdx = prim.attributes?.POSITION;
          if (!Number.isInteger(posIdx)) continue;
          const localPos = readAccessorFloats(json, bin, posIdx);
          if (!localPos) continue;
          const worldPos = new Float32Array(localPos.length);
          for (let i = 0; i < localPos.length; i += 3) {
            const lx = localPos[i];
            const ly = localPos[i + 1];
            const lz = localPos[i + 2];
            worldPos[i] = worldMat[0] * lx + worldMat[4] * ly + worldMat[8] * lz + worldMat[12];
            worldPos[i + 1] = worldMat[1] * lx + worldMat[5] * ly + worldMat[9] * lz + worldMat[13];
            worldPos[i + 2] = worldMat[2] * lx + worldMat[6] * ly + worldMat[10] * lz + worldMat[14];
          }
          chunks.push(worldPos);
          totalFloats += worldPos.length;
        }
      }
    }
    for (const childIdx of node.children || []) {
      visit(childIdx, worldMat);
    }
  };

  for (const rIdx of rootIndices) visit(rIdx, identity);

  const merged = new Float32Array(totalFloats);
  let off = 0;
  for (const ch of chunks) {
    merged.set(ch, off);
    off += ch.length;
  }
  return merged;
}

/**
 * Inspects GLB scene nodes, world positions, and primitive bounds (used by Sanctum split & diagnostics).
 */
export function inspectGlbHierarchy(glbBytes) {
  const { json, bin } = parseGlbBinary(glbBytes);
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];
  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const sceneIdx = Number.isInteger(json.scene) ? json.scene : 0;
  const rootIndices = json.scenes?.[sceneIdx]?.nodes || nodes.map((_, i) => i);
  const identity = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  const records = [];
  const visit = (nodeIdx, parentMat, parentNodeIdx = null) => {
    const node = nodes[nodeIdx];
    if (!node) return;
    const worldMat = mulMat4(parentMat, nodeLocalMatrix(node));
    let worldPos = [worldMat[12], worldMat[13], worldMat[14]];
    let primitiveCount = 0;
    let vertexCount = 0;

    if (Number.isInteger(node.mesh) && meshes[node.mesh]) {
      const mesh = meshes[node.mesh];
      primitiveCount = mesh.primitives?.length || 0;
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const prim of mesh.primitives || []) {
        const posIdx = prim.attributes?.POSITION;
        if (!Number.isInteger(posIdx)) continue;
        const pos = readAccessorFloats(json, bin, posIdx);
        if (!pos) continue;
        const vCount = Math.floor(pos.length / 3);
        for (let i = 0; i < vCount; i += 1) {
          const lx = pos[i * 3];
          const ly = pos[i * 3 + 1];
          const lz = pos[i * 3 + 2];
          const wx = worldMat[0] * lx + worldMat[4] * ly + worldMat[8] * lz + worldMat[12];
          const wy = worldMat[1] * lx + worldMat[5] * ly + worldMat[9] * lz + worldMat[13];
          const wz = worldMat[2] * lx + worldMat[6] * ly + worldMat[10] * lz + worldMat[14];
          sumX += wx;
          sumY += wy;
          sumZ += wz;
          minY = Math.min(minY, wy);
          maxY = Math.max(maxY, wy);
        }
        vertexCount += vCount;
      }
      if (vertexCount > 0) {
        worldPos = [sumX / vertexCount, Number.isFinite(minY) ? minY : sumY / vertexCount, sumZ / vertexCount];
      }
      records.push({
        nodeIndex: nodeIdx,
        parentNodeIndex: parentNodeIdx,
        name: node.name || mesh.name || `node_${nodeIdx}`,
        meshIndex: node.mesh,
        meshName: mesh.name || '',
        primitiveCount,
        vertexCount,
        worldPosition: worldPos,
        boundsY: Number.isFinite(minY) ? [minY, maxY] : [worldPos[1], worldPos[1]],
        translation: node.translation ? [...node.translation] : [0, 0, 0],
      });
    } else {
      records.push({
        nodeIndex: nodeIdx,
        parentNodeIndex: parentNodeIdx,
        name: node.name || `node_${nodeIdx}`,
        meshIndex: null,
        meshName: '',
        primitiveCount: 0,
        vertexCount: 0,
        worldPosition: worldPos,
        boundsY: [worldPos[1], worldPos[1]],
        translation: node.translation ? [...node.translation] : [0, 0, 0],
      });
    }

    for (const ch of node.children || []) visit(ch, worldMat, nodeIdx);
  };

  for (const rIdx of rootIndices) visit(rIdx, identity, null);
  return {
    nodeCount: nodes.length,
    meshCount: meshes.length,
    materialCount: json.materials?.length || 0,
    textureCount: json.textures?.length || 0,
    nodes: records,
  };
}

function linearArrToHex(arr, fallback = '#ffffff') {
  if (!Array.isArray(arr) || arr.length < 3) return fallback;
  const toByte = (lin) => {
    const c = Math.max(0, Math.min(1, Number(lin) || 0));
    const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(255, srgb * 255)));
  };
  return `#${toByte(arr[0]).toString(16).padStart(2, '0')}${toByte(arr[1]).toString(16).padStart(2, '0')}${toByte(arr[2]).toString(16).padStart(2, '0')}`;
}

/**
 * Extracts embedded images (bufferView or data URI) and PBR material metadata from a GLB binary.
 */
export function extractGlbEmbeddedMaterialsAndTextures(glbBytes) {
  const { json, bin } = parseGlbBinary(glbBytes);
  const bufferViews = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  const rawImages = Array.isArray(json.images) ? json.images : [];
  const rawTextures = Array.isArray(json.textures) ? json.textures : [];
  const rawMaterials = Array.isArray(json.materials) ? json.materials : [];

  const images = [];
  for (let i = 0; i < rawImages.length; i += 1) {
    const img = rawImages[i];
    if (!img) continue;
    let bytes = null;
    let mimeType = img.mimeType || 'image/png';
    if (Number.isInteger(img.bufferView) && bufferViews[img.bufferView]) {
      const bv = bufferViews[img.bufferView];
      const off = bv.byteOffset || 0;
      const len = bv.byteLength || 0;
      if (off >= 0 && off + len <= bin.byteLength && len > 0) {
        bytes = bin.slice(off, off + len);
      }
    } else if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
      const comma = img.uri.indexOf(',');
      if (comma > 0) {
        const meta = img.uri.slice(5, comma);
        const mMatch = meta.match(/^([^;]+)/);
        if (mMatch) mimeType = mMatch[1];
        const b64 = img.uri.slice(comma + 1);
        const binStr = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
        bytes = new Uint8Array(binStr.length);
        for (let k = 0; k < binStr.length; k += 1) bytes[k] = binStr.charCodeAt(k);
      }
    }
    if (bytes && bytes.byteLength > 0) {
      images.push({
        imageIndex: i,
        name: img.name || `sanctum_tex_${String(i).padStart(2, '0')}`,
        mimeType,
        bytes,
      });
    }
  }

  const materials = rawMaterials.map((m, idx) => {
    const pbr = m?.pbrMetallicRoughness || {};
    const baseTexIdx = pbr.baseColorTexture?.index;
    const emissiveTexIdx = m?.emissiveTexture?.index;
    const normalTexIdx = m?.normalTexture?.index;
    const texToImg = (tIdx) => (Number.isInteger(tIdx) ? rawTextures[tIdx]?.source ?? null : null);
    return {
      materialIndex: idx,
      name: m?.name || `Sanctum_Mat_${String(idx).padStart(2, '0')}`,
      color: linearArrToHex(pbr.baseColorFactor, '#ffffff'),
      roughness: Number.isFinite(Number(pbr.roughnessFactor)) ? Number(pbr.roughnessFactor) : 0.8,
      metalness: Number.isFinite(Number(pbr.metallicFactor)) ? Number(pbr.metallicFactor) : 0.05,
      emissive: linearArrToHex(m?.emissiveFactor, '#000000'),
      baseColorImageIndex: texToImg(baseTexIdx),
      emissiveImageIndex: texToImg(emissiveTexIdx),
      normalImageIndex: texToImg(normalTexIdx),
      doubleSided: Boolean(m?.doubleSided),
    };
  });

  return { images, materials };
}

/**
 * Matches Sanctum GLB mesh nodes with manifest.structures (pillars, braziers, stelae) by XZ/XYZ proximity.
 * Falls back cleanly to `{ separable: false }` if GLB meshes are merged/indivisible.
 */
export function matchSanctumGlbToManifest(glbBytes, structures = {}) {
  const hier = inspectGlbHierarchy(glbBytes);
  const meshNodes = hier.nodes.filter((n) => n.meshIndex !== null);

  const pillarsIn = Array.isArray(structures?.pillars) ? structures.pillars : [];
  const braziersIn = Array.isArray(structures?.braziers) ? structures.braziers : [];
  const stelaeIn = Array.isArray(structures?.stelae) ? structures.stelae : [];
  const totalTargets = pillarsIn.length + braziersIn.length + stelaeIn.length;

  // If mesh is merged/single or zero separable parts, report indivisible so caller uses manifest markers
  if (hier.meshCount <= 1 || meshNodes.length <= 1 || (totalTargets > 0 && meshNodes.length < Math.min(2, totalTargets))) {
    return {
      separable: false,
      meshCount: hier.meshCount,
      nodeCount: hier.nodeCount,
      pillars: pillarsIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      braziers: braziersIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      stelae: stelaeIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      foundationNodes: meshNodes,
    };
  }

  const targets = [
    ...pillarsIn.map((spec, index) => ({ kind: 'pillar', index, spec, x: Number(spec.x) || 0, y: Number(spec.y) || 0, z: Number(spec.z) || 0, nodes: [] })),
    ...braziersIn.map((spec, index) => ({ kind: 'brazier', index, spec, x: Number(spec.x) || 0, y: Number(spec.y) || 0, z: Number(spec.z) || 0, nodes: [] })),
    ...stelaeIn.map((spec, index) => ({ kind: 'stele', index, spec, x: Number(spec.x) || 0, y: Number(spec.y) || 0, z: Number(spec.z) || 0, nodes: [] })),
  ];

  const claimedNodeIndices = new Set();

  // Pass 1: assign each target its nearest unclaimed mesh node (preferring name hint if tie/close)
  const pairs = [];
  for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
    const t = targets[tIdx];
    for (const node of meshNodes) {
      const dist = Math.hypot(node.worldPosition[0] - t.x, node.worldPosition[2] - t.z);
      if (dist > 4.5) continue;
      const nameLower = String(node.name || '').toLowerCase();
      const bonus = nameLower.includes(t.kind) ? -0.5 : 0;
      pairs.push({ tIdx, node, score: dist + bonus, dist });
    }
  }
  pairs.sort((a, b) => a.score - b.score);

  for (const p of pairs) {
    const t = targets[p.tIdx];
    if (t.nodes.length > 0 || claimedNodeIndices.has(p.node.nodeIndex)) continue;
    t.nodes.push(p.node);
    claimedNodeIndices.add(p.node.nodeIndex);
  }

  // Pass 2: attach any unclaimed submesh nodes tightly clustered (< 1.8m XZ) around a matched target's center
  for (const node of meshNodes) {
    if (claimedNodeIndices.has(node.nodeIndex)) continue;
    let bestTarget = null;
    let bestDist = 1.8;
    for (const t of targets) {
      if (t.nodes.length === 0) continue;
      const anchor = t.nodes[0].worldPosition;
      const d = Math.hypot(node.worldPosition[0] - anchor[0], node.worldPosition[2] - anchor[2]);
      if (d < bestDist) {
        bestDist = d;
        bestTarget = t;
      }
    }
    if (bestTarget) {
      bestTarget.nodes.push(node);
      claimedNodeIndices.add(node.nodeIndex);
    }
  }

  const matchedTargets = targets.filter((t) => t.nodes.length > 0).length;
  if (totalTargets > 0 && matchedTargets === 0) {
    return {
      separable: false,
      meshCount: hier.meshCount,
      nodeCount: hier.nodeCount,
      pillars: pillarsIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      braziers: braziersIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      stelae: stelaeIn.map((s, i) => ({ index: i, spec: s, nodes: [], position: [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0] })),
      foundationNodes: meshNodes,
    };
  }

  const foundationNodes = meshNodes.filter((n) => !claimedNodeIndices.has(n.nodeIndex));
  const mapGroup = (kind) =>
    targets
      .filter((t) => t.kind === kind)
      .map((t) => ({
        index: t.index,
        spec: t.spec,
        nodes: t.nodes,
        position:
          t.nodes.length > 0
            ? [t.nodes[0].worldPosition[0], Number.isFinite(Number(t.spec.y)) ? Number(t.spec.y) : t.nodes[0].worldPosition[1], t.nodes[0].worldPosition[2]]
            : [t.x, t.y, t.z],
      }));

  return {
    separable: true,
    meshCount: hier.meshCount,
    nodeCount: hier.nodeCount,
    matchedTargets,
    totalTargets,
    pillars: mapGroup('pillar'),
    braziers: mapGroup('brazier'),
    stelae: mapGroup('stele'),
    foundationNodes,
  };
}
