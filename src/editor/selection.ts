import * as THREE from 'three';

export interface SelectionState<T extends THREE.Object3D = THREE.Mesh> {
  items: T[];
  active: T | null;
}

export function selectSingle<T extends THREE.Object3D>(item: T | null): SelectionState<T> {
  if (!item) return { items: [], active: null };
  return { items: [item], active: item };
}

export function toggleSelection<T extends THREE.Object3D>(
  current: SelectionState<T>,
  item: T,
): SelectionState<T> {
  const exists = current.items.includes(item);
  if (exists) {
    const nextItems = current.items.filter((entry) => entry !== item);
    const nextActive =
      current.active === item
        ? nextItems[nextItems.length - 1] ?? null
        : current.active;
    return { items: nextItems, active: nextActive };
  }
  return { items: [...current.items, item], active: item };
}

export function selectAll<T extends THREE.Object3D>(
  allObjects: T[],
  currentActive?: T | null,
  onlyVisible = true,
): SelectionState<T> {
  const unique = [...new Set(allObjects)];
  const selectable = onlyVisible ? unique.filter(isEffectivelyVisible) : unique;
  const active =
    currentActive && selectable.includes(currentActive)
      ? currentActive
      : selectable[selectable.length - 1] ?? null;
  return { items: selectable, active };
}

export function deselectAll<T extends THREE.Object3D>(): SelectionState<T> {
  return { items: [], active: null };
}

export function invertSelection<T extends THREE.Object3D>(
  allObjects: T[],
  current: SelectionState<T>,
  onlyVisible = true,
): SelectionState<T> {
  const currentSet = new Set(current.items);
  const nextItems = [...new Set(allObjects)].filter(
    (obj) => (!onlyVisible || isEffectivelyVisible(obj)) && !currentSet.has(obj),
  );
  return {
    items: nextItems,
    active: nextItems[nextItems.length - 1] ?? null,
  };
}

export function projectToScreen(
  point: THREE.Vector3,
  camera: THREE.Camera,
  width: number,
  height: number,
): { x: number; y: number; z: number } {
  const ndc = point.clone().project(camera);
  return {
    x: (ndc.x * 0.5 + 0.5) * width,
    y: (-ndc.y * 0.5 + 0.5) * height,
    z: ndc.z,
  };
}

function isEffectivelyVisible(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (!current.visible) return false;
    current = current.parent;
  }
  return true;
}

function getProjectedBounds(
  object: THREE.Object3D,
  camera: THREE.Camera,
  width: number,
  height: number,
): { minX: number; maxX: number; minY: number; maxY: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  object.updateWorldMatrix(true, false);
  const bounds = new THREE.Box3().setFromObject(object);
  const points: THREE.Vector3[] = [];
  if (bounds.isEmpty()) {
    points.push(object.getWorldPosition(new THREE.Vector3()));
  } else {
    for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) {
      points.push(new THREE.Vector3(
        x ? bounds.max.x : bounds.min.x,
        y ? bounds.max.y : bounds.min.y,
        z ? bounds.max.z : bounds.min.z,
      ));
    }
  }
  camera.updateWorldMatrix(true, false);
  const projected = points.map((point) => projectToScreen(point, camera, width, height));
  // Reject objects fully outside the camera depth range. Bounds are conservative for
  // perspective views and avoid the old centre-only selection false negatives.
  if (projected.every((p) => p.z < -1) || projected.every((p) => p.z > 1)) return null;
  return {
    minX: Math.min(...projected.map((p) => p.x)),
    maxX: Math.max(...projected.map((p) => p.x)),
    minY: Math.min(...projected.map((p) => p.y)),
    maxY: Math.max(...projected.map((p) => p.y)),
  };
}

export function selectInBox<T extends THREE.Object3D>(
  objects: T[],
  camera: THREE.Camera,
  width: number,
  height: number,
  rect: { x1: number; y1: number; x2: number; y2: number },
): T[] {
  const minX = Math.min(rect.x1, rect.x2);
  const maxX = Math.max(rect.x1, rect.x2);
  const minY = Math.min(rect.y1, rect.y2);
  const maxY = Math.max(rect.y1, rect.y2);
  if (![minX, maxX, minY, maxY].every(Number.isFinite)) return [];

  return objects.filter((object) => {
    if (!isEffectivelyVisible(object)) return false;
    const bounds = getProjectedBounds(object, camera, width, height);
    return Boolean(bounds && bounds.maxX >= minX && bounds.minX <= maxX &&
      bounds.maxY >= minY && bounds.minY <= maxY);
  });
}

export function selectInCircle<T extends THREE.Object3D>(
  objects: T[],
  camera: THREE.Camera,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
): T[] {
  if (![cx, cy, radius].every(Number.isFinite) || radius < 0) return [];
  const r2 = radius * radius;
  return objects.filter((object) => {
    if (!isEffectivelyVisible(object)) return false;
    const bounds = getProjectedBounds(object, camera, width, height);
    if (!bounds) return false;
    const nearestX = THREE.MathUtils.clamp(cx, bounds.minX, bounds.maxX);
    const nearestY = THREE.MathUtils.clamp(cy, bounds.minY, bounds.maxY);
    const dx = nearestX - cx;
    const dy = nearestY - cy;
    return dx * dx + dy * dy <= r2;
  });
}
