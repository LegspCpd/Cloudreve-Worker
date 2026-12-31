/**
 * EdgeOne Pages runtime emulator for the simulation workflow.
 *
 * Mirrors what EdgeOne Pages does in front of the catch-all Node cloud
 * function:
 *   1. GET/HEAD requests are served from the static publish directory
 *      (`edgeone-publish/`: index.html, assets/, locales/, ...) when the file
 *      exists, with the Cache-Control rules from edgeone.json `headers`;
 *   2. everything else (missing static files, non-GET methods, backend paths)
 *      falls through to `cloud-functions/[[default]].js`, invoked as
 *      `onRequest({ request, env: {} })` exactly like the platform adapter
 *      expects (the function reads configuration from process.env, there are
 *      no bindings on EdgeOne).
 *
 * Unlike the platform, this emulator runs the function in-process on Node, so
 * it also proves the bundle is still importable ESM with no platform-specific
 * globals missing.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RESERVED = new Set(['cloud-functions', 'edgeone.json', 'package.json']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json',
};

/** edgeone.json `headers[].source` patterns are exact paths or prefix globs. */
function sourceMatches(source, pathname) {
  if (source.endsWith('/*')) return pathname.startsWith(source.slice(0, -1));
  if (source === pathname) return true;
  return false;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return chunks.length ? Buffer.concat(chunks) : null;
}

export async function startEdgeOne({ root, port, env, log = () => {} }) {
  // EdgeOne has no bindings; every variable reaches the function via
  // process.env, exactly as api/makers.ts documents.
  Object.assign(process.env, env);
  root = path.resolve(root);

  const config = JSON.parse(await readFile(path.join(root, 'edgeone.json'), 'utf8'));
  const headerRules = Array.isArray(config.headers) ? config.headers : [];
  const bundle = await import(pathToFileURL(path.join(root, 'cloud-functions', '[[default]].js')).href);
  const onRequest = bundle.default ?? bundle.onRequest;
  if (typeof onRequest !== 'function') {
    throw new Error('cloud-functions/[[default]].js has no default/onRequest export');
  }

  const stats = { static: 0, function: 0 };

  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host || `127.0.0.1:${port}`;
      const url = `http://${host}${req.url || '/'}`;
      const pathname = new URL(url).pathname;
      let decoded = pathname;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        /* keep raw path when the escape is invalid */
      }

      // 1. static layer (GET/HEAD only, like the platform's static service).
      if ((req.method === 'GET' || req.method === 'HEAD') && !RESERVED.has(decoded.split('/')[1] ?? '')) {
        const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
        const target = path.resolve(root, rel);
        if (target === root || target.startsWith(root + path.sep)) {
          // Read first, decide after: no stat-then-read race window. A directory
          // or a file that vanishes between resolve and open both land here.
          let body = null;
          try {
            body = await readFile(target);
          } catch {
            body = null;
          }
          if (body !== null) {
            const headers = {
              'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
              'content-length': String(body.byteLength),
            };
            for (const rule of headerRules) {
              if (!sourceMatches(String(rule.source ?? ''), pathname)) continue;
              for (const h of rule.headers ?? []) {
                if (h?.key) headers[String(h.key).toLowerCase()] = String(h.value ?? '');
              }
            }
            stats.static += 1;
            res.writeHead(200, headers);
            res.end(req.method === 'HEAD' ? undefined : body);
            return;
          }
        }
      }

      // 2. catch-all cloud function.
      stats.function += 1;
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
      }
      const method = req.method || 'GET';
      const body = method !== 'GET' && method !== 'HEAD' ? await readBody(req) : null;
      const request = new Request(url, {
        method,
        headers,
        body: body && body.byteLength > 0 ? body : undefined,
      });
      // EdgeOne's onRequest receives no env object: the adapter falls back to
      // process.env (see api/makers.ts).
      const response = await onRequest({ request, env: {} });
      if (!response) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('empty cloud function response');
        return;
      }
      const outHeaders = {};
      for (const [name, value] of response.headers) {
        if (name.toLowerCase() === 'set-cookie') continue;
        outHeaders[name] = value;
      }
      const cookies = response.headers.getSetCookie?.() ?? [];
      if (cookies.length > 0) outHeaders['set-cookie'] = cookies;
      const buf = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, outHeaders);
      res.end(method === 'HEAD' ? undefined : buf);
    } catch (e) {
      log(`[edgeone] request error: ${e?.stack ?? e}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('edgeone emulator error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${port}`,
    stats,
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
