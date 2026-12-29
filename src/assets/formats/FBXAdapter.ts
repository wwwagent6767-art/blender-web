import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import type { AssetValidationReport } from '../../types';

export interface FBXExportResult {
  buffer: ArrayBuffer;
  warnings: string[];
}

export interface IFBXExportAdapter {
  readonly name: string;
  exportFBX(
    input: THREE.Object3D,
    animations?: THREE.AnimationClip[]
  ): Promise<FBXExportResult>;
}

export class FBXAdapter {
  private readonly loader = new FBXLoader();
  private exportAdapter: IFBXExportAdapter | null = null;

  public registerExportAdapter(adapter: IFBXExportAdapter): void {
    this.exportAdapter = adapter;
  }

  public hasExportAdapter(): boolean {
    return this.exportAdapter !== null;
  }

  public async loadFromUrl(url: string): Promise<THREE.Group> {
    return this.loader.loadAsync(url);
  }

  public parseBuffer(data: ArrayBuffer | string, resourcePath = ''): THREE.Group {
    const buffer =
      typeof data === 'string'
        ? (new TextEncoder().encode(data).buffer as ArrayBuffer)
        : data;
    return this.loader.parse(buffer, resourcePath);
  }

  public async exportFBX(
    input: THREE.Object3D,
    animations?: THREE.AnimationClip[]
  ): Promise<FBXExportResult> {
    if (!this.exportAdapter) {
      throw new Error(
        'FBX export is not implemented natively in Phase 1. Register an IFBXExportAdapter (or use GLB/GLTF export).'
      );
    }
    return this.exportAdapter.exportFBX(input, animations);
  }

  public static validateFBXGroup(root: THREE.Group): AssetValidationReport {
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
      warnings.push('Imported FBX asset contains zero meshes.');
    }

    return {
      valid: errors.length === 0,
      format: 'fbx',
      meshCount,
      skinnedMeshCount,
      materialCount: materials.size,
      textureCount: textures.size,
      animationClipCount: root.animations?.length ?? 0,
      morphTargetMeshCount,
      totalVertices,
      errors,
      warnings,
    };
  }
}
