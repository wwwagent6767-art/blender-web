import assert from 'node:assert/strict';
import * as THREE from 'three';
import { planReferenceImageForMeshPart } from '../src/editor/referenceImageProjection';

const geometry = new THREE.BoxGeometry(2, 4, 1);
const part = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
part.position.set(3, 2, -1);
part.rotation.y = Math.PI / 4;
part.updateMatrixWorld(true);

const plan = planReferenceImageForMeshPart(
  part,
  new THREE.Vector3(0, 0, 1),
  1600,
  900,
);
assert(plan.size.x > 0 && plan.size.y > 0 && plan.size.z > 0, 'Projection volume must cover a non-empty selected part.');
assert(plan.position.distanceTo(new THREE.Vector3()) > 0, 'Projection center must be transformed into world space.');
assert(plan.crop.u0 >= 0 && plan.crop.v0 >= 0 && plan.crop.u1 <= 1 && plan.crop.v1 <= 1, 'Crop must stay inside the source image.');
assert(plan.crop.u1 > plan.crop.u0 && plan.crop.v1 > plan.crop.v0, 'Crop must retain a non-empty image region.');
assert(Math.abs((plan.crop.u1 - plan.crop.u0) / (plan.crop.v1 - plan.crop.v0) * (1600 / 900) - plan.projectedAspect) < 1e-5, 'Crop aspect must match the selected part projection.');
const faceNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(part.quaternion).normalize();
const trackedFacePoint = part.localToWorld(new THREE.Vector3(0, 0, 0.5));
const facePlan = planReferenceImageForMeshPart(part, faceNormal, 1600, 900, trackedFacePoint);
assert(
  Math.abs(facePlan.position.dot(faceNormal) - trackedFacePoint.dot(faceNormal)) < 1e-5,
  'Reference projection must be anchored to the tracked face plane, not the mesh volume centre.',
);
assert(
  facePlan.size.z < Math.max(facePlan.size.x, facePlan.size.y) * 0.1,
  'Tracked-face projection depth must remain shallow to avoid painting opposite faces.',
);

geometry.dispose();
(part.material as THREE.Material).dispose();
console.log('PASS reference image projection fits the selected mesh part bounds');
