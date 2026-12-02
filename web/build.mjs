import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIdentity } from '../sdk/report-node.mjs';

const root = new URL('../', import.meta.url);
const entries = {
  web: ['index.html', 'style.css', 'app.mjs', 'labels.mjs', 'pgm.mjs', 'ppm.mjs', 'scan-inspector.mjs', 'preview.mjs', 'transport.mjs', 'run-report.mjs', 'compatibility.mjs', 'raster-export.mjs', 'multiplane-sample.mjs', 'multiplane.mjs', 'plane-controls.mjs',
    'samples/lily-8.ppm', 'samples/lily-16.ppm', 'samples/lily-sampled.jls', 'byte-digest.mjs',
    ...['sha2.js', '_md.js', '_u64.js', 'utils.js', 'LICENSE', 'package.json'].map(name => `vendor/noble-hashes/${name}`)],
  sdk: ['index.mjs', 'worker-client.mjs', 'worker.mjs', 'lunar.mjs', 'raster-exchange.mjs', 'verification-report.mjs', 'generated/core.mjs', 'generated/core.wasm'],
};

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function writeAsset(destination, name, bytes) {
  const asset = new URL(name, destination);
  await mkdir(new URL('./', asset), { recursive: true });
  await writeFile(asset, bytes);
}

export async function buildWorkbench(dist, sourceRoot = root) {
  const paths = Object.entries(entries).flatMap(([folder, names]) =>
    names.map((name) => `${folder}/${name}`));
  const files = new Map(await Promise.all(paths.map(async (name) =>
    [name, await readFile(new URL(name, sourceRoot))])));
  files.set('web/conformance-manifest.json', await readFile(new URL('tests/conformance/manifest.json', sourceRoot)));
  const assets = Object.fromEntries([...files].map(([name, bytes]) =>
    [name, { bytes: bytes.length, sha256: digest(bytes) }]));
  const { source } = await buildIdentity('js');
  const moduleManifest = await readFile(new URL('moon.mod', sourceRoot), 'utf8');
  const packageVersion = moduleManifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
  const buildId = digest(JSON.stringify({ source, assets, packageVersion }));
  const pinned = new URL(`builds/${buildId}/`, dist);
  const build = {
    buildId, source, assets, packageVersion,
    artifacts: {
      js: { name: 'core.mjs', sha256: assets['sdk/generated/core.mjs'].sha256 },
      'wasm-gc': { name: 'core.wasm', sha256: assets['sdk/generated/core.wasm'].sha256 },
    },
  };
  const manifest = JSON.stringify(build) + '\n';

  await Promise.all([...files].map(([name, bytes]) => writeAsset(pinned, name, bytes)));
  await writeAsset(pinned, 'web/build-info.json', manifest);

  // Stable aliases support the public asset links and older verification tools.
  // The workbench shell and its relative module/Worker imports use the pinned tree.
  await Promise.all([...files].filter(([name]) => name !== 'web/index.html')
    .map(([name, bytes]) => writeAsset(dist, name, bytes)));
  await writeAsset(dist, 'web/build-info.json', manifest);
  const shell = files.get('web/index.html').toString('utf8').replace(
    /((?:href|src)=")\.\/(style\.css|app\.mjs|build-info\.json|conformance-manifest\.json)"/g,
    (_, attribute, name) => `${attribute}../builds/${buildId}/web/${name}"`,
  );
  await writeAsset(dist, 'web/index.html', shell);
  await writeAsset(dist, 'index.html', '<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=web/"><title>MoonJLS</title><a href="web/">Open MoonJLS</a></html>\n');
  return build;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = new URL('./dist/', import.meta.url);
  const build = await buildWorkbench(dist);
  console.log(`Static workbench prepared in ${dist.href} (build ${build.buildId})`);
}
