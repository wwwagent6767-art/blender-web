import * as THREE from 'three';
import type { ObjectCollection } from './types';

/**
 * Checks whether `candidateAncestor` is equal to or an ancestor of `object`.
 */
export function isAncestorOf(candidateAncestor: THREE.Object3D, object: THREE.Object3D): boolean {
  let cursor: THREE.Object3D | null = object;
  while (cursor) {
    if (cursor === candidateAncestor) return true;
    cursor = cursor.parent;
  }
  return false;
}

/**
 * Reparents `child` under `parent` while preserving its world-space transform.
 * Returns false if the operation would create a cycle.
 */
export function setParentKeepWorld(
  child: THREE.Object3D,
  parent: THREE.Object3D,
): boolean {
  if (child === parent || isAncestorOf(child, parent)) {
    return false;
  }
  child.updateWorldMatrix(true, false);
  parent.updateWorldMatrix(true, false);
  parent.attach(child);
  child.userData.parentId = parent.uuid;
  child.updateMatrixWorld(true);
  return true;
}

/**
 * Detaches `child` from its current parent back to `scene` (or root) while preserving world transform.
 */
export function unparentKeepWorld(
  child: THREE.Object3D,
  scene: THREE.Scene,
): boolean {
  if (!child.parent || child.parent === scene) return false;
  child.updateWorldMatrix(true, false);
  scene.attach(child);
  delete child.userData.parentId;
  child.updateMatrixWorld(true);
  return true;
}

/**
 * Safely detaches all children of `parent` back to `newParent` (default `scene`)
 * before deleting `parent`, preserving their world transforms.
 */
export function reassignChildrenBeforeDelete(
  parent: THREE.Object3D,
  allObjects: THREE.Mesh[],
  newParent: THREE.Object3D,
): THREE.Mesh[] {
  const children = allObjects.filter((obj) => obj.userData.parentId === parent.uuid || obj.parent === parent);
  children.forEach((child) => {
    child.updateWorldMatrix(true, false);
    newParent.updateWorldMatrix(true, false);
    newParent.attach(child);
    if (newParent instanceof THREE.Scene) {
      delete child.userData.parentId;
    } else {
      child.userData.parentId = newParent.uuid;
    }
    child.updateMatrixWorld(true);
  });
  return children;
}

/**
 * Groups selected objects under a newly created lightweight group mesh (empty proxy with small box geometry
 * invisible to shadows, or real Group handle) positioned at their median center.
 * Using a THREE.Mesh with tiny hidden helper geometry keeps it seamlessly compatible with flat Mesh arrays,
 * selection, gizmos, outliner, and undo/redo!
 */
export function createGroupForObjects(
  members: THREE.Mesh[],
  scene: THREE.Scene,
  name = 'Group',
): { group: THREE.Mesh; previousParents: Map<THREE.Mesh, THREE.Object3D | null> } {
  if (members.length === 0) throw new Error('Cannot create an empty group.');

  const center = new THREE.Vector3();
  const temp = new THREE.Vector3();
  members.forEach((m) => {
    m.updateWorldMatrix(true, false);
    m.getWorldPosition(temp);
    center.add(temp);
  });
  center.multiplyScalar(1 / members.length);

  const groupGeo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
  const groupMat = new THREE.MeshBasicMaterial({
    color: 0xffb36b,
    wireframe: true,
    transparent: true,
    opacity: 0.65,
    depthTest: false,
  });
  const group = new THREE.Mesh(groupGeo, groupMat);
  group.name = name;
  group.position.copy(center);
  group.userData.isGroup = true;
  group.castShadow = false;
  group.receiveShadow = false;
  scene.add(group);
  group.updateMatrixWorld(true);

  const previousParents = new Map<THREE.Mesh, THREE.Object3D | null>();
  // Only reparent top-level members (skip those whose ancestor is also in members)
  const memberSet = new Set(members);
  members.forEach((member) => {
    let ancestorSelected = false;
    let p = member.parent;
    while (p) {
      if (memberSet.has(p as THREE.Mesh)) {
        ancestorSelected = true;
        break;
      }
      p = p.parent;
    }
    if (!ancestorSelected) {
      previousParents.set(member, member.parent);
      group.attach(member);
      member.userData.parentId = group.uuid;
      member.updateMatrixWorld(true);
    }
  });

  return { group, previousParents };
}

/**
 * Ungroups a group object: detaches all direct children back to `scene` (or the group's parent),
 * keeping their world transforms intact.
 */
export function ungroupObjects(
  group: THREE.Mesh,
  allObjects: THREE.Mesh[],
  scene: THREE.Scene,
): THREE.Mesh[] {
  const targetParent = group.parent ?? scene;
  const released = reassignChildrenBeforeDelete(group, allObjects, targetParent);
  return released;
}

/**
 * Reorders an object one step up (-1) or down (+1) in the flat object list.
 */
export function reorderObjectInList<T>(
  list: T[],
  item: T,
  direction: -1 | 1,
): T[] {
  const idx = list.indexOf(item);
  if (idx === -1) return list;
  const target = idx + direction;
  if (target < 0 || target >= list.length) return list;
  const next = [...list];
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  return next;
}

/**
 * Computes hierarchy depth for tree rendering in the outliner.
 */
export function getHierarchyDepth(
  mesh: THREE.Mesh,
  byId: Map<string, THREE.Mesh>,
): number {
  let depth = 0;
  let currentId = mesh.userData.parentId as string | undefined;
  const visited = new Set<string>([mesh.uuid]);
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const parent = byId.get(currentId);
    if (!parent) break;
    depth++;
    currentId = parent.userData.parentId as string | undefined;
  }
  return depth;
}

/**
 * Orders objects in parent-first depth-first order so the outliner displays a clean tree.
 */
export function sortObjectsAsHierarchyTree(objects: THREE.Mesh[]): Array<{ mesh: THREE.Mesh; depth: number }> {
  const byId = new Map<string, THREE.Mesh>();
  objects.forEach((m) => byId.set(m.uuid, m));

  const childrenMap = new Map<string, THREE.Mesh[]>();
  const roots: THREE.Mesh[] = [];

  objects.forEach((mesh) => {
    const parentId = mesh.userData.parentId as string | undefined;
    if (parentId && byId.has(parentId) && parentId !== mesh.uuid) {
      const list = childrenMap.get(parentId) ?? [];
      list.push(mesh);
      childrenMap.set(parentId, list);
    } else {
      roots.push(mesh);
    }
  });

  const out: Array<{ mesh: THREE.Mesh; depth: number }> = [];
  const visited = new Set<string>();
  const visit = (node: THREE.Mesh, depth: number) => {
    if (visited.has(node.uuid)) return;
    visited.add(node.uuid);
    out.push({ mesh: node, depth });
    const children = childrenMap.get(node.uuid);
    if (children) children.forEach((child) => visit(child, depth + 1));
  };
  roots.forEach((root) => visit(root, 0));
  objects.forEach((m) => { if (!visited.has(m.uuid)) visit(m, 0); });
  return out;
}

// --- Collection helpers ---
let collectionSeq = 1;

export function createCollection(name?: string, color = '#e5a05d'): ObjectCollection {
  const id = `col_${Date.now()}_${collectionSeq++}`;
  return {
    id,
    name: name ?? `Collection ${collectionSeq}`,
    color,
    visible: true,
    locked: false,
    memberIds: [],
  };
}

export function addMembersToCollection(
  collections: ObjectCollection[],
  collectionId: string,
  memberIds: string[],
): ObjectCollection[] {
  return collections.map((col) => {
    if (col.id !== collectionId) return col;
    return {
      ...col,
      memberIds: Array.from(new Set([...col.memberIds, ...memberIds])),
    };
  });
}

export function removeMembersFromCollection(
  collections: ObjectCollection[],
  collectionId: string,
  memberIds: string[],
): ObjectCollection[] {
  const removeSet = new Set(memberIds);
  return collections.map((col) => {
    if (col.id !== collectionId) return col;
    return {
      ...col,
      memberIds: col.memberIds.filter((id) => !removeSet.has(id)),
    };
  });
}
