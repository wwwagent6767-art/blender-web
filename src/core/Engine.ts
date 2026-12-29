import { AnimationManager } from '../animation/AnimationManager';
import { AssetManager } from '../assets/AssetManager';
import { GeometryManager } from '../geometry/GeometryManager';
import { MeshManager } from '../geometry/MeshManager';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { CameraManager } from '../rendering/CameraManager';
import { Renderer } from '../rendering/Renderer';
import { SceneManager } from '../rendering/SceneManager';
import type {
  BrowserCompatibilityReport,
  EngineConfig,
  EngineLifecycleState,
  IDisposable,
} from '../types';
import { Lifecycle } from './Lifecycle';
import { Runtime } from './Runtime';

export class Engine implements IDisposable {
  public readonly runtime: Runtime;
  public readonly renderer: Renderer;
  public readonly sceneManager: SceneManager;
  public readonly cameraManager: CameraManager;
  public readonly geometryManager: GeometryManager;
  public readonly meshManager: MeshManager;
  public readonly physicsWorld: PhysicsWorld;
  public readonly animationManager: AnimationManager;
  public readonly assetManager: AssetManager;

  private readonly config: EngineConfig;
  private compatibility: BrowserCompatibilityReport;
  private initialized = false;
  private disposed = false;

  constructor(config: EngineConfig = {}) {
    this.config = config;
    this.compatibility = Lifecycle.probeBrowserCompatibility();

    this.runtime = new Runtime();
    this.renderer = new Renderer();
    this.sceneManager = new SceneManager(this.runtime.resources, {
      enableStudioEnvironment: config.enableStudioEnvironment ?? true,
      enableDefaultLights: config.enableDefaultLights ?? true,
    });
    this.cameraManager = new CameraManager();
    this.geometryManager = new GeometryManager(this.runtime.resources);
    this.meshManager = new MeshManager(this.sceneManager, this.runtime.resources);
    this.physicsWorld = new PhysicsWorld();
    this.animationManager = new AnimationManager();
    this.assetManager = new AssetManager(
      this.runtime.resources,
      this.sceneManager,
      this.animationManager.playback
    );
  }

  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (this.disposed) {
      throw new Error('Cannot initialize a disposed Engine instance.');
    }

    this.runtime.lifecycle.transitionTo('initializing');

    try {
      // Compatibility is already probed once in the constructor. Recreating a
      // temporary WebGL context here adds startup work and can exhaust context
      // limits on constrained browsers without providing new information.
      await this.renderer.initialize({
        container: this.config.container,
        preferredBackend: this.config.preferredRenderBackend ?? 'webgl',
        compatibility: this.compatibility,
      });

      const canvas = this.renderer.getDomElement();
      if (canvas && (this.config.enableOrbitControls ?? true)) {
        this.cameraManager.attachControls(
          canvas,
          this.compatibility.isSoftwareWebGL
        );
      }

      if (this.config.container && this.config.container.clientHeight > 0) {
        this.cameraManager.setAspect(
          this.config.container.clientWidth,
          this.config.container.clientHeight
        );
      }

      this.sceneManager.initializeEnvironment(
        this.renderer,
        this.config.enableStudioEnvironment ?? true
      );

      if (this.renderer.hasActiveSurface()) {
        this.renderer.prewarmShaders(
          this.sceneManager.scene,
          this.cameraManager.getActiveCamera()
        );
      }

      await this.physicsWorld.initialize(this.config.physicsBackend ?? 'rapier', {
        gravity: this.config.gravity ?? [0, -9.81, 0],
        havokWasmPath: this.config.havokWasmPath,
        havokWasmBinary: this.config.havokWasmBinary,
      });

      await this.animationManager.initializeAuthoring({
        projectId: this.config.theatreProjectId ?? 'AetherCore_Engine',
        enableStudio: this.config.enableTheatreStudio ?? false,
        hideStudioUI: true,
      });

      this.runtime.configureLoop(
        {
          onFixedUpdate: (fixedDeltaSeconds) => {
            this.physicsWorld.step(fixedDeltaSeconds);
            this.runtime.emit('physicsStepped', {
              fixedDeltaSeconds,
              stepCount: this.physicsWorld.getStepCount(),
            });
          },
          onVariableUpdate: (deltaSeconds) => {
            this.animationManager.update(deltaSeconds);
            this.cameraManager.update(deltaSeconds);
          },
          onRender: () => {
            this.renderer.render(
              this.sceneManager.scene,
              this.cameraManager.getActiveCamera()
            );
          },
        },
        {
          fixedTimeStep: this.config.fixedTimeStep ?? 1 / 60,
          maxSubSteps: this.config.maxSubSteps ?? 8,
          maxDeltaSeconds: this.config.maxDeltaSeconds ?? 0.1,
          isSoftwareWebGL: this.compatibility.isSoftwareWebGL,
          getWebGL2Context: () => this.renderer.getWebGL2Context(),
        }
      );

      this.initialized = true;
      this.runtime.lifecycle.transitionTo('paused');
    } catch (error) {
      this.runtime.reportError('engine', 'initialize', false, error);
      throw error;
    }
  }

  public start(): void {
    if (!this.initialized) {
      throw new Error('Engine must be initialized before start().');
    }
    if (this.runtime.getState() === 'paused') {
      this.runtime.lifecycle.transitionTo('running');
    }
    this.runtime.startLoop();
  }

  public pause(): void {
    this.runtime.pauseLoop();
  }

  public resume(): void {
    this.runtime.resumeLoop();
  }

  public stop(): void {
    this.runtime.stopLoop();
    if (this.runtime.getState() === 'running') {
      this.runtime.lifecycle.transitionTo('paused');
    }
  }

  public stepManual(deltaSeconds: number): { fixedSteps: number } {
    if (!this.initialized) {
      throw new Error('Engine must be initialized before stepManual().');
    }
    const loop = this.runtime.getLoop();
    if (!loop) {
      throw new Error('UpdateLoop is not configured.');
    }
    return loop.stepManual(deltaSeconds);
  }

  public getLifecycleState(): EngineLifecycleState {
    return this.runtime.getState();
  }

  public getCompatibilityReport(): BrowserCompatibilityReport {
    return { ...this.compatibility };
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    const current = this.runtime.getState();
    if (current !== 'disposed' && current !== 'disposing') {
      this.runtime.lifecycle.transitionTo('disposing');
    }

    this.runtime.stopLoop();
    this.assetManager.dispose();
    this.animationManager.dispose();
    this.physicsWorld.dispose();
    this.meshManager.dispose();
    this.geometryManager.dispose();
    this.cameraManager.dispose();
    this.sceneManager.dispose();
    this.renderer.dispose();
    this.runtime.dispose();

    this.initialized = false;
    this.disposed = true;
    this.runtime.lifecycle.transitionTo('disposed');
  }
}
