import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ADDITION, Brush, Evaluator, INTERSECTION, SUBTRACTION } from 'three-bvh-csg';
import type { BooleanMode } from './types';

function toCsgOperation(mode: BooleanMode) {
  switch (mode) {
    case 'difference':
      return SUBTRACTION;
    case 'intersect':
      return INTERSECTION;
    default:
      return ADDITION;
  }
}

export interface BooleanResult {
  mesh: THREE.Mesh;
  label: string;
}

/**
 * Performs Boolean Union, Difference, or Intersect across 2+ solid meshes using three-bvh-csg.
 * For Difference, the first mesh is the base and all subsequent meshes are subtracted from it.
 */
export function performBooleanOperation(
  sources: THREE.Mesh[],
  mode: BooleanMode,
): BooleanResult {
  const valid = sources.filter((m) => !m.userData.isText && !m.userData.isGroup);
  if (valid.length < 2) {
    throw new Error(`Boolean ${mode} requires at least two solid mesh objects.`);
  }
  if (valid.some((m) => m.userData.locked)) {
    throw new Error('Unlock all source objects before running a Boolean operation.');
  }

  const temporary: Brush[] = [];
  const evaluator = new Evaluator();
  evaluator.useGroups = false;
  const op = toCsgOperation(mode);

  try {
    let accumulated: Brush | null = null;

    for (const mesh of valid) {
      mesh.updateWorldMatrix(true, false);
      const inputMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const worldGeo = mesh.geometry.clone();
      worldGeo.applyMatrix4(mesh.matrixWorld);
      // Ensure non-empty position & normal attributes for reliable CSG
      if (!worldGeo.getAttribute('position') || worldGeo.getAttribute('position').count === 0) {
        worldGeo.dispose();
        throw new Error(`Object "${mesh.name}" has empty geometry.`);
      }
      worldGeo.computeVertexNormals();
      worldGeo.computeBoundingBox();
      worldGeo.computeBoundingSphere();

      const brush = new Brush(worldGeo, inputMaterial.clone());
      brush.position.set(0, 0, 0);
      brush.quaternion.identity();
      brush.scale.set(1, 1, 1);
      brush.updateMatrixWorld(true);
      temporary.push(brush);

      if (!accumulated) {
        accumulated = brush;
        continue;
      }

      const next: Brush = evaluator.evaluate(accumulated, brush, op);
      accumulated.geometry.dispose();
      (accumulated.material as THREE.Material).dispose();
      brush.geometry.dispose();
      (brush.material as THREE.Material).dispose();
      temporary.splice(temporary.indexOf(accumulated), 1);
      temporary.splice(temporary.indexOf(brush), 1);
      accumulated = next;
      temporary.push(next);
    }

    if (!accumulated) {
      throw new Error('Boolean evaluator returned no geometry.');
    }

    accumulated.geometry.computeVertexNormals();
    accumulated.geometry.computeBoundingBox();
    accumulated.geometry.computeBoundingSphere();

    const pos = accumulated.geometry.getAttribute('position');
    if (!pos || pos.count === 0) {
      throw new Error(`Boolean ${mode} produced an empty mesh (objects may not overlap).`);
    }
    for (let i = 0; i < pos.count; i++) {
      if (![pos.getX(i), pos.getY(i), pos.getZ(i)].every(Number.isFinite)) {
        throw new Error('Boolean result contains invalid (NaN/Inf) vertex coordinates.');
      }
    }

    const label =
      mode === 'union'
        ? 'Boolean Union'
        : mode === 'difference'
          ? 'Boolean Difference'
          : 'Boolean Intersect';

    const resultMesh = new THREE.Mesh(accumulated.geometry, accumulated.material);
    resultMesh.name = label;
    resultMesh.castShadow = true;
    resultMesh.receiveShadow = true;
    resultMesh.userData.isMergedMesh = true;
    resultMesh.userData.booleanMode = mode;
    resultMesh.userData.collisionEnabled = true;
    resultMesh.position.set(0, 0, 0);
    resultMesh.quaternion.identity();
    resultMesh.scale.set(1, 1, 1);

    temporary.length = 0;
    return { mesh: resultMesh, label };
  } catch (error) {
    temporary.forEach((brush) => {
      brush.geometry.dispose();
      (brush.material as THREE.Material).dispose();
    });
    throw error;
  }
}

/**
 * Joins multiple meshes into one combined mesh preserving per-mesh materials via geometry groups.
 */
export function joinObjects(sources: THREE.Mesh[]): THREE.Mesh {
  const valid = sources.filter((m) => !m.userData.isText && !m.userData.isGroup);
  if (valid.length < 2) {
    throw new Error('Join requires at least two solid mesh objects.');
  }

  const normalizedGeos: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  for (const mesh of valid) {
    mesh.updateWorldMatrix(true, false);
    const cloned = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    cloned.applyMatrix4(mesh.matrixWorld);
    if (!cloned.getAttribute('normal')) cloned.computeVertexNormals();
    if (!cloned.getAttribute('uv')) {
      const count = cloned.getAttribute('position').count;
      cloned.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    // Strip any extra mismatched attributes so mergeGeometries succeeds reliably
    for (const key of Object.keys(cloned.attributes)) {
      if (key !== 'position' && key !== 'normal' && key !== 'uv') {
        cloned.deleteAttribute(key);
      }
    }
    cloned.clearGroups();
    normalizedGeos.push(cloned);
    const baseMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    materials.push(baseMat.clone());
  }

  const merged = BufferGeometryUtils.mergeGeometries(normalizedGeos, true);
  normalizedGeos.forEach((g) => g.dispose());
  if (!merged) {
    materials.forEach((m) => m.dispose());
    throw new Error('Failed to merge object geometries.');
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const mat = materials.length === 1 ? materials[0] : materials;
  const joined = new THREE.Mesh(merged, mat);
  joined.name = `Joined (${valid.length})`;
  joined.castShadow = true;
  joined.receiveShadow = true;
  joined.userData.joinedFrom = valid.map((m) => m.name);
  return joined;
}

/**
 * Separates a mesh into disconnected connected-component islands (loose parts).
 * Preserves world transform and clones materials for each resulting mesh.
 */
export function separateLooseParts(source: THREE.Mesh): THREE.Mesh[] {
  if (source.userData.isText || source.userData.isGroup) {
    throw new Error('Cannot separate a text or group object.');
  }

  const nonIndexed = source.geometry.index ? source.geometry.toNonIndexed() : source.geometry.clone();
  const posAttr = nonIndexed.getAttribute('position');
  const normAttr = nonIndexed.getAttribute('normal');
  const uvAttr = nonIndexed.getAttribute('uv');
  const triCount = Math.floor(posAttr.count / 3);
  if (triCount <= 1) {
    nonIndexed.dispose();
    throw new Error('Object has only a single triangle and cannot be separated.');
  }

  // Union-Find over triangles sharing identical quantized vertex positions
  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const vertexToTri = new Map<string, number>();
  const quantize = (x: number, y: number, z: number) =>
    `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;

  for (let t = 0; t < triCount; t++) {
    for (let v = 0; v < 3; v++) {
      const vi = t * 3 + v;
      const key = quantize(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi));
      const existing = vertexToTri.get(key);
      if (existing !== undefined) union(t, existing);
      else vertexToTri.set(key, t);
    }
  }

  const islands = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const root = find(t);
    const list = islands.get(root) ?? [];
    list.push(t);
    islands.set(root, list);
  }

  if (islands.size <= 1) {
    nonIndexed.dispose();
    throw new Error('Object is a single connected mesh with no loose parts to separate.');
  }

  source.updateWorldMatrix(true, false);
  const results: THREE.Mesh[] = [];
  let partIdx = 1;
  const baseMat = Array.isArray(source.material) ? source.material[0] : source.material;

  islands.forEach((tris) => {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    for (const t of tris) {
      for (let v = 0; v < 3; v++) {
        const vi = t * 3 + v;
        positions.push(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi));
        if (normAttr) normals.push(normAttr.getX(vi), normAttr.getY(vi), normAttr.getZ(vi));
        if (uvAttr) uvs.push(uvAttr.getX(vi), uvAttr.getY(vi));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (normals.length > 0) geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    else geo.computeVertexNormals();
    if (uvs.length > 0) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const part = new THREE.Mesh(geo, baseMat.clone());
    part.name = `${source.name} Part ${partIdx++}`;
    part.position.copy(source.position);
    part.quaternion.copy(source.quaternion);
    part.scale.copy(source.scale);
    part.castShadow = source.castShadow;
    part.receiveShadow = source.receiveShadow;
    part.updateMatrixWorld(true);
    results.push(part);
  });

  nonIndexed.dispose();
  return results;
}

/**
 * Welds vertices closer than `threshold` distance using BufferGeometryUtils.mergeVertices.
 */
export function mergeVerticesByDistance(
  mesh: THREE.Mesh,
  threshold = 0.01,
): {
  previousGeometry: THREE.BufferGeometry;
  beforeCount: number;
  afterCount: number;
  removedCount: number;
} {
  const safeThreshold = Math.max(0.0001, Math.min(10, threshold));
  const previousGeometry = mesh.geometry.clone();
  const beforeCount = mesh.geometry.getAttribute('position')?.count ?? 0;

  // Strip normal/uv temporarily so mergeVertices compares positions accurately, then recompute normals
  const working = mesh.geometry.clone();
  working.deleteAttribute('normal');
  const merged = BufferGeometryUtils.mergeVertices(working, safeThreshold);
  working.dispose();
  merged.computeVertexNormals();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const afterCount = merged.getAttribute('position')?.count ?? 0;
  mesh.geometry.dispose();
  mesh.geometry = merged;
  return {
    previousGeometry,
    beforeCount,
    afterCount,
    removedCount: Math.max(0, beforeCount - afterCount),
  };
}
