import RAPIER from '@dimforge/rapier3d-compat';
import type { QuatTuple, Vec3Tuple } from '../../types';
import type {
  CharacterControllerConfig,
  CharacterMoveResult,
  ColliderShapeDesc,
  IPhysicsBackend,
  PhysicsBackendInitOptions,
  PhysicsCapabilities,
  PhysicsCollisionEvent,
  PhysicsJointConfig,
  PhysicsRaycastHit,
  PhysicsTransform,
  RigidBodyConfig,
} from '../PhysicsTypes';

interface RapierBodyRecord {
  id: string;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
}

interface RapierCharacterRecord {
  id: string;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
}

let rapierInitPromise: Promise<void> | null = null;

export class RapierBackend implements IPhysicsBackend {
  public readonly id = 'rapier' as const;
  public readonly capabilities: PhysicsCapabilities = {
    rigidBodies: true,
    joints: true,
    raycasting: true,
    collisionEvents: true,
    characterController: true,
    deterministicStepping: true,
  };

  private world: RAPIER.World | null = null;
  private eventQueue: RAPIER.EventQueue | null = null;
  private gravity: Vec3Tuple = [0, -9.81, 0];
  private initialized = false;
  private disposed = false;

  private readonly bodies = new Map<string, RapierBodyRecord>();
  private readonly colliderHandleToBodyId = new Map<number, string>();
  private readonly joints = new Map<string, RAPIER.ImpulseJoint>();
  private readonly characters = new Map<string, RapierCharacterRecord>();
  private readonly pendingEvents: PhysicsCollisionEvent[] = [];
  private sequence = 0;

  public isInitialized(): boolean {
    return this.initialized && !this.disposed;
  }

  public async initialize(options: PhysicsBackendInitOptions = {}): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.disposed = false;

    if (!rapierInitPromise) {
      rapierInitPromise = RAPIER.init().catch((err) => {
        rapierInitPromise = null;
        throw err;
      });
    }
    await rapierInitPromise;

    this.gravity = options.gravity ?? [0, -9.81, 0];
    this.world = new RAPIER.World({
      x: this.gravity[0],
      y: this.gravity[1],
      z: this.gravity[2],
    });
    this.eventQueue = new RAPIER.EventQueue(true);
    this.initialized = true;
  }

  public step(fixedDeltaSeconds: number): void {
    if (!this.world || !this.eventQueue || this.disposed) {
      return;
    }
    this.world.timestep = fixedDeltaSeconds;
    this.world.step(this.eventQueue);

    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      const bodyAId = this.colliderHandleToBodyId.get(handle1);
      const bodyBId = this.colliderHandleToBodyId.get(handle2);
      if (!bodyAId || !bodyBId) {
        return;
      }
      const recA = this.bodies.get(bodyAId);
      const recB = this.bodies.get(bodyBId);
      const isTrigger = Boolean(
        recA?.collider.isSensor() || recB?.collider.isSensor()
      );
      this.pendingEvents.push({
        bodyAId,
        bodyBId,
        started,
        isTrigger,
      });
    });
  }

  public setGravity(gravity: Vec3Tuple): void {
    this.gravity = [...gravity] as Vec3Tuple;
    if (this.world) {
      this.world.gravity = { x: gravity[0], y: gravity[1], z: gravity[2] };
    }
  }

  public getGravity(): Vec3Tuple {
    return [...this.gravity] as Vec3Tuple;
  }

  public createRigidBody(config: RigidBodyConfig): string {
    const world = this.requireWorld();
    const bodyId = config.id ?? `rapier_body_${++this.sequence}`;
    if (this.bodies.has(bodyId)) {
      throw new Error(`Rapier body '${bodyId}' already exists.`);
    }

    let rbDesc: RAPIER.RigidBodyDesc;
    switch (config.motionType) {
      case 'static':
        rbDesc = RAPIER.RigidBodyDesc.fixed();
        break;
      case 'kinematic':
        rbDesc = RAPIER.RigidBodyDesc.kinematicPositionBased();
        break;
      case 'dynamic':
      default:
        rbDesc = RAPIER.RigidBodyDesc.dynamic();
        break;
    }

    const pos = config.position ?? [0, 0, 0];
    const quat = config.quaternion ?? [0, 0, 0, 1];
    rbDesc.setTranslation(pos[0], pos[1], pos[2]);
    rbDesc.setRotation({ x: quat[0], y: quat[1], z: quat[2], w: quat[3] });

    if (config.linearVelocity) {
      rbDesc.setLinvel(
        config.linearVelocity[0],
        config.linearVelocity[1],
        config.linearVelocity[2]
      );
    }
    if (config.angularVelocity) {
      rbDesc.setAngvel({
        x: config.angularVelocity[0],
        y: config.angularVelocity[1],
        z: config.angularVelocity[2],
      });
    }
    if (config.linearDamping !== undefined) {
      rbDesc.setLinearDamping(config.linearDamping);
    }
    if (config.angularDamping !== undefined) {
      rbDesc.setAngularDamping(config.angularDamping);
    }
    if (config.gravityScale !== undefined) {
      rbDesc.setGravityScale(config.gravityScale);
    }
    if (config.ccdEnabled !== undefined) {
      rbDesc.setCcdEnabled(config.ccdEnabled);
    }

    const rigidBody = world.createRigidBody(rbDesc);
    const colliderDesc = this.buildColliderDesc(config.collider);

    if (config.material?.friction !== undefined) {
      colliderDesc.setFriction(config.material.friction);
    }
    if (config.material?.restitution !== undefined) {
      colliderDesc.setRestitution(config.material.restitution);
    }
    if (config.material?.density !== undefined) {
      colliderDesc.setDensity(config.material.density);
    }
    if (config.mass !== undefined && config.motionType === 'dynamic') {
      colliderDesc.setMass(config.mass);
    }
    if (config.isTrigger) {
      colliderDesc.setSensor(true);
    }
    if (config.enableCollisionEvents ?? true) {
      colliderDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    }

    const collider = world.createCollider(colliderDesc, rigidBody);
    this.bodies.set(bodyId, { id: bodyId, body: rigidBody, collider });
    this.colliderHandleToBodyId.set(collider.handle, bodyId);
    return bodyId;
  }

  public removeRigidBody(bodyId: string): boolean {
    if (!this.world) return false;
    const record = this.bodies.get(bodyId);
    if (!record) return false;

    this.colliderHandleToBodyId.delete(record.collider.handle);
    this.world.removeRigidBody(record.body);
    this.bodies.delete(bodyId);
    return true;
  }

  public getBodyTransform(bodyId: string): PhysicsTransform | null {
    const record = this.bodies.get(bodyId);
    if (!record) return null;
    const t = record.body.translation();
    const r = record.body.rotation();
    return {
      position: [t.x, t.y, t.z],
      quaternion: [r.x, r.y, r.z, r.w] as QuatTuple,
    };
  }

  public setBodyTransform(bodyId: string, transform: PhysicsTransform): void {
    const record = this.bodies.get(bodyId);
    if (!record) return;
    if (record.body.isKinematic()) {
      record.body.setNextKinematicTranslation({
        x: transform.position[0],
        y: transform.position[1],
        z: transform.position[2],
      });
      record.body.setNextKinematicRotation({
        x: transform.quaternion[0],
        y: transform.quaternion[1],
        z: transform.quaternion[2],
        w: transform.quaternion[3],
      });
    } else {
      record.body.setTranslation(
        {
          x: transform.position[0],
          y: transform.position[1],
          z: transform.position[2],
        },
        true
      );
      record.body.setRotation(
        {
          x: transform.quaternion[0],
          y: transform.quaternion[1],
          z: transform.quaternion[2],
          w: transform.quaternion[3],
        },
        true
      );
    }
  }

  public applyImpulse(bodyId: string, impulse: Vec3Tuple, point?: Vec3Tuple): void {
    const record = this.bodies.get(bodyId);
    if (!record) return;
    const vec = { x: impulse[0], y: impulse[1], z: impulse[2] };
    if (point) {
      record.body.applyImpulseAtPoint(
        vec,
        { x: point[0], y: point[1], z: point[2] },
        true
      );
    } else {
      record.body.applyImpulse(vec, true);
    }
  }

  public applyForce(bodyId: string, force: Vec3Tuple): void {
    const record = this.bodies.get(bodyId);
    if (!record) return;
    record.body.addForce({ x: force[0], y: force[1], z: force[2] }, true);
  }

  public setLinearVelocity(bodyId: string, velocity: Vec3Tuple): void {
    const record = this.bodies.get(bodyId);
    if (!record) return;
    record.body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
  }

  public getLinearVelocity(bodyId: string): Vec3Tuple | null {
    const record = this.bodies.get(bodyId);
    if (!record) return null;
    const v = record.body.linvel();
    return [v.x, v.y, v.z];
  }

  public createJoint(config: PhysicsJointConfig): string {
    const world = this.requireWorld();
    const recA = this.bodies.get(config.bodyAId);
    const recB = this.bodies.get(config.bodyBId);
    if (!recA || !recB) {
      throw new Error(
        `Cannot create joint between '${config.bodyAId}' and '${config.bodyBId}': body not found.`
      );
    }

    const anchorA = config.anchorA ?? [0, 0, 0];
    const anchorB = config.anchorB ?? [0, 0, 0];
    const a1 = { x: anchorA[0], y: anchorA[1], z: anchorA[2] };
    const a2 = { x: anchorB[0], y: anchorB[1], z: anchorB[2] };

    let jointData: RAPIER.JointData;
    switch (config.type) {
      case 'fixed':
        jointData = RAPIER.JointData.fixed(
          a1,
          { x: 0, y: 0, z: 0, w: 1 },
          a2,
          { x: 0, y: 0, z: 0, w: 1 }
        );
        break;
      case 'revolute':
        jointData = RAPIER.JointData.revolute(a1, a2, {
          x: config.axis[0],
          y: config.axis[1],
          z: config.axis[2],
        });
        if (config.limits) {
          jointData.limitsEnabled = true;
          jointData.limits = [config.limits[0], config.limits[1]];
        }
        break;
      case 'spherical':
        jointData = RAPIER.JointData.spherical(a1, a2);
        break;
      case 'prismatic':
        jointData = RAPIER.JointData.prismatic(a1, a2, {
          x: config.axis[0],
          y: config.axis[1],
          z: config.axis[2],
        });
        if (config.limits) {
          jointData.limitsEnabled = true;
          jointData.limits = [config.limits[0], config.limits[1]];
        }
        break;
      case 'spring':
        jointData = RAPIER.JointData.spring(
          config.restLength,
          config.stiffness,
          config.damping,
          a1,
          a2
        );
        break;
    }

    const joint = world.createImpulseJoint(jointData, recA.body, recB.body, true);
    const jointId = `rapier_joint_${++this.sequence}`;
    this.joints.set(jointId, joint);
    return jointId;
  }

  public removeJoint(jointId: string): boolean {
    if (!this.world) return false;
    const joint = this.joints.get(jointId);
    if (!joint) return false;
    this.world.removeImpulseJoint(joint, true);
    this.joints.delete(jointId);
    return true;
  }

  public raycast(
    origin: Vec3Tuple,
    direction: Vec3Tuple,
    maxDistance: number,
    ignoreBodyId?: string
  ): PhysicsRaycastHit | null {
    const world = this.requireWorld();
    const len = Math.hypot(direction[0], direction[1], direction[2]);
    if (len <= 1e-8) return null;

    const ray = new RAPIER.Ray(
      { x: origin[0], y: origin[1], z: origin[2] },
      { x: direction[0] / len, y: direction[1] / len, z: direction[2] / len }
    );

    const ignoreRecord = ignoreBodyId ? this.bodies.get(ignoreBodyId) : undefined;
    const hit = world.castRayAndGetNormal(
      ray,
      maxDistance,
      true,
      undefined,
      undefined,
      undefined,
      ignoreRecord?.body
    );

    if (!hit) return null;
    const hitBodyId = this.colliderHandleToBodyId.get(hit.collider.handle);
    if (!hitBodyId) return null;

    const pt = ray.pointAt(hit.timeOfImpact);
    return {
      bodyId: hitBodyId,
      distance: hit.timeOfImpact,
      point: [pt.x, pt.y, pt.z],
      normal: [hit.normal.x, hit.normal.y, hit.normal.z],
    };
  }

  public drainCollisionEvents(): PhysicsCollisionEvent[] {
    if (this.pendingEvents.length === 0) {
      return [];
    }
    const copy = this.pendingEvents.slice();
    this.pendingEvents.length = 0;
    return copy;
  }

  public createCharacterController(config: CharacterControllerConfig): string {
    const world = this.requireWorld();
    const id = config.id ?? `rapier_char_${++this.sequence}`;
    if (this.characters.has(id)) {
      throw new Error(`Character controller '${id}' already exists.`);
    }

    const pos = config.position ?? [0, 1, 0];
    const halfHeight = config.halfHeight ?? 0.55;
    const radius = config.radius ?? 0.35;

    const rbDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
      pos[0],
      pos[1],
      pos[2]
    );
    const body = world.createRigidBody(rbDesc);
    const colliderDesc = RAPIER.ColliderDesc.capsule(halfHeight, radius);
    const collider = world.createCollider(colliderDesc, body);

    const controller = world.createCharacterController(config.offset ?? 0.02);
    if (config.maxSlopeClimbAngle !== undefined) {
      controller.setMaxSlopeClimbAngle(config.maxSlopeClimbAngle);
    }
    if (config.minSlopeSlideAngle !== undefined) {
      controller.setMinSlopeSlideAngle(config.minSlopeSlideAngle);
    }
    if (config.autostepMaxHeight !== undefined) {
      controller.enableAutostep(
        config.autostepMaxHeight,
        config.autostepMinWidth ?? 0.2,
        true
      );
    }
    if (config.snapToGroundDistance !== undefined) {
      controller.enableSnapToGround(config.snapToGroundDistance);
    }

    this.colliderHandleToBodyId.set(collider.handle, id);
    this.characters.set(id, { id, body, collider, controller });
    return id;
  }

  public moveCharacter(
    controllerId: string,
    desiredTranslation: Vec3Tuple,
    _deltaSeconds: number
  ): CharacterMoveResult | null {
    const record = this.characters.get(controllerId);
    if (!record) return null;

    record.controller.computeColliderMovement(record.collider, {
      x: desiredTranslation[0],
      y: desiredTranslation[1],
      z: desiredTranslation[2],
    });

    const computed = record.controller.computedMovement();
    const cur = record.body.translation();
    const nextPos: Vec3Tuple = [
      cur.x + computed.x,
      cur.y + computed.y,
      cur.z + computed.z,
    ];

    record.body.setNextKinematicTranslation({
      x: nextPos[0],
      y: nextPos[1],
      z: nextPos[2],
    });

    return {
      appliedTranslation: [computed.x, computed.y, computed.z],
      position: nextPos,
      grounded: record.controller.computedGrounded(),
    };
  }

  public removeCharacterController(controllerId: string): boolean {
    if (!this.world) return false;
    const record = this.characters.get(controllerId);
    if (!record) return false;

    this.colliderHandleToBodyId.delete(record.collider.handle);
    this.world.removeCharacterController(record.controller);
    this.world.removeRigidBody(record.body);
    this.characters.delete(controllerId);
    return true;
  }

  public getBodyCount(): number {
    return this.bodies.size + this.characters.size;
  }

  public getRawWorld(): RAPIER.World | null {
    return this.world;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.joints.clear();
    this.bodies.clear();
    this.characters.clear();
    this.colliderHandleToBodyId.clear();
    this.pendingEvents.length = 0;

    if (this.eventQueue) {
      this.eventQueue.free();
      this.eventQueue = null;
    }
    if (this.world) {
      this.world.free();
      this.world = null;
    }
    this.initialized = false;
  }

  private requireWorld(): RAPIER.World {
    if (!this.world || this.disposed) {
      throw new Error('Rapier physics backend is not initialized.');
    }
    return this.world;
  }

  private buildColliderDesc(shape: ColliderShapeDesc): RAPIER.ColliderDesc {
    let desc: RAPIER.ColliderDesc;
    switch (shape.type) {
      case 'box':
        desc = RAPIER.ColliderDesc.cuboid(
          shape.halfExtents[0],
          shape.halfExtents[1],
          shape.halfExtents[2]
        );
        break;
      case 'sphere':
        desc = RAPIER.ColliderDesc.ball(shape.radius);
        break;
      case 'capsule':
        desc = RAPIER.ColliderDesc.capsule(shape.halfHeight, shape.radius);
        break;
      case 'cylinder':
        desc = RAPIER.ColliderDesc.cylinder(shape.halfHeight, shape.radius);
        break;
      case 'trimesh':
        desc = RAPIER.ColliderDesc.trimesh(shape.vertices, shape.indices);
        break;
      case 'convexHull': {
        const hull = RAPIER.ColliderDesc.convexHull(shape.points);
        if (!hull) {
          throw new Error('Failed to build Rapier convexHull collider.');
        }
        desc = hull;
        break;
      }
    }

    if (shape.offset) {
      desc.setTranslation(shape.offset[0], shape.offset[1], shape.offset[2]);
    }
    return desc;
  }
}
