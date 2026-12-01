import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createOracle } from '../../scripts/oracle.mjs';
import { readPnmHeader } from '../../web/ppm.mjs';

const [downloads, nasa, custom] = process.argv.slice(2);
if (!downloads || !nasa || !custom) throw new Error('Usage: node verify-reference.mjs DOWNLOADS NASA_PGM CUSTOM_PGM');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const oracle = await createOracle();
const results = [];
try {
  for (const name of ['nasa-lossless', 'nasa-near', 'custom-lossless', 'custom-near']) {
    const input = await readFile(name.startsWith('nasa') ? nasa : custom);
    const { width, height, sampleBytes, position } = await readPnmHeader(new Blob([input]), 'P5');
    const wire = await readFile(join(downloads, name + '.jls'));
    const sidecar = JSON.parse(await readFile(join(downloads, name + '.raster.json')));
    assert.equal(hash(wire), sidecar.codestream.sha256);
    assert.equal(hash(input), sidecar.original.sha256);
    const { frame, pixels } = oracle.decode(wire);
    assert.equal(frame.width, width);
    assert.equal(frame.height, height);
    assert.equal(frame.near, sidecar.codec.near);
    assert.equal(pixels.length, width * height);
    const reconstructed = Buffer.alloc(pixels.length * 2);
    let maxError = 0;
    for (let i = 0; i < pixels.length; i++) {
      const sample = sampleBytes === 1 ? input[position + i] : input.readUInt16BE(position + 2 * i);
      maxError = Math.max(maxError, Math.abs(sample - pixels[i]));
      reconstructed.writeUInt16LE(pixels[i], 2 * i);
    }
    assert.ok(maxError <= sidecar.codec.near, name);
    const sha256 = hash(reconstructed);
    assert.equal(sha256, sidecar.reconstruction.sha256, name);
    results.push({ name, near: frame.near, samples: pixels.length, maxError, reconstructionSha256: sha256,
      wireSha256: hash(wire), originalSha256: hash(input) });
  }
} finally {
  oracle.close();
}
console.log(JSON.stringify({ status: 'passed', oracle: 'CharLS Wasm 0.10.0 live direct decode', cases: results }, null, 2));
