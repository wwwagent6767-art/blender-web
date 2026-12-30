import * as THREE from 'three';
import type { AlignMode, Axis } from './types';

function worldBoxOf(object: THREE.Object3D): THREE.Box3 {
  object.updateWorldMatrix(true, false);
  return new THREE.Box3().setFromObject(object);
}

function getBoxCoord(box: THREE.Box3, axis: Axis, mode: AlignMode): number {
  if (mode === 'min') return box.min[axis];
  if (mode === 'max') return box.max[axis];
  return (box.min[axis] + box.max[axis]) * 0.5;
}

/**
 * Aligns selected objects along `axis` to either their combined bounding box or the `target` (active) object.
 */
export function alignObjects(
  objects: THREE.Object3D[],
  axis: Axis,
  mode: AlignMode,
  target?: THREE.Object3D | null,
): void {
  if (objects.length === 0) return;

  let refValue: number;
  if (target) {
    refValue = getBoxCoord(worldBoxOf(target), axis, mode);
  } else {
    const combined = new THREE.Box3();
    objects.forEach((obj) => combined.union(worldBoxOf(obj)));
    refValue = getBoxCoord(combined, axis, mode);
  }

  for (const obj of objects) {
    if (target && obj === target) continue;
    const box = worldBoxOf(obj);
    const current = getBoxCoord(box, axis, mode);
    const delta = refValue - current;
    if (Math.abs(delta) > 1e-6) {
      obj.position[axis] += delta;
      obj.updateMatrixWorld(true);
    }
  }
}

/**
 * Centers the combined bounding box of `objects` at `centerPoint` (default world origin) on the given axes.
 */
export function centerObjects(
  objects: THREE.Object3D[],
  axes: { x?: boolean; y?: boolean; z?: boolean } = { x: true, y: false, z: true },
  centerPoint: THREE.Vector3 = new THREE.Vector3(0, 0, 0),
): void {
  if (objects.length === 0) return;
  const combined = new THREE.Box3();
  objects.forEach((obj) => combined.union(worldBoxOf(obj)));
  const currentCenter = combined.getCenter(new THREE.Vector3());
  const delta = centerPoint.clone().sub(currentCenter);
  for (const obj of objects) {
    if (axes.x) obj.position.x += delta.x;
    if (axes.y) obj.position.y += delta.y;
    if (axes.z) obj.position.z += delta.z;
    obj.updateMatrixWorld(true);
  }
}

/**
 * Distributes objects evenly along `axis`:
 * - `centers`: places object bounding-box centers at equal intervals between the first and last.
 * - `equalSpacing`: creates exact equal gaps between consecutive bounding boxes along `axis`.
 */
export function distributeObjects(
  objects: THREE.Object3D[],
  axis: Axis,
  mode: 'centers' | 'equalSpacing' = 'centers',
): void {
  if (objects.length < 3) return;

  const entries = objects.map((obj) => {
    const box = worldBoxOf(obj);
    const center = box.getCenter(new THREE.Vector3())[axis];
    const size = box.max[axis] - box.min[axis];
    return { obj, box, center, size };
  });

  entries.sort((a, b) => a.center - b.center);

  if (mode === 'centers') {
    const first = entries[0].center;
    const last = entries[entries.length - 1].center;
    const step = (last - first) / (entries.length - 1);
    for (let i = 1; i < entries.length - 1; i++) {
      const targetCenter = first + step * i;
      const delta = targetCenter - entries[i].center;
      entries[i].obj.position[axis] += delta;
      entries[i].obj.updateMatrixWorld(true);
    }
  } else {
    const totalSpan = entries[entries.length - 1].box.max[axis] - entries[0].box.min[axis];
    const sumSizes = entries.reduce((acc, e) => acc + e.size, 0);
    const gap = (totalSpan - sumSizes) / (entries.length - 1);
    let cursor = entries[0].box.max[axis] + gap;
    for (let i = 1; i < entries.length - 1; i++) {
      const delta = cursor - entries[i].box.min[axis];
      entries[i].obj.position[axis] += delta;
      entries[i].obj.updateMatrixWorld(true);
      cursor += entries[i].size + gap;
    }
  }
}
