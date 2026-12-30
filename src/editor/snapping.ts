import * as THREE from 'three';
import type { Axis, AxisLockState, PivotMode, SnapSettings } from './types';

export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: false,
  gridSnap: true,
  gridSize: 0.5,
  angleSnap: true,
  angleStepDeg: 15,
  incrementSnap: false,
  moveIncrement: 0.25,
  scaleIncrement: 0.1,
};

export function snapValue(value: number, step: number): number {
  if (!Number.isFinite(step) || step <= 0) return value;
  const snapped = Math.round(value / step) * step;
  return Object.is(snapped, -0) ? 0 : snapped;
}

export function snapPosition(
  pos: THREE.Vector3,
  settings: SnapSettings,
  lock: AxisLockState = { x: true, y: true, z: true },
  origin?: THREE.Vector3,
): THREE.Vector3 {
  const out = pos.clone();
  if (!settings.enabled) return out;
  const step = settings.gridSnap
    ? settings.gridSize
    : settings.incrementSnap
      ? settings.moveIncrement
      : 0;
  if (step <= 0) return out;

  if (lock.x) out.x = snapValue(out.x, step);
  else if (origin) out.x = origin.x;

  if (lock.y) out.y = snapValue(out.y, step);
  else if (origin) out.y = origin.y;

  if (lock.z) out.z = snapValue(out.z, step);
  else if (origin) out.z = origin.z;

  return out;
}

export function snapRotationRad(
  euler: THREE.Euler,
  settings: SnapSettings,
  lock: AxisLockState = { x: true, y: true, z: true },
  origin?: THREE.Euler,
): THREE.Euler {
  const out = euler.clone();
  if (!settings.enabled || !settings.angleSnap) return out;
  const stepRad = THREE.MathUtils.degToRad(Math.max(0.1, settings.angleStepDeg));

  if (lock.x) out.x = snapValue(out.x, stepRad);
  else if (origin) out.x = origin.x;

  if (lock.y) out.y = snapValue(out.y, stepRad);
  else if (origin) out.y = origin.y;

  if (lock.z) out.z = snapValue(out.z, stepRad);
  else if (origin) out.z = origin.z;

  return out;
}

export function snapScale(
  scale: THREE.Vector3,
  settings: SnapSettings,
  lock: AxisLockState = { x: true, y: true, z: true },
  origin?: THREE.Vector3,
  minScale = 0.01,
): THREE.Vector3 {
  const out = scale.clone();
  const apply = (val: number) => {
    const raw =
      settings.enabled && settings.incrementSnap
        ? snapValue(val, settings.scaleIncrement)
        : val;
    const sign = raw < 0 ? -1 : 1;
    return Math.abs(raw) < minScale ? sign * minScale : raw;
  };

  if (lock.x) out.x = apply(out.x);
  else if (origin) out.x = origin.x;

  if (lock.y) out.y = apply(out.y);
  else if (origin) out.y = origin.y;

  if (lock.z) out.z = apply(out.z);
  else if (origin) out.z = origin.z;

  return out;
}

export function enforceAxisLockVector(
  next: THREE.Vector3,
  base: THREE.Vector3,
  lock: AxisLockState,
): THREE.Vector3 {
  return new THREE.Vector3(
    lock.x ? next.x : base.x,
    lock.y ? next.y : base.y,
    lock.z ? next.z : base.z,
  );
}

export function toggleAxisLock(lock: AxisLockState, axis: Axis): AxisLockState {
  const next = { ...lock, [axis]: !lock[axis] };
  // Prevent locking all three axes simultaneously; fall back to isolating that axis.
  if (!next.x && !next.y && !next.z) {
    return { x: axis === 'x', y: axis === 'y', z: axis === 'z' };
  }
  return next;
}

export function isolateAxisLock(axis: Axis): AxisLockState {
  return { x: axis === 'x', y: axis === 'y', z: axis === 'z' };
}

export function computePivotPosition(
  objects: THREE.Object3D[],
  mode: PivotMode,
  cursor3D: THREE.Vector3,
  active?: THREE.Object3D | null,
  customPivot?: THREE.Vector3 | null,
): THREE.Vector3 {
  if (mode === 'cursor') return cursor3D.clone();
  if (mode === 'custom' && customPivot) return customPivot.clone();
  if (objects.length === 0) return cursor3D.clone();
  if (mode === 'individual' && active) {
    active.updateWorldMatrix(true, false);
    return active.getWorldPosition(new THREE.Vector3());
  }
  const sum = new THREE.Vector3();
  const temp = new THREE.Vector3();
  for (const obj of objects) {
    obj.updateWorldMatrix(true, false);
    obj.getWorldPosition(temp);
    sum.add(temp);
  }
  return sum.multiplyScalar(1 / objects.length);
}

export function applyPivotRotation(
  object: THREE.Object3D,
  startPos: THREE.Vector3,
  startQuat: THREE.Quaternion,
  deltaQuat: THREE.Quaternion,
  pivot: THREE.Vector3,
  mode: PivotMode,
): void {
  if (mode === 'individual') {
    object.position.copy(startPos);
    object.quaternion.copy(deltaQuat).multiply(startQuat).normalize();
    object.updateMatrixWorld(true);
    return;
  }
  const offset = startPos.clone().sub(pivot).applyQuaternion(deltaQuat);
  object.position.copy(pivot).add(offset);
  object.quaternion.copy(deltaQuat).multiply(startQuat).normalize();
  object.updateMatrixWorld(true);
}

export function applyPivotScale(
  object: THREE.Object3D,
  startPos: THREE.Vector3,
  startScale: THREE.Vector3,
  ratio: THREE.Vector3,
  pivot: THREE.Vector3,
  mode: PivotMode,
  minScale = 0.01,
): void {
  const safe = (v: number) => (Math.abs(v) < minScale ? (v < 0 ? -minScale : minScale) : v);
  object.scale.set(
    safe(startScale.x * ratio.x),
    safe(startScale.y * ratio.y),
    safe(startScale.z * ratio.z),
  );
  if (mode !== 'individual') {
    const offset = startPos.clone().sub(pivot).multiply(ratio);
    object.position.copy(pivot).add(offset);
  } else {
    object.position.copy(startPos);
  }
  object.updateMatrixWorld(true);
}
