import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { IDisposable, Vec3Tuple } from '../types';

export type CameraProjectionMode = 'perspective' | 'orthographic';

export interface CameraManagerOptions {
  fov?: number;
  near?: number;
  far?: number;
  aspect?: number;
  orthoFrustumSize?: number;
  initialPosition?: Vec3Tuple;
  initialTarget?: Vec3Tuple;
}

const _targetPosScratch = new THREE.Vector3();
const _targetLookScratch = new THREE.Vector3();

export class CameraManager implements IDisposable {
  public readonly perspectiveCamera: THREE.PerspectiveCamera;
  public readonly orthographicCamera: THREE.OrthographicCamera;
  private activeMode: CameraProjectionMode = 'perspective';
  private orthoFrustumSize: number;
  private aspect: number;
  private controls: OrbitControls | null = null;
  private readonly lookAtTarget = new THREE.Vector3(0, 0, 0);

  private transitionActive = false;
  private readonly goalPosition = new THREE.Vector3();
  private readonly goalTarget = new THREE.Vector3();
  private transitionLambda = 8;

  constructor(options: CameraManagerOptions = {}) {
    this.aspect = options.aspect ?? 16 / 9;
    this.orthoFrustumSize = options.orthoFrustumSize ?? 12;
    const near = options.near ?? 0.1;
    const far = options.far ?? 1000;

    this.perspectiveCamera = new THREE.PerspectiveCamera(
      options.fov ?? 50,
      this.aspect,
      near,
      far
    );

    const halfW = (this.orthoFrustumSize * this.aspect) / 2;
    const halfH = this.orthoFrustumSize / 2;
    this.orthographicCamera = new THREE.OrthographicCamera(
      -halfW,
      halfW,
      halfH,
      -halfH,
      near,
      far
    );

    const initPos = options.initialPosition ?? [6, 4.5, 8];
    const initTarget = options.initialTarget ?? [0, 0.75, 0];
    this.lookAtTarget.set(initTarget[0], initTarget[1], initTarget[2]);

    this.perspectiveCamera.position.set(initPos[0], initPos[1], initPos[2]);
    this.perspectiveCamera.lookAt(this.lookAtTarget);

    this.orthographicCamera.position.copy(this.perspectiveCamera.position);
    this.orthographicCamera.lookAt(this.lookAtTarget);
  }

  public getActiveCamera(): THREE.Camera {
    return this.activeMode === 'perspective'
      ? this.perspectiveCamera
      : this.orthographicCamera;
  }

  public getMode(): CameraProjectionMode {
    return this.activeMode;
  }

  public setMode(mode: CameraProjectionMode): THREE.Camera {
    if (this.activeMode === mode) {
      return this.getActiveCamera();
    }
    const prev = this.getActiveCamera();
    this.activeMode = mode;
    const next = this.getActiveCamera();
    next.position.copy(prev.position);
    next.quaternion.copy(prev.quaternion);
    next.updateMatrixWorld();

    if (this.controls) {
      this.controls.object = next;
      this.controls.update();
    }
    return next;
  }

  public attachControls(
    domElement: HTMLElement,
    isSoftwareWebGL = false
  ): OrbitControls {
    this.detachControls();
    const controls = new OrbitControls(this.getActiveCamera(), domElement);
    controls.target.copy(this.lookAtTarget);
    controls.enableDamping = !isSoftwareWebGL;
    controls.dampingFactor = 0.06;
    controls.addEventListener('start', this.cancelTransition);
    controls.update();
    this.controls = controls;
    return controls;
  }

  public detachControls(): void {
    if (!this.controls) return;
    this.controls.removeEventListener('start', this.cancelTransition);
    this.controls.dispose();
    this.controls = null;
  }

  public setAspect(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.aspect = width / height;
    this.perspectiveCamera.aspect = this.aspect;
    this.perspectiveCamera.updateProjectionMatrix();

    const halfW = (this.orthoFrustumSize * this.aspect) / 2;
    const halfH = this.orthoFrustumSize / 2;
    this.orthographicCamera.left = -halfW;
    this.orthographicCamera.right = halfW;
    this.orthographicCamera.top = halfH;
    this.orthographicCamera.bottom = -halfH;
    this.orthographicCamera.updateProjectionMatrix();
  }

  public transitionTo(
    position: Vec3Tuple,
    target: Vec3Tuple,
    lambda = 8
  ): void {
    this.goalPosition.set(position[0], position[1], position[2]);
    this.goalTarget.set(target[0], target[1], target[2]);
    this.transitionLambda = lambda;
    this.transitionActive = true;
  }

  public readonly cancelTransition = (): void => {
    this.transitionActive = false;
  };

  public update(deltaSeconds: number): void {
    const cam = this.getActiveCamera();
    if (this.transitionActive) {
      const lam = this.transitionLambda;
      _targetPosScratch.set(
        THREE.MathUtils.damp(cam.position.x, this.goalPosition.x, lam, deltaSeconds),
        THREE.MathUtils.damp(cam.position.y, this.goalPosition.y, lam, deltaSeconds),
        THREE.MathUtils.damp(cam.position.z, this.goalPosition.z, lam, deltaSeconds)
      );
      cam.position.copy(_targetPosScratch);

      _targetLookScratch.set(
        THREE.MathUtils.damp(this.lookAtTarget.x, this.goalTarget.x, lam, deltaSeconds),
        THREE.MathUtils.damp(this.lookAtTarget.y, this.goalTarget.y, lam, deltaSeconds),
        THREE.MathUtils.damp(this.lookAtTarget.z, this.goalTarget.z, lam, deltaSeconds)
      );
      this.lookAtTarget.copy(_targetLookScratch);
      this.controls?.target.copy(this.lookAtTarget);

      if (
        cam.position.distanceToSquared(this.goalPosition) < 1e-4 &&
        this.lookAtTarget.distanceToSquared(this.goalTarget) < 1e-4
      ) {
        cam.position.copy(this.goalPosition);
        this.lookAtTarget.copy(this.goalTarget);
        this.controls?.target.copy(this.goalTarget);
        this.transitionActive = false;
      }

      if (!this.controls) {
        cam.lookAt(this.lookAtTarget);
      }
    }

    if (this.controls) {
      this.controls.update();
    }
  }

  public dispose(): void {
    this.detachControls();
  }
}
