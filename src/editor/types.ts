import type * as THREE from 'three';

export type TransformTool = 'select' | 'move' | 'rotate' | 'scale' | 'boxSelect' | 'circleSelect';
export type Axis = 'x' | 'y' | 'z';
export type PivotMode = 'median' | 'individual' | 'cursor';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AxisLockState {
  x: boolean;
  y: boolean;
  z: boolean;
}

export interface SnapSettings {
  enabled: boolean;
  gridSnap: boolean;
  gridSize: number;
  angleSnap: boolean;
  angleStepDeg: number;
  incrementSnap: boolean;
  moveIncrement: number;
  scaleIncrement: number;
}

export interface TransformSnapshot {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export interface ObjectInspectorState {
  name: string;
  location: Vec3;
  rotationDeg: Vec3;
  scale: Vec3;
  length: number;
  breadth: number;
  height: number;
  opacity: number;
  color: string;
  visible: boolean;
  locked: boolean;
  isText: boolean;
  isMerged: boolean;
  isMergePart: boolean;
  selectionCount: number;
}

export interface ClipboardItem {
  name: string;
  geometry: THREE.BufferGeometry;
  materials: THREE.Material[];
  transform: TransformSnapshot;
  userData: Record<string, unknown>;
  canvasDataUrl?: string;
}

export interface Command {
  readonly label: string;
  execute(): void;
  undo(): void;
  dispose?(): void;
}
