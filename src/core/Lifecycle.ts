import type {
  BrowserCompatibilityReport,
  EngineLifecycleState,
} from '../types';

export type LifecycleListener = (
  previous: EngineLifecycleState,
  current: EngineLifecycleState
) => void;

export class Lifecycle {
  private state: EngineLifecycleState = 'uninitialized';
  private readonly listeners = new Set<LifecycleListener>();

  public getState(): EngineLifecycleState {
    return this.state;
  }

  public isRunning(): boolean {
    return this.state === 'running';
  }

  public isDisposed(): boolean {
    return this.state === 'disposed';
  }

  public transitionTo(next: EngineLifecycleState): void {
    const previous = this.state;
    if (previous === next) {
      return;
    }

    const allowed: Record<EngineLifecycleState, EngineLifecycleState[]> = {
      uninitialized: ['initializing', 'disposing', 'disposed', 'error'],
      initializing: ['running', 'paused', 'error', 'disposing'],
      running: ['paused', 'disposing', 'error'],
      paused: ['running', 'disposing', 'error'],
      disposing: ['disposed', 'error'],
      disposed: ['initializing'],
      error: ['disposing', 'disposed', 'initializing'],
    };

    if (!allowed[previous].includes(next)) {
      throw new Error(
        `Invalid engine lifecycle transition: '${previous}' -> '${next}'`
      );
    }

    this.state = next;
    for (const listener of this.listeners) {
      listener(previous, next);
    }
  }

  public onTransition(listener: LifecycleListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public clearListeners(): void {
    this.listeners.clear();
  }

  public static probeBrowserCompatibility(): BrowserCompatibilityReport {
    const hasWindow = typeof window !== 'undefined' && typeof document !== 'undefined';
    const hasWebAssembly = typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
    const hasSharedArrayBuffer = typeof SharedArrayBuffer !== 'undefined';
    const hasOffscreenCanvas = typeof OffscreenCanvas !== 'undefined';
    const hasWebGPU =
      typeof navigator !== 'undefined' &&
      'gpu' in navigator &&
      Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

    let hasWebGL2 = false;
    let isSoftwareWebGL = false;
    let webglRendererString = 'unavailable';

    if (hasWindow) {
      try {
        const probeCanvas = document.createElement('canvas');
        const gl = probeCanvas.getContext('webgl2');
        if (gl) {
          hasWebGL2 = true;
          const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
          const param = debugExt ? debugExt.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
          webglRendererString = String(gl.getParameter(param) ?? 'unknown');
          isSoftwareWebGL = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(
            webglRendererString
          );
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      } catch {
        hasWebGL2 = false;
      }
    }

    return {
      hasWindow,
      hasWebGL2,
      hasWebGPU,
      hasWebAssembly,
      hasSharedArrayBuffer,
      hasOffscreenCanvas,
      isSoftwareWebGL,
      webglRendererString,
    };
  }
}
