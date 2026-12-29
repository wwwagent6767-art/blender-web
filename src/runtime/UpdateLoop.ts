import type { IDisposable } from '../types';

export interface UpdateLoopCallbacks {
  onFixedUpdate: (fixedDeltaSeconds: number) => void;
  onVariableUpdate: (deltaSeconds: number, elapsedSeconds: number) => void;
  onRender: (alpha: number) => void;
  onAfterFrame?: (deltaSeconds: number, elapsedSeconds: number, frameCount: number) => void;
  onError?: (error: unknown) => void;
}

export interface UpdateLoopOptions {
  fixedTimeStep?: number;
  maxSubSteps?: number;
  maxDeltaSeconds?: number;
  isSoftwareWebGL?: boolean;
  getWebGL2Context?: () => WebGL2RenderingContext | null;
}

export class UpdateLoop implements IDisposable {
  private readonly callbacks: UpdateLoopCallbacks;
  private readonly fixedTimeStep: number;
  private readonly maxSubSteps: number;
  private readonly maxDeltaSeconds: number;
  private readonly isSoftwareWebGL: boolean;
  private readonly getWebGL2Context?: () => WebGL2RenderingContext | null;

  private running = false;
  private paused = false;
  private disposed = false;
  private frameHandle = 0;
  private handleKind: 'none' | 'raf' | 'timeout' = 'none';
  private lastTimestampMs = 0;
  private accumulatorSeconds = 0;
  private elapsedSeconds = 0;
  private frameCount = 0;
  private totalFixedSteps = 0;

  constructor(callbacks: UpdateLoopCallbacks, options: UpdateLoopOptions = {}) {
    this.callbacks = callbacks;
    this.fixedTimeStep = options.fixedTimeStep ?? 1 / 60;
    this.maxSubSteps = options.maxSubSteps ?? 8;
    this.maxDeltaSeconds = options.maxDeltaSeconds ?? 0.1;
    this.isSoftwareWebGL = options.isSoftwareWebGL ?? false;
    this.getWebGL2Context = options.getWebGL2Context;
  }

  public start(): void {
    if (this.disposed || this.running) {
      return;
    }
    this.running = true;
    this.paused = false;
    this.lastTimestampMs = performance.now();
    this.scheduleNextTick();
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    if (!this.running || this.disposed) {
      return;
    }
    this.paused = false;
    this.lastTimestampMs = performance.now();
  }

  public stop(): void {
    this.running = false;
    this.paused = false;
    this.cancelScheduledTick();
  }

  public stepManual(deltaSeconds: number): { fixedSteps: number } {
    if (this.disposed) {
      return { fixedSteps: 0 };
    }
    const clampedDelta = Math.min(Math.max(deltaSeconds, 0), this.maxDeltaSeconds);
    this.elapsedSeconds += clampedDelta;
    this.accumulatorSeconds += clampedDelta;

    let fixedSteps = 0;
    while (
      this.accumulatorSeconds >= this.fixedTimeStep &&
      fixedSteps < this.maxSubSteps
    ) {
      this.callbacks.onFixedUpdate(this.fixedTimeStep);
      this.accumulatorSeconds -= this.fixedTimeStep;
      fixedSteps += 1;
      this.totalFixedSteps += 1;
    }

    if (fixedSteps === this.maxSubSteps && this.accumulatorSeconds > this.fixedTimeStep) {
      this.accumulatorSeconds = 0;
    }

    const alpha =
      this.fixedTimeStep > 0 ? this.accumulatorSeconds / this.fixedTimeStep : 0;

    this.callbacks.onVariableUpdate(clampedDelta, this.elapsedSeconds);
    this.callbacks.onRender(alpha);
    this.frameCount += 1;
    this.callbacks.onAfterFrame?.(clampedDelta, this.elapsedSeconds, this.frameCount);

    return { fixedSteps };
  }

  public getStats(): {
    running: boolean;
    paused: boolean;
    frameCount: number;
    totalFixedSteps: number;
    elapsedSeconds: number;
    fixedTimeStep: number;
  } {
    return {
      running: this.running,
      paused: this.paused,
      frameCount: this.frameCount,
      totalFixedSteps: this.totalFixedSteps,
      elapsedSeconds: this.elapsedSeconds,
      fixedTimeStep: this.fixedTimeStep,
    };
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.stop();
    this.disposed = true;
  }

  private readonly tick = (timestampMs?: number): void => {
    if (!this.running || this.disposed) {
      return;
    }

    const nowMs = typeof timestampMs === 'number' ? timestampMs : performance.now();
    const rawDeltaSeconds = (nowMs - this.lastTimestampMs) / 1000;
    this.lastTimestampMs = nowMs;

    try {
      if (!this.paused) {
        this.stepManual(rawDeltaSeconds);
      }
    } catch (error) {
      if (this.callbacks.onError) {
        this.callbacks.onError(error);
      } else {
        throw error;
      }
    }

    if (!this.running || this.disposed) {
      return;
    }

    if (this.isSoftwareWebGL) {
      this.scheduleAfterSoftwareDraw();
    } else {
      this.scheduleNextTick();
    }
  };

  private scheduleNextTick(): void {
    if (typeof requestAnimationFrame === 'function') {
      this.handleKind = 'raf';
      this.frameHandle = requestAnimationFrame(this.tick);
    } else {
      this.handleKind = 'timeout';
      this.frameHandle = setTimeout(() => this.tick(performance.now()), 16) as unknown as number;
    }
  }

  private scheduleAfterSoftwareDraw(): void {
    const gl = this.getWebGL2Context?.();
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.handleKind = 'timeout';
      this.frameHandle = setTimeout(() => this.tick(performance.now()), 80) as unknown as number;
      return;
    }

    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) {
      this.handleKind = 'timeout';
      this.frameHandle = setTimeout(() => this.tick(performance.now()), 80) as unknown as number;
      return;
    }

    const poll = (): void => {
      if (!this.running || this.disposed) {
        gl.deleteSync(sync);
        return;
      }
      const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.handleKind = 'timeout';
        this.frameHandle = setTimeout(poll, 5) as unknown as number;
      } else {
        gl.deleteSync(sync);
        this.handleKind = 'timeout';
        this.frameHandle = setTimeout(() => this.tick(performance.now()), 80) as unknown as number;
      }
    };

    this.handleKind = 'timeout';
    this.frameHandle = setTimeout(poll, 5) as unknown as number;
  }

  private cancelScheduledTick(): void {
    if (this.handleKind === 'raf' && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frameHandle);
    } else if (this.handleKind === 'timeout') {
      clearTimeout(this.frameHandle);
    }
    this.handleKind = 'none';
    this.frameHandle = 0;
  }
}
