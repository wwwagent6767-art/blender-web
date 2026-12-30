import assert from 'node:assert/strict';
import {
  cosineSimilarity,
  contextSimilarity,
  encodeRiggingContext,
  encodeRiggingExample,
  MLMaster,
  RIGGING_ACTIONS,
} from '../src/ml/MLMaster';

const neutral = encodeRiggingExample('create-humanoid-rig', {});
assert.equal(neutral.length, RIGGING_ACTIONS.length + 9, 'Feature vector should contain action and nine context features');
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
assert.deepEqual(detailed.slice(RIGGING_ACTIONS.length), [1, 0.25, 1, 1, 1, 0.5, 0.25, 1, Math.log(2) / 2], 'Context features should be normalized and include aspect mismatch magnitude');
assert.equal(cosineSimilarity([1, 0], [1, 0]), 1, 'Identical vectors should have cosine similarity one');
assert.equal(cosineSimilarity([1, 0], [0, 1]), 0, 'Orthogonal vectors should have cosine similarity zero');
assert(contextSimilarity({ boneCount: 20 }, { boneCount: 20 }) > contextSimilarity({ boneCount: 20 }, { boneCount: 180 }), 'Matching contexts should score higher than distant contexts');

assert(RIGGING_ACTIONS.includes('default-rigging-system'), 'Default rigging should be a feedback action');
assert(RIGGING_ACTIONS.includes('default-machine-system'), 'Default machine should be a feedback action');
const assistant = new MLMaster();
assert.equal((await assistant.getSuggestions({}, 20)).length, RIGGING_ACTIONS.length, 'All actions should be available as starter suggestions');
assert.equal((await assistant.train()).trained, false, 'Training compatibility method should not claim work without feedback');
console.log('PASS Clarity-inspired deterministic adaptive rigging');
