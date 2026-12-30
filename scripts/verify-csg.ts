import * as THREE from 'three';
import { ADDITION, Brush, Evaluator } from 'three-bvh-csg';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function evaluateUnion(
  geometries: Array<{ geometry: THREE.BufferGeometry; position?: THREE.Vector3; rotationY?: number }>,
): THREE.BufferGeometry {
  const evaluator = new Evaluator();
  evaluator.useGroups = false;
  let accumulated: Brush | null = null;

  for (const item of geometries) {
    const brush = new Brush(item.geometry.clone(), new THREE.MeshStandardMaterial());
    if (item.position) brush.position.copy(item.position);
    if (item.rotationY !== undefined) brush.rotation.y = item.rotationY;
    brush.updateMatrixWorld(true);

    if (!accumulated) {
      accumulated = brush;
      continue;
    }

    const next: Brush = evaluator.evaluate(accumulated, brush, ADDITION);
    accumulated.geometry.dispose();
    (accumulated.material as THREE.Material).dispose();
    brush.geometry.dispose();
    (brush.material as THREE.Material).dispose();
    accumulated = next;
  }

  assert(accumulated, 'Union evaluator returned no brush.');
  accumulated.geometry.computeVertexNormals();
  accumulated.geometry.computeBoundingBox();
  accumulated.geometry.computeBoundingSphere();
  const positions = accumulated.geometry.getAttribute('position');
  assert(positions && positions.count > 0, 'Union geometry must contain vertices.');
  for (let i = 0; i < positions.count; i++) {
    assert(
      Number.isFinite(positions.getX(i)) &&
      Number.isFinite(positions.getY(i)) &&
      Number.isFinite(positions.getZ(i)),
      'Union geometry must not contain NaN or infinite vertices.',
    );
  }

  const geometry = accumulated.geometry;
  (accumulated.material as THREE.Material).dispose();
  return geometry;
}

function boundsOf(geometry: THREE.BufferGeometry): THREE.Box3 {
  geometry.computeBoundingBox();
  assert(geometry.boundingBox, 'Union must produce a bounding box.');
  return geometry.boundingBox;
}

function testOverlappingBoxes() {
  const result = evaluateUnion([
    { geometry: new THREE.BoxGeometry(2, 2, 2) },
    { geometry: new THREE.BoxGeometry(2, 2, 2), position: new THREE.Vector3(1, 0, 0) },
  ]);
  const bounds = boundsOf(result);
  assert(bounds.max.x - bounds.min.x > 2.9, 'Overlapping boxes must include both outer extents.');
  result.dispose();
  console.log('PASS overlapping box union');
}

function testDisjointBoxes() {
  const result = evaluateUnion([
    { geometry: new THREE.BoxGeometry(2, 2, 2), position: new THREE.Vector3(-2, 0, 0) },
    { geometry: new THREE.BoxGeometry(2, 2, 2), position: new THREE.Vector3(2, 0, 0) },
  ]);
  const bounds = boundsOf(result);
  assert(bounds.max.x - bounds.min.x > 5.9, 'Disjoint union must preserve both disconnected solids.');
  result.dispose();
  console.log('PASS disjoint box union');
}

function testBoxSphereUnion() {
  const result = evaluateUnion([
    { geometry: new THREE.BoxGeometry(2, 2, 2) },
    { geometry: new THREE.SphereGeometry(0.8, 24, 16), position: new THREE.Vector3(0.8, 0.3, 0) },
  ]);
  const bounds = boundsOf(result);
  assert(bounds.max.x > 1.5, 'Box-sphere union must include the sphere extent.');
  assert(bounds.min.x < -0.9, 'Box-sphere union must preserve the box extent.');
  result.dispose();
  console.log('PASS box-sphere union');
}

function testRotatedInput() {
  const result = evaluateUnion([
    { geometry: new THREE.BoxGeometry(2, 1, 1), rotationY: Math.PI / 4 },
    { geometry: new THREE.BoxGeometry(1, 1, 1), position: new THREE.Vector3(1.1, 0, 0) },
  ]);
  const bounds = boundsOf(result);
  assert(bounds.max.x - bounds.min.x > 2.3, 'Rotated input must contribute its transformed bounds.');
  result.dispose();
  console.log('PASS rotated input union');
}

testOverlappingBoxes();
testDisjointBoxes();
testBoxSphereUnion();
testRotatedInput();
console.log('PASS: 4 Boolean Union regression cases completed.');
