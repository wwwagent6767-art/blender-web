import type * as THREE from 'three';

export type TransformTool = 'select' | 'move' | 'rotate' | 'scale' | 'boxSelect' | 'circleSelect';
export type Axis = 'x' | 'y' | 'z';
export type PivotMode = 'median' | 'individual' | 'cursor' | 'custom';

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

// --- Part 2: Advanced Object Management types ---

export interface ObjectCollection {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  memberIds: string[];
}

export type BooleanMode = 'union' | 'difference' | 'intersect';
export type AlignMode = 'min' | 'center' | 'max';

export type ModifierType = 'bevel' | 'solidify' | 'subdivision' | 'array' | 'mirror';

export interface BevelModifierParams {
  width: number;
  segments: number;
}

export interface SolidifyModifierParams {
  thickness: number;
  offset: number;
}

export interface SubdivisionModifierParams {
  levels: number;
  smooth: number;
}

export interface ArrayModifierParams {
  count: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
}

export interface MirrorModifierParams {
  axisX: boolean;
  axisY: boolean;
  axisZ: boolean;
  offset: number;
}

export type ModifierConfig =
  | { id: string; type: 'bevel'; name: string; enabled: boolean; params: BevelModifierParams }
  | { id: string; type: 'solidify'; name: string; enabled: boolean; params: SolidifyModifierParams }
  | { id: string; type: 'subdivision'; name: string; enabled: boolean; params: SubdivisionModifierParams }
  | { id: string; type: 'array'; name: string; enabled: boolean; params: ArrayModifierParams }
  | { id: string; type: 'mirror'; name: string; enabled: boolean; params: MirrorModifierParams };

export type ConstraintType =
  | 'copyLocation'
  | 'copyRotation'
  | 'copyScale'
  | 'trackTo'
  | 'limitLocation'
  | 'limitRotation';

export interface CopyTransformConstraint {
  id: string;
  type: 'copyLocation' | 'copyRotation' | 'copyScale';
  name: string;
  enabled: boolean;
  targetId: string | null;
  axisX: boolean;
  axisY: boolean;
  axisZ: boolean;
  influence: number;
}

export interface TrackToConstraint {
  id: string;
  type: 'trackTo';
  name: string;
  enabled: boolean;
  targetId: string | null;
  influence: number;
}

export interface LimitTransformConstraint {
  id: string;
  type: 'limitLocation' | 'limitRotation';
  name: string;
  enabled: boolean;
  enableMinX: boolean;
  minX: number;
  enableMaxX: boolean;
  maxX: number;
  enableMinY: boolean;
  minY: number;
  enableMaxY: boolean;
  maxY: number;
  enableMinZ: boolean;
  minZ: number;
  enableMaxZ: boolean;
  maxZ: number;
}

export type ObjectConstraint =
  | CopyTransformConstraint
  | TrackToConstraint
  | LimitTransformConstraint;
