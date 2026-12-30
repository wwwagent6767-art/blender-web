import assert from 'node:assert/strict';
import { encodeRiggingExample, RIGGING_ACTIONS } from '../src/ml/MLMaster';

const neutral = encodeRiggingExample('create-humanoid-rig', {});
assert.equal(neutral.length, RIGGING_ACTIONS.length + 8, 'Feature vector should contain action and context features');
assert.equal(neutral[0], 1, 'First action should use the first one-hot slot');
assert.equal(neutral.slice(1, RIGGING_ACTIONS.length).every((value) => value === 0), true, 'Other action slots should be zero');
assert.equal(neutral.slice(RIGGING_ACTIONS.length).every((value) => value === 0), true, 'Missing context should normalize to zero');

const detailed = encodeRiggingExample('mirror-rig', {
  boneCount: 400,
  jointCount: 50,
  meshComplexity: 250000,
  isMirrored: true,
  hasExistingRig: true,
  referenceAspectRatio: 2,
  rigAspectRatio: 1,
  shapeMismatch: true,
});
assert.equal(detailed[4], 1, 'Mirror action should map to its correct one-hot slot');
assert.deepEqual(detailed.slice(RIGGING_ACTIONS.length), [1, 0.25, 1, 1, 1, 0.5, 0.25, 1], 'Context features should be normalized and clamped');

assert(RIGGING_ACTIONS.includes('default-rigging-system'), 'The default rigging system should be a learnable feedback action');
assert(RIGGING_ACTIONS.includes('default-machine-system'), 'The default machine system should be a learnable feedback action');
console.log('PASS adaptive rigging feature encoding');
