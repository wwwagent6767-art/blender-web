import * as THREE from 'three';
import { alignObjects, centerObjects, distributeObjects } from '../src/editor/alignment';
import { joinObjects, mergeVerticesByDistance, performBooleanOperation, separateLooseParts } from '../src/editor/booleanOps';
import { addConstraint, evaluateConstraints, removeConstraint, toggleConstraint, updateConstraint } from '../src/editor/constraints';
import {
  addMembersToCollection,
  createCollection,
  createGroupForObjects,
  reassignChildrenBeforeDelete,
  removeMembersFromCollection,
  reorderObjectInList,
  setParentKeepWorld,
  sortObjectsAsHierarchyTree,
  ungroupObjects,
  unparentKeepWorld,
} from '../src/editor/hierarchy';
import {
  addModifier,
  applyModifier,
  getModifiers,
  moveModifier,
  removeModifier,
  toggleModifier,
  updateModifierParams,
} from '../src/editor/modifiers';
import { setOriginToCenterOfMass, setOriginToCursor, setOriginToGeometry } from '../src/editor/originOps';
import { computePivotPosition } from '../src/editor/snapping';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function approx(a: number, b: number, eps = 1e-3, label = ''): void {
  assert(
    Math.abs(a - b) <= eps,
    `${label ? label + ': ' : ''}expected ${b}, got ${a} (eps=${eps})`,
  );
}

function makeBox(name: string, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, color = '#6587ff'): THREE.Mesh {
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  const mat = new THREE.MeshStandardMaterial({ color });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}

// --- 1. Hierarchy & Collections ---
function testHierarchyAndCollections() {
  const scene = new THREE.Scene();
  const parent = makeBox('Parent', 2, 0, 0);
  const child = makeBox('Child', 5, 1, 0);
  scene.add(parent, child);

  assert(setParentKeepWorld(child, parent), 'setParentKeepWorld should succeed');
  assert(!setParentKeepWorld(parent, child), 'Cycle must be prevented');
  const childWorldBefore = child.getWorldPosition(new THREE.Vector3());
  approx(childWorldBefore.x, 5, 1e-3, 'child world x preserved after parenting');
  approx(childWorldBefore.y, 1, 1e-3, 'child world y preserved after parenting');

  // Transform inheritance: move parent +3 in X -> child follows
  parent.position.x += 3;
  parent.updateMatrixWorld(true);
  approx(child.getWorldPosition(new THREE.Vector3()).x, 8, 1e-3, 'child inherits parent translation');

  // Tree sort
  const tree = sortObjectsAsHierarchyTree([child, parent]);
  assert(tree[0].mesh === parent && tree[0].depth === 0, 'parent must come first at depth 0');
  assert(tree[1].mesh === child && tree[1].depth === 1, 'child must follow at depth 1');

  // Safe delete reassignment preserves child world pos
  const detached = reassignChildrenBeforeDelete(parent, [parent, child], scene);
  assert(detached.length === 1 && detached[0] === child, 'child must be detached on parent delete');
  approx(child.getWorldPosition(new THREE.Vector3()).x, 8, 1e-3, 'detached child keeps world position');

  // Unparent check
  setParentKeepWorld(child, parent);
  assert(unparentKeepWorld(child, scene), 'unparentKeepWorld should succeed');
  assert(child.parent === scene, 'child must return to scene');

  // Group / Ungroup
  const a = makeBox('A', 0, 0, 0);
  const b = makeBox('B', 4, 0, 0);
  scene.add(a, b);
  const { group } = createGroupForObjects([a, b], scene, 'MyGroup');
  approx(group.position.x, 2, 1e-3, 'group positioned at median center');
  approx(a.getWorldPosition(new THREE.Vector3()).x, 0, 1e-3, 'member A keeps world pos');
  group.position.y += 5;
  group.updateMatrixWorld(true);
  approx(b.getWorldPosition(new THREE.Vector3()).y, 5, 1e-3, 'member B inherits group transform');
  const released = ungroupObjects(group, [group, a, b], scene);
  assert(released.length === 2, 'ungroup must release 2 members');
  approx(b.getWorldPosition(new THREE.Vector3()).y, 5, 1e-3, 'released member keeps world transform');

  // Reorder
  const list = reorderObjectInList([parent, a, b], b, -1);
  assert(list[1] === b && list[2] === a, 'reorder up failed');

  // Collections
  let cols = [createCollection('Props')];
  cols = addMembersToCollection(cols, cols[0].id, [a.uuid, b.uuid]);
  assert(cols[0].memberIds.length === 2, 'addMembersToCollection failed');
  cols = removeMembersFromCollection(cols, cols[0].id, [a.uuid]);
  assert(cols[0].memberIds.length === 1 && cols[0].memberIds[0] === b.uuid, 'removeMembersFromCollection failed');

  console.log('PASS hierarchy, grouping, reordering, and collections');
}

// --- 2. Booleans, Join, Separate, Merge by Distance ---
function testBooleansAndCombine() {
  const a = makeBox('A', 0, 0, 0, 2, 2, 2, '#ff0000');
  const b = makeBox('B', 1, 0, 0, 2, 2, 2, '#00ff00');

  const union = performBooleanOperation([a, b], 'union');
  union.mesh.geometry.computeBoundingBox();
  const uSize = union.mesh.geometry.boundingBox!.getSize(new THREE.Vector3());
  assert(uSize.x > 2.9, 'Boolean Union width should cover both boxes');

  const diff = performBooleanOperation([a, b], 'difference');
  diff.mesh.geometry.computeBoundingBox();
  const dBox = diff.mesh.geometry.boundingBox!;
  assert(dBox.max.x < 0.05 && dBox.min.x < -0.9, 'Boolean Difference should subtract right half of A');

  const inter = performBooleanOperation([a, b], 'intersect');
  inter.mesh.geometry.computeBoundingBox();
  const iSize = inter.mesh.geometry.boundingBox!.getSize(new THREE.Vector3());
  assert(iSize.x > 0.9 && iSize.x < 1.1, 'Boolean Intersect should produce overlap region (~1 wide)');

  // Join preserves multiple materials & creates separable loose parts
  const c = makeBox('C', -4, 0, 0, 1, 1, 1, '#ff5500');
  const d = makeBox('D', 4, 0, 0, 1, 1, 1, '#00aaff');
  const joined = joinObjects([c, d]);
  assert(Array.isArray(joined.material) && joined.material.length === 2, 'Join must preserve both materials');

  const separated = separateLooseParts(joined);
  assert(separated.length === 2, 'Separate must split joined disjoint boxes into 2 loose parts');

  // Merge by Distance welds duplicate vertices
  const box = makeBox('WeldMe', 0, 0, 0, 2, 2, 2);
  const nonIdx = box.geometry.toNonIndexed();
  box.geometry.dispose();
  box.geometry = nonIdx;
  const { beforeCount, afterCount, removedCount } = mergeVerticesByDistance(box, 0.01);
  assert(removedCount > 0 && afterCount < beforeCount, 'Merge by Distance must weld duplicate vertices');

  console.log('PASS boolean (union/difference/intersect), join, separate, and merge by distance');
}

// --- 3. Alignment & Distribution ---
function testAlignmentAndDistribution() {
  const a = makeBox('A', -5, 1, 0, 2, 2, 2);
  const b = makeBox('B', 0, 3, 0, 4, 4, 2);
  const c = makeBox('C', 6, 0, 0, 2, 2, 2);

  // Align Left (min X) to active object B (B min.x = -2)
  alignObjects([a, b, c], 'x', 'min', b);
  const aBox = new THREE.Box3().setFromObject(a);
  const bBox = new THREE.Box3().setFromObject(b);
  approx(aBox.min.x, bBox.min.x, 1e-3, 'align left to active');

  // Align Top (max Y) to combined bounds (B max.y = 5)
  alignObjects([a, b, c], 'y', 'max', null);
  approx(new THREE.Box3().setFromObject(c).max.y, 5, 1e-3, 'align top to bounds');

  // Distribute Equal Spacing on X
  a.position.x = 0; // box [-1, 1] width 2
  b.position.x = 2; // box [0, 4] width 4 (overlapping before distribute!)
  c.position.x = 10; // box [9, 11] width 2
  distributeObjects([a, b, c], 'x', 'equalSpacing');
  const ab = new THREE.Box3().setFromObject(a);
  const bb = new THREE.Box3().setFromObject(b);
  const cb = new THREE.Box3().setFromObject(c);
  const gap1 = bb.min.x - ab.max.x;
  const gap2 = cb.min.x - bb.max.x;
  approx(gap1, gap2, 1e-3, 'equal spacing gaps must match');

  // Center objects at origin
  centerObjects([a, b, c], { x: true, y: false, z: true }, new THREE.Vector3(0, 0, 0));
  const combined = new THREE.Box3();
  [a, b, c].forEach((m) => combined.union(new THREE.Box3().setFromObject(m)));
  approx(combined.getCenter(new THREE.Vector3()).x, 0, 1e-3, 'center objects x');

  console.log('PASS alignment, centering, and equal-spacing distribution');
}

// --- 4. Origin & Custom Pivot ---
function testOriginAndCustomPivot() {
  const mesh = makeBox('Off', 0, 0, 0, 2, 2, 2);
  mesh.geometry.translate(3, 0, 0); // visible box is at [2, 4] on X
  mesh.updateMatrixWorld(true);
  const worldBefore = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());

  setOriginToGeometry(mesh);
  const worldAfterGeom = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  approx(worldAfterGeom.x, worldBefore.x, 1e-3, 'Origin to Geometry keeps visible world box X');
  approx(mesh.position.x, 3, 1e-3, 'Origin moved to geometry center');

  const cursor = new THREE.Vector3(10, 5, -2);
  setOriginToCursor(mesh, cursor);
  const worldAfterCursor = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  approx(worldAfterCursor.x, worldBefore.x, 1e-3, 'Origin to Cursor keeps visible world box X');
  approx(mesh.position.x, 10, 1e-3, 'Origin moved to cursor X');

  setOriginToCenterOfMass(mesh);
  const worldAfterCoM = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  approx(worldAfterCoM.x, worldBefore.x, 1e-3, 'Origin to CoM keeps visible world box X');
  approx(mesh.position.x, 3, 1e-2, 'CoM returns to box center X');

  const customPivot = new THREE.Vector3(7, 8, 9);
  const pv = computePivotPosition([mesh], 'custom', cursor, mesh, customPivot);
  approx(pv.x, 7, 1e-4, 'custom pivot x');
  approx(pv.y, 8, 1e-4, 'custom pivot y');
  approx(pv.z, 9, 1e-4, 'custom pivot z');

  console.log('PASS origin management (geometry, CoM, cursor) and custom pivot');
}

// --- 5. Non-destructive Modifier Stack ---
function testModifierStack() {
  const mesh = makeBox('ModBox', 0, 0, 0, 1, 1, 1);
  const baseCount = mesh.geometry.getAttribute('position').count;

  const arrayMod = addModifier(mesh, 'array');
  const afterArrayCount = mesh.geometry.getAttribute('position').count;
  assert(afterArrayCount > baseCount * 2, 'Array modifier must duplicate geometry');

  const subMod = addModifier(mesh, 'subdivision');
  const afterSubCount = mesh.geometry.getAttribute('position').count;
  assert(afterSubCount > afterArrayCount, 'Subdivision modifier must increase vertex count');

  // Toggle off subdivision -> restores array-only geometry count
  toggleModifier(mesh, subMod.id);
  assert(mesh.geometry.getAttribute('position').count === afterArrayCount, 'Disabling modifier must restore previous stack output');

  // Reorder modifier stack
  moveModifier(mesh, subMod.id, -1);
  assert(getModifiers(mesh)[0].id === subMod.id, 'Modifier reorder failed');

  // Update Bevel, Solidify, Mirror
  const bevelMod = addModifier(mesh, 'bevel');
  updateModifierParams(mesh, bevelMod.id, { width: 0.12, segments: 1 });
  const solidMod = addModifier(mesh, 'solidify');
  updateModifierParams(mesh, solidMod.id, { thickness: 0.2 });
  const mirrorMod = addModifier(mesh, 'mirror');
  updateModifierParams(mesh, mirrorMod.id, { axisX: true, offset: 1 });
  assert(mesh.geometry.getAttribute('position').count > afterArrayCount, 'Combined modifiers produce geometry');

  // Remove all modifiers -> restores EXACT original baseGeometry!
  removeModifier(mesh, mirrorMod.id);
  removeModifier(mesh, solidMod.id);
  removeModifier(mesh, bevelMod.id);
  removeModifier(mesh, subMod.id);
  removeModifier(mesh, arrayMod.id);
  assert(mesh.geometry.getAttribute('position').count === baseCount, 'Removing all modifiers must recover original source geometry');

  // Apply modifier permanently bakes into baseGeometry
  const permArray = addModifier(mesh, 'array');
  applyModifier(mesh, permArray.id);
  assert(getModifiers(mesh).length === 0, 'Applied modifier must be removed from stack');
  assert(mesh.geometry.getAttribute('position').count > baseCount, 'Applied modifier must bake into base geometry');

  console.log('PASS non-destructive modifier stack (bevel, solidify, subdivision, array, mirror)');
}

// --- 6. Object Constraints ---
function testConstraints() {
  const target = makeBox('Target', 5, 2, -3);
  target.rotation.set(0.5, 1.0, 0);
  target.scale.set(2, 3, 1);
  target.updateMatrixWorld(true);

  const follower = makeBox('Follower', 0, 0, 0);
  const copyLoc = addConstraint(follower, 'copyLocation');
  updateConstraint(follower, copyLoc.id, { targetId: target.uuid, influence: 1 });
  const copyRot = addConstraint(follower, 'copyRotation');
  updateConstraint(follower, copyRot.id, { targetId: target.uuid, influence: 1 });
  const copyScl = addConstraint(follower, 'copyScale');
  updateConstraint(follower, copyScl.id, { targetId: target.uuid, influence: 1 });

  assert(evaluateConstraints([target, follower]), 'evaluateConstraints should report change');
  approx(follower.position.x, 5, 1e-3, 'copyLocation x');
  approx(follower.rotation.y, 1.0, 1e-3, 'copyRotation y');
  approx(follower.scale.y, 3, 1e-3, 'copyScale y');

  // Toggle off and remove
  toggleConstraint(follower, copyLoc.id);
  removeConstraint(follower, copyRot.id);
  removeConstraint(follower, copyScl.id);

  // Limit Location
  const limLoc = addConstraint(follower, 'limitLocation');
  updateConstraint(follower, limLoc.id, { enableMaxX: true, maxX: 2 });
  evaluateConstraints([target, follower]);
  approx(follower.position.x, 2, 1e-3, 'limitLocation clamps max X');

  // Limit Rotation
  follower.rotation.y = THREE.MathUtils.degToRad(150);
  const limRot = addConstraint(follower, 'limitRotation');
  updateConstraint(follower, limRot.id, { enableMaxY: true, maxY: 45 });
  evaluateConstraints([target, follower]);
  approx(THREE.MathUtils.radToDeg(follower.rotation.y), 45, 1e-2, 'limitRotation clamps max Y deg');

  // Track To
  const tracker = makeBox('Tracker', 0, 0, 0);
  const track = addConstraint(tracker, 'trackTo');
  updateConstraint(tracker, track.id, { targetId: target.uuid, influence: 1 });
  const qBefore = tracker.quaternion.clone();
  evaluateConstraints([target, tracker]);
  assert(tracker.quaternion.angleTo(qBefore) > 0.01, 'Track To constraint must orient object toward target');

  console.log('PASS object constraints (copy loc/rot/scale, track to, limit loc/rot)');
}

testHierarchyAndCollections();
testBooleansAndCombine();
testAlignmentAndDistribution();
testOriginAndCustomPivot();
testModifierStack();
testConstraints();
console.log('PASS: All Advanced Object Management (Part 2) regression tests completed.');
