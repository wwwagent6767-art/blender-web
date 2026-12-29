import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runEngineVerificationSuite } from '../src/verification/EngineVerificationSuite';

// Minimal Node FileReader polyfill for Three.js GLTFExporter binary parsing in headless Node
if (typeof globalThis.FileReader === 'undefined') {
  class HeadlessFileReader {
    public result: ArrayBuffer | string | null = null;
    public onloadend: ((ev: unknown) => void) | null = null;
    public onload: ((ev: unknown) => void) | null = null;
    public onerror: ((ev: unknown) => void) | null = null;

    public readAsArrayBuffer(blob: Blob): void {
      blob
        .arrayBuffer()
        .then((buf) => {
          this.result = buf;
          this.onload?.({});
          this.onloadend?.({});
        })
        .catch((err) => {
          this.onerror?.(err);
        });
    }

    public readAsDataURL(blob: Blob): void {
      blob
        .arrayBuffer()
        .then((buf) => {
          const base64 = Buffer.from(buf).toString('base64');
          const mime = blob.type || 'application/octet-stream';
          this.result = `data:${mime};base64,${base64}`;
          this.onload?.({});
          this.onloadend?.({});
        })
        .catch((err) => {
          this.onerror?.(err);
        });
    }
  }
  (globalThis as unknown as Record<string, unknown>).FileReader = HeadlessFileReader;
}

if (typeof globalThis.ProgressEvent === 'undefined') {
  class HeadlessProgressEvent {
    public readonly type: string;
    public readonly lengthComputable: boolean;
    public readonly loaded: number;
    public readonly total: number;
    constructor(
      type: string,
      init?: { lengthComputable?: boolean; loaded?: number; total?: number }
    ) {
      this.type = type;
      this.lengthComputable = init?.lengthComputable ?? false;
      this.loaded = init?.loaded ?? 0;
      this.total = init?.total ?? 0;
    }
  }
  (globalThis as unknown as Record<string, unknown>).ProgressEvent = HeadlessProgressEvent;
}

async function main(): Promise<void> {
  const havokWasmPath = resolve(
    process.cwd(),
    'node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm'
  );
  const havokWasmBinary = new Uint8Array(readFileSync(havokWasmPath));

  const report = await runEngineVerificationSuite({
    havokWasmBinary,
    enableTheatreStudio: false,
  });

  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
