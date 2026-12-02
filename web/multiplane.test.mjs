import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { encodeStream, inspectStream, loadCore } from '../sdk/index.mjs';
import { makeMultiplaneSample, openMultiplaneSample } from './multiplane-sample.mjs';

const output = process.env.MOONJLS_MULTIPLANE_NODE_OUTPUT;
const data = async (value) => value instanceof Blob ? Buffer.from(await value.arrayBuffer()) : value;
const sha = async (value) => createHash('sha256').update(await data(value)).digest('hex');

for (const backend of ['js', 'wasm-gc']) {
  test(`${backend} verifies and exports the exact mixed-scan demonstration`, async () => {
    const file = makeMultiplaneSample();
    const core = await loadCore({ backend });
    const job = { abort: new AbortController(), stages: { encode: 'passed', decode: 'passed', compare: 'passed' },
      componentStats: Array.from({ length: 3 }, () => ({ verified: 0, maxError: 0 })) };
    const opened = openMultiplaneSample(file, core);
    const wire = [];
    const encoded = await encodeStream(core, { frame: opened.frame, read: opened.read,
      onBytes: (bytes) => wire.push(bytes), inputChunkSize: 1024, outputChunkSize: 21 });
    const artifact = new Blob(wire, { type: 'image/jls' });
    job.outputBytes = artifact.size;
    const decoded = await inspectStream(core, await data(artifact), { trailing: 'reject', inputChunkSize: 23,
      onRow(row, y, _frame, _stats, _preset, meta) {
        opened.append(y, row, meta);
        const source = opened.row(y, meta.componentIndex);
        const info = job.componentStats[meta.componentIndex];
        for (let i = 0; i < row.length; i++) info.maxError = Math.max(info.maxError, Math.abs(row[i] - source[i]));
        info.verified += row.length;
      } });
    const result = { ...decoded, jlsBytes: encoded.stats.outputProduced };
    const archive = await opened.finalize(job, result, artifact, sha);
    const sidecar = JSON.parse(await archive.blob.text());
    assert.deepEqual(sidecar.codec.sofOrder, [11, 4, 19]);
    assert.deepEqual(sidecar.codec.scans.map(({ near }) => near), [2, 0]);
    assert.deepEqual(sidecar.codec.sofOrder.map(id => sidecar.components[id].nearLimit), [2, 3, 0]);
    assert.deepEqual(sidecar.codec.sofOrder.map(id => sidecar.components[id].originalComparison.maxSampleError), [2, 2, 0]);
    assert.equal(sidecar.codestream.sha256, await sha(artifact));
    assert.equal(archive.report.sidecar.sha256, await sha(archive.blob));
    if (output) {
      const folder = join(output, backend);
      await mkdir(folder, { recursive: true });
      for (const { name, blob } of [...archive.files, { name: 'planes.jls', blob: artifact },
        { name: 'planes.raster.json', blob: archive.blob }]) {
        await writeFile(join(folder, name), await data(blob), { flag: 'wx' });
      }
    }
  });
}
