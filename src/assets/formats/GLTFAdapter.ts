import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { AssetValidationReport } from '../../types';

export interface GLTFExportOptions {
  binary?: boolean;
  onlyVisible?: boolean;
  trs?: boolean;
  animations?: THREE.AnimationClip[];
  maxTextureSize?: number;
}

export class GLTFAdapter {
  private readonly loader = new GLTFLoader();
  private readonly exporter = new GLTFExporter();

  public async loadFromUrl(url: string): Promise<GLTF> {
    return this.loader.loadAsync(url);
  }

  public async parseBuffer(
    data: ArrayBuffer | string,
    resourcePath = ''
  ): Promise<GLTF> {
    return this.loader.parseAsync(data, resourcePath);
  }

  public async exportSceneOrObject(
    input: THREE.Object3D | THREE.Object3D[],
    options: GLTFExportOptions = {}
  ): Promise<ArrayBuffer | Record<string, unknown>> {
    const exporterOptions: Parameters<GLTFExporter['parseAsync']>[1] = {
      binary: options.binary ?? true,
      onlyVisible: options.onlyVisible ?? false,
      trs: options.trs ?? false,
      animations: options.animations ?? [],
      ...(options.maxTextureSize !== undefined
        ? { maxTextureSize: options.maxTextureSize }
        : {}),
    };
    const result = await this.exporter.parseAsync(input, exporterOptions);
    return result as ArrayBuffer | Record<string, unknown>;
  }

  public static validateGLTFResult(
    root: THREE.Object3D,
    animations: THREE.AnimationClip[],
    format: 'glb' | 'gltf'
  ): AssetValidationReport {
    const errors: string[] = [];
    const warnings: string[] = [];

    let meshCount = 0;
    let skinnedMeshCount = 0;
    let morphTargetMeshCount = 0;
    let totalVertices = 0;
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();

    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshCount += 1;
        if (obj instanceof THREE.SkinnedMesh) {
          skinnedMeshCount += 1;
        }
        const pos = obj.geometry?.getAttribute('position');
        if (pos) {
          totalVertices += pos.count;
        } else {
          warnings.push(`Mesh '${obj.name || obj.uuid}' has no position attribute.`);
        }
        if (obj.morphTargetInfluences && obj.morphTargetInfluences.length > 0) {
          morphTargetMeshCount += 1;
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const mat of mats) {
          if (!mat) continue;
          materials.add(mat);
          const record = mat as unknown as Record<string, unknown>;
          for (const val of Object.values(record)) {
            if (val instanceof THREE.Texture) {
              textures.add(val);
            }
          }
        }
      }
    });

    if (meshCount === 0) {
      warnings.push('Imported glTF asset contains zero meshes.');
    }

    return {
      valid: errors.length === 0,
      format,
      meshCount,
      skinnedMeshCount,
      materialCount: materials.size,
      textureCount: textures.size,
      animationClipCount: animations.length,
      morphTargetMeshCount,
      totalVertices,
      errors,
      warnings,
    };
  }
}
