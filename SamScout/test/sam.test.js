import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ValidationError,
  createSamClient,
  htmlToText,
  normalizeEntity,
  normalizeOpportunity,
  parseEntityQuery,
  parseOpportunityQuery,
  toSamOpportunityParams,
} from '../lib/sam.js';
import { searchSampleEntities, searchSampleOpportunities } from '../lib/sample.js';
import { createApp } from '../server.js';

const NOW = new Date('2026-11-27T15:00:00Z');

test('defaults to the last 30 days, 25 results', () => {
  const q = parseOpportunityQuery({}, NOW);
  assert.equal(q.postedFrom, '2026-10-28');
  assert.equal(q.postedTo, '2026-11-27');
  assert.equal(q.limit, 25);
  assert.equal(q.offset, 0);
  assert.equal(q.openOnly, false);
});

test('builds SAM.gov parameters with MM/dd/yyyy dates', () => {
  const q = parseOpportunityQuery(
    { q: 'cloud', naics: '541512', setAside: 'sba', type: 'O', state: 'va', postedFrom: '2026-01-05', postedTo: '2026-02-01', openOnly: '1' },
    NOW,
  );
  const p = toSamOpportunityParams(q);
  assert.equal(p.get('postedFrom'), '01/05/2026');
  assert.equal(p.get('postedTo'), '02/01/2026');
  assert.equal(p.get('title'), 'cloud');
  assert.equal(p.get('ncode'), '541512');
  assert.equal(p.get('typeOfSetAside'), 'SBA');
  assert.equal(p.get('ptype'), 'o');
  assert.equal(p.get('state'), 'VA');
  assert.equal(p.get('rdlfrom'), '11/27/2026');
  assert.equal(p.has('api_key'), false);
});

test('rejects bad input', () => {
  const bad = [
    { postedFrom: '2026-13-01' },
    { postedFrom: '2026-02-30' },
    { postedFrom: '2026-03-01', postedTo: '2026-02-01' },
    { postedFrom: '2024-01-01', postedTo: '2026-01-01' },
    { naics: '54x' },
    { setAside: 'NOPE' },
    { type: 'z' },
    { state: 'Virginia' },
    { limit: '500' },
    { offset: '-1' },
  ];
  for (const query of bad) {
    assert.throws(() => parseOpportunityQuery(query, NOW), ValidationError, JSON.stringify(query));
  }
});

test('normalises a SAM.gov opportunity record', () => {
  const o = normalizeOpportunity({
    noticeId: 'abc123',
    title: 'Widgets',
    solicitationNumber: 'W1',
    fullParentPathName: 'DEPT OF DEFENSE.DEPT OF THE ARMY.W6QK ACC-APG',
    type: 'Solicitation',
    typeOfSetAside: 'SBA',
    typeOfSetAsideDescription: 'Total Small Business Set-Aside (FAR 19.5)',
    responseDeadLine: '2026-12-10T14:00:00-05:00',
    naicsCode: '332999',
    active: 'Yes',
    description: 'https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=abc123',
    pointOfContact: [{ type: 'primary', fullName: 'Pat', email: 'pat@example.gov' }],
    placeOfPerformance: { city: { name: 'Aberdeen' }, state: { code: 'MD' } },
    award: { amount: '1200.50', awardee: { name: 'Acme' } },
  });
  assert.equal(o.department, 'DEPT OF DEFENSE');
  assert.equal(o.subTier, 'DEPT OF THE ARMY');
  assert.equal(o.office, 'W6QK ACC-APG');
  assert.equal(o.hasDescription, true);
  assert.equal(o.inlineDescription, null);
  assert.equal(o.placeOfPerformance.state, 'MD');
  assert.equal(o.contacts[0].name, 'Pat');
  assert.equal(o.award.amount, 1200.5);
  assert.equal(o.award.awardee, 'Acme');
});

test('entity query requires exactly one identifier', () => {
  assert.throws(() => parseEntityQuery({}), ValidationError);
  assert.throws(() => parseEntityQuery({ uei: 'SHORT' }), ValidationError);
  assert.throws(() => parseEntityQuery({ uei: 'ABCDEFGHJKLM', name: 'x' }), ValidationError);
  assert.deepEqual(parseEntityQuery({ cage: 'ab12c' }), { uei: '', cage: 'AB12C', name: '' });
});

test('normalises an entity record', () => {
  const e = normalizeEntity({
    entityRegistration: { ueiSAM: 'ABCDEFGHJKLM', legalBusinessName: 'Acme', registrationStatus: 'Active', exclusionStatusFlag: 'Y' },
    coreData: { businessTypes: { businessTypeList: [{ businessTypeDesc: 'Woman Owned Business' }] } },
  });
  assert.equal(e.name, 'Acme');
  assert.equal(e.hasExclusion, true);
  assert.deepEqual(e.businessTypes, ['Woman Owned Business']);
});

test('htmlToText strips markup and keeps structure', () => {
  const text = htmlToText('<p>Hello &amp; welcome</p><script>alert(1)</script><ul><li>One</li><li>Two</li></ul>&#8217;');
  assert.equal(text, 'Hello & welcome\n• One\n• Two\n’');
});

test('sample search filters like the live API', () => {
  const all = searchSampleOpportunities(parseOpportunityQuery({}, NOW), NOW);
  assert.ok(all.total >= 8);
  const sdvosb = searchSampleOpportunities(parseOpportunityQuery({ setAside: 'SDVOSBC' }, NOW), NOW);
  assert.equal(sdvosb.total, 1);
  const open = searchSampleOpportunities(parseOpportunityQuery({ openOnly: '1' }, NOW), NOW);
  assert.ok(open.results.every((o) => !o.responseDeadline || o.responseDeadline.slice(0, 10) >= '2026-11-27'));
  assert.ok(open.total < all.total);
  assert.equal(searchSampleEntities({ uei: 'DEMOAB12CD34', cage: '', name: '' }, NOW).total, 1);
});

test('SAM client sends the key, caches, and redacts errors', async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (url.pathname.includes('entity')) {
      return new Response(JSON.stringify({ error: { message: `bad key ${url.searchParams.get('api_key')}` } }), { status: 400 });
    }
    return new Response(JSON.stringify({ totalRecords: 1, opportunitiesData: [{ noticeId: 'n1', title: 'T' }] }));
  };
  const { TtlCache } = await import('../lib/sam.js');
  const client = createSamClient({ apiKey: 'SECRET', fetchImpl: fakeFetch, cache: new TtlCache({ ttlMs: 60_000 }) });
  const q = parseOpportunityQuery({ q: 'x' }, NOW);
  const r1 = await client.searchOpportunities(q);
  const r2 = await client.searchOpportunities(q);
  assert.equal(r1.results[0].id, 'n1');
  assert.deepEqual(r1, r2);
  assert.equal(calls.length, 1, 'second call served from cache');
  assert.match(calls[0], /api_key=SECRET/);
  assert.match(calls[0], /\/opportunities\/v2\/search/);

  await assert.rejects(client.searchEntities({ uei: 'ABCDEFGHJKLM', cage: '', name: '' }), (err) => {
    assert.equal(err.message.includes('SECRET'), false);
    assert.match(err.message, /\*\*\*/);
    return true;
  });
});

test('SAM client explains rate limits', async () => {
  const client = createSamClient({ apiKey: 'K', fetchImpl: async () => new Response('slow down', { status: 429 }) });
  await assert.rejects(client.searchOpportunities(parseOpportunityQuery({}, NOW)), (err) => err.status === 429 && /rate limit/i.test(err.message));
});

// --- HTTP layer -------------------------------------------------------------

async function call(app, path) {
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise((r) => server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : await res.text() };
  } finally {
    server.close();
  }
}

test('demo server answers API routes', async () => {
  const app = createApp({ now: () => NOW });
  const cfg = await call(app, '/api/config');
  assert.equal(cfg.body.demo, true);

  const search = await call(app, '/api/opportunities?naics=5415');
  assert.equal(search.status, 200);
  assert.ok(search.body.results.length > 0);
  assert.ok(search.body.results.every((o) => o.naics.startsWith('5415')));

  const desc = await call(app, `/api/opportunities/${search.body.results[0].id}/description`);
  assert.equal(desc.status, 200);
  assert.ok(desc.body.description.length > 0);
  assert.equal(desc.body.description.includes('<'), false);

  const bad = await call(app, '/api/opportunities?naics=abc');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /NAICS/);

  const ent = await call(app, '/api/entities?name=demo');
  assert.equal(ent.body.total, 3);
});

test('static files are served and traversal is blocked', async () => {
  const app = createApp();
  const index = await call(app, '/');
  assert.equal(index.status, 200);
  assert.match(index.body, /SamScout/);
  assert.ok(index.headers.get('content-security-policy'));
  const escape = await call(app, '/..%2fpackage.json');
  assert.notEqual(escape.status, 200);
});
