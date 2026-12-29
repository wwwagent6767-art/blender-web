import type * as THREE from 'three';

export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export interface TransformData {
  position: Vec3Tuple;
  quaternion: QuatTuple;
  scale: Vec3Tuple;
}

export type CapabilityStatus =
  | 'implemented'
  | 'partially_implemented'
  | 'architecture_prepared'
  | 'not_implemented'
  | 'tested_and_verified';

export type EngineLifecycleState =
  | 'uninitialized'
  | 'initializing'
  | 'running'
  | 'paused'
  | 'disposing'
  | 'disposed'
  | 'error';

export type RenderBackendType = 'webgl' | 'webgpu';
export type PhysicsBackendPreference = 'rapier' | 'havok' | 'none';

export interface BrowserCompatibilityReport {
  hasWindow: boolean;
  hasWebGL2: boolean;
  hasWebGPU: boolean;
  hasWebAssembly: boolean;
  hasSharedArrayBuffer: boolean;
  hasOffscreenCanvas: boolean;
  isSoftwareWebGL: boolean;
  webglRendererString: string;
}

export interface EngineConfig {
  container?: HTMLElement | null;
  preferredRenderBackend?: RenderBackendType;
  physicsBackend?: PhysicsBackendPreference;
  fixedTimeStep?: number;
  maxSubSteps?: number;
  maxDeltaSeconds?: number;
  gravity?: Vec3Tuple;
  enableStudioEnvironment?: boolean;
  enableDefaultLights?: boolean;
  enableOrbitControls?: boolean;
  enableTheatreStudio?: boolean;
  havokWasmPath?: string;
  havokWasmBinary?: ArrayBuffer | Uint8Array;
  theatreProjectId?: string;
}

export interface IDisposable {
  dispose(): void;
}

export interface EngineErrorContext {
  subsystem: string;
  operation: string;
  recoverable: boolean;
  cause?: unknown;
}

export class EngineError extends Error {
  public readonly subsystem: string;
  public readonly operation: string;
  public readonly recoverable: boolean;
  public readonly timestamp: number;

  constructor(message: string, context: EngineErrorContext) {
    super(message);
    this.name = 'EngineError';
    this.subsystem = context.subsystem;
    this.operation = context.operation;
    this.recoverable = context.recoverable;
    this.timestamp = Date.now();
    if (context.cause !== undefined) {
      this.cause = context.cause;
    }
  }
}

export type EngineEventMap = {
  lifecycleChanged: { previous: EngineLifecycleState; current: EngineLifecycleState };
  error: EngineError;
  frameRendered: { deltaSeconds: number; elapsedSeconds: number; frameCount: number };
  physicsStepped: { fixedDeltaSeconds: number; stepCount: number };
  assetLoaded: { id: string; format: string };
  assetDisposed: { id: string };
};

export type EngineEventListener<K extends keyof EngineEventMap> = (
  payload: EngineEventMap[K]
) => void;

export interface ResourceUsageSnapshot {
  geometries: number;
  materials: number;
  textures: number;
  renderTargets: number;
  mixers: number;
  generic: number;
  totalTracked: number;
  totalDisposed: number;
}

export interface VertexRecord {
  index: number;
  position: Vec3Tuple;
  normal: Vec3Tuple | null;
  uv: [number, number] | null;
}

export interface EdgeRecord {
  a: number;
  b: number;
  adjacentFaces: number[];
}

export interface FaceRecord {
  index: number;
  vertices: [number, number, number];
}

export interface GeometryValidationReport {
  valid: boolean;
  vertexCount: number;
  triangleCount: number;
  indexed: boolean;
  hasPositions: boolean;
  hasNormals: boolean;
  hasUVs: boolean;
  nonFiniteVertexCount: number;
  outOfBoundsIndexCount: number;
  degenerateTriangleCount: number;
  warnings: string[];
  errors: string[];
}

export interface AssetValidationReport {
  valid: boolean;
  format: 'glb' | 'gltf' | 'fbx' | 'unknown';
  meshCount: number;
  skinnedMeshCount: number;
  materialCount: number;
  textureCount: number;
  animationClipCount: number;
  morphTargetMeshCount: number;
  totalVertices: number;
  errors: string[];
  warnings: string[];
}

export interface ImportedAssetResult {
  id: string;
  format: 'glb' | 'gltf' | 'fbx';
  root: THREE.Group;
  animations: THREE.AnimationClip[];
  cameras: THREE.Camera[];
  validation: AssetValidationReport;
  metadata: Record<string, unknown>;
}
