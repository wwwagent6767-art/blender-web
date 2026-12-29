import * as THREE from 'three';
import { Engine } from '../core/Engine';
import { VertexSystem } from '../geometry/VertexSystem';
import { HavokBackend } from '../physics/backends/HavokBackend';
import { RapierBackend } from '../physics/backends/RapierBackend';

export interface VerificationCheckResult {
  id: string;
  name: string;
  passed: boolean;
  details: string;
  durationMs: number;
}

export interface VerificationSuiteReport {
  passed: boolean;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  environment: 'browser' | 'headless';
  checks: VerificationCheckResult[];
}

export interface VerificationSuiteOptions {
  container?: HTMLElement | null;
  havokWasmPath?: string;
  havokWasmBinary?: ArrayBuffer | Uint8Array;
  enableTheatreStudio?: boolean;
}

const MINIMAL_ASCII_FBX_TRIANGLE = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}
GlobalSettings:  {
\tVersion: 1000
\tProperties70:  {
\t\tP: "UnitScaleFactor", "double", "Number", "",1
\t}
}
Objects:  {
\tGeometry: 1000, "Geometry::TestTri", "Mesh" {
\t\tVertices: *9 {
\t\t\ta: 0,0,0,1,0,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *3 {
\t\t\ta: 0,1,-3
\t\t}
\t\tGeometryVersion: 124
\t}
\tModel: 2000, "Model::TestTriModel", "Mesh" {
\t\tVersion: 232
\t\tProperties70:  {
\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
\t\t}
\t}
}
Connections:  {
\tC: "OO",1000,2000
\tC: "OO",2000,0
}
`;

export async function runEngineVerificationSuite(
  options: VerificationSuiteOptions = {}
): Promise<VerificationSuiteReport> {
  const checks: VerificationCheckResult[] = [];
  const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

  const runCheck = async (
    id: string,
    name: string,
    fn: () => Promise<string> | string
  ): Promise<void> => {
    const start = performance.now();
    try {
      const details = await fn();
      checks.push({
        id,
        name,
        passed: true,
        details,
        durationMs: Number((performance.now() - start).toFixed(2)),
      });
    } catch (err) {
      checks.push({
        id,
        name,
        passed: false,
        details: err instanceof Error ? err.message : String(err),
        durationMs: Number((performance.now() - start).toFixed(2)),
      });
    }
  };

  const engine = new Engine({
    container: options.container ?? null,
    physicsBackend: 'rapier',
    preferredRenderBackend: 'webgl',
    enableStudioEnvironment: isBrowser,
    enableDefaultLights: true,
    enableOrbitControls: isBrowser && Boolean(options.container),
    enableTheatreStudio: options.enableTheatreStudio ?? false,
    havokWasmPath: options.havokWasmPath ?? '/wasm/HavokPhysics.wasm',
    havokWasmBinary: options.havokWasmBinary,
  });

  await runCheck('engine_init', 'Three.js Engine & Lifecycle Initialization', async () => {
    if (engine.getLifecycleState() !== 'uninitialized') {
      throw new Error(`Expected 'uninitialized', got '${engine.getLifecycleState()}'.`);
    }
    await engine.initialize();
    if (engine.getLifecycleState() !== 'paused') {
      throw new Error(`Expected 'paused' after initialize, got '${engine.getLifecycleState()}'.`);
    }
    const compat = engine.getCompatibilityReport();
    if (isBrowser && options.container && !engine.renderer.hasActiveSurface()) {
      throw new Error('Browser container provided but renderer has no active WebGL/WebGPU surface.');
    }
    return `Lifecycle=${engine.getLifecycleState()}, RenderBackend=${engine.renderer.getBackend()}, SoftwareWebGL=${compat.isSoftwareWebGL}, ActiveSurface=${engine.renderer.hasActiveSurface()}`;
  });

  await runCheck('runtime_loop', 'Runtime Lifecycle & Fixed Timestep Accumulator', () => {
    engine.start();
    if (engine.getLifecycleState() !== 'running') {
      throw new Error('Engine did not enter running state.');
    }
    const stepRes = engine.stepManual(1 / 30);
    if (stepRes.fixedSteps !== 2) {
      throw new Error(`Expected 2 fixed substeps at 1/60s for 1/30s delta, got ${stepRes.fixedSteps}.`);
    }
    engine.pause();
    if (engine.getLifecycleState() !== 'paused') {
      throw new Error('Engine did not pause.');
    }
    engine.resume();
    if (engine.getLifecycleState() !== 'running') {
      throw new Error('Engine did not resume.');
    }
    engine.stop();
    return `FixedStepsVerified=${stepRes.fixedSteps}, TotalPhysicsSteps=${engine.physicsWorld.getStepCount()}`;
  });

  await runCheck('geometry_system', 'BufferGeometry Manipulation, Topology & Validation', () => {
    const customGeo = engine.geometryManager.createCustom(
      {
        positions: new Float32Array([
          0, 0, 0,
          1, 0, 0,
          1, 1, 0,
          0, 1, 0,
        ]),
        indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
        uvs: new Float32Array([
          0, 0,
          1, 0,
          1, 1,
          0, 1,
        ]),
      },
      'QuadCheck'
    );

    VertexSystem.setVertexPosition(customGeo, 2, [1.25, 1.25, 0.25], true);
    const modifiedPos = VertexSystem.getVertexPosition(customGeo, 2);
    if (Math.abs(modifiedPos[0] - 1.25) > 1e-5) {
      throw new Error('Vertex mutation did not persist.');
    }

    const tangentsOk = VertexSystem.computeTangentsIfPossible(customGeo);
    const faces = VertexSystem.extractFaces(customGeo);
    const edges = VertexSystem.extractEdges(customGeo);
    const report = VertexSystem.validateGeometry(customGeo);
    const cloned = engine.geometryManager.cloneGeometry(customGeo, 'QuadClone');

    if (!report.valid || faces.length !== 2 || edges.length !== 5 || !tangentsOk) {
      throw new Error(
        `Unexpected geometry state: valid=${report.valid}, faces=${faces.length}, edges=${edges.length}, tangents=${tangentsOk}`
      );
    }

    const boxA = engine.geometryManager.createBox(1, 1, 1);
    const meshA = engine.meshManager.createMesh({
      name: 'VerifiedBox',
      geometry: boxA,
      position: [0, 2, 0],
    });
    const bounds = engine.meshManager.getWorldBoundingBox(meshA);
    if (bounds.isEmpty()) {
      throw new Error('Mesh world bounding box is empty.');
    }

    return `Vertices=${report.vertexCount}, Faces=${faces.length}, Edges=${edges.length}, ClonedVertices=${VertexSystem.getVertexCount(cloned)}, Tangents=${tangentsOk}`;
  });

  await runCheck('rapier_physics', 'Rapier 3D WASM, Collisions, Joints, Raycast & Character Controller', () => {
    const backend = engine.physicsWorld.getActiveBackend();
    if (!(backend instanceof RapierBackend) || !backend.isInitialized()) {
      throw new Error('RapierBackend is not active/initialized.');
    }

    const groundMesh = engine.meshManager.createMesh({
      name: 'RapierGround',
      geometry: engine.geometryManager.createBox(10, 1, 10),
      position: [0, -0.5, 0],
    });
    engine.physicsWorld.bindObject(groundMesh, {
      id: 'rapier_ground',
      motionType: 'static',
      collider: { type: 'box', halfExtents: [5, 0.5, 5] },
      material: { friction: 0.7, restitution: 0.2 },
    });

    const ballMesh = engine.meshManager.createMesh({
      name: 'RapierBall',
      geometry: engine.geometryManager.createSphere(0.5),
      position: [0, 3, 0],
    });
    const ballBinding = engine.physicsWorld.bindObject(ballMesh, {
      id: 'rapier_ball',
      motionType: 'dynamic',
      collider: { type: 'sphere', radius: 0.5 },
      material: { friction: 0.5, restitution: 0.4, density: 1 },
    });

    const anchorBody = engine.physicsWorld.createRigidBody({
      id: 'rapier_anchor',
      motionType: 'static',
      position: [3, 3, 0],
      collider: { type: 'box', halfExtents: [0.25, 0.25, 0.25] },
    });
    const pendulumBody = engine.physicsWorld.createRigidBody({
      id: 'rapier_pendulum',
      motionType: 'dynamic',
      position: [4, 3, 0],
      collider: { type: 'sphere', radius: 0.3 },
    });
    const jointId = engine.physicsWorld.createJoint({
      type: 'revolute',
      bodyAId: anchorBody,
      bodyBId: pendulumBody,
      anchorA: [0, 0, 0],
      anchorB: [-1, 0, 0],
      axis: [0, 0, 1],
    });

    let collisionEventsObserved = 0;
    const unsub = engine.physicsWorld.onCollisionEvents((events) => {
      collisionEventsObserved += events.length;
    });

    for (let i = 0; i < 90; i++) {
      engine.physicsWorld.step(1 / 60);
    }
    unsub();

    const hit = engine.physicsWorld.raycast([0, 5, 0], [0, -1, 0], 10);
    if (!hit) {
      throw new Error('Rapier raycast did not hit expected rigid body.');
    }

    const charId = engine.physicsWorld.createCharacterController({
      id: 'rapier_test_char',
      position: [-3, 0.9, 0],
      halfHeight: 0.5,
      radius: 0.3,
    });
    const moveRes = engine.physicsWorld.moveCharacter(charId, [0.1, -0.2, 0], 1 / 60);
    if (!moveRes) {
      throw new Error('Rapier character controller failed to compute movement.');
    }

    engine.physicsWorld.removeCharacterController(charId);
    engine.physicsWorld.removeJoint(jointId);
    engine.physicsWorld.removeRigidBody(pendulumBody);
    engine.physicsWorld.removeRigidBody(anchorBody);

    if (ballMesh.position.y >= 2.9) {
      throw new Error(`Rapier ball failed to fall under gravity (y=${ballMesh.position.y}).`);
    }

    return `BallY=${ballMesh.position.y.toFixed(3)}, RayHit=${hit.bodyId}, CollisionEvents=${collisionEventsObserved}, CharGrounded=${moveRes.grounded}, BindingId=${ballBinding.bodyId}`;
  });

  await runCheck('physics_isolation', 'Physics Adapter Single-Engine Ownership Guard', () => {
    const testMesh = engine.meshManager.createMesh({
      name: 'IsolationGuardMesh',
      geometry: engine.geometryManager.createBox(1, 1, 1),
      position: [5, 2, 0],
    });
    engine.physicsWorld.bindObject(testMesh, {
      id: 'iso_body_1',
      motionType: 'dynamic',
      collider: { type: 'box', halfExtents: [0.5, 0.5, 0.5] },
    });

    let duplicateRejected = false;
    try {
      engine.physicsWorld.bindObject(testMesh, {
        id: 'iso_body_dup',
        motionType: 'dynamic',
        collider: { type: 'box', halfExtents: [0.5, 0.5, 0.5] },
      });
    } catch {
      duplicateRejected = true;
    }

    engine.physicsWorld.unbindObject(testMesh);
    engine.meshManager.removeObject(testMesh, true);

    if (!duplicateRejected) {
      throw new Error('PhysicsAdapter failed to reject duplicate engine binding on the same Object3D.');
    }
    return 'Duplicate binding strictly rejected; clean unbind verified.';
  });

  await runCheck('havok_physics', 'Havok WASM, Babylon HavokPlugin Bridge, Stepping & Clean Switch', async () => {
    await engine.physicsWorld.switchBackend('havok', {
      gravity: [0, -9.81, 0],
      havokWasmPath: options.havokWasmPath ?? '/wasm/HavokPhysics.wasm',
      havokWasmBinary: options.havokWasmBinary,
    });

    const backend = engine.physicsWorld.getActiveBackend();
    if (!(backend instanceof HavokBackend) || !backend.isInitialized()) {
      throw new Error('HavokBackend failed to initialize.');
    }

    const babylonPlugin = backend.createBabylonPluginBridge(true);
    if (!babylonPlugin || !babylonPlugin.world) {
      throw new Error('Babylon HavokPlugin bridge creation failed.');
    }

    const hkGround = engine.meshManager.createMesh({
      name: 'HavokGround',
      geometry: engine.geometryManager.createBox(10, 1, 10),
      position: [0, -0.5, 0],
    });
    engine.physicsWorld.bindObject(hkGround, {
      id: 'hk_ground',
      motionType: 'static',
      collider: { type: 'box', halfExtents: [5, 0.5, 5] },
      material: { friction: 0.6, restitution: 0.2 },
    });

    const hkBox = engine.meshManager.createMesh({
      name: 'HavokDynamicBox',
      geometry: engine.geometryManager.createBox(1, 1, 1),
      position: [0, 4, 0],
    });
    engine.physicsWorld.bindObject(hkBox, {
      id: 'hk_box',
      motionType: 'dynamic',
      collider: { type: 'box', halfExtents: [0.5, 0.5, 0.5] },
      mass: 2,
    });

    for (let i = 0; i < 60; i++) {
      engine.physicsWorld.step(1 / 60);
    }

    const rayHit = engine.physicsWorld.raycast([0, 6, 0], [0, -1, 0], 12);
    if (hkBox.position.y >= 3.9) {
      throw new Error(`Havok dynamic body did not fall (y=${hkBox.position.y}).`);
    }
    if (!rayHit) {
      throw new Error('Havok raycast failed to hit body.');
    }

    await engine.physicsWorld.switchBackend('rapier', { gravity: [0, -9.81, 0] });
    if (engine.physicsWorld.getActiveBackendId() !== 'rapier') {
      throw new Error('Failed to switch back to RapierBackend.');
    }

    return `HavokBoxY=${hkBox.position.y.toFixed(3)}, RayHit=${rayHit.bodyId}, SwitchedBackTo=${engine.physicsWorld.getActiveBackendId()}`;
  });

  await runCheck('three_animation', 'Three.js AnimationMixer, Skeleton Skinning & Morph Targets', () => {
    const rig = engine.animationManager.skeletons.buildSkeletonFromHierarchy('TestRig', {
      name: 'RootBone',
      position: [0, 0, 0],
      children: [{ name: 'UpperBone', position: [0, 1, 0] }],
    });

    const skinGeo = new THREE.BoxGeometry(0.4, 2, 0.4, 1, 4, 1);
    const pos = skinGeo.attributes.position;
    const skinIndices: number[] = [];
    const skinWeights: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const w = THREE.MathUtils.clamp((y + 1) / 2, 0, 1);
      skinIndices.push(0, 1, 0, 0);
      skinWeights.push(1 - w, w, 0, 0);
    }
    skinGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
    skinGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

    const skinReport = engine.animationManager.skeletons.validateSkinningAttributes(
      skinGeo,
      rig.bones.length
    );
    if (!skinReport.valid) {
      throw new Error(`Skinning validation failed: ${skinReport.errors.join(', ')}`);
    }

    const skinnedMat = engine.meshManager.createStandardMaterial({ color: 0x6ba4ff });
    const skinnedMesh = engine.animationManager.skeletons.createSkinnedMesh(
      skinGeo,
      skinnedMat,
      rig,
      'TestSkinnedMesh'
    );
    engine.sceneManager.addObject(skinnedMesh);

    const morphGeo = new THREE.BoxGeometry(1, 1, 1);
    const basePos = morphGeo.attributes.position.array as Float32Array;
    const targetPos = new Float32Array(basePos.length);
    for (let i = 0; i < basePos.length; i++) {
      targetPos[i] = basePos[i] * 1.5;
    }
    morphGeo.morphAttributes.position = [new THREE.BufferAttribute(targetPos, 3)];
    const morphMesh = engine.meshManager.createMesh({
      name: 'MorphMesh',
      geometry: morphGeo,
      position: [-2, 0.5, 0],
    });
    morphMesh.updateMorphTargets();

    const boneClip = engine.animationManager.playback.createClipFromSpecs('RigWave', 1, [
      {
        targetPath: 'UpperBone.quaternion',
        type: 'quaternion',
        times: [0, 0.5, 1],
        values: [
          0, 0, 0, 1,
          0, 0, 0.3826834, 0.9238795,
          0, 0, 0, 1,
        ],
      },
    ]);
    const morphClip = engine.animationManager.playback.createMorphTargetClip(
      'MorphPulse',
      morphMesh,
      0,
      [0, 0.5, 1],
      [0, 1, 0]
    );

    engine.animationManager.playback.registerTarget('rig_target', skinnedMesh, [boneClip]);
    engine.animationManager.playback.play('rig_target', 'RigWave', { loop: 'repeat' });

    engine.animationManager.playback.registerTarget('morph_target', morphMesh, [morphClip]);
    engine.animationManager.playback.play('morph_target', 'MorphPulse', { loop: 'repeat' });

    engine.animationManager.playback.update(0.5);

    const upperRotZ = Math.abs(rig.bones[1].quaternion.z);
    const morphInf = morphMesh.morphTargetInfluences?.[0] ?? 0;
    if (upperRotZ < 0.1 || morphInf < 0.8) {
      throw new Error(`Animation update did not apply cleanly (rotZ=${upperRotZ}, morph=${morphInf}).`);
    }

    return `SkinBones=${rig.bones.length}, BoneRotZ=${upperRotZ.toFixed(3)}, MorphInfluence=${morphInf.toFixed(3)}`;
  });

  await runCheck('theatre_authoring', 'Theatre.js Authoring, Keyframes & Bake-to-AnimationClip', () => {
    const authoring = engine.animationManager.authoring;
    if (!authoring.isInitialized()) {
      throw new Error('Theatre.js AnimationAuthoring is not initialized.');
    }

    const authoredNode = engine.meshManager.createGroup('AuthoredRigNode');
    authoring.bindThreeObject('authored_node', authoredNode, 'VerifySequence');
    authoring.addKeyframeSample('authored_node', {
      time: 0,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    });
    authoring.addKeyframeSample('authored_node', {
      time: 1,
      position: [2, 3, 0],
      rotation: [0, Math.PI / 2, 0],
      scale: [1.5, 1.5, 1.5],
    });

    authoring.setSequenceTime(0.5, 'VerifySequence');
    const bakedClip = authoring.bakeBindingToClip('authored_node', 'AuthoredBaked');
    if (bakedClip.tracks.length !== 3 || Math.abs(bakedClip.duration - 1) > 1e-5) {
      throw new Error('Baked Theatre AnimationClip has invalid tracks or duration.');
    }

    engine.animationManager.playback.registerTarget('baked_playback', authoredNode, [bakedClip]);
    engine.animationManager.playback.play('baked_playback', 'AuthoredBaked', {
      loop: 'once',
      clampWhenFinished: true,
    });
    engine.animationManager.playback.update(1);

    if (Math.abs(authoredNode.position.x - 2) > 0.05) {
      throw new Error(`Baked playback did not reach target position (x=${authoredNode.position.x}).`);
    }

    return `StudioLoaded=${authoring.isStudioLoaded()}, BakedTracks=${bakedClip.tracks.length}, EndPosX=${authoredNode.position.x.toFixed(2)}`;
  });

  await runCheck('glb_roundtrip', 'GLB Export & Re-import Round-Trip Validation', async () => {
    const exportRoot = new THREE.Group();
    exportRoot.name = 'ExportTestRoot';

    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({
      name: 'RoundTripMat',
      color: 0x3b82f6,
      roughness: 0.4,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'RoundTripCube';
    exportRoot.add(mesh);

    const clip = engine.animationManager.playback.createClipFromSpecs('CubeSlide', 1, [
      {
        targetPath: 'RoundTripCube.position',
        type: 'vector',
        times: [0, 1],
        values: [0, 0, 0, 1, 2, 0],
      },
    ]);

    const glbExport = await engine.assetManager.exportGLB(exportRoot, {
      animations: [clip],
    });
    if (!(glbExport.data instanceof ArrayBuffer) || glbExport.byteLength < 100) {
      throw new Error('GLB export returned invalid binary buffer.');
    }

    const magic = new TextDecoder().decode(new Uint8Array(glbExport.data, 0, 4));
    if (magic !== 'glTF') {
      throw new Error(`Invalid GLB header magic: '${magic}'.`);
    }

    const reimported = await engine.assetManager.loadFromBuffer(
      glbExport.data,
      'glb',
      { addToScene: false, registerAnimations: false, assetId: 'glb_roundtrip_asset' }
    );

    if (
      !reimported.validation.valid ||
      reimported.validation.meshCount < 1 ||
      reimported.animations.length !== 1
    ) {
      throw new Error(
        `GLB re-import mismatch: meshes=${reimported.validation.meshCount}, anims=${reimported.animations.length}`
      );
    }

    engine.assetManager.unloadAsset('glb_roundtrip_asset');
    geo.dispose();
    mat.dispose();

    return `GLBBytes=${glbExport.byteLength}, Meshes=${reimported.validation.meshCount}, Materials=${reimported.validation.materialCount}, Clips=${reimported.animations.length}`;
  });

  await runCheck('gltf_json_roundtrip', 'GLTF JSON Export & Re-import Validation', async () => {
    const group = new THREE.Group();
    const geo = new THREE.SphereGeometry(0.6, 12, 8);
    const mat = new THREE.MeshStandardMaterial({ color: 0x10b981 });
    const sphere = new THREE.Mesh(geo, mat);
    sphere.name = 'GLTFJsonSphere';
    group.add(sphere);

    const gltfRes = await engine.assetManager.exportGLTF(group);
    if (typeof gltfRes.data !== 'string') {
      throw new Error('GLTF JSON export did not return string JSON.');
    }
    const parsed = await engine.assetManager.loadFromBuffer(
      gltfRes.data,
      'gltf',
      { addToScene: false, registerAnimations: false, assetId: 'gltf_json_asset' }
    );
    if (parsed.validation.meshCount < 1) {
      throw new Error('GLTF JSON re-import failed to preserve mesh.');
    }

    engine.assetManager.unloadAsset('gltf_json_asset');
    geo.dispose();
    mat.dispose();

    return `GLTFJsonBytes=${gltfRes.byteLength}, PreservedVertices=${parsed.validation.totalVertices}`;
  });

  await runCheck('fbx_pipeline', 'FBXLoader Import & Explicit FBX Export Adapter Boundary', async () => {
    const fbxImported = await engine.assetManager.loadFromBuffer(
      MINIMAL_ASCII_FBX_TRIANGLE,
      'fbx',
      { addToScene: false, registerAnimations: false, assetId: 'fbx_ascii_test' }
    );

    if (fbxImported.validation.meshCount < 1 || fbxImported.validation.totalVertices < 3) {
      throw new Error(
        `FBXLoader failed to parse test FBX geometry (meshes=${fbxImported.validation.meshCount}, verts=${fbxImported.validation.totalVertices}).`
      );
    }

    let exportRejected = false;
    try {
      await engine.assetManager.exportFBX(fbxImported.root);
    } catch {
      exportRejected = true;
    }

    engine.assetManager.unloadAsset('fbx_ascii_test');

    if (!exportRejected) {
      throw new Error('FBX export succeeded unexpectedly without a registered IFBXExportAdapter.');
    }

    return `FBXMeshes=${fbxImported.validation.meshCount}, FBXVertices=${fbxImported.validation.totalVertices}, ExportGuardActive=true`;
  });

  await runCheck('resource_disposal', 'Complete Resource Disposal & Engine Shutdown', () => {
    const before = engine.runtime.resources.getSnapshot();
    engine.dispose();
    const after = engine.runtime.resources.getSnapshot();

    if (!engine.isDisposed() || engine.getLifecycleState() !== 'disposed') {
      throw new Error(`Engine state after dispose was '${engine.getLifecycleState()}'.`);
    }
    if (after.totalTracked !== 0) {
      throw new Error(`Resource leak detected: ${after.totalTracked} tracked resources remain.`);
    }

    return `TrackedBefore=${before.totalTracked}, TrackedAfter=${after.totalTracked}, TotalDisposed=${after.totalDisposed}`;
  });

  const passedChecks = checks.filter((c) => c.passed).length;
  return {
    passed: passedChecks === checks.length,
    totalChecks: checks.length,
    passedChecks,
    failedChecks: checks.length - passedChecks,
    environment: isBrowser ? 'browser' : 'headless',
    checks,
  };
}
