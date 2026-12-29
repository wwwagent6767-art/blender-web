import * as THREE from 'three';
import * as theatreCoreNamespace from '@theatre/core';
import type { IProject, ISheet, ISheetObject } from '@theatre/core';
import type { IDisposable, Vec3Tuple } from '../types';

const theatreCore =
  (theatreCoreNamespace as unknown as { default?: typeof theatreCoreNamespace }).default ??
  theatreCoreNamespace;
const { getProject, onChange } = theatreCore;

export interface TheatreTransformProps {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
  opacity: number;
}

export interface TheatreKeyframeSample {
  time: number;
  position: Vec3Tuple;
  rotation: Vec3Tuple;
  scale: Vec3Tuple;
  opacity?: number;
}

export interface AuthoredObjectBinding {
  id: string;
  object3D: THREE.Object3D;
  sheetName: string;
  sheetObject: ISheetObject<{
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
    opacity: number;
  }>;
  keyframes: TheatreKeyframeSample[];
  unsubscribe: () => void;
}

interface StudioLike {
  initialize(opts?: { usePersistentStorage?: boolean }): void;
  ui: {
    hide(): void;
    restore(): void;
    isHidden: boolean;
  };
  transaction(
    fn: (api: {
      set: (pointer: unknown, value: unknown) => void;
    }) => void
  ): void;
}

let theatreStudioPromise: Promise<StudioLike | null> | null = null;
let studioInitialized = false;

export class AnimationAuthoring implements IDisposable {
  private project: IProject | null = null;
  private studio: StudioLike | null = null;
  private readonly sheets = new Map<string, ISheet>();
  private readonly bindings = new Map<string, AuthoredObjectBinding>();
  private sequencePlaying = false;
  private activeSheetName = 'DefaultSequence';
  private sequenceLength = 5;
  private initialized = false;
  private disposed = false;

  public async initialize(options: {
    projectId?: string;
    enableStudio?: boolean;
    hideStudioUI?: boolean;
  } = {}): Promise<void> {
    if (this.initialized) return;
    this.disposed = false;

    const projectId = options.projectId ?? 'AetherCore_Authoring';
    const shouldLoadStudio =
      (options.enableStudio ?? false) && typeof window !== 'undefined';

    if (shouldLoadStudio) {
      if (!theatreStudioPromise) {
        theatreStudioPromise = import('@theatre/studio')
          .then((mod) => (mod.default ?? mod) as unknown as StudioLike)
          .catch(() => null);
      }
      const loadedStudio = await theatreStudioPromise;
      if (loadedStudio) {
        if (!studioInitialized) {
          try {
            loadedStudio.initialize({ usePersistentStorage: false });
            studioInitialized = true;
          } catch {
            // Already initialized or running in frame
          }
        }
        if (options.hideStudioUI ?? true) {
          try {
            loadedStudio.ui.hide();
          } catch {
            // UI hide best-effort
          }
        }
        this.studio = loadedStudio;
      }
    }

    const defaultState = {
      definitionVersion: '0.4.0',
      revisionHistory: [],
      sheetsById: {},
    };
    this.project = getProject(projectId, { state: defaultState });
    await this.project.ready;

    this.getOrCreateSheet(this.activeSheetName);
    this.initialized = true;
  }

  public isInitialized(): boolean {
    return this.initialized && !this.disposed;
  }

  public isStudioLoaded(): boolean {
    return this.studio !== null;
  }

  public getOrCreateSheet(sheetName = 'DefaultSequence'): ISheet {
    if (!this.project) {
      throw new Error('AnimationAuthoring is not initialized.');
    }
    const safeName = sheetName.length >= 3 ? sheetName : `${sheetName}_Seq`;
    let sheet = this.sheets.get(safeName);
    if (!sheet) {
      sheet = this.project.sheet(safeName);
      this.sheets.set(safeName, sheet);
    }
    this.activeSheetName = safeName;
    return sheet;
  }

  public bindThreeObject(
    id: string,
    object3D: THREE.Object3D,
    sheetName = this.activeSheetName
  ): AuthoredObjectBinding {
    if (this.bindings.has(id)) {
      this.unbindThreeObject(id);
    }

    const sheet = this.getOrCreateSheet(sheetName);
    const sheetObject = sheet.object(id, {
      position: {
        x: object3D.position.x,
        y: object3D.position.y,
        z: object3D.position.z,
      },
      rotation: {
        x: object3D.rotation.x,
        y: object3D.rotation.y,
        z: object3D.rotation.z,
      },
      scale: {
        x: object3D.scale.x,
        y: object3D.scale.y,
        z: object3D.scale.z,
      },
      opacity: 1,
    });

    const unsubscribe = onChange(sheetObject.props, (values) => {
      object3D.position.set(values.position.x, values.position.y, values.position.z);
      object3D.rotation.set(values.rotation.x, values.rotation.y, values.rotation.z);
      object3D.scale.set(values.scale.x, values.scale.y, values.scale.z);
      object3D.updateMatrixWorld();
    });

    const binding: AuthoredObjectBinding = {
      id,
      object3D,
      sheetName: sheet.address.sheetId,
      sheetObject: sheetObject as unknown as AuthoredObjectBinding['sheetObject'],
      keyframes: [],
      unsubscribe,
    };

    this.bindings.set(id, binding);
    return binding;
  }

  public addKeyframeSample(id: string, sample: TheatreKeyframeSample): void {
    const binding = this.bindings.get(id);
    if (!binding) {
      throw new Error(`No authored Theatre binding '${id}'.`);
    }

    binding.keyframes.push(sample);
    binding.keyframes.sort((a, b) => a.time - b.time);

    if (sample.time > this.sequenceLength) {
      this.sequenceLength = sample.time;
    }

    if (this.studio) {
      try {
        const sheet = this.getOrCreateSheet(binding.sheetName);
        sheet.sequence.position = sample.time;
        this.studio.transaction(({ set }) => {
          set(binding.sheetObject.props.position, {
            x: sample.position[0],
            y: sample.position[1],
            z: sample.position[2],
          });
          set(binding.sheetObject.props.rotation, {
            x: sample.rotation[0],
            y: sample.rotation[1],
            z: sample.rotation[2],
          });
          set(binding.sheetObject.props.scale, {
            x: sample.scale[0],
            y: sample.scale[1],
            z: sample.scale[2],
          });
          if (sample.opacity !== undefined) {
            set(binding.sheetObject.props.opacity, sample.opacity);
          }
        });
      } catch {
        // Studio transaction fallback
      }
    }
  }

  public evaluateSampleAt(id: string, timeSeconds: number): TheatreTransformProps | null {
    const binding = this.bindings.get(id);
    if (!binding) return null;

    if (binding.keyframes.length === 0) {
      const v = binding.sheetObject.value;
      return {
        position: { ...v.position },
        rotation: { ...v.rotation },
        scale: { ...v.scale },
        opacity: v.opacity,
      };
    }

    const frames = binding.keyframes;
    if (timeSeconds <= frames[0].time) {
      const f = frames[0];
      return {
        position: { x: f.position[0], y: f.position[1], z: f.position[2] },
        rotation: { x: f.rotation[0], y: f.rotation[1], z: f.rotation[2] },
        scale: { x: f.scale[0], y: f.scale[1], z: f.scale[2] },
        opacity: f.opacity ?? 1,
      };
    }
    const last = frames[frames.length - 1];
    if (timeSeconds >= last.time) {
      return {
        position: { x: last.position[0], y: last.position[1], z: last.position[2] },
        rotation: { x: last.rotation[0], y: last.rotation[1], z: last.rotation[2] },
        scale: { x: last.scale[0], y: last.scale[1], z: last.scale[2] },
        opacity: last.opacity ?? 1,
      };
    }

    for (let i = 0; i < frames.length - 1; i++) {
      const a = frames[i];
      const b = frames[i + 1];
      if (timeSeconds >= a.time && timeSeconds <= b.time) {
        const span = Math.max(b.time - a.time, 1e-6);
        const t = (timeSeconds - a.time) / span;
        return {
          position: {
            x: THREE.MathUtils.lerp(a.position[0], b.position[0], t),
            y: THREE.MathUtils.lerp(a.position[1], b.position[1], t),
            z: THREE.MathUtils.lerp(a.position[2], b.position[2], t),
          },
          rotation: {
            x: THREE.MathUtils.lerp(a.rotation[0], b.rotation[0], t),
            y: THREE.MathUtils.lerp(a.rotation[1], b.rotation[1], t),
            z: THREE.MathUtils.lerp(a.rotation[2], b.rotation[2], t),
          },
          scale: {
            x: THREE.MathUtils.lerp(a.scale[0], b.scale[0], t),
            y: THREE.MathUtils.lerp(a.scale[1], b.scale[1], t),
            z: THREE.MathUtils.lerp(a.scale[2], b.scale[2], t),
          },
          opacity: THREE.MathUtils.lerp(a.opacity ?? 1, b.opacity ?? 1, t),
        };
      }
    }

    return null;
  }

  public setSequenceTime(
    timeSeconds: number,
    sheetName = this.activeSheetName
  ): void {
    const sheet = this.getOrCreateSheet(sheetName);
    sheet.sequence.position = timeSeconds;

    for (const binding of this.bindings.values()) {
      if (binding.sheetName !== sheet.address.sheetId) continue;
      if (binding.keyframes.length > 0 && !this.studio) {
        const evaluated = this.evaluateSampleAt(binding.id, timeSeconds);
        if (evaluated) {
          binding.object3D.position.set(
            evaluated.position.x,
            evaluated.position.y,
            evaluated.position.z
          );
          binding.object3D.rotation.set(
            evaluated.rotation.x,
            evaluated.rotation.y,
            evaluated.rotation.z
          );
          binding.object3D.scale.set(
            evaluated.scale.x,
            evaluated.scale.y,
            evaluated.scale.z
          );
          binding.object3D.updateMatrixWorld();
        }
      }
    }
  }

  public getSequenceTime(sheetName = this.activeSheetName): number {
    const sheet = this.sheets.get(sheetName);
    return sheet ? sheet.sequence.position : 0;
  }

  public playSequence(sheetName = this.activeSheetName): void {
    const sheet = this.getOrCreateSheet(sheetName);
    this.sequencePlaying = true;
    void sheet.sequence.play({ iterationCount: Infinity });
  }

  public pauseSequence(sheetName = this.activeSheetName): void {
    const sheet = this.sheets.get(sheetName);
    this.sequencePlaying = false;
    sheet?.sequence.pause();
  }

  public isSequencePlaying(): boolean {
    return this.sequencePlaying;
  }

  public update(deltaSeconds: number): void {
    if (!this.sequencePlaying || this.studio) {
      return;
    }
    const sheet = this.sheets.get(this.activeSheetName);
    if (!sheet) return;
    const nextTime =
      (sheet.sequence.position + deltaSeconds) % Math.max(this.sequenceLength, 0.001);
    this.setSequenceTime(nextTime, this.activeSheetName);
  }

  public bakeBindingToClip(
    bindingId: string,
    clipName = `${bindingId}_BakedClip`
  ): THREE.AnimationClip {
    const binding = this.bindings.get(bindingId);
    if (!binding) {
      throw new Error(`Cannot bake unknown authored binding '${bindingId}'.`);
    }

    const frames =
      binding.keyframes.length > 0
        ? binding.keyframes
        : [
            {
              time: 0,
              position: [
                binding.object3D.position.x,
                binding.object3D.position.y,
                binding.object3D.position.z,
              ] as Vec3Tuple,
              rotation: [
                binding.object3D.rotation.x,
                binding.object3D.rotation.y,
                binding.object3D.rotation.z,
              ] as Vec3Tuple,
              scale: [
                binding.object3D.scale.x,
                binding.object3D.scale.y,
                binding.object3D.scale.z,
              ] as Vec3Tuple,
            },
          ];

    const times: number[] = [];
    const posValues: number[] = [];
    const quatValues: number[] = [];
    const scaleValues: number[] = [];

    const euler = new THREE.Euler();
    const quat = new THREE.Quaternion();

    for (const f of frames) {
      times.push(f.time);
      posValues.push(f.position[0], f.position[1], f.position[2]);
      euler.set(f.rotation[0], f.rotation[1], f.rotation[2], 'XYZ');
      quat.setFromEuler(euler);
      quatValues.push(quat.x, quat.y, quat.z, quat.w);
      scaleValues.push(f.scale[0], f.scale[1], f.scale[2]);
    }

    const targetName = binding.object3D.name || binding.object3D.uuid;
    const duration = times.length > 0 ? times[times.length - 1] : 0;

    return new THREE.AnimationClip(clipName, duration, [
      new THREE.VectorKeyframeTrack(`${targetName}.position`, times, posValues),
      new THREE.QuaternionKeyframeTrack(
        `${targetName}.quaternion`,
        times,
        quatValues
      ),
      new THREE.VectorKeyframeTrack(`${targetName}.scale`, times, scaleValues),
    ]);
  }

  public unbindThreeObject(id: string): boolean {
    const binding = this.bindings.get(id);
    if (!binding) return false;
    binding.unsubscribe();
    this.bindings.delete(id);
    return true;
  }

  public getBindingCount(): number {
    return this.bindings.size;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sequencePlaying = false;
    for (const id of Array.from(this.bindings.keys())) {
      this.unbindThreeObject(id);
    }
    this.sheets.clear();
    this.project = null;
    this.initialized = false;
  }
}
