import type {
  ReferenceImageAnalysis,
  RigFitResult,
  SurfaceMatch,
  SurfaceRig,
} from '../editor/referenceRig';
import type { SurfaceHitRecord } from '../editor/surfaceTracker';

interface AdaptiveRigPanelProps {
  referenceImage: { name: string; dataUrl: string } | null;
  referenceAnalysis: ReferenceImageAnalysis | null;
  lastSurfaceHit: SurfaceHitRecord | null;
  surfaceHistory: readonly SurfaceHitRecord[];
  referenceMatch: SurfaceMatch | null;
  surfaceRig: SurfaceRig | null;
  rigFitResult: RigFitResult | null;
  show3DRigOverlay: boolean;
  show2DRigOverlay: boolean;
  onUploadReference: () => void;
  onClearReference: () => void;
  onToggle3DRigOverlay: (next: boolean) => void;
  onToggle2DRigOverlay: (next: boolean) => void;
  onFitSurfaceRig: () => void;
  onResetSurfaceRig: () => void;
  onClearSurfaceHistory: () => void;
  onConfirmFit: () => void;
}

export function ReferenceRigCanvas({
  referenceImage,
  analysis,
  showOverlay,
}: {
  referenceImage: { name: string; dataUrl: string };
  analysis: ReferenceImageAnalysis | null;
  showOverlay: boolean;
}) {
  const aspect = analysis ? Math.max(0.45, Math.min(2.2, analysis.aspect)) : 1;
  const nodes = analysis?.rig.nodes ?? [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const bounds = analysis?.contentBounds;

  return (
    <div className="rig-canvas-frame" style={{ aspectRatio: String(aspect) }}>
      <img src={referenceImage.dataUrl} alt={referenceImage.name} />
      {showOverlay && analysis && (
        <svg
          className="rig-svg-overlay"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-label="Reference Rig structural overlay"
        >
          {bounds && (
            <rect
              x={bounds.x * 100}
              y={bounds.y * 100}
              width={bounds.width * 100}
              height={bounds.height * 100}
              fill="rgba(82, 229, 160, 0.06)"
              stroke="#f0a36d"
              strokeWidth="0.65"
              strokeDasharray="2.2 1.6"
            />
          )}
          {nodes.map((node) => {
            if (!node.parentId) return null;
            const parent = nodeMap.get(node.parentId);
            if (!parent) return null;
            const isLandmark = node.id.startsWith('landmark-');
            return (
              <line
                key={`e-${node.id}`}
                x1={parent.x * 100}
                y1={parent.y * 100}
                x2={node.x * 100}
                y2={node.y * 100}
                stroke={isLandmark ? '#52e5a0' : 'rgba(115, 199, 255, 0.58)'}
                strokeWidth={isLandmark ? 0.55 : 0.35}
              />
            );
          })}
          {nodes.map((node) => {
            const isRoot = node.role === 'root';
            const isEndpoint = node.role === 'endpoint';
            const isAnchor = node.role === 'surface-anchor';
            return (
              <circle
                key={node.id}
                cx={node.x * 100}
                cy={node.y * 100}
                r={isRoot ? 1.85 : isEndpoint ? 1.25 : isAnchor ? 0.95 : 0.72}
                fill={
                  isRoot
                    ? '#ff6b6b'
                    : isEndpoint
                      ? '#52e5a0'
                      : isAnchor
                        ? '#ffb35c'
                        : '#73c7ff'
                }
                stroke="#0f141c"
                strokeWidth="0.25"
              >
                <title>
                  {node.id} ({node.role})
                </title>
              </circle>
            );
          })}
        </svg>
      )}
    </div>
  );
}

export function AdaptiveRigPanel(props: AdaptiveRigPanelProps) {
  const {
    referenceImage,
    referenceAnalysis,
    lastSurfaceHit,
    surfaceHistory,
    referenceMatch,
    surfaceRig,
    rigFitResult,
    show3DRigOverlay,
    show2DRigOverlay,
    onUploadReference,
    onClearReference,
    onToggle3DRigOverlay,
    onToggle2DRigOverlay,
    onFitSurfaceRig,
    onResetSurfaceRig,
    onClearSurfaceHistory,
    onConfirmFit,
  } = props;

  return (
    <div className="stack-panel rig-assistant-panel">
      <div className="panel-heading">
        ADAPTIVE RIGGING ASSISTANT <span>FEATURE</span>
      </div>
      <p className="panel-hint">
        Dual-rig architecture: the Reference Rig stays immutable while only the clicked
        Surface Rig adapts to aspect ratio and content bounds.
      </p>

      <div className="rig-action-row">
        <button className="part2-btn" onClick={onUploadReference}>
          {referenceImage ? 'Replace Reference' : 'Upload Reference'}
        </button>
        {referenceImage && (
          <button className="part2-btn danger-action" onClick={onClearReference}>
            Clear Ref
          </button>
        )}
      </div>

      <div className="rig-toggle-row">
        <label className="stack-check">
          <input
            type="checkbox"
            checked={show2DRigOverlay}
            onChange={(e) => onToggle2DRigOverlay(e.target.checked)}
          />
          2D Rig Skeleton
        </label>
        <label className="stack-check">
          <input
            type="checkbox"
            checked={show3DRigOverlay}
            onChange={(e) => onToggle3DRigOverlay(e.target.checked)}
          />
          3D Surface Rig
        </label>
      </div>

      {referenceImage ? (
        <div className="rig-card">
          <div className="rig-card-head">
            <strong>Reference Rig (Immutable)</strong>
            <span>{referenceAnalysis ? `${referenceAnalysis.rig.nodes.length} nodes` : 'Analyzing…'}</span>
          </div>
          <ReferenceRigCanvas
            referenceImage={referenceImage}
            analysis={referenceAnalysis}
            showOverlay={show2DRigOverlay}
          />
          {referenceAnalysis && (
            <div className="rig-kv-grid">
              <span>Template</span>
              <b>{referenceAnalysis.rig.template}</b>
              <span>Scope</span>
              <b>{referenceAnalysis.rig.scope}</b>
              <span>Dimensions</span>
              <b>
                {referenceAnalysis.width} × {referenceAnalysis.height}px
              </b>
              <span>Strategy</span>
              <b>{referenceAnalysis.mesh.strategy}</b>
              <span>Transparency</span>
              <b>{referenceAnalysis.transparent ? 'Alpha cutout' : 'Full frame'}</b>
              <span>Content Box</span>
              <b>
                {(referenceAnalysis.contentBounds.width * 100).toFixed(0)}% ×{' '}
                {(referenceAnalysis.contentBounds.height * 100).toFixed(0)}%
              </b>
            </div>
          )}
          {referenceAnalysis && referenceAnalysis.warnings.length > 0 && (
            <small className="rig-warning">{referenceAnalysis.warnings[0]}</small>
          )}
        </div>
      ) : (
        <div className="rig-empty-card">
          No reference image loaded. Upload a PNG, JPEG, WebP, or GIF to generate the
          75-node structural Reference Rig.
        </div>
      )}

      <div className="panel-divider" />
      <div className="panel-heading">
        SURFACE TRACKER <span>{surfaceHistory.length} HITS</span>
      </div>
      {lastSurfaceHit ? (
        <div className="rig-card">
          <div className="rig-card-head">
            <strong>{lastSurfaceHit.objectName}</strong>
            <span>{lastSurfaceHit.side.toUpperCase()}</span>
          </div>
          <div className="rig-kv-grid">
            <span>Face Index</span>
            <b>{lastSurfaceHit.faceIndex ?? 'N/A'}</b>
            <span>Local Pos</span>
            <b>{lastSurfaceHit.localPosition.map((v) => v.toFixed(2)).join(', ')}</b>
            <span>UV Coords</span>
            <b>
              {lastSurfaceHit.uv
                ? lastSurfaceHit.uv.map((v) => v.toFixed(2)).join(', ')
                : 'None'}
            </b>
            <span>Region</span>
            <b>
              {lastSurfaceHit.region.u.toFixed(2)}, {lastSurfaceHit.region.v.toFixed(2)},{' '}
              {lastSurfaceHit.region.w.toFixed(2)}
            </b>
          </div>
          <div className="rig-action-row" style={{ marginTop: 6 }}>
            <button className="part2-btn" onClick={onClearSurfaceHistory}>
              Clear History
            </button>
          </div>
        </div>
      ) : (
        <p className="outliner-empty">
          Click any mesh surface in the 3D viewport to capture face orientation, UV, and
          build its 25-node Surface Rig.
        </p>
      )}

      <div className="panel-divider" />
      <div className="panel-heading">
        SURFACE RIG FITTING <span>{surfaceRig ? `${surfaceRig.nodes.length} NODES` : 'IDLE'}</span>
      </div>
      {surfaceRig ? (
        <div className="rig-card">
          <div className="rig-kv-grid">
            <span>Surface Side</span>
            <b>{surfaceRig.side}</b>
            <span>Anchor (u,v)</span>
            <b>
              {surfaceRig.anchor.u.toFixed(2)}, {surfaceRig.anchor.v.toFixed(2)}
            </b>
            <span>Patch State</span>
            <b>{rigFitResult ? 'Fitted to Reference' : 'Base 5×5 Grid'}</b>
            {referenceMatch && (
              <>
                <span>Match Decision</span>
                <b>{referenceMatch.decision}</b>
                <span>Confidence</span>
                <b>{Math.round(referenceMatch.confidence * 100)}%</b>
              </>
            )}
            {rigFitResult && (
              <>
                <span>Scale (U × V)</span>
                <b>
                  {(rigFitResult.scale.u * 100).toFixed(1)}% ×{' '}
                  {(rigFitResult.scale.v * 100).toFixed(1)}%
                </b>
                <span>Bounds U</span>
                <b>
                  {rigFitResult.surfaceRig.bounds.u0.toFixed(2)} →{' '}
                  {rigFitResult.surfaceRig.bounds.u1.toFixed(2)}
                </b>
                <span>Bounds V</span>
                <b>
                  {rigFitResult.surfaceRig.bounds.v0.toFixed(2)} →{' '}
                  {rigFitResult.surfaceRig.bounds.v1.toFixed(2)}
                </b>
              </>
            )}
          </div>
          {rigFitResult && <small className="rig-hint">{rigFitResult.reason}</small>}
          <div className="rig-action-row" style={{ marginTop: 8 }}>
            <button
              className="part2-btn"
              disabled={!referenceAnalysis}
              onClick={onFitSurfaceRig}
            >
              Fit Surface Rig
            </button>
            <button className="part2-btn" onClick={onResetSurfaceRig}>
              Reset 5×5
            </button>
          </div>
          {rigFitResult && (
            <button
              className="model-action mesh-accept"
              style={{ marginTop: 6 }}
              onClick={onConfirmFit}
            >
              Confirm Rig Alignment
            </button>
          )}
        </div>
      ) : (
        <p className="outliner-empty">
          No active Surface Rig yet. Select an object on the stage to generate one.
        </p>
      )}
    </div>
  );
}
