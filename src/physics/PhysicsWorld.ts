import type * as THREE from 'three';
import type { IDisposable, PhysicsBackendPreference, Vec3Tuple } from '../types';
import { PhysicsAdapter } from './PhysicsAdapter';
import type {
  BoundPhysicsObject,
  CharacterControllerConfig,
  CharacterMoveResult,
  IPhysicsBackend,
  PhysicsBackendInitOptions,
  PhysicsCollisionEvent,
  PhysicsEngineId,
  PhysicsJointConfig,
  PhysicsRaycastHit,
  RigidBodyConfig,
} from './PhysicsTypes';

export type CollisionEventListener = (events: PhysicsCollisionEvent[]) => void;

export class PhysicsWorld implements IDisposable {
  public readonly adapter = new PhysicsAdapter();
  private activeBackend: IPhysicsBackend | null = null;
  private preference: PhysicsBackendPreference = 'rapier';
  private stepCount = 0;
  private readonly collisionListeners = new Set<CollisionEventListener>();

  public async initialize(
    preference: PhysicsBackendPreference = 'rapier',
    options: PhysicsBackendInitOptions = {}
  ): Promise<PhysicsEngineId | null> {
    this.preference = preference;
    if (preference === 'none') {
      await this.teardownBackend();
      return null;
    }

    await this.switchBackend(preference, options);
    return this.activeBackend?.id ?? null;
  }

  public async switchBackend(
    backendId: PhysicsEngineId,
    options: PhysicsBackendInitOptions = {}
  ): Promise<void> {
    if (this.activeBackend?.id === backendId && this.activeBackend.isInitialized()) {
      return;
    }

    this.adapter.unbindAll();
    if (this.activeBackend) {
      this.adapter.setBackend(null);
      this.activeBackend.dispose();
      this.activeBackend = null;
    }

    // Load only the selected physics backend. This keeps the initial
    // application bundle smaller and avoids downloading/initializing the
    // unused physics runtime during normal startup.
    const nextBackend: IPhysicsBackend =
      backendId === 'havok'
        ? new (await import('./backends/HavokBackend')).HavokBackend()
        : new (await import('./backends/RapierBackend')).RapierBackend();
    await nextBackend.initialize(options);

    this.activeBackend = nextBackend;
    this.preference = backendId;
    this.adapter.setBackend(nextBackend);
  }

  private async teardownBackend(): Promise<void> {
    this.adapter.unbindAll();
    this.adapter.setBackend(null);
    if (this.activeBackend) {
      this.activeBackend.dispose();
      this.activeBackend = null;
    }
  }

  public getActiveBackendId(): PhysicsEngineId | null {
    return this.activeBackend?.id ?? null;
  }

  public getActiveBackend(): IPhysicsBackend | null {
    return this.activeBackend;
  }

  public getPreference(): PhysicsBackendPreference {
    return this.preference;
  }

  public step(fixedDeltaSeconds: number): PhysicsCollisionEvent[] {
    if (!this.activeBackend || !this.activeBackend.isInitialized()) {
      return [];
    }
    this.adapter.syncThreeToPhysics();
    this.activeBackend.step(fixedDeltaSeconds);
    this.adapter.syncPhysicsToThree();
    this.stepCount += 1;

    const events = this.activeBackend.drainCollisionEvents();
    if (events.length > 0) {
      for (const listener of this.collisionListeners) {
        listener(events);
      }
    }
    return events;
  }

  public getStepCount(): number {
    return this.stepCount;
  }

  public bindObject(
    object3D: THREE.Object3D,
    config: Omit<RigidBodyConfig, 'position' | 'quaternion'> & {
      position?: RigidBodyConfig['position'];
      quaternion?: RigidBodyConfig['quaternion'];
    }
  ): BoundPhysicsObject {
    return this.adapter.bindObject(object3D, config);
  }

  public unbindObject(object3D: THREE.Object3D): boolean {
    return this.adapter.unbindObject(object3D);
  }

  public createRigidBody(config: RigidBodyConfig): string {
    return this.requireBackend().createRigidBody(config);
  }

  public removeRigidBody(bodyId: string): boolean {
    return this.requireBackend().removeRigidBody(bodyId);
  }

  public createJoint(config: PhysicsJointConfig): string {
    return this.requireBackend().createJoint(config);
  }

  public removeJoint(jointId: string): boolean {
    return this.requireBackend().removeJoint(jointId);
  }

  public raycast(
    origin: Vec3Tuple,
    direction: Vec3Tuple,
    maxDistance: number,
    ignoreBodyId?: string
  ): PhysicsRaycastHit | null {
    return this.requireBackend().raycast(
      origin,
      direction,
      maxDistance,
      ignoreBodyId
    );
  }

  public createCharacterController(config: CharacterControllerConfig): string {
    return this.requireBackend().createCharacterController(config);
  }

  public moveCharacter(
    controllerId: string,
    desiredTranslation: Vec3Tuple,
    deltaSeconds: number
  ): CharacterMoveResult | null {
    return this.requireBackend().moveCharacter(
      controllerId,
      desiredTranslation,
      deltaSeconds
    );
  }

  public removeCharacterController(controllerId: string): boolean {
    return this.requireBackend().removeCharacterController(controllerId);
  }

  public setGravity(gravity: Vec3Tuple): void {
    this.requireBackend().setGravity(gravity);
  }

  public onCollisionEvents(listener: CollisionEventListener): () => void {
    this.collisionListeners.add(listener);
    return () => {
      this.collisionListeners.delete(listener);
    };
  }

  public dispose(): void {
    this.collisionListeners.clear();
    this.adapter.dispose();
    if (this.activeBackend) {
      this.activeBackend.dispose();
      this.activeBackend = null;
    }
  }

  private requireBackend(): IPhysicsBackend {
    if (!this.activeBackend || !this.activeBackend.isInitialized()) {
      throw new Error('No active physics backend initialized.');
    }
    return this.activeBackend;
  }
}
