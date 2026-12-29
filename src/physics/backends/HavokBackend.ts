import HavokPhysics, {
  type HavokPhysicsWithBindings,
  type HP_BodyId,
  type HP_CollectorId,
  type HP_ConstraintId,
  type HP_ShapeId,
  type HP_WorldId,
} from '@babylonjs/havok';
import { HavokPlugin } from '@babylonjs/core/Physics/v2/Plugins/havokPlugin';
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

interface HavokBodyRecord {
  id: string;
  hpBodyId: HP_BodyId;
  hpShapeId: HP_ShapeId;
  motionType: RigidBodyConfig['motionType'];
}

let cachedHavokInstancePromise: Promise<HavokPhysicsWithBindings> | null = null;

export class HavokBackend implements IPhysicsBackend {
  public readonly id = 'havok' as const;
  public readonly capabilities: PhysicsCapabilities = {
    rigidBodies: true,
    joints: true,
    raycasting: true,
    collisionEvents: true,
    characterController: false,
    deterministicStepping: false,
  };

  private hk: HavokPhysicsWithBindings | null = null;
  private worldId: HP_WorldId | null = null;
  private rayCollectorId: HP_CollectorId | null = null;
  private gravity: Vec3Tuple = [0, -9.81, 0];
  private initialized = false;
  private disposed = false;

  private readonly bodies = new Map<string, HavokBodyRecord>();
  private readonly bodyIndexToId = new Map<string, string>();
  private readonly constraints = new Map<string, HP_ConstraintId>();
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

    if (!cachedHavokInstancePromise) {
      const wasmPath = options.havokWasmPath ?? '/wasm/HavokPhysics.wasm';
      const moduleConfig: Record<string, unknown> = {
        locateFile: (file: string) =>
          file.endsWith('.wasm') ? wasmPath : file,
      };
      if (options.havokWasmBinary) {
        moduleConfig.wasmBinary = options.havokWasmBinary;
      }
      cachedHavokInstancePromise = HavokPhysics(moduleConfig).catch((err) => {
        cachedHavokInstancePromise = null;
        throw err;
      });
    }

    this.hk = await cachedHavokInstancePromise;
    this.gravity = options.gravity ?? [0, -9.81, 0];

    const [worldRes, worldId] = this.hk.HP_World_Create();
    if (worldRes !== this.hk.Result.RESULT_OK) {
      throw new Error(`Havok HP_World_Create failed with code ${worldRes}`);
    }
    this.worldId = worldId;
    this.hk.HP_World_SetGravity(worldId, this.gravity);
    this.hk.HP_World_SetIdealStepTime(worldId, 1 / 60);

    const [colRes, colId] = this.hk.HP_QueryCollector_Create(4);
    if (colRes !== this.hk.Result.RESULT_OK) {
      throw new Error(`Havok HP_QueryCollector_Create failed with code ${colRes}`);
    }
    this.rayCollectorId = colId;
    this.initialized = true;
  }

  public createBabylonPluginBridge(useDeltaForWorldStep = true): HavokPlugin {
    if (!this.hk) {
      throw new Error('Cannot create Babylon HavokPlugin before Havok is initialized.');
    }
    return new HavokPlugin(useDeltaForWorldStep, this.hk);
  }

  public step(fixedDeltaSeconds: number): void {
    if (!this.hk || !this.worldId || this.disposed) {
      return;
    }
    this.hk.HP_World_Step(this.worldId, fixedDeltaSeconds);
    this.collectEvents();
  }

  private collectEvents(): void {
    if (!this.hk || !this.worldId) return;
    const hk = this.hk;

    const [colRes, firstCollisionPtr] = hk.HP_World_GetCollisionEvents(this.worldId);
    if (colRes === hk.Result.RESULT_OK) {
      let eventPtr = firstCollisionPtr;
      while (eventPtr !== 0) {
        const [evRes, ev] = hk.HP_Event_AsCollision(eventPtr);
        if (evRes === hk.Result.RESULT_OK) {
          const [evType, contactA, contactB, impulse] = ev;
          const bodyAId = this.lookupBodyKey(contactA[0]);
          const bodyBId = this.lookupBodyKey(contactB[0]);
          if (bodyAId && bodyBId) {
            this.pendingEvents.push({
              bodyAId,
              bodyBId,
              started: evType === hk.EventType.COLLISION_STARTED,
              isTrigger: false,
              impulse,
              contactPoint: contactA[3],
              contactNormal: contactA[4],
            });
          }
        }
        eventPtr = hk.HP_World_GetNextCollisionEvent(
          Number(this.worldId[0]),
          eventPtr
        );
      }
    }

    const [trigRes, firstTriggerPtr] = hk.HP_World_GetTriggerEvents(this.worldId);
    if (trigRes === hk.Result.RESULT_OK) {
      let trigPtr = firstTriggerPtr;
      while (trigPtr !== 0) {
        const [evRes, ev] = hk.HP_Event_AsTrigger(trigPtr);
        if (evRes === hk.Result.RESULT_OK) {
          const [evType, bodyA, , bodyB] = ev;
          const bodyAId = this.lookupBodyKey(bodyA);
          const bodyBId = this.lookupBodyKey(bodyB);
          if (bodyAId && bodyBId) {
            this.pendingEvents.push({
              bodyAId,
              bodyBId,
              started: evType === hk.EventType.TRIGGER_ENTERED,
              isTrigger: true,
            });
          }
        }
        trigPtr = hk.HP_World_GetNextTriggerEvent(this.worldId, trigPtr);
      }
    }
  }

  public setGravity(gravity: Vec3Tuple): void {
    this.gravity = [...gravity] as Vec3Tuple;
    if (this.hk && this.worldId) {
      this.hk.HP_World_SetGravity(this.worldId, this.gravity);
    }
  }

  public getGravity(): Vec3Tuple {
    return [...this.gravity] as Vec3Tuple;
  }

  public createRigidBody(config: RigidBodyConfig): string {
    const { hk, worldId } = this.requireContext();
    const bodyId = config.id ?? `havok_body_${++this.sequence}`;
    if (this.bodies.has(bodyId)) {
      throw new Error(`Havok body '${bodyId}' already exists.`);
    }

    const shapeId = this.buildShape(hk, config.collider);
    if (config.material) {
      const friction = config.material.friction ?? 0.5;
      const restitution = config.material.restitution ?? 0.1;
      hk.HP_Shape_SetMaterial(shapeId, [
        friction,
        friction,
        restitution,
        hk.MaterialCombine.MINIMUM,
        hk.MaterialCombine.MAXIMUM,
      ]);
      if (config.material.density !== undefined) {
        hk.HP_Shape_SetDensity(shapeId, config.material.density);
      }
    }
    if (config.isTrigger) {
      hk.HP_Shape_SetTrigger(shapeId, true);
    }

    const [bodyRes, hpBodyId] = hk.HP_Body_Create();
    if (bodyRes !== hk.Result.RESULT_OK) {
      hk.HP_Shape_Release(shapeId);
      throw new Error(`Havok HP_Body_Create failed with code ${bodyRes}`);
    }

    hk.HP_Body_SetShape(hpBodyId, shapeId);

    const motionEnum =
      config.motionType === 'static'
        ? hk.MotionType.STATIC
        : config.motionType === 'kinematic'
          ? hk.MotionType.KINEMATIC
          : hk.MotionType.DYNAMIC;
    hk.HP_Body_SetMotionType(hpBodyId, motionEnum);

    if (config.motionType === 'dynamic') {
      const [, massProps] = hk.HP_Shape_BuildMassProperties(shapeId);
      if (config.mass !== undefined) {
        massProps[1] = config.mass;
      }
      hk.HP_Body_SetMassProperties(hpBodyId, massProps);
    }

    const pos = config.position ?? [0, 0, 0];
    const quat = config.quaternion ?? [0, 0, 0, 1];
    hk.HP_Body_SetQTransform(hpBodyId, [pos, quat]);

    if (config.linearVelocity) {
      hk.HP_Body_SetLinearVelocity(hpBodyId, config.linearVelocity);
    }
    if (config.angularVelocity) {
      hk.HP_Body_SetAngularVelocity(hpBodyId, config.angularVelocity);
    }
    if (config.linearDamping !== undefined) {
      hk.HP_Body_SetLinearDamping(hpBodyId, config.linearDamping);
    }
    if (config.angularDamping !== undefined) {
      hk.HP_Body_SetAngularDamping(hpBodyId, config.angularDamping);
    }
    if (config.gravityScale !== undefined) {
      hk.HP_Body_SetGravityFactor(hpBodyId, config.gravityScale);
    }
    if (config.enableCollisionEvents ?? true) {
      hk.HP_Body_SetEventMask(
        hpBodyId,
        hk.EventType.COLLISION_STARTED |
          hk.EventType.COLLISION_FINISHED |
          hk.EventType.TRIGGER_ENTERED |
          hk.EventType.TRIGGER_EXITED
      );
    }

    hk.HP_World_AddBody(worldId, hpBodyId, false);
    this.bodies.set(bodyId, {
      id: bodyId,
      hpBodyId,
      hpShapeId: shapeId,
      motionType: config.motionType,
    });
    this.bodyIndexToId.set(String(hpBodyId[0]), bodyId);
    return bodyId;
  }

  public removeRigidBody(bodyId: string): boolean {
    if (!this.hk || !this.worldId) return false;
    const rec = this.bodies.get(bodyId);
    if (!rec) return false;

    this.hk.HP_World_RemoveBody(this.worldId, rec.hpBodyId);
    this.hk.HP_Body_Release(rec.hpBodyId);
    this.hk.HP_Shape_Release(rec.hpShapeId);
    this.bodyIndexToId.delete(String(rec.hpBodyId[0]));
    this.bodies.delete(bodyId);
    return true;
  }

  public getBodyTransform(bodyId: string): PhysicsTransform | null {
    if (!this.hk) return null;
    const rec = this.bodies.get(bodyId);
    if (!rec) return null;
    const [res, qt] = this.hk.HP_Body_GetQTransform(rec.hpBodyId);
    if (res !== this.hk.Result.RESULT_OK) return null;
    return {
      position: qt[0],
      quaternion: qt[1] as QuatTuple,
    };
  }

  public setBodyTransform(bodyId: string, transform: PhysicsTransform): void {
    if (!this.hk) return;
    const rec = this.bodies.get(bodyId);
    if (!rec) return;
    if (rec.motionType === 'kinematic') {
      this.hk.HP_Body_SetTargetQTransform(rec.hpBodyId, [
        transform.position,
        transform.quaternion,
      ]);
    } else {
      this.hk.HP_Body_SetQTransform(rec.hpBodyId, [
        transform.position,
        transform.quaternion,
      ]);
    }
  }

  public applyImpulse(bodyId: string, impulse: Vec3Tuple, point?: Vec3Tuple): void {
    if (!this.hk) return;
    const rec = this.bodies.get(bodyId);
    if (!rec) return;
    const [, pos] = this.hk.HP_Body_GetPosition(rec.hpBodyId);
    this.hk.HP_Body_ApplyImpulse(rec.hpBodyId, point ?? pos, impulse);
  }

  public applyForce(bodyId: string, force: Vec3Tuple): void {
    this.applyImpulse(bodyId, [force[0] / 60, force[1] / 60, force[2] / 60]);
  }

  public setLinearVelocity(bodyId: string, velocity: Vec3Tuple): void {
    if (!this.hk) return;
    const rec = this.bodies.get(bodyId);
    if (!rec) return;
    this.hk.HP_Body_SetLinearVelocity(rec.hpBodyId, velocity);
  }

  public getLinearVelocity(bodyId: string): Vec3Tuple | null {
    if (!this.hk) return null;
    const rec = this.bodies.get(bodyId);
    if (!rec) return null;
    const [res, vel] = this.hk.HP_Body_GetLinearVelocity(rec.hpBodyId);
    return res === this.hk.Result.RESULT_OK ? vel : null;
  }

  public createJoint(config: PhysicsJointConfig): string {
    const { hk } = this.requireContext();
    const recA = this.bodies.get(config.bodyAId);
    const recB = this.bodies.get(config.bodyBId);
    if (!recA || !recB) {
      throw new Error(
        `Cannot create Havok constraint between '${config.bodyAId}' and '${config.bodyBId}': body not found.`
      );
    }

    const [res, constraintId] = hk.HP_Constraint_Create();
    if (res !== hk.Result.RESULT_OK) {
      throw new Error(`Havok HP_Constraint_Create failed with code ${res}`);
    }

    hk.HP_Constraint_SetParentBody(constraintId, recA.hpBodyId);
    hk.HP_Constraint_SetChildBody(constraintId, recB.hpBodyId);

    const anchorA = config.anchorA ?? [0, 0, 0];
    const anchorB = config.anchorB ?? [0, 0, 0];

    const primaryAxis: Vec3Tuple =
      config.type === 'revolute' || config.type === 'prismatic'
        ? this.normalizeTuple(config.axis)
        : [1, 0, 0];
    const orthoAxis = this.buildPerpendicular(primaryAxis);

    hk.HP_Constraint_SetAnchorInParent(constraintId, anchorA, primaryAxis, orthoAxis);
    hk.HP_Constraint_SetAnchorInChild(constraintId, anchorB, primaryAxis, orthoAxis);

    const locked = hk.ConstraintAxisLimitMode.LOCKED;
    const free = hk.ConstraintAxisLimitMode.FREE;
    const limited = hk.ConstraintAxisLimitMode.LIMITED;

    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.LINEAR_X, locked);
    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.LINEAR_Y, locked);
    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.LINEAR_Z, locked);
    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_X, locked);
    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_Y, locked);
    hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_Z, locked);

    if (config.type === 'spherical') {
      hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_X, free);
      hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_Y, free);
      hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.ANGULAR_Z, free);
    } else if (config.type === 'revolute') {
      hk.HP_Constraint_SetAxisMode(
        constraintId,
        hk.ConstraintAxis.ANGULAR_X,
        config.limits ? limited : free
      );
      if (config.limits) {
        hk.HP_Constraint_SetAxisMinLimit(
          constraintId,
          hk.ConstraintAxis.ANGULAR_X,
          config.limits[0]
        );
        hk.HP_Constraint_SetAxisMaxLimit(
          constraintId,
          hk.ConstraintAxis.ANGULAR_X,
          config.limits[1]
        );
      }
    } else if (config.type === 'prismatic') {
      hk.HP_Constraint_SetAxisMode(
        constraintId,
        hk.ConstraintAxis.LINEAR_X,
        config.limits ? limited : free
      );
      if (config.limits) {
        hk.HP_Constraint_SetAxisMinLimit(
          constraintId,
          hk.ConstraintAxis.LINEAR_X,
          config.limits[0]
        );
        hk.HP_Constraint_SetAxisMaxLimit(
          constraintId,
          hk.ConstraintAxis.LINEAR_X,
          config.limits[1]
        );
      }
    } else if (config.type === 'spring') {
      hk.HP_Constraint_SetAxisMode(constraintId, hk.ConstraintAxis.LINEAR_DISTANCE, limited);
      hk.HP_Constraint_SetAxisMinLimit(
        constraintId,
        hk.ConstraintAxis.LINEAR_DISTANCE,
        Math.max(0, config.restLength * 0.25)
      );
      hk.HP_Constraint_SetAxisMaxLimit(
        constraintId,
        hk.ConstraintAxis.LINEAR_DISTANCE,
        config.restLength * 2
      );
    }

    hk.HP_Constraint_SetEnabled(constraintId, 1);
    const id = `havok_constraint_${++this.sequence}`;
    this.constraints.set(id, constraintId);
    return id;
  }

  public removeJoint(jointId: string): boolean {
    if (!this.hk) return false;
    const cId = this.constraints.get(jointId);
    if (!cId) return false;
    this.hk.HP_Constraint_SetEnabled(cId, 0);
    this.hk.HP_Constraint_Release(cId);
    this.constraints.delete(jointId);
    return true;
  }

  public raycast(
    origin: Vec3Tuple,
    direction: Vec3Tuple,
    maxDistance: number,
    ignoreBodyId?: string
  ): PhysicsRaycastHit | null {
    const { hk, worldId, rayCollectorId } = this.requireContext();
    const len = Math.hypot(direction[0], direction[1], direction[2]);
    if (len <= 1e-8) return null;

    const nx = direction[0] / len;
    const ny = direction[1] / len;
    const nz = direction[2] / len;
    const end: Vec3Tuple = [
      origin[0] + nx * maxDistance,
      origin[1] + ny * maxDistance,
      origin[2] + nz * maxDistance,
    ];

    const ignoreHpBody: HP_BodyId =
      (ignoreBodyId ? this.bodies.get(ignoreBodyId)?.hpBodyId : undefined) ?? [
        BigInt(0),
      ];

    hk.HP_World_CastRayWithCollector(worldId, rayCollectorId, [
      origin,
      end,
      [0xffffffff, 0xffffffff],
      false,
      ignoreHpBody,
    ]);

    const [numRes, numHits] = hk.HP_QueryCollector_GetNumHits(rayCollectorId);
    if (numRes !== hk.Result.RESULT_OK || numHits === 0) {
      return null;
    }

    const [hitRes, result] = hk.HP_QueryCollector_GetCastRayResult(rayCollectorId, 0);
    if (hitRes !== hk.Result.RESULT_OK) {
      return null;
    }

    const [fraction, contact] = result;
    const hitBodyId = this.lookupBodyKey(contact[0]);
    if (!hitBodyId) return null;

    return {
      bodyId: hitBodyId,
      distance: fraction * maxDistance,
      point: contact[3],
      normal: contact[4],
    };
  }

  public drainCollisionEvents(): PhysicsCollisionEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const copy = this.pendingEvents.slice();
    this.pendingEvents.length = 0;
    return copy;
  }

  public createCharacterController(_config: CharacterControllerConfig): string {
    throw new Error(
      'Character controller is not natively implemented on HavokBackend; use RapierBackend or supply a custom kinematic adapter.'
    );
  }

  public moveCharacter(
    _controllerId: string,
    _desiredTranslation: Vec3Tuple,
    _deltaSeconds: number
  ): CharacterMoveResult | null {
    return null;
  }

  public removeCharacterController(_controllerId: string): boolean {
    return false;
  }

  public getBodyCount(): number {
    return this.bodies.size;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.hk) {
      for (const cId of this.constraints.values()) {
        this.hk.HP_Constraint_SetEnabled(cId, 0);
        this.hk.HP_Constraint_Release(cId);
      }
      for (const rec of this.bodies.values()) {
        if (this.worldId) {
          this.hk.HP_World_RemoveBody(this.worldId, rec.hpBodyId);
        }
        this.hk.HP_Body_Release(rec.hpBodyId);
        this.hk.HP_Shape_Release(rec.hpShapeId);
      }
      if (this.rayCollectorId) {
        this.hk.HP_QueryCollector_Release(this.rayCollectorId);
        this.rayCollectorId = null;
      }
      if (this.worldId) {
        this.hk.HP_World_Release(this.worldId);
        this.worldId = null;
      }
    }

    this.constraints.clear();
    this.bodies.clear();
    this.bodyIndexToId.clear();
    this.pendingEvents.length = 0;
    this.hk = null;
    this.initialized = false;
  }

  private requireContext(): {
    hk: HavokPhysicsWithBindings;
    worldId: HP_WorldId;
    rayCollectorId: HP_CollectorId;
  } {
    if (!this.hk || !this.worldId || !this.rayCollectorId || this.disposed) {
      throw new Error('Havok physics backend is not initialized.');
    }
    return {
      hk: this.hk,
      worldId: this.worldId,
      rayCollectorId: this.rayCollectorId,
    };
  }

  private lookupBodyKey(hpBodyId: HP_BodyId): string | undefined {
    return this.bodyIndexToId.get(String(hpBodyId[0]));
  }

  private buildShape(
    hk: HavokPhysicsWithBindings,
    shape: ColliderShapeDesc
  ): HP_ShapeId {
    const center: Vec3Tuple = shape.offset ?? [0, 0, 0];
    let res: number;
    let shapeId: HP_ShapeId;

    switch (shape.type) {
      case 'box': {
        [res, shapeId] = hk.HP_Shape_CreateBox(center, [0, 0, 0, 1], [
          shape.halfExtents[0] * 2,
          shape.halfExtents[1] * 2,
          shape.halfExtents[2] * 2,
        ]);
        break;
      }
      case 'sphere': {
        [res, shapeId] = hk.HP_Shape_CreateSphere(center, shape.radius);
        break;
      }
      case 'capsule': {
        [res, shapeId] = hk.HP_Shape_CreateCapsule(
          [center[0], center[1] - shape.halfHeight, center[2]],
          [center[0], center[1] + shape.halfHeight, center[2]],
          shape.radius
        );
        break;
      }
      case 'cylinder': {
        [res, shapeId] = hk.HP_Shape_CreateCylinder(
          [center[0], center[1] - shape.halfHeight, center[2]],
          [center[0], center[1] + shape.halfHeight, center[2]],
          shape.radius
        );
        break;
      }
      case 'convexHull': {
        const numVertices = Math.floor(shape.points.length / 3);
        const bytes = numVertices * 3 * 4;
        const ptr = hk._malloc(bytes);
        try {
          new Float32Array(hk.HEAPU8.buffer, ptr, numVertices * 3).set(shape.points);
          [res, shapeId] = hk.HP_Shape_CreateConvexHull(ptr, numVertices);
        } finally {
          hk._free(ptr);
        }
        break;
      }
      case 'trimesh': {
        const numVertices = Math.floor(shape.vertices.length / 3);
        const numTriangles = Math.floor(shape.indices.length / 3);
        const vPtr = hk._malloc(numVertices * 3 * 4);
        const tPtr = hk._malloc(numTriangles * 3 * 4);
        try {
          new Float32Array(hk.HEAPU8.buffer, vPtr, numVertices * 3).set(
            shape.vertices
          );
          new Int32Array(hk.HEAPU8.buffer, tPtr, numTriangles * 3).set(shape.indices);
          [res, shapeId] = hk.HP_Shape_CreateMesh(
            vPtr,
            numVertices,
            tPtr,
            numTriangles
          );
        } finally {
          hk._free(vPtr);
          hk._free(tPtr);
        }
        break;
      }
    }

    if (res !== hk.Result.RESULT_OK) {
      throw new Error(`Havok shape creation failed with code ${res}`);
    }
    return shapeId;
  }

  private normalizeTuple(v: Vec3Tuple): Vec3Tuple {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }

  private buildPerpendicular(axis: Vec3Tuple): Vec3Tuple {
    const ref: Vec3Tuple = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cx = axis[1] * ref[2] - axis[2] * ref[1];
    const cy = axis[2] * ref[0] - axis[0] * ref[2];
    const cz = axis[0] * ref[1] - axis[1] * ref[0];
    return this.normalizeTuple([cx, cy, cz]);
  }
}
