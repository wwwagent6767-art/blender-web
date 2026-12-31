import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import { SkeletonManager } from './animation/SkeletonManager';
import { bindGeometryToHumanoid, createHumanoidBoneDescriptor } from './animation/AnatomicalRig';
import { inspectManifoldGeometry } from './geometry/ManifoldGeometry';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ADDITION, Brush, Evaluator } from 'three-bvh-csg';
import {
  ApplyTransformCommand,
  BatchCommand,
  CreateObjectsCommand,
  DeleteObjectsCommand,
  HistoryManager,
  PropertyCommand,
  TransformCommand,
  type HistoryStatus,
} from './editor/history';
import {
  applyObjectTransform,
  captureTransform,
  cloneMeshDeep,
  disposeClipboardItem,
  getObjectDimensions,
  instantiateFromClipboard,
  mirrorObjectAlongAxis,
  resetObjectTransform,
  serializeToClipboard,
  transformsEqual,
} from './editor/objectOps';
import {
  deselectAll,
  invertSelection,
  selectAll,
  selectInBox,
  selectInCircle,
  selectSingle,
  toggleSelection,
  type SelectionState,
} from './editor/selection';
import {
  applyPivotRotation,
  applyPivotScale,
  computePivotPosition,
  DEFAULT_SNAP_SETTINGS,
  snapPosition,
  snapRotationRad,
  snapScale,
  toggleAxisLock,
} from './editor/snapping';
import type {
  AlignMode,
  Axis,
  AxisLockState,
  BooleanMode,
  ClipboardItem,
  ConstraintType,
  ModifierConfig,
  ModifierType,
  ObjectCollection,
  ObjectConstraint,
  PivotMode,
  SnapSettings,
  TransformSnapshot,
} from './editor/types';
import { alignObjects, centerObjects, distributeObjects } from './editor/alignment';
import { joinObjects, mergeVerticesByDistance, performBooleanOperation, separateLooseParts } from './editor/booleanOps';
import { addConstraint, evaluateConstraints, getConstraints, removeConstraint, toggleConstraint, updateConstraint } from './editor/constraints';
import { addMembersToCollection, createCollection, createGroupForObjects, reassignChildrenBeforeDelete, removeMembersFromCollection, reorderObjectInList, setParentKeepWorld, sortObjectsAsHierarchyTree, ungroupObjects, unparentKeepWorld } from './editor/hierarchy';
import { addModifier, applyModifier, getModifiers, moveModifier, removeModifier, toggleModifier, updateModifierParams } from './editor/modifiers';
import { setOriginToCenterOfMass, setOriginToCursor, setOriginToGeometry } from './editor/originOps';
import { SurfaceInteractionTracker, type SurfaceHitRecord } from './editor/surfaceTracker';
import { analyzeReferenceImage, matchReferenceToSurface, SurfaceRigApplier, type ReferenceImageAnalysis, type SurfaceMatch, type RigFitResult, type SurfaceRig } from './editor/referenceRig';
import { planReferenceImageForMeshPart } from './editor/referenceImageProjection';
import { adaptiveRiggingAssistant, type RiggingAction, type RiggingSuggestion, type RiggingContext } from './ml/MLMaster';

type ShapeKind = 'rectangle' | 'square' | 'circle' | 'ellipse' | 'triangle' | 'rightTriangle' | 'diamond' | 'pentagon' | 'hexagon' | 'octagon' | 'star' | 'arrow' | 'box' | 'sphere' | 'cylinder' | 'cone' | 'triangularPrism' | 'squarePyramid' | 'tetrahedron' | 'octahedron' | 'dodecahedron' | 'capsule';
type ToolMode = 'select' | 'move' | 'rotate' | 'scale' | 'boxSelect' | 'circleSelect' | 'add' | 'brush' | 'text' | 'polygon';

const SHAPES_2D: { id: ShapeKind; label: string; icon: string }[] = [
  { id: 'rectangle', label: 'Rectangle', icon: '▭' },
  { id: 'square', label: 'Square', icon: '□' },
  { id: 'circle', label: 'Circle', icon: '○' },
  { id: 'ellipse', label: 'Ellipse', icon: '⬭' },
  { id: 'triangle', label: 'Triangle', icon: '△' },
  { id: 'rightTriangle', label: 'Right Triangle', icon: '◺' },
  { id: 'diamond', label: 'Diamond', icon: '◇' },
  { id: 'pentagon', label: 'Pentagon', icon: '⬠' },
  { id: 'hexagon', label: 'Hexagon', icon: '⬡' },
  { id: 'octagon', label: 'Octagon', icon: '⯃' },
  { id: 'star', label: 'Star', icon: '☆' },
  { id: 'arrow', label: 'Arrow', icon: '➜' },
];
const SHAPES_3D: { id: ShapeKind; label: string; icon: string }[] = [
  { id: 'box', label: 'Cube', icon: '▧' },
  { id: 'sphere', label: 'Sphere', icon: '●' },
  { id: 'cylinder', label: 'Cylinder', icon: '▤' },
  { id: 'cone', label: 'Cone', icon: '▲' },
  { id: 'triangularPrism', label: 'Triangular Prism', icon: '◭' },
  { id: 'squarePyramid', label: 'Square Pyramid', icon: '🔺' },
  { id: 'tetrahedron', label: 'Tetrahedron', icon: '△' },
  { id: 'octahedron', label: 'Octahedron', icon: '◇' },
  { id: 'dodecahedron', label: 'Dodecahedron', icon: '⬢' },
  { id: 'capsule', label: 'Capsule', icon: '⬭' },
];

function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

function subdivideMeshGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry=source.toNonIndexed(); const p=geometry.getAttribute('position'); const uv=geometry.getAttribute('uv'); const positions:number[]=[]; const uvs:number[]=[];
  const v=(a:THREE.BufferAttribute | THREE.InterleavedBufferAttribute,i:number)=>[a.getX(i),a.getY(i),a.getZ(i)];
  const mid=(a:number[],b:number[])=>a.map((x,i)=>(x+b[i])*0.5);
  for(let i=0;i<p.count;i+=3){const a=v(p,i),b=v(p,i+1),c=v(p,i+2),ab=mid(a,b),bc=mid(b,c),ca=mid(c,a);for(const t of [[a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]])t.forEach(q=>positions.push(...q));if(uv){const ua=[uv.getX(i),uv.getY(i)],ub=[uv.getX(i+1),uv.getY(i+1)],uc=[uv.getX(i+2),uv.getY(i+2)],uab=mid(ua,ub),ubc=mid(ub,uc),uca=mid(uc,ua);for(const t of [[ua,uab,uca],[uab,ub,ubc],[uca,ubc,uc],[uab,ubc,uca]])t.forEach(q=>uvs.push(q[0],q[1]));}}
  const out=new THREE.BufferGeometry();out.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));if(uvs.length)out.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));out.computeVertexNormals();out.computeBoundingBox();out.computeBoundingSphere();geometry.dispose();return out;
}

export default function App() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneFileInputRef = useRef<HTMLInputElement | null>(null);
  const referenceImageInputRef = useRef<HTMLInputElement | null>(null);
  const surfaceTrackerRef = useRef(new SurfaceInteractionTracker(256));
  const inspectorElementRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const gridRef = useRef<THREE.Object3D | null>(null);
  const raycasterRef = useRef(new THREE.Raycaster());
  const objectsRef = useRef<THREE.Mesh[]>([]);
  const selectedRef = useRef<THREE.Mesh | null>(null);
  const toolRef = useRef<ToolMode>('select');
  const shapeRef = useRef<ShapeKind>('box');
  const colorRef = useRef('#6587ff');
  const brushSizeRef = useRef(18);
  const brushOpacityRef = useRef(1);
  const brushHardnessRef = useRef(0.82);
  const eraserRef = useRef(false);
  const drawingRef = useRef(false);
  const wireframeRef = useRef(false);
  const textValueRef = useRef('Your text');
  const textStyleRef = useRef({ fontFamily: 'Arial', fontSize: 96, bold: false, italic: false, underline: false, color: '#ffffff', opacity: 1 });
  const applyTextRef = useRef(false);
  const mergeQueueRef = useRef<THREE.Mesh[]>([]);
  const pendingMergeRef = useRef<THREE.Mesh | null>(null);
  const [position, setPosition] = useState({ x: 0, y: 0, z: 0 });
  const [showMesh, setShowMesh] = useState(false);
  const [textValue, setTextValue] = useState('Your text');
  const [textStyle, setTextStyle] = useState({ fontFamily: 'Arial', fontSize: 96, bold: false, italic: false, underline: false, color: '#ffffff', opacity: 1 });
  const [isTextSelected, setIsTextSelected] = useState(false);
  const [applyTextMode, setApplyTextMode] = useState(false);
  const textBoundsRef = useRef<THREE.BoxHelper | null>(null);
  const [mergePrompt, setMergePrompt] = useState<{ first: string; second: string } | null>(null);
  const [meshTabAvailable,setMeshTabAvailable]=useState(false);
  const [showMeshTab,setShowMeshTab]=useState(false);
  const [meshEditActive,setMeshEditActive]=useState(false);
  const [showMeshVectorPoints,setShowMeshVectorPoints]=useState(false);
  const [meshGeometryRevision,setMeshGeometryRevision]=useState(0);
  const vectorHandlesRef=useRef<THREE.Group|null>(null);
  const meshVectorModeRef=useRef(false);
  const [meshParts,setMeshParts]=useState<{name:string;position:THREE.Vector3}[]>([]);
  const [showShapePalette,setShowShapePalette]=useState(true);
  const [shapeCategory,setShapeCategory]=useState<'2d'|'3d'>('2d');
  type CustomShapeType = 'prism'|'pyramid'|'frustum'|'cylinder'|'cone'|'truncatedCone'|'triangularPrism'|'hexagonalPrism'|'pentagonalPyramid'|'octagonalPyramid'|'bipyramid'|'hollowPrism'|'dome';
  const [customShapeType,setCustomShapeType]=useState<CustomShapeType>('prism');
  const [customSides,setCustomSides]=useState(6);
  const [customLength,setCustomLength]=useState(2);
  const [customBreadth,setCustomBreadth]=useState(2);
  const [customHeight,setCustomHeight]=useState(2);
  const [customRotation,setCustomRotation]=useState(0);
  const [customColor,setCustomColor]=useState('#6587ff');
  const [customSmooth,setCustomSmooth]=useState(false);
  const [polygonPointCount,setPolygonPointCount]=useState(0);
  const polygonPointsRef=useRef<THREE.Vector2[]>([]);
  const meshEditBackupRef=useRef<{mesh:THREE.Mesh;geometry:THREE.BufferGeometry;material:THREE.Material|THREE.Material[];transform:ReturnType<typeof captureTransform>}|null>(null);
  const sizeDragRef=useRef<{mesh:THREE.Mesh;before:ReturnType<typeof captureTransform>}|null>(null);
  const [tool, setTool] = useState<ToolMode>('select');
  const [shape, setShape] = useState<ShapeKind>('box');
  const [color, setColor] = useState('#6587ff');
  const [hue, setHue] = useState(220);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [brushSize, setBrushSize] = useState(18);
  const [brushOpacity, setBrushOpacity] = useState(1);
  const [brushHardness, setBrushHardness] = useState(0.82);
  const [eraser, setEraser] = useState(false);
  const [selectedName, setSelectedName] = useState('Nothing selected');
  const [inspector, setInspector] = useState({ length: 1.15, breadth: 1.15, height: 1.15, opacity: 1, color: '#6587ff' });
  const [dimensionDrafts, setDimensionDrafts] = useState({ length: '1.150', breadth: '1.150', height: '1.150' });
  const [objectCount, setObjectCount] = useState(0);
  const [referenceImage, setReferenceImage] = useState<{ name: string; dataUrl: string } | null>(null);
  const [referenceApplyDismissed, setReferenceApplyDismissed] = useState(false);
  const [lastSurfaceHit, setLastSurfaceHit] = useState<SurfaceHitRecord | null>(null);
  const [referenceAnalysis, setReferenceAnalysis] = useState<ReferenceImageAnalysis | null>(null);
  const referenceAnalysisRef = useRef<ReferenceImageAnalysis | null>(null);
  const [referenceMatch, setReferenceMatch] = useState<SurfaceMatch | null>(null);
  const [surfaceRig, setSurfaceRig] = useState<SurfaceRig | null>(null);
  const [rigFitResult, setRigFitResult] = useState<RigFitResult | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [cameraView, setCameraView] = useState<'perspective' | 'top' | 'front' | 'right'>('perspective');
  const [showOutliner, setShowOutliner] = useState(true);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [status, setStatus] = useState('Ready');

  // --- Object Control System state & refs ---
  const historyRef = useRef<HistoryManager>(new HistoryManager(100));
  const [historyStatus, setHistoryStatus] = useState<HistoryStatus>(() => historyRef.current.getStatus());
  const partBaselineRef = useRef(new Map<string, { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; transform: ReturnType<typeof captureTransform> }>());
  const selectionRef = useRef<SelectionState<THREE.Mesh>>({ items: [], active: null });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [, setSceneRevision] = useState(0);
  const selectionHelpersRef = useRef<Map<THREE.Mesh, THREE.BoxHelper>>(new Map());
  const transformControlsRef = useRef<TransformControls | null>(null);
  const pivotProxyRef = useRef<THREE.Object3D | null>(null);
  const cursor3DRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 0, 0));
  const cursorHelperRef = useRef<THREE.Group | null>(null);
  const gizmoDraggingRef = useRef(false);
  const clipboardRef = useRef<ClipboardItem[]>([]);
  const [clipboardCount, setClipboardCount] = useState(0);

  const [pivotMode, setPivotMode] = useState<PivotMode>('median');
  const pivotModeRef = useRef<PivotMode>('median');
  const [axisLock, setAxisLock] = useState<AxisLockState>({ x: true, y: true, z: true });
  const axisLockRef = useRef<AxisLockState>({ x: true, y: true, z: true });
  const [snapSettings, setSnapSettings] = useState<SnapSettings>(DEFAULT_SNAP_SETTINGS);
  const snapSettingsRef = useRef<SnapSettings>(DEFAULT_SNAP_SETTINGS);
  const [showSnapPanel, setShowSnapPanel] = useState(false);
  const [uniformScale, setUniformScale] = useState(false);
  const uniformScaleRef = useRef(false);
  const [inspectorExpanded, setInspectorExpanded] = useState(true);
  const [circleRadius, setCircleRadius] = useState(64);
  const circleRadiusRef = useRef(64);
  const [boxSelectRect, setBoxSelectRect] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [circleReticle, setCircleReticle] = useState<{ x: number; y: number } | null>(null);

  const [transformState, setTransformState] = useState({
    loc: { x: 0, y: 0, z: 0 },
    rot: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    visible: true,
    locked: false,
  });
  const [nameDraft, setNameDraft] = useState('');
  const [locDrafts, setLocDrafts] = useState({ x: '0.000', y: '0.000', z: '0.000' });
  const [rotDrafts, setRotDrafts] = useState({ x: '0.0', y: '0.0', z: '0.0' });
  const [scaleDrafts, setScaleDrafts] = useState({ x: '1.000', y: '1.000', z: '1.000' });

  const bumpScene = useCallback(() => setSceneRevision((v) => v + 1), []);

  const getAdaptiveRiggingContext = useCallback((overrides: Partial<RiggingContext> = {}): RiggingContext => {
    const selected = selectedRef.current;
    const positionAttribute = selected?.geometry.getAttribute('position');
    return {
      boneCount: Number(selected?.userData.boneCount ?? 0),
      jointCount: Number(selected?.userData.jointCount ?? 0),
      meshComplexity: positionAttribute?.count ?? 0,
      isMirrored: Boolean(selected && selected.scale.x < 0),
      hasExistingRig: Boolean(selected?.userData.rig || selected?.userData.skeleton),
      ...overrides,
    };
  }, []);

  const refreshAdaptiveSuggestions = useCallback(async () => {
    setMlBusy(true);
    try {
      const count = await adaptiveRiggingAssistant.getFeedbackCount();
      const suggestions = await adaptiveRiggingAssistant.getSuggestions(getAdaptiveRiggingContext(), 4);
      setMlFeedbackCount(count);
      setMlSuggestions(suggestions);
      setMlMessage(count === 0 ? 'No feedback yet. Mark suggestions useful or not useful to start learning.' : count + ' feedback examples stored locally.');
    } catch (error) {
      setMlMessage('Learning is temporarily unavailable: ' + String(error));
    } finally {
      setMlBusy(false);
    }
  }, [getAdaptiveRiggingContext]);

  const submitAdaptiveFeedback = useCallback(async (action: RiggingAction, accepted: boolean, contextOverrides: Partial<RiggingContext> = {}) => {
    setMlBusy(true);
    try {
      await adaptiveRiggingAssistant.recordFeedback(action, accepted, getAdaptiveRiggingContext(contextOverrides));
      await refreshAdaptiveSuggestions();
    } catch (error) {
      setMlMessage('Could not save feedback: ' + String(error));
      setMlBusy(false);
    }
  }, [getAdaptiveRiggingContext, refreshAdaptiveSuggestions]);

  const submitDefaultSystemFeedback = useCallback(async (accepted: boolean, contextOverrides: Partial<RiggingContext>) => {
    setMlBusy(true);
    try {
      const context = getAdaptiveRiggingContext(contextOverrides);
      await Promise.all([
        adaptiveRiggingAssistant.recordDefaultSystemFeedback(accepted, context),
        adaptiveRiggingAssistant.recordFeedback('default-machine-system', accepted, context),
      ]);
      await refreshAdaptiveSuggestions();
    } catch (error) {
      setMlMessage('Could not save default-system feedback: ' + String(error));
      setMlBusy(false);
    }
  }, [getAdaptiveRiggingContext, refreshAdaptiveSuggestions]);

  const trainAdaptiveModel = useCallback(async () => {
    setMlBusy(true);
    try {
      const result = await adaptiveRiggingAssistant.train();
      setMlMessage(result.trained ? 'Adaptive rankings recalculated from ' + result.examples + ' explicit feedback examples.' : (result.reason ?? 'More feedback is needed before training.'));
      await refreshAdaptiveSuggestions();
    } catch (error) {
      setMlMessage('Model training unavailable: ' + String(error));
    } finally {
      setMlBusy(false);
    }
  }, [refreshAdaptiveSuggestions]);

  const resetAdaptiveLearning = useCallback(async () => {
    setMlBusy(true);
    try {
      await adaptiveRiggingAssistant.reset();
      setMlSuggestions([]);
      setMlFeedbackCount(0);
      setMlMessage('Local learning history and saved model have been reset.');
    } catch (error) {
      setMlMessage('Reset failed: ' + String(error));
    } finally {
      setMlBusy(false);
    }
  }, []);

  useEffect(() => historyRef.current.subscribe(setHistoryStatus), []);
  useEffect(() => { void refreshAdaptiveSuggestions(); }, [refreshAdaptiveSuggestions]);
  useEffect(() => { pivotModeRef.current = pivotMode; }, [pivotMode]);
  useEffect(() => { axisLockRef.current = axisLock; }, [axisLock]);
  useEffect(() => { snapSettingsRef.current = snapSettings; }, [snapSettings]);
  useEffect(() => { uniformScaleRef.current = uniformScale; }, [uniformScale]);
  useEffect(() => { circleRadiusRef.current = circleRadius; }, [circleRadius]);

  // --- Part 2: Advanced Object Management state & refs ---
  const [rightTab, setRightTab] = useState<'scene' | 'object' | 'modifiers' | 'constraints' | 'assistant'>('scene');
  const [mlSuggestions, setMlSuggestions] = useState<RiggingSuggestion[]>([]);
  const [mlFeedbackCount, setMlFeedbackCount] = useState(0);
  const [mlMessage, setMlMessage] = useState('Collecting explicit feedback.');
  const [mlBusy, setMlBusy] = useState(false);
  const [collections, setCollections] = useState<ObjectCollection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(null);
  const customPivotRef = useRef<THREE.Vector3>(new THREE.Vector3(0, 0, 0));
  const [customPivotText, setCustomPivotText] = useState('0.00, 0.00, 0.00');
  const [alignToActive, setAlignToActive] = useState(true);
  const [mergeThreshold, setMergeThreshold] = useState(0.01);
  const [newModifierType, setNewModifierType] = useState<ModifierType>('bevel');
  const [newConstraintType, setNewConstraintType] = useState<ConstraintType>('copyLocation');
  const [activeModifiers, setActiveModifiers] = useState<ModifierConfig[]>([]);
  const [activeConstraints, setActiveConstraints] = useState<ObjectConstraint[]>([]);

  const syncPanelMetadata = useCallback((mesh: THREE.Mesh | null) => {
    setActiveModifiers(mesh ? getModifiers(mesh) : []);
    setActiveConstraints(mesh ? getConstraints(mesh) : []);
  }, []);

  useEffect(() => { setDimensionDrafts({ length: inspector.length.toFixed(3), breadth: inspector.breadth.toFixed(3), height: inspector.height.toFixed(3) }); }, [inspector.length, inspector.breadth, inspector.height]);
  useEffect(() => { setLocDrafts({ x: transformState.loc.x.toFixed(3), y: transformState.loc.y.toFixed(3), z: transformState.loc.z.toFixed(3) }); }, [transformState.loc.x, transformState.loc.y, transformState.loc.z]);
  useEffect(() => { setRotDrafts({ x: transformState.rot.x.toFixed(1), y: transformState.rot.y.toFixed(1), z: transformState.rot.z.toFixed(1) }); }, [transformState.rot.x, transformState.rot.y, transformState.rot.z]);
  useEffect(() => { setScaleDrafts({ x: transformState.scale.x.toFixed(3), y: transformState.scale.y.toFixed(3), z: transformState.scale.z.toFixed(3) }); }, [transformState.scale.x, transformState.scale.y, transformState.scale.z]);

  const syncInspectorFromActive = useCallback((mesh: THREE.Mesh | null) => {
    syncPanelMetadata(mesh);
    if (!mesh) {
      setSelectedName('Nothing selected');
      setNameDraft('');
      setIsTextSelected(false);
      setTransformState({ loc: { x: 0, y: 0, z: 0 }, rot: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, visible: true, locked: false });
      return;
    }
    const dims = getObjectDimensions(mesh);
    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const matColor = mat && 'color' in mat ? '#' + mat.color.getHexString() : '#ffffff';
    setSelectedName(mesh.name);
    setNameDraft(mesh.name);
    setIsTextSelected(Boolean(mesh.userData.isText));
    setPosition({ x: mesh.position.x, y: mesh.position.y, z: mesh.position.z });
    setInspector({
      length: Number(dims.length.toFixed(3)),
      breadth: Number(dims.breadth.toFixed(3)),
      height: Number(dims.height.toFixed(3)),
      opacity: mat?.opacity ?? 1,
      color: matColor,
    });
    setTransformState({
      loc: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z },
      rot: {
        x: THREE.MathUtils.radToDeg(mesh.rotation.x),
        y: THREE.MathUtils.radToDeg(mesh.rotation.y),
        z: THREE.MathUtils.radToDeg(mesh.rotation.z),
      },
      scale: { x: mesh.scale.x, y: mesh.scale.y, z: mesh.scale.z },
      visible: mesh.visible,
      locked: Boolean(mesh.userData.locked),
    });
  }, []);

  const syncGizmoRef = useRef<() => void>(() => {});
  const syncSelectionVisuals = useCallback(() => {
    const scene = sceneRef.current;
    const helpers = selectionHelpersRef.current;
    const { items, active } = selectionRef.current;
    const itemSet = new Set(items);
    if (scene) {
      helpers.forEach((helper, mesh) => {
        if (!itemSet.has(mesh) || !objectsRef.current.includes(mesh) && !mesh.userData.mergeOwner) {
          scene.remove(helper);
          helper.geometry.dispose();
          (helper.material as THREE.Material).dispose();
          helpers.delete(mesh);
        }
      });
      items.forEach((mesh) => {
        if (!mesh.visible) {
          const existing = helpers.get(mesh);
          if (existing) {
            scene.remove(existing);
            existing.geometry.dispose();
            (existing.material as THREE.Material).dispose();
            helpers.delete(mesh);
          }
          return;
        }
        const targetColor = mesh === active ? 0xff9a45 : 0x5eb4ff;
        let helper = helpers.get(mesh);
        if (!helper) {
          helper = new THREE.BoxHelper(mesh, targetColor);
          helper.name = '__selection_helper';
          const mat = helper.material as THREE.LineBasicMaterial;
          mat.depthTest = false;
          mat.transparent = true;
          mat.opacity = 0.92;
          helper.renderOrder = 998;
          scene.add(helper);
          helpers.set(mesh, helper);
        } else {
          (helper.material as THREE.LineBasicMaterial).color.setHex(targetColor);
          helper.update();
        }
      });
    }
    syncGizmoRef.current();
  }, []);

  const applySelection = useCallback((next: SelectionState<THREE.Mesh>, statusMessage?: string) => {
    next.items.forEach((mesh) => {
      if (!partBaselineRef.current.has(mesh.uuid)) {
        partBaselineRef.current.set(mesh.uuid, {
          geometry: mesh.geometry.clone(),
          material: Array.isArray(mesh.material) ? mesh.material.map((item) => item.clone()) : mesh.material.clone(),
          transform: captureTransform(mesh),
        });
      }
    });
    selectionRef.current = next;
    selectedRef.current = next.active;
    setSelectedIds(next.items.map((m) => m.uuid));
    syncInspectorFromActive(next.active);
    syncSelectionVisuals();
    if (statusMessage) setStatus(statusMessage);
  }, [syncInspectorFromActive, syncSelectionVisuals]);
  const regenerateAnatomicalRig = useCallback(async () => {
    const source = selectedRef.current;
    if (!source || source.userData.isText) { setStatus('Select a solid mesh before generating an anatomical rig.'); return; }
    try {
      source.geometry.computeBoundingBox();
      const bounds = source.geometry.boundingBox?.clone();
      if (!bounds || bounds.isEmpty()) throw new Error('The selected mesh has no usable geometry bounds.');
      const topologyReport = await inspectManifoldGeometry(source.geometry);
      if (selectedRef.current !== source) return;
      const manager = new SkeletonManager();
      const rig = manager.buildSkeletonFromHierarchy('humanoid-' + source.uuid, createHumanoidBoneDescriptor(bounds));
      const bound = bindGeometryToHumanoid(source.geometry, rig);
      const validation = manager.validateSkinningAttributes(bound.geometry, rig.bones.length);
      if (!validation.valid || validation.unnormalizedVertices > 0) { bound.geometry.dispose(); manager.dispose(); throw new Error('Generated skin weights failed validation.'); }
      const skinned = new THREE.SkinnedMesh(bound.geometry, source.material);
      skinned.name = source.name;
      skinned.position.copy(source.position); skinned.quaternion.copy(source.quaternion); skinned.scale.copy(source.scale);
      skinned.castShadow = source.castShadow; skinned.receiveShadow = source.receiveShadow; skinned.visible = source.visible;
      skinned.userData = { ...source.userData, manifoldValidation: topologyReport, anatomicalRig: { type: 'humanoid', boneNames: rig.bones.map(bone => bone.name), generatedAt: Date.now(), weighting: 'nearest-segment inverse-distance heuristic' } };
      skinned.add(rig.rootBone); skinned.bind(rig.skeleton);
      const parent = source.parent ?? sceneRef.current;
      if (!parent) throw new Error('The selected mesh is not attached to a scene.');
      parent.add(skinned);
      for (const child of [...source.children]) skinned.add(child);
      parent.remove(source);
      objectsRef.current = objectsRef.current.map(mesh => mesh === source ? skinned : mesh);
      applySelection(selectSingle(skinned), 'Generated humanoid rig: ' + rig.bones.length + ' bones, ' + validation.vertexCount + ' weighted vertices. Manifold solid check: ' + (topologyReport.valid ? 'valid' : 'not a closed solid') + '.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Anatomical rig generation failed.'); }
  }, [applySelection]);

  const applyReferenceImageToSelectedSurface = useCallback(() => {
    const mesh = selectedRef.current; const reference = referenceImage; const hit = lastSurfaceHit;
    if (!mesh || !reference || !hit || hit.objectId !== mesh.uuid || !hit.localNormal) {
      setStatus('Select one model part, click that part, then choose a reference image.');
      return;
    }
    const image = new Image();
    image.onload = () => {
      let decalGeometry: THREE.BufferGeometry | null = null;
      let texture: THREE.CanvasTexture | null = null;
      let material: THREE.MeshStandardMaterial | null = null;
      try {
        mesh.updateMatrixWorld(true);
        const worldNormal = hit.worldNormal
          ? new THREE.Vector3(...hit.worldNormal).normalize()
          : new THREE.Vector3(...hit.localNormal).transformDirection(mesh.matrixWorld).normalize();
        const plan = planReferenceImageForMeshPart(mesh, worldNormal, image.naturalWidth, image.naturalHeight);
        const crop = plan.crop;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * (crop.u1 - crop.u0)));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * (crop.v1 - crop.v0)));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Reference texture canvas is unavailable.');
        context.drawImage(image, image.naturalWidth * crop.u0, image.naturalHeight * crop.v0,
          image.naturalWidth * (crop.u1 - crop.u0), image.naturalHeight * (crop.v1 - crop.v0),
          0, 0, canvas.width, canvas.height);
        texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = rendererRef.current?.capabilities.getMaxAnisotropy() ?? 1;
        material = new THREE.MeshStandardMaterial({
          map: texture, transparent: true, roughness: 1, metalness: 0,
          polygonOffset: true, polygonOffsetFactor: -4, depthWrite: false,
          side: THREE.DoubleSide,
        });
        decalGeometry = new DecalGeometry(mesh, plan.position, plan.orientation, plan.size);
        decalGeometry.applyMatrix4(mesh.matrixWorld.clone().invert());
        const previous = mesh.getObjectByName('__reference_image_decal');
        if (previous) {
          mesh.remove(previous);
          previous.traverse(node => {
            if (node instanceof THREE.Mesh) {
              node.geometry.dispose();
              const materials = Array.isArray(node.material) ? node.material : [node.material];
              materials.forEach(item => item.dispose());
            }
          });
        }
        const decal = new THREE.Mesh(decalGeometry, material);
        decal.name = '__reference_image_decal';
        decal.renderOrder = 20;
        mesh.add(decal);
        mesh.userData.referenceImageApplied = true;
        mesh.userData.referenceImageName = reference.name;
        mesh.userData.referenceImageScope = 'selected-mesh-part';
        mesh.userData.referenceImageCrop = crop;
        decalGeometry = null;
        texture = null;
        material = null;
        setStatus('Reference image applied across selected part: ' + reference.name);
      } catch (error) {
        decalGeometry?.dispose();
        texture?.dispose();
        material?.dispose();
        setStatus(error instanceof Error ? error.message : 'Reference image application failed.');
      }
    };
    image.onerror = () => setStatus('Could not decode the selected reference image.');
    image.src = reference.dataUrl;
  }, [referenceImage, lastSurfaceHit]);
  useEffect(() => { toolRef.current = tool; }, [tool]);
  useEffect(() => { shapeRef.current = shape; }, [shape]);
  useEffect(() => { colorRef.current = color; }, [color]);
  useEffect(() => { if (gridRef.current) gridRef.current.visible = showGrid; }, [showGrid]);
  useEffect(() => { wireframeRef.current = showMesh; objectsRef.current.forEach(mesh => { const old = mesh.getObjectByName('__mesh_wireframe'); if (showMesh && !old) { const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0x9ed8ff, transparent: true, opacity: 0.8 })); lines.name = '__mesh_wireframe'; mesh.add(lines); } else if (!showMesh && old) { mesh.remove(old); (old as THREE.LineSegments).geometry.dispose(); ((old as THREE.LineSegments).material as THREE.Material).dispose(); } }); }, [showMesh]);
  useEffect(() => { textValueRef.current = textValue; }, [textValue]);
  useEffect(() => { textStyleRef.current = textStyle; }, [textStyle]);
  useEffect(() => { const scene=sceneRef.current; if(!scene)return; if(applyTextMode&&selectedRef.current?.userData.isText){const helper=new THREE.BoxHelper(selectedRef.current,0xffffff);helper.name='__text_apply_bounds';scene.add(helper);textBoundsRef.current=helper;return()=>{scene.remove(helper);helper.geometry.dispose();(helper.material as THREE.Material).dispose();textBoundsRef.current=null;};} },[applyTextMode]);
  useEffect(() => { brushSizeRef.current = brushSize; }, [brushSize]);
  useEffect(() => { brushOpacityRef.current = brushOpacity; }, [brushOpacity]);
  useEffect(() => { brushHardnessRef.current = brushHardness; }, [brushHardness]);
  useEffect(() => { eraserRef.current = eraser; }, [eraser]);
  useEffect(() => { meshVectorModeRef.current = meshEditActive && showMeshVectorPoints; }, [meshEditActive,showMeshVectorPoints]);
  useEffect(() => {
    const scene=sceneRef.current;
    const mesh=meshEditActive?selectedRef.current:null;
    const previous=vectorHandlesRef.current;
    if(previous&&scene){scene.remove(previous);previous.traverse(child=>{if(child instanceof THREE.Mesh){child.geometry.dispose();(child.material as THREE.Material).dispose();}});vectorHandlesRef.current=null;}
    if(!scene||!mesh||!showMeshVectorPoints)return;
    const geometry=mesh.geometry;const position=geometry.getAttribute('position');if(!position)return;
    const groups=new Map<string,number[]>();
    const key=(x:number,y:number,z:number)=>`${x.toFixed(5)},${y.toFixed(5)},${z.toFixed(5)}`;
    for(let i=0;i<position.count;i++){const k=key(position.getX(i),position.getY(i),position.getZ(i));const list=groups.get(k)||[];list.push(i);groups.set(k,list);}
    const points=new Map<string,{center:THREE.Vector3;indices:number[];kind:'vertex'|'edge'|'face'}>();
    groups.forEach((indices,k)=>{const i=indices[0];points.set('v:'+k,{center:new THREE.Vector3(position.getX(i),position.getY(i),position.getZ(i)),indices,kind:'vertex'});});
    const endpointIndices=(v:THREE.Vector3)=>groups.get(key(v.x,v.y,v.z))||[];
    const edgeSeen=new Set<string>();
    for(let i=0;i+2<position.count;i+=3){
      const verts=[0,1,2].map(j=>new THREE.Vector3(position.getX(i+j),position.getY(i+j),position.getZ(i+j)));
      for(const [a,b] of [[0,1],[1,2],[2,0]]){const ka=key(verts[a].x,verts[a].y,verts[a].z),kb=key(verts[b].x,verts[b].y,verts[b].z);const ek=[ka,kb].sort().join('|');if(edgeSeen.has(ek))continue;edgeSeen.add(ek);const indices=[...endpointIndices(verts[a]),...endpointIndices(verts[b])];points.set('e:'+ek,{center:verts[a].clone().add(verts[b]).multiplyScalar(.5),indices,kind:'edge'});}
      const center=verts[0].clone().add(verts[1]).add(verts[2]).multiplyScalar(1/3);const fk=`${i}:${key(center.x,center.y,center.z)}`;points.set('f:'+fk,{center,indices:[...endpointIndices(verts[0]),...endpointIndices(verts[1]),...endpointIndices(verts[2])],kind:'face'});
    }
    const bounds=geometry.boundingBox||new THREE.Box3().setFromBufferAttribute(position as THREE.BufferAttribute);const size=bounds.getSize(new THREE.Vector3());const radius=Math.max(.018,Math.min(.045,Math.max(size.x,size.y,size.z)*.018));
    const group=new THREE.Group();group.name='__mesh_vector_points';
    points.forEach(point=>{const material=new THREE.MeshBasicMaterial({color:point.kind==='vertex'?0xffd08a:point.kind==='edge'?0x73c7ff:0x9be5b1,depthTest:false});const handle=new THREE.Mesh(new THREE.SphereGeometry(radius,10,8),material);handle.position.copy(mesh.localToWorld(point.center.clone()));handle.renderOrder=1000;handle.userData.vertexIndices=point.indices;handle.userData.localPosition=point.center.clone();handle.userData.pointKind=point.kind;group.add(handle);});
    scene.add(group);vectorHandlesRef.current=group;
    return()=>{scene.remove(group);group.traverse(child=>{if(child instanceof THREE.Mesh){child.geometry.dispose();(child.material as THREE.Material).dispose();}});if(vectorHandlesRef.current===group)vectorHandlesRef.current=null;};
  },[showMeshVectorPoints,meshEditActive,selectedName,meshGeometryRevision]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#20242c');
    sceneRef.current = scene;
    const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 500);
    camera.position.set(8, 7, 9);
    camera.lookAt(0, 0, 0);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    const compactViewport = window.matchMedia('(max-width: 850px)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compactViewport ? 1.2 : 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.className = 'viewport-canvas';
    host.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.target.set(0, 0.5, 0);
    controls.minDistance = 2.5;
    controls.maxDistance = 35;
    controls.maxPolarAngle = Math.PI * 0.49;
    controlsRef.current = controls;

    scene.add(new THREE.HemisphereLight(0xdce8ff, 0x34313b, 2.0));
    const key = new THREE.DirectionalLight(0xffffff, 3.0);
    key.position.set(5, 10, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(compactViewport ? 256 : 512, compactViewport ? 256 : 512);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x8ab8ff, 1.0);
    fill.position.set(-6, 4, -4);
    scene.add(fill);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshStandardMaterial({ color: '#303640', roughness: 0.88, metalness: 0.05 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.035;
    ground.receiveShadow = true;
    ground.name = 'Stage';
    scene.add(ground);

    const grid = new THREE.GridHelper(40, 40, 0x687384, 0x414955);
    grid.position.y = -0.02;
    grid.name = 'Stage grid';
    grid.visible = showGrid;
    gridRef.current = grid;
    scene.add(grid);

    const axes = new THREE.AxesHelper(1.6);
    axes.position.set(-4.5, 0.01, -4.5);
    scene.add(axes);

    // 3D Cursor visual (Blender-inspired ring + crosshair)
    const cursorGroup = new THREE.Group();
    cursorGroup.name = '__cursor_3d';
    const ringGeo = new THREE.TorusGeometry(0.24, 0.018, 8, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xff5a5a, depthTest: false, transparent: true, opacity: 0.9 });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.renderOrder = 999;
    cursorGroup.add(ringMesh);
    const crossGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.38, 0, 0), new THREE.Vector3(0.38, 0, 0),
      new THREE.Vector3(0, -0.38, 0), new THREE.Vector3(0, 0.38, 0),
      new THREE.Vector3(0, 0, -0.38), new THREE.Vector3(0, 0, 0.38),
    ]);
    const crossMat = new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.85 });
    const crossLines = new THREE.LineSegments(crossGeo, crossMat);
    crossLines.renderOrder = 999;
    cursorGroup.add(crossLines);
    cursorGroup.position.copy(cursor3DRef.current);
    scene.add(cursorGroup);
    cursorHelperRef.current = cursorGroup;

    // Hidden pivot proxy driven by TransformControls
    const pivotProxy = new THREE.Object3D();
    pivotProxy.name = '__transform_pivot_proxy';
    scene.add(pivotProxy);
    pivotProxyRef.current = pivotProxy;

    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setSize(0.85);
    const tcHelper = transformControls.getHelper();
    tcHelper.name = '__transform_gizmo';
    scene.add(tcHelper);
    transformControlsRef.current = transformControls;

    let dragEntries: Array<{
      mesh: THREE.Mesh;
      before: TransformSnapshot;
      startPos: THREE.Vector3;
      startQuat: THREE.Quaternion;
      startScale: THREE.Vector3;
    }> = [];
    let proxyStartPos = new THREE.Vector3();
    let proxyStartQuat = new THREE.Quaternion();
    let proxyStartScale = new THREE.Vector3(1, 1, 1);

    const syncGizmo = () => {
      const currentTool = toolRef.current;
      const mode = currentTool === 'move' ? 'translate' : currentTool === 'rotate' ? 'rotate' : currentTool === 'scale' ? 'scale' : null;
      const unlockedSelected = selectionRef.current.items.filter((m) => !m.userData.locked && m.visible);
      if (!mode || unlockedSelected.length === 0) {
        transformControls.detach();
        return;
      }
      transformControls.setMode(mode);
      const lock = axisLockRef.current;
      transformControls.showX = lock.x;
      transformControls.showY = lock.y;
      transformControls.showZ = lock.z;
      const pivotPos = computePivotPosition(unlockedSelected, pivotModeRef.current, cursor3DRef.current, selectionRef.current.active, customPivotRef.current);
      pivotProxy.position.copy(pivotPos);
      if (unlockedSelected.length === 1 && pivotModeRef.current !== 'cursor') {
        pivotProxy.quaternion.copy(unlockedSelected[0].quaternion);
      } else {
        pivotProxy.quaternion.identity();
      }
      pivotProxy.scale.set(1, 1, 1);
      pivotProxy.updateMatrixWorld(true);
      if (transformControls.object !== pivotProxy) {
        transformControls.attach(pivotProxy);
      }
    };
    syncGizmoRef.current = syncGizmo;

    transformControls.addEventListener('dragging-changed', (event) => {
      const isDragging = Boolean((event as { value: unknown }).value);
      gizmoDraggingRef.current = isDragging;
      controls.enabled = !isDragging;
      if (isDragging) {
        const unlocked = selectionRef.current.items.filter((m) => !m.userData.locked && m.visible);
        dragEntries = unlocked.map((mesh) => ({
          mesh,
          before: captureTransform(mesh),
          startPos: mesh.position.clone(),
          startQuat: mesh.quaternion.clone(),
          startScale: mesh.scale.clone(),
        }));
        proxyStartPos.copy(pivotProxy.position);
        proxyStartQuat.copy(pivotProxy.quaternion);
        proxyStartScale.copy(pivotProxy.scale);
      } else {
        const changed = dragEntries
          .map((entry) => ({
            object: entry.mesh,
            before: entry.before,
            after: captureTransform(entry.mesh),
          }))
          .filter((item) => !transformsEqual(item.before, item.after));
        if (changed.length > 0) {
          const label =
            transformControls.getMode() === 'translate'
              ? 'Move'
              : transformControls.getMode() === 'rotate'
                ? 'Rotate'
                : 'Scale';
          historyRef.current.push(
            new TransformCommand(
              changed.length > 1 ? `${label} ${changed.length} objects` : `${label} ${changed[0].object.name}`,
              changed,
              () => {
                syncInspectorFromActive(selectionRef.current.active);
                syncSelectionVisuals();
              },
            ),
          );
          setStatus(`${label} applied to ${changed.length} object${changed.length === 1 ? '' : 's'}`);
        }
        dragEntries = [];
        syncGizmo();
        syncInspectorFromActive(selectionRef.current.active);
      }
    });

    transformControls.addEventListener('objectChange', () => {
      if (!gizmoDraggingRef.current || dragEntries.length === 0) return;
      const mode = transformControls.getMode();
      const snap = snapSettingsRef.current;
      const lock = axisLockRef.current;
      const pMode = pivotModeRef.current;

      if (mode === 'translate') {
        const rawDelta = pivotProxy.position.clone().sub(proxyStartPos);
        if (!lock.x) rawDelta.x = 0;
        if (!lock.y) rawDelta.y = 0;
        if (!lock.z) rawDelta.z = 0;

        dragEntries.forEach((entry) => {
          const nextPos = entry.startPos.clone().add(rawDelta);
          const snapped = snapPosition(nextPos, snap, lock, entry.startPos);
          entry.mesh.position.copy(snapped);
          entry.mesh.updateMatrixWorld(true);
        });
      } else if (mode === 'rotate') {
        let deltaQuat = pivotProxy.quaternion.clone().multiply(proxyStartQuat.clone().invert()).normalize();
        if (snap.enabled && snap.angleSnap) {
          const e = new THREE.Euler().setFromQuaternion(deltaQuat, 'XYZ');
          const snappedE = snapRotationRad(e, snap, lock, new THREE.Euler(0, 0, 0));
          deltaQuat.setFromEuler(snappedE);
        }
        dragEntries.forEach((entry) => {
          applyPivotRotation(entry.mesh, entry.startPos, entry.startQuat, deltaQuat, proxyStartPos, pMode);
        });
      } else if (mode === 'scale') {
        const ratio = new THREE.Vector3(
          lock.x ? pivotProxy.scale.x / Math.max(Math.abs(proxyStartScale.x), 0.0001) : 1,
          lock.y ? pivotProxy.scale.y / Math.max(Math.abs(proxyStartScale.y), 0.0001) : 1,
          lock.z ? pivotProxy.scale.z / Math.max(Math.abs(proxyStartScale.z), 0.0001) : 1,
        );
        if (uniformScaleRef.current) {
          const dx = Math.abs(ratio.x - 1);
          const dy = Math.abs(ratio.y - 1);
          const dz = Math.abs(ratio.z - 1);
          const dominant = dx >= dy && dx >= dz ? ratio.x : dy >= dz ? ratio.y : ratio.z;
          ratio.set(lock.x ? dominant : 1, lock.y ? dominant : 1, lock.z ? dominant : 1);
        }
        dragEntries.forEach((entry) => {
          applyPivotScale(entry.mesh, entry.startPos, entry.startScale, ratio, proxyStartPos, pMode);
          if (snap.enabled && snap.incrementSnap) {
            entry.mesh.scale.copy(snapScale(entry.mesh.scale, snap, lock, entry.startScale));
            entry.mesh.updateMatrixWorld(true);
          }
        });
      }
      selectionHelpersRef.current.forEach((helper) => helper.update());
      syncInspectorFromActive(selectionRef.current.active);
    });

    const resize = () => {
      const w = Math.max(host.clientWidth, 1);
      const h = Math.max(host.clientHeight, 1);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    let frame = 0;
    let active = true;
    const render = () => {
      if (!active || document.hidden) return;
      frame = requestAnimationFrame(render);
      controls.update();
      evaluateConstraints(objectsRef.current);
      selectionHelpersRef.current.forEach((helper) => helper.update());
      const inspectorElement = inspectorElementRef.current;
      const selected = selectedRef.current;
      if (inspectorElement && selected) {
        selected.updateWorldMatrix(true, false);
        const anchor = new THREE.Box3().setFromObject(selected).getCenter(new THREE.Vector3()).project(camera);
        const width = host.clientWidth;
        const height = host.clientHeight;
        inspectorElement.style.left = `${Math.max(175, Math.min(width - 175, (anchor.x * 0.5 + 0.5) * width))}px`;
        inspectorElement.style.top = `${Math.max(120, Math.min(height - 20, (-anchor.y * 0.5 + 0.5) * height - 18))}px`;
        inspectorElement.style.visibility = anchor.z >= -1 && anchor.z <= 1 ? 'visible' : 'hidden';
      }
      renderer.render(scene, camera);
    };
    const handleVisibilityChange = () => {
      if (document.hidden) cancelAnimationFrame(frame);
      else render();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    render();

    const raycast = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      );
      const raycaster = raycasterRef.current;
      raycaster.setFromCamera(ndc, camera);
      return raycaster;
    };

    const makeShape = (kind: ShapeKind) => {
      let geometry: THREE.BufferGeometry;
      const makeFlatShape = (shape:THREE.Shape) => { const flat=new THREE.ExtrudeGeometry(shape,{depth:0.09,bevelEnabled:false,curveSegments:32});flat.rotateX(-Math.PI/2);return flat; };
      const regularPolygon = (sides:number,radius=0.68,rotation=-Math.PI/2) => {const path=new THREE.Shape();for(let i=0;i<sides;i++){const a=rotation+i*Math.PI*2/sides,x=Math.cos(a)*radius,y=Math.sin(a)*radius;if(i===0)path.moveTo(x,y);else path.lineTo(x,y);}path.closePath();return path;};
      switch (kind) {
        case 'rectangle': {const s=new THREE.Shape();s.moveTo(-.8,-.48);s.lineTo(.8,-.48);s.lineTo(.8,.48);s.lineTo(-.8,.48);s.closePath();geometry=makeFlatShape(s);break;}
        case 'square': {const s=new THREE.Shape();s.moveTo(-.62,-.62);s.lineTo(.62,-.62);s.lineTo(.62,.62);s.lineTo(-.62,.62);s.closePath();geometry=makeFlatShape(s);break;}
        case 'circle': geometry=makeFlatShape(new THREE.Shape().absarc(0,0,.68,0,Math.PI*2,false));break;
        case 'ellipse': {const s=new THREE.Shape();s.absellipse(0,0,.82,.48,0,Math.PI*2,false,0);geometry=makeFlatShape(s);break;}
        case 'triangle': geometry=makeFlatShape(regularPolygon(3,.78));break;
        case 'rightTriangle': {const s=new THREE.Shape();s.moveTo(-.72,-.62);s.lineTo(.72,-.62);s.lineTo(-.72,.62);s.closePath();geometry=makeFlatShape(s);break;}
        case 'diamond': {const s=new THREE.Shape();s.moveTo(0,.82);s.lineTo(.62,0);s.lineTo(0,-.82);s.lineTo(-.62,0);s.closePath();geometry=makeFlatShape(s);break;}
        case 'pentagon': geometry=makeFlatShape(regularPolygon(5));break;
        case 'hexagon': geometry=makeFlatShape(regularPolygon(6));break;
        case 'octagon': geometry=makeFlatShape(regularPolygon(8));break;
        case 'star': {const s=new THREE.Shape();for(let i=0;i<10;i++){const a=-Math.PI/2+i*Math.PI/5,r=i%2===0?.78:.34,x=Math.cos(a)*r,y=Math.sin(a)*r;if(i===0)s.moveTo(x,y);else s.lineTo(x,y);}s.closePath();geometry=makeFlatShape(s);break;}
        case 'arrow': {const s=new THREE.Shape();[[-.78,-.22],[.18,-.22],[.18,-.52],[.82,0],[.18,.52],[.18,.22],[-.78,.22]].forEach(([x,y],i)=>i===0?s.moveTo(x,y):s.lineTo(x,y));s.closePath();geometry=makeFlatShape(s);break;}
        case 'sphere': geometry = new THREE.SphereGeometry(0.62, 40, 28); break;
        case 'cylinder': geometry = new THREE.CylinderGeometry(0.52, 0.52, 1.15, 40); break;
        case 'cone': geometry = new THREE.ConeGeometry(0.68, 1.3, 40); break;
        case 'triangularPrism': {const s=new THREE.Shape();s.moveTo(-.68,-.52);s.lineTo(.68,-.52);s.lineTo(0,.68);s.closePath();geometry=new THREE.ExtrudeGeometry(s,{depth:1.05,bevelEnabled:false});geometry.translate(0,0,-.525);break;}
        case 'squarePyramid': geometry=new THREE.ConeGeometry(.78,1.25,4,1);geometry.rotateY(Math.PI/4);break;
        case 'tetrahedron': geometry = new THREE.TetrahedronGeometry(0.85, 0); break;
        case 'octahedron': geometry = new THREE.OctahedronGeometry(0.78, 0); break;
        case 'dodecahedron': geometry = new THREE.DodecahedronGeometry(0.72, 0); break;
        case 'capsule': {
          const parts=[new THREE.CylinderGeometry(0.42,0.42,0.7,32),new THREE.SphereGeometry(0.42,24,16),new THREE.SphereGeometry(0.42,24,16)];
          parts[1].translate(0,0.35,0);parts[2].translate(0,-0.35,0);
          geometry=BufferGeometryUtils.mergeGeometries(parts,false)??new THREE.CylinderGeometry(0.42,0.42,1.5,32);
          parts.forEach(part=>part.dispose());break;
        }
        default: geometry = new THREE.BoxGeometry(1.15, 1.15, 1.15, 1, 1, 1);
      }
      const material = new THREE.MeshStandardMaterial({ color: colorRef.current, roughness: 0.48, metalness: 0.08 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = kind[0].toUpperCase() + kind.slice(1) + ' ' + (objectsRef.current.length + 1);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (wireframeRef.current) { const lines = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0x9ed8ff, transparent: true, opacity: 0.8 })); lines.name = '__mesh_wireframe'; mesh.add(lines); }
      return mesh;
    };

    const paintAt = (mesh: THREE.Mesh, uv: THREE.Vector2, previous?: THREE.Vector2) => {
      let canvas = mesh.userData.paintCanvas as HTMLCanvasElement | undefined;
      let texture = mesh.userData.paintTexture as THREE.CanvasTexture | undefined;
      if (!canvas || !texture) {
        canvas = document.createElement('canvas');
        canvas.width = 1024;
        canvas.height = 1024;
        texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
        const mat = mesh.material as THREE.MeshStandardMaterial;
        // Start with the object's existing base color. A blank canvas texture is
        // transparent/black in WebGL and would make the whole mesh look black.
        const originalBaseColor = '#' + mat.color.getHexString();
        mesh.userData.paintBaseColor = originalBaseColor;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = originalBaseColor;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        // The canvas now carries the original color; keep the material white so
        // newly painted colors are not multiplied by the old base color.
        mat.color.set('#ffffff');
        mat.map = texture;
        mat.needsUpdate = true;
        mesh.userData.paintCanvas = canvas;
        mesh.userData.paintTexture = texture;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const x = uv.x * canvas.width;
      const y = (1 - uv.y) * canvas.height;
      // UV islands can wrap from 1 back to 0 at a seam. Never draw a
      // giant diagonal across the texture when that happens.
      const crossesUvSeam = previous &&
        (Math.abs(uv.x - previous.x) > 0.45 || Math.abs(uv.y - previous.y) > 0.45);
      const px = previous && !crossesUvSeam ? previous.x * canvas.width : x;
      const py = previous && !crossesUvSeam ? (1 - previous.y) * canvas.height : y;
      ctx.save();
      ctx.globalAlpha = brushOpacityRef.current;
      ctx.strokeStyle = eraserRef.current ? (mesh.userData.paintBaseColor as string || '#ffffff') : colorRef.current;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = brushSizeRef.current * 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const softness = (1 - brushHardnessRef.current) * brushSizeRef.current * 0.9;
      if (softness > 0.5) { ctx.shadowBlur = softness; ctx.shadowColor = ctx.strokeStyle; }
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, brushSizeRef.current * 1.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      texture.needsUpdate = true;
    };

    let lastUv: THREE.Vector2 | undefined;
    let paintingMesh: THREE.Mesh | null = null;
    let vectorPointDrag:{mesh:THREE.Mesh;handle:THREE.Mesh;indices:number[];base:THREE.Vector3[];localPosition:THREE.Vector3;startWorld:THREE.Vector3;plane:THREE.Plane}|null=null;
    let boxDragStart: { x: number; y: number; additive: boolean } | null = null;
    let boxDragCurrent: { x: number; y: number } | null = null;
    let circleDragging = false;
    let circleRemoveMode = false;
    let circleAccumulated = new Set<THREE.Mesh>();

    const onPointerDown = (event: PointerEvent) => {
      // Shift + Right-Click places the 3D Cursor
      if (event.button === 2 && event.shiftKey) {
        const ray = raycast(event);
        const hits = ray.intersectObjects(objectsRef.current.filter((m) => m.visible), false);
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const targetPoint = new THREE.Vector3();
        if (hits[0]) {
          targetPoint.copy(hits[0].point);
        } else if (ray.ray.intersectPlane(plane, targetPoint)) {
          // Ground plane hit
        } else {
          return;
        }
        cursor3DRef.current.copy(targetPoint);
        cursorGroup.position.copy(targetPoint);
        syncGizmo();
        setStatus(`3D Cursor moved to (${targetPoint.x.toFixed(2)}, ${targetPoint.y.toFixed(2)}, ${targetPoint.z.toFixed(2)})`);
        event.preventDefault();
        return;
      }

      if (event.button !== 0) return;
      // Do not interfere when interacting with the TransformControls gizmo
      if (gizmoDraggingRef.current || transformControls.axis !== null) return;

      const rect = renderer.domElement.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;

      if (toolRef.current === 'boxSelect') {
        boxDragStart = { x: localX, y: localY, additive: event.shiftKey };
        boxDragCurrent = { x: localX, y: localY };
        setBoxSelectRect({ x1: localX, y1: localY, x2: localX, y2: localY });
        controls.enabled = false;
        try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        event.preventDefault();
        return;
      }

      if (toolRef.current === 'circleSelect') {
        circleDragging = true;
        circleRemoveMode = event.shiftKey;
        circleAccumulated = new Set(selectionRef.current.items);
        setCircleReticle({ x: localX, y: localY });
        const hitList = selectInCircle(objectsRef.current, camera, rect.width, rect.height, localX, localY, circleRadiusRef.current);
        hitList.forEach((m) => { if (circleRemoveMode) circleAccumulated.delete(m); else circleAccumulated.add(m); });
        const nextItems = Array.from(circleAccumulated);
        applySelection({ items: nextItems, active: nextItems[nextItems.length - 1] ?? null });
        controls.enabled = false;
        try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        event.preventDefault();
        return;
      }

      const ray = raycast(event);
      const pointHandles=vectorHandlesRef.current;
      if(meshVectorModeRef.current&&pointHandles){const pointHit=ray.intersectObjects(pointHandles.children,false)[0];if(pointHit?.object instanceof THREE.Mesh){const handle=pointHit.object;const mesh=selectedRef.current;if(mesh){const indices=handle.userData.vertexIndices as number[];const position=mesh.geometry.getAttribute('position');const localPosition=(handle.userData.localPosition as THREE.Vector3).clone();vectorPointDrag={mesh,handle,indices,base:indices.map(index=>new THREE.Vector3(position.getX(index),position.getY(index),position.getZ(index))),localPosition,startWorld:handle.position.clone(),plane:new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()),handle.position)};controls.enabled=false;try{renderer.domElement.setPointerCapture(event.pointerId);}catch{/* Pointer capture may be unavailable. */}event.preventDefault();return;}}}
      const hits = ray.intersectObjects(objectsRef.current.filter((m) => m.visible), false);
      const hit = hits[0];
      if (toolRef.current === 'polygon') {
        const plane=new THREE.Plane(new THREE.Vector3(0,1,0),0);const point=new THREE.Vector3();
        if(ray.ray.intersectPlane(plane,point)){polygonPointsRef.current.push(new THREE.Vector2(point.x,point.z));setPolygonPointCount(polygonPointsRef.current.length);setStatus(`Polygon point ${polygonPointsRef.current.length} added. Add at least 3 points, then Finish Polygon.`);}
        return;
      }
      if (toolRef.current === 'text') {
        const point = new THREE.Vector3(); const plane = new THREE.Plane(new THREE.Vector3(0,1,0),0);
        if(ray.ray.intersectPlane(plane,point)){
          const style=textStyleRef.current; const value=textValueRef.current || 'Text';
          const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=256;
          const ctx=canvas.getContext('2d');
          if(ctx){ctx.clearRect(0,0,1024,256);ctx.globalAlpha=style.opacity;ctx.fillStyle=style.color;ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=`${style.italic?'italic ':''}${style.bold?'700 ':'400 '}${style.fontSize}px ${style.fontFamily}`;ctx.fillText(value,512,128,960);if(style.underline)ctx.fillRect(80,190,864,5);}
          const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
          const material=new THREE.MeshBasicMaterial({map:texture,transparent:true,side:THREE.DoubleSide,depthWrite:false});
          const width=Math.max(0.8,Math.min(4,value.length*0.16));
          const label=new THREE.Mesh(new THREE.PlaneGeometry(width,width*0.25),material);
          label.position.set(point.x,1.15,point.z);
          label.name='Text '+(objectsRef.current.filter(o=>o.userData.isText).length+1);
          label.userData.isText=true;label.userData.textCanvas=canvas;label.userData.textTexture=texture;label.userData.textValue=value;
          scene.add(label);objectsRef.current.push(label);
          historyRef.current.push(new CreateObjectsCommand('Create ' + label.name, [label], (ms) => { ms.forEach((m) => { scene.add(m); if (!objectsRef.current.includes(m)) objectsRef.current.push(m); }); setObjectCount(objectsRef.current.length); bumpScene(); applySelection(selectSingle(ms[ms.length - 1] ?? null)); }, (ms) => { ms.forEach((m) => scene.remove(m)); objectsRef.current = objectsRef.current.filter((m) => !ms.includes(m)); setObjectCount(objectsRef.current.length); bumpScene(); applySelection(deselectAll()); }, true));
          setObjectCount(objectsRef.current.length);
          applySelection(selectSingle(label), 'Created text object');
        }
        return;
      }
      if (toolRef.current === 'add') {
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const point = new THREE.Vector3();
        if (ray.ray.intersectPlane(plane, point)) {
          const mesh = makeShape(shapeRef.current);
          const placed = snapPosition(new THREE.Vector3(point.x, 0.7, point.z), snapSettingsRef.current);
          mesh.position.copy(placed);
          scene.add(mesh);
          objectsRef.current.push(mesh);
          historyRef.current.push(new CreateObjectsCommand('Create ' + mesh.name, [mesh], (ms) => { ms.forEach((m) => { scene.add(m); if (!objectsRef.current.includes(m)) objectsRef.current.push(m); }); setObjectCount(objectsRef.current.length); bumpScene(); applySelection(selectSingle(ms[ms.length - 1] ?? null)); }, (ms) => { ms.forEach((m) => scene.remove(m)); objectsRef.current = objectsRef.current.filter((m) => !ms.includes(m)); setObjectCount(objectsRef.current.length); bumpScene(); applySelection(deselectAll()); }, true));
          setObjectCount(objectsRef.current.length);
          applySelection(selectSingle(mesh), 'Created ' + mesh.name);
        }
        return;
      }
      if (toolRef.current === 'brush') {
        if (hit?.uv && hit.object instanceof THREE.Mesh) {
          paintingMesh = hit.object;
          drawingRef.current = true;
          try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* Pointer capture is not available in every embedded browser. */ }
          lastUv = hit.uv.clone();
          paintAt(paintingMesh, hit.uv);
          setSelectedName(paintingMesh.name);
          selectedRef.current = paintingMesh;
          const bounds = new THREE.Box3().setFromObject(paintingMesh); const size = bounds.getSize(new THREE.Vector3());
          const paintMaterial = (Array.isArray(paintingMesh.material) ? paintingMesh.material[0] : paintingMesh.material) as THREE.MeshStandardMaterial;
          setInspector({ length: Number(size.x.toFixed(3)), breadth: Number(size.z.toFixed(3)), height: Number(size.y.toFixed(3)), opacity: paintMaterial.opacity, color: '#' + paintMaterial.color.getHexString() });
          controls.enabled = false;
        }
        return;
      }
      if (applyTextRef.current && hit?.object instanceof THREE.Mesh && !hit.object.userData.isText) {
        const target = hit.object as THREE.Mesh;
        const style = textStyleRef.current;
        const value = (textValueRef.current || 'Text').trim();
        const makeCanvas = (chunk: string, fontSize = style.fontSize) => {
          const canvas = document.createElement('canvas');
          canvas.width = 1024; canvas.height = 512;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.globalAlpha = style.opacity;
          ctx.fillStyle = style.color;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${fontSize}px ${style.fontFamily}`;
          ctx.fillText(chunk, 512, 256, 960);
          if (style.underline) ctx.fillRect(100, 390, 824, 5);
          return canvas;
        };
        const splitToFaces = (ctx: CanvasRenderingContext2D, text: string, limit: number, maxFaces: number) => {
          const words = text.split(/\s+/).filter(Boolean);
          const chunks: string[] = [];
          let current = '';
          const pushWord = (word: string) => {
            const candidate = current ? current + ' ' + word : word;
            if (ctx.measureText(candidate).width <= limit) { current = candidate; return; }
            if (current) { chunks.push(current); current = ''; }
            if (ctx.measureText(word).width <= limit) { current = word; return; }
            let fragment = '';
            for (const character of word) {
              if (fragment && ctx.measureText(fragment + character).width > limit) { chunks.push(fragment); fragment = character; }
              else fragment += character;
            }
            current = fragment;
          };
          words.forEach(pushWord);
          if (current) chunks.push(current);
          if (chunks.length <= maxFaces) return chunks;
          return chunks;
        };
        const previousOverlay = target.getObjectByName('__applied_text');
        if (previousOverlay) {
          target.remove(previousOverlay);
          previousOverlay.traverse(child => {
            if (child instanceof THREE.Mesh) {
              child.geometry.dispose();
              const oldMaterials = Array.isArray(child.material) ? child.material : [child.material];
              oldMaterials.forEach(oldMaterial => {
                const map = (oldMaterial as THREE.MeshBasicMaterial).map;
                if (map) map.dispose();
                oldMaterial.dispose();
              });
            }
          });
        }
        target.userData.appliedTextTextures = [];
        target.updateMatrixWorld(true);
        let appliedFaces = 1;
        if (target.geometry.type === 'BoxGeometry') {
          const measureCanvas = document.createElement('canvas');
          const measure = measureCanvas.getContext('2d');
          if (measure) {
            measure.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${style.fontSize}px ${style.fontFamily}`;
            let chunks = splitToFaces(measure, value, 940, 4);
            if (chunks.length > 4 || measure.measureText(value).width > 3760) {
              const scaledSize = Math.max(12, style.fontSize * 3760 / Math.max(measure.measureText(value).width, 3760));
              measure.font = `${style.italic ? 'italic ' : ''}${style.bold ? '700 ' : '400 '}${scaledSize}px ${style.fontFamily}`;
              chunks = splitToFaces(measure, value, 940, 4);
            }
            if (chunks.length > 4) chunks = [...chunks.slice(0, 3), chunks.slice(3).join(' ')];
            const ring = [4, 0, 5, 1];
            const clickedFace = hit.face?.materialIndex ?? 4;
            const start = Math.max(0, ring.indexOf(clickedFace));
            const faceOrder = ring.slice(start).concat(ring.slice(0, start));
            const faceMaterials: THREE.Material[] = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial({ visible: false, transparent: true, opacity: 0, depthWrite: false }));
            chunks.slice(0, 4).forEach((chunk, index) => {
              const canvas = makeCanvas(chunk, measure.font.match(/([0-9.]+)px/) ? Number(measure.font.match(/([0-9.]+)px/)![1]) : style.fontSize);
              if (!canvas) return;
              const texture = new THREE.CanvasTexture(canvas);
              texture.colorSpace = THREE.SRGBColorSpace;
              texture.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
              faceMaterials[faceOrder[index]] = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, side: THREE.DoubleSide });
              target.userData.appliedTextTextures = [...(target.userData.appliedTextTextures || []), texture];
            });
            appliedFaces = Math.min(chunks.length, 4);
            const overlay = new THREE.Mesh(target.geometry.clone(), faceMaterials);
            overlay.name = '__applied_text';
            overlay.userData.textFaceIndices = faceOrder.slice(0, appliedFaces);
            target.add(overlay);
            target.userData.appliedText = overlay;
          }
        } else {
          const canvas = makeCanvas(value);
          if (canvas) {
            const texture = new THREE.CanvasTexture(canvas);
            texture.colorSpace = THREE.SRGBColorSpace;
            const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, side: THREE.DoubleSide });
            const normal = hit.face?.normal ? hit.face.normal.clone().transformDirection(target.matrixWorld).normalize() : new THREE.Vector3(0, 0, 1);
            const orientation = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal));
            const bounds = new THREE.Box3().setFromObject(target);
            const size = bounds.getSize(new THREE.Vector3());
            const width = Math.max(0.25, Math.min(3.5, Math.max(size.x, size.y, size.z) * 0.82));
            const geometry = new DecalGeometry(target, hit.point, orientation, new THREE.Vector3(width, Math.max(0.2, width * 0.5), Math.max(0.08, width * 0.08)));
            geometry.applyMatrix4(new THREE.Matrix4().copy(target.matrixWorld).invert());
            const overlay = new THREE.Mesh(geometry, material);
            overlay.name = '__applied_text';
            target.add(overlay);
            target.userData.appliedText = overlay;
            target.userData.appliedTextTextures = [texture];
          }
        }
        applyTextRef.current = false;
        setApplyTextMode(false);
        setStatus(target.geometry.type === 'BoxGeometry'
          ? `Text applied across ${appliedFaces} side face${appliedFaces === 1 ? '' : 's'}; top and bottom remain untouched.`
          : 'Text applied to the clicked surface only.');
        return;
      }
      if (hit?.object instanceof THREE.Mesh) {
        const mesh = hit.object;
        const surfaceRecord = surfaceTrackerRef.current.record(hit, camera);
        if (surfaceRecord) {
           setLastSurfaceHit(surfaceRecord);
           const surfaceApplier = new SurfaceRigApplier();
           const createdSurfaceRig = surfaceApplier.create(surfaceRecord);
           setSurfaceRig(createdSurfaceRig);
           const analysis = referenceAnalysisRef.current;
           if (analysis) {
             setReferenceMatch(matchReferenceToSurface(analysis, surfaceRecord));
             const localBounds = mesh.geometry.boundingBox ?? new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute('position') as THREE.BufferAttribute);
             const localSize = localBounds.getSize(new THREE.Vector3());
             const scale = mesh.scale;
             const dimensions = new THREE.Vector3(localSize.x * Math.abs(scale.x), localSize.y * Math.abs(scale.y), localSize.z * Math.abs(scale.z));
             const targetAspect = surfaceRecord.side === 'top' || surfaceRecord.side === 'bottom'
               ? dimensions.x / Math.max(1e-4, dimensions.z)
               : surfaceRecord.side === 'left' || surfaceRecord.side === 'right'
                 ? dimensions.z / Math.max(1e-4, dimensions.y)
                 : dimensions.x / Math.max(1e-4, dimensions.y);
             const fit = surfaceApplier.fit(analysis.rig, analysis.mesh, createdSurfaceRig, targetAspect);
             setRigFitResult(fit);
             if (fit.shapeMismatch) {
               setStatus('Reference shape mismatch: preserving the existing rig proportions and cropping the image instead of deforming the rig.');
             }
           } else {
             setRigFitResult(null);
           }
         }
        if(mergeQueueRef.current.length&&!mesh.userData.isText&&!mergeQueueRef.current.includes(mesh)){pendingMergeRef.current=mesh;setMergePrompt({first:mergeQueueRef.current.map(m=>m.name).join(', '),second:mesh.name});}
        if (event.shiftKey) {
          const next = toggleSelection(selectionRef.current, mesh);
          applySelection(next, `${next.items.length} object${next.items.length === 1 ? '' : 's'} selected`);
        } else {
          applySelection(selectSingle(mesh), 'Selected ' + mesh.name);
        }
      } else if (!event.shiftKey) {
        applySelection(deselectAll(), 'Selection cleared');
      }
    };
    const onPointerMove = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;

      if (toolRef.current === 'circleSelect') {
        setCircleReticle({ x: localX, y: localY });
        if (circleDragging) {
          const hitList = selectInCircle(objectsRef.current, camera, rect.width, rect.height, localX, localY, circleRadiusRef.current);
          hitList.forEach((m) => { if (circleRemoveMode) circleAccumulated.delete(m); else circleAccumulated.add(m); });
          const nextItems = Array.from(circleAccumulated);
          applySelection({ items: nextItems, active: nextItems[nextItems.length - 1] ?? null });
        }
        return;
      }

      if (boxDragStart) {
        boxDragCurrent = { x: localX, y: localY };
        setBoxSelectRect({ x1: boxDragStart.x, y1: boxDragStart.y, x2: localX, y2: localY });
        return;
      }

      const activeVectorDrag=vectorPointDrag;
      if (activeVectorDrag) {
        const ray=raycast(event);const hitPoint=new THREE.Vector3();
        if(ray.ray.intersectPlane(activeVectorDrag.plane,hitPoint)){
          const startLocal=activeVectorDrag.mesh.worldToLocal(activeVectorDrag.startWorld.clone());
          const currentLocal=activeVectorDrag.mesh.worldToLocal(hitPoint.clone());
          const delta=currentLocal.sub(startLocal);const position=activeVectorDrag.mesh.geometry.getAttribute('position');
          activeVectorDrag.indices.forEach((index,offset)=>{const base=activeVectorDrag.base[offset];position.setXYZ(index,base.x+delta.x,base.y+delta.y,base.z+delta.z);});
          position.needsUpdate=true;activeVectorDrag.mesh.geometry.computeVertexNormals();activeVectorDrag.mesh.geometry.computeBoundingBox();activeVectorDrag.mesh.geometry.computeBoundingSphere();
          activeVectorDrag.handle.position.copy(activeVectorDrag.mesh.localToWorld(activeVectorDrag.localPosition.clone().add(delta)));
          activeVectorDrag.handle.userData.localPosition=activeVectorDrag.localPosition.clone().add(delta);
        }
        return;
      }
      if (!drawingRef.current || !paintingMesh) return;
      const ray = raycast(event);
      const hit = ray.intersectObject(paintingMesh, false)[0];
      if (hit?.uv) {
        paintAt(paintingMesh, hit.uv, lastUv);
        lastUv = hit.uv.clone();
      }
    };
    const onPointerLeave = () => {
      if (toolRef.current === 'circleSelect' && !circleDragging) {
        setCircleReticle(null);
      }
    };
    const endPaint = () => {
      if (boxDragStart && boxDragCurrent) {
        const rect = renderer.domElement.getBoundingClientRect();
        const hits = selectInBox(objectsRef.current, camera, rect.width, rect.height, {
          x1: boxDragStart.x,
          y1: boxDragStart.y,
          x2: boxDragCurrent.x,
          y2: boxDragCurrent.y,
        });
        const nextItems = boxDragStart.additive
          ? Array.from(new Set([...selectionRef.current.items, ...hits]))
          : hits;
        boxDragStart = null;
        boxDragCurrent = null;
        setBoxSelectRect(null);
        controls.enabled = true;
        applySelection(
          { items: nextItems, active: nextItems[nextItems.length - 1] ?? null },
          `Box selected ${hits.length} object${hits.length === 1 ? '' : 's'}`,
        );
        return;
      }
      if (circleDragging) {
        circleDragging = false;
        controls.enabled = true;
        setStatus(`Circle selected (${selectionRef.current.items.length} total)`);
        return;
      }
      if(vectorPointDrag){vectorPointDrag=null;controls.enabled=true;setMeshGeometryRevision(value=>value+1);setStatus('Mesh vector point moved. Connected vertices updated.');return;}
      if (!drawingRef.current) return;
      drawingRef.current = false;
      paintingMesh = null;
      lastUv = undefined;
      controls.enabled = true;
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('pointerup', endPaint);
    window.addEventListener('pointercancel', endPaint);

    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointerup', endPaint);
      window.removeEventListener('pointercancel', endPaint);
      transformControls.detach();
      transformControls.dispose();
      transformControlsRef.current = null;
      pivotProxyRef.current = null;
      selectionHelpersRef.current.forEach((helper) => {
        scene.remove(helper);
        helper.geometry.dispose();
        (helper.material as THREE.Material).dispose();
      });
      selectionHelpersRef.current.clear();
      ringGeo.dispose();
      ringMat.dispose();
      crossGeo.dispose();
      crossMat.dispose();
      cursorHelperRef.current = null;
      clipboardRef.current.forEach(disposeClipboardItem);
      clipboardRef.current = [];
      controls.dispose();
      objectsRef.current.forEach((mesh) => {
        mesh.geometry.dispose();
        const mat = mesh.material as THREE.MeshStandardMaterial;
        mat.map?.dispose();
        mat.dispose();
      });
      objectsRef.current = [];
      scene.traverse((item) => {
        if (item instanceof THREE.Mesh && item !== ground) {
          item.geometry.dispose();
          const material = item.material;
          if (Array.isArray(material)) material.forEach((m) => m.dispose());
          else material.dispose();
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
      gridRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
    };
  }, [applySelection, bumpScene, syncInspectorFromActive, syncSelectionVisuals]);

  useEffect(() => {
    syncGizmoRef.current();
  }, [tool, pivotMode, axisLock, meshEditActive]);

  const chooseTool = (next: ToolMode) => {
    setTool(next);
    toolRef.current = next;
    if (next !== 'polygon') { polygonPointsRef.current = []; setPolygonPointCount(0); }
    if (next !== 'boxSelect') setBoxSelectRect(null);
    if (next !== 'circleSelect') setCircleReticle(null);
    syncGizmoRef.current();
    const hints: Record<ToolMode, string> = {
      select: 'Select an object (Shift+Click for multi-select)',
      move: 'Drag gizmo arrows to Move (X/Y/Z axis locks & Snapping supported)',
      rotate: 'Drag gizmo rings to Rotate around active pivot',
      scale: 'Drag gizmo handles to Scale (Uniform toggle available)',
      boxSelect: 'Drag a box in the viewport to select objects (Shift to add)',
      circleSelect: 'Drag circle brush over objects (Shift+Drag to deselect)',
      add: 'Choose a point on the stage to place the selected shape',
      brush: 'Paint directly on an object surface',
      text: 'Click the stage to place text',
      polygon: 'Click the stage to add polygon corners. Finish with the button.',
    };
    setStatus(hints[next]);
  };

  const createCustomShape = () => {
    const scene=sceneRef.current;
    if(!scene)return;
    const sides=Math.max(3,Math.min(32,Math.round(customSides)));
    const length=Math.max(.1,Math.min(50,customLength));
    const breadth=Math.max(.1,Math.min(50,customBreadth));
    const height=Math.max(.1,Math.min(50,customHeight));
    let geometry:THREE.BufferGeometry;
    let typeLabel='Prism';
    const polygonPyramid=['pyramid','pentagonalPyramid','octagonalPyramid'].includes(customShapeType);
    if(customShapeType==='bipyramid'){
      const upper=new THREE.CylinderGeometry(0,1,.5,sides,1,true);
      upper.translate(0,.25,0);
      const lower=new THREE.CylinderGeometry(0,1,.5,sides,1,true);
      lower.rotateZ(Math.PI);
      lower.translate(0,-.25,0);
      geometry=BufferGeometryUtils.mergeGeometries([upper,lower],false) || upper;
      if(geometry!==upper)upper.dispose();
      lower.dispose();
      typeLabel='Bipyramid';
    }else if(customShapeType==='dome'){
      const shell=new THREE.SphereGeometry(1,sides,Math.max(4,Math.ceil(sides/2)),0,Math.PI*2,0,Math.PI/2);
      shell.translate(0,-.5,0);
      const base=new THREE.CircleGeometry(1,sides);
      base.rotateX(-Math.PI/2);
      base.translate(0,-.5,0);
      geometry=BufferGeometryUtils.mergeGeometries([shell,base],false) || shell;
      if(geometry!==shell)shell.dispose();
      base.dispose();
      typeLabel='Dome';
    }else if(customShapeType==='hollowPrism'){
      const outer=new THREE.Shape();
      const inner=new THREE.Path();
      for(let i=0;i<sides;i++){
        const a=-Math.PI/2+i*Math.PI*2/sides,x=Math.cos(a)*.68,y=Math.sin(a)*.68;
        if(i===0)outer.moveTo(x,y);else outer.lineTo(x,y);
      }
      outer.closePath();
      for(let i=sides-1;i>=0;i--){
        const a=-Math.PI/2+i*Math.PI*2/sides,x=Math.cos(a)*.32,y=Math.sin(a)*.32;
        if(i===sides-1)inner.moveTo(x,y);else inner.lineTo(x,y);
      }
      inner.closePath();
      outer.holes.push(inner);
      geometry=new THREE.ExtrudeGeometry(outer,{depth:1,bevelEnabled:false,curveSegments:1});
      geometry.rotateX(-Math.PI/2);
      geometry.translate(0,-.5,0);
      typeLabel='Hollow Prism';
    }else{
      const topRadius=(customShapeType==='pyramid'||customShapeType==='cone'||polygonPyramid)?0:
        (customShapeType==='frustum'||customShapeType==='truncatedCone') ? .58 : 1;
      geometry=new THREE.CylinderGeometry(topRadius,1,1,sides,1,false);
      typeLabel=customShapeType==='pyramid'?'Pyramid':
        customShapeType==='frustum'?'Frustum':
        customShapeType==='cylinder'?'Cylinder':
        customShapeType==='cone'?'Cone':
        customShapeType==='truncatedCone'?'Truncated Cone':
        customShapeType==='triangularPrism'?'Triangular Prism':
        customShapeType==='hexagonalPrism'?'Hexagonal Prism':
        customShapeType==='pentagonalPyramid'?'Pentagonal Pyramid':
        customShapeType==='octagonalPyramid'?'Octagonal Pyramid':'Prism';
    }
    geometry.scale(length/2,height,breadth/2);
    geometry.rotateY(THREE.MathUtils.degToRad(customRotation));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const material=new THREE.MeshStandardMaterial({color:customColor,roughness:.48,metalness:.08,flatShading:!customSmooth});
    const mesh=new THREE.Mesh(geometry,material);
    mesh.name=`Custom ${typeLabel} ${sides}-Detail ${objectsRef.current.length+1}`;
    mesh.castShadow=true;
    mesh.receiveShadow=true;
    if(wireframeRef.current){const lines=new THREE.LineSegments(new THREE.EdgesGeometry(geometry),new THREE.LineBasicMaterial({color:0x9ed8ff,transparent:true,opacity:.8}));lines.name='__mesh_wireframe';mesh.add(lines);}
    const size=geometry.boundingBox!.getSize(new THREE.Vector3());
    mesh.position.set(0,size.y/2,0);
    scene.add(mesh);
    objectsRef.current.push(mesh);
    historyRef.current.push(new CreateObjectsCommand('Create ' + mesh.name, [mesh], addMeshesToScene, removeMeshesFromScene, true));
    setObjectCount(objectsRef.current.length);
    const faceCount=customShapeType==='bipyramid'?sides*2:
      customShapeType==='dome'?sides*Math.max(2,Math.ceil(sides/2)):
      polygonPyramid||customShapeType==='cone'?sides+1:
      customShapeType==='hollowPrism'?sides*4:
      sides+2;
    const triangleCount=geometry.index?geometry.index.count/3:geometry.getAttribute('position').count/3;
    applySelection(selectSingle(mesh), `Created ${mesh.name} · ${faceCount} surfaces · ${Math.round(triangleCount)} triangles`);
    focusSelected();
    setStatus(`Created ${mesh.name} and framed it in the viewport · ${faceCount} surfaces · ${Math.round(triangleCount)} triangles`);
  };

  type PrebuiltModelKind = 'humanSkeleton' | 'humanDoll' | 'farmAnimal' | 'aquaticAnimal' | 'smallAnimal';

  const createPrebuiltModel = (kind: PrebuiltModelKind) => {
    const scene = sceneRef.current;
    if (!scene) return;

    // Build each asset in one click, with semantic body parts stored as separate editable meshes.
    const partGeometries = new Map<string, THREE.BufferGeometry[]>();
    let activePart = 'Body';
    const addPartGeometry = (geometry: THREE.BufferGeometry) => {
      const bucket = partGeometries.get(activePart) ?? [];
      bucket.push(geometry);
      partGeometries.set(activePart, bucket);
    };
    const addEllipsoid = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.SphereGeometry(1, 16, 12);
      g.scale(sx, sy, sz);
      g.translate(x, y, z);
      addPartGeometry(g);
    };
    const addSegment = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      radius: number, endRadius = radius,
    ) => {
      const start = new THREE.Vector3(ax, ay, az);
      const end = new THREE.Vector3(bx, by, bz);
      const direction = new THREE.Vector3().subVectors(end, start);
      const g = new THREE.CylinderGeometry(endRadius, radius, direction.length(), 10, 1);
      const midpoint = start.add(end).multiplyScalar(0.5);
      const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
      g.applyQuaternion(orientation);
      g.translate(midpoint.x, midpoint.y, midpoint.z);
      addPartGeometry(g);
    };

    let label = '';
    let color = '#c9d1d9';
    const addCurveTube = (points: THREE.Vector3[], radius: number) => {
      const curve = new THREE.CatmullRomCurve3(points);
      const geometry = new THREE.TubeGeometry(curve, 18, radius, 7, false);
      addPartGeometry(geometry);
    };

    if (kind === 'humanSkeleton') {
      label = 'Human Skeleton';
      color = '#ded8c9';
      // Anatomical skeletal study model: distinct axial skeleton, girdles and limb bones.
      activePart = 'Skull';
      addEllipsoid(0, 2.04, 0, 0.155, 0.19, 0.145);
      addEllipsoid(0, 1.91, 0.025, 0.112, 0.075, 0.12);
      addEllipsoid(0, 1.865, 0.105, 0.085, 0.045, 0.075);
      // Vertebral column and sacrum.
      activePart = 'Spine';
      for (let i = 0; i < 13; i++) {
        const y = 1.83 - i * 0.062;
        addEllipsoid(0, y, -0.005, 0.047, 0.035, 0.045);
      }
      addEllipsoid(0, 1.02, -0.015, 0.075, 0.13, 0.07);
      // Rib cage: paired curved ribs, sternum and costal connections.
      activePart = 'Rib Cage';
      addSegment(0, 1.76, 0.105, 0, 1.25, 0.12, 0.022, 0.025);
      for (let rib = 0; rib < 9; rib++) {
        const y = 1.72 - rib * 0.052;
        const width = 0.12 + Math.sin((rib / 9) * Math.PI) * 0.14;
        const drop = 0.10 + rib * 0.009;
        for (const side of [-1, 1]) {
          addCurveTube([
            new THREE.Vector3(0.025 * side, y, 0.005),
            new THREE.Vector3(width * 0.62 * side, y + 0.015, 0.035),
            new THREE.Vector3(width * side, y - 0.035, 0.015),
            new THREE.Vector3(width * 0.78 * side, y - drop, -0.015),
          ], 0.018);
        }
      }
      // Clavicles and shoulder blades.
      activePart = 'Shoulder Girdle';
      for (const side of [-1, 1]) {
        addCurveTube([
          new THREE.Vector3(0, 1.69, 0.055),
          new THREE.Vector3(side * 0.13, 1.72, 0.045),
          new THREE.Vector3(side * 0.25, 1.66, 0.005),
        ], 0.026);
        addEllipsoid(side * 0.235, 1.56, -0.075, 0.09, 0.16, 0.025);
      }
      // Pelvic girdle.
      activePart = 'Pelvis';
      addCurveTube([
        new THREE.Vector3(-0.19, 1.08, -0.01),
        new THREE.Vector3(-0.23, 0.98, 0.025),
        new THREE.Vector3(-0.16, 0.88, 0.065),
        new THREE.Vector3(0, 0.85, 0.075),
        new THREE.Vector3(0.16, 0.88, 0.065),
        new THREE.Vector3(0.23, 0.98, 0.025),
        new THREE.Vector3(0.19, 1.08, -0.01),
      ], 0.035);
      addEllipsoid(0, 0.91, -0.005, 0.105, 0.13, 0.07);
      // Independent upper/lower arm bones, wrists and phalanges.
      for (const side of [-1, 1]) {
        activePart = side < 0 ? 'Left Arm' : 'Right Arm';
        addEllipsoid(side * 0.27, 1.65, 0, 0.045, 0.045, 0.045);
        addSegment(side * 0.27, 1.65, 0, side * 0.43, 1.36, 0, 0.034, 0.026);
        addEllipsoid(side * 0.43, 1.36, 0, 0.035, 0.035, 0.035);
        addSegment(side * 0.43, 1.36, 0, side * 0.49, 1.08, 0.015, 0.025, 0.02);
        addSegment(side * 0.455, 1.35, -0.035, side * 0.515, 1.09, -0.02, 0.014, 0.012);
        activePart = side < 0 ? 'Left Hand' : 'Right Hand';
        addEllipsoid(side * 0.5, 1.015, 0.02, 0.045, 0.07, 0.025);
        for (let finger = 0; finger < 5; finger++) {
          const spread = (finger - 2) * 0.021;
          const x = side * (0.5 + spread);
          addSegment(x, 0.99, 0.025, x + side * (spread * 0.25), 0.91 - Math.abs(finger - 2) * 0.008, 0.035, 0.009, 0.007);
          addSegment(x + side * (spread * 0.25), 0.91 - Math.abs(finger - 2) * 0.008, 0.035, x + side * (spread * 0.3), 0.86 - Math.abs(finger - 2) * 0.01, 0.035, 0.007, 0.005);
        }
        // Femur, patella, tibia/fibula and foot bones.
        activePart = side < 0 ? 'Left Leg' : 'Right Leg';
        addEllipsoid(side * 0.14, 0.86, 0.015, 0.045, 0.05, 0.045);
        addSegment(side * 0.14, 0.86, 0.015, side * 0.17, 0.49, 0.005, 0.043, 0.031);
        addEllipsoid(side * 0.17, 0.46, 0.035, 0.035, 0.04, 0.035);
        addSegment(side * 0.17, 0.44, 0.005, side * 0.18, 0.12, -0.015, 0.026, 0.019);
        addSegment(side * 0.205, 0.43, -0.025, side * 0.205, 0.13, -0.025, 0.014, 0.012);
        addEllipsoid(side * 0.18, 0.105, 0.005, 0.045, 0.035, 0.085);
        for (let toe = 0; toe < 5; toe++) {
          const offset = (toe - 2) * 0.018;
          addSegment(side * (0.18 + offset), 0.09, 0.045, side * (0.18 + offset * 1.25), 0.07, 0.14 - Math.abs(toe - 2) * 0.012, 0.009, 0.006);
        }
      }
    } else if (kind === 'humanDoll') {
      label = 'Human Doll';
      color = '#08090b';
      // Monochrome, featureless articulated human study mannequin. No toy/animal styling.
      activePart = 'Pelvis';
      addEllipsoid(0, 0.99, 0, 0.205, 0.16, 0.125);
      activePart = 'Torso';
      addEllipsoid(0, 1.43, 0, 0.255, 0.34, 0.145);
      addEllipsoid(0, 1.19, 0, 0.205, 0.19, 0.13);
      // Subtle shoulder and chest structure, still a single plain black surface language.
      addEllipsoid(-0.235, 1.65, 0, 0.105, 0.105, 0.13);
      addEllipsoid(0.235, 1.65, 0, 0.105, 0.105, 0.13);
      activePart = 'Neck';
      addSegment(0, 1.72, 0, 0, 1.91, 0, 0.075, 0.068);
      activePart = 'Head';
      addEllipsoid(0, 2.105, 0, 0.155, 0.205, 0.14);
      // No eyes, nose, mouth, ears, fur, clothing or decorative details.
      for (const side of [-1, 1]) {
        activePart = side < 0 ? 'Left Arm' : 'Right Arm';
        addEllipsoid(side * 0.29, 1.64, 0, 0.09, 0.095, 0.095);
        addSegment(side * 0.29, 1.64, 0, side * 0.43, 1.34, 0, 0.085, 0.067);
        addEllipsoid(side * 0.43, 1.34, 0, 0.07, 0.07, 0.07);
        addSegment(side * 0.43, 1.34, 0, side * 0.48, 1.04, 0.015, 0.065, 0.052);
        activePart = side < 0 ? 'Left Hand' : 'Right Hand';
        addEllipsoid(side * 0.49, 0.965, 0.02, 0.062, 0.09, 0.045);
        for (let finger = 0; finger < 5; finger++) {
          const spread = (finger - 2) * 0.022;
          const x = side * (0.49 + spread);
          addSegment(x, 0.92, 0.035, x + side * spread * 0.25, 0.82 - Math.abs(finger - 2) * 0.009, 0.04, 0.014, 0.01);
          addSegment(x + side * spread * 0.25, 0.82 - Math.abs(finger - 2) * 0.009, 0.04, x + side * spread * 0.3, 0.765 - Math.abs(finger - 2) * 0.012, 0.04, 0.01, 0.007);
        }
        activePart = side < 0 ? 'Left Leg' : 'Right Leg';
        addEllipsoid(side * 0.135, 0.99, 0, 0.105, 0.12, 0.11);
        addSegment(side * 0.135, 0.93, 0, side * 0.155, 0.51, 0, 0.105, 0.078);
        addEllipsoid(side * 0.155, 0.49, 0, 0.075, 0.08, 0.075);
        addSegment(side * 0.155, 0.46, 0, side * 0.16, 0.12, 0, 0.073, 0.052);
        addEllipsoid(side * 0.16, 0.075, 0.055, 0.085, 0.055, 0.15);
      }
    } else if (kind === 'farmAnimal') {
      label = 'Farm Animal Base';
      color = '#b7a58e';
      // Neutral four-legged body plan: not a cow, horse, goat or other single species.
      addEllipsoid(0, 0.98, 0, 0.72, 0.34, 0.3);
      addSegment(0.48, 1.08, 0, 0.72, 1.38, 0, 0.19, 0.14);
      addEllipsoid(0.78, 1.45, 0, 0.23, 0.2, 0.19);
      addEllipsoid(0.96, 1.39, 0.08, 0.1, 0.07, 0.1);
      addSegment(-0.62, 1.08, 0, -0.82, 1.3, 0, 0.035, 0.018);
      for (const x of [-0.48, 0.48]) for (const z of [-0.2, 0.2]) {
        addSegment(x, 0.88, z, x + (x < 0 ? -0.025 : 0.025), 0.12, z, 0.085, 0.055);
        addEllipsoid(x, 0.12, z, 0.075, 0.09, 0.075);
      }
    } else if (kind === 'aquaticAnimal') {
      label = 'Aquatic Animal Base';
      color = '#83aebc';
      // General aquatic silhouette with replaceable fin/tail geometry, not a whale.
      addEllipsoid(0, 0.98, 0, 0.78, 0.3, 0.25);
      addEllipsoid(0.66, 1.02, 0, 0.22, 0.2, 0.19);
      addSegment(-0.68, 0.98, 0, -0.98, 1.08, 0, 0.12, 0.07);
      addSegment(-0.98, 1.08, 0, -1.12, 1.24, 0, 0.07, 0.012);
      addSegment(-0.98, 1.08, 0, -1.12, 0.92, 0, 0.07, 0.012);
      addSegment(0.02, 0.79, 0, 0.12, 0.52, 0, 0.11, 0.012);
      addSegment(-0.38, 0.8, 0, -0.55, 0.58, 0.25, 0.1, 0.012);
      addSegment(-0.38, 0.8, 0, -0.55, 0.58, -0.25, 0.1, 0.012);
      addSegment(0.28, 1.18, 0, 0.12, 1.43, 0, 0.09, 0.012);
    } else {
      label = 'Small Animal Base';
      color = '#b6a5a0';
      // Compact, generic quadruped proportions. No rabbit-specific long ears or silhouette.
      addEllipsoid(0, 0.7, 0, 0.48, 0.25, 0.23);
      addSegment(0.32, 0.78, 0, 0.52, 0.98, 0, 0.13, 0.11);
      addEllipsoid(0.58, 1.02, 0, 0.18, 0.17, 0.17);
      addEllipsoid(0.7, 0.99, 0.1, 0.075, 0.055, 0.075);
      addSegment(0.55, 1.15, -0.09, 0.52, 1.29, -0.12, 0.055, 0.018);
      addSegment(0.55, 1.15, 0.09, 0.52, 1.29, 0.12, 0.055, 0.018);
      addSegment(-0.42, 0.78, 0, -0.66, 0.92, 0, 0.025, 0.012);
      for (const x of [-0.3, 0.3]) for (const z of [-0.15, 0.15]) {
        addSegment(x, 0.62, z, x + (x < 0 ? -0.025 : 0.025), 0.08, z, 0.065, 0.045);
        addEllipsoid(x, 0.07, z, 0.06, 0.065, 0.06);
      }
    }

    const partMeshes: THREE.Mesh[] = [];
    const modelId = THREE.MathUtils.generateUUID();
    let modelMinY = Number.POSITIVE_INFINITY;
    const mergedParts = new Map<string, THREE.BufferGeometry>();
    for (const [partName, geometries] of partGeometries) {
      const merged = BufferGeometryUtils.mergeGeometries(geometries, false);
      geometries.forEach(geometry => geometry.dispose());
      if (!merged) {
        mergedParts.forEach(geometry => geometry.dispose());
        setStatus('Could not build model part: ' + partName);
        return;
      }
      merged.computeVertexNormals();
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      modelMinY = Math.min(modelMinY, merged.boundingBox?.min.y ?? 0);
      mergedParts.set(partName, merged);
    }

    for (const [partName, geometry] of mergedParts) {
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: kind === 'humanSkeleton' ? 0.72 : 0.58,
        metalness: 0.02,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = label + ' · ' + partName;
      mesh.userData.modelId = modelId;
      mesh.userData.modelName = label;
      mesh.userData.modelPart = partName;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.y = Number.isFinite(modelMinY) ? -modelMinY : 0;
      scene.add(mesh);
      partMeshes.push(mesh);
    }

    if (partMeshes.length === 0) {
      setStatus('Could not build the prebuilt model geometry.');
      return;
    }
    objectsRef.current.push(...partMeshes);
    historyRef.current.push(new CreateObjectsCommand('Create ' + label, partMeshes, addMeshesToScene, removeMeshesFromScene, true));
    setObjectCount(objectsRef.current.length);
    setMeshTabAvailable(true);
    setShowMeshTab(true);
    setMeshEditActive(false);
    applySelection(selectSingle(partMeshes.find(part => part.userData.modelPart === 'Torso') ?? partMeshes[0]), 'Created ' + label + ' with ' + partMeshes.length + ' independently editable parts.');
    focusSelected();
    setStatus('Created ' + label + ' · select Head, Neck, Torso, arms or legs independently. Mesh Vector Points can edit each part.');
  };

  const finishPolygon = () => {
    const points=polygonPointsRef.current;const scene=sceneRef.current;
    if(!scene||points.length<3){setStatus('A 3D polygon needs at least three points.');return;}
    const shape2d=new THREE.Shape();shape2d.moveTo(points[0].x,-points[0].y);points.slice(1).forEach(point=>shape2d.lineTo(point.x,-point.y));shape2d.closePath();
    const geometry=new THREE.ExtrudeGeometry(shape2d,{depth:0.72,bevelEnabled:false,curveSegments:1});geometry.rotateX(-Math.PI/2);geometry.computeVertexNormals();geometry.computeBoundingBox();geometry.computeBoundingSphere();
    const material=new THREE.MeshStandardMaterial({color:colorRef.current,roughness:.48,metalness:.08});const mesh=new THREE.Mesh(geometry,material);mesh.name='Custom Polygon '+(objectsRef.current.length+1);mesh.position.y=.04;mesh.castShadow=true;mesh.receiveShadow=true;
    scene.add(mesh);objectsRef.current.push(mesh);
    historyRef.current.push(new CreateObjectsCommand('Create ' + mesh.name, [mesh], addMeshesToScene, removeMeshesFromScene, true));
    setObjectCount(objectsRef.current.length);polygonPointsRef.current=[];setPolygonPointCount(0);setTool('select');
    applySelection(selectSingle(mesh), 'Created custom extruded polygon.');
  };

  const mergeObjects = (targets?: THREE.Mesh[]) => {
    const scene = sceneRef.current;
    const source = (targets ? [...targets] : [...objectsRef.current]).filter(mesh => !mesh.userData.isText);
    if (!scene || source.length < 2) {
      setStatus('Boolean Union needs at least two solid mesh objects.');
      return;
    }
    if (source.some(mesh => mesh.userData.locked)) {
      setStatus('Unlock every source object before running Boolean Union.');
      return;
    }

    const temporary: Brush[] = [];
    let resultMesh: THREE.Mesh | null = null;
    try {
      const evaluator = new Evaluator();
      evaluator.useGroups = false;
      let accumulated: Brush | null = null;

      for (const mesh of source) {
        mesh.updateWorldMatrix(true, false);
        const inputMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const worldGeometry = mesh.geometry.clone();
        worldGeometry.applyMatrix4(mesh.matrixWorld);
        worldGeometry.computeVertexNormals();
        worldGeometry.computeBoundingBox();
        worldGeometry.computeBoundingSphere();

        const brush = new Brush(worldGeometry, inputMaterial.clone());
        brush.position.set(0, 0, 0);
        brush.quaternion.identity();
        brush.scale.set(1, 1, 1);
        brush.updateMatrixWorld(true);
        temporary.push(brush);

        if (!accumulated) {
          accumulated = brush;
          continue;
        }

        const next: Brush = evaluator.evaluate(accumulated, brush, ADDITION);
        accumulated.geometry.dispose();
        (accumulated.material as THREE.Material).dispose();
        brush.geometry.dispose();
        (brush.material as THREE.Material).dispose();
        temporary.splice(temporary.indexOf(accumulated), 1);
        temporary.splice(temporary.indexOf(brush), 1);
        accumulated = next;
        temporary.push(next);
      }

      if (!accumulated) throw new Error('No valid mesh inputs.');
      accumulated.geometry.computeVertexNormals();
      accumulated.geometry.computeBoundingBox();
      accumulated.geometry.computeBoundingSphere();
      const positionAttribute = accumulated.geometry.getAttribute('position');
      if (!positionAttribute || positionAttribute.count === 0) throw new Error('The Boolean result is empty.');
      for (let i = 0; i < positionAttribute.count; i++) {
        if (![positionAttribute.getX(i), positionAttribute.getY(i), positionAttribute.getZ(i)].every(Number.isFinite)) {
          throw new Error('The Boolean result contains invalid vertex coordinates.');
        }
      }

      resultMesh = new THREE.Mesh(accumulated.geometry, accumulated.material);
      resultMesh.name = 'Boolean Union';
      resultMesh.userData.isMergedMesh = true;
      resultMesh.userData.collisionEnabled = true;
      resultMesh.castShadow = true;
      resultMesh.receiveShadow = true;
      resultMesh.position.set(0, 0, 0);
      resultMesh.quaternion.identity();
      resultMesh.scale.set(1, 1, 1);

      const sourceParts = source.map(mesh => {
        const sourceMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const part = new THREE.Mesh(mesh.geometry.clone(), sourceMaterial.clone());
        part.name = mesh.name;
        part.position.copy(mesh.position);
        part.quaternion.copy(mesh.quaternion);
        part.scale.copy(mesh.scale);
        part.userData.mergeOwner = resultMesh;
        return part;
      });
      resultMesh.userData.sourceParts = sourceParts;

      scene.add(resultMesh);
      source.forEach(mesh => {
        scene.remove(mesh);
        mesh.geometry.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        materials.forEach(material => {
          const mat = material as THREE.MeshStandardMaterial;
          mat.map?.dispose();
          mat.dispose();
        });
      });

      objectsRef.current = objectsRef.current.filter(mesh => !source.includes(mesh)).concat(resultMesh);
      selectedRef.current = resultMesh;
      setSelectedName(resultMesh.name);
      const bounds = new THREE.Box3().setFromObject(resultMesh);
      const size = bounds.getSize(new THREE.Vector3());
      const resultMaterial = resultMesh.material as THREE.MeshStandardMaterial;
      setInspector({
        length: Number(size.x.toFixed(3)),
        breadth: Number(size.z.toFixed(3)),
        height: Number(size.y.toFixed(3)),
        opacity: resultMaterial.opacity,
        color: '#' + resultMaterial.color.getHexString(),
      });
      temporary.length = 0;
      setObjectCount(objectsRef.current.length);
      setMeshTabAvailable(true);
      setShowMeshTab(true);
      setMeshEditActive(false);
      setMeshParts(sourceParts.map(part => ({ name: part.name, position: part.position.clone() })));
      setStatus('Boolean Union completed. Source objects were preserved in the mesh-part list.');
    } catch (error) {
      if (resultMesh) resultMesh.geometry.dispose();
      temporary.forEach(brush => {
        brush.geometry.dispose();
        (brush.material as THREE.Material).dispose();
      });
      setStatus('Boolean Union failed safely. Original objects were kept: ' + (error instanceof Error ? error.message : 'unsupported or non-manifold geometry'));
    }
  };

  const rebuildMergedPreview=(owner:THREE.Mesh)=>{const parts=owner.userData.sourceParts as THREE.Mesh[]|undefined;if(!parts||parts.length<2)return;const evaluator=new Evaluator();evaluator.useGroups=false;let acc:Brush|null=null;for(const part of parts){const mat=Array.isArray(part.material)?part.material[0]:part.material;const brush=new Brush(part.geometry.clone(),mat.clone());brush.position.copy(part.position);brush.quaternion.copy(part.quaternion);brush.scale.copy(part.scale);brush.updateMatrixWorld(true);if(!acc)acc=brush;else{const next=evaluator.evaluate(acc,brush,ADDITION);acc.geometry.dispose();(acc.material as THREE.Material).dispose();brush.geometry.dispose();(brush.material as THREE.Material).dispose();acc=new Brush(next.geometry,next.material);acc.position.copy(next.position);acc.quaternion.copy(next.quaternion);acc.scale.copy(next.scale);acc.updateMatrixWorld(true);}}if(acc){owner.geometry.dispose();owner.geometry=acc.geometry;owner.position.copy(acc.position);owner.quaternion.copy(acc.quaternion);owner.scale.copy(acc.scale);owner.geometry.computeVertexNormals();owner.geometry.computeBoundingBox();owner.geometry.computeBoundingSphere();owner.updateMatrixWorld(true);}};
  const selectMergedPart=(index:number)=>{const owner=objectsRef.current.find(mesh=>mesh.userData.isMergedMesh);const parts=owner?.userData.sourceParts as THREE.Mesh[]|undefined;const part=parts?.[index];if(!owner||!part)return;selectedRef.current=part;setSelectedName(part.name);setPosition({x:part.position.x,y:part.position.y,z:part.position.z});const bounds=new THREE.Box3().setFromObject(part);const size=bounds.getSize(new THREE.Vector3());const mat=Array.isArray(part.material)?part.material[0]:part.material;setInspector({length:Number(size.x.toFixed(3)),breadth:Number(size.z.toFixed(3)),height:Number(size.y.toFixed(3)),opacity:mat.opacity,color:'#'+(mat as THREE.MeshStandardMaterial).color.getHexString()});setIsTextSelected(false);setStatus('Selected '+part.name+'. Transform edits rebuild the merged preview.');};
  const updatePositionAxis=(axis:'x'|'y'|'z',value:number)=>{const selected=selectedRef.current;if(!selected||!Number.isFinite(value))return;const owner=selected.userData.mergeOwner as THREE.Mesh|undefined;const previous=selected.position[axis];selected.position[axis]=value;setPosition(p=>({...p,[axis]:value}));if(owner){rebuildMergedPreview(owner);setMeshParts((owner.userData.sourceParts as THREE.Mesh[]).map(part=>({name:part.name,position:part.position.clone()})));setStatus('Merged preview updated from source-part transform.');}else if(selected.userData.isMergedMesh){const parts=selected.userData.sourceParts as THREE.Mesh[]|undefined;if(parts){const delta=value-previous;parts.forEach(part=>{part.position[axis]+=delta;});rebuildMergedPreview(selected);setMeshParts(parts.map(part=>({name:part.name,position:part.position.clone()})));}}};

  const beginMeshEdit=()=>{const mesh=selectedRef.current;if(!mesh){setStatus('Select a mesh part before entering Mesh Edit');return;}if(meshEditBackupRef.current)return;const material=Array.isArray(mesh.material)?mesh.material.map(m=>m.clone()):mesh.material.clone();meshEditBackupRef.current={mesh,geometry:mesh.geometry.clone(),material,transform:captureTransform(mesh)};const ghost=Array.isArray(mesh.material)?mesh.material.map(m=>m.clone()):mesh.material.clone();(Array.isArray(ghost)?ghost:[ghost]).forEach(m=>{m.transparent=true;m.opacity=0.42;m.depthWrite=false;(m as THREE.Material & {wireframe?:boolean}).wireframe=true;});const old=mesh.material;if(Array.isArray(old))old.forEach(m=>m.dispose());else old.dispose();mesh.material=ghost;mesh.userData.meshEditActive=true;mesh.userData.collisionEnabled=false;setMeshEditActive(true);setStatus('Mesh edit active. Collision flag paused; this viewport has no live physics simulation yet.');};
  const finishMeshEdit=(accept:boolean)=>{const backup=meshEditBackupRef.current;if(!backup)return;const mesh=backup.mesh;if(!accept){mesh.geometry.dispose();mesh.geometry=backup.geometry;mesh.position.set(...backup.transform.position);mesh.quaternion.set(...backup.transform.quaternion);mesh.scale.set(...backup.transform.scale);}else{mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();}const old=mesh.material;if(Array.isArray(old))old.forEach(m=>m.dispose());else old.dispose();mesh.material=backup.material;mesh.userData.meshEditActive=false;mesh.userData.collisionEnabled=true;meshEditBackupRef.current=null;setMeshEditActive(false);if(accept){historyRef.current.push(new ApplyTransformCommand(`Edit mesh ${mesh.name}`,mesh,backup.geometry,backup.transform,()=>{setMeshGeometryRevision(value=>value+1);syncInspectorFromActive(mesh);syncSelectionVisuals();}));}setMeshGeometryRevision(value=>value+1);setStatus(accept?'Mesh changes applied. Undo restores the previous geometry.':'Mesh changes cancelled and original geometry restored.');};
  const replaceEditedGeometry=(next:THREE.BufferGeometry)=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh||!meshEditActive){next.dispose();return;}mesh.geometry.dispose();mesh.geometry=next;mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setMeshGeometryRevision(value=>value+1);};
  const subdivideSelectedMesh=()=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const count=mesh.geometry.getAttribute('position').count;if(count*4>250000){setStatus('Subdivision stopped to protect browser memory. Reduce mesh density first.');return;}replaceEditedGeometry(subdivideMeshGeometry(mesh.geometry));setStatus('Subdivide complete: each triangle split into four.');}};
  const applyMeshScale=()=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;mesh.geometry.applyMatrix4(new THREE.Matrix4().makeScale(mesh.scale.x,mesh.scale.y,mesh.scale.z));mesh.scale.set(1,1,1);mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setMeshGeometryRevision(value=>value+1);setStatus('Object scale applied to mesh vertices.');};
  const weldSelectedMesh=()=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const next=BufferGeometryUtils.mergeVertices(mesh.geometry,0.0001);next.computeVertexNormals();replaceEditedGeometry(next);setStatus('Duplicate vertices welded.');}};
  const recalcMeshNormals=(flat:boolean)=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const next=flat?mesh.geometry.toNonIndexed():BufferGeometryUtils.mergeVertices(mesh.geometry,0.0001);next.computeVertexNormals();replaceEditedGeometry(next);setStatus(flat?'Flat normals recalculated.':'Smooth normals recalculated.');}};
  const inflateMesh=(amount:number)=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;const next=mesh.geometry.clone();next.computeVertexNormals();const p=next.getAttribute('position'),n=next.getAttribute('normal');for(let i=0;i<p.count;i++)p.setXYZ(i,p.getX(i)+n.getX(i)*amount,p.getY(i)+n.getY(i)*amount,p.getZ(i)+n.getZ(i)*amount);p.needsUpdate=true;next.computeVertexNormals();replaceEditedGeometry(next);setStatus(amount>0?'Inflated mesh along vertex normals.':'Deflated mesh along vertex normals.');};
  const centerMeshOrigin=()=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;mesh.geometry.computeBoundingBox();const center=mesh.geometry.boundingBox?.getCenter(new THREE.Vector3());if(!center)return;mesh.geometry.translate(-center.x,-center.y,-center.z);mesh.position.add(center.multiply(mesh.scale).applyQuaternion(mesh.quaternion));mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setPosition({x:mesh.position.x,y:mesh.position.y,z:mesh.position.z});setStatus('Origin centered without moving the visible mesh.');};

  const updateTextStyle = (patch: Partial<typeof textStyle>) => { const next = { ...textStyle, ...patch }; setTextStyle(next); textStyleRef.current = next; const mesh = selectedRef.current; if (mesh?.userData.isText) { const canvas = mesh.userData.textCanvas as HTMLCanvasElement; const ctx = canvas.getContext('2d'); if (ctx) { ctx.clearRect(0,0,canvas.width,canvas.height); ctx.globalAlpha=next.opacity; ctx.fillStyle=next.color; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.font=`${next.italic?'italic ':''}${next.bold?'700 ':'400 '}${next.fontSize}px ${next.fontFamily}`; ctx.fillText((mesh.userData.textValue as string)||textValueRef.current,512,128,960); if(next.underline)ctx.fillRect(80,190,864,5); } (mesh.userData.textTexture as THREE.CanvasTexture).needsUpdate=true; } };

  const beginSizeDrag = () => {
    const mesh = selectionRef.current.active;
    if (mesh && !mesh.userData.locked) sizeDragRef.current = { mesh, before: captureTransform(mesh) };
  };

  const finishSizeDrag = () => {
    const drag = sizeDragRef.current;
    sizeDragRef.current = null;
    if (!drag || drag.mesh !== selectionRef.current.active) return;
    const after = captureTransform(drag.mesh);
    if (!transformsEqual(drag.before, after)) {
      historyRef.current.push(new TransformCommand('Resize ' + drag.mesh.name, [{ object: drag.mesh, before: drag.before, after }], () => {
        syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals();
      }));
    }
  };

  const updateSelectedDimension = (axis: 'x' | 'y' | 'z', value: number, recordHistory = true) => {
    const mesh = selectedRef.current;
    if (!mesh || mesh.userData.locked || !Number.isFinite(value) || value <= 0) return;
    mesh.geometry.computeBoundingBox();
    const bounds = mesh.geometry.boundingBox;
    if (!bounds) return;
    const before = captureTransform(mesh);
    const size = bounds.getSize(new THREE.Vector3());
    const current = axis === 'x' ? size.x * Math.abs(mesh.scale.x) : axis === 'y' ? size.y * Math.abs(mesh.scale.y) : size.z * Math.abs(mesh.scale.z);
    const factor = value / Math.max(current, 0.0001);
    if (uniformScaleRef.current) {
      mesh.scale.multiplyScalar(factor);
    } else {
      if (axis === 'x') mesh.scale.x *= factor;
      if (axis === 'y') mesh.scale.y *= factor;
      if (axis === 'z') mesh.scale.z *= factor;
    }
    mesh.updateMatrixWorld(true);
    const after = captureTransform(mesh);
    if (recordHistory && !sizeDragRef.current && !transformsEqual(before, after)) {
      historyRef.current.push(new TransformCommand(`Resize ${mesh.name}`, [{ object: mesh, before, after }], () => {
        syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals();
      }));
    }
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
  };

  const updateSelectedMaterial = (patch: Partial<typeof inspector>) => {
    const activeMesh = selectionRef.current.active;
    if (!activeMesh || activeMesh.userData.locked) return;
    // Material edits are deliberately scoped to the active mesh part, never every selected sibling.
    const targets = [activeMesh];
    const activeMat = (Array.isArray(activeMesh.material) ? activeMesh.material[0] : activeMesh.material) as THREE.MeshStandardMaterial;

    if (patch.color) {
      const prevColors = targets.map((m) => {
        const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.Material & { color?: THREE.Color };
        return mat.color ? '#' + mat.color.getHexString() : '#ffffff';
      });
      const nextColor = patch.color;
      const applyColors = (vals: string[]) => {
        targets.forEach((m, i) => {
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          mats.forEach((mat) => {
            if ('color' in mat) (mat as THREE.Material & { color: THREE.Color }).color.set(vals[i]);
          });
        });
        syncInspectorFromActive(selectionRef.current.active);
      };
      applyColors(targets.map(() => nextColor));
      historyRef.current.push(new PropertyCommand(`Color ${activeMesh.name}`, prevColors, targets.map(() => nextColor), applyColors));
    }
    if (patch.opacity !== undefined) {
      const prevOpacities = targets.map((m) => {
        const mat = (Array.isArray(m.material) ? m.material[0] : m.material);
        return mat.opacity;
      });
      const nextOpacity = patch.opacity;
      const applyOpacities = (vals: number[]) => {
        targets.forEach((m, i) => {
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          mats.forEach((mat) => {
            mat.opacity = vals[i];
            mat.transparent = vals[i] < 1;
            mat.depthWrite = vals[i] >= 1;
            mat.needsUpdate = true;
          });
        });
        syncInspectorFromActive(selectionRef.current.active);
      };
      if (Math.abs((activeMat?.opacity ?? 1) - nextOpacity) > 1e-4) {
        applyOpacities(targets.map(() => nextOpacity));
        historyRef.current.push(new PropertyCommand(`Opacity ${activeMesh.name}`, prevOpacities, targets.map(() => nextOpacity), applyOpacities));
      } else {
        applyOpacities(targets.map(() => nextOpacity));
      }
    }
  };

  const exportGLB = async () => {
    if (!objectsRef.current.length) { setStatus('Add an object before exporting'); return; }
    try {
      setStatus('Preparing GLB export…');
      const { GLTFAdapter } = await import('./assets/formats/GLTFAdapter');
      const data = await new GLTFAdapter().exportSceneOrObject(objectsRef.current, { binary: true, onlyVisible: true });
      if (!(data instanceof ArrayBuffer)) throw new Error('Exporter did not return binary GLB data');
      const url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }));
      const link = document.createElement('a'); link.href = url; link.download = 'blender-web-scene.glb'; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setStatus('GLB exported successfully');
    } catch (error) { setStatus('GLB export failed: ' + (error instanceof Error ? error.message : 'unknown error')); }
  };

  const chooseColor = (next: string) => {
    setColor(next);
    colorRef.current = next;
    setStatus('Active color: ' + next.toUpperCase());
  };

  const resetView = () => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    camera.up.set(0, 1, 0);
    camera.position.set(8, 7, 9);
    controls.target.set(0, 0.5, 0);
    camera.lookAt(controls.target);
    controls.update();
    setCameraView('perspective');
  };
  const focusSelected = () => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    const selected = selectedRef.current;
    if (!camera || !controls || !selected) { resetView(); return; }
    selected.updateWorldMatrix(true, false);
    const bounds = new THREE.Box3().setFromObject(selected);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.y, size.z, 1);
    const direction = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(center);
    camera.position.copy(center).add(direction.multiplyScalar(radius * 2.8 + 2));
    camera.lookAt(center);
    controls.update();
    setStatus('Focused on ' + selected.name);
  };

  const setCameraPreset = (view: 'perspective' | 'top' | 'front' | 'right') => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const target = selectedRef.current
      ? new THREE.Box3().setFromObject(selectedRef.current).getCenter(new THREE.Vector3())
      : new THREE.Vector3(0, 0.5, 0);
    const distance = Math.max(camera.position.distanceTo(controls.target), 8);
    camera.up.set(0, 1, 0);
    if (view === 'top') {
      camera.position.set(target.x, target.y + distance, target.z + 0.001);
      camera.up.set(0, 0, -1);
    } else if (view === 'front') {
      camera.position.set(target.x, target.y, target.z + distance);
    } else if (view === 'right') {
      camera.position.set(target.x + distance, target.y, target.z);
    } else {
      camera.position.set(target.x + distance * 0.72, target.y + distance * 0.58, target.z + distance * 0.82);
    }
    controls.target.copy(target);
    camera.lookAt(target);
    controls.update();
    setCameraView(view);
    setStatus(view.toUpperCase() + ' camera view');
  };

  const addMeshesToScene = useCallback((meshes: THREE.Mesh[]) => {
    const scene = sceneRef.current;
    if (!scene) return;
    meshes.forEach((m) => {
      scene.add(m);
      if (!objectsRef.current.includes(m)) objectsRef.current.push(m);
    });
    setObjectCount(objectsRef.current.length);
    bumpScene();
    applySelection({ items: [...meshes], active: meshes[meshes.length - 1] ?? null });
  }, [applySelection, bumpScene]);

  const removeMeshesFromScene = useCallback((meshes: THREE.Mesh[]) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const removeSet = new Set(meshes);
    meshes.forEach((m) => scene.remove(m));
    objectsRef.current = objectsRef.current.filter((m) => !removeSet.has(m));
    const remaining = selectionRef.current.items.filter((m) => !removeSet.has(m));
    setObjectCount(objectsRef.current.length);
    bumpScene();
    applySelection({ items: remaining, active: remaining[remaining.length - 1] ?? null });
    if (!objectsRef.current.some((item) => item.userData.isMergedMesh)) {
      setMeshTabAvailable(false);
      setShowMeshTab(false);
      setMeshParts([]);
    }
  }, [applySelection, bumpScene]);

  const duplicateSelected = () => {
    const scene = sceneRef.current;
    const sources = selectionRef.current.items.filter((m) => !m.userData.mergeOwner);
    if (!scene || sources.length === 0) {
      if (selectedRef.current?.userData.mergeOwner) setStatus('Select the Boolean Union object itself before duplicating.');
      return;
    }
    const created = sources.map((source) => {
      const dims = getObjectDimensions(source);
      const offset = new THREE.Vector3(Math.max(0.75, dims.length), 0, 0);
      return cloneMeshDeep(source, { offset, wireframe: wireframeRef.current });
    });
    const cmd = new CreateObjectsCommand(
      created.length > 1 ? `Duplicate ${created.length} objects` : `Duplicate ${sources[0].name}`,
      created,
      addMeshesToScene,
      removeMeshesFromScene,
      false,
    );
    historyRef.current.execute(cmd);
    setStatus(`Duplicated ${created.length} object${created.length === 1 ? '' : 's'}`);
  };

  const toggleSelectedLock = () => {
    const targets = selectionRef.current.items;
    if (targets.length === 0) return;
    const nextLocked = !selectionRef.current.active?.userData.locked;
    const prevStates = targets.map((m) => Boolean(m.userData.locked));
    const applyLock = (vals: boolean[]) => {
      targets.forEach((m, i) => { m.userData.locked = vals[i]; });
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      bumpScene();
    };
    const nextStates = targets.map(() => nextLocked);
    applyLock(nextStates);
    historyRef.current.push(new PropertyCommand(nextLocked ? 'Lock object(s)' : 'Unlock object(s)', prevStates, nextStates, applyLock));
    setStatus(nextLocked ? `Locked ${targets.length} object${targets.length === 1 ? '' : 's'}` : `Unlocked ${targets.length} object${targets.length === 1 ? '' : 's'}`);
  };

  const deleteSelected = () => {
    const scene = sceneRef.current;
    if (!scene) return;
    const candidates = selectionRef.current.items;
    if (candidates.length === 0) return;
    if (candidates.some((m) => m.userData.mergeOwner)) { setStatus('Select the Boolean Union result to remove this object.'); return; }
    const targets = candidates.filter((m) => !m.userData.locked);
    if (targets.length === 0) { setStatus('Unlock object(s) before deleting.'); return; }
    let reassignedCount = 0;
    targets.forEach((t) => {
      reassignedCount += reassignChildrenBeforeDelete(t, objectsRef.current, t.parent ?? scene).length;
    });
    const cmd = new DeleteObjectsCommand(
      targets.length > 1 ? `Delete ${targets.length} objects` : `Delete ${targets[0].name}`,
      targets,
      addMeshesToScene,
      removeMeshesFromScene,
    );
    historyRef.current.execute(cmd);
    bumpScene();
    setStatus(
      reassignedCount > 0
        ? `Deleted ${targets.length} object(s); safely detached ${reassignedCount} child object(s)`
        : `Deleted ${targets.length} object${targets.length === 1 ? '' : 's'} (Ctrl+Z to undo)`,
    );
  };

  const clearScreen = () => {
    const scene = sceneRef.current;
    if (!scene) return;
    const targets = objectsRef.current.filter((mesh) => !mesh.userData.mergeOwner && !mesh.userData.locked);
    if (targets.length === 0) { setStatus(objectsRef.current.length ? 'Nothing to clear: all scene objects are locked or managed by a Boolean result.' : 'The stage is already clear.'); return; }
    let reassignedCount = 0;
    targets.forEach((mesh) => { reassignedCount += reassignChildrenBeforeDelete(mesh, objectsRef.current, mesh.parent ?? scene).length; });
    historyRef.current.execute(new DeleteObjectsCommand('Clear screen (' + targets.length + ' objects)', targets, addMeshesToScene, removeMeshesFromScene));
    applySelection({ items: [], active: null });
    bumpScene();
    setStatus('Cleared ' + targets.length + ' object(s). Undo is available.' + (reassignedCount ? ' Preserved ' + reassignedCount + ' child object(s).' : ''));
  };

  const zoomViewport = (factor: number) => {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls || !Number.isFinite(factor) || factor <= 0) return;
    const offset = camera.position.clone().sub(controls.target);
    const currentDistance = offset.length();
    const nextDistance = THREE.MathUtils.clamp(currentDistance * factor, 0.35, 10000);
    if (!Number.isFinite(nextDistance) || currentDistance < 1e-6) return;
    camera.position.copy(controls.target).add(offset.multiplyScalar(nextDistance / currentDistance));
    camera.updateProjectionMatrix(); controls.update();
    setStatus(factor < 1 ? 'Zoomed in' : 'Zoomed out');
  };

  const copySelected = () => {
    const sources = selectionRef.current.items.filter((m) => !m.userData.mergeOwner);
    if (sources.length === 0) return;
    clipboardRef.current.forEach(disposeClipboardItem);
    clipboardRef.current = sources.map(serializeToClipboard);
    setClipboardCount(clipboardRef.current.length);
    setStatus(`Copied ${sources.length} object${sources.length === 1 ? '' : 's'} to clipboard`);
  };

  const pasteClipboard = () => {
    if (clipboardRef.current.length === 0 || !sceneRef.current) {
      setStatus('Clipboard is empty');
      return;
    }
    const created = clipboardRef.current.map((item) =>
      instantiateFromClipboard(item, new THREE.Vector3(0.75, 0, 0.75), wireframeRef.current),
    );
    const cmd = new CreateObjectsCommand(
      created.length > 1 ? `Paste ${created.length} objects` : `Paste ${created[0].name}`,
      created,
      addMeshesToScene,
      removeMeshesFromScene,
      false,
    );
    historyRef.current.execute(cmd);
    setStatus(`Pasted ${created.length} object${created.length === 1 ? '' : 's'}`);
  };

  const renameSelected = (rawName: string) => {
    const mesh = selectionRef.current.active;
    const trimmed = rawName.trim();
    if (!mesh || !trimmed || trimmed === mesh.name) {
      setNameDraft(mesh?.name ?? '');
      return;
    }
    const prevName = mesh.name;
    const applyName = (val: string) => {
      mesh.name = val;
      syncInspectorFromActive(selectionRef.current.active);
      bumpScene();
    };
    applyName(trimmed);
    historyRef.current.push(new PropertyCommand(`Rename to ${trimmed}`, prevName, trimmed, applyName));
    setStatus(`Renamed "${prevName}" to "${trimmed}"`);
  };

  const updateSelectedLocation = (axis: Axis, value: number) => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked || !Number.isFinite(value)) return;
    const before = captureTransform(mesh);
    mesh.position[axis] = snapSettingsRef.current.enabled && (snapSettingsRef.current.gridSnap || snapSettingsRef.current.incrementSnap)
      ? snapPosition(mesh.position.clone().setComponent(axis === 'x' ? 0 : axis === 'y' ? 1 : 2, value), snapSettingsRef.current)[axis]
      : value;
    mesh.updateMatrixWorld(true);
    const owner = mesh.userData.mergeOwner as THREE.Mesh | undefined;
    if (owner) {
      rebuildMergedPreview(owner);
      setMeshParts((owner.userData.sourceParts as THREE.Mesh[]).map((part) => ({ name: part.name, position: part.position.clone() })));
    }
    const after = captureTransform(mesh);
    if (!transformsEqual(before, after)) {
      historyRef.current.push(new TransformCommand(`Move ${mesh.name}`, [{ object: mesh, before, after }], () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
  };

  const updateSelectedRotation = (axis: Axis, deg: number) => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked || !Number.isFinite(deg)) return;
    const before = captureTransform(mesh);
    const nextEuler = mesh.rotation.clone();
    nextEuler[axis] = THREE.MathUtils.degToRad(deg);
    const finalEuler = snapSettingsRef.current.enabled && snapSettingsRef.current.angleSnap
      ? snapRotationRad(nextEuler, snapSettingsRef.current)
      : nextEuler;
    mesh.rotation.copy(finalEuler);
    mesh.updateMatrixWorld(true);
    const after = captureTransform(mesh);
    if (!transformsEqual(before, after)) {
      historyRef.current.push(new TransformCommand(`Rotate ${mesh.name}`, [{ object: mesh, before, after }], () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
  };

  const updateSelectedScale = (axis: Axis, value: number) => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked || !Number.isFinite(value) || Math.abs(value) < 0.001) return;
    const before = captureTransform(mesh);
    if (uniformScaleRef.current) {
      const ratio = value / (Math.abs(mesh.scale[axis]) < 0.0001 ? 1 : mesh.scale[axis]);
      mesh.scale.multiplyScalar(ratio);
    } else {
      mesh.scale[axis] = value;
    }
    mesh.updateMatrixWorld(true);
    const after = captureTransform(mesh);
    if (!transformsEqual(before, after)) {
      historyRef.current.push(new TransformCommand(`Scale ${mesh.name}`, [{ object: mesh, before, after }], () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
  };

  const resetSelectedPart = () => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked) { setStatus('Select an unlocked model part before resetting it.'); return; }
    const baseline = partBaselineRef.current.get(mesh.uuid);
    if (!baseline) { setStatus('No original state was captured for this part. Select it before editing, then try Reset.'); return; }
    const captureState = () => ({
      geometry: mesh.geometry.clone(),
      material: Array.isArray(mesh.material) ? mesh.material.map((item) => item.clone()) : mesh.material.clone(),
      transform: captureTransform(mesh),
    });
    const before = captureState();
    const applyState = (state: { geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[]; transform: ReturnType<typeof captureTransform> }) => {
      mesh.geometry.dispose();
      mesh.geometry = state.geometry.clone();
      const current = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      current.forEach((item) => item.dispose());
      mesh.material = Array.isArray(state.material) ? state.material.map((item) => item.clone()) : state.material.clone();
      mesh.position.set(...state.transform.position);
      mesh.quaternion.set(...state.transform.quaternion);
      mesh.scale.set(...state.transform.scale);
      mesh.updateMatrixWorld(true);
      setMeshGeometryRevision((value) => value + 1);
      syncInspectorFromActive(mesh);
      syncSelectionVisuals();
    };
    applyState(baseline);
    const after = captureState();
    historyRef.current.push(new PropertyCommand(`Reset part ${mesh.name}`, before, after, applyState));
    setStatus(`Reset ${mesh.name} to its state when first selected.`);
  };

  const resetSelectedSize = () => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked) { setStatus('Select an unlocked part before resetting its size.'); return; }
    const baseline = partBaselineRef.current.get(mesh.uuid);
    if (!baseline) { setStatus('Select the part first so its original size can be captured.'); return; }
    const before = captureTransform(mesh);
    const after = { ...before, scale: [...baseline.transform.scale] as [number, number, number] };
    if (transformsEqual(before, after)) { setStatus('Part size is already at its original scale.'); return; }
    mesh.scale.set(...after.scale);
    mesh.updateMatrixWorld(true);
    historyRef.current.push(new TransformCommand('Reset size ' + mesh.name, [{ object: mesh, before, after }], () => {
      syncInspectorFromActive(mesh); syncSelectionVisuals();
    }));
    syncInspectorFromActive(mesh); syncSelectionVisuals();
    setStatus('Reset size only. Shape, material, position and rotation were preserved.');
  };

  const resetSelectedShape = () => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked) { setStatus('Select an unlocked part before resetting its shape.'); return; }
    const baseline = partBaselineRef.current.get(mesh.uuid);
    if (!baseline) { setStatus('Select the part first so its original shape can be captured.'); return; }
    const isEditingThisMesh = meshEditBackupRef.current?.mesh === mesh;
    const beforeGeometry = isEditingThisMesh ? null : mesh.geometry.clone();
    const beforeTransform = isEditingThisMesh ? null : captureTransform(mesh);
    mesh.geometry.dispose();
    mesh.geometry = baseline.geometry.clone();
    mesh.geometry.computeVertexNormals(); mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
    mesh.updateMatrixWorld(true);
    if (beforeGeometry && beforeTransform) {
      historyRef.current.push(new ApplyTransformCommand('Reset shape ' + mesh.name, mesh, beforeGeometry, beforeTransform, () => {
        setMeshGeometryRevision(value => value + 1); syncInspectorFromActive(mesh); syncSelectionVisuals();
      }));
    }
    setMeshGeometryRevision(value => value + 1);
    syncInspectorFromActive(mesh); syncSelectionVisuals();
    setStatus(isEditingThisMesh
      ? 'Reset shape inside Mesh Edit. Apply commits it as one undoable geometry change; Cancel restores the prior shape.'
      : 'Reset shape only. Size, position, rotation and material were preserved.');
  };

  const resetSelectedTransform = (channels: { position?: boolean; rotation?: boolean; scale?: boolean } = { position: true, rotation: true, scale: true }) => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked);
    if (targets.length === 0) return;
    const entries = targets.map((mesh) => {
      const before = captureTransform(mesh);
      resetObjectTransform(mesh, channels);
      return { object: mesh, before, after: captureTransform(mesh) };
    }).filter((e) => !transformsEqual(e.before, e.after));
    if (entries.length > 0) {
      historyRef.current.push(new TransformCommand('Reset Transform', entries, () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Reset transform on ${targets.length} object${targets.length === 1 ? '' : 's'}`);
  };

  const applySelectedTransform = (mode: 'scale' | 'rotation' | 'all' = 'all') => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked && !m.userData.isText && !m.userData.mergeOwner);
    if (targets.length === 0) {
      setStatus('Select an unlocked solid mesh to apply transform');
      return;
    }
    const commands = targets.map((mesh) => {
      const { previousGeometry, previousTransform } = applyObjectTransform(mesh, mode);
      return new ApplyTransformCommand(`Apply ${mode} (${mesh.name})`, mesh, previousGeometry, previousTransform, () => {
        syncInspectorFromActive(selectionRef.current.active);
        syncSelectionVisuals();
      });
    });
    historyRef.current.push(commands.length === 1 ? commands[0] : new BatchCommand(`Apply ${mode} (${commands.length} objects)`, commands));
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Applied ${mode} transform to ${targets.length} object${targets.length === 1 ? '' : 's'}`);
  };

  const mirrorSelected = (axis: Axis) => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked);
    if (targets.length === 0) return;
    const pivot = computePivotPosition(targets, pivotModeRef.current, cursor3DRef.current, selectionRef.current.active);
    const entries = targets.map((mesh) => {
      const before = captureTransform(mesh);
      mirrorObjectAlongAxis(mesh, axis, pivotModeRef.current === 'individual' ? mesh.position.clone() : pivot);
      return { object: mesh, before, after: captureTransform(mesh) };
    });
    historyRef.current.push(new TransformCommand(`Mirror ${axis.toUpperCase()}`, entries, () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Mirrored ${targets.length} object${targets.length === 1 ? '' : 's'} along ${axis.toUpperCase()}`);
  };

  const toggleObjectVisibility = (mesh: THREE.Mesh) => {
    const prev = mesh.visible;
    const applyVis = (val: boolean) => {
      mesh.visible = val;
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      bumpScene();
    };
    applyVis(!prev);
    historyRef.current.push(new PropertyCommand(prev ? `Hide ${mesh.name}` : `Show ${mesh.name}`, prev, !prev, applyVis));
    setStatus(prev ? `Hidden ${mesh.name}` : `Shown ${mesh.name}`);
  };

  const toggleSelectedVisibility = () => {
    const targets = selectionRef.current.items;
    if (targets.length === 0) return;
    const nextVis = !selectionRef.current.active?.visible;
    const prevStates = targets.map((m) => m.visible);
    const nextStates = targets.map(() => nextVis);
    const applyVis = (vals: boolean[]) => {
      targets.forEach((m, i) => { m.visible = vals[i]; });
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      bumpScene();
    };
    applyVis(nextStates);
    historyRef.current.push(new PropertyCommand(nextVis ? 'Show object(s)' : 'Hide object(s)', prevStates, nextStates, applyVis));
    setStatus(nextVis ? `Shown ${targets.length} object(s)` : `Hidden ${targets.length} object(s) (Alt+H to show all)`);
  };

  const showAllObjects = () => {
    const hidden = objectsRef.current.filter((m) => !m.visible);
    if (hidden.length === 0) return;
    const applyVis = (val: boolean) => {
      hidden.forEach((m) => { m.visible = val; });
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      bumpScene();
    };
    applyVis(true);
    historyRef.current.push(new PropertyCommand('Show All', false, true, applyVis));
    setStatus(`Shown ${hidden.length} hidden object${hidden.length === 1 ? '' : 's'}`);
  };

  const handleSelectAll = () => {
    const next = selectAll(objectsRef.current, selectionRef.current.active, true);
    applySelection(next, `Selected all (${next.items.length} objects)`);
  };

  const handleDeselectAll = () => {
    applySelection(deselectAll(), 'Selection cleared');
  };

  const handleInvertSelection = () => {
    const next = invertSelection(objectsRef.current, selectionRef.current, true);
    applySelection(next, `Inverted selection (${next.items.length} selected)`);
  };

  const handleUndo = () => {
    const cmd = historyRef.current.undo();
    if (cmd) {
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      setStatus(`Undid: ${cmd.label}`);
    }
  };

  const handleRedo = () => {
    const cmd = historyRef.current.redo();
    if (cmd) {
      syncInspectorFromActive(selectionRef.current.active);
      syncSelectionVisuals();
      setStatus(`Redid: ${cmd.label}`);
    }
  };

  const resetCursor3D = () => {
    cursor3DRef.current.set(0, 0, 0);
    cursorHelperRef.current?.position.set(0, 0, 0);
    syncGizmoRef.current();
    setStatus('3D Cursor reset to world origin (0, 0, 0)');
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      if (isEditing) return;

      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (mod && key === 'z' && !event.shiftKey) { event.preventDefault(); handleUndo(); return; }
      if ((mod && key === 'z' && event.shiftKey) || (mod && key === 'y')) { event.preventDefault(); handleRedo(); return; }
      if (mod && key === 'c') { event.preventDefault(); copySelected(); return; }
      if (mod && key === 'v') { event.preventDefault(); pasteClipboard(); return; }
      if (mod && key === 'i') { event.preventDefault(); handleInvertSelection(); return; }
      if (event.shiftKey && key === 'd') { event.preventDefault(); duplicateSelected(); return; }
      if (event.altKey && key === 'a') { event.preventDefault(); handleDeselectAll(); return; }
      if (event.altKey && key === 'h') { event.preventDefault(); showAllObjects(); return; }
      if (event.altKey && key === 'g') { event.preventDefault(); resetSelectedTransform({ position: true }); return; }
      if (event.altKey && key === 'r') { event.preventDefault(); resetSelectedTransform({ rotation: true }); return; }
      if (event.altKey && key === 's') { event.preventDefault(); resetSelectedTransform({ scale: true }); return; }

      if (mod || event.altKey) return;
      if (key === 'q') chooseTool('select');
      else if (key === 'g') chooseTool('move');
      else if (key === 'r') chooseTool('rotate');
      else if (key === 's') chooseTool('scale');
      else if (key === 'w') chooseTool('boxSelect');
      else if (key === 'c') chooseTool('circleSelect');
      else if (key === 'b') chooseTool('brush');
      else if (key === 't') chooseTool('text');
      else if (key === 'p') chooseTool('polygon');
      else if (key === 'a') handleSelectAll();
      else if (key === 'h') toggleSelectedVisibility();
      else if (key === 'f') focusSelected();
      else if (key === 'escape') handleDeselectAll();
      else if (key === 'delete' || key === 'x') deleteSelected();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // --- Part 2: Hierarchy & Collections handlers ---
  const handleParentSelected = () => {
    const { items, active } = selectionRef.current;
    if (!active || items.length < 2) {
      setStatus('Select 2+ objects (Shift+Click); the last selected becomes the parent.');
      return;
    }
    let count = 0;
    items.forEach((child) => {
      if (child === active) return;
      if (setParentKeepWorld(child, active)) count++;
    });
    bumpScene();
    syncSelectionVisuals();
    setStatus(`Parented ${count} object${count === 1 ? '' : 's'} to ${active.name}`);
  };

  const handleUnparentSelected = () => {
    const scene = sceneRef.current;
    if (!scene || selectionRef.current.items.length === 0) return;
    let count = 0;
    selectionRef.current.items.forEach((child) => {
      if (unparentKeepWorld(child, scene)) count++;
    });
    bumpScene();
    syncSelectionVisuals();
    setStatus(`Unparented ${count} object${count === 1 ? '' : 's'} (world transform preserved)`);
  };

  const handleGroupSelected = () => {
    const scene = sceneRef.current;
    const members = selectionRef.current.items;
    if (!scene || members.length === 0) {
      setStatus('Select one or more objects to group.');
      return;
    }
    const groupName = `Group ${objectsRef.current.filter((m) => m.userData.isGroup).length + 1}`;
    const { group } = createGroupForObjects(members, scene, groupName);
    objectsRef.current.push(group);
    setObjectCount(objectsRef.current.length);
    bumpScene();
    applySelection(selectSingle(group), `Grouped ${members.length} object(s) under ${group.name}`);
  };

  const handleUngroupSelected = () => {
    const scene = sceneRef.current;
    const group = selectionRef.current.active;
    if (!scene || !group) return;
    const released = ungroupObjects(group, objectsRef.current, scene);
    if (group.userData.isGroup) {
      scene.remove(group);
      objectsRef.current = objectsRef.current.filter((m) => m !== group);
      group.geometry.dispose();
      (Array.isArray(group.material) ? group.material : [group.material]).forEach((m) => m.dispose());
      setObjectCount(objectsRef.current.length);
      applySelection({ items: released, active: released[released.length - 1] ?? null }, `Ungrouped ${released.length} object(s)`);
    } else {
      bumpScene();
      setStatus(`Released ${released.length} child object(s) from ${group.name}`);
    }
  };

  const handleReorderObject = (mesh: THREE.Mesh, direction: -1 | 1) => {
    objectsRef.current = reorderObjectInList(objectsRef.current, mesh, direction);
    bumpScene();
    setStatus(`Reordered ${mesh.name}`);
  };

  const handleCreateCollection = () => {
    const col = createCollection();
    setCollections((prev) => [...prev, col]);
    setActiveCollectionId(col.id);
    setStatus(`Created collection "${col.name}"`);
  };

  const handleAssignToCollection = (colId: string) => {
    const ids = selectionRef.current.items.map((m) => m.uuid);
    if (ids.length === 0) { setStatus('Select object(s) to assign to the collection.'); return; }
    setCollections((prev) => addMembersToCollection(prev, colId, ids));
    setStatus(`Assigned ${ids.length} object(s) to collection`);
  };

  const handleToggleCollectionVisibility = (colId: string) => {
    setCollections((prev) => prev.map((col) => {
      if (col.id !== colId) return col;
      const nextVis = !col.visible;
      const idSet = new Set(col.memberIds);
      objectsRef.current.forEach((m) => { if (idSet.has(m.uuid)) m.visible = nextVis; });
      syncSelectionVisuals();
      bumpScene();
      return { ...col, visible: nextVis };
    }));
  };

  const handleToggleCollectionLock = (colId: string) => {
    setCollections((prev) => prev.map((col) => {
      if (col.id !== colId) return col;
      const nextLock = !col.locked;
      const idSet = new Set(col.memberIds);
      objectsRef.current.forEach((m) => { if (idSet.has(m.uuid)) m.userData.locked = nextLock; });
      syncInspectorFromActive(selectionRef.current.active);
      bumpScene();
      return { ...col, locked: nextLock };
    }));
  };

  const handleDeleteCollection = (colId: string) => {
    setCollections((prev) => prev.filter((c) => c.id !== colId));
    if (activeCollectionId === colId) setActiveCollectionId(null);
    setStatus('Collection removed (objects kept in scene)');
  };

  // --- Part 2: Boolean & Combine handlers ---
  const runBooleanOp = (mode: BooleanMode) => {
    const scene = sceneRef.current;
    if (!scene) return;
    const sources = selectionRef.current.items.length >= 2
      ? selectionRef.current.items
      : objectsRef.current.filter((m) => !m.userData.isText && !m.userData.isGroup);
    try {
      const { mesh: resultMesh, label } = performBooleanOperation(sources, mode);
      scene.add(resultMesh);
      const sourceSet = new Set(sources);
      sources.forEach((m) => {
        reassignChildrenBeforeDelete(m, objectsRef.current, scene);
        scene.remove(m);
      });
      objectsRef.current = objectsRef.current.filter((m) => !sourceSet.has(m)).concat(resultMesh);
      historyRef.current.push(
        new BatchCommand(label, [
          new DeleteObjectsCommand(`Remove ${label} inputs`, sources, addMeshesToScene, removeMeshesFromScene),
          new CreateObjectsCommand(`Add ${label}`, [resultMesh], addMeshesToScene, removeMeshesFromScene, true),
        ]),
      );
      setObjectCount(objectsRef.current.length);
      setMeshTabAvailable(true);
      bumpScene();
      applySelection(selectSingle(resultMesh), `${label} completed (${sources.length} inputs)`);
    } catch (err) {
      setStatus(`Boolean ${mode} failed: ${err instanceof Error ? err.message : 'invalid geometry'}`);
    }
  };

  const handleJoinSelected = () => {
    const scene = sceneRef.current;
    const sources = selectionRef.current.items;
    if (!scene) return;
    try {
      const joined = joinObjects(sources);
      scene.add(joined);
      const sourceSet = new Set(sources);
      sources.forEach((m) => {
        reassignChildrenBeforeDelete(m, objectsRef.current, scene);
        scene.remove(m);
      });
      objectsRef.current = objectsRef.current.filter((m) => !sourceSet.has(m)).concat(joined);
      historyRef.current.push(
        new BatchCommand(`Join ${sources.length} objects`, [
          new DeleteObjectsCommand('Remove joined inputs', sources, addMeshesToScene, removeMeshesFromScene),
          new CreateObjectsCommand('Add joined mesh', [joined], addMeshesToScene, removeMeshesFromScene, true),
        ]),
      );
      setObjectCount(objectsRef.current.length);
      bumpScene();
      applySelection(selectSingle(joined), `Joined ${sources.length} objects into ${joined.name}`);
    } catch (err) {
      setStatus(`Join failed: ${err instanceof Error ? err.message : 'unsupported geometry'}`);
    }
  };

  const handleSeparateSelected = () => {
    const scene = sceneRef.current;
    const source = selectionRef.current.active;
    if (!scene || !source) return;
    try {
      const parts = separateLooseParts(source);
      parts.forEach((p) => scene.add(p));
      scene.remove(source);
      objectsRef.current = objectsRef.current.filter((m) => m !== source).concat(parts);
      historyRef.current.push(
        new BatchCommand(`Separate ${source.name}`, [
          new DeleteObjectsCommand(`Remove ${source.name}`, [source], addMeshesToScene, removeMeshesFromScene),
          new CreateObjectsCommand(`Add ${parts.length} parts`, parts, addMeshesToScene, removeMeshesFromScene, true),
        ]),
      );
      setObjectCount(objectsRef.current.length);
      bumpScene();
      applySelection({ items: parts, active: parts[parts.length - 1] ?? null }, `Separated into ${parts.length} loose parts`);
    } catch (err) {
      setStatus(`Separate failed: ${err instanceof Error ? err.message : 'no loose parts'}`);
    }
  };

  const handleMergeByDistance = () => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked || mesh.userData.isText || mesh.userData.isGroup) {
      setStatus('Select an unlocked solid mesh for Merge by Distance.');
      return;
    }
    const prevTransform = captureTransform(mesh);
    const { previousGeometry, beforeCount, afterCount, removedCount } = mergeVerticesByDistance(mesh, mergeThreshold);
    historyRef.current.push(
      new ApplyTransformCommand(`Merge by Distance (${mesh.name})`, mesh, previousGeometry, prevTransform, () => {
        syncInspectorFromActive(selectionRef.current.active);
        syncSelectionVisuals();
      }),
    );
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
    setStatus(`Merged by distance (${mergeThreshold}): ${beforeCount} → ${afterCount} vertices (${removedCount} removed)`);
  };

  // --- Part 2: Alignment & Distribution handlers ---
  const handleAlign = (axis: Axis, mode: AlignMode) => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked);
    if (targets.length === 0) return;
    const beforeMap = targets.map((m) => ({ m, before: captureTransform(m) }));
    alignObjects(targets, axis, mode, alignToActive && targets.length > 1 ? selectionRef.current.active : null);
    const entries = beforeMap
      .map(({ m, before }) => ({ object: m, before, after: captureTransform(m) }))
      .filter((e) => !transformsEqual(e.before, e.after));
    if (entries.length > 0) {
      historyRef.current.push(new TransformCommand(`Align ${axis.toUpperCase()} (${mode})`, entries, () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Aligned ${targets.length} object(s) ${mode} on ${axis.toUpperCase()}`);
  };

  const handleCenterObjects = (axes: { x?: boolean; y?: boolean; z?: boolean }) => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked);
    if (targets.length === 0) return;
    const beforeMap = targets.map((m) => ({ m, before: captureTransform(m) }));
    centerObjects(targets, axes, new THREE.Vector3(0, 0, 0));
    const entries = beforeMap
      .map(({ m, before }) => ({ object: m, before, after: captureTransform(m) }))
      .filter((e) => !transformsEqual(e.before, e.after));
    if (entries.length > 0) {
      historyRef.current.push(new TransformCommand('Center Objects', entries, () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Centered ${targets.length} object(s)`);
  };

  const handleDistribute = (axis: Axis, mode: 'centers' | 'equalSpacing') => {
    const targets = selectionRef.current.items.filter((m) => !m.userData.locked);
    if (targets.length < 3) {
      setStatus('Select at least 3 unlocked objects to distribute.');
      return;
    }
    const beforeMap = targets.map((m) => ({ m, before: captureTransform(m) }));
    distributeObjects(targets, axis, mode);
    const entries = beforeMap
      .map(({ m, before }) => ({ object: m, before, after: captureTransform(m) }))
      .filter((e) => !transformsEqual(e.before, e.after));
    if (entries.length > 0) {
      historyRef.current.push(new TransformCommand(`Distribute ${axis.toUpperCase()}`, entries, () => { syncInspectorFromActive(selectionRef.current.active); syncSelectionVisuals(); }));
    }
    syncInspectorFromActive(selectionRef.current.active);
    syncSelectionVisuals();
    setStatus(`Distributed ${targets.length} objects (${mode === 'equalSpacing' ? 'equal spacing' : 'centers'}) on ${axis.toUpperCase()}`);
  };

  // --- Part 2: Origin & Custom Pivot handlers ---
  const handleSetOrigin = (kind: 'geometry' | 'mass' | 'cursor') => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.locked || mesh.userData.isText || mesh.userData.isGroup) {
      setStatus('Select an unlocked solid mesh to change its origin.');
      return;
    }
    const result =
      kind === 'geometry'
        ? setOriginToGeometry(mesh)
        : kind === 'mass'
          ? setOriginToCenterOfMass(mesh)
          : setOriginToCursor(mesh, cursor3DRef.current);
    historyRef.current.push(
      new ApplyTransformCommand(`Origin to ${kind}`, mesh, result.previousGeometry, result.previousTransform, () => {
        syncInspectorFromActive(selectionRef.current.active);
        syncSelectionVisuals();
      }),
    );
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
    setStatus(`Origin moved to ${kind} without shifting visible mesh`);
  };

  const handleSetCustomPivotFromCursor = () => {
    customPivotRef.current.copy(cursor3DRef.current);
    setCustomPivotText(`${customPivotRef.current.x.toFixed(2)}, ${customPivotRef.current.y.toFixed(2)}, ${customPivotRef.current.z.toFixed(2)}`);
    setPivotMode('custom');
    syncGizmoRef.current();
    setStatus('Custom Pivot set from 3D Cursor');
  };

  const handleApplyCustomPivotText = () => {
    const parts = customPivotText.split(',').map((s) => Number(s.trim()));
    if (parts.length === 3 && parts.every(Number.isFinite)) {
      customPivotRef.current.set(parts[0], parts[1], parts[2]);
      setPivotMode('custom');
      syncGizmoRef.current();
      setStatus(`Custom Pivot set to (${parts[0].toFixed(2)}, ${parts[1].toFixed(2)}, ${parts[2].toFixed(2)})`);
    } else {
      setCustomPivotText(`${customPivotRef.current.x.toFixed(2)}, ${customPivotRef.current.y.toFixed(2)}, ${customPivotRef.current.z.toFixed(2)}`);
    }
  };

  // --- Part 2: Modifier Stack handlers ---
  const handleAddModifier = () => {
    const mesh = selectionRef.current.active;
    if (!mesh || mesh.userData.isText || mesh.userData.isGroup) {
      setStatus('Select a solid mesh to add a modifier.');
      return;
    }
    const mod = addModifier(mesh, newModifierType);
    syncPanelMetadata(mesh);
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
    setStatus(`Added ${mod.name} modifier (non-destructive)`);
  };

  const handleRemoveModifier = (id: string) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    removeModifier(mesh, id);
    syncPanelMetadata(mesh);
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
    setStatus('Modifier removed; source geometry restored');
  };

  const handleToggleModifier = (id: string) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    toggleModifier(mesh, id);
    syncPanelMetadata(mesh);
    syncSelectionVisuals();
  };

  const handleMoveModifier = (id: string, dir: -1 | 1) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    moveModifier(mesh, id, dir);
    syncPanelMetadata(mesh);
    syncSelectionVisuals();
  };

  const handleUpdateModifierParams = (id: string, patch: Record<string, number | boolean>) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    updateModifierParams(mesh, id, patch);
    syncPanelMetadata(mesh);
    syncSelectionVisuals();
  };

  const handleApplyModifier = (id: string) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    applyModifier(mesh, id);
    syncPanelMetadata(mesh);
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
    setStatus('Modifier applied to base geometry');
  };

  // --- Part 2: Constraints handlers ---
  const handleAddConstraint = () => {
    const mesh = selectionRef.current.active;
    if (!mesh) { setStatus('Select an object to add a constraint.'); return; }
    const cst = addConstraint(mesh, newConstraintType);
    syncPanelMetadata(mesh);
    setStatus(`Added ${cst.name} constraint`);
  };

  const handleRemoveConstraint = (id: string) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    removeConstraint(mesh, id);
    syncPanelMetadata(mesh);
    setStatus('Constraint removed');
  };

  const handleToggleConstraint = (id: string) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    toggleConstraint(mesh, id);
    syncPanelMetadata(mesh);
  };

  const handleUpdateConstraint = (id: string, patch: Partial<ObjectConstraint>) => {
    const mesh = selectionRef.current.active;
    if (!mesh) return;
    updateConstraint(mesh, id, patch);
    evaluateConstraints(objectsRef.current);
    syncPanelMetadata(mesh);
    syncInspectorFromActive(mesh);
    syncSelectionVisuals();
  };

  const saveSceneFile = () => {
    const records = objectsRef.current.map(mesh => {
      const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const canvas = (mesh.userData.textCanvas ?? mesh.userData.paintCanvas) as HTMLCanvasElement | undefined;
      const materialColor = 'color' in material
        ? '#' + (material as THREE.Material & { color: THREE.Color }).color.getHexString()
        : '#ffffff';
      return {
        name: mesh.name,
        geometry: mesh.geometry.toJSON(),
        transform: {
          position: mesh.position.toArray(),
          quaternion: mesh.quaternion.toArray(),
          scale: mesh.scale.toArray(),
        },
        material: {
          color: materialColor,
          roughness: (material as THREE.MeshStandardMaterial).roughness ?? 0.5,
          metalness: (material as THREE.MeshStandardMaterial).metalness ?? 0,
          opacity: material.opacity,
          transparent: material.transparent,
          side: material.side,
        },
        isText: Boolean(mesh.userData.isText),
        textValue: mesh.userData.textValue ?? null,
        canvasDataUrl: canvas?.toDataURL() ?? null,
        locked: Boolean(mesh.userData.locked),
      };
    });
    const payload = { format: 'blender-web-scene', version: 1, objects: records };
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'blender-web-scene.bws.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    setStatus('Scene saved as a Blender Web project file');
  };

  const loadSceneFile = async (file: File) => {
    if (file.size > 25 * 1024 * 1024) { setStatus('Project file is too large (25 MB maximum).'); return; }
    try {
      const parsed = JSON.parse(await file.text()) as { format?: string; version?: number; objects?: Array<Record<string, unknown>> };
      if (parsed.format !== 'blender-web-scene' || parsed.version !== 1 || !Array.isArray(parsed.objects) || parsed.objects.length > 200) {
        throw new Error('Unsupported or invalid Blender Web project file.');
      }
      const geometryLoader = new THREE.BufferGeometryLoader();
      const scene = sceneRef.current;
      if (!scene) return;
      const restored: THREE.Mesh[] = [];
      for (const record of parsed.objects) {
        if (!record.geometry || typeof record.name !== 'string' || !record.transform || !record.material) {
          throw new Error('Project contains an invalid object record.');
        }
        const geometry = geometryLoader.parse(record.geometry as Record<string, unknown>);
        const transform = record.transform as { position: number[]; quaternion: number[]; scale: number[] };
        const materialData = record.material as { color?: string; roughness?: number; metalness?: number; opacity?: number; transparent?: boolean; side?: THREE.Side };
        const isText = Boolean(record.isText);
        const material = isText
          ? new THREE.MeshBasicMaterial({ color: materialData.color ?? '#ffffff', transparent: true, side: THREE.DoubleSide, depthWrite: false })
          : new THREE.MeshStandardMaterial({
              color: materialData.color ?? '#ffffff',
              roughness: materialData.roughness ?? 0.5,
              metalness: materialData.metalness ?? 0,
              opacity: materialData.opacity ?? 1,
              transparent: materialData.transparent ?? false,
              side: materialData.side ?? THREE.FrontSide,
            });
        let restoredCanvas: HTMLCanvasElement | undefined;
        if (typeof record.canvasDataUrl === 'string') {
          const image = new Image();
          image.src = record.canvasDataUrl;
          await image.decode();
          restoredCanvas = document.createElement('canvas');
          restoredCanvas.width = image.width;
          restoredCanvas.height = image.height;
          restoredCanvas.getContext('2d')?.drawImage(image, 0, 0);
          const texture = new THREE.CanvasTexture(restoredCanvas);
          texture.colorSpace = THREE.SRGBColorSpace;
          if (material instanceof THREE.MeshBasicMaterial || material instanceof THREE.MeshStandardMaterial) material.map = texture;
          material.needsUpdate = true;
        }
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = record.name;
        mesh.position.fromArray(transform.position);
        mesh.quaternion.fromArray(transform.quaternion);
        mesh.scale.fromArray(transform.scale);
        mesh.userData.isText = isText;
        mesh.userData.textValue = record.textValue;
        mesh.userData.locked = Boolean(record.locked);
        if (restoredCanvas) {
          if (isText) {
            mesh.userData.textCanvas = restoredCanvas;
            mesh.userData.textTexture = (material as THREE.MeshBasicMaterial).map;
          } else {
            mesh.userData.paintCanvas = restoredCanvas;
            mesh.userData.paintTexture = (material as THREE.MeshStandardMaterial).map;
          }
        }
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        restored.push(mesh);
      }
      objectsRef.current.forEach(mesh => {
        scene.remove(mesh);
        mesh.geometry.dispose();
        (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => material.dispose());
      });
      restored.forEach(mesh => scene.add(mesh));
      objectsRef.current = restored;
      selectedRef.current = null;
      setSelectedName('Nothing selected');
      setIsTextSelected(false);
      setObjectCount(restored.length);
      setMeshTabAvailable(false);
      setShowMeshTab(false);
      setMeshParts([]);
      setStatus('Loaded ' + restored.length + ' objects from project file');
    } catch (error) {
      setStatus('Could not load project: ' + (error instanceof Error ? error.message : 'invalid file'));
    }
  };


  return (
    <main className="editor-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">◈</span><span>BLENDER<span className="brand-light">WEB</span></span><small>3D CREATOR</small></div>
        <div className="workspace-mode">SCENE EDITOR <span>·</span> OBJECT MODE</div>
        <div className="top-actions">
          <span className="save-state"><i /> Scene ready</span>
          <button className="top-button" disabled={!historyStatus.canUndo} title={historyStatus.undoLabel ? `Undo: ${historyStatus.undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)'} onClick={handleUndo}>↶ Undo</button>
          <button className="top-button" disabled={!historyStatus.canRedo} title={historyStatus.redoLabel ? `Redo: ${historyStatus.redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)'} onClick={handleRedo}>↷ Redo</button>
          <button className="top-button" onClick={saveSceneFile}>Save Scene</button>
          <button className="top-button clear-screen-button" onClick={clearScreen} disabled={!objectCount} title="Remove unlocked scene objects. Undo restores them.">Clear Screen</button>
          <button className="top-button" onClick={resetSelectedPart} disabled={!selectionRef.current.active || Boolean(selectionRef.current.active?.userData.locked)} title="Restore the active model part to its first-selected state">Reset Part</button>
          <button className="top-button" onClick={() => sceneFileInputRef.current?.click()}>Open Scene</button>
          <button className="top-button" onClick={() => mergeObjects()}>Boolean Union</button>
          {meshTabAvailable && <button className={showMeshTab?'top-button mesh-tab-active':'top-button'} onClick={()=>setShowMeshTab(v=>!v)}>Mesh</button>}
          <button className="top-button primary-action" onClick={exportGLB}>Export .glb</button>
          <button className="top-button" onClick={focusSelected}>Frame selected</button>
          <button className="top-button" onClick={resetView}>Frame stage</button>
        </div>
      </header>

      <section className="workspace">
        <aside className="left-panel">
          <div className="panel-heading">TOOLS <span>01</span></div>
          <button className={'tool-button ' + (tool === 'select' ? 'active' : '')} onClick={() => chooseTool('select')}><b>↖</b><span>Select</span><kbd>Q</kbd></button>
          <button className={'tool-button ' + (tool === 'move' ? 'active' : '')} onClick={() => chooseTool('move')}><b>✛</b><span>Move</span><kbd>G</kbd></button>
          <button className={'tool-button ' + (tool === 'rotate' ? 'active' : '')} onClick={() => chooseTool('rotate')}><b>↻</b><span>Rotate</span><kbd>R</kbd></button>
          <button className={'tool-button ' + (tool === 'scale' ? 'active' : '')} onClick={() => chooseTool('scale')}><b>⤢</b><span>Scale</span><kbd>S</kbd></button>
          <button className={'tool-button ' + (tool === 'boxSelect' ? 'active' : '')} onClick={() => chooseTool('boxSelect')}><b>▢</b><span>Box select</span><kbd>W</kbd></button>
          <button className={'tool-button ' + (tool === 'circleSelect' ? 'active' : '')} onClick={() => chooseTool('circleSelect')}><b>◯</b><span>Circle select</span><kbd>C</kbd></button>
          {tool === 'circleSelect' && (
            <div className="polygon-builder">
              <span>Circle radius: {circleRadius}px · Shift+drag deselects</span>
              <input className="range-control" type="range" min="18" max="160" step="2" value={circleRadius} onChange={(e) => setCircleRadius(Number(e.target.value))} />
            </div>
          )}
          <div className="panel-divider" />
          <div className="panel-heading">CREATE <span>02</span></div>
          <button className={'tool-button ' + (tool === 'add' ? 'active' : '')} onClick={() => chooseTool('add')}><b>＋</b><span>Place shape</span><kbd>A</kbd></button>
          <button className={'tool-button ' + (tool === 'brush' ? 'active' : '')} onClick={() => chooseTool('brush')}><b>✎</b><span>Paint brush</span><kbd>B</kbd></button>
          <button className={'tool-button ' + (tool === 'text' ? 'active' : '')} onClick={() => chooseTool('text')}><b>T</b><span>Text tool</span><kbd>T</kbd></button>
          <button className={'tool-button '+(tool==='polygon'?'active':'')} onClick={()=>chooseTool('polygon')}><b>⬠</b><span>Polygon object</span><kbd>P</kbd></button>
          {tool==='polygon' && <div className="polygon-builder"><span>{polygonPointCount} points placed · minimum 3</span><button className="model-action" disabled={polygonPointCount<3} onClick={finishPolygon}>Finish Polygon</button><button className="paint-mode" onClick={()=>{polygonPointsRef.current=[];setPolygonPointCount(0);chooseTool('select');}}>Cancel polygon</button></div>}
          <div className="panel-divider" />
          <div className="panel-heading">TEXT STUDIO</div><textarea className="text-input" value={textValue} onChange={e=>{setTextValue(e.target.value);textValueRef.current=e.target.value;if(selectedRef.current?.userData.isText){selectedRef.current.userData.textValue=e.target.value;updateTextStyle({});}}} aria-label="Text content"/><label className="control-label">Font family<select value={textStyle.fontFamily} onChange={e=>updateTextStyle({fontFamily:e.target.value})}><option>Arial</option><option>Georgia</option><option>Verdana</option><option>Courier New</option><option>Impact</option><option>Times New Roman</option></select></label><label className="control-label">Font size<input type="range" min="24" max="160" value={textStyle.fontSize} onChange={e=>updateTextStyle({fontSize:Number(e.target.value)})}/></label><div className="text-style-row"><button className="paint-mode" onClick={()=>updateTextStyle({bold:!textStyle.bold})}>B</button><button className="paint-mode" onClick={()=>updateTextStyle({italic:!textStyle.italic})}><i>I</i></button><button className="paint-mode" onClick={()=>updateTextStyle({underline:!textStyle.underline})}><u>U</u></button></div><label className="control-label">Text color<input type="color" value={textStyle.color} onChange={e=>updateTextStyle({color:e.target.value})}/></label><label className="control-label">Text opacity<input type="range" min="0.05" max="1" step="0.05" value={textStyle.opacity} onChange={e=>updateTextStyle({opacity:Number(e.target.value)})}/></label><button className="model-action" onClick={()=>{applyTextRef.current=true;setApplyTextMode(true);chooseTool('select');setStatus('Click a target mesh to apply text');}}>Apply on Object</button>
          <div className="panel-divider" />
          <div className="shape-section-head"><button className="panel-heading shape-section-toggle" aria-expanded={showShapePalette} onClick={()=>setShowShapePalette(value=>!value)}>SHAPE LIBRARY <span>22 {showShapePalette?'⌃':'⌄'}</span></button></div>
          {showShapePalette && <div className="shape-palette">
            <div className="shape-category-tabs"><button className={shapeCategory==='2d'?'selected':''} onClick={()=>setShapeCategory('2d')}>2D Shapes <small>12</small></button><button className={shapeCategory==='3d'?'selected':''} onClick={()=>setShapeCategory('3d')}>3D Shapes <small>10</small></button></div>
            <div className="shape-grid">{(shapeCategory==='2d'?SHAPES_2D:SHAPES_3D).map((item) => <button key={item.id} title={item.label} className={'shape-button ' + (shape === item.id ? 'chosen' : '')} onClick={() => { setShape(item.id); shapeRef.current = item.id; chooseTool('add'); }}><strong>{item.icon}</strong><span>{item.label}</span></button>)}</div>
          </div>}
          <div className="panel-divider" />
          <div className="panel-heading">PAINT & DRAW <span>03</span></div>
          <div className="paint-tool-row"><button className={!eraser ? 'paint-mode active' : 'paint-mode'} onClick={() => { setEraser(false); eraserRef.current = false; chooseTool('brush'); }}>✎ Brush</button><button className={eraser ? 'paint-mode active' : 'paint-mode'} onClick={() => { setEraser(true); eraserRef.current = true; chooseTool('brush'); }}>⌫ Eraser</button></div>
          <label className="control-label">Size <strong>{brushSize}px</strong></label>
          <input className="range-control" type="range" min="2" max="64" value={brushSize} onChange={(e) => { const v = Number(e.target.value); setBrushSize(v); brushSizeRef.current = v; }} />
          <label className="control-label">Opacity <strong>{Math.round(brushOpacity * 100)}%</strong></label>
          <input className="range-control" type="range" min="0.05" max="1" step="0.05" value={brushOpacity} onChange={e => { const v = Number(e.target.value); setBrushOpacity(v); brushOpacityRef.current = v; }} />
          <label className="control-label">Hardness <strong>{Math.round(brushHardness * 100)}%</strong></label>
          <input className="range-control" type="range" min="0.05" max="1" step="0.05" value={brushHardness} onChange={e => { const v = Number(e.target.value); setBrushHardness(v); brushHardnessRef.current = v; }} />
          <div className="brush-preview"><span style={{ width: brushSize, height: brushSize, background: color, opacity: brushOpacity, filter: 'blur(' + ((1 - brushHardness) * 5) + 'px)' }} /></div>
          <p className="panel-hint">Brush paints the active color. Eraser paints back the object's base material color.</p>
        </aside>

        <section className="stage-area">
          <div className="stage-toolbar">
            <div>
              <span className="stage-dot" /> <b>3D STAGE</b>
              <span className="stage-sub">{cameraView === 'perspective' ? 'Perspective' : cameraView[0].toUpperCase() + cameraView.slice(1) + ' view'}</span>
            </div>
            <div className="stage-controls">
              <div className="axis-lock-group" title="Axis constraints for transform gizmos">
                {(['x', 'y', 'z'] as Axis[]).map((ax) => (
                  <button
                    key={ax}
                    className={`axis-lock-btn axis-lock-${ax} ${axisLock[ax] ? 'unlocked' : 'locked'}`}
                    onClick={() => setAxisLock((prev) => toggleAxisLock(prev, ax))}
                    title={axisLock[ax] ? `${ax.toUpperCase()} axis enabled (click to lock)` : `${ax.toUpperCase()} axis locked (click to enable)`}
                  >
                    {ax.toUpperCase()}
                  </button>
                ))}
              </div>
              <span className="stage-divider" />
              <select
                className="stage-select"
                aria-label="Pivot mode"
                value={pivotMode}
                onChange={(e) => { setPivotMode(e.target.value as PivotMode); setStatus(`Pivot mode: ${e.target.value}`); }}
                title="Transform Pivot Point"
              >
                <option value="median">Pivot: Median</option>
                <option value="individual">Pivot: Individual</option>
                <option value="cursor">Pivot: 3D Cursor</option>
                <option value="custom">Pivot: Custom</option>
              </select>
              <button
                className={snapSettings.enabled ? 'control-active snap-active' : ''}
                onClick={() => setSnapSettings((s) => ({ ...s, enabled: !s.enabled }))}
                title="Toggle Snapping"
              >
                🧲 Snap
              </button>
              <button
                className={showSnapPanel ? 'control-active' : ''}
                onClick={() => setShowSnapPanel((v) => !v)}
                title="Snap Settings"
              >
                ⚙
              </button>
              <button onClick={resetCursor3D} title="Reset 3D Cursor to origin (Shift+Right-Click places cursor)">
                ⊕
              </button>
              <span className="stage-divider" />
              <button className={cameraView === 'perspective' ? 'control-active' : ''} onClick={() => setCameraPreset('perspective')}>Persp</button>
              <button className={cameraView === 'top' ? 'control-active' : ''} onClick={() => setCameraPreset('top')}>Top</button>
              <button className={cameraView === 'front' ? 'control-active' : ''} onClick={() => setCameraPreset('front')}>Front</button>
              <button className={cameraView === 'right' ? 'control-active' : ''} onClick={() => setCameraPreset('right')}>Right</button>
              <button onClick={() => setShowGrid((v) => !v)} className={showGrid ? 'control-active' : ''}>▦ Grid</button>
              <button onClick={() => zoomViewport(0.82)} title="Zoom in">＋ Zoom</button>
              <button onClick={() => zoomViewport(1.22)} title="Zoom out">− Zoom</button>
              <label className="mesh-toggle"><input type="checkbox" checked={showMesh} onChange={e=>setShowMesh(e.target.checked)}/> View Mesh</label>
              <button onClick={resetView}>⌖ Focus</button>
            </div>
          </div>
          <div className="viewport-wrap" ref={hostRef} style={{ backgroundImage: showGrid ? undefined : 'none' }}><input ref={sceneFileInputRef} type="file" accept=".json,application/json" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void loadSceneFile(file); event.target.value = ''; }} />
            <input ref={referenceImageInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 15 * 1024 * 1024) { setStatus('Reference image must be 15 MB or smaller'); event.target.value = ''; return; } const reader = new FileReader(); reader.onload = () => { if (typeof reader.result === 'string') { const dataUrl = reader.result; setReferenceImage({ name: file.name, dataUrl }); setReferenceApplyDismissed(false); setReferenceAnalysis(null); referenceAnalysisRef.current = null; setReferenceMatch(null); setSurfaceRig(null); setRigFitResult(null); setStatus('Reference image added. Building default rig and mesh plan…'); void analyzeReferenceImage(dataUrl).then(analysis => { setReferenceAnalysis(analysis); referenceAnalysisRef.current = analysis; setStatus('Default reference rig and mesh plan prepared. Select a target surface to match it.'); }).catch(error => { setReferenceAnalysis(null); setStatus(error instanceof Error ? error.message : 'Reference image analysis failed'); }); } }; reader.onerror = () => setStatus('Could not read reference image'); reader.readAsDataURL(file); event.target.value = ''; }} />
            <div className="reference-image-widget" onPointerDown={event => event.stopPropagation()}>
              <button className="reference-image-add" onClick={() => referenceImageInputRef.current?.click()}><span className="reference-image-plus">＋</span><span>Add reference image</span></button>
              {referenceImage && <div className="reference-image-preview"><img src={referenceImage.dataUrl} alt="Reference preview"/><span title={referenceImage.name}>{referenceImage.name}</span><button onClick={() => { setReferenceImage(null); setReferenceApplyDismissed(false); setReferenceAnalysis(null); referenceAnalysisRef.current = null; setReferenceMatch(null); setSurfaceRig(null); setRigFitResult(null); setStatus('Reference image removed'); }}>×</button></div>}
            </div>
            {showSnapPanel && (
              <div className="snap-popover" onPointerDown={(e) => e.stopPropagation()}>
                <div className="snap-popover-head">
                  <strong>SNAPPING & CONSTRAINTS</strong>
                  <button onClick={() => setShowSnapPanel(false)}>✕</button>
                </div>
                <label className="snap-row">
                  <span><input type="checkbox" checked={snapSettings.gridSnap} onChange={(e) => setSnapSettings((s) => ({ ...s, gridSnap: e.target.checked }))} /> Grid snap</span>
                  <input type="number" min="0.05" max="10" step="0.05" value={snapSettings.gridSize} onChange={(e) => setSnapSettings((s) => ({ ...s, gridSize: Math.max(0.05, Number(e.target.value) || 0.5) }))} />
                </label>
                <label className="snap-row">
                  <span><input type="checkbox" checked={snapSettings.angleSnap} onChange={(e) => setSnapSettings((s) => ({ ...s, angleSnap: e.target.checked }))} /> Angle snap (°)</span>
                  <input type="number" min="1" max="180" step="1" value={snapSettings.angleStepDeg} onChange={(e) => setSnapSettings((s) => ({ ...s, angleStepDeg: Math.max(1, Number(e.target.value) || 15) }))} />
                </label>
                <label className="snap-row">
                  <span><input type="checkbox" checked={snapSettings.incrementSnap} onChange={(e) => setSnapSettings((s) => ({ ...s, incrementSnap: e.target.checked }))} /> Increment snap</span>
                  <input type="number" min="0.01" max="5" step="0.05" value={snapSettings.moveIncrement} onChange={(e) => setSnapSettings((s) => ({ ...s, moveIncrement: Math.max(0.01, Number(e.target.value) || 0.25) }))} />
                </label>
                <label className="snap-row">
                  <span>Scale step</span>
                  <input type="number" min="0.01" max="2" step="0.05" value={snapSettings.scaleIncrement} onChange={(e) => setSnapSettings((s) => ({ ...s, scaleIncrement: Math.max(0.01, Number(e.target.value) || 0.1) }))} />
                </label>
                <div className="snap-hint">Shift + Right-Click places the 3D Cursor on the stage.</div>
              </div>
            )}
            {boxSelectRect && (
              <div
                className="box-select-rect"
                style={{
                  left: Math.min(boxSelectRect.x1, boxSelectRect.x2),
                  top: Math.min(boxSelectRect.y1, boxSelectRect.y2),
                  width: Math.abs(boxSelectRect.x2 - boxSelectRect.x1),
                  height: Math.abs(boxSelectRect.y2 - boxSelectRect.y1),
                }}
              />
            )}
            {tool === 'circleSelect' && circleReticle && (
              <div
                className="circle-select-reticle"
                style={{
                  left: circleReticle.x - circleRadius,
                  top: circleReticle.y - circleRadius,
                  width: circleRadius * 2,
                  height: circleRadius * 2,
                }}
              />
            )}
            {!showGrid && <div className="grid-off" />}
            {tool === 'add' && <div className="viewport-tip">＋ Click the stage to place a {shape}</div>}
            {tool === 'boxSelect' && <div className="viewport-tip">▢ Drag box to select objects · Shift+drag adds</div>}
            {tool === 'circleSelect' && <div className="viewport-tip">◯ Drag to circle-select · Shift+drag deselects</div>}
            {tool === 'polygon' && <div className="viewport-tip">⬠ Click to add polygon corners · {polygonPointCount} points · Finish in Object Tools</div>}
            {tool === 'brush' && <div className="viewport-tip">✎ Drag on an object to paint</div>}
            {tool === 'text' && <div className="viewport-tip">T Click the stage to place text</div>}
             {selectedRef.current && <div ref={inspectorElementRef} className="floating-inspector" onPointerDown={event => event.stopPropagation()}>
               <div className="floating-inspector-head">
                 <input
                   className="floating-name-input"
                   aria-label="Object name"
                   value={nameDraft}
                   onChange={(e) => setNameDraft(e.target.value)}
                   onBlur={() => renameSelected(nameDraft)}
                   onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setNameDraft(selectedRef.current?.name ?? ''); e.currentTarget.blur(); } }}
                 />
                 <span className="floating-badge">{selectedIds.length > 1 ? `${selectedIds.length} SEL` : transformState.locked ? 'LOCKED' : 'OBJECT'}</span>
                 <button className="floating-collapse-btn" onClick={() => setInspectorExpanded((v) => !v)} title={inspectorExpanded ? 'Collapse Inspector' : 'Expand Inspector'}>{inspectorExpanded ? '▾' : '▸'}</button>
               </div>
               {lastSurfaceHit?.objectId === selectedRef.current?.uuid && <div className="surface-tracker-card">
                 <div className="surface-tracker-title">LAST CLICKED SURFACE</div>
                 <div><b>{lastSurfaceHit.side.toUpperCase()}</b><span>Face {lastSurfaceHit.faceIndex ?? 'N/A'}</span></div>
                 <small>Local: {lastSurfaceHit.localPosition.map(v => v.toFixed(3)).join(', ')}</small>
                 <small>UV: {lastSurfaceHit.uv ? lastSurfaceHit.uv.map(v => v.toFixed(3)).join(', ') : 'Not available'}</small>
               </div>}
               {referenceImage && referenceAnalysis && <div className="reference-rig-status">
                 <strong>DEFAULT RIG + MESH PLAN READY</strong>
                 <span>{referenceAnalysis.rig.template.replace('-', ' ')} · {referenceAnalysis.rig.scope} scope</span>
                 <span>{referenceAnalysis.width} × {referenceAnalysis.height}px · {referenceAnalysis.rig.nodes.length} detailed reference nodes</span>
                 <small>{referenceAnalysis.warnings[0]}</small>
                 {referenceMatch && <div className="reference-match-result"><b>Surface match: {referenceMatch.matchedSide.toUpperCase()}</b><span>{referenceMatch.decision} · {Math.round(referenceMatch.confidence * 100)}% heuristic confidence</span><small>{referenceMatch.reason}</small></div>}{rigFitResult?.shapeMismatch && <div className="reference-match-result"><b>Shape mismatch detected</b><span>Rig proportions preserved · crop region calculated</span><small>The existing rig proportions are preserved. The calculated crop is used by the reference surface decal.</small><div className="mesh-action-row"><button className="paint-mode" onClick={() => void submitDefaultSystemFeedback(false, { referenceAspectRatio: referenceAnalysis.aspect, rigAspectRatio: rigFitResult.surfaceBounds.width / Math.max(1e-4, rigFitResult.surfaceBounds.height), shapeMismatch: true })}>Not useful · default</button><button className="paint-mode" onClick={() => void submitDefaultSystemFeedback(true, { referenceAspectRatio: referenceAnalysis.aspect, rigAspectRatio: rigFitResult.surfaceBounds.width / Math.max(1e-4, rigFitResult.surfaceBounds.height), shapeMismatch: true })}>Useful</button></div></div>}{surfaceRig && <div className="reference-match-result"><b>Surface Rig: {surfaceRig.nodes.length} nodes</b><span>Face {surfaceRig.sourceFaceIndex ?? 'N/A'} · {surfaceRig.side}</span>{rigFitResult && <><span>Fitted patch: {(rigFitResult.scale.u * 100).toFixed(1)}% × {(rigFitResult.scale.v * 100).toFixed(1)}% of surface</span><small>{rigFitResult.reason}</small></>}</div>}
               </div>}
               {referenceImage && !referenceApplyDismissed && <div className="reference-apply-prompt" onPointerDown={event => event.stopPropagation()}>
                 <strong>Would you like to apply the reference image?</strong>
                 <span>Apply it to the selected model part only. First select the target part and click its surface in the viewport.</span>
                 <div><button type="button" onClick={event => { event.stopPropagation(); applyReferenceImageToSelectedSurface(); }} disabled={!lastSurfaceHit || !selectedRef.current || lastSurfaceHit.objectId !== selectedRef.current.uuid}>Yes, apply</button><button type="button" onClick={event => { event.stopPropagation(); setReferenceApplyDismissed(true); setStatus('Reference image application skipped. The image remains available in the reference panel.'); }}>No, dismiss</button></div>
                 <small>{!lastSurfaceHit || !selectedRef.current || lastSurfaceHit.objectId !== selectedRef.current.uuid ? 'Select an object, then click the exact surface to enable Yes.' : 'Only this selected mesh part is affected. The image is center-cropped without stretching.'}</small>
               </div>}
               {selectedName !== 'Nothing selected' && !isTextSelected && <div className="reference-apply-prompt">
                 <strong>ANATOMICAL RIG GENERATION</strong>
                 <span>Generate a symmetric humanoid skeleton with automatic four-influence skin weights for the selected mesh.</span>
                 <div><button onClick={regenerateAnatomicalRig}>Regenerate anatomical rig</button></div>
                 <small>Best suited to humanoid meshes. This creates a structural humanoid rig, not automatic species recognition or production-quality weight painting.</small>
               </div>}
               <div className="floating-object-actions">
                 <button onClick={duplicateSelected} title="Duplicate (Shift+D)">Duplicate</button>
                 <button onClick={copySelected} title="Copy (Ctrl+C)">Copy</button>
                 <button onClick={pasteClipboard} disabled={clipboardCount === 0} title="Paste (Ctrl+V)">Paste</button>
                 <button onClick={toggleSelectedVisibility} title="Hide / Show (H)">{transformState.visible ? 'Hide' : 'Show'}</button>
                 <button onClick={toggleSelectedLock}>{transformState.locked ? 'Unlock' : 'Lock'}</button>
                 <button className="danger-action" onClick={deleteSelected} title="Delete (X / Del)">Delete</button>
               </div>
               {inspectorExpanded && (
                 <>
                   <div className="floating-inspector-section"><span>LOCATION</span><button onClick={() => resetSelectedTransform({ position: true })} title="Reset Location (Alt+G)">↺</button></div>
                   <div className="floating-inspector-grid">
                     {(['x', 'y', 'z'] as Axis[]).map((ax) => (
                       <label key={`loc-${ax}`} className={`axis-label-${ax}`}>{ax.toUpperCase()}
                         <input type="number" step="0.1" disabled={transformState.locked} value={locDrafts[ax]} onChange={(e) => setLocDrafts((c) => ({ ...c, [ax]: e.target.value }))} onBlur={() => { const v = Number(locDrafts[ax]); if (locDrafts[ax].trim() && Number.isFinite(v)) updateSelectedLocation(ax, v); else setLocDrafts((c) => ({ ...c, [ax]: transformState.loc[ax].toFixed(3) })); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                       </label>
                     ))}
                   </div>
                   <div className="floating-inspector-section"><span>ROTATION (°)</span><button onClick={() => resetSelectedTransform({ rotation: true })} title="Reset Rotation (Alt+R)">↺</button></div>
                   <div className="floating-inspector-grid">
                     {(['x', 'y', 'z'] as Axis[]).map((ax) => (
                       <label key={`rot-${ax}`} className={`axis-label-${ax}`}>{ax.toUpperCase()}
                         <input type="number" step="1" disabled={transformState.locked} value={rotDrafts[ax]} onChange={(e) => setRotDrafts((c) => ({ ...c, [ax]: e.target.value }))} onBlur={() => { const v = Number(rotDrafts[ax]); if (rotDrafts[ax].trim() && Number.isFinite(v)) updateSelectedRotation(ax, v); else setRotDrafts((c) => ({ ...c, [ax]: transformState.rot[ax].toFixed(1) })); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                       </label>
                     ))}
                   </div>
                   <div className="floating-inspector-section">
                     <span>PART SIZE · SCALE</span>
                     <div className="floating-section-tools">
                       <label className="uniform-toggle" title="Toggle uniform scaling"><input type="checkbox" checked={uniformScale} onChange={(e) => setUniformScale(e.target.checked)} /> Uniform</label>
                       <button onClick={() => resetSelectedTransform({ scale: true })} title="Reset Scale (Alt+S)">↺</button>
                     </div>
                   </div>
                   <div className="floating-inspector-grid">
                     {(['x', 'y', 'z'] as Axis[]).map((ax) => (
                       <label key={`scl-${ax}`} className={`axis-label-${ax}`}>{ax.toUpperCase()}
                         <input type="number" step="0.05" disabled={transformState.locked} value={scaleDrafts[ax]} onChange={(e) => setScaleDrafts((c) => ({ ...c, [ax]: e.target.value }))} onBlur={() => { const v = Number(scaleDrafts[ax]); if (scaleDrafts[ax].trim() && Number.isFinite(v) && Math.abs(v) >= 0.001) updateSelectedScale(ax, v); else setScaleDrafts((c) => ({ ...c, [ax]: transformState.scale[ax].toFixed(3) })); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
                       </label>
                     ))}
                   </div>
                   <div className="floating-inspector-section"><span>PART SIZE · DIMENSIONS</span><button disabled={transformState.locked} onClick={resetSelectedSize} title="Restore original dimensions without changing mesh shape">Reset Size</button></div>
                   <div className="part-size-sliders">
                     <label>X · Length <b>{inspector.length.toFixed(3)}</b><input type="range" min="0.05" max="10" step="0.01" disabled={transformState.locked} value={Math.min(10, Math.max(0.05, inspector.length))} onPointerDown={beginSizeDrag} onPointerUp={finishSizeDrag} onPointerCancel={finishSizeDrag} onChange={event => updateSelectedDimension('x', Number(event.target.value), !sizeDragRef.current)} /></label>
                     <label>Z · Breadth <b>{inspector.breadth.toFixed(3)}</b><input type="range" min="0.05" max="10" step="0.01" disabled={transformState.locked} value={Math.min(10, Math.max(0.05, inspector.breadth))} onPointerDown={beginSizeDrag} onPointerUp={finishSizeDrag} onPointerCancel={finishSizeDrag} onChange={event => updateSelectedDimension('z', Number(event.target.value), !sizeDragRef.current)} /></label>
                     <label>Y · Height <b>{inspector.height.toFixed(3)}</b><input type="range" min="0.05" max="10" step="0.01" disabled={transformState.locked} value={Math.min(10, Math.max(0.05, inspector.height))} onPointerDown={beginSizeDrag} onPointerUp={finishSizeDrag} onPointerCancel={finishSizeDrag} onChange={event => updateSelectedDimension('y', Number(event.target.value), !sizeDragRef.current)} /></label>
                   </div>
                   <div className="floating-inspector-grid">
                     <label>X · Length<input type="number" min="0.001" step="any" disabled={transformState.locked} value={dimensionDrafts.length} onChange={event => setDimensionDrafts(current => ({ ...current, length: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.length); if (dimensionDrafts.length.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('x', value); else setDimensionDrafts(current => ({ ...current, length: inspector.length.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
                     <label>Z · Breadth<input type="number" min="0.001" step="any" disabled={transformState.locked} value={dimensionDrafts.breadth} onChange={event => setDimensionDrafts(current => ({ ...current, breadth: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.breadth); if (dimensionDrafts.breadth.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('z', value); else setDimensionDrafts(current => ({ ...current, breadth: inspector.breadth.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
                     <label>Y · Height<input type="number" min="0.001" step="any" disabled={transformState.locked} value={dimensionDrafts.height} onChange={event => setDimensionDrafts(current => ({ ...current, height: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.height); if (dimensionDrafts.height.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('y', value); else setDimensionDrafts(current => ({ ...current, height: inspector.height.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
                   </div>
                   <div className="floating-mirror-row">
                     <button disabled={transformState.locked} onClick={() => mirrorSelected('x')}>Mirror X</button>
                     <button disabled={transformState.locked} onClick={() => mirrorSelected('y')}>Mirror Y</button>
                     <button disabled={transformState.locked} onClick={() => mirrorSelected('z')}>Mirror Z</button>
                     <button disabled={transformState.locked} onClick={() => resetSelectedTransform()}>Reset All</button>
                     <button disabled={transformState.locked} onClick={() => applySelectedTransform('all')}>Apply</button>
                   </div>
                   <label className="floating-opacity"><span>Opacity <b>{Math.round(inspector.opacity*100)}%</b></span><input type="range" min="0" max="1" step="0.01" disabled={transformState.locked} value={inspector.opacity} onChange={event=>updateSelectedMaterial({opacity:Number(event.target.value)})}/></label>
                   <div className="floating-color-control">
                      <div className="floating-color-title"><span>Material color</span><code>{inspector.color.toUpperCase()}</code><i style={{ background: inspector.color }} /></div>
                      {(['R','G','B'] as const).map((channel, index) => {
                        const value = Number.parseInt(inspector.color.slice(1 + index * 2, 3 + index * 2), 16) || 0;
                        return <label className={'color-channel color-channel-' + channel.toLowerCase()} key={channel}><span>{channel}</span><input aria-label={channel + ' color channel'} type="range" min="0" max="255" value={value} disabled={transformState.locked} onChange={event => {
                          const channels = [0,1,2].map(i => Number.parseInt(inspector.color.slice(1 + i * 2, 3 + i * 2), 16) || 0);
                          channels[index] = Number(event.target.value);
                          updateSelectedMaterial({ color: '#' + channels.map(v => v.toString(16).padStart(2,'0')).join('') });
                        }}/></label>;
                      })}
                    </div>
                 </>
               )}
             </div>}
          </div>
          <div className="stage-footer"><span>{status}</span><span>{selectedIds.length > 0 ? `${selectedIds.length} selected · ` : ''}{objectCount} object{objectCount === 1 ? '' : 's'}</span><span>G: Move · R: Rotate · S: Scale · Shift+RMB: Cursor</span></div>
        </section>

        <aside className={"right-panel " + (mobileInspectorOpen ? "inspector-open" : "")}>
          <div className="right-panel-tabs">
            <button className={rightTab === 'scene' ? 'active' : ''} onClick={() => setRightTab('scene')}>Scene</button>
            <button className={rightTab === 'object' ? 'active' : ''} onClick={() => setRightTab('object')}>Object</button>
            <button className={rightTab === 'modifiers' ? 'active' : ''} onClick={() => setRightTab('modifiers')}>Modifiers{activeModifiers.length > 0 ? ` (${activeModifiers.length})` : ''}</button>
            <button className={rightTab === 'constraints' ? 'active' : ''} onClick={() => setRightTab('constraints')}>Constraints{activeConstraints.length > 0 ? ` (${activeConstraints.length})` : ''}</button>
            <button className={rightTab === 'assistant' ? 'active' : ''} onClick={() => setRightTab('assistant')}>AI Rig</button>
          </div>

          {showMeshTab && meshTabAvailable && <div className="mesh-workspace"><div className="panel-heading">MESH WORKSPACE <span>EDIT</span></div><div className="mesh-target">{selectedRef.current?.userData.isMergedMesh?selectedName:selectedRef.current?.userData.modelId?'Model part · '+selectedName:selectedRef.current?.userData.mergeOwner?'Source part · '+selectedName:'Select a mesh object or model part'}</div><div className="panel-heading">SOURCE PARTS <span>{meshParts.length}</span></div>{selectedRef.current?.userData.isMergedMesh && meshParts.map((part,index)=><button key={part.name+'-'+index} className="model-action" onClick={()=>selectMergedPart(index)}>◈ {part.name} · X {part.position.x.toFixed(2)} Y {part.position.y.toFixed(2)} Z {part.position.z.toFixed(2)}</button>)}{!meshEditActive?<><p className="panel-hint">Edit the fused geometry directly. The mesh becomes translucent and wireframed while you manipulate it.</p><button className="model-action" onClick={beginMeshEdit}>Manipulate Mesh</button></>:<><div className="mesh-edit-status">EDIT MODE · COLLISION FLAG PAUSED</div><div className="mesh-physics-note">Physics integration is not active in this viewport yet. Edit mode pauses the mesh collision flag and restores it on OK.</div><label className="mesh-vector-toggle"><input type="checkbox" checked={showMeshVectorPoints} onChange={event=>setShowMeshVectorPoints(event.target.checked)}/> <span><b>Mesh Vector Points</b><small>Show draggable corners, edge midpoints and face points</small></span></label><div className="panel-heading">PART SHAPE · GEOMETRY</div><button className="model-action" onClick={resetSelectedShape}>Reset Shape</button><div className="panel-heading">TOPOLOGY</div><button className="model-action" onClick={subdivideSelectedMesh}>Subdivide ×4</button><button className="model-action" onClick={weldSelectedMesh}>Weld duplicate vertices</button><div className="panel-heading">SURFACE</div><button className="model-action" onClick={()=>recalcMeshNormals(false)}>Smooth shading / recalculate normals</button><button className="model-action" onClick={()=>recalcMeshNormals(true)}>Flat shading</button><div className="panel-heading">SCULPT</div><div className="mesh-action-row"><button className="paint-mode" onClick={()=>inflateMesh(0.035)}>Inflate +</button><button className="paint-mode" onClick={()=>inflateMesh(-0.035)}>Deflate −</button></div><div className="panel-heading">ORIGIN</div><button className="model-action" onClick={centerMeshOrigin}>Center origin</button><button className="model-action" onClick={applyMeshScale}>Apply object scale</button><div className="panel-divider"/><button className="model-action mesh-accept" onClick={()=>finishMeshEdit(true)}>OK · Apply mesh</button><button className="model-action" onClick={()=>finishMeshEdit(false)}>Cancel · Restore</button></>}<div className="panel-divider"/><button className="model-action" onClick={()=>setShowMeshTab(false)}>Back to Scene</button></div>}

           {rightTab === 'object' && (
             <div className="object-tab-panel">
          <section className="prebuilt-model-library">
            <div className="custom-builder-heading"><strong>PREBUILT MODEL LIBRARY</strong><span>5 ASSETS</span></div>
            <p className="custom-builder-hint">Add a ready-made editable base model. Select it to adjust its overall dimensions in the inspector.</p>
            <div className="prebuilt-model-grid">
              <button className="model-action" onClick={() => createPrebuiltModel('humanSkeleton')}><b>Human Skeleton</b><small>Detailed skeletal structure</small></button>
              <button className="model-action" onClick={() => createPrebuiltModel('humanDoll')}><b>Human Doll</b><small>Lightweight mannequin</small></button>
              <button className="model-action" onClick={() => createPrebuiltModel('farmAnimal')}><b>Farm Animal Base</b><small>Universal large quadruped</small></button>
              <button className="model-action" onClick={() => createPrebuiltModel('aquaticAnimal')}><b>Aquatic Animal Base</b><small>Universal aquatic silhouette</small></button>
              <button className="model-action" onClick={() => createPrebuiltModel('smallAnimal')}><b>Small Animal Base</b><small>Universal compact quadruped</small></button>
            </div>
          </section>
          {selectedRef.current?.userData.modelId && (
            <section className="prebuilt-model-library">
              <div className="custom-builder-heading"><strong>MODEL PARTS</strong><span>INDEPENDENT EDIT</span></div>
              <p className="custom-builder-hint">The model was created as one complete base. Select any part to transform, texture, or edit its mesh independently.</p>
              <div className="prebuilt-model-grid">
                {objectsRef.current.filter(part => part.userData.modelId === selectedRef.current?.userData.modelId).map(part => (
                  <button key={part.uuid} className="model-action" onClick={() => applySelection(selectSingle(part), 'Selected model part: ' + String(part.userData.modelPart))}>
                    <b>{String(part.userData.modelPart)}</b><small>{part.name}</small>
                  </button>
                ))}
              </div>
              <button className="model-action" onClick={() => {
                const parts = objectsRef.current.filter(part => part.userData.modelId === selectedRef.current?.userData.modelId);
                if (parts.length > 0) {
                  let next = selectSingle(parts[0]);
                  for (const part of parts.slice(1)) next = toggleSelection(next, part);
                  applySelection(next, 'Selected all ' + parts.length + ' parts of this model.');
                }
              }}>Select entire model</button>
              <p className="panel-hint">Select a part, open Mesh Workspace, choose Manipulate Mesh, then enable Mesh Vector Points.</p>
            </section>
          )}
          <div className="custom-shape-builder">
            <div className="custom-builder-heading"><strong>CUSTOM SHAPE BUILDER</strong><span>PARAMETRIC</span></div>
            <p className="custom-builder-hint">Choose a solid type first. Its geometry controls then show the relevant sides or triangle detail.</p>
            <label className="control-label">Prebuilt nature / solid type<select value={customShapeType} onChange={event=>{
              const next=event.target.value as CustomShapeType;
              setCustomShapeType(next);
              if(next==='triangularPrism')setCustomSides(3);
              else if(next==='hexagonalPrism')setCustomSides(6);
              else if(next==='pentagonalPyramid')setCustomSides(5);
              else if(next==='octagonalPyramid')setCustomSides(8);
            }}>
              <optgroup label="Core solids"><option value="prism">Prism</option><option value="pyramid">Pyramid</option><option value="frustum">Frustum</option></optgroup>
              <optgroup label="Round solids"><option value="cylinder">Cylinder</option><option value="cone">Cone</option><option value="truncatedCone">Truncated Cone</option><option value="dome">Dome</option></optgroup>
              <optgroup label="Polygon solids"><option value="triangularPrism">Triangular Prism</option><option value="hexagonalPrism">Hexagonal Prism</option><option value="pentagonalPyramid">Pentagonal Pyramid</option><option value="octagonalPyramid">Octagonal Pyramid</option><option value="bipyramid">Bipyramid</option><option value="hollowPrism">Hollow Prism</option></optgroup>
            </select></label>
            <div className="custom-side-control"><label className="control-label">{customShapeType==='bipyramid'||customShapeType==='dome'?'Triangle segments':'Number of sides'} <strong>{customSides}</strong></label><input type="range" min="3" max="32" step="1" value={customSides} onChange={event=>setCustomSides(Number(event.target.value))}/><div className="custom-side-scale"><span>3 · Low detail</span><span>32 · High detail</span></div></div>
            <div className="custom-face-count"><span>Estimated surface faces</span><strong>{customShapeType==='bipyramid'?customSides*2:customShapeType==='dome'?customSides*Math.max(2,Math.ceil(customSides/2)):['pyramid','cone','pentagonalPyramid','octagonalPyramid'].includes(customShapeType)?customSides+1:customShapeType==='hollowPrism'?customSides*4:customSides+2}</strong><small>Surface count changes with the selected solid</small></div>
            <div className="custom-triangle-count"><span>Estimated mesh triangles</span><strong>{customShapeType==='dome'?customSides*Math.max(4,Math.ceil(customSides/2))*2:customShapeType==='bipyramid'?customSides*2:['pyramid','cone','pentagonalPyramid','octagonalPyramid'].includes(customShapeType)?customSides*2:customShapeType==='hollowPrism'?customSides*8:customSides*4}</strong></div>
            <div className="custom-dimension-grid">
              <label>Length<input type="number" min="0.1" max="50" step="0.1" value={customLength} onChange={event=>setCustomLength(Number(event.target.value))}/></label>
              <label>Breadth<input type="number" min="0.1" max="50" step="0.1" value={customBreadth} onChange={event=>setCustomBreadth(Number(event.target.value))}/></label>
              <label>Height<input type="number" min="0.1" max="50" step="0.1" value={customHeight} onChange={event=>setCustomHeight(Number(event.target.value))}/></label>
            </div>
            <label className="control-label">Base rotation <strong>{customRotation}°</strong></label><input type="range" min="0" max="360" step="1" value={customRotation} onChange={event=>setCustomRotation(Number(event.target.value))}/>
            <div className="custom-material-row"><label>Object color<input type="color" value={customColor} onChange={event=>setCustomColor(event.target.value)}/></label><label className="custom-smooth-toggle"><input type="checkbox" checked={customSmooth} onChange={event=>setCustomSmooth(event.target.checked)}/> Smooth shading</label></div>
            <button className="model-action custom-create-button" onClick={createCustomShape}>＋ Create Custom Shape</button>
            <p className="custom-builder-footnote">Creates and selects a new solid at the stage origin. Surface count is an estimate for curved solids; triangle count is measured from the actual geometry.</p>
          </div>
             </div>
           )}

          {rightTab === 'scene' && (
            <>
              <div className="panel-heading">SCENE OUTLINER <span>{objectCount}</span></div>
              <div className="outliner-selection-bar">
                <button onClick={handleSelectAll} title="Select All (A)">All</button>
                <button onClick={handleDeselectAll} title="Deselect All (Alt+A)">None</button>
                <button onClick={handleInvertSelection} title="Invert Selection (Ctrl+I)">Invert</button>
                <button onClick={showAllObjects} title="Show All Hidden (Alt+H)">Show All</button>
              </div>
              <div className="outliner-selection-bar">
                <button onClick={handleParentSelected} title="Parent selected to active object">Parent</button>
                <button onClick={handleUnparentSelected} title="Unparent keeping world transform">Unparent</button>
                <button onClick={handleGroupSelected} title="Group selected objects">Group</button>
                <button onClick={handleUngroupSelected} title="Ungroup active group">Ungroup</button>
              </div>

              <div className="outliner-row">
                <span>▾</span>
                <span className="collection-icon">▰</span>
                <b>Scene Collection</b>
                <button type="button" className="outliner-mini-btn" onClick={handleCreateCollection} title="New Collection">＋</button>
              </div>
              {collections.map((col) => (
                <div key={col.id} className="collection-row">
                  <button type="button" className="collection-name-btn" onClick={() => setActiveCollectionId(col.id)} title="Click to select collection">
                    <span className="collection-dot" style={{ background: col.color }} />
                    <span>{col.name}</span>
                    <small>{col.memberIds.length}</small>
                  </button>
                  <button type="button" className="outliner-eye-btn" onClick={() => handleAssignToCollection(col.id)} title="Assign selected to collection">＋</button>
                  <button type="button" className="outliner-eye-btn" onClick={() => handleToggleCollectionLock(col.id)} title={col.locked ? 'Unlock collection' : 'Lock collection'}>{col.locked ? '🔒' : '🔓'}</button>
                  <button type="button" className="outliner-eye-btn" onClick={() => handleToggleCollectionVisibility(col.id)} title={col.visible ? 'Hide collection' : 'Show collection'}>{col.visible ? '👁' : '◌'}</button>
                  <button type="button" className="outliner-eye-btn" onClick={() => handleDeleteCollection(col.id)} title="Remove collection">✕</button>
                </div>
              ))}
              <div className="outliner-row nested"><span>◉</span><span className="object-icon">▱</span><span>Stage</span></div>
              {objectsRef.current.length === 0 ? <p className="outliner-empty">No objects yet. Choose a primitive, then click the 3D stage.</p> : sortObjectsAsHierarchyTree(objectsRef.current).map(({ mesh, depth }) => {
                const isActive = selectionRef.current.active === mesh;
                const isSelected = selectedIds.includes(mesh.uuid);
                return (
                  <div
                    className={'outliner-row nested outliner-object ' + (isActive ? 'selected-row' : isSelected ? 'multi-selected-row' : '')}
                    style={{ paddingLeft: `${14 + depth * 14}px` }}
                    key={mesh.uuid}
                  >
                    <button
                      type="button"
                      className="outliner-select-btn"
                      onClick={(event) => {
                        if (mergeQueueRef.current.length && !mesh.userData.isText && !mergeQueueRef.current.includes(mesh)) {
                          pendingMergeRef.current = mesh;
                          setMergePrompt({ first: mergeQueueRef.current.map((m) => m.name).join(', '), second: mesh.name });
                        }
                        if (event.shiftKey) {
                          const next = toggleSelection(selectionRef.current, mesh);
                          applySelection(next, `${next.items.length} object${next.items.length === 1 ? '' : 's'} selected`);
                        } else {
                          applySelection(selectSingle(mesh), 'Selected ' + mesh.name);
                        }
                      }}
                    >
                      <span>{depth > 0 ? '└' : '◉'}</span>
                      <span className="object-icon">{mesh.userData.isGroup ? '▣' : '◇'}</span>
                      <span className={'outliner-name ' + (!mesh.visible ? 'hidden-object' : '')}>{mesh.name}</span>
                    </button>
                    <button type="button" className="outliner-eye-btn" onClick={(e) => { e.stopPropagation(); handleReorderObject(mesh, -1); }} title="Move up">▲</button>
                    <button type="button" className="outliner-eye-btn" onClick={(e) => { e.stopPropagation(); handleReorderObject(mesh, 1); }} title="Move down">▼</button>
                    {Boolean(mesh.userData.locked) && <span className="outliner-flag" title="Locked">🔒</span>}
                    <button
                      type="button"
                      className="outliner-eye-btn"
                      onClick={(e) => { e.stopPropagation(); toggleObjectVisibility(mesh); }}
                      title={mesh.visible ? 'Hide object' : 'Show object'}
                    >
                      {mesh.visible ? '👁' : '◌'}
                    </button>
                  </div>
                );
              })}

              <div className="panel-divider" />
              <div className="panel-heading">BOOLEAN & COMBINE <span>04</span></div>
              <div className="part2-btn-grid">
                <button className="part2-btn" onClick={() => runBooleanOp('union')} title="Boolean Union">Union</button>
                <button className="part2-btn" onClick={() => runBooleanOp('difference')} title="Subtract remaining selected from first">Difference</button>
                <button className="part2-btn" onClick={() => runBooleanOp('intersect')} title="Boolean Intersect">Intersect</button>
                <button className="part2-btn" onClick={handleJoinSelected} title="Join selected into one multi-material mesh">Join</button>
                <button className="part2-btn" onClick={handleSeparateSelected} title="Separate loose disconnected parts">Separate</button>
                <button className="part2-btn" onClick={() => mergeObjects()} title="Legacy CSG Union preserving source parts">CSG+Edit</button>
              </div>
              <div className="merge-dist-row">
                <label>Weld dist<input type="number" min="0.001" max="5" step="0.005" value={mergeThreshold} onChange={(e) => setMergeThreshold(Math.max(0.001, Number(e.target.value) || 0.01))} /></label>
                <button className="part2-btn" onClick={handleMergeByDistance}>Merge by Distance</button>
              </div>

              <div className="panel-divider" />
              <div className="panel-heading">ALIGN & DISTRIBUTE <span>05</span></div>
              <label className="uniform-toggle" style={{ marginBottom: 6 }}>
                <input type="checkbox" checked={alignToActive} onChange={(e) => setAlignToActive(e.target.checked)} /> Align to Active Object
              </label>
              <div className="part2-btn-grid">
                <button className="part2-btn" onClick={() => handleAlign('x', 'min')}>Left</button>
                <button className="part2-btn" onClick={() => handleAlign('x', 'center')}>Center X</button>
                <button className="part2-btn" onClick={() => handleAlign('x', 'max')}>Right</button>
                <button className="part2-btn" onClick={() => handleAlign('y', 'max')}>Top</button>
                <button className="part2-btn" onClick={() => handleAlign('y', 'center')}>Center Y</button>
                <button className="part2-btn" onClick={() => handleAlign('y', 'min')}>Bottom</button>
                <button className="part2-btn" onClick={() => handleAlign('z', 'min')}>Back</button>
                <button className="part2-btn" onClick={() => handleAlign('z', 'center')}>Center Z</button>
                <button className="part2-btn" onClick={() => handleAlign('z', 'max')}>Front</button>
              </div>
              <div className="part2-btn-grid" style={{ marginTop: 4 }}>
                <button className="part2-btn" onClick={() => handleCenterObjects({ x: true, y: false, z: true })}>Center Stage</button>
                <button className="part2-btn" onClick={() => handleDistribute('x', 'centers')}>Dist X</button>
                <button className="part2-btn" onClick={() => handleDistribute('x', 'equalSpacing')}>Space X</button>
              </div>

              <div className="panel-divider" />
              <div className="panel-heading">ORIGIN & PIVOT <span>06</span></div>
              <div className="part2-btn-grid">
                <button className="part2-btn" onClick={() => handleSetOrigin('geometry')}>To Geom</button>
                <button className="part2-btn" onClick={() => handleSetOrigin('mass')}>To CoM</button>
                <button className="part2-btn" onClick={() => handleSetOrigin('cursor')}>To Cursor</button>
              </div>
              <div className="merge-dist-row" style={{ marginTop: 5 }}>
                <input className="floating-name-input" aria-label="Custom pivot coordinates" value={customPivotText} onChange={(e) => setCustomPivotText(e.target.value)} onBlur={handleApplyCustomPivotText} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} title="x, y, z" />
                <button className="part2-btn" onClick={handleSetCustomPivotFromCursor} title="Set Custom Pivot to 3D Cursor">Use Cursor</button>
              </div>

              <div className="panel-divider" />
              <div className="panel-heading">COLOR & MATERIAL <span>07</span></div>
              <div className="color-current"><span className="color-current-chip" style={{ background: color }} /><span>{color.toUpperCase()}</span><button className="choose-color-trigger" aria-expanded={showColorPicker} onClick={() => setShowColorPicker(v => !v)}>{showColorPicker ? 'Close' : 'Choose Color'}</button></div>
              {showColorPicker && <div className="paint-picker color-picker-popover">
                <div className="color-picker-head"><span>COLOR PICKER</span><input aria-label="Precise color selection" type="color" value={color} onChange={e => chooseColor(e.target.value)} /></div>
                <button type="button" className="color-field" aria-label="Choose saturation and brightness" style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hue},100%,50%))` }} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); const rect = event.currentTarget.getBoundingClientRect(); const saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)); const value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)); chooseColor(hsvToHex(hue, saturation, value)); }} onPointerMove={event => { if (event.buttons !== 1) return; const rect = event.currentTarget.getBoundingClientRect(); const saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)); const value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)); chooseColor(hsvToHex(hue, saturation, value)); }} />
                <label className="hue-row">HUE <input aria-label="Hue" type="range" min="0" max="360" value={hue} onChange={event => { const next = Number(event.target.value); setHue(next); chooseColor(hsvToHex(next, 1, 1)); }} /></label>
                <div className="color-picker-foot"><span>Selected color</span><code>{color.toUpperCase()}</code></div>
              </div>}
              <div className="panel-divider" />
              <div className="selection-card"><span className="selection-glyph">◇</span><div><b>{selectedName}</b><small>{selectedName === 'Nothing selected' ? 'Click an object in the stage' : isTextSelected ? 'Text object · editable' : 'Mesh object · editable'}</small></div></div>
            </>
          )}

          {rightTab === 'modifiers' && (
            <div className="stack-panel">
              <div className="panel-heading">MODIFIER STACK <span>{activeModifiers.length}</span></div>
              <p className="panel-hint">Non-destructive modifiers keep source geometry intact until explicitly applied.</p>
              <div className="stack-add-row">
                <select className="stage-select" value={newModifierType} onChange={(e) => setNewModifierType(e.target.value as ModifierType)}>
                  <option value="bevel">Bevel</option>
                  <option value="solidify">Solidify</option>
                  <option value="subdivision">Subdivision Surface</option>
                  <option value="array">Array</option>
                  <option value="mirror">Mirror</option>
                </select>
                <button className="part2-btn" onClick={handleAddModifier}>＋ Add</button>
              </div>
              {!selectedRef.current ? (
                <p className="outliner-empty">Select a solid mesh object to manage modifiers.</p>
              ) : activeModifiers.length === 0 ? (
                <p className="outliner-empty">No modifiers on {selectedName}.</p>
              ) : (
                activeModifiers.map((mod) => (
                  <div key={mod.id} className={'stack-card ' + (!mod.enabled ? 'stack-disabled' : '')}>
                    <div className="stack-card-head">
                      <label><input type="checkbox" checked={mod.enabled} onChange={() => handleToggleModifier(mod.id)} /> <b>{mod.name}</b></label>
                      <div className="stack-card-actions">
                        <button onClick={() => handleMoveModifier(mod.id, -1)} title="Move up">▲</button>
                        <button onClick={() => handleMoveModifier(mod.id, 1)} title="Move down">▼</button>
                        <button onClick={() => handleApplyModifier(mod.id)} title="Apply modifier">Apply</button>
                        <button className="danger-mini" onClick={() => handleRemoveModifier(mod.id)} title="Remove modifier">✕</button>
                      </div>
                    </div>
                    {mod.type === 'bevel' && (
                      <div className="stack-params">
                        <label>Width<input type="number" min="0.005" max="0.45" step="0.01" value={mod.params.width} onChange={(e) => handleUpdateModifierParams(mod.id, { width: Number(e.target.value) || 0.05 })} /></label>
                        <label>Segments<input type="number" min="1" max="3" step="1" value={mod.params.segments} onChange={(e) => handleUpdateModifierParams(mod.id, { segments: Number(e.target.value) || 1 })} /></label>
                      </div>
                    )}
                    {mod.type === 'solidify' && (
                      <div className="stack-params">
                        <label>Thickness<input type="number" min="0.005" max="5" step="0.02" value={mod.params.thickness} onChange={(e) => handleUpdateModifierParams(mod.id, { thickness: Number(e.target.value) || 0.1 })} /></label>
                        <label>Offset<input type="number" min="-1" max="1" step="0.1" value={mod.params.offset} onChange={(e) => handleUpdateModifierParams(mod.id, { offset: Number(e.target.value) })} /></label>
                      </div>
                    )}
                    {mod.type === 'subdivision' && (
                      <div className="stack-params">
                        <label>Levels<input type="number" min="1" max="3" step="1" value={mod.params.levels} onChange={(e) => handleUpdateModifierParams(mod.id, { levels: Number(e.target.value) || 1 })} /></label>
                        <label>Smooth<input type="number" min="0" max="1" step="0.1" value={mod.params.smooth} onChange={(e) => handleUpdateModifierParams(mod.id, { smooth: Number(e.target.value) })} /></label>
                      </div>
                    )}
                    {mod.type === 'array' && (
                      <div className="stack-params">
                        <label>Count<input type="number" min="1" max="12" step="1" value={mod.params.count} onChange={(e) => handleUpdateModifierParams(mod.id, { count: Number(e.target.value) || 1 })} /></label>
                        <label>Offset X<input type="number" step="0.1" value={mod.params.offsetX} onChange={(e) => handleUpdateModifierParams(mod.id, { offsetX: Number(e.target.value) || 0 })} /></label>
                        <label>Offset Y<input type="number" step="0.1" value={mod.params.offsetY} onChange={(e) => handleUpdateModifierParams(mod.id, { offsetY: Number(e.target.value) || 0 })} /></label>
                        <label>Offset Z<input type="number" step="0.1" value={mod.params.offsetZ} onChange={(e) => handleUpdateModifierParams(mod.id, { offsetZ: Number(e.target.value) || 0 })} /></label>
                      </div>
                    )}
                    {mod.type === 'mirror' && (
                      <div className="stack-params">
                        <label className="stack-check"><input type="checkbox" checked={mod.params.axisX} onChange={(e) => handleUpdateModifierParams(mod.id, { axisX: e.target.checked })} /> X</label>
                        <label className="stack-check"><input type="checkbox" checked={mod.params.axisY} onChange={(e) => handleUpdateModifierParams(mod.id, { axisY: e.target.checked })} /> Y</label>
                        <label className="stack-check"><input type="checkbox" checked={mod.params.axisZ} onChange={(e) => handleUpdateModifierParams(mod.id, { axisZ: e.target.checked })} /> Z</label>
                        <label>Offset<input type="number" step="0.1" value={mod.params.offset} onChange={(e) => handleUpdateModifierParams(mod.id, { offset: Number(e.target.value) || 0 })} /></label>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {rightTab === 'constraints' && (
            <div className="stack-panel">
              <div className="panel-heading">OBJECT CONSTRAINTS <span>{activeConstraints.length}</span></div>
              <div className="stack-add-row">
                <select className="stage-select" value={newConstraintType} onChange={(e) => setNewConstraintType(e.target.value as ConstraintType)}>
                  <option value="copyLocation">Copy Location</option>
                  <option value="copyRotation">Copy Rotation</option>
                  <option value="copyScale">Copy Scale</option>
                  <option value="trackTo">Track To</option>
                  <option value="limitLocation">Limit Location</option>
                  <option value="limitRotation">Limit Rotation</option>
                </select>
                <button className="part2-btn" onClick={handleAddConstraint}>＋ Add</button>
              </div>
              {!selectedRef.current ? (
                <p className="outliner-empty">Select an object to manage constraints.</p>
              ) : activeConstraints.length === 0 ? (
                <p className="outliner-empty">No constraints on {selectedName}.</p>
              ) : (
                activeConstraints.map((cst) => (
                  <div key={cst.id} className={'stack-card ' + (!cst.enabled ? 'stack-disabled' : '')}>
                    <div className="stack-card-head">
                      <label><input type="checkbox" checked={cst.enabled} onChange={() => handleToggleConstraint(cst.id)} /> <b>{cst.name}</b></label>
                      <button className="danger-mini" onClick={() => handleRemoveConstraint(cst.id)} title="Remove constraint">✕</button>
                    </div>
                    {(cst.type === 'copyLocation' || cst.type === 'copyRotation' || cst.type === 'copyScale' || cst.type === 'trackTo') && (
                      <div className="stack-params">
                        <label style={{ gridColumn: '1 / -1' }}>Target
                          <select className="stage-select" value={cst.targetId ?? ''} onChange={(e) => handleUpdateConstraint(cst.id, { targetId: e.target.value || null })}>
                            <option value="">None</option>
                            {objectsRef.current.filter((m) => m !== selectedRef.current).map((m) => (
                              <option key={m.uuid} value={m.uuid}>{m.name}</option>
                            ))}
                          </select>
                        </label>
                        <label style={{ gridColumn: '1 / -1' }}>Influence ({Math.round(cst.influence * 100)}%)
                          <input type="range" min="0" max="1" step="0.05" value={cst.influence} onChange={(e) => handleUpdateConstraint(cst.id, { influence: Number(e.target.value) })} />
                        </label>
                        {cst.type !== 'trackTo' && (
                          <div className="stack-axis-row">
                            <label className="stack-check"><input type="checkbox" checked={cst.axisX} onChange={(e) => handleUpdateConstraint(cst.id, { axisX: e.target.checked })} /> X</label>
                            <label className="stack-check"><input type="checkbox" checked={cst.axisY} onChange={(e) => handleUpdateConstraint(cst.id, { axisY: e.target.checked })} /> Y</label>
                            <label className="stack-check"><input type="checkbox" checked={cst.axisZ} onChange={(e) => handleUpdateConstraint(cst.id, { axisZ: e.target.checked })} /> Z</label>
                          </div>
                        )}
                      </div>
                    )}
                    {(cst.type === 'limitLocation' || cst.type === 'limitRotation') && (
                      <div className="stack-params limit-grid">
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMinX} onChange={(e) => handleUpdateConstraint(cst.id, { enableMinX: e.target.checked })} /> Min X<input type="number" value={cst.minX} onChange={(e) => handleUpdateConstraint(cst.id, { minX: Number(e.target.value) || 0 })} /></label>
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMaxX} onChange={(e) => handleUpdateConstraint(cst.id, { enableMaxX: e.target.checked })} /> Max X<input type="number" value={cst.maxX} onChange={(e) => handleUpdateConstraint(cst.id, { maxX: Number(e.target.value) || 0 })} /></label>
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMinY} onChange={(e) => handleUpdateConstraint(cst.id, { enableMinY: e.target.checked })} /> Min Y<input type="number" value={cst.minY} onChange={(e) => handleUpdateConstraint(cst.id, { minY: Number(e.target.value) || 0 })} /></label>
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMaxY} onChange={(e) => handleUpdateConstraint(cst.id, { enableMaxY: e.target.checked })} /> Max Y<input type="number" value={cst.maxY} onChange={(e) => handleUpdateConstraint(cst.id, { maxY: Number(e.target.value) || 0 })} /></label>
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMinZ} onChange={(e) => handleUpdateConstraint(cst.id, { enableMinZ: e.target.checked })} /> Min Z<input type="number" value={cst.minZ} onChange={(e) => handleUpdateConstraint(cst.id, { minZ: Number(e.target.value) || 0 })} /></label>
                        <label className="stack-check"><input type="checkbox" checked={cst.enableMaxZ} onChange={(e) => handleUpdateConstraint(cst.id, { enableMaxZ: e.target.checked })} /> Max Z<input type="number" value={cst.maxZ} onChange={(e) => handleUpdateConstraint(cst.id, { maxZ: Number(e.target.value) || 0 })} /></label>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {rightTab === 'assistant' && (
            <div className="stack-panel">
              <div className="panel-heading">ADAPTIVE RIGGING ASSISTANT <span>{mlFeedbackCount} SAMPLES</span></div>
              <p className="panel-hint">Learns from explicit useful / not useful feedback. Scene geometry and object names are not uploaded. Suggestions never change a rig automatically.</p>
              <div className="stack-add-row">
                <button className="part2-btn" disabled={mlBusy} onClick={() => void refreshAdaptiveSuggestions()}>Refresh</button>
                <button className="part2-btn" disabled={mlBusy || mlFeedbackCount === 0} onClick={() => void trainAdaptiveModel()}>Recalculate rankings</button>
              </div>
              <p className="panel-hint">{mlMessage}</p>
              {mlSuggestions.length === 0 ? (
                <p className="outliner-empty">Suggestions will appear after you provide feedback.</p>
              ) : mlSuggestions.map((suggestion) => (
                <div className="stack-card" key={suggestion.action}>
                  <div className="stack-card-head"><b>{suggestion.action.replaceAll('-', ' ')}</b><span>{suggestion.evidenceCount ? Math.round(suggestion.confidence * 100) + '%' : 'NEW'}</span></div>
                  <p className="panel-hint">{suggestion.evidenceCount ? suggestion.evidenceCount + ' examples · ' + (suggestion.source === 'context-similarity' ? 'similar-context matches' : 'feedback history') : 'Starter idea · no learned preference yet'}</p>
                  <div className="mesh-action-row">
                    <button className="paint-mode" disabled={mlBusy} onClick={() => void submitAdaptiveFeedback(suggestion.action, true)}>Useful</button>
                    <button className="paint-mode" disabled={mlBusy} onClick={() => void submitAdaptiveFeedback(suggestion.action, false)}>Not useful</button>
                  </div>
                </div>
              ))}
              <div className="panel-divider" />
              <button className="model-action" disabled={mlBusy || mlFeedbackCount === 0} onClick={() => void resetAdaptiveLearning()}>Reset learned preferences</button>
              <p className="panel-hint">Training starts after 12 examples with both positive and negative feedback. Learning stays on this device.</p>
            </div>
          )}
        </aside>
      </section>
      <footer className="statusbar"><span><i className="status-live" /> READY</span><span>BLENDER-WEB · INTERACTIVE 3D STAGE</span><span>Three.js · WebGL</span></footer>
    </main>
  );
}
