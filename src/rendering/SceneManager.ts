import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import type { IDisposable } from '../types';
import type { ResourceManager } from '../runtime/ResourceManager';
import type { Renderer } from './Renderer';

export interface SceneConfig {
  backgroundColor?: number;
  enableFog?: boolean;
  fogNear?: number;
  fogFar?: number;
  enableStudioEnvironment?: boolean;
  enableDefaultLights?: boolean;
}

export interface SceneNodeSummary {
  uuid: string;
  name: string;
  type: string;
  childrenCount: number;
}

export class SceneManager implements IDisposable {
  public readonly scene: THREE.Scene;
  private readonly resources: ResourceManager;
  private environmentTexture: THREE.Texture | null = null;
  private environmentResourceId: string | null = null;
  private readonly managedObjects = new Map<string, THREE.Object3D>();
  private disposed = false;

  constructor(resources: ResourceManager, config: SceneConfig = {}) {
    this.resources = resources;
    this.scene = new THREE.Scene();

    const bgColor = config.backgroundColor ?? 0x0f1218;
    this.scene.background = new THREE.Color(bgColor);

    if (config.enableFog ?? true) {
      this.scene.fog = new THREE.Fog(
        bgColor,
        config.fogNear ?? 30,
        config.fogFar ?? 140
      );
    }

    if (config.enableDefaultLights ?? true) {
      this.setupThreePointLighting(false);
    }
  }

  public initializeEnvironment(
    renderer: Renderer,
    enableStudioEnvironment = true
  ): void {
    if (!enableStudioEnvironment || this.environmentTexture) {
      return;
    }

    const webglRenderer = renderer.getWebGLRenderer();
    if (!webglRenderer) {
      return;
    }

    const pmremGenerator = new THREE.PMREMGenerator(webglRenderer);
    const roomEnvironment = new RoomEnvironment();
    const renderTarget = pmremGenerator.fromScene(roomEnvironment, 0.04);
    this.environmentTexture = renderTarget.texture;
    this.scene.environment = this.environmentTexture;
    this.environmentResourceId = this.resources.trackRenderTarget(
      renderTarget,
      'scene-environment'
    );
    roomEnvironment.dispose();
    pmremGenerator.dispose();

    if (!renderer.isSoftwareMode()) {
      this.addStudioSoftbox();
    }
  }

  private setupThreePointLighting(withSoftbox: boolean): void {
    const hemisphere = new THREE.HemisphereLight(0xd8e6ff, 0x1b2029, 0.65);
    hemisphere.name = 'Engine_HemisphereFill';
    hemisphere.position.set(0, 25, 0);
    this.scene.add(hemisphere);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.2);
    keyLight.name = 'Engine_KeyLight';
    keyLight.position.set(8, 14, 10);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 50;
    keyLight.shadow.camera.left = -12;
    keyLight.shadow.camera.right = 12;
    keyLight.shadow.camera.top = 12;
    keyLight.shadow.camera.bottom = -12;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x88b4ff, 0.9);
    rimLight.name = 'Engine_RimLight';
    rimLight.position.set(-10, 8, -10);
    this.scene.add(rimLight);

    if (withSoftbox) {
      this.addStudioSoftbox();
    }
  }

  private addStudioSoftbox(): void {
    if (this.scene.getObjectByName('Engine_StudioSoftbox')) {
      return;
    }
    RectAreaLightUniformsLib.init();
    const softbox = new THREE.RectAreaLight(0xffffff, 2.0, 6, 4);
    softbox.name = 'Engine_StudioSoftbox';
    softbox.position.set(0, 7, 5);
    softbox.lookAt(0, 0, 0);
    this.scene.add(softbox);
  }

  public addObject(object: THREE.Object3D, parent?: THREE.Object3D, scope = 'scene'): string {
    const targetParent = parent ?? this.scene;
    targetParent.add(object);
    this.managedObjects.set(object.uuid, object);
    this.resources.trackObject3D(object, scope);
    return object.uuid;
  }

  public removeObject(object: THREE.Object3D, disposeResources = true): boolean {
    if (!object.parent) {
      return false;
    }
    object.parent.remove(object);
    this.managedObjects.delete(object.uuid);

    if (disposeResources) {
      this.disposeObjectSubtree(object);
    }
    return true;
  }

  public reparentObject(object: THREE.Object3D, newParent: THREE.Object3D): void {
    newParent.attach(object);
  }

  public findByUuid(uuid: string): THREE.Object3D | undefined {
    return this.managedObjects.get(uuid) ?? this.scene.getObjectByProperty('uuid', uuid);
  }

  public findByName(name: string): THREE.Object3D | undefined {
    return this.scene.getObjectByName(name);
  }

  public getHierarchySummary(): SceneNodeSummary[] {
    const nodes: SceneNodeSummary[] = [];
    this.scene.traverse((obj) => {
      nodes.push({
        uuid: obj.uuid,
        name: obj.name || '(unnamed)',
        type: obj.type,
        childrenCount: obj.children.length,
      });
    });
    return nodes;
  }

  public disposeObjectSubtree(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const meshLike = obj as THREE.Mesh;
      if (meshLike.geometry) {
        meshLike.geometry.dispose();
      }
      if (meshLike.material) {
        const mats = Array.isArray(meshLike.material)
          ? meshLike.material
          : [meshLike.material];
        for (const mat of mats) {
          if (!mat) continue;
          const record = mat as unknown as Record<string, unknown>;
          for (const val of Object.values(record)) {
            if (val instanceof THREE.Texture) {
              val.dispose();
            }
          }
          mat.dispose();
        }
      }
    });
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    if (this.environmentResourceId) {
      this.resources.release(this.environmentResourceId);
      this.environmentResourceId = null;
    }
    this.environmentTexture = null;
    this.scene.environment = null;

    const children = [...this.scene.children];
    for (const child of children) {
      this.disposeObjectSubtree(child);
      this.scene.remove(child);
    }
    this.managedObjects.clear();
  }
}
