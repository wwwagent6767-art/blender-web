import * as THREE from 'three';
import type { Axis, ClipboardItem, TransformSnapshot } from './types';

export function captureTransform(object: THREE.Object3D): TransformSnapshot {
  return {
    position: [object.position.x, object.position.y, object.position.z],
    quaternion: [
      object.quaternion.x,
      object.quaternion.y,
      object.quaternion.z,
      object.quaternion.w,
    ],
    rotation: [object.rotation.x, object.rotation.y, object.rotation.z],
    scale: [object.scale.x, object.scale.y, object.scale.z],
  };
}

export function applyTransformSnapshot(
  object: THREE.Object3D,
  snapshot: TransformSnapshot,
): void {
  object.position.set(snapshot.position[0], snapshot.position[1], snapshot.position[2]);
  object.quaternion.set(
    snapshot.quaternion[0],
    snapshot.quaternion[1],
    snapshot.quaternion[2],
    snapshot.quaternion[3],
  );
  object.scale.set(snapshot.scale[0], snapshot.scale[1], snapshot.scale[2]);
  object.updateMatrixWorld(true);
}

export function transformsEqual(
  a: TransformSnapshot,
  b: TransformSnapshot,
  eps = 1e-5,
): boolean {
  const diffArr = (x: number[], y: number[]) =>
    x.some((val, i) => Math.abs(val - y[i]) > eps);
  return !(
    diffArr(a.position, b.position) ||
    diffArr(a.quaternion, b.quaternion) ||
    diffArr(a.scale, b.scale)
  );
}

export function cloneMaterialSafely(material: THREE.Material): THREE.Material {
  const cloned = material.clone();
  // Clone texture references only if not canvas-backed (canvas textures are cloned separately).
  return cloned;
}

export function cloneMeshDeep(
  source: THREE.Mesh,
  options: { offset?: THREE.Vector3; nameSuffix?: string; wireframe?: boolean } = {},
): THREE.Mesh {
  const sourceMaterials = Array.isArray(source.material) ? source.material : [source.material];
  const clonedMaterials = sourceMaterials.map((mat) => cloneMaterialSafely(mat));
  const duplicateMaterial = Array.isArray(source.material)
    ? clonedMaterials
    : clonedMaterials[0];

  const clonedGeometry = source.geometry.clone();
  clonedGeometry.computeBoundingBox();
  clonedGeometry.computeBoundingSphere();

  const duplicate = new THREE.Mesh(clonedGeometry, duplicateMaterial);
  duplicate.position.copy(source.position);
  duplicate.quaternion.copy(source.quaternion);
  duplicate.scale.copy(source.scale);
  duplicate.rotation.order = source.rotation.order;
  duplicate.castShadow = source.castShadow;
  duplicate.receiveShadow = source.receiveShadow;
  duplicate.visible = source.visible;

  if (options.offset) {
    duplicate.position.add(options.offset);
  }

  duplicate.name = options.nameSuffix
    ? `${source.name}${options.nameSuffix}`
    : `${source.name} copy`;

  // Shallow-copy safe metadata and isolate from merge/lock ownership.
  const nextUserData: Record<string, unknown> = { ...source.userData };
  delete nextUserData.sourceParts;
  delete nextUserData.mergeOwner;
  delete nextUserData.appliedText;
  delete nextUserData.appliedTextTextures;
  delete nextUserData.meshEditActive;
  nextUserData.isMergedMesh = false;
  nextUserData.locked = false;

  // Deep-clone painted/text canvases so editing the duplicate never mutates the original.
  const sourceCanvas = (source.userData.textCanvas ?? source.userData.paintCanvas) as
    | HTMLCanvasElement
    | undefined;
  if (sourceCanvas && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = sourceCanvas.width;
    canvas.height = sourceCanvas.height;
    canvas.getContext('2d')?.drawImage(sourceCanvas, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    clonedMaterials.forEach((mat) => {
      if ('map' in mat) {
        (mat as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial).map = texture;
        mat.needsUpdate = true;
      }
    });
    if (source.userData.isText) {
      nextUserData.textCanvas = canvas;
      nextUserData.textTexture = texture;
    } else {
      nextUserData.paintCanvas = canvas;
      nextUserData.paintTexture = texture;
    }
  }

  duplicate.userData = nextUserData;

  if (options.wireframe) {
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(duplicate.geometry),
      new THREE.LineBasicMaterial({ color: 0x9ed8ff, transparent: true, opacity: 0.8 }),
    );
    lines.name = '__mesh_wireframe';
    duplicate.add(lines);
  }

  duplicate.updateMatrixWorld(true);
  return duplicate;
}

export function serializeToClipboard(source: THREE.Mesh): ClipboardItem {
  const sourceMaterials = Array.isArray(source.material) ? source.material : [source.material];
  const materials = sourceMaterials.map((m) => m.clone());
  const userData: Record<string, unknown> = { ...source.userData };
  delete userData.sourceParts;
  delete userData.mergeOwner;
  delete userData.appliedText;
  delete userData.appliedTextTextures;
  delete userData.textCanvas;
  delete userData.textTexture;
  delete userData.paintCanvas;
  delete userData.paintTexture;
  userData.isMergedMesh = false;
  userData.locked = false;

  const canvas = (source.userData.textCanvas ?? source.userData.paintCanvas) as
    | HTMLCanvasElement
    | undefined;
  let canvasDataUrl: string | undefined;
  if (canvas && typeof canvas.toDataURL === 'function') {
    try {
      canvasDataUrl = canvas.toDataURL();
    } catch {
      canvasDataUrl = undefined;
    }
  }

  return {
    name: source.name,
    geometry: source.geometry.clone(),
    materials,
    transform: captureTransform(source),
    userData,
    canvasDataUrl,
  };
}

export function instantiateFromClipboard(
  item: ClipboardItem,
  offset: THREE.Vector3 = new THREE.Vector3(0.5, 0, 0.5),
  wireframe = false,
): THREE.Mesh {
  const materials = item.materials.map((m) => m.clone());
  const material = materials.length === 1 ? materials[0] : materials;
  const geometry = item.geometry.clone();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `${item.name} pasted`;
  applyTransformSnapshot(mesh, item.transform);
  mesh.position.add(offset);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData = { ...item.userData, locked: false, isMergedMesh: false };

  if (item.canvasDataUrl && typeof Image !== 'undefined' && typeof document !== 'undefined') {
    const img = new Image();
    img.src = item.canvasDataUrl;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width || 1024;
      canvas.height = img.height || 256;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      materials.forEach((m) => {
        if ('map' in m) {
          (m as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial).map = texture;
          m.needsUpdate = true;
        }
      });
      if (mesh.userData.isText) {
        mesh.userData.textCanvas = canvas;
        mesh.userData.textTexture = texture;
      } else {
        mesh.userData.paintCanvas = canvas;
        mesh.userData.paintTexture = texture;
      }
    };
  }

  if (wireframe) {
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({ color: 0x9ed8ff, transparent: true, opacity: 0.8 }),
    );
    lines.name = '__mesh_wireframe';
    mesh.add(lines);
  }

  mesh.updateMatrixWorld(true);
  return mesh;
}

export function disposeClipboardItem(item: ClipboardItem): void {
  item.geometry.dispose();
  item.materials.forEach((m) => m.dispose());
}

export function resetObjectTransform(
  object: THREE.Object3D,
  channels: { position?: boolean; rotation?: boolean; scale?: boolean } = {
    position: true,
    rotation: true,
    scale: true,
  },
): void {
  if (channels.position) object.position.set(0, 0, 0);
  if (channels.rotation) {
    object.rotation.set(0, 0, 0);
    object.quaternion.identity();
  }
  if (channels.scale) object.scale.set(1, 1, 1);
  object.updateMatrixWorld(true);
}

export function applyObjectTransform(
  mesh: THREE.Mesh,
  mode: 'scale' | 'rotation' | 'all' = 'all',
): { previousGeometry: THREE.BufferGeometry; previousTransform: TransformSnapshot } {
  const previousGeometry = mesh.geometry.clone();
  const previousTransform = captureTransform(mesh);

  const matrix = new THREE.Matrix4();
  if (mode === 'scale') {
    matrix.makeScale(mesh.scale.x, mesh.scale.y, mesh.scale.z);
    mesh.scale.set(1, 1, 1);
  } else if (mode === 'rotation') {
    matrix.makeRotationFromQuaternion(mesh.quaternion);
    mesh.quaternion.identity();
    mesh.rotation.set(0, 0, 0);
  } else {
    mesh.updateMatrix();
    matrix.copy(mesh.matrix);
    mesh.position.set(0, 0, 0);
    mesh.quaternion.identity();
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
  }

  mesh.geometry.applyMatrix4(matrix);
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingBox();
  mesh.geometry.computeBoundingSphere();

  const wire = mesh.getObjectByName('__mesh_wireframe');
  if (wire instanceof THREE.LineSegments) {
    wire.geometry.dispose();
    wire.geometry = new THREE.EdgesGeometry(mesh.geometry);
  }

  mesh.updateMatrixWorld(true);
  return { previousGeometry, previousTransform };
}

export function mirrorObjectAlongAxis(
  object: THREE.Object3D,
  axis: Axis,
  pivot?: THREE.Vector3,
): void {
  const center = pivot ?? new THREE.Vector3(0, 0, 0);
  if (axis === 'x') {
    object.position.x = center.x - (object.position.x - center.x);
    object.scale.x = -object.scale.x;
  } else if (axis === 'y') {
    object.position.y = center.y - (object.position.y - center.y);
    object.scale.y = -object.scale.y;
  } else {
    object.position.z = center.z - (object.position.z - center.z);
    object.scale.z = -object.scale.z;
  }
  object.updateMatrixWorld(true);
}

export function getObjectDimensions(mesh: THREE.Mesh): {
  length: number;
  breadth: number;
  height: number;
} {
  mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox;
  if (!bounds) return { length: 1, breadth: 1, height: 1 };
  const size = bounds.getSize(new THREE.Vector3());
  return {
    length: Math.abs(size.x * mesh.scale.x),
    breadth: Math.abs(size.z * mesh.scale.z),
    height: Math.abs(size.y * mesh.scale.y),
  };
}
