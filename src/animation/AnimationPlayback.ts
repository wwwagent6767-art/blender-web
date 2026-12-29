import * as THREE from 'three';
import type { IDisposable } from '../types';

export type AnimationLoopMode = 'repeat' | 'once' | 'pingpong';

export interface PlayClipOptions {
  loop?: AnimationLoopMode;
  repetitions?: number;
  fadeInSeconds?: number;
  weight?: number;
  timeScale?: number;
  clampWhenFinished?: boolean;
}

export interface MixerEntry {
  id: string;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  clips: Map<string, THREE.AnimationClip>;
  actions: Map<string, THREE.AnimationAction>;
  activeClipName: string | null;
}

export interface KeyframeTrackSpec {
  targetPath: string;
  type: 'vector' | 'quaternion' | 'number';
  times: number[];
  values: number[];
}

export class AnimationPlayback implements IDisposable {
  private readonly mixers = new Map<string, MixerEntry>();
  private globalTimeScale = 1;
  private paused = false;

  public registerTarget(
    id: string,
    root: THREE.Object3D,
    clips: THREE.AnimationClip[] = []
  ): MixerEntry {
    if (this.mixers.has(id)) {
      this.unregisterTarget(id);
    }

    const mixer = new THREE.AnimationMixer(root);
    const entry: MixerEntry = {
      id,
      root,
      mixer,
      clips: new Map(),
      actions: new Map(),
      activeClipName: null,
    };

    for (const clip of clips) {
      this.addClipToEntry(entry, clip);
    }

    this.mixers.set(id, entry);
    return entry;
  }

  public addClip(targetId: string, clip: THREE.AnimationClip): THREE.AnimationAction {
    const entry = this.requireEntry(targetId);
    return this.addClipToEntry(entry, clip);
  }

  private addClipToEntry(
    entry: MixerEntry,
    clip: THREE.AnimationClip
  ): THREE.AnimationAction {
    entry.clips.set(clip.name, clip);
    const action = entry.mixer.clipAction(clip);
    entry.actions.set(clip.name, action);
    return action;
  }

  public createClipFromSpecs(
    name: string,
    duration: number,
    specs: KeyframeTrackSpec[]
  ): THREE.AnimationClip {
    const tracks: THREE.KeyframeTrack[] = specs.map((spec) => {
      switch (spec.type) {
        case 'vector':
          return new THREE.VectorKeyframeTrack(
            spec.targetPath,
            spec.times,
            spec.values
          );
        case 'quaternion':
          return new THREE.QuaternionKeyframeTrack(
            spec.targetPath,
            spec.times,
            spec.values
          );
        case 'number':
        default:
          return new THREE.NumberKeyframeTrack(
            spec.targetPath,
            spec.times,
            spec.values
          );
      }
    });
    return new THREE.AnimationClip(name, duration, tracks);
  }

  public createMorphTargetClip(
    name: string,
    mesh: THREE.Mesh,
    morphIndex: number,
    times: number[],
    weights: number[]
  ): THREE.AnimationClip {
    const track = new THREE.NumberKeyframeTrack(
      `${mesh.name || mesh.uuid}.morphTargetInfluences[${morphIndex}]`,
      times,
      weights
    );
    const duration = times.length > 0 ? times[times.length - 1] : -1;
    return new THREE.AnimationClip(name, duration, [track]);
  }

  public play(
    targetId: string,
    clipName: string,
    options: PlayClipOptions = {}
  ): THREE.AnimationAction {
    const entry = this.requireEntry(targetId);
    const action = entry.actions.get(clipName);
    if (!action) {
      throw new Error(`Clip '${clipName}' is not registered on target '${targetId}'.`);
    }

    const loopMode =
      options.loop === 'once'
        ? THREE.LoopOnce
        : options.loop === 'pingpong'
          ? THREE.LoopPingPong
          : THREE.LoopRepeat;
    action.setLoop(
      loopMode,
      options.loop === 'once' ? 1 : (options.repetitions ?? Infinity)
    );
    action.clampWhenFinished = options.clampWhenFinished ?? false;
    action.enabled = true;
    action.setEffectiveTimeScale(options.timeScale ?? 1);
    action.setEffectiveWeight(options.weight ?? 1);

    if (entry.activeClipName && entry.activeClipName !== clipName) {
      const prevAction = entry.actions.get(entry.activeClipName);
      const fade = options.fadeInSeconds ?? 0.25;
      if (prevAction && fade > 0) {
        action.reset().play();
        prevAction.crossFadeTo(action, fade, false);
      } else {
        prevAction?.stop();
        action.reset().play();
      }
    } else {
      action.reset();
      if (options.fadeInSeconds && options.fadeInSeconds > 0) {
        action.fadeIn(options.fadeInSeconds);
      }
      action.play();
    }

    entry.activeClipName = clipName;
    return action;
  }

  public crossFade(
    targetId: string,
    fromClipName: string,
    toClipName: string,
    durationSeconds = 0.35
  ): void {
    const entry = this.requireEntry(targetId);
    const fromAction = entry.actions.get(fromClipName);
    const toAction = entry.actions.get(toClipName);
    if (!fromAction || !toAction) {
      throw new Error(
        `Cannot crossFade '${fromClipName}' -> '${toClipName}' on target '${targetId}'.`
      );
    }
    toAction.enabled = true;
    toAction.reset().play();
    fromAction.crossFadeTo(toAction, durationSeconds, true);
    entry.activeClipName = toClipName;
  }

  public stop(targetId: string, clipName?: string): void {
    const entry = this.requireEntry(targetId);
    if (clipName) {
      entry.actions.get(clipName)?.stop();
      if (entry.activeClipName === clipName) {
        entry.activeClipName = null;
      }
    } else {
      entry.mixer.stopAllAction();
      entry.activeClipName = null;
    }
  }

  public seek(targetId: string, timeSeconds: number): void {
    const entry = this.requireEntry(targetId);
    entry.mixer.setTime(timeSeconds);
  }

  public setGlobalTimeScale(scale: number): void {
    this.globalTimeScale = scale;
  }

  public getGlobalTimeScale(): number {
    return this.globalTimeScale;
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public update(deltaSeconds: number): void {
    if (this.paused) return;
    const scaled = deltaSeconds * this.globalTimeScale;
    for (const entry of this.mixers.values()) {
      entry.mixer.update(scaled);
    }
  }

  public getEntry(targetId: string): MixerEntry | undefined {
    return this.mixers.get(targetId);
  }

  public getTargetCount(): number {
    return this.mixers.size;
  }

  public unregisterTarget(targetId: string): boolean {
    const entry = this.mixers.get(targetId);
    if (!entry) return false;
    entry.mixer.stopAllAction();
    entry.mixer.uncacheRoot(entry.root);
    this.mixers.delete(targetId);
    return true;
  }

  public dispose(): void {
    for (const id of Array.from(this.mixers.keys())) {
      this.unregisterTarget(id);
    }
    this.mixers.clear();
  }

  private requireEntry(targetId: string): MixerEntry {
    const entry = this.mixers.get(targetId);
    if (!entry) {
      throw new Error(`Animation target '${targetId}' is not registered.`);
    }
    return entry;
  }
}
