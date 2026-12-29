import type * as THREE from 'three';
import type { IDisposable } from '../types';
import type {
  BoundPhysicsObject,
  IPhysicsBackend,
  PhysicsEngineId,
  RigidBodyConfig,
} from './PhysicsTypes';

export class PhysicsAdapter implements IDisposable {
  private readonly bindings = new Map<string, BoundPhysicsObject>();
  private backend: IPhysicsBackend | null = null;

  public setBackend(backend: IPhysicsBackend | null): void {
    if (this.backend && this.backend !== backend && this.bindings.size > 0) {
      throw new Error(
        `Cannot switch active physics backend from '${this.backend.id}' while ${this.bindings.size} Three.js objects remain bound. Unbind all objects first.`
      );
    }
    this.backend = backend;
  }

  public getBackend(): IPhysicsBackend | null {
    return this.backend;
  }

  public bindObject(
    object3D: THREE.Object3D,
    config: Omit<RigidBodyConfig, 'position' | 'quaternion'> & {
      position?: RigidBodyConfig['position'];
      quaternion?: RigidBodyConfig['quaternion'];
    }
  ): BoundPhysicsObject {
    if (!this.backend || !this.backend.isInitialized()) {
      throw new Error('Cannot bind Three.js object: physics backend is not active.');
    }
    if (this.bindings.has(object3D.uuid)) {
      const existing = this.bindings.get(object3D.uuid)!;
      throw new Error(
        `Object '${object3D.name || object3D.uuid}' is already bound to physics backend '${existing.backendId}'. Duplicate engine binding is prohibited.`
      );
    }

    const bodyId = this.backend.createRigidBody({
      ...config,
      position: config.position ?? [
        object3D.position.x,
        object3D.position.y,
        object3D.position.z,
      ],
      quaternion: config.quaternion ?? [
        object3D.quaternion.x,
        object3D.quaternion.y,
        object3D.quaternion.z,
        object3D.quaternion.w,
      ],
    });

    const record: BoundPhysicsObject = {
      objectId: object3D.uuid,
      object3D,
      bodyId,
      backendId: this.backend.id,
      motionType: config.motionType,
    };
    this.bindings.set(object3D.uuid, record);
    return record;
  }

  public unbindObject(object3D: THREE.Object3D): boolean {
    const rec = this.bindings.get(object3D.uuid);
    if (!rec) return false;
    if (this.backend && this.backend.id === rec.backendId) {
      this.backend.removeRigidBody(rec.bodyId);
    }
    this.bindings.delete(object3D.uuid);
    return true;
  }

  public unbindAll(): number {
    let count = 0;
    for (const rec of Array.from(this.bindings.values())) {
      if (this.unbindObject(rec.object3D)) {
        count += 1;
      }
    }
    return count;
  }

  public getBinding(object3D: THREE.Object3D): BoundPhysicsObject | undefined {
    return this.bindings.get(object3D.uuid);
  }

  public getBoundObjectByBodyId(bodyId: string): BoundPhysicsObject | undefined {
    for (const rec of this.bindings.values()) {
      if (rec.bodyId === bodyId) return rec;
    }
    return undefined;
  }

  public syncThreeToPhysics(): void {
    if (!this.backend) return;
    for (const rec of this.bindings.values()) {
      if (rec.motionType === 'kinematic') {
        this.backend.setBodyTransform(rec.bodyId, {
          position: [
            rec.object3D.position.x,
            rec.object3D.position.y,
            rec.object3D.position.z,
          ],
          quaternion: [
            rec.object3D.quaternion.x,
            rec.object3D.quaternion.y,
            rec.object3D.quaternion.z,
            rec.object3D.quaternion.w,
          ],
        });
      }
    }
  }

  public syncPhysicsToThree(): void {
    if (!this.backend) return;
    for (const rec of this.bindings.values()) {
      if (rec.motionType === 'dynamic') {
        const tf = this.backend.getBodyTransform(rec.bodyId);
        if (!tf) continue;
        rec.object3D.position.set(tf.position[0], tf.position[1], tf.position[2]);
        rec.object3D.quaternion.set(
          tf.quaternion[0],
          tf.quaternion[1],
          tf.quaternion[2],
          tf.quaternion[3]
        );
      }
    }
  }

  public getBindingCount(): number {
    return this.bindings.size;
  }

  public getActiveBackendId(): PhysicsEngineId | null {
    return this.backend?.id ?? null;
  }

  public dispose(): void {
    this.unbindAll();
    this.backend = null;
  }
}
