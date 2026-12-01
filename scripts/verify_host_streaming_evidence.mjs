import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDirectory = fileURLToPath(new URL('../reports/host-streaming-20261201/', import.meta.url));
const chunks = [1, 7, 4096];
const backends = ['js', 'native', 'wasm-gc'];
const sha256 = /^[0-9a-f]{64}$/;
const ids = (rows, expected, label, key = 'id') =>
  assert.deepEqual(rows.map((row) => row[key]).sort(), [...expected].sort(), label);
const hashes = (record, fields) => {
  for (const field of fields) assert.match(record[field], sha256, field);
};

function verifySampled(receipt) {
  const expected = {
    'frozen-dnl-dri1': [117, 3, 2, 72],
    'frozen-dnl-dri2': [117, 3, 1, 72],
    'previous-hp-difference-even-rst': [90, 2, 1, 54],
    'dnl-rst-rollover': [260, 10, 9, 261],
  };
  assert.deepEqual(receipt.inputChunks, chunks);
  assert.equal(receipt.hpFullStreamCompatibility, 'samples_mismatch');
  assert.equal(receipt.archivedHpControl.decoderExecutedInThisRun, false);
  assert.equal(receipt.officialCalibration.status, 'passed');
  ids(receipt.officialCalibration.cases, ['E.2-7', 'E.2-8'], 'official calibration');
  for (const row of receipt.officialCalibration.cases) {
    assert.equal(row.samples, 98_304);
    assert.equal(row.independentEncodingExact, true);
    hashes(row, ['sha256', 'archivedHpReconstructionSha256']);
  }
  ids(receipt.cases, Object.keys(expected), 'complete sampled streams');
  for (const row of receipt.cases) {
    assert.deepEqual([row.bytes, row.mcus, row.restarts.length, row.samples], expected[row.id], row.id);
    assert.equal(row.consumed, row.bytes);
    assert.equal(row.eoiOffset, row.bytes - 2);
    assert.match(row.hex, /^[0-9a-f]+$/);
    assert.equal(row.hex.length, row.bytes * 2);
    assert.equal(row.sha256, createHash('sha256').update(Buffer.from(row.hex, 'hex')).digest('hex'));
    hashes(row, ['referencePlanarSha256']);
    assert.deepEqual(Object.keys(row.backends).sort(), backends);
    for (const runs of Object.values(row.backends)) {
      assert.deepEqual(runs.map(({ chunk }) => chunk), chunks);
      for (const run of runs) {
        assert.equal(run.status, 'passed');
        assert.equal(run.consumed, row.bytes);
        assert.equal(run.samples, row.samples);
        assert.equal(run.firstMismatch, null);
      }
    }
    if (row.id === 'dnl-rst-rollover') {
      assert.deepEqual(row.restarts.map(({ code }) => code), [208, 209, 210, 211, 212, 213, 214, 215, 208]);
      for (const backend of ['js', 'wasm-gc']) {
        assert.ok(row.backends[backend].every((item) => item.exactIndependentCodestream === true));
      }
    }
  }
  ids(receipt.invalid, ['wrong-rst-rollover', 'dnl-mcu-count'], 'sampled invalid inputs');
  for (const row of receipt.invalid) {
    for (const name of ['reference', ...backends]) assert.equal(row[name].status, 'rejected');
  }
}

function verifyPositional(receipt) {
  hashes(receipt, ['baselineSha256', 'candidateSha256']);
  assert.equal(receipt.regularVsSequential.length, 12);
  for (const ilv of [1, 2]) {
    const rows = receipt.regularVsSequential.filter((row) => row.ilv === ilv);
    ids(rows.map((row) => ({ shape: [row.width, row.height, row.bits, row.chunk].join(':') })), ['9:5:8:1', '11:7:16:7', '13:5:16:4096', '11:7:12:7', '257:87:16:4096', '257:174:16:4096'],
      `ILV=${ilv} positional cases`, 'shape');
  }
  for (const run of receipt.regularVsSequential) {
    assert.equal(run.baseline, 'matched');
    assert.equal(run.rawRowBytes, run.width * (run.bits > 8 ? 2 : 1));
    assert.equal(run.conversionBytes, run.rawRowBytes + run.sampleStagingBytes);
    hashes(run, ['streamSha256']);
  }
  assert.equal(receipt.preflight.sizeRejections.length, 5);
  assert.equal(receipt.preflight.existingOutputPreserved, true);
  assert.equal(receipt.preflight.inputOutputAliasPreserved, true);
  const pipe = receipt.pipeBehavior;
  assert.equal(pipe.status, 'passed');
  assert.equal(pipe.namedInputFifoMatchedStdin, true);
  ids(pipe.interrupted, ['truncate', 'append', 'same_size_rewrite', 'sink_closed'], 'positional failures', 'case');
  for (const run of pipe.interrupted) {
    assert.notEqual(run.exit, 0);
    assert.equal(run.successTerminal, false);
  }
  const reference = receipt.independentReference;
  assert.equal(reference.status, 'passed');
  assert.match(reference.reference, /charls/i);
  assert.deepEqual(reference.cases.map(({ ilv, bits }) => [ilv, bits]), [[1, 8], [1, 16], [2, 8], [2, 16]]);
  for (const run of reference.cases) {
    assert.equal(run.samples, 399);
    hashes(run, ['streamSha256']);
  }
}

function verifyRss(receipt) {
  hashes(receipt.sha256, ['baseline', 'candidate', 'launcher', 'launcherSource']);
  assert.deepEqual([receipt.width, receipt.bits, receipt.components, receipt.chunk], [512, 16, 3, 65536]);
  assert.equal(receipt.stdin, 'DEVNULL');
  assert.equal(receipt.output, 'regular file via stdout');
  assert.equal(receipt.order.length, 4);
  assert.deepEqual(receipt.cases.map(({ height, ilv }) => [height, ilv]),
    [1024, 4096, 8192].flatMap((height) => [1, 2].map((ilv) => [height, ilv])));
  for (const row of receipt.cases) {
    hashes(row, ['inputSha256']);
    const bytes = receipt.width * row.height * receipt.components * 2;
    const digest = row.samples.baseline[0].outputSha256;
    for (const name of ['baseline', 'candidate']) {
      assert.equal(row.samples[name].length, receipt.order.length);
      for (const run of row.samples[name]) {
        assert.equal(run.inputBytes, bytes);
        assert.ok(run.outputBytes > 0 && run.wallNs > 0 && run.rssKiB > 0);
        hashes(run, ['outputSha256']);
        assert.equal(run.outputSha256, digest);
        if (name === 'candidate') {
          assert.equal(run.inputMode, 'positional_regular');
          assert.equal(run.planarBytes, 0);
          assert.equal(run.hostConversionBytes, row.ilv === 1 ? 3072 : 7168);
        }
      }
    }
  }
}

function verifyScans(receipt) {
  assert.match(receipt.sourceRevision, /^[0-9a-f]{40}$/);
  assert.equal(typeof receipt.sourceDirty, 'boolean');
  assert.equal(receipt.exitCode, 0);
  hashes(receipt, ['referenceSha256', 'runnerSha256']);
  hashes(receipt.artifacts, backends);
  ids(receipt.anchors, ['E.2-7', 'E.2-8'], 'mixed-scan calibration');
  ids(receipt.configurationCases, ['p12-sampled-hybrid', 'p16-ilv1-wide-reconstruction'], 'Native config');
  for (const row of receipt.configurationCases) {
    assert.equal(row.validSamples, row.id === 'p12-sampled-hybrid' ? 103 : 47);
    hashes(row, ['originalSamplesSha256', 'referenceSha256', 'reconstructedSha256']);
    for (const direction of ['encode', 'decode']) {
      const runs = row.backends.native[direction];
      assert.deepEqual(runs.map(({ chunk }) => chunk), chunks);
      for (const run of runs) {
        assert.equal(run.exitCode, 0);
        assert.equal(run.command[1], direction === 'encode' ? 'encode-scans' : 'decode');
        hashes(run, [direction === 'encode' ? 'independentReconstructionSha256' : 'rowSamplesSha256']);
      }
    }
  }
  ids(receipt.configuredMarkers, ['embedded LSE2', 'external C.4'], 'configured table cases', 'table');
  for (const row of receipt.configuredMarkers) {
    assert.equal(row.dnl, true);
    assert.deepEqual(row.restartCounts, [2, 0]);
    assert.equal(row.samples, 36);
    hashes(row, ['sha256']);
  }
  assert.notEqual(receipt.configuredSinkFailure.exitCode, 0);
  assert.equal(receipt.configuredSinkFailure.successTerminal, false);
}

function verifyRaster(receipt) {
  hashes(receipt, ['consumerSha256', 'hostSha256', 'verifierSha256']);
  assert.equal(receipt.dependency.name, 'ZSY2221/moon_jpegls');
  assert.equal(receipt.dependency.version, '0.8.1');
  assert.equal(receipt.dependency.source.kind, 'registry');
  assert.equal(receipt.dependency.workspace_member, false);
  assert.match(receipt.reference.measurementScope, /outside recorded streaming peaks/);
  assert.deepEqual(receipt.cases.map(({ width, height }) => [width, height]), [[4096, 256], [4096, 1024], [4096, 8192]]);
  for (const row of receipt.cases) {
    const samples = row.width * row.height;
    assert.equal(row.rawBytes, samples * 2);
    for (const mode of ['encode', 'restore']) {
      const { exitCode, result } = row[mode];
      assert.equal(exitCode, 0);
      assert.equal(result.status, 'passed');
      assert.equal(result.originalComparison.status, 'passed');
      assert.equal(result.originalComparison.verifiedSamples, samples);
    }
    const encoded = row.encode.result;
    const restored = row.restore.result;
    for (const name of ['original', 'codestream', 'reconstruction']) hashes(encoded[name], ['sha256']);
    assert.equal(encoded.reconstruction.bytes, row.rawBytes);
    assert.equal(encoded.reconstruction.sha256, restored.reconstructionSha256);
    assert.equal(encoded.codestream.sha256, restored.codestreamSha256);
    hashes(restored, ['sidecarSha256']);
  }
  for (const negative of ['trailing', 'truncated', 'wrongGeometry']) {
    assert.notEqual(receipt.cases[0][negative].exitCode, 0);
  }
  const large = receipt.cases.at(-1);
  assert.equal(large.reference.status, 'passed');
  assert.equal(large.reference.samples, large.width * large.height);
  assert.equal(large.reference.sha256U16LE, large.restore.result.reconstructionSha256);
  assert.equal(large.stagingFailure.rollback, 'passed');
  assert.notEqual(large.stagingFailure.exitCode, 0);
  const { first, retry } = large.sameArgumentsRetryWithoutOriginal;
  assert.equal(first.rollback, 'passed');
  assert.notEqual(first.exitCode, 0);
  assert.equal(retry.exitCode, 0);
  assert.deepEqual(retry.result.originalComparison, { status: 'not_run', verifiedSamples: 0, maxSampleError: null });
}

const checks = {
  'sampled-restart-full.json': verifySampled,
  'native-positional.json': verifyPositional,
  'native-planar-height-rss.json': verifyRss,
  'native-scan-config.json': verifyScans,
  'raster-stream.json': verifyRaster,
};
assert.ok(process.argv.length <= 3, 'Usage: node scripts/verify_host_streaming_evidence.mjs [receipt directory]');
const directory = process.argv[2] ? resolve(process.argv[2]) : defaultDirectory;
for (const [filename, verify] of Object.entries(checks)) {
  try {
    const receipt = JSON.parse(await readFile(join(directory, filename), 'utf8'));
    assert.equal(receipt.status, 'passed');
    verify(receipt);
  } catch (error) {
    throw new Error(`Invalid host-streaming receipt ${filename}: ${error.message}`, { cause: error });
  }
}
console.log(JSON.stringify({ status: 'passed', checked: Object.keys(checks) }));
