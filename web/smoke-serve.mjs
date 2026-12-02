import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWorkbench } from './build.mjs';

export async function serveWorkbench(directory, onAsset = () => {}, sourceRoot) {
  const dist = pathToFileURL(join(directory, 'dist') + sep);
  const build = await buildWorkbench(dist, sourceRoot);
  const prefix = `builds/${build.buildId}/`;
  const names = new Set(['web/index.html', 'web/build-info.json', ...Object.keys(build.assets)]);
  const mime = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.js': 'text/javascript',
    '.json': 'application/json', '.wasm': 'application/wasm' };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const relative = path === '/web/' ? 'web/index.html' : path.slice(1);
    const asset = relative.startsWith(prefix) ? relative.slice(prefix.length) : relative;
    if (!names.has(asset)) { response.writeHead(404).end(); return; }
    try {
      const file = await readFile(new URL(relative, dist));
      onAsset(path, file);
      response.writeHead(200, { 'content-type': mime[extname(relative)] ?? 'application/octet-stream' }).end(file);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((ready, fail) => server.once('error', fail).listen(0, '127.0.0.1', ready));
  return { url: `http://127.0.0.1:${server.address().port}/web/`, build, close() { server.close(); } };
}
