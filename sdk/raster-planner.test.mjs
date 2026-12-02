import assert from 'node:assert/strict';
import test from 'node:test';
import { CodecError, loadCore } from './index.mjs';

const request = {
  width: 144, height: 111, bits: 16, maxval: 65535,
  components: [
    { id: 11, scale: '-0.25', offset: '275', epsilon: '0.74999999999999' },
    { id: 4, scale: '0.5', offset: '-100', epsilon: '1.5' },
    { id: 19, scale: '1.5', offset: '0', epsilon: '0' },
  ],
  manual: [{ componentIds: [11, 4], interleave: 2 }, { componentIds: [19], interleave: 0 }],
};

test('JS and Wasm GC return the same exact scan plans', async () => {
  const js = await loadCore({ backend: 'js' });
  const wasm = await loadCore({ backend: 'wasm-gc' });
  const plans = js.planRasterScans(request);
  assert.deepEqual(wasm.planRasterScans(request), plans);
  assert.deepEqual(plans.map((plan) => plan.id),
    ['p-0-2-11_0-3-4_0-0-19', 'p-1-0-11-4-19', 'p-2-0-11-4-19', 'p-2-2-11-4_0-0-19']);
  assert.deepEqual(plans.at(-1), {
    id: 'p-2-2-11-4_0-0-19', strategy: 'manual',
    scans: [
      { componentIds: [11, 4], interleave: 2, pointTransform: 0, near: 2, limitingComponentIds: [11] },
      { componentIds: [19], interleave: 0, pointTransform: 0, near: 0, limitingComponentIds: [19] },
    ],
    components: [
      { id: 11, nearLimit: 2, actualNear: 2, physicalErrorBound: '0.5' },
      { id: 4, nearLimit: 3, actualNear: 2, physicalErrorBound: '1' },
      { id: 19, nearLimit: 0, actualNear: 0, physicalErrorBound: '0' },
    ],
  });
});

for (const backend of ['js', 'wasm-gc']) {
  test(`${backend} rejects invalid inputs and keeps a valid manual line order`, async () => {
    const core = await loadCore({ backend });
    const first = request.components[0];
    const rest = request.components.slice(1);
    const invalidArgument = (error) => error instanceof CodecError && error.code === 'InvalidArgument';
    for (const change of [
      { width: -1 }, { height: 7.5 }, { bits: 9 },
      { components: [{ ...first, id: 19 }, ...rest] },
      { components: [{ ...first, scale: -0.25 }, ...rest] },
      { components: [{ ...first, scale: '0' }, ...rest] },
      { components: [{ ...first, epsilon: '-1' }, ...rest] },
      { components: [{ ...first, height: 7 }, ...rest] },
      { manual: [{ componentIds: [11, 4, 19], interleave: 3 }] },
      { manual: [{ componentIds: [11, 4, 19], interleave: 2, near: -1 }] },
      { manual: [{ componentIds: [11, 4, 19], interleave: 2, near: 256 }] },
      { manual: [{ componentIds: [4, 11, 19], interleave: 2 }] },
    ]) assert.throws(() => core.planRasterScans({ ...request, ...change }), invalidArgument);
    assert.throws(() => core.planRasterScans({ ...request, width: 65535, height: 65535 }),
      (error) => error instanceof CodecError && error.code === 'ResourceLimit');
    const plans = core.planRasterScans({ ...request,
      manual: [{ componentIds: [4, 11, 19], interleave: 1 }] });
    assert.deepEqual(plans.at(-1).scans[0].componentIds, [4, 11, 19]);
  });
}
