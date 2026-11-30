import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { decodePlanarImage, decodeStream, loadCore, loadTableStream } from '../sdk/index.mjs';

const { values } = parseArgs({ options: { 'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' } } });
const nativePath = values['native-exe'];
const nativeDistro = values['native-wsl'];
assert.ok(!nativeDistro || nativePath, '--native-wsl requires --native-exe');
const chunks = [1, 7, 4096];
const fixtureName = 'm5-cross-feature-references.json';
const fixtureData = await readFile(new URL(fixtureName, import.meta.url));
const { fixtures } = JSON.parse(fixtureData);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const backends = {};

for (const fixture of fixtures) {
  fixture.bytes = Buffer.from(fixture.wire, 'hex');
  assert.equal(sha256(fixture.bytes), fixture.sha256, fixture.id);
  if (fixture.tableContext) {
    fixture.tableBytes = Buffer.from(fixture.tableContext, 'hex');
    assert.equal(sha256(fixture.tableBytes), fixture.tableContextSha256, fixture.id);
  }
}

function checkMetadata(info, structure, fixture, expected) {
  assert.equal(info.width, expected.width, fixture.id);
  assert.equal(info.height, expected.height, fixture.id);
  assert.deepEqual(structure.scans.map(s => [s.restartInterval ?? 0, s.restartCount ?? 0]), expected.intervals, fixture.id);
  const eoiOffset = fixture.bytes.length - 2;
  assert.equal(structure.eoiOffset, eoiOffset, fixture.id);
  if (!expected.heightSource || structure.scans.length > 1) {
    assert.equal(structure.scans.at(-1).endOffset, eoiOffset - 2, fixture.id);
  }
  if (expected.heightSource) {
    const code = expected.heightSource === 'DNL' ? 0xdc : 0xf8;
    const signature = Buffer.from([0xff, code]);
    const offset = fixture.bytes.lastIndexOf(signature);
    assert.ok(structure.markers.some(marker => marker.code === code && marker.offset === offset), fixture.id);
    assert.equal(structure.scans[0].endOffset, offset - 1, fixture.id);
  }
}

function reader(bytes) {
  let offset = 0;
  return size => {
    if (offset === bytes.length) return null;
    const start = offset;
    offset = Math.min(offset + size, bytes.length);
    return bytes.subarray(start, offset);
  };
}

for (const backend of ['js', 'wasm-gc']) {
  const core = await loadCore({ backend });
  let checks = 0;
  for (const inputChunkSize of chunks) {
    for (const fixture of fixtures) {
      const { id, bytes, tableBytes, expectation } = fixture;
      const options = { inputChunkSize };
      if (expectation.error) {
        await assert.rejects(decodePlanarImage(core, bytes, options), { code: 'Truncated' }, id);
      } else if (tableBytes) {
        const tableContext = loadTableStream(core, tableBytes, options);
        const rows = [];
        const result = await decodeStream(core, {
          ...options, tableContext, allowOpaqueMapping: true, read: reader(bytes),
          onRow(row) { rows.push(Buffer.from(row)); },
        });
        checkMetadata(result.frameInfo, result.structure, fixture, expectation);
        assert.equal(Buffer.concat(rows).toString('hex'), expectation.opaqueHex, id);
      } else {
        if (expectation.strictError) {
          await assert.rejects(decodePlanarImage(core, bytes, options), { code: 'InvalidData' }, id);
          options.allowHeightRedefinition = true;
        }
        const expected = expectation.withRedefinition ?? expectation;
        const result = await decodePlanarImage(core, bytes, options);
        checkMetadata(result.frameInfo, result.structure, fixture, expected);
        assert.deepEqual(result.planes.map(plane => [...plane]), expected.planes, id);
      }
      checks++;
    }
  }
  backends[backend] = { status: 'passed', checks };
}

function runNative(cwd, args) {
  const command = nativeDistro ? 'wsl.exe' : resolve(nativePath);
  const commandArgs = nativeDistro ? ['-d', nativeDistro, '--', nativePath, ...args] : args;
  const result = spawnSync(command, commandArgs, { cwd, windowsHide: true, timeout: 30000 });
  if (result.error) throw result.error;
  return result;
}

function checkNativeError(result, code, id) {
  assert.equal(result.status, 1, id);
  assert.match(result.stderr.toString(), new RegExp(code), id);
}

async function removeWorkDir(cwd) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rmdir(cwd);
      return;
    } catch (error) {
      if (attempt >= 10 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
      await delay(100);
    }
  }
}

async function checkNative() {
  const cwd = await mkdtemp(join(tmpdir(), 'moonjls-m5-native-'));
  const streamName = 'fixture.jls';
  const tableName = 'tables.jls';
  let checks = 0;
  try {
    for (const fixture of fixtures) {
      const { id, bytes, tableBytes, expectation } = fixture;
      await writeFile(join(cwd, streamName), bytes);
      if (tableBytes) await writeFile(join(cwd, tableName), tableBytes);
      for (const chunk of chunks) {
        const format = tableBytes ? 'mapped-bytes' : 'raw32-le';
        const decode = ['decode', streamName, '-', format, String(chunk)];
        const inspect = ['inspect', streamName, String(chunk), '--json'];
        const flags = tableBytes ? ['--table-stream', tableName] : [];
        if (expectation.strictError) {
          checkNativeError(runNative(cwd, decode), 'InvalidData', id);
          flags.push('--allow-height-redefinition');
        }
        const result = runNative(cwd, [...decode, ...flags]);
        if (expectation.error) {
          checkNativeError(result, 'Truncated', id);
        } else {
          const expected = expectation.withRedefinition ?? expectation;
          assert.equal(result.status, 0, result.stderr.toString());
          if (tableBytes) {
            assert.equal(result.stdout.toString('hex'), expected.opaqueHex, id);
          } else {
            const samples = expected.planes.flat();
            assert.equal(result.stdout.length, 4 * samples.length, id);
            assert.deepEqual(samples.map((_, i) => result.stdout.readUInt32LE(4 * i)), samples, id);
          }
          const metadata = runNative(cwd, [...inspect, ...flags]);
          assert.equal(metadata.status, 0, metadata.stderr.toString());
          const info = JSON.parse(metadata.stdout);
          checkMetadata(info, info, fixture, expected);
        }
        checks++;
      }
    }
  } finally {
    for (const name of [streamName, tableName]) await rm(join(cwd, name), { force: true });
    await removeWorkDir(cwd);
  }
  return { status: 'passed', checks };
}

backends.native = nativePath ? await checkNative() : { status: 'not_run', checks: 0 };
console.log(JSON.stringify({
  status: nativePath ? 'passed' : 'partial',
  inputChunkSizes: chunks,
  fixtures: { name: fixtureName, sha256: sha256(fixtureData), cases: fixtures.map(({ id, sha256, tableContextSha256 }) => ({ id, sha256, tableContextSha256 })) },
  backends,
}));
