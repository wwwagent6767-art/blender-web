import Module from 'manifold-3d';
import * as THREE from 'three';

export interface ManifoldGeometryReport {
  valid: boolean;
  status: string;
  vertexCount: number;
  triangleCount: number;
  volume: number | null;
  engine: 'manifold-3d-wasm';
}

let wasmPromise: Promise<Awaited<ReturnType<typeof Module>>> | null = null;

async function getManifoldWasm(): Promise<Awaited<ReturnType<typeof Module>>> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      let wasm: Awaited<ReturnType<typeof Module>>;
      if (typeof window !== 'undefined') {
        const { default: wasmUrl } = await import('manifold-3d/manifold.wasm?url');
        wasm = await Module({ locateFile: () => wasmUrl });
      } else {
        wasm = await Module();
      }
      await wasm.setup();
      return wasm;
    })().catch((error) => {
      wasmPromise = null;
      throw error;
    });
  }
  return wasmPromise;
}

function toManifoldMesh(geometry: THREE.BufferGeometry, wasm: Awaited<ReturnType<typeof Module>>) {
  const position = geometry.getAttribute('position');
  if (!position || position.itemSize !== 3 || position.count < 3) {
    throw new Error('Mesh requires at least three 3D vertices.');
  }
  const vertProperties = new Float32Array(position.count * 3);
  const point = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    if (![point.x, point.y, point.z].every(Number.isFinite)) {
      throw new Error('Mesh contains non-finite vertex coordinates.');
    }
    vertProperties[i * 3] = point.x;
    vertProperties[i * 3 + 1] = point.y;
    vertProperties[i * 3 + 2] = point.z;
  }

  let triVerts: Uint32Array;
  if (geometry.index) {
    const index = geometry.index;
    if (index.count % 3 !== 0) throw new Error('Indexed mesh does not contain complete triangles.');
    triVerts = new Uint32Array(index.count);
    for (let i = 0; i < index.count; i++) {
      const value = index.getX(i);
      if (!Number.isInteger(value) || value < 0 || value >= position.count) {
        throw new Error('Mesh contains an invalid triangle index.');
      }
      triVerts[i] = value;
    }
  } else {
    if (position.count % 3 !== 0) throw new Error('Non-indexed mesh does not contain complete triangles.');
    triVerts = new Uint32Array(position.count);
    for (let i = 0; i < position.count; i++) triVerts[i] = i;
  }

  const input = new wasm.Mesh({
    numProp: 3,
    vertProperties,
    triVerts,
    runIndex: new Uint32Array([0]),
    runOriginalID: new Uint32Array([0]),
  });
  return input.merge();
}

/**
 * Validates a closed solid with Manifold's WASM kernel. Input geometry is never
 * mutated. Open surfaces are reported as non-solids; they are not silently
 * capped or replaced. Mesh.merge() welds coincident vertices, not arbitrary
 * holes or broken topology.
 */
export async function inspectManifoldGeometry(
  geometry: THREE.BufferGeometry,
): Promise<ManifoldGeometryReport> {
  let cleanup: (() => void) | undefined;
  try {
    const wasm = await getManifoldWasm();
    const manifold = new wasm.Manifold(toManifoldMesh(geometry, wasm));
    cleanup = () => manifold.delete();
    const empty = manifold.isEmpty();
    const triangleCount = manifold.numTri();
    const vertexCount = manifold.numVert();
    const volume = empty ? 0 : manifold.volume();
    if (!empty) manifold.getMesh(); // force lazy evaluation and surface kernel errors
    return {
      valid: !empty && triangleCount > 0 && Number.isFinite(volume) && volume > 0,
      status: String(manifold.status()),
      vertexCount,
      triangleCount,
      volume: Number.isFinite(volume) ? volume : null,
      engine: 'manifold-3d-wasm',
    };
  } catch (error) {
    return {
      valid: false,
      status: error instanceof Error ? error.message : String(error),
      vertexCount: 0,
      triangleCount: 0,
      volume: null,
      engine: 'manifold-3d-wasm',
    };
  } finally {
    cleanup?.();
  }
}
