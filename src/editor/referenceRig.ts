import type { SurfaceHitRecord, SurfaceSide } from './surfaceTracker';

export type ReferenceScope = 'partial' | 'regional' | 'full' | 'unknown';
export type RigNodeRole = 'root' | 'joint' | 'endpoint' | 'surface-anchor';

export interface ReferenceRigNode {
  id: string;
  role: RigNodeRole;
  x: number;
  y: number;
  parentId: string | null;
}

export interface ReferenceRig {
  id: string;
  template: 'portrait' | 'landscape' | 'square' | 'transparent-subject';
  scope: ReferenceScope;
  nodes: ReferenceRigNode[];
  confidence: number;
  requiresConfirmation: true;
}

export interface ReferenceMeshPlan {
  imageAspect: number;
  normalizedBounds: { x: number; y: number; width: number; height: number };
  uvRange: { u0: number; v0: number; u1: number; v1: number };
  strategy: 'surface-patch' | 'regional-patch' | 'whole-surface-candidate';
  safeToAutoApply: false;
}

export interface ReferenceImageAnalysis {
  width: number;
  height: number;
  aspect: number;
  transparent: boolean;
  contentBounds: { x: number; y: number; width: number; height: number };
  rig: ReferenceRig;
  mesh: ReferenceMeshPlan;
  warnings: string[];
}

export interface SurfaceMatch {
  matchedSide: SurfaceSide;
  scope: ReferenceScope;
  confidence: number;
  decision: 'candidate' | 'needs-confirmation' | 'reject';
  reason: string;
}

export class DefaultRigApplier {
  create(template: ReferenceRig['template'], scope: ReferenceScope, bounds?: ReferenceImageAnalysis['contentBounds']): ReferenceRig {
    return createDetailedReferenceRig(template, scope, bounds);
  }
}

export class DefaultMeshApplier {
  create(analysis: Pick<ReferenceImageAnalysis, 'aspect' | 'contentBounds' | 'rig'>): ReferenceMeshPlan {
    return {
      imageAspect: analysis.aspect,
      normalizedBounds: analysis.contentBounds,
      uvRange: { u0: 0, v0: 0, u1: 1, v1: 1 },
      strategy: analysis.rig.scope === 'partial' ? 'surface-patch' : analysis.rig.scope === 'regional' ? 'regional-patch' : 'whole-surface-candidate',
      safeToAutoApply: false,
    };
  }
}

function makeRig(template: ReferenceRig['template'], scope: ReferenceScope): ReferenceRig {
  return createDetailedReferenceRig(template, scope);
}

export interface SurfaceRigNode {
  id: string;
  role: RigNodeRole;
  x: number;
  y: number;
  parentId: string | null;
}

export interface SurfaceRig {
  id: string;
  objectId: string;
  side: SurfaceSide;
  anchor: { u: number; v: number };
  /** Normalized bounds on the clicked surface. Reference Rig never changes during fitting. */
  bounds: { u0: number; v0: number; u1: number; v1: number };
  nodes: SurfaceRigNode[];
  sourceFaceIndex: number | null;
  fit: { scaleU: number; scaleV: number; fittedToReferenceRigId: string | null };
}

export interface RigFitResult {
  referenceRigId: string;
  surfaceRig: SurfaceRig;
  referenceBounds: { width: number; height: number };
  surfaceBounds: { width: number; height: number };
  scale: { u: number; v: number };
  decision: 'fitted' | 'needs-confirmation' | 'shape-mismatch-fitted';
  shapeMismatch: boolean;
  referenceCrop: { u0: number; v0: number; u1: number; v1: number };
  reason: string;
}

/** Creates a detailed normalized reference skeleton. It is a structural scaffold, not semantic anatomy. */
export function createDetailedReferenceRig(
  template: ReferenceRig['template'],
  scope: ReferenceScope,
  contentBounds: ReferenceImageAnalysis['contentBounds'] = { x: 0, y: 0, width: 1, height: 1 },
): ReferenceRig {
  const nodes: ReferenceRigNode[] = [
    { id: 'root', role: 'root', x: 0.5, y: 0.5, parentId: null },
  ];
  const rows = 9;
  const columns = 7;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const id = `grid-${row}-${column}`;
      const parentId = row === 0 ? 'root' : `grid-${row - 1}-${column}`;
      nodes.push({
        id,
        role: column === 0 || column === columns - 1 || row === 0 || row === rows - 1 ? 'surface-anchor' : 'joint',
        x: contentBounds.x + (column / (columns - 1)) * contentBounds.width,
        y: contentBounds.y + (row / (rows - 1)) * contentBounds.height,
        parentId,
      });
    }
  }
  const centerColumn = Math.floor(columns / 2);
  const landmarks = [
    ['top', centerColumn, 0], ['upper-center', centerColumn, 2],
    ['center', centerColumn, 4], ['lower-center', centerColumn, 6],
    ['bottom', centerColumn, 8], ['left-mid', 0, 4], ['right-mid', 6, 4],
    ['upper-left', 1, 2], ['upper-right', 5, 2], ['lower-left', 1, 6], ['lower-right', 5, 6],
  ] as const;
  for (const [id, column, row] of landmarks) {
    nodes.push({
      id: `landmark-${id}`, role: 'endpoint',
      x: contentBounds.x + (column / (columns - 1)) * contentBounds.width,
      y: contentBounds.y + (row / (rows - 1)) * contentBounds.height,
      parentId: `grid-${row}-${column}`,
    });
  }
  return {
    id: 'default-reference-rig', template, scope, nodes,
    confidence: 0.2, requiresConfirmation: true,
  };
}


/** Returns the centered UV crop needed to fit an image into an existing rig aspect without deforming the rig. */
export function getCenteredReferenceCrop(imageAspect: number, rigAspect: number): { u0: number; v0: number; u1: number; v1: number } {
  const image = Math.max(1e-4, Number.isFinite(imageAspect) ? imageAspect : 1);
  const rig = Math.max(1e-4, Number.isFinite(rigAspect) ? rigAspect : 1);
  if (image > rig) {
    const width = rig / image;
    const inset = (1 - width) / 2;
    return { u0: inset, v0: 0, u1: 1 - inset, v1: 1 };
  }
  if (image < rig) {
    const height = image / rig;
    const inset = (1 - height) / 2;
    return { u0: 0, v0: inset, u1: 1, v1: 1 - inset };
  }
  return { u0: 0, v0: 0, u1: 1, v1: 1 };
}

export class SurfaceRigApplier {
  create(hit: SurfaceHitRecord): SurfaceRig {
    const anchor = hit.uv
      ? { u: clamp01(hit.uv[0]), v: clamp01(1 - hit.uv[1]) }
      : surfaceAnchorFromRegion(hit);
    const nodes: SurfaceRigNode[] = [];
    const rows = 5;
    const columns = 5;
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        nodes.push({
          id: `surface-${row}-${column}`,
          role: row === 0 || row === rows - 1 || column === 0 || column === columns - 1 ? 'surface-anchor' : 'joint',
          x: column / (columns - 1),
          y: row / (rows - 1),
          parentId: row === 0 ? null : `surface-${row - 1}-${column}`,
        });
      }
    }
    return {
      id: `surface-rig-${hit.objectId}-${hit.timestamp}`,
      objectId: hit.objectId,
      side: hit.side,
      anchor,
      bounds: { u0: 0, v0: 0, u1: 1, v1: 1 },
      nodes,
      sourceFaceIndex: hit.faceIndex,
      fit: { scaleU: 1, scaleV: 1, fittedToReferenceRigId: null },
    };
  }

  fit(reference: ReferenceRig, mesh: ReferenceMeshPlan, surface: SurfaceRig, targetAspect?: number): RigFitResult {
    const imageWidth = Math.max(1e-4, mesh.normalizedBounds.width * mesh.imageAspect);
    const imageHeight = Math.max(1e-4, mesh.normalizedBounds.height);
    const aspect = imageWidth / imageHeight;
    const safeTargetAspect = Math.max(1e-4, targetAspect !== undefined && Number.isFinite(targetAspect) ? targetAspect : aspect);
    const shapeMismatch = Math.abs(Math.log(aspect / safeTargetAspect)) > 0.12;
    const referenceCrop = getCenteredReferenceCrop(aspect, safeTargetAspect);
    let width = 1;
    let height = 1;
    if (safeTargetAspect >= 1) height = 1 / safeTargetAspect;
    else width = safeTargetAspect;
    // Keep the clicked point as the centre of the fitted patch; clamp the patch to the surface.
    const centerU = clampRange(surface.anchor.u, width / 2, 1 - width / 2);
    const centerV = clampRange(surface.anchor.v, height / 2, 1 - height / 2);
    const bounds = {
      u0: centerU - width / 2, v0: centerV - height / 2,
      u1: centerU + width / 2, v1: centerV + height / 2,
    };
    const fittedNodes = surface.nodes.map(node => ({
      ...node,
      x: bounds.u0 + node.x * width,
      y: bounds.v0 + node.y * height,
    }));
    const fittedSurface: SurfaceRig = {
      ...surface,
      bounds,
      nodes: fittedNodes,
      fit: { scaleU: width, scaleV: height, fittedToReferenceRigId: reference.id },
    };
    const uncertain = reference.scope === 'unknown' || surface.side === 'unknown';
    return {
      referenceRigId: reference.id,
      surfaceRig: fittedSurface,
      referenceBounds: { width: imageWidth, height: imageHeight },
      surfaceBounds: { width, height },
      scale: { u: width, v: height },
      decision: uncertain ? 'needs-confirmation' : shapeMismatch ? 'shape-mismatch-fitted' : 'fitted',
      shapeMismatch,
      referenceCrop,
      reason: uncertain
        ? 'The surface rig was fitted structurally, but ambiguous image scope or surface orientation requires confirmation.'
        : shapeMismatch
          ? 'The reference shape differs from the existing rig. The rig proportions were preserved and the reference image is center-cropped to fit; no rig deformation was applied.'
          : 'Reference proportions match the existing rig. The rig was fitted without non-uniform deformation.',
    };
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0.5));
}

function clampRange(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function surfaceAnchorFromRegion(hit: SurfaceHitRecord): { u: number; v: number } {
  if (hit.side === 'top' || hit.side === 'bottom') return { u: clamp01(hit.region.u), v: clamp01(hit.region.w) };
  if (hit.side === 'left' || hit.side === 'right') return { u: clamp01(hit.region.w), v: clamp01(hit.region.v) };
  return { u: clamp01(hit.region.u), v: clamp01(hit.region.v) };
}

export function analyzeReferenceImage(dataUrl: string): Promise<ReferenceImageAnalysis> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const width = Math.max(1, Math.min(image.naturalWidth, 512));
        const height = Math.max(1, Math.min(image.naturalHeight, 512));
        canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Canvas analysis is unavailable');
        context.drawImage(image, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        let minX = width, minY = height, maxX = -1, maxY = -1, transparentPixels = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const alpha = pixels[(y * width + x) * 4 + 3];
          if (alpha < 250) transparentPixels++;
          if (alpha > 8) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
        }
        const hasAlphaBounds = maxX >= minX && maxY >= minY;
        const bounds = hasAlphaBounds
          ? { x: minX / width, y: minY / height, width: (maxX - minX + 1) / width, height: (maxY - minY + 1) / height }
          : { x: 0, y: 0, width: 1, height: 1 };
        const aspect = image.naturalWidth / Math.max(1, image.naturalHeight);
        const transparent = transparentPixels > width * height * 0.01;
        const template: ReferenceRig['template'] = transparent ? 'transparent-subject' : aspect > 1.2 ? 'landscape' : aspect < 0.82 ? 'portrait' : 'square';
        const occupancy = bounds.width * bounds.height;
        const scope: ReferenceScope = transparent && occupancy < 0.68 ? 'partial' : occupancy > 0.9 ? 'unknown' : 'regional';
        const rig = new DefaultRigApplier().create(template, scope, bounds);
        const warnings = ['Automatic pixel analysis does not identify anatomy or semantic parts such as a left hand.'];
        if (!transparent) warnings.push('The image has no useful transparent subject boundary; content bounds use the full image.');
        if (scope === 'unknown') warnings.push('Image scope is ambiguous. Do not apply it to a whole object without confirmation.');
        resolve({
          width: image.naturalWidth, height: image.naturalHeight, aspect, transparent,
          contentBounds: bounds, rig,
          mesh: new DefaultMeshApplier().create({ aspect, contentBounds: bounds, rig }),
          warnings,
        });
      } catch (error) { reject(error); }
    };
    image.onerror = () => reject(new Error('Reference image could not be decoded'));
    image.src = dataUrl;
  });
}

export function matchReferenceToSurface(analysis: ReferenceImageAnalysis, hit: SurfaceHitRecord | null): SurfaceMatch {
  if (!hit) return { matchedSide: 'unknown', scope: analysis.rig.scope, confidence: 0, decision: 'reject', reason: 'Select a surface first.' };
  if (hit.side === 'unknown') return { matchedSide: hit.side, scope: analysis.rig.scope, confidence: 0.15, decision: 'needs-confirmation', reason: 'Surface orientation is unknown.' };
  if (analysis.rig.scope === 'unknown') return { matchedSide: hit.side, scope: 'unknown', confidence: 0.25, decision: 'needs-confirmation', reason: 'Image scope is ambiguous; whole-object application is unsafe.' };
  const confidence = analysis.rig.scope === 'partial' ? 0.72 : 0.58;
  return {
    matchedSide: hit.side, scope: analysis.rig.scope, confidence,
    decision: 'needs-confirmation',
    reason: analysis.rig.scope === 'partial'
      ? 'Partial-image rig candidate is constrained to the clicked surface side; anatomical left/right still requires user confirmation.'
      : 'Regional image candidate is aligned to the clicked surface; confirm the intended coverage before mapping.',
  };
}
