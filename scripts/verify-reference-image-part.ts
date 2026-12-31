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
  new THREE.Vector3(3, 2, -1),
  new THREE.Vector3(0, 0, 1),
  1600,
  900,
);
assert(plan.size.x > 0 && plan.size.y > 0 && plan.size.z > 0, 'Projection volume must cover a non-empty selected part.');
assert(plan.position.distanceTo(new THREE.Vector3()) > 0, 'Projection center must be transformed into world space.');
assert(plan.crop.u0 >= 0 && plan.crop.v0 >= 0 && plan.crop.u1 <= 1 && plan.crop.v1 <= 1, 'Crop must stay inside the source image.');
assert(plan.crop.u1 > plan.crop.u0 && plan.crop.v1 > plan.crop.v0, 'Crop must retain a non-empty image region.');
assert(Math.abs((plan.crop.u1 - plan.crop.u0) / (plan.crop.v1 - plan.crop.v0) * (1600 / 900) - plan.projectedAspect) < 1e-5, 'Crop aspect must match the selected part projection.');
geometry.dispose();
(part.material as THREE.Material).dispose();
console.log('PASS reference image projection fits the selected mesh part bounds');
