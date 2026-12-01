import assert from 'node:assert/strict';
import test from 'node:test';
import { CodecError, decodePlanarImage, encodeImage, encodePlanarImage, loadCore } from './index.mjs';

for (const backend of ['js', 'wasm-gc']) {
  test(`${backend} validates the frame, scan order and sample count before planar packing`, async () => {
    const core = await loadCore({ backend });
    const frame = { width: 1, height: 1, bits: 8, components: [1, 2] };
    const input = [Uint16Array.of(1), Uint16Array.of(2)];
    const cases = [
      ['duplicate scan', { scans: [{ componentId: 1 }, { componentId: 1 }, { componentId: 2 }] }],
      ['repeated scan selector', { scans: [{ componentIds: [1, 1] }, 2] }],
      ['missing component', { scans: [1] }],
      ['empty scans', { scans: [] }],
      ['empty scan', { scans: [{ componentIds: [] }, 2] }],
      ['undeclared component', { scans: [1, 3] }],
      ['non-array scans', { scans: {} }],
      ['sparse scans', { scans: Array(2) }],
      ['sparse scan selectors', { scans: [{ componentIds: Array(2) }] }],
      ['duplicate frame component', { components: [1, 1] }],
      ['non-array components', { components: {} }],
      ['sparse components', { components: Array(2) }],
      ['two components with ILV=0', { scans: [{ componentIds: [1, 2], interleave: 0 }] }],
      ['one component with ILV=1', { scans: [{ componentId: 1, interleave: 1 }, 2] }],
      ['invalid interleave value', { scans: [{ componentIds: [1, 2], interleave: 3 }] }],
      ['ILV=2 component order', { scans: [{ componentIds: [2, 1], interleave: 2 }] }],
      ['zero width', { width: 0 }],
      ['fractional height', { height: 1.5 }],
      ['invalid precision', { bits: 1 }],
    ];
    const invalidArgument = (error) => error instanceof CodecError && error.code === 'InvalidArgument';
    for (const [label, overrides] of cases) {
      await assert.rejects(encodePlanarImage(core, { ...frame, ...overrides }, input), invalidArgument, label);
    }
    const { components, ...gray } = frame;
    await assert.rejects(encodePlanarImage(core, { ...gray, interleave: 1 }, input[0]), invalidArgument);
    for (const badInput of [Uint16Array.of(1), Uint16Array.of(1, 2, 3), [input[0]], [input[0], new Uint16Array()], Array(2)]) {
      await assert.rejects(encodePlanarImage(core, frame, badInput), invalidArgument);
    }

    class UnreadPlane extends Uint16Array {
      subarray() { assert.fail('Invalid frame must be rejected before reading plane rows'); }
    }
    const guardedInput = [UnreadPlane.of(1), UnreadPlane.of(2)];
    await assert.rejects(encodePlanarImage(core, {
      ...frame, scans: [{ componentIds: [1, 2] }, 1],
    }, guardedInput), invalidArgument);
    const resourceLimit = (error) => error instanceof CodecError && error.code === 'ResourceLimit';
    await assert.rejects(encodePlanarImage(core, { ...frame, interleave: 1 }, guardedInput, {
      limits: { maxPixels: 1 },
    }), resourceLimit);
    await assert.rejects(encodePlanarImage(core, { ...frame, width: 65536 }, input), resourceLimit);
    await assert.rejects(encodePlanarImage(core, { ...frame, height: 65536 }, input), resourceLimit);
    await assert.rejects(encodePlanarImage(core, frame, input, { deferHeight: true, limits: { maxMetadataBytes: 0 } }), resourceLimit);
  });

  test(`${backend} packs valid reordered, sampled and sample-interleaved scans`, async () => {
    const core = await loadCore({ backend });
    const planes = [[1, 5, 13, 7], [30, 20, 48, 0], [53, 60, 70, 94]].map((plane) => Uint16Array.from(plane));
    const sampled = [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [31, 32, 33, 34]].map((plane) => Uint16Array.from(plane));
    const frame = { width: 2, height: 2, bits: 8, components: [10, 80, 3] };
    const cases = [
      [{ ...frame, scans: [3, { componentId: 10 }, 80] }, planes, [...planes[2], ...planes[0], ...planes[1]]],
      [{ ...frame, interleave: 2 }, planes, [1, 30, 53, 5, 20, 60, 13, 48, 70, 7, 0, 94]],
      [{
        ...frame, width: 4, height: 3,
        components: [{ id: 10, hSampling: 2, vSampling: 2 }, 80],
        scans: [{ componentIds: [80, 10] }],
      }, sampled, [31, 32, 1, 2, 3, 4, 5, 6, 7, 8, 33, 34, 9, 10, 11, 12]],
    ];
    const options = { inputChunkSize: 7, outputChunkSize: 1 };
    for (const [scanFrame, input, expected] of cases) {
      const inScanOrder = Uint16Array.from(expected);
      const fromPlanes = await encodePlanarImage(core, scanFrame, input, options);
      const fromPacked = await encodePlanarImage(core, scanFrame, inScanOrder, options);
      const direct = await encodeImage(core, scanFrame, inScanOrder, options);
      assert.deepEqual(fromPlanes.bytes, direct.bytes);
      assert.deepEqual(fromPacked.bytes, direct.bytes);
      assert.equal(fromPlanes.hostConversionBufferBytes, inScanOrder.byteLength);
      assert.equal(fromPacked.hostConversionBufferBytes, 0);
      assert.equal(fromPlanes.stats.inputConsumed, inScanOrder.length);
      assert.deepEqual((await decodePlanarImage(core, fromPlanes.bytes, options)).planes, input);
    }
  });
}
