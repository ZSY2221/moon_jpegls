import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { decodeStream, encodeImage, loadCore } from '../sdk/index.mjs';

const { values } = parseArgs({ options: { 'fixture-directory': { type: 'string' } } });
const limit = 32 * 1024 * 1024;
const width = 2048;
const inputChunkSize = 4096;
const frame = { width, height: 1, bits: 16, near: 0 };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const jsCore = await loadCore({ backend: 'js' });
const rowsByLength = new Map();
let pair;

// RST at every row resets all predictors and coding contexts. Find two independently
// encoded rows one byte apart so the exact total needs neither fill nor bogus entropy.
for (let seed = 1; seed <= 64 && !pair; seed++) {
  let state = seed;
  const samples = Uint16Array.from({ length: width }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 16;
  });
  const { bytes } = await encodeImage(jsCore, frame, samples);
  const sos = Buffer.from(bytes).indexOf(Buffer.from([0xff, 0xda]));
  assert.ok(sos > 0);
  const entropy = bytes.slice(sos + 2 + ((bytes[sos + 2] << 8) | bytes[sos + 3]), -2);
  const raw = Buffer.alloc(width * 2);
  samples.forEach((sample, x) => raw.writeUInt16LE(sample, x * 2));
  const row = { seed, entropy, raw };
  for (const difference of [-1, 1]) {
    const other = rowsByLength.get(entropy.length + difference);
    if (other) {
      pair = difference < 0 ? [other, row] : [row, other];
      break;
    }
  }
  rowsByLength.set(entropy.length, row);
}
assert.ok(pair, 'Could not construct consecutive valid entropy sizes');

const [short, long] = pair;
const header = Buffer.from('ffd8fff7000b100000080001011100ffdd00040001ffda0008010100000000', 'hex');
const dnlAndEoi = 8;
const shortCost = short.entropy.length + 2;
// The last row has no RST, DNL counts towards the cap, and EOI does not.
const rowCount = Math.floor((limit - 4) / shortCost);
const longerRowsAtLimit = limit - 4 - rowCount * shortCost;
assert.ok(longerRowsAtLimit > 1 && longerRowsAtLimit < rowCount - 1);
assert.ok(rowCount <= 65535 && rowCount * width <= 100_000_000);

function fixture(delta) {
  const longerRows = longerRowsAtLimit + delta;
  const wire = Buffer.alloc(header.length + limit + delta + 2);
  header.copy(wire);
  let at = header.length;
  const expected = createHash('sha256');
  for (let y = 0; y < rowCount; y++) {
    const row = y < longerRows ? long : short;
    expected.update(row.raw);
    wire.set(row.entropy, at);
    at += row.entropy.length;
    if (y < rowCount - 1) {
      wire[at++] = 0xff;
      wire[at++] = 0xd0 + (y & 7);
    }
  }
  assert.equal(at + dnlAndEoi, wire.length);
  wire.set([0xff, 0xdc, 0, 4, rowCount >>> 8, rowCount & 255, 0xff, 0xd9], at);
  return { wire, expectedSha256: expected.digest('hex'), lastRowSha256: sha256(short.raw) };
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

async function exercise(core, data, delta, { cancel = false } = {}) {
  const { wire, expectedSha256, lastRowSha256 } = data;
  const abort = new AbortController();
  const firstRow = deferred();
  const release = deferred();
  const reconstructed = createHash('sha256');
  let at = 0;
  let reads = 0;
  let rows = 0;
  let finalRow;
  const result = decodeStream(core, {
    inputChunkSize,
    signal: abort.signal,
    read(size) {
      reads++;
      if (at === wire.length) return null;
      const start = at;
      at = Math.min(start + size, wire.length);
      return wire.subarray(start, at);
    },
    async onRow(row, y, liveFrame, stats) {
      assert.equal(y, rows++);
      assert.equal(liveFrame.height, rowCount);
      assert.equal(row.length, width);
      const raw = Buffer.alloc(width * 2);
      row.forEach((sample, x) => raw.writeUInt16LE(sample, x * 2));
      reconstructed.update(raw);
      if (y === rowCount - 1) finalRow = sha256(raw);
      if (y === 0) {
        firstRow.resolve({ reads, consumed: stats.inputConsumed });
        await release.promise;
      }
    },
  });
  if (delta > 0) {
    await assert.rejects(result, { code: 'ResourceLimit' });
    assert.equal(rows, 0);
    return { status: 'ResourceLimit', rows };
  }
  const first = await Promise.race([firstRow.promise, result.then(() => assert.fail('Missing first replay row'))]);
  try {
    await delay(15);
    assert.equal(rows, 1);
    assert.equal(reads, first.reads);
    assert.equal(first.consumed, wire.length - 2);
    if (cancel) {
      abort.abort();
      await assert.rejects(result, { code: 'Cancelled' });
    }
  } finally {
    release.resolve();
  }
  if (cancel) {
    await delay(0);
    assert.equal(rows, 1);
    assert.equal(reads, first.reads);
    return { status: 'Cancelled', rows, additionalReads: 0 };
  }
  const { stats, structure } = await result;
  assert.equal(rows, rowCount);
  assert.equal(stats.rows, rowCount);
  assert.equal(stats.inputConsumed, wire.length);
  assert.equal(structure.eoiOffset, wire.length - 2);
  assert.equal(structure.scans[0].restartCount, rowCount - 1);
  assert.equal(finalRow, lastRowSha256);
  assert.equal(reconstructed.digest('hex'), expectedSha256);
  return { status: 'passed', rows, consumed: stats.inputConsumed, firstRowInputConsumed: first.consumed, lastRowSha256 };
}

const wasm = await loadCore({ backend: 'wasm-gc' });
const directory = values['fixture-directory'];
if (directory) await mkdir(directory, { recursive: true });
const evidence = [];
for (const delta of [-1, 0, 1]) {
  const data = fixture(delta);
  const record = { bufferedPrefixBytes: limit + delta, codestreamBytes: data.wire.length,
    sha256: sha256(data.wire), expectedSamplesU16LESha256: data.expectedSha256 };
  if (directory) await writeFile(join(directory, `dnl-${delta + 1}.jls`), data.wire);
  record.js = await exercise(jsCore, data, delta);
  record['wasm-gc'] = await exercise(wasm, data, delta);
  if (delta === 0) record.cancel = await exercise(wasm, data, delta, { cancel: true });
  evidence.push(record);
}
console.log(JSON.stringify({ status: 'passed', limit, blockBytes: 4096, inputChunkSize, width, rowCount,
  reference: 'Exact lossless source rows. Entropy generated by MoonJLS, with restarts assembled from T.87 interval rules.',
  rowSources: pair.map(row => ({ seed: row.seed, entropyBytes: row.entropy.length })), evidence }, null, 2));
