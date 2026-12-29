import * as THREE from 'three';
import type { IDisposable, Vec3Tuple } from '../types';

export interface BoneDescriptor {
  name: string;
  position?: Vec3Tuple;
  rotation?: Vec3Tuple;
  children?: BoneDescriptor[];
}

export interface SkeletonRigResult {
  rootBone: THREE.Bone;
  bones: THREE.Bone[];
  skeleton: THREE.Skeleton;
}

export interface SkinningValidationReport {
  valid: boolean;
  vertexCount: number;
  hasSkinIndex: boolean;
  hasSkinWeight: boolean;
  unnormalizedVertices: number;
  outOfRangeBoneIndices: number;
  errors: string[];
}

export type BoneRetargetMapping = Record<string, string>;

export interface IKChainDescriptor {
  id: string;
  rootBoneName: string;
  midBoneName?: string;
  effectorBoneName: string;
  targetPosition: THREE.Vector3;
  polePosition?: THREE.Vector3;
  weight: number;
}

export interface IIKSolver {
  readonly name: string;
  solve(skeleton: THREE.Skeleton, chain: IKChainDescriptor): void;
}

export class SkeletonManager implements IDisposable {
  private readonly rigs = new Map<string, SkeletonRigResult>();
  private readonly ikSolvers = new Map<string, IIKSolver>();
  private readonly activeChains = new Map<
    string,
    { skeletonId: string; solverName: string; chain: IKChainDescriptor }
  >();

  public buildSkeletonFromHierarchy(
    id: string,
    rootDescriptor: BoneDescriptor
  ): SkeletonRigResult {
    const bones: THREE.Bone[] = [];

    const buildNode = (desc: BoneDescriptor, parent?: THREE.Bone): THREE.Bone => {
      const bone = new THREE.Bone();
      bone.name = desc.name;
      if (desc.position) {
        bone.position.set(desc.position[0], desc.position[1], desc.position[2]);
      }
      if (desc.rotation) {
        bone.rotation.set(desc.rotation[0], desc.rotation[1], desc.rotation[2]);
      }
      if (parent) {
        parent.add(bone);
      }
      bones.push(bone);
      if (desc.children) {
        for (const child of desc.children) {
          buildNode(child, bone);
        }
      }
      return bone;
    };

    const rootBone = buildNode(rootDescriptor);
    rootBone.updateMatrixWorld(true);
    const skeleton = new THREE.Skeleton(bones);
    skeleton.calculateInverses();

    const rig: SkeletonRigResult = { rootBone, bones, skeleton };
    this.rigs.set(id, rig);
    return rig;
  }

  public createSkinnedMesh(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    rig: SkeletonRigResult,
    name = 'SkinnedMesh'
  ): THREE.SkinnedMesh {
    const skinnedMesh = new THREE.SkinnedMesh(geometry, material);
    skinnedMesh.name = name;
    skinnedMesh.add(rig.rootBone);
    skinnedMesh.bind(rig.skeleton);
    return skinnedMesh;
  }

  public validateSkinningAttributes(
    geometry: THREE.BufferGeometry,
    boneCount: number
  ): SkinningValidationReport {
    const errors: string[] = [];
    const posAttr = geometry.getAttribute('position');
    const skinIndex = geometry.getAttribute('skinIndex');
    const skinWeight = geometry.getAttribute('skinWeight');
    const vertexCount = posAttr ? posAttr.count : 0;

    if (!skinIndex) {
      errors.push('Missing skinIndex attribute.');
    }
    if (!skinWeight) {
      errors.push('Missing skinWeight attribute.');
    }

    let unnormalizedVertices = 0;
    let outOfRangeBoneIndices = 0;

    if (skinIndex && skinWeight) {
      for (let i = 0; i < skinIndex.count; i++) {
        const w0 = skinWeight.getX(i);
        const w1 = skinWeight.getY(i);
        const w2 = skinWeight.getZ(i);
        const w3 = skinWeight.getW(i);
        const sum = w0 + w1 + w2 + w3;
        if (Math.abs(sum - 1) > 0.02) {
          unnormalizedVertices += 1;
        }

        const indices = [
          skinIndex.getX(i),
          skinIndex.getY(i),
          skinIndex.getZ(i),
          skinIndex.getW(i),
        ];
        const weights = [w0, w1, w2, w3];
        for (let k = 0; k < 4; k++) {
          if (weights[k] > 0 && (indices[k] < 0 || indices[k] >= boneCount)) {
            outOfRangeBoneIndices += 1;
          }
        }
      }
      if (outOfRangeBoneIndices > 0) {
        errors.push(`Found ${outOfRangeBoneIndices} out-of-range bone indices.`);
      }
    }

    return {
      valid: errors.length === 0,
      vertexCount,
      hasSkinIndex: Boolean(skinIndex),
      hasSkinWeight: Boolean(skinWeight),
      unnormalizedVertices,
      outOfRangeBoneIndices,
      errors,
    };
  }

  public getBoneByName(
    skeleton: THREE.Skeleton,
    boneName: string
  ): THREE.Bone | undefined {
    return skeleton.getBoneByName(boneName);
  }

  public attachObjectToBone(
    skeleton: THREE.Skeleton,
    boneName: string,
    attachment: THREE.Object3D
  ): boolean {
    const bone = this.getBoneByName(skeleton, boneName);
    if (!bone) return false;
    bone.add(attachment);
    return true;
  }

  public resetToBindPose(skeleton: THREE.Skeleton): void {
    skeleton.pose();
  }

  public retargetAnimationClip(
    sourceClip: THREE.AnimationClip,
    targetClipName: string,
    boneMapping: BoneRetargetMapping
  ): THREE.AnimationClip {
    const remappedTracks: THREE.KeyframeTrack[] = [];

    for (const track of sourceClip.tracks) {
      const dotIdx = track.name.indexOf('.');
      const nodeName = dotIdx >= 0 ? track.name.slice(0, dotIdx) : track.name;
      const propertyPath = dotIdx >= 0 ? track.name.slice(dotIdx) : '';

      const targetBone = boneMapping[nodeName];
      if (!targetBone) {
        continue;
      }

      const clonedTrack = track.clone();
      clonedTrack.name = `${targetBone}${propertyPath}`;
      remappedTracks.push(clonedTrack);
    }

    return new THREE.AnimationClip(
      targetClipName,
      sourceClip.duration,
      remappedTracks,
      sourceClip.blendMode
    );
  }

  public registerIKSolver(solver: IIKSolver): void {
    this.ikSolvers.set(solver.name, solver);
  }

  public registerIKChain(
    skeletonId: string,
    solverName: string,
    chain: IKChainDescriptor
  ): void {
    if (!this.rigs.has(skeletonId)) {
      throw new Error(`Unknown skeleton rig '${skeletonId}'.`);
    }
    if (!this.ikSolvers.has(solverName)) {
      throw new Error(`Unknown IK solver '${solverName}'.`);
    }
    this.activeChains.set(chain.id, { skeletonId, solverName, chain });
  }

  public solveIKChains(): void {
    for (const entry of this.activeChains.values()) {
      const rig = this.rigs.get(entry.skeletonId);
      const solver = this.ikSolvers.get(entry.solverName);
      if (rig && solver && entry.chain.weight > 0) {
        solver.solve(rig.skeleton, entry.chain);
      }
    }
  }

  public getRig(id: string): SkeletonRigResult | undefined {
    return this.rigs.get(id);
  }

  public dispose(): void {
    for (const rig of this.rigs.values()) {
      rig.skeleton.dispose();
    }
    this.rigs.clear();
    this.ikSolvers.clear();
    this.activeChains.clear();
  }
}
