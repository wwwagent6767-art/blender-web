import type * as THREE from 'three';
import type { FBXAdapter, IFBXExportAdapter } from './formats/FBXAdapter';
import type { GLTFAdapter, GLTFExportOptions } from './formats/GLTFAdapter';

export interface ExportBinaryResult {
  format: 'glb' | 'gltf' | 'fbx';
  data: ArrayBuffer | string;
  mimeType: string;
  byteLength: number;
  warnings: string[];
}

export class ExportManager {
  private readonly gltf: GLTFAdapter;
  private readonly fbx: FBXAdapter;

  constructor(gltf: GLTFAdapter, fbx: FBXAdapter) {
    this.gltf = gltf;
    this.fbx = fbx;
  }

  public async exportGLB(
    input: THREE.Object3D | THREE.Object3D[],
    options: Omit<GLTFExportOptions, 'binary'> = {}
  ): Promise<ExportBinaryResult> {
    const buffer = (await this.gltf.exportSceneOrObject(input, {
      ...options,
      binary: true,
    })) as ArrayBuffer;

    return {
      format: 'glb',
      data: buffer,
      mimeType: 'model/gltf-binary',
      byteLength: buffer.byteLength,
      warnings: [],
    };
  }

  public async exportGLTF(
    input: THREE.Object3D | THREE.Object3D[],
    options: Omit<GLTFExportOptions, 'binary'> = {}
  ): Promise<ExportBinaryResult> {
    const json = (await this.gltf.exportSceneOrObject(input, {
      ...options,
      binary: false,
    })) as Record<string, unknown>;
    const text = JSON.stringify(json, null, 2);

    return {
      format: 'gltf',
      data: text,
      mimeType: 'model/gltf+json',
      byteLength: new TextEncoder().encode(text).byteLength,
      warnings: [],
    };
  }

  public registerFBXExportAdapter(adapter: IFBXExportAdapter): void {
    this.fbx.registerExportAdapter(adapter);
  }

  public isFBXExportSupported(): boolean {
    return this.fbx.hasExportAdapter();
  }

  public async exportFBX(
    input: THREE.Object3D,
    animations?: THREE.AnimationClip[]
  ): Promise<ExportBinaryResult> {
    const res = await this.fbx.exportFBX(input, animations);
    return {
      format: 'fbx',
      data: res.buffer,
      mimeType: 'application/octet-stream',
      byteLength: res.buffer.byteLength,
      warnings: res.warnings,
    };
  }
}
