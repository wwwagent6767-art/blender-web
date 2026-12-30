import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { DecalGeometry } from 'three/examples/jsm/geometries/DecalGeometry.js';
import * as BufferGeometryUtils from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ADDITION, Brush, Evaluator } from 'three-bvh-csg';

type ShapeKind = 'rectangle' | 'square' | 'circle' | 'ellipse' | 'triangle' | 'rightTriangle' | 'diamond' | 'pentagon' | 'hexagon' | 'octagon' | 'star' | 'arrow' | 'box' | 'sphere' | 'cylinder' | 'cone' | 'triangularPrism' | 'squarePyramid' | 'tetrahedron' | 'octahedron' | 'dodecahedron' | 'capsule';
type ToolMode = 'select' | 'add' | 'brush' | 'text' | 'polygon';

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
  const meshEditBackupRef=useRef<{mesh:THREE.Mesh;geometry:THREE.BufferGeometry;material:THREE.Material|THREE.Material[]}|null>(null);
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
  const [showGrid, setShowGrid] = useState(true);
  const [cameraView, setCameraView] = useState<'perspective' | 'top' | 'front' | 'right'>('perspective');
  const [showOutliner, setShowOutliner] = useState(true);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [status, setStatus] = useState('Ready');

  useEffect(() => { setDimensionDrafts({ length: inspector.length.toFixed(3), breadth: inspector.breadth.toFixed(3), height: inspector.height.toFixed(3) }); }, [inspector.length, inspector.breadth, inspector.height]);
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
      const inspectorElement = inspectorElementRef.current;
      const selected = selectedRef.current;
      if (inspectorElement && selected) {
        selected.updateWorldMatrix(true, false);
        const anchor = new THREE.Box3().setFromObject(selected).getCenter(new THREE.Vector3()).project(camera);
        const width = host.clientWidth;
        const height = host.clientHeight;
        inspectorElement.style.left = `${Math.max(170, Math.min(width - 170, (anchor.x * 0.5 + 0.5) * width))}px`;
        inspectorElement.style.top = `${Math.max(120, Math.min(height - 20, (-anchor.y * 0.5 + 0.5) * height - 16))}px`;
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
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const ray = raycast(event);
      const pointHandles=vectorHandlesRef.current;
      if(meshVectorModeRef.current&&pointHandles){const pointHit=ray.intersectObjects(pointHandles.children,false)[0];if(pointHit?.object instanceof THREE.Mesh){const handle=pointHit.object;const mesh=selectedRef.current;if(mesh){const indices=handle.userData.vertexIndices as number[];const position=mesh.geometry.getAttribute('position');const localPosition=(handle.userData.localPosition as THREE.Vector3).clone();vectorPointDrag={mesh,handle,indices,base:indices.map(index=>new THREE.Vector3(position.getX(index),position.getY(index),position.getZ(index))),localPosition,startWorld:handle.position.clone(),plane:new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()),handle.position)};controls.enabled=false;try{renderer.domElement.setPointerCapture(event.pointerId);}catch{/* Pointer capture may be unavailable. */}event.preventDefault();return;}}}
      const hits = ray.intersectObjects(objectsRef.current, false);
      const hit = hits[0];
      if (toolRef.current === 'polygon') {
        const plane=new THREE.Plane(new THREE.Vector3(0,1,0),0);const point=new THREE.Vector3();
        if(ray.ray.intersectPlane(plane,point)){polygonPointsRef.current.push(new THREE.Vector2(point.x,point.z));setPolygonPointCount(polygonPointsRef.current.length);setStatus(`Polygon point ${polygonPointsRef.current.length} added. Add at least 3 points, then Finish Polygon.`);}
        return;
      }
      if (toolRef.current === 'text') { const point = new THREE.Vector3(); const plane = new THREE.Plane(new THREE.Vector3(0,1,0),0); if(ray.ray.intersectPlane(plane,point)){ const style=textStyleRef.current; const value=textValueRef.current || 'Text'; const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=256;const ctx=canvas.getContext('2d');if(ctx){ctx.clearRect(0,0,1024,256);ctx.globalAlpha=style.opacity;ctx.fillStyle=style.color;ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=`${style.italic?'italic ':''}${style.bold?'700 ':'400 '}${style.fontSize}px ${style.fontFamily}`;ctx.fillText(value,512,128,960);if(style.underline)ctx.fillRect(80,190,864,5);}const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const material=new THREE.MeshBasicMaterial({map:texture,transparent:true,side:THREE.DoubleSide,depthWrite:false});const width=Math.max(0.8,Math.min(4,value.length*0.16));const label=new THREE.Mesh(new THREE.PlaneGeometry(width,width*0.25),material);label.position.set(point.x,1.15,point.z);label.name='Text '+(objectsRef.current.filter(o=>o.userData.isText).length+1);label.userData.isText=true;label.userData.textCanvas=canvas;label.userData.textTexture=texture;label.userData.textValue=value;scene.add(label);objectsRef.current.push(label);selectedRef.current=label;setSelectedName(label.name);setIsTextSelected(true);setPosition({x:label.position.x,y:label.position.y,z:label.position.z});setObjectCount(objectsRef.current.length);setStatus('Created text object');}return; }
      if (toolRef.current === 'add') {
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const point = new THREE.Vector3();
        if (ray.ray.intersectPlane(plane, point)) {
          const mesh = makeShape(shapeRef.current);
          mesh.position.set(point.x, 0.7, point.z);
          scene.add(mesh);
          objectsRef.current.push(mesh);
          selectedRef.current = mesh;
          setPosition({ x: mesh.position.x, y: mesh.position.y, z: mesh.position.z });
          setIsTextSelected(false);
          setSelectedName(mesh.name);
          const bounds = new THREE.Box3().setFromObject(mesh); const size = bounds.getSize(new THREE.Vector3());
          const mat = mesh.material as THREE.MeshStandardMaterial;
          setInspector({ length: Number(size.x.toFixed(3)), breadth: Number(size.z.toFixed(3)), height: Number(size.y.toFixed(3)), opacity: mat.opacity, color: '#' + mat.color.getHexString() });
          setObjectCount(objectsRef.current.length);
          setStatus('Created ' + mesh.name);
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
        setIsTextSelected(Boolean(mesh.userData.isText));setPosition({x:mesh.position.x,y:mesh.position.y,z:mesh.position.z});
        if(mergeQueueRef.current.length&&!mesh.userData.isText&&!mergeQueueRef.current.includes(mesh)){pendingMergeRef.current=mesh;setMergePrompt({first:mergeQueueRef.current.map(m=>m.name).join(', '),second:mesh.name});}
        selectedRef.current = mesh;
        setSelectedName(mesh.name);
        const bounds = new THREE.Box3().setFromObject(mesh);
        const size = bounds.getSize(new THREE.Vector3());
        const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        setInspector({ length: Number(size.x.toFixed(3)), breadth: Number(size.z.toFixed(3)), height: Number(size.y.toFixed(3)), opacity: mat.opacity, color: '#' + mat.color.getHexString() });
        setStatus('Selected ' + mesh.name);
      } else {
        selectedRef.current = null;
        setIsTextSelected(false);
        setSelectedName('Nothing selected');
        setStatus('Selection cleared');
      }
    };
    const onPointerMove = (event: PointerEvent) => {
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
    const endPaint = () => {
      if(vectorPointDrag){vectorPointDrag=null;controls.enabled=true;setMeshGeometryRevision(value=>value+1);setStatus('Mesh vector point moved. Connected vertices updated.');return;}
      if (!drawingRef.current) return;
      drawingRef.current = false;
      paintingMesh = null;
      lastUv = undefined;
      controls.enabled = true;
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endPaint);
    window.addEventListener('pointercancel', endPaint);

    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endPaint);
      window.removeEventListener('pointercancel', endPaint);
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
  }, []);

  const chooseTool = (next: ToolMode) => {
    setTool(next);
    if(next!=='polygon'){polygonPointsRef.current=[];setPolygonPointCount(0);}
    setStatus(next === 'add' ? 'Choose a point on the stage to place the selected shape' : next === 'brush' ? 'Paint directly on an object surface' : next==='polygon'?'Click the stage to add polygon corners. Finish with the button.':'Select an object or apply the active color');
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
    selectedRef.current=mesh;
    setSelectedName(mesh.name);
    setIsTextSelected(false);
    setPosition({x:mesh.position.x,y:mesh.position.y,z:mesh.position.z});
    setInspector({length:Number(size.x.toFixed(3)),breadth:Number(size.z.toFixed(3)),height:Number(size.y.toFixed(3)),opacity:1,color:customColor});
    setObjectCount(objectsRef.current.length);
    const faceCount=customShapeType==='bipyramid'?sides*2:
      customShapeType==='dome'?sides*Math.max(2,Math.ceil(sides/2)):
      polygonPyramid||customShapeType==='cone'?sides+1:
      customShapeType==='hollowPrism'?sides*4:
      sides+2;
    const triangleCount=geometry.index?geometry.index.count/3:geometry.getAttribute('position').count/3;
    setStatus(`Created ${mesh.name} · ${faceCount} surfaces · ${Math.round(triangleCount)} triangles`);
  };

  const finishPolygon = () => {
    const points=polygonPointsRef.current;const scene=sceneRef.current;
    if(!scene||points.length<3){setStatus('A 3D polygon needs at least three points.');return;}
    const shape2d=new THREE.Shape();shape2d.moveTo(points[0].x,-points[0].y);points.slice(1).forEach(point=>shape2d.lineTo(point.x,-point.y));shape2d.closePath();
    const geometry=new THREE.ExtrudeGeometry(shape2d,{depth:0.72,bevelEnabled:false,curveSegments:1});geometry.rotateX(-Math.PI/2);geometry.computeVertexNormals();geometry.computeBoundingBox();geometry.computeBoundingSphere();
    const material=new THREE.MeshStandardMaterial({color:colorRef.current,roughness:.48,metalness:.08});const mesh=new THREE.Mesh(geometry,material);mesh.name='Custom Polygon '+(objectsRef.current.length+1);mesh.position.y=.04;mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);objectsRef.current.push(mesh);selectedRef.current=mesh;setSelectedName(mesh.name);setIsTextSelected(false);const size=geometry.boundingBox?.getSize(new THREE.Vector3())||new THREE.Vector3(1,.72,1);setInspector({length:Number(size.x.toFixed(3)),breadth:Number(size.z.toFixed(3)),height:Number(size.y.toFixed(3)),opacity:1,color:colorRef.current});setObjectCount(objectsRef.current.length);polygonPointsRef.current=[];setPolygonPointCount(0);setTool('select');setStatus('Created custom extruded polygon.');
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

  const beginMeshEdit=()=>{const mesh=selectedRef.current;if(!mesh?.userData.isMergedMesh){setStatus('Select a Boolean Union result to edit its mesh');return;}if(meshEditBackupRef.current)return;const material=Array.isArray(mesh.material)?mesh.material.map(m=>m.clone()):mesh.material.clone();meshEditBackupRef.current={mesh,geometry:mesh.geometry.clone(),material};const ghost=Array.isArray(mesh.material)?mesh.material.map(m=>m.clone()):mesh.material.clone();(Array.isArray(ghost)?ghost:[ghost]).forEach(m=>{m.transparent=true;m.opacity=0.42;m.depthWrite=false;(m as THREE.Material & {wireframe?:boolean}).wireframe=true;});const old=mesh.material;if(Array.isArray(old))old.forEach(m=>m.dispose());else old.dispose();mesh.material=ghost;mesh.userData.meshEditActive=true;mesh.userData.collisionEnabled=false;setMeshEditActive(true);setStatus('Mesh edit active. Collision flag paused; this viewport has no live physics simulation yet.');};
  const finishMeshEdit=(accept:boolean)=>{const backup=meshEditBackupRef.current;if(!backup)return;const mesh=backup.mesh;if(!accept){mesh.geometry.dispose();mesh.geometry=backup.geometry;}else{backup.geometry.dispose();mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();}const old=mesh.material;if(Array.isArray(old))old.forEach(m=>m.dispose());else old.dispose();mesh.material=backup.material;mesh.userData.meshEditActive=false;mesh.userData.collisionEnabled=true;meshEditBackupRef.current=null;setMeshEditActive(false);setStatus(accept?'Mesh changes applied. Solid display restored.':'Mesh changes cancelled and original geometry restored.');};
  const replaceEditedGeometry=(next:THREE.BufferGeometry)=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh||!meshEditActive){next.dispose();return;}mesh.geometry.dispose();mesh.geometry=next;mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setMeshGeometryRevision(value=>value+1);};
  const subdivideSelectedMesh=()=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const count=mesh.geometry.getAttribute('position').count;if(count*4>250000){setStatus('Subdivision stopped to protect browser memory. Reduce mesh density first.');return;}replaceEditedGeometry(subdivideMeshGeometry(mesh.geometry));setStatus('Subdivide complete: each triangle split into four.');}};
  const applyMeshScale=()=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;mesh.geometry.applyMatrix4(new THREE.Matrix4().makeScale(mesh.scale.x,mesh.scale.y,mesh.scale.z));mesh.scale.set(1,1,1);mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setMeshGeometryRevision(value=>value+1);setStatus('Object scale applied to mesh vertices.');};
  const weldSelectedMesh=()=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const next=BufferGeometryUtils.mergeVertices(mesh.geometry,0.0001);next.computeVertexNormals();replaceEditedGeometry(next);setStatus('Duplicate vertices welded.');}};
  const recalcMeshNormals=(flat:boolean)=>{const mesh=meshEditBackupRef.current?.mesh;if(mesh){const next=flat?mesh.geometry.toNonIndexed():BufferGeometryUtils.mergeVertices(mesh.geometry,0.0001);next.computeVertexNormals();replaceEditedGeometry(next);setStatus(flat?'Flat normals recalculated.':'Smooth normals recalculated.');}};
  const inflateMesh=(amount:number)=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;const next=mesh.geometry.clone();next.computeVertexNormals();const p=next.getAttribute('position'),n=next.getAttribute('normal');for(let i=0;i<p.count;i++)p.setXYZ(i,p.getX(i)+n.getX(i)*amount,p.getY(i)+n.getY(i)*amount,p.getZ(i)+n.getZ(i)*amount);p.needsUpdate=true;next.computeVertexNormals();replaceEditedGeometry(next);setStatus(amount>0?'Inflated mesh along vertex normals.':'Deflated mesh along vertex normals.');};
  const centerMeshOrigin=()=>{const mesh=meshEditBackupRef.current?.mesh;if(!mesh)return;mesh.geometry.computeBoundingBox();const center=mesh.geometry.boundingBox?.getCenter(new THREE.Vector3());if(!center)return;mesh.geometry.translate(-center.x,-center.y,-center.z);mesh.position.add(center.multiply(mesh.scale).applyQuaternion(mesh.quaternion));mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();setPosition({x:mesh.position.x,y:mesh.position.y,z:mesh.position.z});setStatus('Origin centered without moving the visible mesh.');};

  const updateTextStyle = (patch: Partial<typeof textStyle>) => { const next = { ...textStyle, ...patch }; setTextStyle(next); textStyleRef.current = next; const mesh = selectedRef.current; if (mesh?.userData.isText) { const canvas = mesh.userData.textCanvas as HTMLCanvasElement; const ctx = canvas.getContext('2d'); if (ctx) { ctx.clearRect(0,0,canvas.width,canvas.height); ctx.globalAlpha=next.opacity; ctx.fillStyle=next.color; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.font=`${next.italic?'italic ':''}${next.bold?'700 ':'400 '}${next.fontSize}px ${next.fontFamily}`; ctx.fillText((mesh.userData.textValue as string)||textValueRef.current,512,128,960); if(next.underline)ctx.fillRect(80,190,864,5); } (mesh.userData.textTexture as THREE.CanvasTexture).needsUpdate=true; } };

  const updateSelectedDimension = (axis: 'x' | 'y' | 'z', value: number) => {
    const mesh = selectedRef.current;
    if (!mesh || mesh.userData.locked || !Number.isFinite(value) || value <= 0) return;
    mesh.geometry.computeBoundingBox();
    const bounds = mesh.geometry.boundingBox;
    if (!bounds) return;
    const size = bounds.getSize(new THREE.Vector3());
    const current = axis === 'x' ? size.x * mesh.scale.x : axis === 'y' ? size.y * mesh.scale.y : size.z * mesh.scale.z;
    const factor = value / Math.max(current, 0.0001);
    if (axis === 'x') mesh.scale.x *= factor;
    if (axis === 'y') mesh.scale.y *= factor;
    if (axis === 'z') mesh.scale.z *= factor;
    mesh.updateMatrixWorld(true);
    const next = { ...inspector, length: axis === 'x' ? value : inspector.length, breadth: axis === 'z' ? value : inspector.breadth, height: axis === 'y' ? value : inspector.height };
    setInspector(next);
  };

  const updateSelectedMaterial = (patch: Partial<typeof inspector>) => {
    const mesh = selectedRef.current;
    if (!mesh || mesh.userData.locked) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (patch.color) {
      materials.forEach(material => {
        if ('color' in material) (material as THREE.Material & { color: THREE.Color }).color.set(patch.color!);
      });
      setInspector(current => ({ ...current, color: patch.color! }));
    }
    if (patch.opacity !== undefined) {
      materials.forEach(material => {
        material.opacity = patch.opacity!;
        material.transparent = patch.opacity! < 1;
        material.depthWrite = patch.opacity! >= 1;
        material.needsUpdate = true;
      });
      setInspector(current => ({ ...current, opacity: patch.opacity! }));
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

  const duplicateSelected = () => {
    const source = selectedRef.current;
    const scene = sceneRef.current;
    if (!source || !scene) return;
    if (source.userData.mergeOwner) {
      setStatus('Select the Boolean Union object itself before duplicating.');
      return;
    }
    const duplicateMaterial = Array.isArray(source.material)
      ? source.material.map(material => material.clone())
      : source.material.clone();
    const duplicate = new THREE.Mesh(source.geometry.clone(), duplicateMaterial);
    duplicate.position.copy(source.position);
    duplicate.quaternion.copy(source.quaternion);
    duplicate.scale.copy(source.scale);
    duplicate.rotation.order = source.rotation.order;
    duplicate.position.x += Math.max(0.75, source.geometry.boundingBox?.getSize(new THREE.Vector3()).x ?? 1);
    duplicate.name = source.name + ' copy';
    duplicate.userData = { ...source.userData };
    delete duplicate.userData.sourceParts;
    delete duplicate.userData.mergeOwner;
    duplicate.userData.isMergedMesh = false;
    duplicate.userData.locked = false;
    const sourceCanvas = (source.userData.textCanvas ?? source.userData.paintCanvas) as HTMLCanvasElement | undefined;
    if (sourceCanvas) {
      const canvas = document.createElement('canvas');
      canvas.width = sourceCanvas.width;
      canvas.height = sourceCanvas.height;
      canvas.getContext('2d')?.drawImage(sourceCanvas, 0, 0);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const materials = Array.isArray(duplicate.material) ? duplicate.material : [duplicate.material];
      materials.forEach(material => {
        if ('map' in material) {
          (material as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial).map = texture;
          material.needsUpdate = true;
        }
      });
      if (source.userData.isText) {
        duplicate.userData.textCanvas = canvas;
        duplicate.userData.textTexture = texture;
      } else {
        duplicate.userData.paintCanvas = canvas;
        duplicate.userData.paintTexture = texture;
      }
    }
    scene.add(duplicate);
    objectsRef.current.push(duplicate);
    selectedRef.current = duplicate;
    setSelectedName(duplicate.name);
    setIsTextSelected(Boolean(duplicate.userData.isText));
    setObjectCount(objectsRef.current.length);
    setStatus('Duplicated ' + source.name);
  };

  const toggleSelectedLock = () => {
    const mesh = selectedRef.current;
    if (!mesh) return;
    mesh.userData.locked = !mesh.userData.locked;
    setSelectedName(mesh.name);
    setStatus(mesh.userData.locked ? mesh.name + ' locked' : mesh.name + ' unlocked');
  };

  const deleteSelected = () => {
    const mesh = selectedRef.current;
    const scene = sceneRef.current;
    if (!mesh || !scene) return;
    if (mesh.userData.locked) { setStatus('Unlock this object before deleting it.'); return; }
    if (mesh.userData.mergeOwner) { setStatus('Select the Boolean Union result to remove this object.'); return; }
    scene.remove(mesh);
    mesh.traverse(item => {
      if (item instanceof THREE.Mesh || item instanceof THREE.LineSegments) {
        item.geometry.dispose();
        const materials = Array.isArray(item.material) ? item.material : [item.material];
        materials.forEach(material => material.dispose());
      }
    });
    const parts = mesh.userData.sourceParts as THREE.Mesh[] | undefined;
    parts?.forEach(part => {
      part.geometry.dispose();
      (Array.isArray(part.material) ? part.material : [part.material]).forEach(material => material.dispose());
    });
    objectsRef.current = objectsRef.current.filter(item => item !== mesh);
    selectedRef.current = null;
    setSelectedName('Nothing selected');
    setIsTextSelected(false);
    setObjectCount(objectsRef.current.length);
    setInspector({ length: 1, breadth: 1, height: 1, opacity: 1, color: '#ffffff' });
    setStatus('Object deleted');
    if (!objectsRef.current.some(item => item.userData.isMergedMesh)) {
      setMeshTabAvailable(false);
      setShowMeshTab(false);
      setMeshParts([]);
    }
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
        <div className="top-actions"><span className="save-state"><i /> Scene ready</span><button className="top-button" onClick={saveSceneFile}>Save Scene</button><button className="top-button" onClick={() => sceneFileInputRef.current?.click()}>Open Scene</button><button className="top-button" onClick={() => mergeObjects()}>Boolean Union</button>{meshTabAvailable && <button className={showMeshTab?'top-button mesh-tab-active':'top-button'} onClick={()=>setShowMeshTab(v=>!v)}>Mesh</button>}<button className="top-button primary-action" onClick={exportGLB}>Export .glb</button><button className="top-button" onClick={focusSelected}>Frame selected</button><button className="top-button" onClick={resetView}>Frame stage</button></div>
      </header>

      <section className="workspace">
        <aside className="left-panel">
          <div className="panel-heading">TOOLS <span>01</span></div>
          <button className={'tool-button ' + (tool === 'select' ? 'active' : '')} onClick={() => chooseTool('select')}><b>↖</b><span>Select</span><kbd>Q</kbd></button>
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
          <div className="stage-toolbar"><div><span className="stage-dot" /> <b>3D STAGE</b><span className="stage-sub">{cameraView === 'perspective' ? 'Perspective' : cameraView[0].toUpperCase() + cameraView.slice(1) + ' view'}</span></div><div className="stage-controls"><button className={cameraView === 'perspective' ? 'control-active' : ''} onClick={() => setCameraPreset('perspective')}>Persp</button><button className={cameraView === 'top' ? 'control-active' : ''} onClick={() => setCameraPreset('top')}>Top</button><button className={cameraView === 'front' ? 'control-active' : ''} onClick={() => setCameraPreset('front')}>Front</button><button className={cameraView === 'right' ? 'control-active' : ''} onClick={() => setCameraPreset('right')}>Right</button><button onClick={() => setShowGrid((v) => !v)} className={showGrid ? 'control-active' : ''}>▦ Grid</button><label className="mesh-toggle"><input type="checkbox" checked={showMesh} onChange={e=>setShowMesh(e.target.checked)}/> View Mesh</label><button onClick={resetView}>⌖ Focus</button><span className="stage-divider" /><span>XYZ</span></div></div>
          <div className="viewport-wrap" ref={hostRef} style={{ backgroundImage: showGrid ? undefined : 'none' }}><input ref={sceneFileInputRef} type="file" accept=".json,application/json" hidden onChange={event => { const file = event.target.files?.[0]; if (file) void loadSceneFile(file); event.target.value = ''; }} />
            {!showGrid && <div className="grid-off" />}
            {tool === 'add' && <div className="viewport-tip">＋ Click the stage to place a {shape}</div>}
            {tool === 'polygon' && <div className="viewport-tip">⬠ Click to add polygon corners · {polygonPointCount} points · Finish in Object Tools</div>}
            {tool === 'brush' && <div className="viewport-tip">✎ Drag on an object to paint</div>}{tool === 'text' && <div className="viewport-tip">T Click the stage to place text</div>}
             {selectedRef.current && <div ref={inspectorElementRef} className="floating-inspector" onPointerDown={event => event.stopPropagation()}>
               <div className="floating-inspector-head"><strong>{selectedName}</strong><span>{selectedRef.current.userData.locked ? 'LOCKED' : 'OBJECT'}</span></div><div className="floating-object-actions"><button onClick={duplicateSelected}>Duplicate</button><button onClick={toggleSelectedLock}>{selectedRef.current.userData.locked ? 'Unlock' : 'Lock'}</button><button className="danger-action" onClick={deleteSelected}>Delete</button></div>
               <div className="floating-inspector-grid">
                 <label>X · Length<input type="number" min="0.001" step="any" disabled={Boolean(selectedRef.current?.userData.locked)} value={dimensionDrafts.length} onChange={event => setDimensionDrafts(current => ({ ...current, length: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.length); if (dimensionDrafts.length.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('x', value); else setDimensionDrafts(current => ({ ...current, length: inspector.length.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
                 <label>Z · Breadth<input type="number" min="0.001" step="any" disabled={Boolean(selectedRef.current?.userData.locked)} value={dimensionDrafts.breadth} onChange={event => setDimensionDrafts(current => ({ ...current, breadth: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.breadth); if (dimensionDrafts.breadth.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('z', value); else setDimensionDrafts(current => ({ ...current, breadth: inspector.breadth.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
                 <label>Y · Height<input type="number" min="0.001" step="any" disabled={Boolean(selectedRef.current?.userData.locked)} value={dimensionDrafts.height} onChange={event => setDimensionDrafts(current => ({ ...current, height: event.target.value }))} onBlur={() => { const value = Number(dimensionDrafts.height); if (dimensionDrafts.height.trim() && Number.isFinite(value) && value > 0) updateSelectedDimension('y', value); else setDimensionDrafts(current => ({ ...current, height: inspector.height.toFixed(3) })); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></label>
               </div>
               <label className="floating-opacity"><span>Opacity <b>{Math.round(inspector.opacity*100)}%</b></span><input type="range" min="0" max="1" step="0.01" disabled={Boolean(selectedRef.current?.userData.locked)} value={inspector.opacity} onChange={event=>updateSelectedMaterial({opacity:Number(event.target.value)})}/></label>
               <label className="floating-color"><span>Color</span><input type="color" disabled={Boolean(selectedRef.current?.userData.locked)} value={inspector.color} onChange={event=>updateSelectedMaterial({color:event.target.value})}/></label>
             </div>}
          </div>
          <div className="stage-footer"><span>{status}</span><span>{objectCount} object{objectCount === 1 ? '' : 's'}</span><span>Orbit: drag · Zoom: wheel · Pan: right drag</span></div>
        </section>

        <aside className={"right-panel " + (mobileInspectorOpen ? "inspector-open" : "")}>
          {showMeshTab && meshTabAvailable && <div className="mesh-workspace"><div className="panel-heading">MESH WORKSPACE <span>EDIT</span></div><div className="mesh-target">{selectedRef.current?.userData.isMergedMesh?selectedName:selectedRef.current?.userData.mergeOwner?'Source part · '+selectedName:'Select the merged result or one of its source parts'}</div><div className="panel-heading">SOURCE PARTS <span>{meshParts.length}</span></div>{meshParts.map((part,index)=><button key={part.name+'-'+index} className="model-action" onClick={()=>selectMergedPart(index)}>◈ {part.name} · X {part.position.x.toFixed(2)} Y {part.position.y.toFixed(2)} Z {part.position.z.toFixed(2)}</button>)}{!meshEditActive?<><p className="panel-hint">Edit the fused geometry directly. The mesh becomes translucent and wireframed while you manipulate it.</p><button className="model-action" onClick={beginMeshEdit}>Manipulate Mesh</button></>:<><div className="mesh-edit-status">EDIT MODE · COLLISION FLAG PAUSED</div><div className="mesh-physics-note">Physics integration is not active in this viewport yet. Edit mode pauses the mesh collision flag and restores it on OK.</div><label className="mesh-vector-toggle"><input type="checkbox" checked={showMeshVectorPoints} onChange={event=>setShowMeshVectorPoints(event.target.checked)}/> <span><b>Mesh Vector Points</b><small>Show draggable corners, edge midpoints and face points</small></span></label><div className="panel-heading">TOPOLOGY</div><button className="model-action" onClick={subdivideSelectedMesh}>Subdivide ×4</button><button className="model-action" onClick={weldSelectedMesh}>Weld duplicate vertices</button><div className="panel-heading">SURFACE</div><button className="model-action" onClick={()=>recalcMeshNormals(false)}>Smooth shading / recalculate normals</button><button className="model-action" onClick={()=>recalcMeshNormals(true)}>Flat shading</button><div className="panel-heading">SCULPT</div><div className="mesh-action-row"><button className="paint-mode" onClick={()=>inflateMesh(0.035)}>Inflate +</button><button className="paint-mode" onClick={()=>inflateMesh(-0.035)}>Deflate −</button></div><div className="panel-heading">ORIGIN</div><button className="model-action" onClick={centerMeshOrigin}>Center origin</button><button className="model-action" onClick={applyMeshScale}>Apply object scale</button><div className="panel-divider"/><button className="model-action mesh-accept" onClick={()=>finishMeshEdit(true)}>OK · Apply mesh</button><button className="model-action" onClick={()=>finishMeshEdit(false)}>Cancel · Restore</button></>}<div className="panel-divider"/><button className="model-action" onClick={()=>setShowMeshTab(false)}>Back to Scene</button></div>}
          <div className="panel-heading">SCENE OUTLINER <span>{objectCount}</span></div>
          <div className="outliner-row"><span>▾</span><span className="collection-icon">▰</span><b>Scene Collection</b></div>
          <div className="outliner-row nested"><span>◉</span><span className="object-icon">▱</span><span>Stage</span></div>
          {objectsRef.current.length === 0 ? <p className="outliner-empty">No objects yet. Choose a primitive, then click the 3D stage.</p> : objectsRef.current.map((mesh) => <button type="button" className={'outliner-row nested outliner-object ' + (selectedName === mesh.name ? 'selected-row' : '')} key={mesh.uuid} onClick={() => { selectedRef.current = mesh; setIsTextSelected(Boolean(mesh.userData.isText)); setPosition({x:mesh.position.x,y:mesh.position.y,z:mesh.position.z}); if(mergeQueueRef.current.length&&!mesh.userData.isText&&!mergeQueueRef.current.includes(mesh)){pendingMergeRef.current=mesh;setMergePrompt({first:mergeQueueRef.current.map(m=>m.name).join(', '),second:mesh.name});} setSelectedName(mesh.name); const bounds = new THREE.Box3().setFromObject(mesh); const size = bounds.getSize(new THREE.Vector3()); const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial; setInspector({ length: Number(size.x.toFixed(3)), breadth: Number(size.z.toFixed(3)), height: Number(size.y.toFixed(3)), opacity: mat.opacity, color: '#' + mat.color.getHexString() }); setStatus('Selected ' + mesh.name); }}><span>◉</span><span className="object-icon">◇</span><span>{mesh.name}</span></button>)}
          <div className="panel-divider" />
          <div className="panel-heading">MODELING <span>04</span></div>
          <button className="model-action" onClick={() => mergeObjects()}>Boolean Union (fuse solids)</button>
          <p className="panel-hint">Combine primitives for simple low-poly models, such as a sun.</p>
          <div className="panel-divider" />
          <div className="panel-heading">COLOR & MATERIAL <span>05</span></div>
          <div className="panel-heading">ACTIVE MATERIAL COLOR</div>
          <div className="color-current"><span className="color-current-chip" style={{ background: color }} /><span>{color.toUpperCase()}</span><button className="choose-color-trigger" aria-expanded={showColorPicker} onClick={() => setShowColorPicker(v => !v)}>{showColorPicker ? 'Close' : 'Choose Color'}</button></div>
          {showColorPicker && <div className="paint-picker color-picker-popover">
            <div className="color-picker-head"><span>COLOR PICKER</span><input aria-label="Precise color selection" type="color" value={color} onChange={e => chooseColor(e.target.value)} /></div>
            <button type="button" className="color-field" aria-label="Choose saturation and brightness" style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hue},100%,50%))` }} onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); const rect = event.currentTarget.getBoundingClientRect(); const saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)); const value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)); chooseColor(hsvToHex(hue, saturation, value)); }} onPointerMove={event => { if (event.buttons !== 1) return; const rect = event.currentTarget.getBoundingClientRect(); const saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)); const value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)); chooseColor(hsvToHex(hue, saturation, value)); }} />
            <label className="hue-row">HUE <input aria-label="Hue" type="range" min="0" max="360" value={hue} onChange={event => { const next = Number(event.target.value); setHue(next); chooseColor(hsvToHex(next, 1, 1)); }} /></label>
            <div className="color-picker-foot"><span>Selected color</span><code>{color.toUpperCase()}</code></div>
          </div>}
          <div className="panel-divider" />
          <div className="panel-heading">SELECTION <span>07</span></div>
          <div className="selection-card"><span className="selection-glyph">◇</span><div><b>{selectedName}</b><small>{selectedName === 'Nothing selected' ? 'Click an object in the stage' : isTextSelected ? 'Text object · editable' : 'Mesh object · editable'}</small></div></div>
          <p className="panel-hint">Select tool: click an object to inspect it. Brush tool: drag to paint. Boolean Union fuses overlapping solids; GLB export saves visible models.</p>
        </aside>
      </section>
      <footer className="statusbar"><span><i className="status-live" /> READY</span><span>BLENDER-WEB · INTERACTIVE 3D STAGE</span><span>Three.js · WebGL</span></footer>
    </main>
  );
}
