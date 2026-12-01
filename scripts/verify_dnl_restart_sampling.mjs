import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { decodePlanarImage, encodePlanarImage, loadCore } from '../sdk/index.mjs';
import { createOracle } from './oracle.mjs';

const { values } = parseArgs({ options: {
  'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' },
  'hp-decoder': { type: 'string' }, python: { type: 'string' },
} });
const chunks = [1, 7, 4096];
const eoi = Buffer.of(0xff, 0xd9);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fixture = await readFile(new URL('../tests/fixtures/dnl-restart-sampling.json', import.meta.url), 'utf8');
const { frame, scan, sourcePlanes, cases } = JSON.parse(fixture);
const widths = [9, 9];
const heights = [5, 3];

function processResult(exe, args, input, cwd) {
  const result = spawnSync(exe, args.map(String), { input, cwd, timeout: 45000 });
  if (result.error) throw result.error;
  return result;
}

const python = values.python ?? (process.platform === 'win32' ? 'python' : 'python3');
const generator = fileURLToPath(new URL('./dnl_restart_sampling_reference.py', import.meta.url));
const regenerated = processResult(python, [generator]);
assert.equal(regenerated.status, 0, regenerated.stderr.toString());
assert.deepEqual(JSON.parse(regenerated.stdout), JSON.parse(fixture));

function normalize(item, wire) {
  assert.equal(wire.readUInt16BE(7), 0);
  assert.equal(wire.readUInt16BE(item.dnlOffset), 0xffdc);
  assert.equal(wire.readUInt16BE(item.dnlOffset + 4), frame.height);
  const head = Buffer.from(wire.subarray(0, item.dnlOffset));
  head.writeUInt16BE(frame.height, 7);
  const known = Buffer.concat([head, wire.subarray(-2)]);
  assert.equal(known.toString('hex'), item.knownHeightHex);
  assert.equal(sha256(known.subarray(item.entropyOffset, -2)), item.scanSha256);
  item.restartOffsets.forEach((offset, i) => assert.equal(wire.readUInt16BE(offset), 0xffd0 + i));
  return known;
}

function charlsAttempt(oracle, wire) {
  try {
    oracle.decode(wire);
  } catch (error) {
    assert.match(error.message, /^errorCode: 7,/);
    return { status: 'reference_unsupported', code: 7, message: error.message };
  }
  assert.fail('CharLS unexpectedly accepted sampled input; check the returned component geometry and samples');
}

function checkDecode(stats, structure, item, wire, deferred) {
  const dnl = deferred ? structure.markers.find(({ code }) => code === 0xdc) : undefined;
  const compressedEnd = deferred ? item.dnlOffset : wire.length - 2;
  assert.equal(stats.inputConsumed, wire.length);
  assert.equal(stats.outputProduced, 72);
  assert.equal(stats.rows, 8);
  if (deferred) {
    assert.equal(stats.firstRowInputConsumed, item.dnlOffset + 6);
    assert.deepEqual({ offset: dnl?.offset, length: dnl?.length }, { offset: item.dnlOffset, length: 6 });
  } else {
    assert.ok(stats.firstRowInputConsumed < wire.length - 2);
  }
  assert.equal(structure.eoiOffset, wire.length - 2);
  assert.equal(structure.scans[0].entropyOffset, item.entropyOffset);
  assert.equal(structure.scans[0].endOffset, compressedEnd);
  assert.equal(structure.scans[0].restartInterval, item.restartInterval);
  assert.equal(structure.scans[0].restartCount, item.restartOffsets.length);
  assert.equal(structure.scans[0].preset.reset, scan.lse[4]);
  assert.equal(structure.scans[0].near, scan.near);
  assert.equal(structure.scans[0].interleave, scan.ilv);
  assert.equal(structure.scans[0].completed, true);
}

function delivered(planes) {
  const samples = [];
  for (let mcu = 0; mcu < 3; mcu++) {
    for (const [index, plane] of planes.entries()) {
      const rows = frame.components[index].vSampling;
      samples.push(...plane.slice(mcu * rows * widths[index], (mcu + 1) * rows * widths[index]));
    }
  }
  return samples;
}

function nativeCommand(path, distro) {
  if (!path) return null;
  const exe = resolve(path);
  if (!distro) return { run: (args, input) => processResult(exe, args, input), inputPath: (value) => value };
  const wsl = ['--distribution', distro, '--exec'];
  const inputPath = (value) => {
    const converted = processResult('wsl.exe', [...wsl, 'wslpath', '-a', '-u', value]);
    assert.equal(converted.status, 0, converted.stderr.toString());
    return converted.stdout.toString().trim();
  };
  const binary = inputPath(exe);
  return {
    run: (args, input) => processResult('wsl.exe', [...wsl, binary, ...args], input),
    inputPath,
  };
}

function decodeNative(run, item, wire, deferred, chunk) {
  const raw = run(['decode', '-', '-', 'raw-le', chunk], wire);
  assert.equal(raw.status, 0, raw.stderr.toString());
  assert.deepEqual([...raw.stdout], delivered(item.planes));
  const inspected = run(['inspect', '-', chunk, '--json'], wire);
  assert.equal(inspected.status, 0, inspected.stderr.toString());
  const info = JSON.parse(inspected.stdout);
  assert.deepEqual(info.components.map(({ width, height }) => [width, height]), [[9, 5], [9, 3]]);
  checkDecode({ inputConsumed: info.inputBytes, outputProduced: info.samples,
    rows: info.rows, firstRowInputConsumed: info.firstRowInputConsumed }, info, item, wire, deferred);
}

async function checkNativeRoundTrip(native, item) {
  const directory = await mkdtemp(join(tmpdir(), 'moonjls-native-restart-'));
  try {
    const paths = await Promise.all(sourcePlanes.map(async (samples, i) => {
      const path = join(directory, `plane-${i}.pgm`);
      const header = Buffer.from(`P5\n${widths[i]} ${heights[i]}\n255\n`);
      await writeFile(path, Buffer.concat([header, Buffer.from(samples)]));
      return native.inputPath(path);
    }));
    const canonical = item.copyPadding ?? item;
    for (const chunk of chunks) {
      const encoded = native.run(['encode-pgms', scan.near, '-', '--ilv', scan.ilv,
        '--sampling', '1x2,1x1', '--restart', item.restartInterval,
        '--reset', scan.lse[4], '--chunk', chunk, ...paths]);
      assert.equal(encoded.status, 0, encoded.stderr.toString());
      const ordinary = encoded.stdout;
      assert.equal(ordinary.readUInt16BE(7), frame.height);
      assert.deepEqual(ordinary.subarray(-2), eoi);
      assert.equal(sha256(ordinary.subarray(item.entropyOffset, -2)), canonical.scanSha256);
      const dnlOffset = ordinary.length - 2;
      const deferred = Buffer.concat([ordinary.subarray(0, dnlOffset),
        Buffer.of(0xff, 0xdc, 0, 4, 0, frame.height), eoi]);
      deferred.writeUInt16BE(0, 7);
      const expected = { ...item, dnlOffset, planes: canonical.planes };
      decodeNative(native.run, expected, ordinary, false, chunk);
      decodeNative(native.run, expected, deferred, true, chunk);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function hpHeader(item, wire) {
  const result = Buffer.from(wire.subarray(0, item.entropyOffset));
  const lse = result.indexOf(Buffer.of(0xff, 0xf8));
  [255, 6, 12, 28].forEach((value, index) => result.writeUInt16BE(value, lse + 5 + index * 2));
  const sos = result.indexOf(Buffer.of(0xff, 0xda));
  result[12] = result[sos + 5] = 1;
  result[15] = result[sos + 7] = 2;
  return result;
}

async function readPgm(path) {
  const data = await readFile(path);
  const header = /^P5\n(\d+) (\d+)\n255\n/.exec(data.subarray(0, 64).toString('ascii'));
  assert.ok(header, path);
  return { size: header.slice(1).map(Number), pixels: [...data.subarray(header[0].length)] };
}

async function hpAttempt(exe, directory, name, wire) {
  const source = name + '.jls';
  const destinations = [name + '-0.pgm', name + '-1.pgm'];
  await writeFile(join(directory, source), wire);
  const result = processResult(exe, [source, ...destinations], undefined, directory);
  return { exit: result.status, stderr: result.stderr.toString().trim(), sha256: sha256(wire),
    outputs: destinations.map((path) => join(directory, path)) };
}

async function verifyHp(exe, item, wire, known) {
  const directory = await mkdtemp(join(tmpdir(), 'moonjls-hp-restart-'));
  try {
    const direct = await hpAttempt(exe, directory, 'original', wire);
    assert.notEqual(direct.exit, 0);
    assert.match(direct.stderr, /Image size must be positive/);
    const header = hpHeader(item, known);
    const full = await hpAttempt(exe, directory, 'normalized',
      Buffer.concat([header, known.subarray(item.entropyOffset)]));
    const fullOutputs = await Promise.all(full.outputs.map(readPgm));
    const firstMismatches = fullOutputs.map(({ pixels }, i) => {
      const index = item.planes[i].findIndex((value, p) => value !== pixels[p]);
      return { index, expected: item.planes[i][index], observed: pixels[index] };
    });
    assert.ok(firstMismatches.some(({ index }) => index >= 0));
    const dri = header.indexOf(Buffer.of(0xff, 0xdd));
    const strip = Buffer.concat([header.subarray(0, dri), header.subarray(dri + 6)]);
    let byteStart = item.entropyOffset;
    const intervals = [];
    for (const [index, end] of [...item.restartOffsets, item.dnlOffset].entries()) {
      const mcuStart = index * item.restartInterval;
      const count = Math.min(item.restartInterval, 3 - mcuStart);
      const entropy = wire.subarray(byteStart, end);
      strip.writeUInt16BE(count * 2, 7);
      const run = await hpAttempt(exe, directory, `interval-${index}`, Buffer.concat([strip, entropy, eoi]));
      assert.equal(run.exit, 0, run.stderr);
      const output = await Promise.all(run.outputs.map(readPgm));
      for (const [component, { size, pixels }] of output.entries()) {
        const rowsPerMcu = frame.components[component].vSampling;
        const start = mcuStart * rowsPerMcu * 9;
        const expected = item.planes[component].slice(start, start + count * rowsPerMcu * 9);
        assert.deepEqual(size, [9, count * rowsPerMcu]);
        assert.equal(pixels.length, size[0] * size[1]);
        assert.deepEqual(pixels.slice(0, expected.length), expected);
      }
      intervals.push({ entropySha256: sha256(entropy), streamSha256: run.sha256, exit: run.exit });
      byteStart = end + 2;
    }
    return {
      version: 'HP JPEG-LS 1.00N', executableSha256: sha256(await readFile(exe)),
      direct: { status: 'reference_unsupported', exit: direct.exit, message: direct.stderr },
      normalizedFull: { status: 'samples_mismatch', streamedGeometry: fullOutputs.map(({ size }) => size),
        exit: full.exit, streamSha256: full.sha256, message: full.stderr, firstMismatches },
      normalizedIntervals: { status: 'passed', intervals,
        transformation: 'Separate restart intervals, normalize IDs and preset, supply whole MCU height, crop coded padding.' },
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const native = nativeCommand(values['native-exe'], values['native-wsl']);
const report = {
  status: native ? 'passed' : 'partial', chunks, frame, scan,
  standard: 'ITU-T T.87 搂4.3.1, B.4, C.2.2, C.2.4.1.1, C.2.5, C.2.6 and D.4',
  componentSizes: widths.map((width, i) => [width, heights[i]]),
  fixedReference: { status: 'passed', source: 'sampled_point_transform_reference.py independently encoded and decoded each restart interval',
    fixtureSha256: sha256(fixture), actualSamples: 72, mcus: 3, maxSampleError: 1 },
  cases: [],
};
const oracle = await createOracle();
try {
  for (const item of cases) {
    const wire = Buffer.from(item.deferredHex, 'hex');
    const known = normalize(item, wire);
    const evidence = {
      restartInterval: item.restartInterval, codedPaddingRows: item.codedPaddingRows, paddingMode: item.paddingMode,
      restartOffsets: item.restartOffsets, dnlOffset: item.dnlOffset, consumed: wire.length,
      encoderCopyPaddingScanSha256: (item.copyPadding ?? item).scanSha256,
      originalSha256: sha256(wire), normalizedSha256: sha256(known), unchangedScanSha256: item.scanSha256,
      charls: { name: 'CharLS Wasm', version: '0.10.0', direct: charlsAttempt(oracle, wire),
        normalized: charlsAttempt(oracle, known) },
      hp: values['hp-decoder'] ? await verifyHp(resolve(values['hp-decoder']), item, wire, known) : { status: 'not_run' },
      backends: {},
    };
    const configuration = {
      ...frame, scans: [{
        componentIds: scan.ids, near: scan.near, interleave: scan.ilv,
        restartInterval: item.restartInterval, preset: { reset: scan.lse[4] },
      }],
    };
    for (const backend of ['js', 'wasm-gc']) {
      const core = await loadCore({ backend });
      for (const chunk of chunks) {
        const options = { inputChunkSize: chunk, outputChunkSize: chunk };
        for (const [input, deferred] of [[wire, true], [known, false]]) {
          const decoded = await decodePlanarImage(core, input, options);
          assert.deepEqual(decoded.frameInfo, frame);
          assert.deepEqual(decoded.planes.map((plane) => [...plane]), item.planes);
          checkDecode(decoded.stats, decoded.structure, item, input, deferred);
        }
        const encoded = await encodePlanarImage(core, configuration,
          sourcePlanes.map((plane) => Uint16Array.from(plane)), { ...options, deferHeight: true });
        const codestream = Buffer.from(encoded.bytes);
        assert.equal(codestream.readUInt16BE(7), 0);
        assert.equal(codestream.readUInt16BE(codestream.length - 8), 0xffdc);
        const canonical = item.copyPadding ?? item;
        assert.equal(sha256(codestream.subarray(item.entropyOffset, -8)), canonical.scanSha256);
        const restored = await decodePlanarImage(core, codestream, options);
        assert.deepEqual(restored.planes.map((plane) => [...plane]), canonical.planes);
      }
      evidence.backends[backend] = { fixed: 'passed', knownHeight: 'passed', ownRoundTrip: 'passed' };
    }
    if (native) {
      for (const chunk of chunks) {
        decodeNative(native.run, item, wire, true, chunk);
        decodeNative(native.run, item, known, false, chunk);
      }
      await checkNativeRoundTrip(native, item);
      evidence.backends.native = {
        fixed: 'passed', knownHeight: 'passed', ownRoundTripKnownHeight: 'passed',
        ownEntropyRewrappedWithDnl: 'passed',
      };
    }
    report.cases.push(evidence);
  }
} finally {
  oracle.close();
}
console.log(JSON.stringify(report, null, 2));
