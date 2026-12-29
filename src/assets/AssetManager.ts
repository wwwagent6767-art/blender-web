import type * as THREE from 'three';
import type { IDisposable, ImportedAssetResult } from '../types';
import type { ResourceManager } from '../runtime/ResourceManager';
import type { SceneManager } from '../rendering/SceneManager';
import type { AnimationPlayback } from '../animation/AnimationPlayback';
import { ExportManager, type ExportBinaryResult } from './ExportManager';
import { ImportManager, type SupportedImportFormat } from './ImportManager';
import type { GLTFExportOptions } from './formats/GLTFAdapter';
import type { IFBXExportAdapter } from './formats/FBXAdapter';

export interface AssetLoadOptions {
  addToScene?: boolean;
  registerAnimations?: boolean;
  assetId?: string;
}

export class AssetManager implements IDisposable {
  public readonly importer = new ImportManager();
  public readonly exporter = new ExportManager(
    this.importer.gltf,
    this.importer.fbx
  );

  private readonly resources: ResourceManager;
  private readonly sceneManager: SceneManager;
  private readonly playback: AnimationPlayback;
  private readonly loadedAssets = new Map<string, ImportedAssetResult>();

  constructor(
    resources: ResourceManager,
    sceneManager: SceneManager,
    playback: AnimationPlayback
  ) {
    this.resources = resources;
    this.sceneManager = sceneManager;
    this.playback = playback;
  }

  public async loadFromUrl(
    url: string,
    format?: SupportedImportFormat,
    options: AssetLoadOptions = {}
  ): Promise<ImportedAssetResult> {
    const result = await this.importer.importFromUrl(url, format, options.assetId);
    return this.finalizeImportedAsset(result, options);
  }

  public async loadFromBuffer(
    data: ArrayBuffer | string,
    format: SupportedImportFormat,
    options: AssetLoadOptions = {},
    resourcePath = ''
  ): Promise<ImportedAssetResult> {
    const result = await this.importer.importFromBuffer(
      data,
      format,
      options.assetId,
      resourcePath
    );
    return this.finalizeImportedAsset(result, options);
  }

  public async loadFromFile(
    file: File,
    options: AssetLoadOptions = {}
  ): Promise<ImportedAssetResult> {
    const result = await this.importer.importFile(file);
    return this.finalizeImportedAsset(result, options);
  }

  private finalizeImportedAsset(
    result: ImportedAssetResult,
    options: AssetLoadOptions
  ): ImportedAssetResult {
    const scope = `asset:${result.id}`;
    this.resources.trackObject3D(result.root, scope);

    if (options.addToScene ?? true) {
      this.sceneManager.addObject(result.root, undefined, scope);
    }

    if ((options.registerAnimations ?? true) && result.animations.length > 0) {
      this.playback.registerTarget(result.id, result.root, result.animations);
    }

    this.loadedAssets.set(result.id, result);
    return result;
  }

  public async exportGLB(
    input: THREE.Object3D | THREE.Object3D[] = this.sceneManager.scene,
    options: Omit<GLTFExportOptions, 'binary'> = {}
  ): Promise<ExportBinaryResult> {
    return this.exporter.exportGLB(input, options);
  }

  public async exportGLTF(
    input: THREE.Object3D | THREE.Object3D[] = this.sceneManager.scene,
    options: Omit<GLTFExportOptions, 'binary'> = {}
  ): Promise<ExportBinaryResult> {
    return this.exporter.exportGLTF(input, options);
  }

  public registerFBXExportAdapter(adapter: IFBXExportAdapter): void {
    this.exporter.registerFBXExportAdapter(adapter);
  }

  public async exportFBX(
    input: THREE.Object3D,
    animations?: THREE.AnimationClip[]
  ): Promise<ExportBinaryResult> {
    return this.exporter.exportFBX(input, animations);
  }

  public getAsset(id: string): ImportedAssetResult | undefined {
    return this.loadedAssets.get(id);
  }

  public getLoadedAssetCount(): number {
    return this.loadedAssets.size;
  }

  public unloadAsset(id: string): boolean {
    const asset = this.loadedAssets.get(id);
    if (!asset) return false;

    this.playback.unregisterTarget(id);
    if (asset.root.parent) {
      asset.root.parent.remove(asset.root);
    }
    this.resources.releaseScope(`asset:${id}`);
    this.loadedAssets.delete(id);
    return true;
  }

  public dispose(): void {
    for (const id of Array.from(this.loadedAssets.keys())) {
      this.unloadAsset(id);
    }
    this.loadedAssets.clear();
  }
}
