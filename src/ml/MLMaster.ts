/**
 * Adaptive Rigging Assistant
 *
 * Learns only from explicit accept/reject feedback. It stores compact,
 * non-identifying rigging signals locally and never uploads scene data.
 * TensorFlow.js is loaded lazily so the editor remains usable if ML is offline.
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
  source: 'neural-model' | 'learned-history' | 'starter';
}

interface Tensor {
  data(): Promise<Float32Array>;
  dispose(): void;
}
interface TfModel {
  add(layer: unknown): void;
  compile(config: Record<string, unknown>): void;
  fit(xs: Tensor, ys: Tensor, config: Record<string, unknown>): Promise<unknown>;
  predict(input: Tensor): Tensor;
  save(path: string): Promise<unknown>;
  dispose(): void;
}
interface TfApi {
  ready(): Promise<void>;
  sequential(): TfModel;
  layers: {
    dense(config: Record<string, unknown>): unknown;
  };
  tensor2d(values: number[][], shape: [number, number]): Tensor;
  loadLayersModel(path: string): Promise<TfModel>;
  tidy<T>(fn: () => T): T;
  io?: { removeModel?(path: string): Promise<unknown> };
}

const DB_NAME = 'blender-web-adaptive-rigging';
const DB_VERSION = 1;
const STORE_NAME = 'feedback';
const MODEL_PATH = 'indexeddb://blender-web-rigging-preferences';
const TFJS_CDN = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/+esm';
const MIN_TRAINING_EXAMPLES = 12;
const MAX_FEEDBACK_RECORDS = 1500;
const ACTION_INDEX = new Map<RiggingAction, number>(
  RIGGING_ACTIONS.map((action, index) => [action, index]),
);

let memoryFeedback: RiggingFeedback[] = [];
let tfPromise: Promise<TfApi> | null = null;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}

function normalizeContext(context: RiggingContext): number[] {
  return [
    clamp((context.boneCount ?? 0) / 200, 0, 1),
    clamp((context.jointCount ?? 0) / 200, 0, 1),
    clamp((context.meshComplexity ?? 0) / 100000, 0, 1),
    context.isMirrored ? 1 : 0,
    context.hasExistingRig ? 1 : 0,
    clamp((context.referenceAspectRatio ?? 0) / 4, 0, 1),
    clamp((context.rigAspectRatio ?? 0) / 4, 0, 1),
    context.shapeMismatch ? 1 : 0,
  ];
}

export function encodeRiggingExample(action: RiggingAction, context: RiggingContext): number[] {
  const actionIndex = ACTION_INDEX.get(action);
  if (actionIndex === undefined) throw new Error(`Unsupported rigging action: ${action}`);
  const oneHot = RIGGING_ACTIONS.map((_, index) => index === actionIndex ? 1 : 0);
  return [...oneHot, ...normalizeContext(context)];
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
  if (memoryFeedback.length > MAX_FEEDBACK_RECORDS) {
    memoryFeedback = memoryFeedback.slice(-MAX_FEEDBACK_RECORDS);
  }
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).add(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
  });
  db.close();
}

async function readFeedback(): Promise<RiggingFeedback[]> {
  const db = await openDatabase();
  if (!db) return [...memoryFeedback];
  const records = await new Promise<RiggingFeedback[]>((resolve) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as RiggingFeedback[]);
    request.onerror = () => resolve([]);
  });
  db.close();
  memoryFeedback = records.slice(-MAX_FEEDBACK_RECORDS);
  return memoryFeedback;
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
  });
  db.close();
}

async function loadTensorFlow(): Promise<TfApi> {
  if (!tfPromise) {
    tfPromise = (async () => {
      const module = await import(/* @vite-ignore */ TFJS_CDN) as unknown as TfApi;
      await module.ready();
      return module;
    })().catch((error) => {
      tfPromise = null;
      throw new Error(`TensorFlow.js could not be loaded: ${String(error)}`);
    });
  }
  return tfPromise;
}

export class MLMaster {
  private model: TfModel | null = null;
  private training = false;

  /** Save a label only when the user explicitly accepts or rejects a suggestion. */
  async recordFeedback(
    action: RiggingAction,
    accepted: boolean,
    context: RiggingContext = {},
  ): Promise<void> {
    await saveFeedback({ action, accepted, context: { ...context }, createdAt: Date.now() });
  }

  async recordDefaultSystemFeedback(accepted: boolean, context: RiggingContext = {}): Promise<void> {
    await this.recordFeedback('default-rigging-system', accepted, context);
  }

  async getFeedbackCount(): Promise<number> {
    return (await readFeedback()).length;
  }

  async getSuggestions(
    context: RiggingContext = {},
    limit = 3,
  ): Promise<RiggingSuggestion[]> {
    const records = await readFeedback();
    const byAction = new Map<RiggingAction, { accepted: number; rejected: number }>();
    for (const action of RIGGING_ACTIONS) byAction.set(action, { accepted: 0, rejected: 0 });
    for (const record of records) {
      const count = byAction.get(record.action);
      if (!count) continue;
      if (record.accepted) count.accepted++;
      else count.rejected++;
    }

    let model: TfModel | null = null;
    try {
      if (records.length >= MIN_TRAINING_EXAMPLES) model = await this.getModel(false);
    } catch {
      // History-based suggestions remain available when the model or network is unavailable.
    }

    const suggestions: RiggingSuggestion[] = [];
    for (const action of RIGGING_ACTIONS) {
      const counts = byAction.get(action)!;
      const total = counts.accepted + counts.rejected;
      const historyScore = (counts.accepted + 1) / (total + 2);
      let confidence = total === 0 ? 0 : historyScore;
      let source: RiggingSuggestion['source'] = total === 0 ? 'starter' : 'learned-history';

      if (model && total > 0) {
        const tf = await loadTensorFlow();
        const input = tf.tensor2d([encodeRiggingExample(action, context)], [1, RIGGING_ACTIONS.length + 8]);
        const output = model.predict(input);
        try {
          const values = await output.data();
          confidence = clamp(values[0] * 0.75 + historyScore * 0.25, 0, 1);
          source = 'neural-model';
        } finally {
          input.dispose();
          output.dispose();
        }
      }
      suggestions.push({ action, confidence, evidenceCount: total, source });
    }

    return suggestions
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, clamp(limit, 1, RIGGING_ACTIONS.length));
  }

  /** Train only after enough explicit feedback exists; never trains on raw clicks. */
  async train(): Promise<{ trained: boolean; examples: number; reason?: string }> {
    if (this.training) return { trained: false, examples: await this.getFeedbackCount(), reason: 'Training is already running.' };
    const records = await readFeedback();
    const positive = records.filter((record) => record.accepted).length;
    const negative = records.length - positive;
    if (records.length < MIN_TRAINING_EXAMPLES || positive === 0 || negative === 0) {
      return {
        trained: false,
        examples: records.length,
        reason: `Need at least ${MIN_TRAINING_EXAMPLES} explicit examples, including both accepted and rejected suggestions.`,
      };
    }

    this.training = true;
    try {
      const tf = await loadTensorFlow();
      const model = await this.getModel(true);
      if (!model) throw new Error('TensorFlow.js model could not be initialized.');
      const xsValues = records.map((record) => encodeRiggingExample(record.action, record.context));
      const ysValues = records.map((record) => [record.accepted ? 1 : 0]);
      const xs = tf.tensor2d(xsValues, [xsValues.length, RIGGING_ACTIONS.length + 5]);
      const ys = tf.tensor2d(ysValues, [ysValues.length, 1]);
      try {
        await model.fit(xs, ys, {
          epochs: 12,
          batchSize: Math.min(16, xsValues.length),
          shuffle: true,
          verbose: 0,
        });
        if (typeof indexedDB !== 'undefined') await model.save(MODEL_PATH);
      } finally {
        xs.dispose();
        ys.dispose();
      }
      return { trained: true, examples: records.length };
    } finally {
      this.training = false;
    }
  }

  async reset(): Promise<void> {
    this.model?.dispose();
    this.model = null;
    await clearFeedback();
    try {
      const tf = await loadTensorFlow();
      await tf.io?.removeModel?.(MODEL_PATH);
    } catch {
      // Resetting local history must still succeed if TensorFlow.js is offline.
    }
  }

  private async getModel(create: boolean): Promise<TfModel | null> {
    if (this.model) return this.model;
    const tf = await loadTensorFlow();
    try {
      this.model = await tf.loadLayersModel(MODEL_PATH);
      return this.model;
    } catch {
      if (!create) return null;
    }
    const model = tf.sequential();
    model.add(tf.layers.dense({ inputShape: [RIGGING_ACTIONS.length + 5], units: 12, activation: 'relu' }));
    model.add(tf.layers.dense({ units: 1, activation: 'sigmoid' }));
    model.compile({ optimizer: 'adam', loss: 'binaryCrossentropy', metrics: ['accuracy'] });
    this.model = model;
    return model;
  }
}

export const adaptiveRiggingAssistant = new MLMaster();
