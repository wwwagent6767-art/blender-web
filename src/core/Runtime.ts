import {
  EngineError,
  type EngineEventListener,
  type EngineEventMap,
  type EngineLifecycleState,
  type IDisposable,
} from '../types';
import { Lifecycle } from './Lifecycle';
import { ResourceManager } from '../runtime/ResourceManager';
import { UpdateLoop, type UpdateLoopCallbacks, type UpdateLoopOptions } from '../runtime/UpdateLoop';

export class Runtime implements IDisposable {
  public readonly lifecycle: Lifecycle;
  public readonly resources: ResourceManager;
  private updateLoop: UpdateLoop | null = null;
  private readonly listeners = new Map<
    keyof EngineEventMap,
    Set<EngineEventListener<keyof EngineEventMap>>
  >();

  constructor(
    lifecycle: Lifecycle = new Lifecycle(),
    resources: ResourceManager = new ResourceManager()
  ) {
    this.lifecycle = lifecycle;
    this.resources = resources;

    this.lifecycle.onTransition((previous, current) => {
      this.emit('lifecycleChanged', { previous, current });
    });
  }

  public configureLoop(
    callbacks: UpdateLoopCallbacks,
    options: UpdateLoopOptions = {}
  ): UpdateLoop {
    if (this.updateLoop) {
      this.updateLoop.dispose();
    }
    this.updateLoop = new UpdateLoop(
      {
        ...callbacks,
        onError: (err) => {
          this.reportError('runtime', 'tick', true, err);
        },
        onAfterFrame: (deltaSeconds, elapsedSeconds, frameCount) => {
          callbacks.onAfterFrame?.(deltaSeconds, elapsedSeconds, frameCount);
          this.emit('frameRendered', {
            deltaSeconds,
            elapsedSeconds,
            frameCount,
          });
        },
      },
      options
    );
    return this.updateLoop;
  }

  public getLoop(): UpdateLoop | null {
    return this.updateLoop;
  }

  public getState(): EngineLifecycleState {
    return this.lifecycle.getState();
  }

  public on<K extends keyof EngineEventMap>(
    event: K,
    listener: EngineEventListener<K>
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const typedListener = listener as EngineEventListener<keyof EngineEventMap>;
    set.add(typedListener);
    return () => {
      set?.delete(typedListener);
    };
  }

  public emit<K extends keyof EngineEventMap>(
    event: K,
    payload: EngineEventMap[K]
  ): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      (listener as EngineEventListener<K>)(payload);
    }
  }

  public reportError(
    subsystem: string,
    operation: string,
    recoverable: boolean,
    cause: unknown
  ): EngineError {
    const message =
      cause instanceof Error ? cause.message : String(cause);
    const engineError = new EngineError(`[${subsystem}.${operation}] ${message}`, {
      subsystem,
      operation,
      recoverable,
      cause,
    });
    if (!recoverable && this.lifecycle.getState() !== 'disposed') {
      try {
        this.lifecycle.transitionTo('error');
      } catch {
        // Ignore transition failure if already in terminal state
      }
    }
    this.emit('error', engineError);
    return engineError;
  }

  public startLoop(): void {
    this.updateLoop?.start();
  }

  public pauseLoop(): void {
    if (this.lifecycle.getState() === 'running') {
      this.lifecycle.transitionTo('paused');
    }
    this.updateLoop?.pause();
  }

  public resumeLoop(): void {
    if (this.lifecycle.getState() === 'paused') {
      this.lifecycle.transitionTo('running');
    }
    this.updateLoop?.resume();
  }

  public stopLoop(): void {
    this.updateLoop?.stop();
  }

  public dispose(): void {
    this.updateLoop?.dispose();
    this.updateLoop = null;
    this.resources.dispose();
    this.listeners.clear();
    this.lifecycle.clearListeners();
  }
}
