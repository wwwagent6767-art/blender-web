import * as THREE from 'three';
import { SkeletonManager } from '../src/animation/SkeletonManager';
import { bindGeometryToHumanoid, createHumanoidBoneDescriptor } from '../src/animation/AnatomicalRig';

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const geometry = new THREE.CapsuleGeometry(0.45, 1.4, 8, 12);
geometry.computeBoundingBox();
const bounds = geometry.boundingBox!.clone();
const manager = new SkeletonManager();
const rig = manager.buildSkeletonFromHierarchy('test-humanoid', createHumanoidBoneDescriptor(bounds));
assert(rig.bones.length >= 18, 'Humanoid rig should contain a meaningful anatomical bone hierarchy.');
assert(rig.skeleton.getBoneByName('Head'), 'Head bone should exist.');
assert(rig.skeleton.getBoneByName('LeftUpperArm'), 'Left upper arm should exist.');
assert(rig.skeleton.getBoneByName('RightUpperArm'), 'Right upper arm should exist.');
assert(rig.skeleton.getBoneByName('LeftShin'), 'Left shin should exist.');
assert(rig.skeleton.getBoneByName('RightFoot'), 'Right foot should exist.');

const bound = bindGeometryToHumanoid(geometry, rig);
const report = manager.validateSkinningAttributes(bound.geometry, rig.bones.length);
assert(report.valid, 'Generated skinning attributes should validate.');
assert(report.vertexCount === geometry.getAttribute('position').count, 'Skinning should preserve vertex count.');
assert(bound.geometry.getAttribute('skinIndex').count === report.vertexCount, 'Every vertex should receive skin indices.');
assert(bound.geometry.getAttribute('skinWeight').count === report.vertexCount, 'Every vertex should receive skin weights.');
assert(report.unnormalizedVertices === 0, 'Every vertex influence set should be normalized.');
assert(report.outOfRangeBoneIndices === 0, 'Every active influence should reference an existing bone.');
assert(bound.report.boneCount === rig.bones.length, 'Report should expose generated bone count.');
geometry.dispose();
bound.geometry.dispose();
manager.dispose();
console.log('PASS anatomical humanoid rig generation and automatic skin-weight binding');
