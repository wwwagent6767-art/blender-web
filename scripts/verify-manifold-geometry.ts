import assert from 'node:assert/strict';
import * as THREE from 'three';
import { inspectManifoldGeometry } from '../src/geometry/ManifoldGeometry';

const solid = new THREE.SphereGeometry(1, 24, 16);
const solidReport = await inspectManifoldGeometry(solid);
assert.equal(solidReport.engine, 'manifold-3d-wasm');
assert.equal(solidReport.valid, true, 'A closed sphere should be accepted as a solid.');
assert(solidReport.triangleCount > 0, 'The solid report should include triangles.');
assert(solidReport.vertexCount > 0, 'The solid report should include vertices.');
assert((solidReport.volume ?? 0) > 0, 'A closed sphere should have positive volume.');
solid.dispose();

const openSurface = new THREE.PlaneGeometry(2, 2, 2, 2);
const openReport = await inspectManifoldGeometry(openSurface);
assert.equal(openReport.valid, false, 'An open plane must not be misreported as a closed solid.');
openSurface.dispose();

console.log('PASS Manifold WASM solid validation and open-surface rejection');
