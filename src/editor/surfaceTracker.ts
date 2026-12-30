import * as THREE from 'three';

export type SurfaceSide = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'curved' | 'unknown';

export interface SurfaceHitRecord {
  objectId: string;
  objectName: string;
  faceIndex: number | null;
  side: SurfaceSide;
  localPosition: [number, number, number];
  worldPosition: [number, number, number];
  localNormal: [number, number, number] | null;
  worldNormal: [number, number, number] | null;
  uv: [number, number] | null;
  region: { u: number; v: number; w: number };
  timestamp: number;
}

function dominantSide(normal: THREE.Vector3): SurfaceSide {
  const n = normal.clone().normalize();
  const axis = Math.max(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z));
  if (axis < 0.72) return 'curved';
  if (axis === Math.abs(n.y)) return n.y >= 0 ? 'top' : 'bottom';
  if (axis === Math.abs(n.x)) return n.x >= 0 ? 'right' : 'left';
  return n.z >= 0 ? 'front' : 'back';
}

export function createSurfaceHitRecord(
  hit: THREE.Intersection<THREE.Object3D>,
  camera: THREE.Camera,
  timestamp = Date.now(),
): SurfaceHitRecord | null {
  void camera;
  if (!(hit.object instanceof THREE.Mesh)) return null;
  const mesh = hit.object;
  mesh.updateMatrixWorld(true);
  const localPosition = mesh.worldToLocal(hit.point.clone());
  const localNormal = hit.face?.normal?.clone() ?? null;
  const worldNormal = localNormal?.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)).normalize() ?? null;
  const normal = localNormal ?? (worldNormal ? worldNormal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld).invert()).normalize() : null);
  const bounds = mesh.geometry.boundingBox?.clone() ?? new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute);
  const size = bounds.getSize(new THREE.Vector3());
  const safeRatio = (value: number, min: number, extent: number) => extent > 1e-8 ? THREE.MathUtils.clamp((value - min) / extent, 0, 1) : 0.5;
  return {
    objectId: mesh.uuid,
    objectName: mesh.name || 'Object',
    faceIndex: Number.isInteger(hit.faceIndex) ? hit.faceIndex! : null,
    side: normal ? dominantSide(normal) : 'unknown',
    localPosition: [localPosition.x, localPosition.y, localPosition.z],
    worldPosition: [hit.point.x, hit.point.y, hit.point.z],
    localNormal: normal ? [normal.x, normal.y, normal.z] : null,
    worldNormal: worldNormal ? [worldNormal.x, worldNormal.y, worldNormal.z] : null,
    uv: hit.uv ? [hit.uv.x, hit.uv.y] : null,
    region: {
      u: safeRatio(localPosition.x, bounds.min.x, size.x),
      v: safeRatio(localPosition.y, bounds.min.y, size.y),
      w: safeRatio(localPosition.z, bounds.min.z, size.z),
    },
    timestamp,
  };
}

export class SurfaceInteractionTracker {
  private readonly records = new Map<string, SurfaceHitRecord>();
  private readonly history: SurfaceHitRecord[] = [];
  constructor(private readonly maxHistory = 256) {
    if (!Number.isInteger(maxHistory) || maxHistory < 1) throw new RangeError('maxHistory must be a positive integer');
  }
  record(hit: THREE.Intersection<THREE.Object3D>, camera: THREE.Camera): SurfaceHitRecord | null {
    const record = createSurfaceHitRecord(hit, camera);
    if (!record) return null;
    this.records.set(record.objectId, record);
    this.history.push(record);
    if (this.history.length > this.maxHistory) this.history.splice(0, this.history.length - this.maxHistory);
    return record;
  }
  getLatest(objectId: string): SurfaceHitRecord | null { return this.records.get(objectId) ?? null; }
  getHistory(): readonly SurfaceHitRecord[] { return this.history; }
  clearObject(objectId: string): void { this.records.delete(objectId); }
  clear(): void { this.records.clear(); this.history.length = 0; }
}
