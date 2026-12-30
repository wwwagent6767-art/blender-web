import * as THREE from 'three';
import type { ConstraintType, ObjectConstraint } from './types';

let constraintSeq = 1;

export function createDefaultConstraint(type: ConstraintType): ObjectConstraint {
  const id = `cst_${Date.now()}_${constraintSeq++}`;
  switch (type) {
    case 'copyLocation':
      return { id, type, name: 'Copy Location', enabled: true, targetId: null, axisX: true, axisY: true, axisZ: true, influence: 1 };
    case 'copyRotation':
      return { id, type, name: 'Copy Rotation', enabled: true, targetId: null, axisX: true, axisY: true, axisZ: true, influence: 1 };
    case 'copyScale':
      return { id, type, name: 'Copy Scale', enabled: true, targetId: null, axisX: true, axisY: true, axisZ: true, influence: 1 };
    case 'trackTo':
      return { id, type, name: 'Track To', enabled: true, targetId: null, influence: 1 };
    case 'limitLocation':
      return {
        id,
        type,
        name: 'Limit Location',
        enabled: true,
        enableMinX: false, minX: -5, enableMaxX: false, maxX: 5,
        enableMinY: true, minY: 0, enableMaxY: false, maxY: 10,
        enableMinZ: false, minZ: -5, enableMaxZ: false, maxZ: 5,
      };
    case 'limitRotation':
      return {
        id,
        type,
        name: 'Limit Rotation',
        enabled: true,
        enableMinX: false, minX: -90, enableMaxX: false, maxX: 90,
        enableMinY: false, minY: -90, enableMaxY: false, maxY: 90,
        enableMinZ: false, minZ: -90, enableMaxZ: false, maxZ: 90,
      };
  }
}

export function getConstraints(mesh: THREE.Mesh): ObjectConstraint[] {
  return (mesh.userData.constraints as ObjectConstraint[] | undefined) ?? [];
}

export function addConstraint(mesh: THREE.Mesh, type: ConstraintType): ObjectConstraint {
  const cst = createDefaultConstraint(type);
  mesh.userData.constraints = [...getConstraints(mesh), cst];
  return cst;
}

export function removeConstraint(mesh: THREE.Mesh, constraintId: string): void {
  mesh.userData.constraints = getConstraints(mesh).filter((c) => c.id !== constraintId);
}

export function toggleConstraint(mesh: THREE.Mesh, constraintId: string): void {
  mesh.userData.constraints = getConstraints(mesh).map((c) =>
    c.id === constraintId ? { ...c, enabled: !c.enabled } : c,
  );
}

export function updateConstraint(
  mesh: THREE.Mesh,
  constraintId: string,
  patch: Partial<ObjectConstraint>,
): void {
  mesh.userData.constraints = getConstraints(mesh).map((c) =>
    c.id === constraintId ? ({ ...c, ...patch } as ObjectConstraint) : c,
  );
}

const tempVec = new THREE.Vector3();
const tempQuat = new THREE.Quaternion();
const tempMat = new THREE.Matrix4();
const upVec = new THREE.Vector3(0, 1, 0);

/**
 * Evaluates all enabled constraints across `objects`.
 * Returns true if any object transform was modified.
 */
export function evaluateConstraints(objects: THREE.Mesh[]): boolean {
  if (objects.length === 0) return false;
  let anyChanged = false;
  const byId = new Map<string, THREE.Mesh>();
  for (const obj of objects) byId.set(obj.uuid, obj);

  for (const obj of objects) {
    const constraints = getConstraints(obj);
    if (constraints.length === 0) continue;

    for (const c of constraints) {
      if (!c.enabled) continue;

      if (c.type === 'copyLocation' && c.targetId) {
        const target = byId.get(c.targetId);
        if (!target || target === obj) continue;
        target.updateWorldMatrix(true, false);
        target.getWorldPosition(tempVec);
        const w = Math.max(0, Math.min(1, c.influence));
        if (c.axisX) obj.position.x = THREE.MathUtils.lerp(obj.position.x, tempVec.x, w);
        if (c.axisY) obj.position.y = THREE.MathUtils.lerp(obj.position.y, tempVec.y, w);
        if (c.axisZ) obj.position.z = THREE.MathUtils.lerp(obj.position.z, tempVec.z, w);
        obj.updateMatrixWorld(true);
        anyChanged = true;
      } else if (c.type === 'copyRotation' && c.targetId) {
        const target = byId.get(c.targetId);
        if (!target || target === obj) continue;
        const w = Math.max(0, Math.min(1, c.influence));
        if (c.axisX) obj.rotation.x = THREE.MathUtils.lerp(obj.rotation.x, target.rotation.x, w);
        if (c.axisY) obj.rotation.y = THREE.MathUtils.lerp(obj.rotation.y, target.rotation.y, w);
        if (c.axisZ) obj.rotation.z = THREE.MathUtils.lerp(obj.rotation.z, target.rotation.z, w);
        obj.updateMatrixWorld(true);
        anyChanged = true;
      } else if (c.type === 'copyScale' && c.targetId) {
        const target = byId.get(c.targetId);
        if (!target || target === obj) continue;
        const w = Math.max(0, Math.min(1, c.influence));
        if (c.axisX) obj.scale.x = THREE.MathUtils.lerp(obj.scale.x, target.scale.x, w);
        if (c.axisY) obj.scale.y = THREE.MathUtils.lerp(obj.scale.y, target.scale.y, w);
        if (c.axisZ) obj.scale.z = THREE.MathUtils.lerp(obj.scale.z, target.scale.z, w);
        obj.updateMatrixWorld(true);
        anyChanged = true;
      } else if (c.type === 'trackTo' && c.targetId) {
        const target = byId.get(c.targetId);
        if (!target || target === obj) continue;
        obj.updateWorldMatrix(true, false);
        target.updateWorldMatrix(true, false);
        const targetPos = target.getWorldPosition(tempVec);
        const eyePos = obj.getWorldPosition(new THREE.Vector3());
        if (eyePos.distanceToSquared(targetPos) < 1e-8) continue;
        tempMat.lookAt(eyePos, targetPos, upVec);
        tempQuat.setFromRotationMatrix(tempMat);
        const w = Math.max(0, Math.min(1, c.influence));
        obj.quaternion.slerp(tempQuat, w);
        obj.updateMatrixWorld(true);
        anyChanged = true;
      } else if (c.type === 'limitLocation') {
        const clamp = (val: number, enMin: boolean, min: number, enMax: boolean, max: number) => {
          let next = val;
          if (enMin) next = Math.max(min, next);
          if (enMax) next = Math.min(max, next);
          return next;
        };
        const nx = clamp(obj.position.x, c.enableMinX, c.minX, c.enableMaxX, c.maxX);
        const ny = clamp(obj.position.y, c.enableMinY, c.minY, c.enableMaxY, c.maxY);
        const nz = clamp(obj.position.z, c.enableMinZ, c.minZ, c.enableMaxZ, c.maxZ);
        if (nx !== obj.position.x || ny !== obj.position.y || nz !== obj.position.z) {
          obj.position.set(nx, ny, nz);
          obj.updateMatrixWorld(true);
          anyChanged = true;
        }
      } else if (c.type === 'limitRotation') {
        const clampDeg = (rad: number, enMin: boolean, minD: number, enMax: boolean, maxD: number) => {
          let deg = THREE.MathUtils.radToDeg(rad);
          if (enMin) deg = Math.max(minD, deg);
          if (enMax) deg = Math.min(maxD, deg);
          return THREE.MathUtils.degToRad(deg);
        };
        const rx = clampDeg(obj.rotation.x, c.enableMinX, c.minX, c.enableMaxX, c.maxX);
        const ry = clampDeg(obj.rotation.y, c.enableMinY, c.minY, c.enableMaxY, c.maxY);
        const rz = clampDeg(obj.rotation.z, c.enableMinZ, c.minZ, c.enableMaxZ, c.maxZ);
        if (rx !== obj.rotation.x || ry !== obj.rotation.y || rz !== obj.rotation.z) {
          obj.rotation.set(rx, ry, rz);
          obj.updateMatrixWorld(true);
          anyChanged = true;
        }
      }
    }
  }
  return anyChanged;
}
