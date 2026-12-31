/**
 * Vercel Node runtime emulator for the simulation workflow.
 *
 * Evaluates the deployment's real `.vercel/output/config.json` route table the
 * way the Build Output API v3 does, over the prebuilt directory produced by
 * scripts/build-vercel.mjs:
 *   - `{ handle: 'filesystem' }`: serve the static file under
 *     `.vercel/output/static` when it exists, otherwise fall through;
 *   - `{ src, has, dest }`: regex on the pathname + `has` header conditions
 *     (header value treated as ^...$ like Vercel's router); a `dest` pointing
 *     at a static file serves it, a `dest` of `/backend` invokes the Node
 *     function in `.vercel/output/functions/backend.func` as a request/response
 *     handler with `req.url` rewritten to the destination and the original path
 *     in `x-vercel-original-path` (what api/vercel.ts recovers);
 *   - `{ src, status }`: terminate with that status (the missing-asset 404).
 *
 * The Node function reads configuration from process.env on Vercel (no
 * bindings), so env is applied there before the bundle is imported.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

/** `has` conditions from the route table: header regex is anchored like Vercel. */
function hasMatches(conditions, req) {
  for (const cond of conditions ?? []) {
    if (cond?.type !== 'header' || !cond.key || typeof cond.value !== 'string') return false;
    const raw = req.headers[String(cond.key).toLowerCase()];
    const value = Array.isArray(raw) ? raw.join(', ') : raw;
    if (typeof value !== 'string') return false;
    try {
      if (!new RegExp(`^${cond.value}$`).test(value)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function startVercel({ root, port, env, log = () => {} }) {
  Object.assign(process.env, env);

  const output = path.join(path.resolve(root), '.vercel', 'output');
  const staticRoot = path.join(output, 'static');
  const config = JSON.parse(await readFile(path.join(output, 'config.json'), 'utf8'));
  const routes = Array.isArray(config.routes) ? config.routes : [];

  const fnDir = path.join(output, 'functions', 'backend.func');
  const vcConfig = JSON.parse(await readFile(path.join(fnDir, '.vc-config.json'), 'utf8'));
  const handlerPath = path.join(fnDir, vcConfig.handler || 'index.mjs');
  const handlerModule = await import(pathToFileURL(handlerPath).href);
  const handler = handlerModule.default;
  if (typeof handler !== 'function') {
    throw new Error(`${handlerPath} has no default request handler`);
  }

  const stats = { static: 0, backend: 0, rewriteToStatic: 0, status: 0 };

  /** Serve a path from the static directory if it is a regular file. */
  const serveStatic = async (pathname, req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    let decoded = pathname;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      /* keep raw path */
    }
    let rel = decoded.replace(/^\/+/, '');
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const target = path.resolve(staticRoot, rel);
    if (target !== staticRoot && !target.startsWith(staticRoot + path.sep)) return false;
    // Read first, decide after: no stat-then-read race window. A directory or a
    // file that vanishes between resolve and open both land in the catch.
    let body = null;
    try {
      body = await readFile(target);
    } catch {
      body = null;
    }
    if (body === null) return false;
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(body.byteLength),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };

  const server = createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const parsed = new URL(rawUrl, `http://${req.headers.host || `127.0.0.1:${port}`}`);
      const pathname = parsed.pathname;
      const search = parsed.search;

      for (const route of routes) {
        if (route.handle === 'filesystem') {
          if (await serveStatic(pathname, req, res)) {
            stats.static += 1;
            return;
          }
          continue;
        }
        if (typeof route.src === 'string') {
          let re;
          try {
            re = new RegExp(route.src);
          } catch {
            continue;
          }
          if (!re.test(pathname)) continue;
        }
        if (Array.isArray(route.has) && !hasMatches(route.has, req)) continue;

        if (typeof route.dest === 'string') {
          if (route.dest === '/backend') {
            stats.backend += 1;
            // Vercel rewrites the upstream URL to the destination and exposes
            // the path the client asked for; api/vercel.ts recovers it from
            // x-vercel-original-path (see originalPathname()).
            const destPath = route.dest;
            req.url = `${destPath}${search}`;
            req.headers['x-vercel-original-path'] = pathname;
            req.headers['x-forwarded-proto'] = 'http';
            req.headers['x-forwarded-host'] = req.headers.host || `127.0.0.1:${port}`;
            await handler(req, res);
            return;
          }
          // Rewrite to a static file (`^/(.*)$` navigation fallback -> /index.html).
          if (await serveStatic(route.dest, req, res)) {
            stats.rewriteToStatic += 1;
            return;
          }
          stats.status += 1;
          res.writeHead(404);
          res.end();
          return;
        }
        if (typeof route.status === 'number') {
          stats.status += 1;
          res.writeHead(route.status);
          res.end();
          return;
        }
      }

      stats.status += 1;
      res.writeHead(404);
      res.end();
    } catch (e) {
      log(`[vercel] request error: ${e?.stack ?? e}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('vercel emulator error');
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
