import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Engine } from './core/Engine';
import type { VerificationSuiteReport } from './verification/EngineVerificationSuite';

declare global {
  interface Window {
    __AETHERCORE_REPORT__?: VerificationSuiteReport;
    __AETHERCORE_ENGINE__?: Engine;
    runEngineVerificationSuite?: typeof import('./verification/EngineVerificationSuite').runEngineVerificationSuite;
  }
}

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const [activeBackend, setActiveBackend] = useState<'rapier' | 'havok'>('rapier');
  const [verificationReport, setVerificationReport] = useState<VerificationSuiteReport | null>(null);
  const [verificationRunning, setVerificationRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [probeCount, setProbeCount] = useState(1);
  const [fps, setFps] = useState(60);

  useEffect(() => {
    let isCancelled = false;
    let localEngine: Engine | null = null;
    let fpsFrameCount = 0;
    let fpsLastTime = performance.now();
    let fpsTimerId: number | null = null;

    async function startEngine() {
      const container = containerRef.current;
      if (!container) return;

      try {
        setErrorMessage(null);

        // Instantiate live Engine with Rapier physics and studio environment
        const engine = new Engine({
          container,
          physicsBackend: 'rapier',
          preferredRenderBackend: 'webgl',
          enableStudioEnvironment: false,
          enableDefaultLights: true,
          enableOrbitControls: true,
          enableTheatreStudio: false,
          havokWasmPath: '/wasm/HavokPhysics.wasm',
        });

        // Keep a cleanup reference before awaiting initialization. If renderer,
        // WASM, or physics startup fails, the partially-created engine is still disposed.
        localEngine = engine;
        await engine.initialize();
        if (isCancelled) {
          engine.dispose();
          return;
        }

        // Setup foundation ground plane with physics collider
        const floorGeo = engine.geometryManager.createBox(16, 0.4, 16, [1, 1, 1], 'FoundationFloor');
        const floorMat = engine.meshManager.createStandardMaterial({
          color: 0x181e29,
          roughness: 0.65,
          metalness: 0.2,
        });
        const floorMesh = engine.meshManager.createMesh({
          name: 'FoundationFloorMesh',
          geometry: floorGeo,
          material: floorMat,
          position: [0, -0.2, 0],
          castShadow: false,
          receiveShadow: true,
        });
        engine.physicsWorld.bindObject(floorMesh, {
          id: 'foundation_floor',
          motionType: 'static',
          collider: { type: 'box', halfExtents: [8, 0.2, 8] },
        });

        // Add visual grid overlay for engineering precision
        const grid = new THREE.GridHelper(16, 16, 0x3d4d68, 0x222a38);
        grid.position.y = 0.005;
        engine.sceneManager.scene.add(grid);

        // Setup primary metallic physics probe sphere
        const sphereGeo = engine.geometryManager.createSphere(0.6, 32, 24, 'PrimaryProbe');
        const sphereMat = engine.meshManager.createPhysicalMaterial({
          color: 0x3b82f6,
          roughness: 0.18,
          metalness: 0.45,
          clearcoat: 0.7,
        });
        const sphereMesh = engine.meshManager.createMesh({
          name: 'PrimaryProbeMesh',
          geometry: sphereGeo,
          material: sphereMat,
          position: [0, 4.5, 0],
        });
        engine.physicsWorld.bindObject(sphereMesh, {
          id: 'primary_probe',
          motionType: 'dynamic',
          collider: { type: 'sphere', radius: 0.6 },
          material: { friction: 0.4, restitution: 0.6 },
        });

        // Setup dynamic companion physics cube
        const boxGeo = engine.geometryManager.createBox(0.9, 0.9, 0.9, [1, 1, 1], 'CubeProbe');
        const boxMat = engine.meshManager.createPhysicalMaterial({
          color: 0x10b981,
          roughness: 0.25,
          metalness: 0.3,
        });
        const boxMesh = engine.meshManager.createMesh({
          name: 'CubeProbeMesh',
          geometry: boxGeo,
          material: boxMat,
          position: [1.2, 6.2, 0.5],
        });
        engine.physicsWorld.bindObject(boxMesh, {
          id: 'cube_probe_0',
          motionType: 'dynamic',
          collider: { type: 'box', halfExtents: [0.45, 0.45, 0.45] },
          material: { friction: 0.5, restitution: 0.4 },
        });

        // Start real-time engine runtime loop
        engine.start();

        engineRef.current = engine;
        window.__AETHERCORE_ENGINE__ = engine;

        if (!isCancelled) {
          setEngineReady(true);
          setActiveBackend('rapier');
        }

        // FPS measurement loop
        fpsTimerId = window.setInterval(() => {
          const now = performance.now();
          const elapsed = (now - fpsLastTime) / 1000;
          if (elapsed > 0.5) {
            const currentFps = Math.round(fpsFrameCount / elapsed);
            setFps(Math.min(currentFps, 120));
            fpsFrameCount = 0;
            fpsLastTime = now;
          }
        }, 1000);

        engine.runtime.on('frameRendered', () => {
          fpsFrameCount++;
        });

      } catch (err) {
        if (!isCancelled) {
          console.error('[AetherCore] Engine boot failure:', err);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    }

    void startEngine();

    return () => {
      isCancelled = true;
      if (fpsTimerId !== null) {
        window.clearInterval(fpsTimerId);
      }
      if (localEngine && !localEngine.isDisposed()) {
        localEngine.dispose();
      }
      engineRef.current = null;
    };
  }, []);

  const runVerification = async () => {
    if (verificationRunning) return;
    setVerificationRunning(true);
    try {
      // Diagnostics are deliberately opt-in: running a second full engine during
      // startup competes with the live viewport for CPU, memory, and GPU time.
      const { runEngineVerificationSuite } = await import('./verification/EngineVerificationSuite');
      window.runEngineVerificationSuite = runEngineVerificationSuite;
      const report = await runEngineVerificationSuite({
        container: null,
        havokWasmPath: '/wasm/HavokPhysics.wasm',
        enableTheatreStudio: false,
      });
      setVerificationReport(report);
      window.__AETHERCORE_REPORT__ = report;
    } catch (err) {
      console.warn('[AetherCore] Verification warning:', err);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setVerificationRunning(false);
    }
  };

  const spawnPhysicsProbe = () => {
    const engine = engineRef.current;
    if (!engine || !engine.isInitialized()) return;

    try {
      const idx = probeCount;
      const isSphere = idx % 2 === 0;
      const x = (Math.random() - 0.5) * 3;
      const z = (Math.random() - 0.5) * 3;
      const y = 5 + Math.random() * 2;

      if (isSphere) {
        const radius = 0.35 + Math.random() * 0.25;
        const geo = engine.geometryManager.createSphere(radius, 24, 18, `DynamicSphere_${idx}`);
        const mat = engine.meshManager.createPhysicalMaterial({
          color: new THREE.Color().setHSL(Math.random(), 0.8, 0.55).getHex(),
          roughness: 0.2,
          metalness: 0.4,
        });
        const mesh = engine.meshManager.createMesh({
          name: `ProbeMesh_${idx}`,
          geometry: geo,
          material: mat,
          position: [x, y, z],
        });
        engine.physicsWorld.bindObject(mesh, {
          id: `dyn_probe_${idx}`,
          motionType: 'dynamic',
          collider: { type: 'sphere', radius },
          material: { friction: 0.4, restitution: 0.65 },
        });
      } else {
        const h = 0.3 + Math.random() * 0.2;
        const geo = engine.geometryManager.createBox(h * 2, h * 2, h * 2, [1, 1, 1], `DynamicBox_${idx}`);
        const mat = engine.meshManager.createPhysicalMaterial({
          color: new THREE.Color().setHSL(Math.random(), 0.8, 0.55).getHex(),
          roughness: 0.3,
          metalness: 0.2,
        });
        const mesh = engine.meshManager.createMesh({
          name: `ProbeMesh_${idx}`,
          geometry: geo,
          material: mat,
          position: [x, y, z],
        });
        engine.physicsWorld.bindObject(mesh, {
          id: `dyn_probe_${idx}`,
          motionType: 'dynamic',
          collider: { type: 'box', halfExtents: [h, h, h] },
          material: { friction: 0.5, restitution: 0.4 },
        });
      }

      setProbeCount((c) => c + 1);
    } catch (e) {
      console.warn('[AetherCore] Probe spawn warning:', e);
    }
  };

  const handleSwitchPhysics = async (backend: 'rapier' | 'havok') => {
    const engine = engineRef.current;
    if (!engine || !engine.isInitialized() || activeBackend === backend) return;

    try {
      await engine.physicsWorld.switchBackend(backend, {
        gravity: [0, -9.81, 0],
        havokWasmPath: '/wasm/HavokPhysics.wasm',
      });

      // Re-bind ground
      const floor = engine.sceneManager.scene.getObjectByName('FoundationFloorMesh');
      if (floor) {
        engine.physicsWorld.bindObject(floor, {
          id: 'foundation_floor',
          motionType: 'static',
          collider: { type: 'box', halfExtents: [8, 0.2, 8] },
        });
      }

      // Re-bind probe
      const probe = engine.sceneManager.scene.getObjectByName('PrimaryProbeMesh');
      if (probe) {
        probe.position.set(0, 4.5, 0);
        engine.physicsWorld.bindObject(probe, {
          id: 'primary_probe',
          motionType: 'dynamic',
          collider: { type: 'sphere', radius: 0.6 },
          material: { friction: 0.4, restitution: 0.6 },
        });
      }

      setActiveBackend(backend);
    } catch (err) {
      console.error('[AetherCore] Physics backend switch error:', err);
    }
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#0a0d14] font-mono text-xs select-none">
      {/* 3D Engine Surface Viewport */}
      <div
        ref={containerRef}
        className="absolute inset-0 h-full w-full outline-none"
        tabIndex={0}
      />

      {/* Error Banner */}
      {errorMessage && (
        <div className="absolute top-4 left-4 right-4 z-50 rounded bg-red-950/90 border border-red-500/50 p-4 text-red-200">
          <div className="font-semibold text-sm mb-1">Engine Initialization Warning</div>
          <div className="opacity-90">{errorMessage}</div>
        </div>
      )}

      {/* Engineering Diagnostic HUD Overlay */}
      <header className="absolute top-4 left-4 z-10 pointer-events-auto flex flex-col gap-2 max-w-sm rounded bg-[#101520]/80 backdrop-blur-md border border-white/10 p-3.5 text-zinc-300 shadow-2xl">
        <div className="flex items-center justify-between pb-2 border-b border-white/10">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            <h1 className="font-semibold text-zinc-100 tracking-wide text-sm">
              AetherCore 3D Engine
            </h1>
          </div>
          <span className="text-[10px] uppercase tracking-wider text-zinc-400 bg-white/5 px-1.5 py-0.5 rounded">
            Phase 1
          </span>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-1 py-1 text-[11px]">
          <span className="text-zinc-500">Render Pipeline</span>
          <span className="text-zinc-200 font-medium">Three.js WebGL</span>

          <span className="text-zinc-500">Frame Rate</span>
          <span className="text-emerald-400 font-medium">{fps} FPS</span>

          <span className="text-zinc-500">Physics Engine</span>
          <span className="text-sky-400 font-medium capitalize">{activeBackend} 3D (WASM)</span>

          <span className="text-zinc-500">Timestep Mode</span>
          <span className="text-zinc-200 font-medium">Fixed 60 Hz</span>

          <span className="text-zinc-500">Physics Bodies</span>
          <span className="text-zinc-200 font-medium">{probeCount + 1} active</span>

          <span className="text-zinc-500">Animation System</span>
          <span className="text-zinc-200 font-medium">Mixer + Theatre Core</span>
        </div>

        {/* Verification Status */}
        <div className="pt-2 border-t border-white/10">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-zinc-500">Architecture Suite</span>
            {verificationRunning ? (
              <span className="text-amber-400 animate-pulse">Running 12 Checks...</span>
            ) : verificationReport?.passed ? (
              <span className="text-emerald-400 font-medium">
                12/12 Checks Verified
              </span>
            ) : verificationReport ? (
              <span className="text-zinc-400">Not all checks passed</span>
            ) : (
              <span className="text-zinc-400">Not run</span>
            )}
          </div>
        </div>

        {/* Diagnostics are opt-in to keep startup lightweight. */}
        <div className="pt-2 border-t border-white/10">
          <button
            type="button"
            onClick={runVerification}
            disabled={verificationRunning || !engineReady}
            className="w-full bg-white/10 hover:bg-white/15 disabled:opacity-40 text-zinc-200 rounded px-2.5 py-1.5 transition text-[11px]"
          >
            {verificationRunning ? 'Running diagnostics…' : 'Run diagnostics'}
          </button>
        </div>

        {/* Real-Time Physics Test Controls */}
        <div className="pt-2 border-t border-white/10 flex items-center gap-1.5">
          <button
            type="button"
            onClick={spawnPhysicsProbe}
            disabled={!engineReady}
            className="flex-1 bg-blue-600/80 hover:bg-blue-600 disabled:opacity-40 text-white rounded px-2.5 py-1.5 transition text-[11px] font-medium"
          >
            + Drop Body
          </button>

          <button
            type="button"
            onClick={() => handleSwitchPhysics(activeBackend === 'rapier' ? 'havok' : 'rapier')}
            disabled={!engineReady}
            className="bg-white/10 hover:bg-white/15 disabled:opacity-40 text-zinc-200 rounded px-2.5 py-1.5 transition text-[11px]"
          >
            Switch to {activeBackend === 'rapier' ? 'Havok' : 'Rapier'}
          </button>
        </div>
      </header>

      {/* Orbit Controls Guidance */}
      <footer className="absolute bottom-4 left-4 z-10 pointer-events-none text-[11px] text-zinc-400/80 bg-black/40 backdrop-blur-sm px-2.5 py-1 rounded border border-white/5">
        Rotate: Left Drag • Pan: Right Drag • Zoom: Wheel
      </footer>
    </div>
  );
}
