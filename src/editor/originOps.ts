import * as THREE from 'three';
import { captureTransform } from './objectOps';
import type { TransformSnapshot } from './types';

function shiftGeometryOrigin(
  mesh: THREE.Mesh,
  localOffset: THREE.Vector3,
): { previousGeometry: THREE.BufferGeometry; previousTransform: TransformSnapshot } {
  const previousGeometry = mesh.geometry.clone();
  const previousTransform = captureTransform(mesh);

  mesh.geometry.translate(-localOffset.x, -localOffset.y, -localOffset.z);
  mesh.geometry.computeBoundingBox();
  mesh.geometry.computeBoundingSphere();

  // Keep the visible mesh anchored in world/parent space
  const scaledRotatedOffset = localOffset
    .clone()
    .multiply(mesh.scale)
    .applyQuaternion(mesh.quaternion);
  mesh.position.add(scaledRotatedOffset);

  const wire = mesh.getObjectByName('__mesh_wireframe');
  if (wire instanceof THREE.LineSegments) {
    wire.geometry.dispose();
    wire.geometry = new THREE.EdgesGeometry(mesh.geometry);
  }

  mesh.updateMatrixWorld(true);
  return { previousGeometry, previousTransform };
}

/**
 * Moves the object's origin to its geometry bounding-box center without moving the visible mesh.
 */
export function setOriginToGeometry(mesh: THREE.Mesh) {
  mesh.geometry.computeBoundingBox();
  const center = mesh.geometry.boundingBox?.getCenter(new THREE.Vector3()) ?? new THREE.Vector3();
  return shiftGeometryOrigin(mesh, center);
}

/**
 * Moves the object's origin to its signed-tetrahedron center of mass (falls back to vertex average
 * for open or degenerate meshes) without moving the visible mesh.
 */
export function setOriginToCenterOfMass(mesh: THREE.Mesh) {
  const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const pos = geo.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const cross = new THREE.Vector3();

  let totalVolume = 0;
  const weightedSum = new THREE.Vector3();
  const avgSum = new THREE.Vector3();

  if (pos && pos.count >= 3) {
    for (let i = 0; i + 2 < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1);
      c.fromBufferAttribute(pos, i + 2);
      avgSum.add(a).add(b).add(c);

      cross.crossVectors(b, c);
      const vol = a.dot(cross) / 6;
      totalVolume += vol;
      weightedSum.x += (a.x + b.x + c.x) * 0.25 * vol;
      weightedSum.y += (a.y + b.y + c.y) * 0.25 * vol;
      weightedSum.z += (a.z + b.z + c.z) * 0.25 * vol;
    }
  }

  if (geo !== mesh.geometry) geo.dispose();

  const localCenter =
    Math.abs(totalVolume) > 1e-6
      ? weightedSum.multiplyScalar(1 / totalVolume)
      : pos && pos.count > 0
        ? avgSum.multiplyScalar(1 / pos.count)
        : new THREE.Vector3();

  return shiftGeometryOrigin(mesh, localCenter);
}

/**
 * Moves the object's origin to the given world-space 3D cursor position without moving the visible mesh.
 */
export function setOriginToCursor(mesh: THREE.Mesh, cursorWorld: THREE.Vector3) {
  mesh.updateWorldMatrix(true, false);
  const localTarget = mesh.worldToLocal(cursorWorld.clone());
  return shiftGeometryOrigin(mesh, localTarget);
}
