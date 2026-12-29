import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { IDisposable, Vec3Tuple } from '../types';
import type { ResourceManager } from '../runtime/ResourceManager';
import { VertexSystem } from './VertexSystem';

export interface CustomGeometryData {
  positions: Float32Array;
  indices?: Uint16Array | Uint32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  colors?: Float32Array;
}

export class GeometryManager implements IDisposable {
  private readonly resources: ResourceManager;
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  private sequence = 0;

  constructor(resources: ResourceManager) {
    this.resources = resources;
  }

  public registerGeometry(
    geometry: THREE.BufferGeometry,
    name?: string,
    scope = 'geometry'
  ): string {
    const id = name ?? `geo_${++this.sequence}`;
    this.geometries.set(id, geometry);
    this.resources.trackGeometry(geometry, scope, `geo_res_${id}`);
    return id;
  }

  public getGeometry(id: string): THREE.BufferGeometry | undefined {
    return this.geometries.get(id);
  }

  public createBox(
    width = 1,
    height = 1,
    depth = 1,
    segments: Vec3Tuple = [1, 1, 1],
    name?: string
  ): THREE.BoxGeometry {
    const geo = new THREE.BoxGeometry(
      width,
      height,
      depth,
      segments[0],
      segments[1],
      segments[2]
    );
    this.registerGeometry(geo, name);
    return geo;
  }

  public createSphere(
    radius = 0.5,
    widthSegments = 32,
    heightSegments = 24,
    name?: string
  ): THREE.SphereGeometry {
    const geo = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
    this.registerGeometry(geo, name);
    return geo;
  }

  public createCylinder(
    radiusTop = 0.5,
    radiusBottom = 0.5,
    height = 1,
    radialSegments = 24,
    heightSegments = 1,
    name?: string
  ): THREE.CylinderGeometry {
    const geo = new THREE.CylinderGeometry(
      radiusTop,
      radiusBottom,
      height,
      radialSegments,
      heightSegments
    );
    this.registerGeometry(geo, name);
    return geo;
  }

  public createCapsule(
    radius = 0.4,
    length = 1,
    capSegments = 8,
    radialSegments = 16,
    name?: string
  ): THREE.CapsuleGeometry {
    const geo = new THREE.CapsuleGeometry(
      radius,
      length,
      capSegments,
      radialSegments
    );
    this.registerGeometry(geo, name);
    return geo;
  }

  public createPlane(
    width = 10,
    height = 10,
    widthSegments = 1,
    heightSegments = 1,
    name?: string
  ): THREE.PlaneGeometry {
    const geo = new THREE.PlaneGeometry(
      width,
      height,
      widthSegments,
      heightSegments
    );
    this.registerGeometry(geo, name);
    return geo;
  }

  public createTorus(
    radius = 1,
    tube = 0.3,
    radialSegments = 16,
    tubularSegments = 48,
    name?: string
  ): THREE.TorusGeometry {
    const geo = new THREE.TorusGeometry(
      radius,
      tube,
      radialSegments,
      tubularSegments
    );
    this.registerGeometry(geo, name);
    return geo;
  }

  public createCustom(
    data: CustomGeometryData,
    name?: string
  ): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    VertexSystem.setPositionsBuffer(geo, data.positions);

    if (data.indices) {
      VertexSystem.setIndexBuffer(geo, data.indices);
    }
    if (data.uvs) {
      VertexSystem.setUVsBuffer(geo, data.uvs);
    }
    if (data.colors) {
      geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    }
    if (data.normals) {
      geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    } else {
      VertexSystem.recomputeNormals(geo);
    }

    VertexSystem.updateBounds(geo);
    this.registerGeometry(geo, name);
    return geo;
  }

  public cloneGeometry(
    source: THREE.BufferGeometry,
    name?: string
  ): THREE.BufferGeometry {
    const cloned = source.clone();
    this.registerGeometry(cloned, name);
    return cloned;
  }

  public merge(
    geometries: THREE.BufferGeometry[],
    useGroups = false,
    name?: string
  ): THREE.BufferGeometry {
    const merged = BufferGeometryUtils.mergeGeometries(geometries, useGroups);
    if (!merged) {
      throw new Error('Failed to merge geometries; check matching attributes.');
    }
    VertexSystem.updateBounds(merged);
    this.registerGeometry(merged, name);
    return merged;
  }

  public disposeGeometry(id: string): boolean {
    const geo = this.geometries.get(id);
    if (!geo) return false;
    this.geometries.delete(id);
    return this.resources.release(`geo_res_${id}`);
  }

  public dispose(): void {
    for (const geo of this.geometries.values()) {
      geo.dispose();
    }
    this.geometries.clear();
  }
}
