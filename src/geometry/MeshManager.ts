import * as THREE from 'three';
import type { IDisposable, QuatTuple, TransformData, Vec3Tuple } from '../types';
import type { ResourceManager } from '../runtime/ResourceManager';
import type { SceneManager } from '../rendering/SceneManager';

export interface MaterialOptions {
  color?: number;
  roughness?: number;
  metalness?: number;
  clearcoat?: number;
  opacity?: number;
  transparent?: boolean;
  wireframe?: boolean;
  vertexColors?: boolean;
}

export interface MeshCreateOptions {
  name?: string;
  geometry: THREE.BufferGeometry;
  material?: THREE.Material;
  materialOptions?: MaterialOptions;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  scale?: Vec3Tuple;
  castShadow?: boolean;
  receiveShadow?: boolean;
  parent?: THREE.Object3D;
}

const _raycaster = new THREE.Raycaster();
const _ndcScratch = new THREE.Vector2();

export class MeshManager implements IDisposable {
  private readonly sceneManager: SceneManager;
  private readonly resources: ResourceManager;
  private readonly meshes = new Map<string, THREE.Object3D>();

  constructor(sceneManager: SceneManager, resources: ResourceManager) {
    this.sceneManager = sceneManager;
    this.resources = resources;
  }

  public createStandardMaterial(
    options: MaterialOptions = {},
    scope = 'materials'
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: options.color ?? 0xcfd6e6,
      roughness: options.roughness ?? 0.45,
      metalness: options.metalness ?? 0.15,
      opacity: options.opacity ?? 1,
      transparent: options.transparent ?? false,
      wireframe: options.wireframe ?? false,
      vertexColors: options.vertexColors ?? false,
    });
    this.resources.trackMaterial(mat, scope);
    return mat;
  }

  public createPhysicalMaterial(
    options: MaterialOptions = {},
    scope = 'materials'
  ): THREE.MeshPhysicalMaterial {
    const mat = new THREE.MeshPhysicalMaterial({
      color: options.color ?? 0xcfd6e6,
      roughness: options.roughness ?? 0.25,
      metalness: options.metalness ?? 0.3,
      clearcoat: options.clearcoat ?? 0.4,
      opacity: options.opacity ?? 1,
      transparent: options.transparent ?? false,
      wireframe: options.wireframe ?? false,
      vertexColors: options.vertexColors ?? false,
    });
    this.resources.trackMaterial(mat, scope);
    return mat;
  }

  public createMesh(options: MeshCreateOptions): THREE.Mesh {
    const material =
      options.material ?? this.createStandardMaterial(options.materialOptions);
    const mesh = new THREE.Mesh(options.geometry, material);

    if (options.name) mesh.name = options.name;
    if (options.position) {
      mesh.position.set(options.position[0], options.position[1], options.position[2]);
    }
    if (options.rotation) {
      mesh.rotation.set(options.rotation[0], options.rotation[1], options.rotation[2]);
    }
    if (options.scale) {
      mesh.scale.set(options.scale[0], options.scale[1], options.scale[2]);
    }
    mesh.castShadow = options.castShadow ?? true;
    mesh.receiveShadow = options.receiveShadow ?? true;

    this.sceneManager.addObject(mesh, options.parent, 'meshes');
    this.meshes.set(mesh.uuid, mesh);
    return mesh;
  }

  public createGroup(name: string, parent?: THREE.Object3D): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    this.sceneManager.addObject(group, parent, 'groups');
    this.meshes.set(group.uuid, group);
    return group;
  }

  public setTransform(
    object: THREE.Object3D,
    transform: Partial<TransformData>
  ): void {
    if (transform.position) {
      object.position.set(
        transform.position[0],
        transform.position[1],
        transform.position[2]
      );
    }
    if (transform.quaternion) {
      object.quaternion.set(
        transform.quaternion[0],
        transform.quaternion[1],
        transform.quaternion[2],
        transform.quaternion[3]
      );
    }
    if (transform.scale) {
      object.scale.set(transform.scale[0], transform.scale[1], transform.scale[2]);
    }
    object.updateMatrixWorld(true);
  }

  public getTransform(object: THREE.Object3D): TransformData {
    return {
      position: [object.position.x, object.position.y, object.position.z],
      quaternion: [
        object.quaternion.x,
        object.quaternion.y,
        object.quaternion.z,
        object.quaternion.w,
      ] as QuatTuple,
      scale: [object.scale.x, object.scale.y, object.scale.z],
    };
  }

  public getWorldBoundingBox(object: THREE.Object3D): THREE.Box3 {
    object.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(object);
  }

  public raycastFromNDC(
    ndcX: number,
    ndcY: number,
    camera: THREE.Camera,
    targets: THREE.Object3D[]
  ): THREE.Intersection[] {
    _ndcScratch.set(ndcX, ndcY);
    _raycaster.setFromCamera(_ndcScratch, camera);
    return _raycaster.intersectObjects(targets, true);
  }

  public removeObject(object: THREE.Object3D, disposeResources = true): boolean {
    this.meshes.delete(object.uuid);
    return this.sceneManager.removeObject(object, disposeResources);
  }

  public dispose(): void {
    this.meshes.clear();
  }
}
