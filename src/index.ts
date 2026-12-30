export * from './types';

export { Engine } from './core/Engine';
export { Lifecycle } from './core/Lifecycle';
export { Runtime } from './core/Runtime';

export { ResourceManager } from './runtime/ResourceManager';
export { UpdateLoop } from './runtime/UpdateLoop';

export { Renderer } from './rendering/Renderer';
export { SceneManager } from './rendering/SceneManager';
export { CameraManager } from './rendering/CameraManager';

export { VertexSystem } from './geometry/VertexSystem';
export { GeometryManager } from './geometry/GeometryManager';
export { MeshManager } from './geometry/MeshManager';

export * from './physics/PhysicsTypes';
export { PhysicsAdapter } from './physics/PhysicsAdapter';
export { PhysicsWorld } from './physics/PhysicsWorld';
export { RapierBackend } from './physics/backends/RapierBackend';
export { HavokBackend } from './physics/backends/HavokBackend';

export { AnimationManager } from './animation/AnimationManager';
export { AnimationPlayback } from './animation/AnimationPlayback';
export { AnimationAuthoring } from './animation/AnimationAuthoring';
export { SkeletonManager } from './animation/SkeletonManager';

export { AssetManager } from './assets/AssetManager';
export { ImportManager } from './assets/ImportManager';
export { ExportManager } from './assets/ExportManager';
export { GLTFAdapter } from './assets/formats/GLTFAdapter';
export { FBXAdapter } from './assets/formats/FBXAdapter';
export type { IFBXExportAdapter, FBXExportResult } from './assets/formats/FBXAdapter';

export {
  runEngineVerificationSuite,
  type VerificationCheckResult,
  type VerificationSuiteReport,
} from './verification/EngineVerificationSuite';

export { MLMaster, adaptiveRiggingAssistant, RIGGING_ACTIONS, encodeRiggingExample } from './ml/MLMaster';
export type { RiggingAction, RiggingContext, RiggingFeedback, RiggingSuggestion } from './ml/MLMaster';
