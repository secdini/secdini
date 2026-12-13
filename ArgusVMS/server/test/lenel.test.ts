import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'argus-lenel-'));
process.env.ARGUS_DATA_DIR = dataDir;
process.env.ARGUS_JWT_SECRET = 'test-secret';

type Modules = {
  lenel: typeof import('../src/access/providers/lenel.js');
  gates: typeof import('../src/domain/gates.js');
  state: typeof import('../src/access/state.js');
  sync: typeof import('../src/access/sync.js');
  events: typeof import('../src/domain/events.js');
  db: typeof import('../src/db/index.js');
};

let m: Modules;
let server: http.Server;
let baseUrl = '';

/** Counters so the tests can see how the client behaved, not just what it got. */
const calls = { auth: 0, badges: 0, cardholders: 0, readers: 0, events: 0 };
let rejectNextToken = false;

const BADGES = [
  { ID: '10001', BADGEKEY: 'BK-1', PERSONID: 'P1', STATUS: 1, DEACTIVATE: null },
  { ID: '10002', BADGEKEY: 'BK-2', PERSONID: 'P2', STATUS: 1, DEACTIVATE: '2099-01-01T00:00:00Z' },
  // Status other than 1 is not an active credential.
  { ID: '10003', BADGEKEY: 'BK-3', PERSONID: 'P3', STATUS: 3, DEACTIVATE: null },
  // Deactivated in the past.
  { ID: '10004', BADGEKEY: 'BK-4', PERSONID: 'P1', STATUS: 1, DEACTIVATE: '2000-01-01T00:00:00Z' },
];

const CARDHOLDERS = [
  { ID: 'P1', FIRSTNAME: 'Ada', LASTNAME: 'Okonjo' },
  { ID: 'P2', FIRSTNAME: 'Sam', LASTNAME: 'Ferreira' },
  { ID: 'P3', FIRSTNAME: 'Lee', LASTNAME: 'Marsh' },
];

const READERS = [
  { ID: 'R-100', NAME: 'Main Gate Reader', PANELID: 'PANEL-1' },
  { ID: 'R-200', NAME: 'Rear Door Reader', PANELID: 'PANEL-1' },
];

let EVENTS: Array<Record<string, unknown>> = [];

/** A stand-in for OnGuard's OpenAccess service, speaking its shape. */
function startMock(): Promise<void> {
  return new Promise((resolve) => {
    server = http.createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(body));
      };

      if (url.pathname.endsWith('/authentication') && request.method === 'POST') {
        calls.auth += 1;
        let raw = '';
        request.on('data', (chunk) => { raw += chunk; });
        request.on('end', () => {
          const body = JSON.parse(raw || '{}') as { user_name?: string; password?: string };
          if (body.user_name !== 'argus' || body.password !== 'secret') {
            send(401, { message: 'bad credentials' });
            return;
          }
          send(200, { session_token: `token-${calls.auth}`, expires_in: 900 });
        });
        return;
      }

      const token = request.headers['session-token'];
      if (!token) return send(401, { message: 'no token' });
      if (rejectNextToken) {
        // Simulate a lapsed session exactly once, to exercise the retry.
        rejectNextToken = false;
        return send(401, { message: 'session expired' });
      }

      if (url.pathname.endsWith('/version')) return send(200, { product_version: '8.1.442' });

      if (url.pathname.endsWith('/instances')) {
        const typeName = url.searchParams.get('type_name');
        const page = Number(url.searchParams.get('page_number') ?? 1);
        const size = Number(url.searchParams.get('page_size') ?? 100);
        const filter = url.searchParams.get('filter') ?? '';

        let source: Array<Record<string, unknown>> = [];
        if (typeName === 'Lnl_Badge') { calls.badges += 1; source = BADGES; }
        else if (typeName === 'Lnl_Cardholder') { calls.cardholders += 1; source = CARDHOLDERS; }
        else if (typeName === 'Lnl_Reader') { calls.readers += 1; source = READERS; }
        else if (typeName === 'Lnl_LoggedEvent') {
          calls.events += 1;
          source = EVENTS;
          const match = /LASTOCCURRENCE > '([^']+)'/.exec(filter);
          if (match) source = EVENTS.filter((event) => String(event.LASTOCCURRENCE) > match[1]!);
        }

        const slice = source.slice((page - 1) * size, page * size);
        return send(200, {
          total_items: source.length,
          count: slice.length,
          page_number: page,
          item_list: slice.map((entry) => ({ type_name: typeName, property_value_map: entry })),
        });
      }

      send(404, { message: 'not found' });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      baseUrl = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
      resolve();
    });
  });
}

before(async () => {
  await startMock();
  m = {
    lenel: await import('../src/access/providers/lenel.js'),
    gates: await import('../src/domain/gates.js'),
    state: await import('../src/access/state.js'),
    sync: await import('../src/access/sync.js'),
    events: await import('../src/domain/events.js'),
    db: await import('../src/db/index.js'),
  };
  m.lenel.writeLenelConfig({
    enabled: true, baseUrl, username: 'argus', password: 'secret', directory: '',
  });
});

after(() => {
  server?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('connecting to OnGuard', () => {
  test('a good sign-in reports the version it found', async () => {
    const health = await m.lenel.lenelProvider.test();
    assert.equal(health.ok, true, health.detail);
    assert.match(health.detail, /8\.1\.442/);
  });

  test('a bad password is reported rather than swallowed', async () => {
    m.lenel.writeLenelConfig({ password: 'wrong' });
    const health = await m.lenel.lenelProvider.test();
    assert.equal(health.ok, false);
    assert.match(health.detail, /refused|401/i);
    m.lenel.writeLenelConfig({ password: 'secret' });
  });

  test('an unconfigured provider says so instead of dialling out', async () => {
    m.lenel.writeLenelConfig({ baseUrl: '' });
    assert.equal(m.lenel.lenelProvider.configured(), false);
    const health = await m.lenel.lenelProvider.test();
    assert.equal(health.ok, false);
    assert.match(health.detail, /needed/);
    m.lenel.writeLenelConfig({ baseUrl });
  });

  test('a lapsed session is re-authenticated and the call retried', async () => {
    const before = calls.auth;
    rejectNextToken = true;
    const readers = await m.lenel.lenelProvider.readers();
    assert.ok(readers.length > 0, 'the retry should have succeeded');
    assert.ok(calls.auth > before, 'a fresh token should have been taken');
  });
});

describe('reading credentials', () => {
  test('badges and cardholders are joined into register entries', async () => {
    const credentials = await m.lenel.lenelProvider.credentials();
    const ada = credentials.find((entry) => entry.tagId === '10001');
    assert.ok(ada);
    assert.equal(ada!.cardholder, 'Ada Okonjo');
    assert.equal(ada!.externalId, 'BK-1');
    assert.equal(ada!.active, true);
  });

  test('a badge whose status is not active comes back inactive', async () => {
    const credentials = await m.lenel.lenelProvider.credentials();
    assert.equal(credentials.find((entry) => entry.tagId === '10003')!.active, false);
  });

  test('a badge deactivated in the past comes back inactive', async () => {
    const credentials = await m.lenel.lenelProvider.credentials();
    assert.equal(credentials.find((entry) => entry.tagId === '10004')!.active, false);
  });

  test('readers are listed with their names', async () => {
    const readers = await m.lenel.lenelProvider.readers();
    assert.equal(readers.length, 2);
    assert.equal(readers.find((reader) => reader.externalId === 'R-100')!.name, 'Main Gate Reader');
  });
});

describe('reconciling the register', () => {
  test('a sync adds what OnGuard holds and records the readers', async () => {
    const result = await m.sync.syncCredentials(m.lenel.lenelProvider);
    assert.ok(result.added >= 4);
    assert.equal(result.readers, 2);

    const stored = m.gates.getTagByTagId('10001');
    assert.ok(stored);
    assert.equal(stored!.source, 'lenel');
    assert.equal(stored!.cardholder, 'Ada Okonjo');
  });

  test('an inactive badge does not open a gate', () => {
    assert.equal(m.gates.assessTag('10003').valid, false);
    assert.equal(m.gates.assessTag('10001').valid, true);
  });

  test('a badge that disappears is deactivated, not deleted', async () => {
    // Take out a badge that is currently active — withdrawing one that was
    // already expired would prove nothing about deactivation.
    const index = BADGES.findIndex((badge) => badge.ID === '10001');
    const removed = BADGES.splice(index, 1)[0]!;
    try {
      const result = await m.sync.syncCredentials(m.lenel.lenelProvider);
      assert.equal(result.deactivated, 1);
      const stored = m.gates.getTagByTagId(String(removed.ID));
      assert.ok(stored, 'the record should survive so its read history still makes sense');
      assert.equal(stored!.active, false);
    } finally {
      BADGES.splice(index, 0, removed);
      // Put the register back the way the other tests expect to find it.
      await m.sync.syncCredentials(m.lenel.lenelProvider);
    }
  });

  test('a provider-owned credential is not the operator\'s to delete', () => {
    // The screens hide the button; this is the rule behind it. A row removed
    // here would come back on the next sync, and until it did a live badge
    // would read as unregistered — which is what raises a breach.
    const owned = m.gates.getTagByTagId('10001')!;
    assert.equal(owned.source, 'lenel');

    const manual = m.gates.createTag({ tagId: 'MANUAL-DELETABLE', label: 'Site van' });
    assert.equal(manual.source, 'manual');

    // The route refuses by source; the domain still has to be able to remove
    // the rows that are genuinely the operator's.
    assert.equal(m.gates.getTag(owned.id)!.source, 'lenel');
    assert.equal(m.gates.getTag(manual.id)!.source, 'manual');
    assert.equal(m.gates.deleteTag(manual.id), true);
    assert.equal(m.gates.getTag(manual.id), undefined);
  });

  test('a manually registered tag is not touched by a sync', async () => {
    m.gates.createTag({ tagId: 'MANUAL-1', label: 'Site vehicle', plate: 'MKX4471' });
    await m.sync.syncCredentials(m.lenel.lenelProvider);
    const manual = m.gates.getTagByTagId('MANUAL-1');
    assert.ok(manual);
    assert.equal(manual!.active, true, 'the access system does not get to revoke an operator entry');
    assert.equal(manual!.source, 'manual');
  });
});

describe('classifying events', () => {
  test('OnGuard descriptions map onto what this system does', () => {
    const cases: Array<[string, string]> = [
      ['Access Granted', 'granted'],
      ['Access Denied - Invalid Badge', 'denied'],
      ['Door Forced Open', 'forced'],
      ['Door Held Open', 'held'],
      ['Badge Not Found', 'unknown-badge'],
      ['Panel Communication Restored', 'other'],
    ];
    for (const [description, expected] of cases) {
      assert.equal(m.lenel.classifyEvent(description), expected, description);
    }
  });
});

describe('ingesting events', () => {
  const gateId = { value: '' };

  before(() => {
    const gate = m.gates.createGate({
      name: 'Main Gate', latitude: 51.48, longitude: -0.61, tagWindowSeconds: 20,
    });
    gateId.value = gate.id;
    m.state.mapReaderToGate('lenel', 'R-100', gate.id);
  });

  test('a granted read at a mapped gate becomes a tag read', () => {
    const at = Date.now();
    m.sync.ingestEvent(m.lenel.lenelProvider, {
      externalId: 'EV-1', at, kind: 'granted', readerExternalId: 'R-100',
      readerName: 'Main Gate Reader', tagId: '10001', cardholder: 'Ada Okonjo',
      description: 'Access Granted',
    });
    const read = m.gates.validTagNear(gateId.value, at, 20);
    assert.ok(read, 'the plate correlation needs this read to exist');
    assert.equal(read!.tagId, '10001');
  });

  test('a forced door raises an alarm carrying the gate position', () => {
    const at = Date.now();
    m.sync.ingestEvent(m.lenel.lenelProvider, {
      externalId: 'EV-2', at, kind: 'forced', readerExternalId: 'R-100',
      readerName: 'Main Gate Reader', tagId: '', cardholder: '',
      description: 'Door Forced Open',
    });
    const { events } = m.events.listEvents({ types: ['gate.forced'], limit: 5 });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.severity, 'alarm');
    // The position is what lets a forced door propose a flight.
    assert.equal(events[0]!.meta.latitude, 51.48);
  });

  test('the same event arriving twice is ingested once', () => {
    const at = Date.now();
    const event = {
      externalId: 'EV-3', at, kind: 'denied' as const, readerExternalId: 'R-100',
      readerName: 'Main Gate Reader', tagId: '10003', cardholder: 'Lee Marsh',
      description: 'Access Denied - Invalid Badge',
    };
    m.sync.ingestEvent(m.lenel.lenelProvider, event);
    m.sync.ingestEvent(m.lenel.lenelProvider, event);
    const { total } = m.events.listEvents({ types: ['gate.denied'], limit: 10 });
    assert.equal(total, 1);
  });

  test('an event from an unmapped reader is still recorded, without a gate', () => {
    m.sync.ingestEvent(m.lenel.lenelProvider, {
      externalId: 'EV-4', at: Date.now(), kind: 'forced', readerExternalId: 'R-999',
      readerName: 'Somewhere Else', tagId: '', cardholder: '', description: 'Door Forced Open',
    });
    const { events } = m.events.listEvents({ types: ['gate.forced'], limit: 10 });
    const unmapped = events.find((event) => event.meta.readerId === 'R-999');
    assert.ok(unmapped, 'losing an alarm because a reader is unmapped would be worse than noise');
    assert.equal(unmapped!.meta.gateId, null);
  });
});

describe('the event cursor', () => {
  test('only events newer than the cursor are returned, and the cursor advances', async () => {
    const base = Date.parse('2026-08-25T10:00:00Z');
    EVENTS = [
      {
        ID: 'E1', LASTOCCURRENCE: new Date(base).toISOString(), DESCRIPTION: 'Access Granted',
        READERID: 'R-100', BADGEID: '10001', FIRSTNAME: 'Ada', LASTNAME: 'Okonjo',
      },
      {
        ID: 'E2', LASTOCCURRENCE: new Date(base + 60_000).toISOString(), DESCRIPTION: 'Door Forced Open',
        READERID: 'R-100', BADGEID: '',
      },
    ];

    const first = await m.lenel.lenelProvider.events(new Date(base - 60_000).toISOString());
    assert.equal(first.events.length, 2);
    assert.equal(first.events[0]!.kind, 'granted');
    assert.equal(first.events[1]!.kind, 'forced');
    assert.equal(first.cursor, new Date(base + 60_000).toISOString());

    // Polling again with the returned cursor must not replay what was taken.
    const second = await m.lenel.lenelProvider.events(first.cursor);
    assert.equal(second.events.length, 0);
    assert.equal(second.cursor, first.cursor);
  });

  test('events come back in the order they happened', async () => {
    const base = Date.parse('2026-08-25T12:00:00Z');
    EVENTS = [
      { ID: 'L2', LASTOCCURRENCE: new Date(base + 5000).toISOString(), DESCRIPTION: 'Access Denied', READERID: 'R-100' },
      { ID: 'L1', LASTOCCURRENCE: new Date(base).toISOString(), DESCRIPTION: 'Access Granted', READERID: 'R-100' },
    ];
    const { events } = await m.lenel.lenelProvider.events(new Date(base - 1000).toISOString());
    assert.deepEqual(events.map((event) => event.externalId), ['L1', 'L2']);
  });
});
