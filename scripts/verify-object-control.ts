import * as THREE from 'three';
import {
  ApplyTransformCommand,
  BatchCommand,
  CreateObjectsCommand,
  DeleteObjectsCommand,
  HistoryManager,
  PropertyCommand,
  TransformCommand,
} from '../src/editor/history';
import {
  applyObjectTransform,
  captureTransform,
  cloneMeshDeep,
  disposeClipboardItem,
  getObjectDimensions,
  instantiateFromClipboard,
  mirrorObjectAlongAxis,
  resetObjectTransform,
  serializeToClipboard,
} from '../src/editor/objectOps';
import {
  deselectAll,
  invertSelection,
  selectAll,
  selectInBox,
  selectInCircle,
  selectSingle,
  toggleSelection,
} from '../src/editor/selection';
import {
  applyPivotRotation,
  applyPivotScale,
  computePivotPosition,
  DEFAULT_SNAP_SETTINGS,
  enforceAxisLockVector,
  isolateAxisLock,
  snapPosition,
  snapRotationRad,
  snapScale,
  toggleAxisLock,
} from '../src/editor/snapping';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function approx(a: number, b: number, eps = 1e-4, label = ''): void {
  assert(
    Math.abs(a - b) <= eps,
    `${label ? label + ': ' : ''}expected ${b}, got ${a} (eps=${eps})`,
  );
}

function makeTestMesh(name: string, x = 0, y = 0, z = 0, color = '#6587ff'): THREE.Mesh {
  const geo = new THREE.BoxGeometry(2, 2, 2);
  const mat = new THREE.MeshStandardMaterial({ color });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.position.set(x, y, z);
  mesh.updateMatrixWorld(true);
  return mesh;
}

// --- Selection tests ---
function testSelectionOperations() {
  const a = makeTestMesh('A', -3, 0, 0);
  const b = makeTestMesh('B', 0, 0, 0);
  const c = makeTestMesh('C', 3, 0, 0);
  const hidden = makeTestMesh('Hidden', 0, 0, 0);
  hidden.visible = false;
  const all = [a, b, c, hidden];

  let sel = selectSingle(a);
  assert(sel.items.length === 1 && sel.active === a, 'Single select failed');

  sel = toggleSelection(sel, c);
  assert(sel.items.length === 2 && sel.active === c, 'Shift+Click add failed');

  sel = toggleSelection(sel, c);
  assert(sel.items.length === 1 && sel.active === a, 'Shift+Click remove failed');

  sel = selectAll(all, a, true);
  assert(sel.items.length === 3 && !sel.items.includes(hidden), 'Select All must skip hidden objects');

  sel = invertSelection(all, selectSingle(b), true);
  assert(sel.items.length === 2 && sel.items.includes(a) && sel.items.includes(c), 'Invert selection failed');

  sel = deselectAll();
  assert(sel.items.length === 0 && sel.active === null, 'Deselect All failed');

  console.log('PASS selection state operations');
}

function testBoxAndCircleSelection() {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 12);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  const left = makeTestMesh('Left', -4, 0, 0);
  const center = makeTestMesh('Center', 0, 0, 0);
  const right = makeTestMesh('Right', 4, 0, 0);
  const objects = [left, center, right];

  // Center of 800x600 viewport is (400, 300)
  const boxHits = selectInBox(objects, camera, 800, 600, { x1: 300, y1: 200, x2: 500, y2: 400 });
  assert(boxHits.includes(center) && !boxHits.includes(left) && !boxHits.includes(right), 'Box selection must pick center object only');

  const wideBox = selectInBox(objects, camera, 800, 600, { x1: 0, y1: 0, x2: 800, y2: 600 });
  assert(wideBox.length === 3, 'Full viewport box selection must pick all visible objects');

  const circleHits = selectInCircle(objects, camera, 800, 600, 400, 300, 80);
  assert(circleHits.length === 1 && circleHits[0] === center, 'Circle selection must pick center object only');

  const missCircle = selectInCircle(objects, camera, 800, 600, 400, 40, 20);
  assert(missCircle.length === 0, 'Circle selection far from objects must return empty');

  // Selection must include large objects whose bounds intersect the marquee even when
  // their centre lies outside it, and must ignore descendants of hidden parents.
  const large = makeTestMesh('Large', 0, 0, 0);
  large.scale.set(5, 1, 1);
  const hiddenParent = new THREE.Group();
  hiddenParent.visible = false;
  const hiddenChild = makeTestMesh('Hidden child', 0, 0, 0);
  hiddenParent.add(hiddenChild);
  const boundsHits = selectInBox([large], camera, 800, 600, { x1: 475, y1: 250, x2: 495, y2: 350 });
  assert(boundsHits.includes(large), 'Box selection must detect projected bounds crossing marquee');
  const circleBoundsHits = selectInCircle([large], camera, 800, 600, 485, 300, 12);
  assert(circleBoundsHits.includes(large), 'Circle selection must detect projected bounds crossing brush');
  assert(selectAll([hiddenChild]).items.length === 0, 'Select All must ignore children of hidden parents');
  assert(invertSelection([hiddenChild], deselectAll()).items.length === 0, 'Invert selection must ignore children of hidden parents');
  assert(selectInBox([hiddenChild], camera, 800, 600, { x1: 0, y1: 0, x2: 800, y2: 600 }).length === 0,
    'Box selection must ignore children of hidden parents');
  assert(selectInCircle([hiddenChild], camera, 800, 600, 400, 300, 400).length === 0,
    'Circle selection must ignore children of hidden parents');
  assert(selectInCircle([center], camera, 800, 600, 400, 300, -1).length === 0,
    'Circle selection must reject negative radius');

  console.log('PASS box and circle viewport selection');
}

// --- Snapping, axis lock, and pivot tests ---
function testSnappingAndAxisLock() {
  const snap = { ...DEFAULT_SNAP_SETTINGS, enabled: true, gridSnap: true, gridSize: 0.5, angleSnap: true, angleStepDeg: 15, incrementSnap: true, moveIncrement: 0.25, scaleIncrement: 0.1 };

  const snappedPos = snapPosition(new THREE.Vector3(1.23, 0.74, -0.31), snap);
  approx(snappedPos.x, 1.0, 1e-4, 'grid snap x');
  approx(snappedPos.y, 0.5, 1e-4, 'grid snap y');
  approx(snappedPos.z, -0.5, 1e-4, 'grid snap z');

  const lockedPos = snapPosition(
    new THREE.Vector3(1.9, 1.9, 1.9),
    snap,
    { x: true, y: false, z: true },
    new THREE.Vector3(0, 0.42, 0),
  );
  approx(lockedPos.x, 2.0, 1e-4, 'locked snap x');
  approx(lockedPos.y, 0.42, 1e-4, 'locked axis preserves origin y');

  const snappedRot = snapRotationRad(new THREE.Euler(THREE.MathUtils.degToRad(19), 0, 0), snap);
  approx(THREE.MathUtils.radToDeg(snappedRot.x), 15, 1e-3, 'angle snap 15deg');

  const snappedScl = snapScale(new THREE.Vector3(1.24, 0.001, -0.52), snap);
  approx(snappedScl.x, 1.2, 1e-4, 'scale snap x');
  approx(snappedScl.y, 0.01, 1e-4, 'scale min clamp');
  approx(snappedScl.z, -0.5, 1e-4, 'scale snap negative z');

  const enforced = enforceAxisLockVector(new THREE.Vector3(5, 6, 7), new THREE.Vector3(1, 2, 3), { x: false, y: true, z: false });
  assert(enforced.x === 1 && enforced.y === 6 && enforced.z === 3, 'Axis lock vector enforcement failed');

  let lock = toggleAxisLock({ x: true, y: true, z: true }, 'y');
  assert(lock.x && !lock.y && lock.z, 'toggleAxisLock should disable y');
  lock = isolateAxisLock('z');
  assert(!lock.x && !lock.y && lock.z, 'isolateAxisLock should isolate z');
  lock = toggleAxisLock(lock, 'z');
  assert(!lock.x && !lock.y && lock.z, 'Cannot lock all three axes simultaneously');

  console.log('PASS snapping and axis locking');
}

function testPivotModes() {
  const a = makeTestMesh('A', -2, 0, 0);
  const b = makeTestMesh('B', 2, 0, 0);
  const cursor = new THREE.Vector3(0, 0, 5);

  const median = computePivotPosition([a, b], 'median', cursor, a);
  approx(median.x, 0, 1e-4, 'median x');
  approx(median.z, 0, 1e-4, 'median z');

  const individual = computePivotPosition([a, b], 'individual', cursor, a);
  approx(individual.x, -2, 1e-4, 'individual pivot uses active');

  const curPivot = computePivotPosition([a, b], 'cursor', cursor, a);
  approx(curPivot.z, 5, 1e-4, 'cursor pivot uses 3D cursor');

  const deltaQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  applyPivotRotation(a, a.position.clone(), a.quaternion.clone(), deltaQuat, median, 'median');
  approx(a.position.x, 0, 1e-4, 'median rotate x');
  approx(a.position.z, 2, 1e-4, 'median rotate z');

  const c = makeTestMesh('C', 2, 0, 0);
  applyPivotRotation(c, c.position.clone(), c.quaternion.clone(), deltaQuat, c.position.clone(), 'individual');
  approx(c.position.x, 2, 1e-4, 'individual rotate keeps origin');

  const d = makeTestMesh('D', 2, 0, 0);
  applyPivotScale(d, d.position.clone(), d.scale.clone(), new THREE.Vector3(2, 2, 2), new THREE.Vector3(0, 0, 0), 'median');
  approx(d.position.x, 4, 1e-4, 'median scale expands offset from pivot');
  approx(d.scale.x, 2, 1e-4, 'median scale updates object scale');

  console.log('PASS pivot modes (median, individual, 3D cursor)');
}

// --- Duplication, Clipboard, Mirror, Reset, Apply tests ---
function testDuplicationAndClipboard() {
  const original = makeTestMesh('Original', 1, 2, 3, '#ff0000');
  original.userData.locked = true;
  original.userData.customTag = 'hero';

  const dup = cloneMeshDeep(original, { offset: new THREE.Vector3(2, 0, 0) });
  assert(dup !== original, 'Duplicate must be a new mesh instance');
  assert(dup.geometry !== original.geometry, 'Duplicate must clone geometry');
  assert(dup.material !== original.material, 'Duplicate must clone material');
  assert(dup.userData.locked === false, 'Duplicate must start unlocked');
  assert(dup.userData.customTag === 'hero', 'Duplicate must preserve safe metadata');
  approx(dup.position.x, 3, 1e-4, 'duplicate offset x');

  // Mutating duplicate must NOT affect original
  (dup.material as THREE.MeshStandardMaterial).color.set('#00ff00');
  const posAttr = dup.geometry.getAttribute('position');
  posAttr.setX(0, posAttr.getX(0) + 10);
  posAttr.needsUpdate = true;
  assert(
    '#' + (original.material as THREE.MeshStandardMaterial).color.getHexString() === '#ff0000',
    'Original material must remain untouched after editing duplicate',
  );
  assert(
    original.geometry.getAttribute('position').getX(0) !== posAttr.getX(0),
    'Original geometry must remain untouched after editing duplicate',
  );

  // Copy & Paste independence
  const clip = serializeToClipboard(original);
  const pasted = instantiateFromClipboard(clip, new THREE.Vector3(0, 0, 1));
  approx(pasted.position.z, 4, 1e-4, 'pasted offset z');
  assert(pasted.material !== original.material && pasted.geometry !== original.geometry, 'Pasted object must be independent');
  disposeClipboardItem(clip);

  console.log('PASS deep duplication and clipboard isolation');
}

function testMirrorResetAndApply() {
  const mesh = makeTestMesh('Box', 2, 1, 0);
  mirrorObjectAlongAxis(mesh, 'x', new THREE.Vector3(0, 0, 0));
  approx(mesh.position.x, -2, 1e-4, 'mirror x position');
  approx(mesh.scale.x, -1, 1e-4, 'mirror x scale');

  mesh.scale.set(2, 3, 1.5);
  mesh.rotation.set(0, Math.PI / 4, 0);
  mesh.position.set(1, 2, 3);
  const dimsBefore = getObjectDimensions(mesh);
  approx(dimsBefore.length, 4, 1e-3, 'dimensions x before apply');
  approx(dimsBefore.height, 6, 1e-3, 'dimensions y before apply');

  const { previousGeometry, previousTransform } = applyObjectTransform(mesh, 'scale');
  approx(mesh.scale.x, 1, 1e-4, 'scale reset to 1 after apply');
  approx(mesh.scale.y, 1, 1e-4, 'scale y reset to 1 after apply');
  const dimsAfter = getObjectDimensions(mesh);
  approx(dimsAfter.length, 4, 1e-3, 'dimensions preserved after apply scale');
  approx(dimsAfter.height, 6, 1e-3, 'height preserved after apply scale');
  previousGeometry.dispose();
  assert(previousTransform.scale[0] === 2, 'previousTransform recorded');

  resetObjectTransform(mesh);
  approx(mesh.position.x, 0, 1e-4, 'reset pos x');
  approx(mesh.rotation.y, 0, 1e-4, 'reset rot y');
  approx(mesh.scale.z, 1, 1e-4, 'reset scale z');

  console.log('PASS mirror, reset transform, and apply transform');
}

// --- HistoryManager tests ---
function testHistoryManager() {
  const history = new HistoryManager(5);
  const scene: THREE.Mesh[] = [];
  const addFn = (ms: THREE.Mesh[]) => ms.forEach((m) => { if (!scene.includes(m)) scene.push(m); });
  const removeFn = (ms: THREE.Mesh[]) => {
    const set = new Set(ms);
    for (let i = scene.length - 1; i >= 0; i--) if (set.has(scene[i])) scene.splice(i, 1);
  };

  const mesh = makeTestMesh('Cube', 0, 0, 0);
  const originalUuid = mesh.uuid;
  history.execute(new CreateObjectsCommand('Create Cube', [mesh], addFn, removeFn, false));
  assert(scene.length === 1 && scene[0] === mesh, 'Create command must add object');

  // Transform command
  const beforeT = captureTransform(mesh);
  mesh.position.set(5, 2, -1);
  const afterT = captureTransform(mesh);
  history.push(new TransformCommand('Move Cube', [{ object: mesh, before: beforeT, after: afterT }]));

  // Property command
  history.execute(new PropertyCommand('Rename', 'Cube', 'HeroCube', (name) => { mesh.name = name; }));
  assert(mesh.name === 'HeroCube', 'PropertyCommand execute failed');

  // Undo rename -> Move -> Create
  history.undo();
  assert(String(mesh.name) === 'Cube', 'Undo rename failed');
  history.undo();
  approx(mesh.position.x, 0, 1e-4, 'Undo move failed');
  history.undo();
  assert(Number(scene.length) === 0, 'Undo create failed');

  // Redo create -> preserves object identity!
  history.redo();
  assert(Number(scene.length) === 1 && scene[0].uuid === originalUuid, 'Redo create must preserve object UUID/identity');

  // Delete command + undo restores same object identity
  history.execute(new DeleteObjectsCommand('Delete Cube', [mesh], addFn, removeFn));
  assert(Number(scene.length) === 0, 'Delete command must remove object');
  assert(!history.getStatus().canRedo, 'Executing new command must clear redo stack');
  history.undo();
  assert(Number(scene.length) === 1 && scene[0].uuid === originalUuid, 'Undo delete must restore object identity');

  // ApplyTransformCommand undo/redo
  mesh.scale.set(2, 1, 1);
  const { previousGeometry, previousTransform } = applyObjectTransform(mesh, 'scale');
  history.push(new ApplyTransformCommand('Apply Scale', mesh, previousGeometry, previousTransform));
  approx(mesh.scale.x, 1, 1e-4, 'Apply scale set scale.x to 1');
  history.undo();
  approx(mesh.scale.x, 2, 1e-4, 'Undo ApplyTransform restores scale');
  history.redo();
  approx(mesh.scale.x, 1, 1e-4, 'Redo ApplyTransform re-bakes scale');

  // BatchCommand + maxEntries trimming
  const batch = new BatchCommand('Batch move+rename', [
    new PropertyCommand('Rename', 'Cube', 'Batched', (v) => { mesh.name = v; }),
    new PropertyCommand('Flag', false, true, (v) => { mesh.userData.flagged = v; }),
  ]);
  history.execute(batch);
  assert(String(mesh.name) === 'Batched' && Boolean(mesh.userData.flagged) === true, 'Batch execute failed');
  history.undo();
  assert(String(mesh.name) === 'Cube' && Boolean(mesh.userData.flagged) === false, 'Batch undo failed');

  // Failed batch execution must roll back earlier commands.
  const rollbackMesh = makeTestMesh('Rollback', 0, 0, 0);
  const rollbackBatch = new BatchCommand('Failing batch', [
    new PropertyCommand('Set name', 'Rollback', 'Changed', (v) => { rollbackMesh.name = v; }),
    {
      label: 'Intentional failure',
      execute: () => { throw new Error('expected test failure'); },
      undo: () => {},
    },
  ]);
  let batchFailed = false;
  try { rollbackBatch.execute(); } catch { batchFailed = true; }
  assert(batchFailed && rollbackMesh.name === 'Rollback', 'Failed batch must roll back completed commands');

  // Trim test (maxEntries = 5)
  for (let i = 0; i < 8; i++) {
    history.execute(new PropertyCommand(`Op ${i}`, i, i + 1, () => {}));
  }
  assert(history.getStatus().undoCount <= 5, 'HistoryManager must trim stack to maxEntries');

  console.log('PASS command-based history undo/redo');
}

testSelectionOperations();
testBoxAndCircleSelection();
testSnappingAndAxisLock();
testPivotModes();
testDuplicationAndClipboard();
testMirrorResetAndApply();
testHistoryManager();
console.log('PASS: All Object Control System (Part 1) regression tests completed.');
