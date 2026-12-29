import * as THREE from 'three';
import { ADDITION, Brush, Evaluator } from 'three-bvh-csg';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const left = new Brush(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
const right = new Brush(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0x0000ff }));
right.position.x = 1;
left.updateMatrixWorld(true);
right.updateMatrixWorld(true);

const evaluator = new Evaluator();
const union = evaluator.evaluate(left, right, ADDITION);
union.geometry.computeBoundingBox();
const bounds = union.geometry.boundingBox;
assert(bounds, 'Boolean Union must produce bounded geometry');
assert(bounds.max.x - bounds.min.x > 2.9, 'Union must include the extent of both overlapping boxes');
assert(union.geometry.getAttribute('position').count > 0, 'Union geometry must contain vertices');
console.log('PASS: overlapping box Boolean Union creates a non-empty fused solid.');
