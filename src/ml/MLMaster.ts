/**
 * Clarity-inspired Adaptive Rigging Decision Engine.
 *
 * Deterministic, explainable ranking from explicit user feedback.
 * Uses cosine similarity, context-weighted nearest neighbours, and
 * Bayesian smoothing. Feedback stays in IndexedDB on this browser.
 * No neural network, remote model, CDN import, or external dependency.
 */

export const RIGGING_ACTIONS = [
  'create-humanoid-rig',
  'create-quadruped-rig',
  'add-joint',
  'adjust-bone',
  'mirror-rig',
  'apply-constraints',
  'organize-hierarchy',
  'default-rigging-system',
  'default-machine-system',
] as const;

export type RiggingAction = (typeof RIGGING_ACTIONS)[number];

export interface RiggingContext {
  boneCount?: number;
  jointCount?: number;
  meshComplexity?: number;
  isMirrored?: boolean;
  hasExistingRig?: boolean;
  referenceAspectRatio?: number;
  rigAspectRatio?: number;
  shapeMismatch?: boolean;
}

export interface RiggingFeedback {
  action: RiggingAction;
  accepted: boolean;
  context: RiggingContext;
  createdAt: number;
}

export interface RiggingSuggestion {
  action: RiggingAction;
  confidence: number;
  evidenceCount: number;
  source: 'context-similarity' | 'learned-history' | 'starter';
}

const DB_NAME = 'blender-web-adaptive-rigging';
const DB_VERSION = 2;
const STORE_NAME = 'feedback';
const MAX_FEEDBACK_RECORDS = 1500;
const ACTION_INDEX = new Map<RiggingAction, number>(
  RIGGING_ACTIONS.map((action, index) => [action, index]),
);

let memoryFeedback: RiggingFeedback[] = [];

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));

/** Clarity-style normalized feature vector for comparable rigging contexts. */
export function encodeRiggingContext(context: RiggingContext): number[] {
  const referenceAspect = clamp(context.referenceAspectRatio ?? 0, 0, 8);
  const rigAspect = clamp(context.rigAspectRatio ?? 0, 0, 8);
  const aspectDelta = referenceAspect > 0 && rigAspect > 0
    ? clamp(Math.abs(Math.log(referenceAspect / rigAspect)) / 2, 0, 1)
    : 0;
  return [
    clamp((context.boneCount ?? 0) / 200, 0, 1),
    clamp((context.jointCount ?? 0) / 200, 0, 1),
    clamp((context.meshComplexity ?? 0) / 100000, 0, 1),
    context.isMirrored ? 1 : 0,
    context.hasExistingRig ? 1 : 0,
    clamp(referenceAspect / 4, 0, 1),
    clamp(rigAspect / 4, 0, 1),
    context.shapeMismatch || aspectDelta >= 0.12 ? 1 : 0,
    aspectDelta,
  ];
}

/** Kept as a stable test/debug API: action one-hot vector + context features. */
export function encodeRiggingExample(action: RiggingAction, context: RiggingContext): number[] {
  const actionIndex = ACTION_INDEX.get(action);
  if (actionIndex === undefined) throw new Error(`Unsupported rigging action: ${action}`);
  return [
    ...RIGGING_ACTIONS.map((_, index) => index === actionIndex ? 1 : 0),
    ...encodeRiggingContext(context),
  ];
}

/** Cosine similarity, adapted from Clarity's deterministic vector scoring. */
export function cosineSimilarity(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 && normB === 0) return 1;
  if (normA === 0 || normB === 0) return 0;
  return clamp(dot / (Math.sqrt(normA) * Math.sqrt(normB)), -1, 1);
}

/** Blend cosine and normalized Euclidean distance to avoid magnitude-only matches. */
export function contextSimilarity(a: RiggingContext, b: RiggingContext): number {
  const av = encodeRiggingContext(a);
  const bv = encodeRiggingContext(b);
  const cosine = (cosineSimilarity(av, bv) + 1) / 2;
  let squaredDistance = 0;
  for (let i = 0; i < av.length; i++) squaredDistance += (av[i] - bv[i]) ** 2;
  const euclidean = 1 - Math.sqrt(squaredDistance / av.length);
  return clamp(cosine * 0.55 + euclidean * 0.45, 0, 1);
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

async function saveFeedback(record: RiggingFeedback): Promise<void> {
  memoryFeedback.push(record);
  memoryFeedback = memoryFeedback.slice(-MAX_FEEDBACK_RECORDS);
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).add(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
  db.close();
}

async function readFeedback(): Promise<RiggingFeedback[]> {
  const db = await openDatabase();
  if (!db) return [...memoryFeedback];
  const records = await new Promise<RiggingFeedback[]>((resolve) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as RiggingFeedback[]);
    request.onerror = () => resolve([...memoryFeedback]);
  });
  db.close();
  memoryFeedback = records.slice(-MAX_FEEDBACK_RECORDS);
  return [...memoryFeedback];
}

async function clearFeedback(): Promise<void> {
  memoryFeedback = [];
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
  db.close();
}

export class MLMaster {
  /** Persist only explicit Useful / Not useful feedback. */
  async recordFeedback(
    action: RiggingAction,
    accepted: boolean,
    context: RiggingContext = {},
  ): Promise<void> {
    await saveFeedback({
      action,
      accepted,
      context: { ...context },
      createdAt: Date.now(),
    });
  }

  async recordDefaultSystemFeedback(accepted: boolean, context: RiggingContext = {}): Promise<void> {
    await this.recordFeedback('default-rigging-system', accepted, context);
  }

  async getFeedbackCount(): Promise<number> {
    return (await readFeedback()).length;
  }

  async getSuggestions(context: RiggingContext = {}, limit = 3): Promise<RiggingSuggestion[]> {
    const records = await readFeedback();
    const suggestions = RIGGING_ACTIONS.map((action): RiggingSuggestion => {
      const actionRecords = records.filter((record) => record.action === action);
      const accepted = actionRecords.filter((record) => record.accepted).length;
      const total = actionRecords.length;
      if (total === 0) {
        return { action, confidence: 0.5, evidenceCount: 0, source: 'starter' };
      }

      // Global Bayesian prior prevents tiny feedback samples from dominating.
      const globalRate = (accepted + 2) / (total + 4);
      // Context-weighted nearest neighbours: the closest 12 examples matter most.
      const neighbours = actionRecords
        .map((record) => ({
          accepted: record.accepted,
          similarity: contextSimilarity(context, record.context),
        }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 12);
      let weightedAccepted = 0;
      let weightTotal = 0;
      for (const neighbour of neighbours) {
        const weight = neighbour.similarity ** 2;
        weightedAccepted += weight * (neighbour.accepted ? 1 : 0);
        weightTotal += weight;
      }
      const localRate = weightTotal > 0
        ? (weightedAccepted + 1) / (weightTotal + 2)
        : globalRate;
      const confidence = clamp(globalRate * 0.35 + localRate * 0.65, 0, 1);
      const source = neighbours.some((item) => item.similarity >= 0.65)
        ? 'context-similarity'
        : 'learned-history';
      return { action, confidence, evidenceCount: total, source };
    });

    return suggestions
      .sort((a, b) => b.confidence - a.confidence || a.action.localeCompare(b.action))
      .slice(0, Math.round(clamp(limit, 1, RIGGING_ACTIONS.length)));
  }

  /**
   * Legacy UI compatibility. There is no neural training step: rankings are
   * recalculated deterministically from feedback whenever suggestions are read.
   */
  async train(): Promise<{ trained: boolean; examples: number; reason?: string }> {
    const examples = await this.getFeedbackCount();
    return {
      trained: examples > 0,
      examples,
      reason: examples > 0
        ? 'Deterministic similarity and feedback scores are recalculated automatically; no neural model is trained.'
        : 'Add explicit feedback before recalculating adaptive rankings.',
    };
  }

  async reset(): Promise<void> {
    await clearFeedback();
  }
}

export const adaptiveRiggingAssistant = new MLMaster();
