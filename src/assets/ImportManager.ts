import * as THREE from 'three';
import type { ImportedAssetResult } from '../types';
import { FBXAdapter } from './formats/FBXAdapter';
import { GLTFAdapter } from './formats/GLTFAdapter';

export type SupportedImportFormat = 'glb' | 'gltf' | 'fbx';

export class ImportManager {
  public readonly gltf = new GLTFAdapter();
  public readonly fbx = new FBXAdapter();
  private sequence = 0;

  public detectFormat(filenameOrUrl: string): SupportedImportFormat | 'unknown' {
    const clean = filenameOrUrl.split('?')[0].split('#')[0].toLowerCase();
    if (clean.endsWith('.glb')) return 'glb';
    if (clean.endsWith('.gltf')) return 'gltf';
    if (clean.endsWith('.fbx')) return 'fbx';
    return 'unknown';
  }

  public async importFromUrl(
    url: string,
    explicitFormat?: SupportedImportFormat,
    assetId?: string
  ): Promise<ImportedAssetResult> {
    const detected = explicitFormat ?? this.detectFormat(url);
    if (detected === 'unknown') {
      throw new Error(`Unsupported or unrecognized 3D asset format for URL '${url}'.`);
    }

    const id = assetId ?? `asset_${++this.sequence}`;
    if (detected === 'fbx') {
      const group = await this.fbx.loadFromUrl(url);
      const animations = group.animations ?? [];
      return {
        id,
        format: 'fbx',
        root: group,
        animations,
        cameras: [],
        validation: FBXAdapter.validateFBXGroup(group),
        metadata: { sourceUrl: url },
      };
    }

    const gltf = await this.gltf.loadFromUrl(url);
    const animations = gltf.animations ?? [];
    return {
      id,
      format: detected,
      root: gltf.scene,
      animations,
      cameras: gltf.cameras ?? [],
      validation: GLTFAdapter.validateGLTFResult(gltf.scene, animations, detected),
      metadata: {
        sourceUrl: url,
        assetMeta: gltf.asset,
      },
    };
  }

  public async importFromBuffer(
    data: ArrayBuffer | string,
    format: SupportedImportFormat,
    assetId?: string,
    resourcePath = ''
  ): Promise<ImportedAssetResult> {
    const id = assetId ?? `asset_${++this.sequence}`;

    if (format === 'fbx') {
      const group = this.fbx.parseBuffer(data, resourcePath);
      const animations = group.animations ?? [];
      return {
        id,
        format: 'fbx',
        root: group,
        animations,
        cameras: [],
        validation: FBXAdapter.validateFBXGroup(group),
        metadata: { sourceType: 'buffer' },
      };
    }

    const payload =
      format === 'gltf' && typeof data !== 'string'
        ? new TextDecoder().decode(data)
        : data;
    const gltf = await this.gltf.parseBuffer(payload, resourcePath);
    const animations = gltf.animations ?? [];

    return {
      id,
      format,
      root: gltf.scene,
      animations,
      cameras: gltf.cameras ?? [],
      validation: GLTFAdapter.validateGLTFResult(gltf.scene, animations, format),
      metadata: {
        sourceType: 'buffer',
        assetMeta: gltf.asset,
      },
    };
  }

  public async importFile(file: File): Promise<ImportedAssetResult> {
    const format = this.detectFormat(file.name);
    if (format === 'unknown') {
      throw new Error(`Unsupported file extension for '${file.name}'.`);
    }
    const buffer =
      format === 'gltf' ? await file.text() : await file.arrayBuffer();
    return this.importFromBuffer(buffer, format, `file_${file.name}`);
  }
}
