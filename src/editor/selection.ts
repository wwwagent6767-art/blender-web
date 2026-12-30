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
  const selectable = onlyVisible ? allObjects.filter((obj) => obj.visible) : [...allObjects];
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
  const nextItems = allObjects.filter(
    (obj) => (!onlyVisible || obj.visible) && !currentSet.has(obj),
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

  const selected: T[] = [];
  const box = new THREE.Box3();
  const center = new THREE.Vector3();

  for (const obj of objects) {
    if (!obj.visible) continue;
    obj.updateWorldMatrix(true, false);
    box.setFromObject(obj);
    if (box.isEmpty()) {
      obj.getWorldPosition(center);
    } else {
      box.getCenter(center);
    }

    const screenCenter = projectToScreen(center, camera, width, height);
    const inFront = screenCenter.z >= -1 && screenCenter.z <= 1;
    if (!inFront) continue;

    if (
      screenCenter.x >= minX &&
      screenCenter.x <= maxX &&
      screenCenter.y >= minY &&
      screenCenter.y <= maxY
    ) {
      selected.push(obj);
      continue;
    }

    // Also include if any bounding-box corner projects inside the box.
    if (!box.isEmpty()) {
      const corners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z),
        new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z),
        new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z),
        new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z),
        new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ];
      const hitCorner = corners.some((corner) => {
        const sc = projectToScreen(corner, camera, width, height);
        return (
          sc.z >= -1 &&
          sc.z <= 1 &&
          sc.x >= minX &&
          sc.x <= maxX &&
          sc.y >= minY &&
          sc.y <= maxY
        );
      });
      if (hitCorner) selected.push(obj);
    }
  }

  return selected;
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
  const r2 = radius * radius;
  const selected: T[] = [];
  const box = new THREE.Box3();
  const center = new THREE.Vector3();

  for (const obj of objects) {
    if (!obj.visible) continue;
    obj.updateWorldMatrix(true, false);
    box.setFromObject(obj);
    if (box.isEmpty()) {
      obj.getWorldPosition(center);
    } else {
      box.getCenter(center);
    }
    const sc = projectToScreen(center, camera, width, height);
    if (sc.z < -1 || sc.z > 1) continue;
    const dx = sc.x - cx;
    const dy = sc.y - cy;
    if (dx * dx + dy * dy <= r2) {
      selected.push(obj);
    }
  }
  return selected;
}
