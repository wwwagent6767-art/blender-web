import * as THREE from 'three';
import type {
  BrowserCompatibilityReport,
  IDisposable,
  RenderBackendType,
} from '../types';

export interface RendererOptions {
  container?: HTMLElement | null;
  preferredBackend?: RenderBackendType;
  width?: number;
  height?: number;
  antialias?: boolean;
  toneMappingExposure?: number;
  preserveDrawingBuffer?: boolean;
  compatibility?: BrowserCompatibilityReport;
}

interface CommonRendererLike {
  domElement: HTMLCanvasElement;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  setPixelRatio(value: number): void;
  dispose(): void;
}

export class Renderer implements IDisposable {
  private backend: RenderBackendType = 'webgl';
  private webglRenderer: THREE.WebGLRenderer | null = null;
  private activeRenderer: CommonRendererLike | null = null;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private isSoftwareWebGL = false;
  private initialized = false;
  private disposed = false;

  public async initialize(options: RendererOptions = {}): Promise<void> {
    if (this.initialized || this.disposed) {
      return;
    }

    this.container = options.container ?? null;
    this.isSoftwareWebGL = options.compatibility?.isSoftwareWebGL ?? false;

    const width =
      options.width ??
      (this.container && this.container.clientWidth > 0
        ? this.container.clientWidth
        : 1280);
    const height =
      options.height ??
      (this.container && this.container.clientHeight > 0
        ? this.container.clientHeight
        : 720);

    const hasDOM = typeof document !== 'undefined';
    if (!hasDOM) {
      this.initialized = true;
      return;
    }

    const canTryWebGPU =
      options.preferredBackend === 'webgpu' &&
      Boolean(options.compatibility?.hasWebGPU);

    if (canTryWebGPU) {
      const webgpuInitialized = await this.tryInitializeWebGPU(
        width,
        height,
        options.antialias ?? !this.isSoftwareWebGL
      );
      if (webgpuInitialized) {
        this.attachCanvasAndResize();
        this.initialized = true;
        return;
      }
    }

    if (options.compatibility && !options.compatibility.hasWebGL2) {
      this.initialized = true;
      return;
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: options.antialias ?? !this.isSoftwareWebGL,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = options.toneMappingExposure ?? 1.1;
    renderer.setPixelRatio(
      this.isSoftwareWebGL
        ? 1
        : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 2)
    );
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = !this.isSoftwareWebGL;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.backend = 'webgl';
    this.webglRenderer = renderer;
    this.activeRenderer = renderer;
    this.attachCanvasAndResize();
    this.initialized = true;
  }

  private async tryInitializeWebGPU(
    width: number,
    height: number,
    antialias: boolean
  ): Promise<boolean> {
    try {
      const webgpuModule = await import('three/webgpu');
      const WebGPURendererCtor = webgpuModule.WebGPURenderer;
      if (!WebGPURendererCtor) {
        return false;
      }
      const gpuRenderer = new WebGPURendererCtor({ antialias });
      gpuRenderer.setSize(width, height, false);
      const pixelRatio = this.isSoftwareWebGL
        ? 1
        : Math.min(typeof window !== 'undefined' ? window.devicePixelRatio : 1, 2);
      gpuRenderer.setPixelRatio(pixelRatio);
      await gpuRenderer.init();

      this.backend = 'webgpu';
      this.activeRenderer = gpuRenderer as unknown as CommonRendererLike;
      return true;
    } catch {
      return false;
    }
  }

  private attachCanvasAndResize(): void {
    if (!this.activeRenderer || !this.container) {
      return;
    }

    const canvas = this.activeRenderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';

    if (!this.container.contains(canvas)) {
      this.container.appendChild(canvas);
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            this.resize(Math.floor(width), Math.floor(height));
          }
        }
      });
      this.resizeObserver.observe(this.container);
    }
  }

  public getBackend(): RenderBackendType {
    return this.backend;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public hasActiveSurface(): boolean {
    return this.activeRenderer !== null;
  }

  public isSoftwareMode(): boolean {
    return this.isSoftwareWebGL;
  }

  public getWebGLRenderer(): THREE.WebGLRenderer | null {
    return this.webglRenderer;
  }

  public getWebGL2Context(): WebGL2RenderingContext | null {
    if (!this.webglRenderer) return null;
    const ctx = this.webglRenderer.getContext();
    return typeof WebGL2RenderingContext !== 'undefined' &&
      ctx instanceof WebGL2RenderingContext
      ? ctx
      : null;
  }

  public getDomElement(): HTMLCanvasElement | null {
    return this.activeRenderer?.domElement ?? null;
  }

  public getMaxAnisotropy(): number {
    return this.webglRenderer
      ? this.webglRenderer.capabilities.getMaxAnisotropy()
      : 1;
  }

  public prewarmShaders(scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this.webglRenderer || this.isSoftwareWebGL) {
      return;
    }
    this.webglRenderer.compile(scene, camera);
  }

  public resize(width: number, height: number): void {
    if (!this.activeRenderer || width <= 0 || height <= 0) {
      return;
    }
    this.activeRenderer.setSize(width, height, false);
  }

  public render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.disposed || !this.activeRenderer) {
      return;
    }
    this.activeRenderer.render(scene, camera);
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.activeRenderer) {
      const canvas = this.activeRenderer.domElement;
      this.activeRenderer.dispose();
      if (canvas.parentElement) {
        canvas.parentElement.removeChild(canvas);
      }
    }

    this.webglRenderer = null;
    this.activeRenderer = null;
    this.container = null;
    this.initialized = false;
  }
}
