import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dnlTableFixtures } from './dnl_table_worker_probe.mjs';
import { createOracle } from './oracle.mjs';

const cases = [
  { id: 'external-4x1', hex: dnlTableFixtures.externalHex, height: 1, indices: [0, 3, 1, 2], mapped: [201, 234, 212, 223] },
  { id: 'local-4x1', hex: dnlTableFixtures.localHex, height: 1, indices: [0, 3, 1, 2], mapped: [10, 40, 20, 30], local: true },
  { id: 'worker-4x2', hex: dnlTableFixtures.workerHex, height: 2, indices: [0, 3, 1, 2, 1, 1, 0, 3], mapped: [201, 234, 212, 223, 212, 212, 201, 234] },
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const table = Buffer.from(dnlTableFixtures.tableHex, 'hex');
const receipt = {
  reference: '@team-charls/charls-wasm@0.10.0',
  standard: 'ITU-T T.87 C.2.2, C.2.4.1.2, C.2.6, C.3 and C.4',
  tableSha256: sha256(table), runs: [],
};

for (const item of cases) {
  const wire = Buffer.from(item.hex, 'hex');
  const sofEnd = 15;
  const sos = item.local ? 26 : sofEnd;
  const dnl = wire.length - 8;
  const eoi = wire.length - 2;
  assert.equal(wire.readUInt16BE(7), 0, item.id);
  assert.equal(wire.readUInt16BE(sos), 0xffda, item.id);
  assert.equal(wire[sos + 6], 7, item.id);
  assert.equal(wire.readUInt16BE(dnl), 0xffdc, item.id);
  assert.equal(wire.readUInt16BE(dnl + 4), item.height, item.id);
  assert.equal(wire.readUInt16BE(eoi), 0xffd9, item.id);

  // CharLS reads this coding domain after normalizing the height and mapping headers.
  const normalized = Buffer.concat([wire.subarray(0, sofEnd), wire.subarray(sos, dnl), wire.subarray(eoi)]);
  normalized.writeUInt16BE(item.height, 7);
  normalized[sofEnd + 6] = 0;
  const originalEntropy = wire.subarray(sos + 10, dnl);
  assert.deepEqual(normalized.subarray(sofEnd + 10, -2), originalEntropy);

  const oracle = await createOracle();
  try {
    let direct;
    try {
      const { frame, pixels } = oracle.decode(wire);
      assert.deepEqual([...pixels], item.mapped);
      direct = { status: 'passed', frame, samples: [...pixels] };
    } catch (error) {
      const code = Number(/^errorCode: (\d+),/.exec(error.message)?.[1]);
      assert.equal(code, 24, `${item.id}: ${error.message}`);
      direct = { status: 'reference_unsupported', code, message: error.message };
    }
    const { frame, pixels } = oracle.decode(normalized);
    assert.deepEqual(frame, { width: 4, height: item.height, bits: 2, near: 0 });
    assert.deepEqual([...pixels], item.indices);
    const entries = item.local ? wire.subarray(sofEnd + 7, sos) : table.subarray(9, -2);
    const mapped = [...pixels].map((index) => entries[index]);
    assert.deepEqual(mapped, item.mapped);
    receipt.runs.push({
      id: item.id, direct, originalSha256: sha256(wire),
      normalized: {
        status: 'passed', frame, indices: [...pixels], sha256: sha256(normalized),
        changes: ['fill SOF height', 'clear SOS mapping selector', 'remove DNL', ...(item.local ? ['remove LSE2'] : [])],
        unchangedEntropySha256: sha256(originalEntropy),
      },
      independentTableLookup: mapped,
    });
  } finally {
    oracle.close();
  }
}
console.log(JSON.stringify(receipt, null, 2));
