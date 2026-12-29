import * as THREE from 'three';
import type { IDisposable, ResourceUsageSnapshot } from '../types';

type ResourceCategory =
  | 'geometry'
  | 'material'
  | 'texture'
  | 'renderTarget'
  | 'mixer'
  | 'generic';

interface TrackedResourceEntry {
  id: string;
  category: ResourceCategory;
  scope: string;
  resource: IDisposable;
  disposed: boolean;
}

export class ResourceManager implements IDisposable {
  private readonly entries = new Map<string, TrackedResourceEntry>();
  private readonly scopeIndex = new Map<string, Set<string>>();
  private sequence = 0;
  private disposedCount = 0;

  public trackGeometry(
    geometry: THREE.BufferGeometry,
    scope = 'default',
    id?: string
  ): string {
    return this.register('geometry', geometry, scope, id);
  }

  public trackMaterial(
    material: THREE.Material,
    scope = 'default',
    id?: string
  ): string {
    return this.register('material', material, scope, id);
  }

  public trackTexture(
    texture: THREE.Texture,
    scope = 'default',
    id?: string
  ): string {
    return this.register('texture', texture, scope, id);
  }

  public trackRenderTarget(
    target: THREE.WebGLRenderTarget,
    scope = 'default',
    id?: string
  ): string {
    return this.register('renderTarget', target, scope, id);
  }

  public trackDisposable(
    resource: IDisposable,
    scope = 'default',
    id?: string
  ): string {
    return this.register('generic', resource, scope, id);
  }

  public trackObject3D(root: THREE.Object3D, scope = 'default'): string[] {
    const trackedIds: string[] = [];
    const seenMaterials = new Set<THREE.Material>();
    const seenGeometries = new Set<THREE.BufferGeometry>();
    const seenTextures = new Set<THREE.Texture>();

    root.traverse((obj) => {
      const meshLike = obj as THREE.Mesh;
      if (meshLike.geometry && !seenGeometries.has(meshLike.geometry)) {
        seenGeometries.add(meshLike.geometry);
        trackedIds.push(this.trackGeometry(meshLike.geometry, scope));
      }

      const rawMaterial = meshLike.material;
      if (rawMaterial) {
        const materials = Array.isArray(rawMaterial) ? rawMaterial : [rawMaterial];
        for (const mat of materials) {
          if (!mat || seenMaterials.has(mat)) continue;
          seenMaterials.add(mat);
          trackedIds.push(this.trackMaterial(mat, scope));

          const record = mat as unknown as Record<string, unknown>;
          for (const value of Object.values(record)) {
            if (value instanceof THREE.Texture && !seenTextures.has(value)) {
              seenTextures.add(value);
              trackedIds.push(this.trackTexture(value, scope));
            }
          }
        }
      }
    });

    return trackedIds;
  }

  public release(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.disposed) {
      return false;
    }

    entry.disposed = true;
    try {
      entry.resource.dispose();
    } finally {
      this.entries.delete(id);
      const scopeSet = this.scopeIndex.get(entry.scope);
      if (scopeSet) {
        scopeSet.delete(id);
        if (scopeSet.size === 0) {
          this.scopeIndex.delete(entry.scope);
        }
      }
      this.disposedCount += 1;
    }
    return true;
  }

  public releaseScope(scope: string): number {
    const ids = this.scopeIndex.get(scope);
    if (!ids) {
      return 0;
    }
    const copy = Array.from(ids);
    let released = 0;
    for (const id of copy) {
      if (this.release(id)) {
        released += 1;
      }
    }
    return released;
  }

  public getSnapshot(): ResourceUsageSnapshot {
    let geometries = 0;
    let materials = 0;
    let textures = 0;
    let renderTargets = 0;
    let mixers = 0;
    let generic = 0;

    for (const entry of this.entries.values()) {
      switch (entry.category) {
        case 'geometry':
          geometries += 1;
          break;
        case 'material':
          materials += 1;
          break;
        case 'texture':
          textures += 1;
          break;
        case 'renderTarget':
          renderTargets += 1;
          break;
        case 'mixer':
          mixers += 1;
          break;
        case 'generic':
          generic += 1;
          break;
      }
    }

    return {
      geometries,
      materials,
      textures,
      renderTargets,
      mixers,
      generic,
      totalTracked: this.entries.size,
      totalDisposed: this.disposedCount,
    };
  }

  public dispose(): void {
    const allIds = Array.from(this.entries.keys()).reverse();
    for (const id of allIds) {
      this.release(id);
    }
    this.scopeIndex.clear();
  }

  private register(
    category: ResourceCategory,
    resource: IDisposable,
    scope: string,
    explicitId?: string
  ): string {
    const id = explicitId ?? `${category}_${++this.sequence}`;
    if (this.entries.has(id)) {
      return id;
    }

    this.entries.set(id, {
      id,
      category,
      scope,
      resource,
      disposed: false,
    });

    let scopeSet = this.scopeIndex.get(scope);
    if (!scopeSet) {
      scopeSet = new Set<string>();
      this.scopeIndex.set(scope, scopeSet);
    }
    scopeSet.add(id);
    return id;
  }
}
