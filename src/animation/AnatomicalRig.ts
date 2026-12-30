import * as THREE from 'three';
import type { BoneDescriptor, SkeletonRigResult } from './SkeletonManager';

export interface AnatomicalRigReport {
  boneCount: number;
  weightedVertexCount: number;
  unweightedVertexCount: number;
  normalizedBounds: THREE.Box3;
}

/** Builds a symmetric, editable humanoid skeleton in the mesh's local coordinate space. */
export function createHumanoidBoneDescriptor(bounds: THREE.Box3): BoneDescriptor {
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const h = Math.max(size.y, 1e-3);
  const w = Math.max(size.x, h * 0.22, 1e-3);
  const d = Math.max(size.z, h * 0.08, 1e-3);
  const side = (sign: number, name: string): BoneDescriptor => ({
    name,
    position: [sign * w * 0.105, -h * 0.035, 0],
    children: [
      { name: name.replace('Hip', 'Thigh'), position: [0, -h * 0.19, 0], children: [
        { name: name.replace('Hip', 'Shin'), position: [0, -h * 0.225, 0], children: [
          { name: name.replace('Hip', 'Foot'), position: [0, -h * 0.025, d * 0.16] },
        ] },
      ] },
    ],
  });
  return {
    name: 'Root',
    position: [center.x, center.y, center.z],
    children: [{
      name: 'Hips',
      position: [0, -h * 0.075, 0],
      children: [
        { name: 'Spine', position: [0, h * 0.115, 0], children: [
          { name: 'Chest', position: [0, h * 0.135, 0], children: [
            { name: 'Neck', position: [0, h * 0.105, 0], children: [
              { name: 'Head', position: [0, h * 0.105, 0] },
            ] },
            ...([-1, 1] as const).map(sign => ({
              name: sign < 0 ? 'LeftShoulder' : 'RightShoulder',
              position: [sign * w * 0.19, h * 0.045, 0] as [number, number, number],
              children: [{
                name: sign < 0 ? 'LeftUpperArm' : 'RightUpperArm',
                position: [sign * w * 0.105, -h * 0.015, 0] as [number, number, number],
                children: [{
                  name: sign < 0 ? 'LeftForearm' : 'RightForearm',
                  position: [sign * w * 0.145, -h * 0.015, 0] as [number, number, number],
                  children: [{ name: sign < 0 ? 'LeftHand' : 'RightHand', position: [sign * w * 0.105, 0, 0] as [number, number, number] }],
                }],
              }],
            })),
          ] },
        ] },
        side(-1, 'LeftHip'),
        side(1, 'RightHip'),
      ],
    }],
  };
}

/** Adds four normalized nearest-segment skin influences per vertex without changing source positions. */
export function bindGeometryToHumanoid(
  source: THREE.BufferGeometry,
  rig: SkeletonRigResult,
): { geometry: THREE.BufferGeometry; report: AnatomicalRigReport } {
  const geometry = source.clone();
  const positions = geometry.getAttribute('position');
  if (!positions || positions.count === 0) throw new Error('Cannot rig geometry without vertices.');
  rig.rootBone.updateMatrixWorld(true);
  const boneIndex = new Map(rig.bones.map((bone, index) => [bone, index]));
  const segments = rig.bones.map((bone, index) => {
    const end = bone.getWorldPosition(new THREE.Vector3());
    const parent = bone.parent instanceof THREE.Bone ? bone.parent : bone;
    const start = parent.getWorldPosition(new THREE.Vector3());
    return { index, start, end };
  });
  const indices: number[] = [];
  const weights: number[] = [];
  let unweightedVertexCount = 0;
  const point = new THREE.Vector3();
  const closest = new THREE.Vector3();
  for (let vertex = 0; vertex < positions.count; vertex++) {
    point.fromBufferAttribute(positions, vertex);
    const candidates = segments.map(segment => {
      closest.copy(segment.end).sub(segment.start);
      const lengthSq = closest.lengthSq();
      const t = lengthSq > 1e-12
        ? THREE.MathUtils.clamp(point.clone().sub(segment.start).dot(closest) / lengthSq, 0, 1)
        : 0;
      const nearest = segment.start.clone().addScaledVector(closest, t);
      return { index: segment.index, distanceSq: point.distanceToSquared(nearest) };
    }).sort((a, b) => a.distanceSq - b.distanceSq).slice(0, 4);
    const raw = candidates.map(item => 1 / Math.max(item.distanceSq, 1e-8));
    const total = raw.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(total) || total <= 0) unweightedVertexCount++;
    for (let slot = 0; slot < 4; slot++) {
      indices.push(candidates[slot]?.index ?? 0);
      weights.push(candidates[slot] && total > 0 ? raw[slot] / total : slot === 0 ? 1 : 0);
    }
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return {
    geometry,
    report: {
      boneCount: rig.bones.length,
      weightedVertexCount: positions.count - unweightedVertexCount,
      unweightedVertexCount,
      normalizedBounds: geometry.boundingBox?.clone() ?? new THREE.Box3(),
    },
  };
}
