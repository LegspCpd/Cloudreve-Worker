// Route table for the Vercel Build Output API v3 deployment (imported by
// scripts/build-vercel.mjs and locked down by test/vercel-contract.mjs).

// Vercel navigation-only Accept matcher, copied from Vercel's own static
// fallback route generator (packages/build-utils/src/static-files/routes.ts).
// The router anchors `has` header values with ^...$, so the pattern must allow
// surrounding media types, e.g. "text/html,application/xhtml+xml,...".
export const NAVIGATION_ACCEPT_RE =
  '.*(?:^|[,\\s])(?:text/html|application/xhtml\\+xml)(?=[,;\\s]|$)(?![^,]*;\\s*q=0(?:\\.0+)?(?:[,;\\s]|$)).*';

// `handle: 'filesystem'` serves static files first; the routes after it only
// run on a filesystem miss. Do not add `{ handle: 'miss' }`: Vercel rejects
// routes after that phase unless each one carries `check: true` (dest routes)
// or `continue: true` (non-dest routes). Vercel's own builders (backends,
// static fallback) put dispatch rules directly after `filesystem`.
export const VERCEL_ROUTES = {
  version: 3,
  routes: [
    { handle: 'filesystem' },
    { src: '^/(api|dav|s|f|d)(/.*)?$', dest: '/backend' },
    { src: '^/manifest\\.json$', dest: '/backend' },
    { src: '^/assets/.*$', status: 404 },
    {
      src: '^/(.*)$',
      has: [{ type: 'header', key: 'accept', value: NAVIGATION_ACCEPT_RE }],
      dest: '/index.html',
    },
    { src: '^/(.*)$', status: 404 },
  ],
};
