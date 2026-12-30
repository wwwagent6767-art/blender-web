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
  create(template: ReferenceRig['template'], scope: ReferenceScope): ReferenceRig {
    return makeRig(template, scope);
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
  const nodes: ReferenceRigNode[] = [
    { id: 'root', role: 'root', x: 0.5, y: 0.5, parentId: null },
    { id: 'upper', role: 'joint', x: 0.5, y: 0.28, parentId: 'root' },
    { id: 'lower', role: 'joint', x: 0.5, y: 0.72, parentId: 'root' },
    { id: 'left-anchor', role: 'surface-anchor', x: 0.2, y: 0.5, parentId: 'root' },
    { id: 'right-anchor', role: 'surface-anchor', x: 0.8, y: 0.5, parentId: 'root' },
    { id: 'top-anchor', role: 'endpoint', x: 0.5, y: 0.05, parentId: 'upper' },
    { id: 'bottom-anchor', role: 'endpoint', x: 0.5, y: 0.95, parentId: 'lower' },
  ];
  return { id: 'default-reference-rig', template, scope, nodes, confidence: 0.2, requiresConfirmation: true };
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
        const rig = new DefaultRigApplier().create(template, scope);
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
