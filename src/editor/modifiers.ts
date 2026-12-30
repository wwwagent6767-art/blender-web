import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ModifierConfig, ModifierType } from './types';

const MAX_MODIFIER_VERTICES = 200_000;
let modSeq = 1;

export function createDefaultModifier(type: ModifierType): ModifierConfig {
  const id = `mod_${Date.now()}_${modSeq++}`;
  switch (type) {
    case 'bevel':
      return { id, type: 'bevel', name: 'Bevel', enabled: true, params: { width: 0.08, segments: 2 } };
    case 'solidify':
      return { id, type: 'solidify', name: 'Solidify', enabled: true, params: { thickness: 0.12, offset: -1 } };
    case 'subdivision':
      return { id, type: 'subdivision', name: 'Subdivision', enabled: true, params: { levels: 1, smooth: 0.5 } };
    case 'array':
      return { id, type: 'array', name: 'Array', enabled: true, params: { count: 3, offsetX: 1.5, offsetY: 0, offsetZ: 0 } };
    case 'mirror':
      return { id, type: 'mirror', name: 'Mirror', enabled: true, params: { axisX: true, axisY: false, axisZ: false, offset: 0 } };
  }
}

function ensureNonIndexedWithNormals(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!out.getAttribute('normal')) out.computeVertexNormals();
  return out;
}

function applySubdivisionPass(source: THREE.BufferGeometry, smoothAmount: number): THREE.BufferGeometry {
  const nonIndexed = source.index ? source.toNonIndexed() : source.clone();
  const pos = nonIndexed.getAttribute('position');
  if (!pos || pos.count * 4 > MAX_MODIFIER_VERTICES) {
    return nonIndexed;
  }

  const positions: number[] = [];
  const v = (i: number) => [pos.getX(i), pos.getY(i), pos.getZ(i)];
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];

  for (let i = 0; i + 2 < pos.count; i += 3) {
    const a = v(i);
    const b = v(i + 1);
    const c = v(i + 2);
    const ab = mid(a, b);
    const bc = mid(b, c);
    const ca = mid(c, a);
    for (const tri of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) {
      for (const p of tri) positions.push(p[0], p[1], p[2]);
    }
  }
  nonIndexed.dispose();

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));

  // Optional Laplacian smoothing on shared vertex positions
  if (smoothAmount > 0.001) {
    const pAttr = out.getAttribute('position');
    const quantize = (x: number, y: number, z: number) =>
      `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    const neighbors = new Map<string, { sum: [number, number, number]; count: number; indices: number[] }>();

    const ensure = (x: number, y: number, z: number, idx: number) => {
      const k = quantize(x, y, z);
      let entry = neighbors.get(k);
      if (!entry) {
        entry = { sum: [0, 0, 0], count: 0, indices: [] };
        neighbors.set(k, entry);
      }
      entry.indices.push(idx);
      return entry;
    };

    for (let i = 0; i + 2 < pAttr.count; i += 3) {
      const verts = [0, 1, 2].map((j) => [pAttr.getX(i + j), pAttr.getY(i + j), pAttr.getZ(i + j)]);
      const entries = verts.map((vt, j) => ensure(vt[0], vt[1], vt[2], i + j));
      for (let a = 0; a < 3; a++) {
        for (let b = 0; b < 3; b++) {
          if (a === b) continue;
          entries[a].sum[0] += verts[b][0];
          entries[a].sum[1] += verts[b][1];
          entries[a].sum[2] += verts[b][2];
          entries[a].count++;
        }
      }
    }

    const alpha = Math.max(0, Math.min(1, smoothAmount)) * 0.45;
    neighbors.forEach((entry) => {
      if (entry.count === 0 || entry.indices.length === 0) return;
      const avgX = entry.sum[0] / entry.count;
      const avgY = entry.sum[1] / entry.count;
      const avgZ = entry.sum[2] / entry.count;
      for (const idx of entry.indices) {
        const cx = pAttr.getX(idx);
        const cy = pAttr.getY(idx);
        const cz = pAttr.getZ(idx);
        pAttr.setXYZ(
          idx,
          cx + (avgX - cx) * alpha,
          cy + (avgY - cy) * alpha,
          cz + (avgZ - cz) * alpha,
        );
      }
    });
    pAttr.needsUpdate = true;
  }

  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Bevel modifier: softens edges by subdividing/chamfering face perimeters based on width & segments.
 */
function applyBevel(source: THREE.BufferGeometry, width: number, segments: number): THREE.BufferGeometry {
  const safeWidth = Math.max(0.005, Math.min(0.45, width));
  const safeSegs = Math.max(1, Math.min(3, Math.round(segments)));
  const nonIndexed = ensureNonIndexedWithNormals(source);
  const pos = nonIndexed.getAttribute('position');
  const norm = nonIndexed.getAttribute('normal');
  if (!pos || pos.count === 0) return nonIndexed;

  // Inset each triangle slightly toward its centroid and bridge outer corners inward with normal push
  const outPositions: number[] = [];
  const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const n = new THREE.Vector3();
  const centroid = new THREE.Vector3();

  const insetFactor = Math.min(0.42, safeWidth * 1.4);
  const pushDepth = safeWidth * 0.35;

  for (let i = 0; i + 2 < pos.count; i += 3) {
    p[0].fromBufferAttribute(pos, i);
    p[1].fromBufferAttribute(pos, i + 1);
    p[2].fromBufferAttribute(pos, i + 2);
    n.fromBufferAttribute(norm, i).normalize();
    centroid.copy(p[0]).add(p[1]).add(p[2]).multiplyScalar(1 / 3);

    const inner = p.map((pt) => pt.clone().lerp(centroid, insetFactor).addScaledVector(n, pushDepth));
    // Inner face
    outPositions.push(
      inner[0].x, inner[0].y, inner[0].z,
      inner[1].x, inner[1].y, inner[1].z,
      inner[2].x, inner[2].y, inner[2].z,
    );
    // Bevel skirts around each edge
    for (let e = 0; e < 3; e++) {
      const next = (e + 1) % 3;
      const o0 = p[e];
      const o1 = p[next];
      const i0 = inner[e];
      const i1 = inner[next];
      outPositions.push(
        o0.x, o0.y, o0.z, o1.x, o1.y, o1.z, i1.x, i1.y, i1.z,
        o0.x, o0.y, o0.z, i1.x, i1.y, i1.z, i0.x, i0.y, i0.z,
      );
    }
  }
  nonIndexed.dispose();

  let result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(outPositions, 3));
  result.computeVertexNormals();

  // Additional bevel segments smooth out the chamfer
  if (safeSegs > 1 && outPositions.length / 3 < MAX_MODIFIER_VERTICES / 4) {
    const smoothed = applySubdivisionPass(result, 0.55);
    result.dispose();
    result = smoothed;
  }

  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

/**
 * Solidify modifier: duplicates the mesh shell offset along vertex normals, flips inner winding,
 * and stitches open boundary edges into a watertight rim.
 */
function applySolidify(source: THREE.BufferGeometry, thickness: number, offset: number): THREE.BufferGeometry {
  const safeThick = Math.max(0.005, Math.min(5, Math.abs(thickness)));
  const outerPush = safeThick * (offset + 1) * 0.5;
  const innerPush = safeThick * (offset - 1) * 0.5;

  const base = ensureNonIndexedWithNormals(source);
  const pos = base.getAttribute('position');
  const norm = base.getAttribute('normal');
  const outPositions: number[] = [];

  // Build averaged vertex normals so shell offset stays connected at corners
  const quantize = (x: number, y: number, z: number) =>
    `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const avgNorms = new Map<string, THREE.Vector3>();
  const edgeCounts = new Map<string, { a: THREE.Vector3; b: THREE.Vector3; na: THREE.Vector3; nb: THREE.Vector3; count: number }>();

  for (let i = 0; i < pos.count; i++) {
    const k = quantize(pos.getX(i), pos.getY(i), pos.getZ(i));
    const acc = avgNorms.get(k) ?? new THREE.Vector3();
    acc.x += norm.getX(i);
    acc.y += norm.getY(i);
    acc.z += norm.getZ(i);
    avgNorms.set(k, acc);
  }
  avgNorms.forEach((v) => v.normalize());

  const getSmoothNorm = (x: number, y: number, z: number) =>
    (avgNorms.get(quantize(x, y, z)) ?? new THREE.Vector3(0, 1, 0)).clone();

  for (let i = 0; i + 2 < pos.count; i += 3) {
    const vs = [0, 1, 2].map((j) => new THREE.Vector3(pos.getX(i + j), pos.getY(i + j), pos.getZ(i + j)));
    const ns = vs.map((v) => getSmoothNorm(v.x, v.y, v.z));
    const outer = vs.map((v, j) => v.clone().addScaledVector(ns[j], outerPush));
    const inner = vs.map((v, j) => v.clone().addScaledVector(ns[j], innerPush));

    // Outer shell (original winding)
    for (const v of outer) outPositions.push(v.x, v.y, v.z);
    // Inner shell (reversed winding)
    outPositions.push(
      inner[0].x, inner[0].y, inner[0].z,
      inner[2].x, inner[2].y, inner[2].z,
      inner[1].x, inner[1].y, inner[1].z,
    );

    // Track boundary edges for rim stitching
    for (let e = 0; e < 3; e++) {
      const next = (e + 1) % 3;
      const ka = quantize(vs[e].x, vs[e].y, vs[e].z);
      const kb = quantize(vs[next].x, vs[next].y, vs[next].z);
      const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const existing = edgeCounts.get(edgeKey);
      if (existing) existing.count++;
      else edgeCounts.set(edgeKey, { a: vs[e], b: vs[next], na: ns[e], nb: ns[next], count: 1 });
    }
  }

  // Stitch open boundary rims
  edgeCounts.forEach((edge) => {
    if (edge.count !== 1) return;
    const ao = edge.a.clone().addScaledVector(edge.na, outerPush);
    const bo = edge.b.clone().addScaledVector(edge.nb, outerPush);
    const ai = edge.a.clone().addScaledVector(edge.na, innerPush);
    const bi = edge.b.clone().addScaledVector(edge.nb, innerPush);
    outPositions.push(
      ao.x, ao.y, ao.z, ai.x, ai.y, ai.z, bi.x, bi.y, bi.z,
      ao.x, ao.y, ao.z, bi.x, bi.y, bi.z, bo.x, bo.y, bo.z,
    );
  });

  base.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outPositions, 3));
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Array modifier: repeats geometry `count` times with cumulative translation offset.
 */
function applyArray(source: THREE.BufferGeometry, count: number, offsetX: number, offsetY: number, offsetZ: number): THREE.BufferGeometry {
  const safeCount = Math.max(1, Math.min(12, Math.round(count)));
  const srcCount = source.getAttribute('position')?.count ?? 0;
  if (safeCount === 1 || srcCount * safeCount > MAX_MODIFIER_VERTICES) {
    return source.clone();
  }
  const copies: THREE.BufferGeometry[] = [];
  for (let i = 0; i < safeCount; i++) {
    const c = source.index ? source.toNonIndexed() : source.clone();
    c.translate(offsetX * i, offsetY * i, offsetZ * i);
    if (!c.getAttribute('normal')) c.computeVertexNormals();
    if (!c.getAttribute('uv')) {
      c.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(c.getAttribute('position').count * 2), 2));
    }
    copies.push(c);
  }
  const merged = BufferGeometryUtils.mergeGeometries(copies, false);
  copies.forEach((c) => c.dispose());
  if (!merged) return source.clone();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Mirror modifier: duplicates & mirrors geometry across selected X/Y/Z axes with corrected winding.
 */
function applyMirror(
  source: THREE.BufferGeometry,
  axisX: boolean,
  axisY: boolean,
  axisZ: boolean,
  offset: number,
): THREE.BufferGeometry {
  if (!axisX && !axisY && !axisZ) return source.clone();

  const axes: Array<'x' | 'y' | 'z'> = [];
  if (axisX) axes.push('x');
  if (axisY) axes.push('y');
  if (axisZ) axes.push('z');

  let current = ensureNonIndexedWithNormals(source);
  for (const ax of axes) {
    const pos = current.getAttribute('position');
    const mirroredPos = new Float32Array(pos.count * 3);
    for (let i = 0; i + 2 < pos.count; i += 3) {
      // Reverse triangle winding (0, 2, 1) so normals remain outward-facing after reflection
      const order = [i, i + 2, i + 1];
      for (let j = 0; j < 3; j++) {
        const srcIdx = order[j];
        const dstIdx = i + j;
        const x = pos.getX(srcIdx);
        const y = pos.getY(srcIdx);
        const z = pos.getZ(srcIdx);
        mirroredPos[dstIdx * 3] = ax === 'x' ? -x + offset * 2 : x;
        mirroredPos[dstIdx * 3 + 1] = ax === 'y' ? -y + offset * 2 : y;
        mirroredPos[dstIdx * 3 + 2] = ax === 'z' ? -z + offset * 2 : z;
      }
    }
    const mirroredGeo = new THREE.BufferGeometry();
    mirroredGeo.setAttribute('position', new THREE.BufferAttribute(mirroredPos, 3));
    mirroredGeo.computeVertexNormals();

    const cleanCurrent = new THREE.BufferGeometry();
    cleanCurrent.setAttribute('position', pos.clone());
    cleanCurrent.computeVertexNormals();

    const merged = BufferGeometryUtils.mergeGeometries([cleanCurrent, mirroredGeo], false);
    cleanCurrent.dispose();
    mirroredGeo.dispose();
    current.dispose();
    if (!merged) return source.clone();
    current = merged;
  }

  current.computeBoundingBox();
  current.computeBoundingSphere();
  return current;
}

/**
 * Ensures the mesh's original source geometry is captured non-destructively before applying modifiers.
 */
export function ensureBaseGeometry(mesh: THREE.Mesh): THREE.BufferGeometry {
  if (!mesh.userData.baseGeometry) {
    mesh.userData.baseGeometry = mesh.geometry.clone();
  }
  return mesh.userData.baseGeometry as THREE.BufferGeometry;
}

export function getModifiers(mesh: THREE.Mesh): ModifierConfig[] {
  return (mesh.userData.modifiers as ModifierConfig[] | undefined) ?? [];
}

/**
 * Rebuilds `mesh.geometry` non-destructively from `mesh.userData.baseGeometry` through all enabled modifiers.
 */
export function rebuildModifierStack(mesh: THREE.Mesh): void {
  const base = ensureBaseGeometry(mesh);
  const modifiers = getModifiers(mesh);
  let working = base.clone();

  for (const mod of modifiers) {
    if (!mod.enabled) continue;
    let next: THREE.BufferGeometry = working;
    switch (mod.type) {
      case 'bevel':
        next = applyBevel(working, mod.params.width, mod.params.segments);
        break;
      case 'solidify':
        next = applySolidify(working, mod.params.thickness, mod.params.offset);
        break;
      case 'subdivision': {
        const levels = Math.max(1, Math.min(3, Math.round(mod.params.levels)));
        let sub = working.clone();
        for (let l = 0; l < levels; l++) {
          const pass = applySubdivisionPass(sub, mod.params.smooth);
          sub.dispose();
          sub = pass;
        }
        next = sub;
        break;
      }
      case 'array':
        next = applyArray(working, mod.params.count, mod.params.offsetX, mod.params.offsetY, mod.params.offsetZ);
        break;
      case 'mirror':
        next = applyMirror(working, mod.params.axisX, mod.params.axisY, mod.params.axisZ, mod.params.offset);
        break;
    }
    if (next !== working) {
      working.dispose();
      working = next;
    }
  }

  working.computeBoundingBox();
  working.computeBoundingSphere();
  mesh.geometry.dispose();
  mesh.geometry = working;

  const wire = mesh.getObjectByName('__mesh_wireframe');
  if (wire instanceof THREE.LineSegments) {
    wire.geometry.dispose();
    wire.geometry = new THREE.EdgesGeometry(mesh.geometry);
  }
}

export function addModifier(mesh: THREE.Mesh, type: ModifierType): ModifierConfig {
  ensureBaseGeometry(mesh);
  const mod = createDefaultModifier(type);
  const list = [...getModifiers(mesh), mod];
  mesh.userData.modifiers = list;
  rebuildModifierStack(mesh);
  return mod;
}

export function removeModifier(mesh: THREE.Mesh, modifierId: string): void {
  mesh.userData.modifiers = getModifiers(mesh).filter((m) => m.id !== modifierId);
  rebuildModifierStack(mesh);
}

export function toggleModifier(mesh: THREE.Mesh, modifierId: string): void {
  mesh.userData.modifiers = getModifiers(mesh).map((m) =>
    m.id === modifierId ? { ...m, enabled: !m.enabled } : m,
  );
  rebuildModifierStack(mesh);
}

export function moveModifier(mesh: THREE.Mesh, modifierId: string, direction: -1 | 1): void {
  const list = [...getModifiers(mesh)];
  const idx = list.findIndex((m) => m.id === modifierId);
  const target = idx + direction;
  if (idx === -1 || target < 0 || target >= list.length) return;
  const [item] = list.splice(idx, 1);
  list.splice(target, 0, item);
  mesh.userData.modifiers = list;
  rebuildModifierStack(mesh);
}

export function updateModifierParams(
  mesh: THREE.Mesh,
  modifierId: string,
  paramsPatch: Record<string, number | boolean>,
): void {
  mesh.userData.modifiers = getModifiers(mesh).map((m) => {
    if (m.id !== modifierId) return m;
    return { ...m, params: { ...m.params, ...paramsPatch } } as ModifierConfig;
  });
  rebuildModifierStack(mesh);
}

/**
 * Permanently applies the modifier stack (or the top modifier up to `modifierId`) into `baseGeometry`.
 */
export function applyModifier(mesh: THREE.Mesh, modifierId: string): void {
  const list = getModifiers(mesh);
  const idx = list.findIndex((m) => m.id === modifierId);
  if (idx === -1) return;

  // Bake just the modifiers up to idx into baseGeometry, keeping remaining ones non-destructive
  const before = ensureBaseGeometry(mesh).clone();
  const toBake = list.slice(0, idx + 1);
  const remaining = list.slice(idx + 1);

  mesh.userData.baseGeometry = before;
  mesh.userData.modifiers = toBake;
  rebuildModifierStack(mesh);

  const baked = mesh.geometry.clone();
  before.dispose();
  mesh.userData.baseGeometry = baked;
  mesh.userData.modifiers = remaining;
  rebuildModifierStack(mesh);
}
