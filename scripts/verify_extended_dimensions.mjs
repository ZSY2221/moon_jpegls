import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeImage, encodeImage, inspectStream, loadCore } from '../sdk/index.mjs';
import { createOracle, writeRaw } from './oracle.mjs';

const { values } = parseArgs({
  options: {
    'native-exe': { type: 'string' },
    'native-wsl': { type: 'string' },
  },
});
assert.ok(!values['native-wsl'] || values['native-exe'], '--native-wsl requires --native-exe');
const chunks = [1, 7, 4096];
const nativeLargeChunk = 4096;
const limits = { maxWidth: 100000, maxHeight: 100000 };
const nativeLimits = ['--max-width', String(limits.maxWidth), '--max-height', String(limits.maxHeight)];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function run(command, args, input) {
  const call = spawnSync(command, args, { input, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  if (call.error && !(call.error.code === 'EPIPE' && call.status > 0)) throw call.error;
  return { command: [command, ...args], exitCode: call.status, stdout: call.stdout, stderr: call.stderr.toString('utf8') };
}

function createNative(executable, distro) {
  if (!executable) return null;
  if (!distro) {
    const binary = resolve(executable);
    return {
      sha256: sha256(readFileSync(binary)),
      run: (args, input) => run(binary, args, input),
      path: path => path,
    };
  }
  const base = ['--distribution', distro, '--exec'];
  const pathFor = path => {
    const converted = run('wsl.exe', [...base, 'wslpath', '-a', '-u', resolve(path)]);
    assert.equal(converted.exitCode, 0, converted.stderr);
    return converted.stdout.toString('utf8').trim();
  };
  const binary = executable.startsWith('/') ? executable : pathFor(executable);
  const binaryContents = run('wsl.exe', [...base, 'cat', binary]);
  assert.equal(binaryContents.exitCode, 0, binaryContents.stderr);
  return {
    sha256: sha256(binaryContents.stdout),
    run: (args, input) => run('wsl.exe', [...base, binary, ...args], input),
    path: pathFor,
  };
}

function structure(bytes) {
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  const segments = [];
  for (let offset = 2; offset < bytes.length;) {
    assert.equal(bytes[offset], 255);
    const code = bytes[offset + 1];
    if (code === 0xda) return { segments, scan: bytes.subarray(offset) };
    const end = offset + 2 + bytes.readUInt16BE(offset + 2);
    segments.push({ code, body: bytes.subarray(offset + 4, end) });
    offset = end;
  }
  assert.fail('No SOS');
}

function checkStream(wire, frame, expectedWxy) {
  const parsed = structure(wire);
  const sof = parsed.segments.find(segment => segment.code === 0xf7).body;
  const extent = parsed.segments.find(segment => segment.code === 0xf8 && segment.body[0] === 4)?.body;
  if (expectedWxy) {
    assert.equal(sof.readUInt16BE(1), 0, 'deferred SOF Y');
    assert.equal(sof.readUInt16BE(3), 0, 'deferred SOF X');
    assert.equal(extent[1], expectedWxy);
    assert.equal(extent.length, 2 + 2 * expectedWxy);
    assert.equal(extent.readUIntBE(2, expectedWxy), frame.height);
    assert.equal(extent.readUIntBE(2 + expectedWxy, expectedWxy), frame.width);
  } else {
    assert.equal(sof.readUInt16BE(1), frame.height);
    assert.equal(sof.readUInt16BE(3), frame.width);
    assert.equal(extent, undefined);
  }
  return parsed.scan;
}

function imageResult(backend, frame, source, reference, candidate, commands = []) {
  return {
    backend, width: frame.width, height: frame.height, bits: frame.bits,
    reconstructedSamples: source.length, samplesSha256: sha256(writeRaw(source)),
    referenceSha256: sha256(reference), candidateSha256: sha256(candidate),
    encode: 'passed', decode: 'passed', commands,
  };
}

const oracle = await createOracle();
const native = createNative(values['native-exe'], values['native-wsl']);
const report = {
  reference: '@team-charls/charls-wasm 0.10.0',
  nativeArtifactSha256: native?.sha256 ?? null,
  nativeStatus: native ? 'passed' : 'not_run',
  chunks,
  nativeLargeChunk,
  cases: [],
  nativeHost: null,
};
const cores = await Promise.all(['js', 'wasm-gc'].map(backend => loadCore({ backend })));
const temp = native ? mkdtempSync(join(tmpdir(), 'moonjls-lse4-')) : null;
try {
  for (const [width, height] of [[65535, 1], [65536, 1], [1, 65536], [1, 100000]]) {
    const frame = { width, height, bits: 2, near: 0 };
    const input = Uint16Array.from({ length: width * height }, (_, i) => (i * 17 + (i >>> 5)) & 3);
    const reference = Buffer.from(oracle.encode(input, frame));
    const oversized = width > 65535 || height > 65535;
    const expectedScan = checkStream(reference, frame, oversized ? 4 : 0);
    for (const core of cores) {
      const candidate = await encodeImage(core, frame, input, { limits, inputChunkSize: 4096, outputChunkSize: 7 });
      assert.deepEqual(checkStream(Buffer.from(candidate.bytes), frame, oversized ? 3 : 0), expectedScan);
      const { structure: details } = await inspectStream(core, candidate.bytes, { limits, inputChunkSize: 7 });
      assert.equal(details.markers.some(marker => marker.code === 0xf8 && marker.detail === 4), oversized);
      for (const inputChunkSize of chunks) {
        const reconstructed = await decodeImage(core, reference, { limits, inputChunkSize });
        assert.equal(reconstructed.frame.width, width);
        assert.equal(reconstructed.frame.height, height);
        assert.deepEqual(reconstructed.samples, input);
      }
      if (oversized) await assert.rejects(decodeImage(core, reference), { code: 'ResourceLimit' });
      assert.deepEqual(oracle.decode(candidate.bytes).pixels, input);
      report.cases.push(imageResult(core.backend, frame, input, reference, candidate.bytes));
    }
    if (native) {
      const raw = Buffer.from(input);
      const commands = [];
      const invoke = (args, stdin, expected = 0) => {
        const result = native.run(args, stdin);
        assert.equal(result.exitCode, expected, result.stderr);
        commands.push({ command: result.command, exitCode: result.exitCode });
        return result;
      };
      const name = width + 'x' + height;
      const sourceFile = join(temp, name + '.raw');
      const referenceFile = join(temp, name + '-reference.jls');
      const candidateFile = join(temp, name + '-candidate.jls');
      writeFileSync(sourceFile, raw);
      writeFileSync(referenceFile, reference);
      invoke(['encode', String(width), String(height), '2', '0',
        native.path(sourceFile), native.path(candidateFile), 'raw-le', String(nativeLargeChunk), ...nativeLimits]);
      const candidate = readFileSync(candidateFile);
      assert.deepEqual(checkStream(candidate, frame, oversized ? 3 : 0), expectedScan);
      assert.deepEqual(oracle.decode(candidate).pixels, input);
      const outputFile = join(temp, name + '-native.raw');
      invoke(['decode', native.path(referenceFile), native.path(outputFile), 'raw-le', String(nativeLargeChunk), ...nativeLimits]);
      assert.deepEqual(readFileSync(outputFile), raw);
      for (const op of ['inspect', 'verify']) {
        const inspected = invoke([op, native.path(referenceFile), String(nativeLargeChunk), '--json', ...nativeLimits]);
        const metadata = JSON.parse(inspected.stdout.toString());
        assert.equal(metadata.width, width);
        assert.equal(metadata.height, height);
        assert.equal(metadata.markers.some(marker => marker.code === 0xf8 && marker.detail === 4), oversized);
      }
      if (oversized) {
        const rejected = invoke(['verify', native.path(referenceFile)], undefined, 1);
        assert.match(rejected.stderr, /ResourceLimit/);
      }
      report.cases.push(imageResult('native', frame, input, reference, candidate, commands));
    }
  }

  if (native) {
    const frame = { width: 65536, height: 1, bits: 2, near: 0, components: 3, interleave: 0 };
    const raw = Buffer.from(Array.from({ length: frame.width * frame.components }, (_, i) => (i * 17 + (i >>> 5)) & 3));
    const reference = Buffer.from(oracle.encode(Uint16Array.from(raw), frame));
    const header = Buffer.from('P5\n65536 1\n3\n');
    const planes = Array.from({ length: 3 }, (_, slot) => raw.subarray(slot * frame.width, (slot + 1) * frame.width));
    const pgms = planes.map(plane => Buffer.concat([header, plane]));
    const files = pgms.map((pgm, slot) => {
      const path = join(temp, 'source-' + slot + '.pgm');
      writeFileSync(path, pgm);
      return native.path(path);
    });
    const outputs = planes.map((_, slot) => join(temp, 'decoded-' + slot + '.pgm'));
    const hostCommands = [];
    const invoke = (args, input, expected = 0) => {
      const result = native.run(args, input);
      assert.equal(result.exitCode, expected, result.stderr);
      hostCommands.push({ command: result.command, exitCode: result.exitCode });
      return result;
    };
    const planar = invoke(['encode-planar', '65536', '1', '2', '3', '0', '-', '-', 'raw-le', '7', ...nativeLimits], raw);
    assert.deepEqual(checkStream(planar.stdout, frame, 3), checkStream(reference, frame, 4));
    assert.deepEqual(Buffer.from(oracle.decode(planar.stdout).pixels), raw);
    const encodedPgms = invoke(['encode-pgms', '0', '-', '--chunk', '7', ...nativeLimits, ...files], undefined);
    assert.deepEqual(encodedPgms.stdout, planar.stdout);
    const decoded = invoke(['decode', '-', '-', 'raw-le', '7', ...nativeLimits], reference);
    assert.deepEqual(decoded.stdout, raw);
    invoke(['decode-pgms', '--chunk', '7', ...nativeLimits, '-', ...outputs.map(native.path)], reference);
    for (let slot = 0; slot < 3; slot++) assert.deepEqual(readFileSync(outputs[slot]), pgms[slot]);
    const onePgm = invoke(['encode-pgm', '0', '-', '-', '7', ...nativeLimits], pgms[0]);
    assert.deepEqual(Buffer.from(oracle.decode(onePgm.stdout).pixels), planes[0]);
    assert.deepEqual(invoke(['decode', '-', '-', 'pgm', '7', ...nativeLimits], onePgm.stdout).stdout, pgms[0]);
    const packed = Buffer.from(Array.from({ length: raw.length }, (_, i) => planes[i % 3][Math.floor(i / 3)]));
    const ppm = Buffer.concat([Buffer.from('P6\n65536 1\n3\n'), packed]);
    const encodedPpm = invoke(['encode-ppm', '0', '-', '-', '7', '--ilv', '2', ...nativeLimits], ppm);
    assert.deepEqual(Buffer.from(oracle.decode(encodedPpm.stdout).pixels), packed);
    assert.deepEqual(invoke(['decode', '-', '-', 'ppm', '7', ...nativeLimits], encodedPpm.stdout).stdout, ppm);
    for (const invalid of [['--max-width', '0'], ['--max-height', '2147483648'], ['--max-width', '4294967297'], ['--max-width', '7', '--max-width', '9']]) {
      const rejected = invoke(['verify', '-', ...invalid], reference, 1);
      assert.match(rejected.stderr, /Usage/);
    }

    const tinyPixels = Uint16Array.of(0, 3, 1, 2);
    const tinyFrame = { width: 4, height: 1, bits: 2, near: 0 };
    const tinyReference = Buffer.from(oracle.encode(tinyPixels, tinyFrame));
    const sof = Buffer.from(tinyReference.subarray(2, 15));
    sof.fill(0, 5, 9);
    const tinyCommands = [];
    for (const wxy of [2, 3, 4]) {
      const segment = Buffer.alloc(6 + 2 * wxy);
      segment.set([255, 248, 0, 4 + 2 * wxy, 4, wxy]);
      segment.writeUIntBE(1, 6, wxy);
      segment.writeUIntBE(4, 6 + wxy, wxy);
      for (const parts of [[sof, segment], [segment, sof]]) {
        const wire = Buffer.concat([tinyReference.subarray(0, 2), ...parts, tinyReference.subarray(15)]);
        assert.deepEqual(oracle.decode(wire).pixels, tinyPixels);
        for (const chunk of chunks) {
          const result = native.run(['decode', '-', '-', 'raw-le', String(chunk)], wire);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.deepEqual(result.stdout, Buffer.from(tinyPixels));
          tinyCommands.push({ command: result.command, exitCode: result.exitCode, inputSha256: sha256(wire) });
        }
      }
    }

    report.nativeHost = {
      plaintextSamples: raw.length, referenceSha256: sha256(reference), planarCandidateSha256: sha256(planar.stdout),
      commands: hostCommands,
      smallVectorCommands: tinyCommands,
    };
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  oracle.close();
  if (temp) {
    for (const file of readdirSync(temp)) rmSync(join(temp, file));
    rmdirSync(temp);
  }
}
