import type { IDisposable } from '../types';
import { AnimationAuthoring } from './AnimationAuthoring';
import { AnimationPlayback } from './AnimationPlayback';
import { SkeletonManager } from './SkeletonManager';

export class AnimationManager implements IDisposable {
  public readonly playback = new AnimationPlayback();
  public readonly authoring = new AnimationAuthoring();
  public readonly skeletons = new SkeletonManager();

  public async initializeAuthoring(options: {
    projectId?: string;
    enableStudio?: boolean;
    hideStudioUI?: boolean;
  } = {}): Promise<void> {
    await this.authoring.initialize(options);
  }

  public update(deltaSeconds: number): void {
    this.authoring.update(deltaSeconds);
    this.playback.update(deltaSeconds);
    this.skeletons.solveIKChains();
  }

  public dispose(): void {
    this.authoring.dispose();
    this.playback.dispose();
    this.skeletons.dispose();
  }
}
