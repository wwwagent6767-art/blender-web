import type * as THREE from 'three';
import type { IDisposable, QuatTuple, Vec3Tuple } from '../types';

export type PhysicsEngineId = 'rapier' | 'havok';

export type RigidBodyMotionType = 'dynamic' | 'static' | 'kinematic';

export type ColliderShapeDesc =
  | { type: 'box'; halfExtents: Vec3Tuple; offset?: Vec3Tuple }
  | { type: 'sphere'; radius: number; offset?: Vec3Tuple }
  | { type: 'capsule'; halfHeight: number; radius: number; offset?: Vec3Tuple }
  | { type: 'cylinder'; halfHeight: number; radius: number; offset?: Vec3Tuple }
  | {
      type: 'trimesh';
      vertices: Float32Array;
      indices: Uint32Array;
      offset?: Vec3Tuple;
    }
  | { type: 'convexHull'; points: Float32Array; offset?: Vec3Tuple };

export interface PhysicsMaterialConfig {
  friction?: number;
  restitution?: number;
  density?: number;
}

export interface RigidBodyConfig {
  id?: string;
  motionType: RigidBodyMotionType;
  position?: Vec3Tuple;
  quaternion?: QuatTuple;
  linearVelocity?: Vec3Tuple;
  angularVelocity?: Vec3Tuple;
  linearDamping?: number;
  angularDamping?: number;
  gravityScale?: number;
  mass?: number;
  ccdEnabled?: boolean;
  collider: ColliderShapeDesc;
  material?: PhysicsMaterialConfig;
  isTrigger?: boolean;
  enableCollisionEvents?: boolean;
}

export interface PhysicsTransform {
  position: Vec3Tuple;
  quaternion: QuatTuple;
}

export type PhysicsJointConfig =
  | {
      type: 'fixed';
      bodyAId: string;
      bodyBId: string;
      anchorA?: Vec3Tuple;
      anchorB?: Vec3Tuple;
    }
  | {
      type: 'revolute';
      bodyAId: string;
      bodyBId: string;
      anchorA?: Vec3Tuple;
      anchorB?: Vec3Tuple;
      axis: Vec3Tuple;
      limits?: [number, number];
    }
  | {
      type: 'spherical';
      bodyAId: string;
      bodyBId: string;
      anchorA?: Vec3Tuple;
      anchorB?: Vec3Tuple;
    }
  | {
      type: 'prismatic';
      bodyAId: string;
      bodyBId: string;
      anchorA?: Vec3Tuple;
      anchorB?: Vec3Tuple;
      axis: Vec3Tuple;
      limits?: [number, number];
    }
  | {
      type: 'spring';
      bodyAId: string;
      bodyBId: string;
      anchorA?: Vec3Tuple;
      anchorB?: Vec3Tuple;
      restLength: number;
      stiffness: number;
      damping: number;
    };

export interface PhysicsCollisionEvent {
  bodyAId: string;
  bodyBId: string;
  started: boolean;
  isTrigger: boolean;
  impulse?: number;
  contactPoint?: Vec3Tuple;
  contactNormal?: Vec3Tuple;
}

export interface PhysicsRaycastHit {
  bodyId: string;
  distance: number;
  point: Vec3Tuple;
  normal: Vec3Tuple;
}

export interface CharacterControllerConfig {
  id?: string;
  position?: Vec3Tuple;
  halfHeight?: number;
  radius?: number;
  offset?: number;
  maxSlopeClimbAngle?: number;
  minSlopeSlideAngle?: number;
  autostepMaxHeight?: number;
  autostepMinWidth?: number;
  snapToGroundDistance?: number;
}

export interface CharacterMoveResult {
  appliedTranslation: Vec3Tuple;
  position: Vec3Tuple;
  grounded: boolean;
}

export interface PhysicsBackendInitOptions {
  gravity?: Vec3Tuple;
  havokWasmPath?: string;
  havokWasmBinary?: ArrayBuffer | Uint8Array;
}

export interface PhysicsCapabilities {
  rigidBodies: boolean;
  joints: boolean;
  raycasting: boolean;
  collisionEvents: boolean;
  characterController: boolean;
  deterministicStepping: boolean;
}

export interface IPhysicsBackend extends IDisposable {
  readonly id: PhysicsEngineId;
  readonly capabilities: PhysicsCapabilities;
  isInitialized(): boolean;
  initialize(options?: PhysicsBackendInitOptions): Promise<void>;
  step(fixedDeltaSeconds: number): void;
  setGravity(gravity: Vec3Tuple): void;
  getGravity(): Vec3Tuple;
  createRigidBody(config: RigidBodyConfig): string;
  removeRigidBody(bodyId: string): boolean;
  getBodyTransform(bodyId: string): PhysicsTransform | null;
  setBodyTransform(bodyId: string, transform: PhysicsTransform): void;
  applyImpulse(bodyId: string, impulse: Vec3Tuple, point?: Vec3Tuple): void;
  applyForce(bodyId: string, force: Vec3Tuple): void;
  setLinearVelocity(bodyId: string, velocity: Vec3Tuple): void;
  getLinearVelocity(bodyId: string): Vec3Tuple | null;
  createJoint(config: PhysicsJointConfig): string;
  removeJoint(jointId: string): boolean;
  raycast(
    origin: Vec3Tuple,
    direction: Vec3Tuple,
    maxDistance: number,
    ignoreBodyId?: string
  ): PhysicsRaycastHit | null;
  drainCollisionEvents(): PhysicsCollisionEvent[];
  createCharacterController(config: CharacterControllerConfig): string;
  moveCharacter(
    controllerId: string,
    desiredTranslation: Vec3Tuple,
    deltaSeconds: number
  ): CharacterMoveResult | null;
  removeCharacterController(controllerId: string): boolean;
  getBodyCount(): number;
}

export interface BoundPhysicsObject {
  objectId: string;
  object3D: THREE.Object3D;
  bodyId: string;
  backendId: PhysicsEngineId;
  motionType: RigidBodyMotionType;
}
