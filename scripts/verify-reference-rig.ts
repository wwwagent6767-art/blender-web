import {
  createDetailedReferenceRig,
  getCenteredReferenceCrop,
  SurfaceRigApplier,
  type ReferenceImageAnalysis,
} from '../src/editor/referenceRig';
import type { SurfaceHitRecord } from '../src/editor/surfaceTracker';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function approx(actual: number, expected: number, message: string) {
  assert(Math.abs(actual - expected) < 1e-6, `${message}: expected ${expected}, got ${actual}`);
}

const bounds = { x: 0.1, y: 0.05, width: 0.8, height: 0.9 };
const referenceRig = createDetailedReferenceRig('portrait', 'partial', bounds);
assert(referenceRig.nodes.length >= 75, 'Reference rig should contain a detailed structural node network');
assert(referenceRig.nodes.some(node => node.id === 'landmark-left-mid'), 'Reference rig should include named landmarks');

const hit: SurfaceHitRecord = {
  objectId: 'mesh-1', objectName: 'Test Mesh', faceIndex: 12, side: 'front',
  localPosition: [0, 0, 1], worldPosition: [0, 0, 1],
  localNormal: [0, 0, 1], worldNormal: [0, 0, 1], uv: [0.5, 0.5],
  region: { u: 0.5, v: 0.5, w: 1 }, timestamp: 123,
};
const applier = new SurfaceRigApplier();
const surfaceRig = applier.create(hit);
assert(surfaceRig.nodes.length === 25, 'Surface rig should create a 5x5 structural grid');
const meshPlan: ReferenceImageAnalysis['mesh'] = {
  imageAspect: 2, normalizedBounds: bounds,
  uvRange: { u0: 0, v0: 0, u1: 1, v1: 1 },
  strategy: 'surface-patch', safeToAutoApply: false,
};
const originalReferenceNodes = JSON.stringify(referenceRig.nodes);
const result = applier.fit(referenceRig, meshPlan, surfaceRig);
assert(result.surfaceRig.fit.fittedToReferenceRigId === referenceRig.id, 'Surface rig should record the reference rig used for fitting');
approx(result.scale.u, 1, 'Landscape fit width');
approx(result.scale.v, 0.5625, 'Landscape fit height');
approx(result.surfaceRig.bounds.u0, 0, 'Fitted surface left bound');
approx(result.surfaceRig.bounds.v0, 0.21875, 'Fitted surface top bound');
assert(JSON.stringify(referenceRig.nodes) === originalReferenceNodes, 'Reference rig must remain unchanged during fitting');
assert(surfaceRig.bounds.u1 - surfaceRig.bounds.u0 === 1, 'Original surface rig should remain unchanged');

const mismatch = applier.fit(referenceRig, meshPlan, surfaceRig, 1);
assert(mismatch.shapeMismatch, 'A reference aspect that differs from the rig should be rejected as a shape change');
assert(mismatch.decision === 'shape-mismatch-fitted', 'Shape mismatch should use the safe crop-fit path');
approx(mismatch.surfaceBounds.width / mismatch.surfaceBounds.height, 1, 'Rig aspect should be preserved');
const crop = getCenteredReferenceCrop(2, 1);
approx(crop.u0, 0.25, 'Wide reference crop left edge');
approx(crop.u1, 0.75, 'Wide reference crop right edge');
approx(crop.v0, 0, 'Wide reference crop top edge');
approx(crop.v1, 1, 'Wide reference crop bottom edge');

console.log('PASS detailed reference rig and adaptive surface rig fitting');
