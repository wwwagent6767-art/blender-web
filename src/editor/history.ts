import * as THREE from 'three';
import { applyTransformSnapshot, captureTransform } from './objectOps';
import type { Command, TransformSnapshot } from './types';

export interface HistoryStatus {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  undoLabel: string | null;
  redoLabel: string | null;
}

export class HistoryManager {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private readonly maxEntries: number;
  private listeners = new Set<(status: HistoryStatus) => void>();

  constructor(maxEntries = 100) {
    this.maxEntries = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : 100;
  }

  subscribe(listener: (status: HistoryStatus) => void): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(): HistoryStatus {
    const undoTop = this.undoStack[this.undoStack.length - 1];
    const redoTop = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      undoLabel: undoTop?.label ?? null,
      redoLabel: redoTop?.label ?? null,
    };
  }

  private emit(): void {
    const status = this.getStatus();
    this.listeners.forEach((listener) => listener(status));
  }

  private clearRedo(): void {
    while (this.redoStack.length > 0) {
      const cmd = this.redoStack.pop();
      cmd?.dispose?.();
    }
  }

  private trimUndo(): void {
    while (this.undoStack.length > this.maxEntries) {
      const oldest = this.undoStack.shift();
      oldest?.dispose?.();
    }
  }

  execute(command: Command): void {
    command.execute();
    this.clearRedo();
    this.undoStack.push(command);
    this.trimUndo();
    this.emit();
  }

  /**
   * Push a command whose forward effect has already been applied (e.g. after an interactive gizmo drag).
   */
  push(command: Command): void {
    this.clearRedo();
    this.undoStack.push(command);
    this.trimUndo();
    this.emit();
  }

  undo(): Command | null {
    const command = this.undoStack.pop();
    if (!command) return null;
    command.undo();
    this.redoStack.push(command);
    this.emit();
    return command;
  }

  redo(): Command | null {
    const command = this.redoStack.pop();
    if (!command) return null;
    command.execute();
    this.undoStack.push(command);
    this.emit();
    return command;
  }

  clear(): void {
    while (this.undoStack.length > 0) {
      this.undoStack.pop()?.dispose?.();
    }
    this.clearRedo();
    this.emit();
  }
}

export class TransformCommand implements Command {
  readonly label: string;
  private entries: Array<{
    object: THREE.Object3D;
    before: TransformSnapshot;
    after: TransformSnapshot;
  }>;
  private onApply?: () => void;

  constructor(
    label: string,
    entries: Array<{
      object: THREE.Object3D;
      before: TransformSnapshot;
      after: TransformSnapshot;
    }>,
    onApply?: () => void,
  ) {
    this.label = label;
    this.entries = entries.map((e) => ({
      object: e.object,
      before: {
        position: [...e.before.position] as [number, number, number],
        quaternion: [...e.before.quaternion] as [number, number, number, number],
        rotation: [...e.before.rotation] as [number, number, number],
        scale: [...e.before.scale] as [number, number, number],
      },
      after: {
        position: [...e.after.position] as [number, number, number],
        quaternion: [...e.after.quaternion] as [number, number, number, number],
        rotation: [...e.after.rotation] as [number, number, number],
        scale: [...e.after.scale] as [number, number, number],
      },
    }));
    this.onApply = onApply;
  }

  execute(): void {
    for (const entry of this.entries) {
      applyTransformSnapshot(entry.object, entry.after);
    }
    this.onApply?.();
  }

  undo(): void {
    for (const entry of this.entries) {
      applyTransformSnapshot(entry.object, entry.before);
    }
    this.onApply?.();
  }
}

export class PropertyCommand<T> implements Command {
  readonly label: string;
  private applyValue: (value: T) => void;
  private before: T;
  private after: T;

  constructor(label: string, before: T, after: T, applyValue: (value: T) => void) {
    this.label = label;
    this.before = before;
    this.after = after;
    this.applyValue = applyValue;
  }

  execute(): void {
    this.applyValue(this.after);
  }

  undo(): void {
    this.applyValue(this.before);
  }
}

export class CreateObjectsCommand implements Command {
  readonly label: string;
  private meshes: THREE.Mesh[];
  private addFn: (meshes: THREE.Mesh[]) => void;
  private removeFn: (meshes: THREE.Mesh[]) => void;
  private isPresent = true;

  constructor(
    label: string,
    meshes: THREE.Mesh[],
    addFn: (meshes: THREE.Mesh[]) => void,
    removeFn: (meshes: THREE.Mesh[]) => void,
    alreadyAdded = true,
  ) {
    this.label = label;
    this.meshes = [...meshes];
    this.addFn = addFn;
    this.removeFn = removeFn;
    this.isPresent = alreadyAdded;
  }

  execute(): void {
    if (!this.isPresent) {
      this.addFn(this.meshes);
      this.isPresent = true;
    }
  }

  undo(): void {
    if (this.isPresent) {
      this.removeFn(this.meshes);
      this.isPresent = false;
    }
  }

  dispose(): void {
    // Only dispose detached meshes that are no longer in the scene.
    if (!this.isPresent) {
      this.meshes.forEach((mesh) => {
        mesh.traverse((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
            child.geometry.dispose();
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => m.dispose());
          }
        });
      });
    }
  }
}

export class DeleteObjectsCommand implements Command {
  readonly label: string;
  private meshes: THREE.Mesh[];
  private addFn: (meshes: THREE.Mesh[]) => void;
  private removeFn: (meshes: THREE.Mesh[]) => void;
  private isRemoved = false;

  constructor(
    label: string,
    meshes: THREE.Mesh[],
    addFn: (meshes: THREE.Mesh[]) => void,
    removeFn: (meshes: THREE.Mesh[]) => void,
  ) {
    this.label = label;
    this.meshes = [...meshes];
    this.addFn = addFn;
    this.removeFn = removeFn;
  }

  execute(): void {
    if (!this.isRemoved) {
      this.removeFn(this.meshes);
      this.isRemoved = true;
    }
  }

  undo(): void {
    if (this.isRemoved) {
      this.addFn(this.meshes);
      this.isRemoved = false;
    }
  }

  dispose(): void {
    // Only dispose meshes that remain deleted when evicted from history.
    if (this.isRemoved) {
      this.meshes.forEach((mesh) => {
        mesh.traverse((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
            child.geometry.dispose();
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => m.dispose());
          }
        });
      });
    }
  }
}

export class ApplyTransformCommand implements Command {
  readonly label: string;
  private mesh: THREE.Mesh;
  private prevGeometry: THREE.BufferGeometry;
  private prevTransform: TransformSnapshot;
  private nextGeometry: THREE.BufferGeometry;
  private nextTransform: TransformSnapshot;
  private onApply?: () => void;

  constructor(
    label: string,
    mesh: THREE.Mesh,
    prevGeometry: THREE.BufferGeometry,
    prevTransform: TransformSnapshot,
    onApply?: () => void,
  ) {
    this.label = label;
    this.mesh = mesh;
    this.prevGeometry = prevGeometry;
    this.prevTransform = prevTransform;
    this.nextGeometry = mesh.geometry.clone();
    this.nextTransform = captureTransform(mesh);
    this.onApply = onApply;
  }

  private swap(geometry: THREE.BufferGeometry, transform: TransformSnapshot): void {
    const oldGeo = this.mesh.geometry;
    this.mesh.geometry = geometry.clone();
    this.mesh.geometry.computeBoundingBox();
    this.mesh.geometry.computeBoundingSphere();
    oldGeo.dispose();
    applyTransformSnapshot(this.mesh, transform);
    const wire = this.mesh.getObjectByName('__mesh_wireframe');
    if (wire instanceof THREE.LineSegments) {
      wire.geometry.dispose();
      wire.geometry = new THREE.EdgesGeometry(this.mesh.geometry);
    }
    this.onApply?.();
  }

  execute(): void {
    this.swap(this.nextGeometry, this.nextTransform);
  }

  undo(): void {
    this.swap(this.prevGeometry, this.prevTransform);
  }

  dispose(): void {
    this.prevGeometry.dispose();
    this.nextGeometry.dispose();
  }
}

export class BatchCommand implements Command {
  readonly label: string;
  private commands: Command[];

  constructor(label: string, commands: Command[]) {
    this.label = label;
    this.commands = commands;
  }

  execute(): void {
    let completed = 0;
    try {
      for (; completed < this.commands.length; completed++) {
        this.commands[completed].execute();
      }
    } catch (error) {
      // Roll back every command that completed before the failure so a batch
      // never leaves the document in a half-applied state.
      for (let i = completed - 1; i >= 0; i--) {
        try {
          this.commands[i].undo();
        } catch {
          // Preserve the original execution error; callers can report it.
        }
      }
      throw error;
    }
  }

  undo(): void {
    let next = this.commands.length - 1;
    try {
      for (; next >= 0; next--) this.commands[next].undo();
    } catch (error) {
      // Restore commands already undone if a later undo operation fails.
      for (let i = next + 1; i < this.commands.length; i++) {
        try {
          this.commands[i].execute();
        } catch {
          // Preserve the original undo error.
        }
      }
      throw error;
    }
  }

  dispose(): void {
    this.commands.forEach((c) => c.dispose?.());
  }
}
