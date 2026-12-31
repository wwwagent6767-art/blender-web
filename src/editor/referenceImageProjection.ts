import * as THREE from 'three';
import { getCenteredReferenceCrop } from './referenceRig';

export interface ReferenceImagePartProjection {
  position: THREE.Vector3;
  orientation: THREE.Euler;
  size: THREE.Vector3;
  crop: { u0: number; v0: number; u1: number; v1: number };
  projectedAspect: number;
}

/**
 * Builds a projection volume from the selected mesh part's world-space bounds.
 * The decal is still generated against that mesh only, so neighbouring meshes
 * are never modified. The volume spans the part's projected bounds rather than
 * an arbitrary patch around the last click.
 */
export function planReferenceImageForMeshPart(
  mesh: THREE.Mesh,
  worldNormal: THREE.Vector3,
  imageWidth: number,
  imageHeight: number,
  surfacePoint?: THREE.Vector3,
): ReferenceImagePartProjection {
  if (!Number.isFinite(imageWidth) || imageWidth <= 0 || !Number.isFinite(imageHeight) || imageHeight <= 0) {
    throw new Error('Reference image has invalid dimensions.');
  }
  mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox;
  if (!bounds || bounds.isEmpty()) throw new Error('Selected model part has no geometry bounds.');

  const normal = worldNormal.clone();
  if (normal.lengthSq() < 1e-10) throw new Error('Selected surface has an invalid normal.');
  normal.normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
  const yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion);
  const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);

  const corners = [
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.min.x, bounds.max.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.min.y, bounds.max.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.min.z),
    new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.max.z),
  ];
  const worldCorners = corners.map(point => mesh.localToWorld(point));
  const project = (point: THREE.Vector3, axis: THREE.Vector3) => point.dot(axis);
  const xValues = worldCorners.map(point => project(point, xAxis));
  const yValues = worldCorners.map(point => project(point, yAxis));
  const minX = Math.min(...xValues), maxX = Math.max(...xValues);
  const minY = Math.min(...yValues), maxY = Math.max(...yValues);
  const minZ = Math.min(...worldCorners.map(point => project(point, zAxis)));
  const maxZ = Math.max(...worldCorners.map(point => project(point, zAxis)));
  const width = Math.max(1e-4, maxX - minX);
  const height = Math.max(1e-4, maxY - minY);
  const center = xAxis.clone().multiplyScalar((minX + maxX) * 0.5)
    .addScaledVector(yAxis, (minY + maxY) * 0.5)
    .addScaledVector(zAxis, (minZ + maxZ) * 0.5);
  // Anchor the projection to the tracked face plane, not the mesh's volume centre.
  // A volume-centred decal misses the front face of a cube, making Apply appear inert.
  if (surfacePoint) {
    const facePlane = surfacePoint.dot(zAxis);
    center.addScaledVector(zAxis, facePlane - center.dot(zAxis));
  }
  const depth = surfacePoint
    ? Math.max(0.02, Math.max(width, height) * 0.04)
    : Math.max(0.02, maxZ - minZ + Math.max(width, height) * 0.04);
  const projectedAspect = width / height;
  const imageAspect = imageWidth / imageHeight;
  const crop = getCenteredReferenceCrop(imageAspect, projectedAspect);
  const padding = Math.max(width, height) * 0.015;

  return {
    position: center,
    orientation: new THREE.Euler().setFromQuaternion(quaternion),
    size: new THREE.Vector3(width + padding * 2, height + padding * 2, depth),
    crop,
    projectedAspect,
  };
}
