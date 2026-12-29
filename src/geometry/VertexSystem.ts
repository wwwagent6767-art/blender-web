import * as THREE from 'three';
import type {
  EdgeRecord,
  FaceRecord,
  GeometryValidationReport,
  Vec3Tuple,
  VertexRecord,
} from '../types';

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _cross = new THREE.Vector3();

export class VertexSystem {
  public static getVertexCount(geometry: THREE.BufferGeometry): number {
    const pos = geometry.getAttribute('position');
    return pos ? pos.count : 0;
  }

  public static getVertexPosition(
    geometry: THREE.BufferGeometry,
    index: number
  ): Vec3Tuple {
    const pos = geometry.getAttribute('position');
    if (!pos) {
      throw new Error('Geometry has no position attribute.');
    }
    if (index < 0 || index >= pos.count) {
      throw new RangeError(`Vertex index ${index} out of bounds (0..${pos.count - 1}).`);
    }
    return [pos.getX(index), pos.getY(index), pos.getZ(index)];
  }

  public static setVertexPosition(
    geometry: THREE.BufferGeometry,
    index: number,
    position: Vec3Tuple,
    recompute = true
  ): void {
    const pos = geometry.getAttribute('position');
    if (!pos) {
      throw new Error('Geometry has no position attribute.');
    }
    if (index < 0 || index >= pos.count) {
      throw new RangeError(`Vertex index ${index} out of bounds (0..${pos.count - 1}).`);
    }
    pos.setXYZ(index, position[0], position[1], position[2]);
    pos.needsUpdate = true;

    if (recompute) {
      geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
  }

  public static setPositionsBuffer(
    geometry: THREE.BufferGeometry,
    positions: Float32Array
  ): void {
    if (positions.length % 3 !== 0) {
      throw new Error('Positions Float32Array length must be a multiple of 3.');
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }

  public static setUVsBuffer(
    geometry: THREE.BufferGeometry,
    uvs: Float32Array
  ): void {
    if (uvs.length % 2 !== 0) {
      throw new Error('UVs Float32Array length must be a multiple of 2.');
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  public static getVertexRecord(
    geometry: THREE.BufferGeometry,
    index: number
  ): VertexRecord {
    const position = this.getVertexPosition(geometry, index);
    const normalAttr = geometry.getAttribute('normal');
    const uvAttr = geometry.getAttribute('uv');
    return {
      index,
      position,
      normal: normalAttr
        ? [normalAttr.getX(index), normalAttr.getY(index), normalAttr.getZ(index)]
        : null,
      uv: uvAttr ? [uvAttr.getX(index), uvAttr.getY(index)] : null,
    };
  }

  public static setIndexBuffer(
    geometry: THREE.BufferGeometry,
    indices: Uint16Array | Uint32Array | number[]
  ): void {
    if (Array.isArray(indices)) {
      const vertexCount = this.getVertexCount(geometry);
      const typed =
        vertexCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
      geometry.setIndex(new THREE.BufferAttribute(typed, 1));
    } else {
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    }
  }

  public static getIndexArray(geometry: THREE.BufferGeometry): Uint32Array {
    const idx = geometry.getIndex();
    if (idx) {
      const out = new Uint32Array(idx.count);
      for (let i = 0; i < idx.count; i++) {
        out[i] = idx.getX(i);
      }
      return out;
    }
    const count = this.getVertexCount(geometry);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      out[i] = i;
    }
    return out;
  }

  public static extractFaces(geometry: THREE.BufferGeometry): FaceRecord[] {
    const indices = this.getIndexArray(geometry);
    const triCount = Math.floor(indices.length / 3);
    const faces: FaceRecord[] = new Array(triCount);
    for (let f = 0; f < triCount; f++) {
      const base = f * 3;
      faces[f] = {
        index: f,
        vertices: [indices[base], indices[base + 1], indices[base + 2]],
      };
    }
    return faces;
  }

  public static extractEdges(geometry: THREE.BufferGeometry): EdgeRecord[] {
    const faces = this.extractFaces(geometry);
    const edgeMap = new Map<string, EdgeRecord>();

    const registerEdge = (u: number, v: number, faceIdx: number): void => {
      const a = Math.min(u, v);
      const b = Math.max(u, v);
      const key = `${a}_${b}`;
      let rec = edgeMap.get(key);
      if (!rec) {
        rec = { a, b, adjacentFaces: [] };
        edgeMap.set(key, rec);
      }
      rec.adjacentFaces.push(faceIdx);
    };

    for (const face of faces) {
      const [i0, i1, i2] = face.vertices;
      registerEdge(i0, i1, face.index);
      registerEdge(i1, i2, face.index);
      registerEdge(i2, i0, face.index);
    }

    return Array.from(edgeMap.values());
  }

  public static recomputeNormals(geometry: THREE.BufferGeometry): void {
    geometry.computeVertexNormals();
  }

  public static computeTangentsIfPossible(geometry: THREE.BufferGeometry): boolean {
    if (
      !geometry.getIndex() ||
      !geometry.getAttribute('position') ||
      !geometry.getAttribute('normal') ||
      !geometry.getAttribute('uv')
    ) {
      return false;
    }
    geometry.computeTangents();
    return true;
  }

  public static updateBounds(geometry: THREE.BufferGeometry): {
    boundingBox: THREE.Box3 | null;
    boundingSphere: THREE.Sphere | null;
  } {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return {
      boundingBox: geometry.boundingBox,
      boundingSphere: geometry.boundingSphere,
    };
  }

  public static validateGeometry(
    geometry: THREE.BufferGeometry
  ): GeometryValidationReport {
    const errors: string[] = [];
    const warnings: string[] = [];

    const posAttr = geometry.getAttribute('position');
    const normalAttr = geometry.getAttribute('normal');
    const uvAttr = geometry.getAttribute('uv');
    const indexAttr = geometry.getIndex();

    const hasPositions = Boolean(posAttr);
    const hasNormals = Boolean(normalAttr);
    const hasUVs = Boolean(uvAttr);
    const vertexCount = posAttr ? posAttr.count : 0;

    if (!hasPositions || vertexCount === 0) {
      errors.push('Missing or empty position attribute.');
    }
    if (!hasNormals) {
      warnings.push('Missing normal attribute; lighting may appear flat.');
    }
    if (!hasUVs) {
      warnings.push('Missing UV attribute; textured materials may not sample properly.');
    }

    let nonFiniteVertexCount = 0;
    if (posAttr) {
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i);
        const y = posAttr.getY(i);
        const z = posAttr.getZ(i);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          nonFiniteVertexCount += 1;
        }
      }
      if (nonFiniteVertexCount > 0) {
        errors.push(`Found ${nonFiniteVertexCount} vertices with non-finite coordinates.`);
      }
    }

    const indexCount = indexAttr ? indexAttr.count : vertexCount;
    const triangleCount = Math.floor(indexCount / 3);
    if (indexCount % 3 !== 0) {
      warnings.push(`Index count (${indexCount}) is not a multiple of 3.`);
    }

    let outOfBoundsIndexCount = 0;
    let degenerateTriangleCount = 0;

    if (posAttr && triangleCount > 0) {
      for (let t = 0; t < triangleCount; t++) {
        const base = t * 3;
        const i0 = indexAttr ? indexAttr.getX(base) : base;
        const i1 = indexAttr ? indexAttr.getX(base + 1) : base + 1;
        const i2 = indexAttr ? indexAttr.getX(base + 2) : base + 2;

        if (
          i0 < 0 ||
          i0 >= vertexCount ||
          i1 < 0 ||
          i1 >= vertexCount ||
          i2 < 0 ||
          i2 >= vertexCount
        ) {
          outOfBoundsIndexCount += 1;
          continue;
        }

        if (i0 === i1 || i1 === i2 || i2 === i0) {
          degenerateTriangleCount += 1;
          continue;
        }

        _v0.fromBufferAttribute(posAttr, i0);
        _v1.fromBufferAttribute(posAttr, i1);
        _v2.fromBufferAttribute(posAttr, i2);
        _e1.subVectors(_v1, _v0);
        _e2.subVectors(_v2, _v0);
        _cross.crossVectors(_e1, _e2);
        if (_cross.lengthSq() <= 1e-12) {
          degenerateTriangleCount += 1;
        }
      }

      if (outOfBoundsIndexCount > 0) {
        errors.push(`Found ${outOfBoundsIndexCount} triangles with out-of-bounds indices.`);
      }
      if (degenerateTriangleCount > 0) {
        warnings.push(`Found ${degenerateTriangleCount} zero-area or degenerate triangles.`);
      }
    }

    return {
      valid: errors.length === 0,
      vertexCount,
      triangleCount,
      indexed: Boolean(indexAttr),
      hasPositions,
      hasNormals,
      hasUVs,
      nonFiniteVertexCount,
      outOfBoundsIndexCount,
      degenerateTriangleCount,
      warnings,
      errors,
    };
  }
}
