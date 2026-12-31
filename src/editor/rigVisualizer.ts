import * as THREE from 'three';
import type { RigFitResult, SurfaceRig } from './referenceRig';
import type { SurfaceHitRecord } from './surfaceTracker';

const _normal = new THREE.Vector3();
const _upRef = new THREE.Vector3(0, 1, 0);
const _tangentU = new THREE.Vector3();
const _tangentV = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();
const _localPos = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _box = new THREE.Box3();

export function disposeRigOverlay(group: THREE.Group | null): void {
  if (!group) return;
  group.traverse((child) => {
    const obj = child as THREE.Mesh | THREE.LineSegments | THREE.Line;
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m) => m.dispose());
      } else {
        obj.material.dispose();
      }
    }
  });
}

function getPatchSpan(mesh: THREE.Mesh, side: SurfaceHitRecord['side']): [number, number] {
  const posAttr = mesh.geometry.getAttribute('position');
  if (!mesh.geometry.boundingBox && posAttr) {
    mesh.geometry.computeBoundingBox();
  }
  if (mesh.geometry.boundingBox) {
    _box.copy(mesh.geometry.boundingBox);
  } else {
    _box.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  }
  _box.getSize(_boxSize);
  const sx = Math.max(_boxSize.x, 0.25);
  const sy = Math.max(_boxSize.y, 0.25);
  const sz = Math.max(_boxSize.z, 0.25);

  if (side === 'top' || side === 'bottom') return [sx * 0.92, sz * 0.92];
  if (side === 'left' || side === 'right') return [sz * 0.92, sy * 0.92];
  return [sx * 0.92, sy * 0.92];
}

export function buildSurfaceRigOverlay(
  mesh: THREE.Mesh,
  hit: SurfaceHitRecord,
  surfaceRig: SurfaceRig,
  fitResult: RigFitResult | null
): THREE.Group {
  const activeRig = fitResult ? fitResult.surfaceRig : surfaceRig;
  const isFitted = Boolean(fitResult);

  const root = new THREE.Group();
  root.name = '__adaptive_surface_rig';
  root.renderOrder = 997;

  // Build tangent frame in mesh local space
  if (hit.localNormal) {
    _normal.set(hit.localNormal[0], hit.localNormal[1], hit.localNormal[2]).normalize();
  } else {
    _normal.set(0, 0, 1);
  }
  _upRef.set(Math.abs(_normal.y) > 0.9 ? 0 : 0, Math.abs(_normal.y) > 0.9 ? 0 : 1, Math.abs(_normal.y) > 0.9 ? 1 : 0);
  _tangentU.crossVectors(_upRef, _normal).normalize();
  _tangentV.crossVectors(_normal, _tangentU).normalize();

  const [spanU, spanV] = getPatchSpan(mesh, hit.side);
  _localPos.set(hit.localPosition[0], hit.localPosition[1], hit.localPosition[2]);

  // Lift slightly off the surface to avoid Z-fighting
  const offsetDist = Math.max(0.014, Math.min(spanU, spanV) * 0.015);
  root.position.copy(_localPos).addScaledVector(_normal, offsetDist);

  _basisMat.makeBasis(_tangentU, _tangentV, _normal);
  root.quaternion.setFromRotationMatrix(_basisMat);

  // Map normalized node coordinates (0..1) centered around the anchor into local patch plane
  const toPlaneX = (u: number) => (u - activeRig.anchor.u) * spanU;
  const toPlaneY = (v: number) => (activeRig.anchor.v - v) * spanV;

  // 1. Patch bounds frame
  const bx0 = toPlaneX(activeRig.bounds.u0);
  const bx1 = toPlaneX(activeRig.bounds.u1);
  const by0 = toPlaneY(activeRig.bounds.v0);
  const by1 = toPlaneY(activeRig.bounds.v1);

  const borderGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(bx0, by0, 0),
    new THREE.Vector3(bx1, by0, 0),
    new THREE.Vector3(bx1, by1, 0),
    new THREE.Vector3(bx0, by1, 0),
    new THREE.Vector3(bx0, by0, 0),
  ]);
  const borderMat = new THREE.LineBasicMaterial({
    color: isFitted ? 0x52e5a0 : 0xf0a36d,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });
  const borderLine = new THREE.Line(borderGeo, borderMat);
  borderLine.renderOrder = 997;
  root.add(borderLine);

  // 2. Subtle translucent patch fill
  const patchW = Math.max(Math.abs(bx1 - bx0), 0.001);
  const patchH = Math.max(Math.abs(by1 - by0), 0.001);
  const fillGeo = new THREE.PlaneGeometry(patchW, patchH);
  const fillMat = new THREE.MeshBasicMaterial({
    color: isFitted ? 0x3b82f6 : 0xf0a36d,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  });
  const fillMesh = new THREE.Mesh(fillGeo, fillMat);
  fillMesh.position.set((bx0 + bx1) * 0.5, (by0 + by1) * 0.5, -0.001);
  fillMesh.renderOrder = 996;
  root.add(fillMesh);

  // 3. Structural lattice edges (vertical parent links + horizontal row links)
  const nodeMap = new Map(activeRig.nodes.map((n) => [n.id, n]));
  const edgePoints: THREE.Vector3[] = [];
  for (const node of activeRig.nodes) {
    if (node.parentId) {
      const parent = nodeMap.get(node.parentId);
      if (parent) {
        edgePoints.push(
          new THREE.Vector3(toPlaneX(parent.x), toPlaneY(parent.y), 0.002),
          new THREE.Vector3(toPlaneX(node.x), toPlaneY(node.y), 0.002)
        );
      }
    }
    const match = /^surface-(\d+)-(\d+)$/.exec(node.id);
    if (match) {
      const r = Number(match[1]);
      const c = Number(match[2]);
      const right = nodeMap.get(`surface-${r}-${c + 1}`);
      if (right) {
        edgePoints.push(
          new THREE.Vector3(toPlaneX(node.x), toPlaneY(node.y), 0.002),
          new THREE.Vector3(toPlaneX(right.x), toPlaneY(right.y), 0.002)
        );
      }
    }
  }

  if (edgePoints.length > 0) {
    const gridGeo = new THREE.BufferGeometry().setFromPoints(edgePoints);
    const gridMat = new THREE.LineBasicMaterial({
      color: isFitted ? 0x73c7ff : 0xffcfa0,
      depthTest: false,
      transparent: true,
      opacity: 0.78,
    });
    const gridLines = new THREE.LineSegments(gridGeo, gridMat);
    gridLines.renderOrder = 998;
    root.add(gridLines);
  }

  // 4. Node spheres (perimeter anchors vs interior joints)
  const nodeRadius = Math.max(0.015, Math.min(0.045, Math.min(spanU, spanV) * 0.024));
  const nodeGeo = new THREE.SphereGeometry(nodeRadius, 8, 6);
  const anchorMat = new THREE.MeshBasicMaterial({
    color: 0xffb35c,
    depthTest: false,
    transparent: true,
    opacity: 0.96,
  });
  const jointMat = new THREE.MeshBasicMaterial({
    color: isFitted ? 0x52e5a0 : 0x73c7ff,
    depthTest: false,
    transparent: true,
    opacity: 0.92,
  });

  for (const node of activeRig.nodes) {
    const dot = new THREE.Mesh(
      nodeGeo,
      node.role === 'surface-anchor' ? anchorMat : jointMat
    );
    dot.position.set(toPlaneX(node.x), toPlaneY(node.y), 0.005);
    dot.renderOrder = 999;
    root.add(dot);
  }

  // 5. Normal vector indicator pin at clicked anchor (origin of root)
  const normalLen = Math.max(0.18, Math.min(0.5, Math.min(spanU, spanV) * 0.28));
  const pinGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 0, normalLen),
  ]);
  const pinMat = new THREE.LineBasicMaterial({
    color: 0xff6b6b,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });
  const pinLine = new THREE.Line(pinGeo, pinMat);
  pinLine.renderOrder = 1000;
  root.add(pinLine);

  return root;
}
