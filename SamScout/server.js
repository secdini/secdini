// SamScout server: serves the web UI and proxies SAM.gov so the API key never
// reaches the browser. No dependencies beyond Node itself.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NOTICE_TYPES,
  SET_ASIDES,
  TtlCache,
  ValidationError,
  createSamClient,
  htmlToText,
  parseEntityQuery,
  parseOpportunityQuery,
} from './lib/sam.js';
import { sampleDescription, searchSampleEntities, searchSampleOpportunities } from './lib/sample.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function createApp({ apiKey = '', cacheMinutes = 15, samBase, fetchImpl, now = () => new Date() } = {}) {
  const demo = !apiKey;
  const sam = demo
    ? null
    : createSamClient({ apiKey, base: samBase, fetchImpl, cache: new TtlCache({ ttlMs: cacheMinutes * 60_000 }) });

  const routes = {
    'GET /api/config': async () => ({
      demo,
      noticeTypes: NOTICE_TYPES,
      setAsides: SET_ASIDES,
    }),

    'GET /api/opportunities': async (url) => {
      const q = parseOpportunityQuery(Object.fromEntries(url.searchParams), now());
      const data = demo ? searchSampleOpportunities(q, now()) : await sam.searchOpportunities(q);
      return { ...data, demo, query: q };
    },

    'GET /api/opportunities/:id/description': async (url, { id }) => {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new ValidationError('Invalid notice ID');
      if (demo) {
        const html = sampleDescription(id, now());
        if (html == null) throw Object.assign(new Error('Notice not found'), { status: 404 });
        return { description: htmlToText(html) };
      }
      return { description: await sam.opportunityDescription(id) };
    },

    'GET /api/entities': async (url) => {
      const q = parseEntityQuery(Object.fromEntries(url.searchParams));
      const data = demo ? searchSampleEntities(q, now()) : await sam.searchEntities(q);
      return { ...data, demo };
    },
  };

  const compiled = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    const names = [];
    const re = new RegExp(
      `^${pattern.replace(/:(\w+)/g, (_, n) => {
        names.push(n);
        return '([^/]+)';
      })}$`,
    );
    return { method, re, names, handler };
  });

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  }

  function sendJson(res, status, obj) {
    send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  }

  async function serveStatic(res, pathname) {
    let rel;
    try {
      rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    } catch {
      return send(res, 400, 'Bad request');
    }
    const file = normalize(join(PUBLIC, rel));
    if (file !== PUBLIC && !file.startsWith(PUBLIC + sep)) return send(res, 403, 'Forbidden');
    try {
      const body = await readFile(file);
      send(res, 200, body, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    } catch {
      send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
  }

  return async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return send(res, 400, 'Bad request');
    }

    if (url.pathname.startsWith('/api/')) {
      const route = compiled.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) return sendJson(res, 404, { error: 'Not found' });
      try {
        const match = route.re.exec(url.pathname);
        const params = Object.fromEntries(route.names.map((n, i) => [n, decodeURIComponent(match[i + 1])]));
        return sendJson(res, 200, await route.handler(url, params));
      } catch (err) {
        const status = err.status || 500;
        if (status >= 500) console.error(`[${req.method} ${url.pathname}]`, err.message);
        return sendJson(res, status, { error: status === 500 ? 'Something went wrong' : err.message });
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(res, url.pathname);
  };
}

// Run directly: `node server.js`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.loadEnvFile(join(ROOT, '.env'));
  } catch {
    // No .env file: fall back to the real environment.
  }
  const apiKey = (process.env.SAM_API_KEY || '').trim();
  const port = Number(process.env.PORT) || 3000;
  const handler = createApp({
    apiKey,
    cacheMinutes: Number(process.env.CACHE_MINUTES ?? 15),
    samBase: process.env.SAM_API_BASE || undefined,
  });
  createServer(handler).listen(port, () => {
    console.log(`SamScout running at http://localhost:${port}`);
    console.log(apiKey ? 'Using live SAM.gov data.' : 'No SAM_API_KEY set: showing sample data.');
  });
}
