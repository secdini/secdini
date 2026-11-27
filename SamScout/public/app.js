// SamScout front end. Plain DOM, no framework. All SAM.gov data is inserted as
// text (never as HTML), so notice content can't inject markup.

const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

// ---------------------------------------------------------------------------
// Storage (per-browser conveniences; the app works without it)

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(`samscout.${key}`);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`samscout.${key}`, JSON.stringify(value));
    } catch {
      /* private mode or storage full: ignore */
    }
  },
};

let saved = store.get('saved', {});
let savedSearches = store.get('searches', []);

// ---------------------------------------------------------------------------
// Formatting

const DAY = 86_400_000;
const fmtDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};
const fmtDateTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
const fmtMoney = (n) => (n == null || Number.isNaN(n) ? '—' : n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }));
const isoToday = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const isoDaysAgo = (n) => new Date(Date.now() - n * DAY).toLocaleDateString('en-CA');

function deadlineTag(iso) {
  if (!iso) return null;
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return null;
  const ms = due - Date.now();
  if (ms < 0) return h('span', { class: 'tag' }, 'Closed');
  const days = Math.floor(ms / DAY);
  const label = days === 0 ? 'Due today' : days === 1 ? '1 day left' : `${days} days left`;
  const tone = days <= 3 ? 'danger' : days <= 7 ? 'warn' : 'ok';
  return h('span', { class: `tag ${tone}`, title: `Responses due ${fmtDateTime(iso)}` }, label);
}

// ---------------------------------------------------------------------------
// API

async function api(path, params) {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  const res = await fetch(`${path}${qs}`, { headers: { Accept: 'application/json' } });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`Server returned ${res.status}`);
  }
  if (!res.ok) throw new Error(body.error || `Server returned ${res.status}`);
  return body;
}

// ---------------------------------------------------------------------------
// Opportunity cards

function opportunityCard(o) {
  const isSaved = Boolean(saved[o.id]);
  let details = null;

  const star = h('button', {
    class: 'star',
    'aria-pressed': String(isSaved),
    'aria-label': isSaved ? 'Remove from saved' : 'Save opportunity',
    title: isSaved ? 'Remove from saved' : 'Save',
    onclick: () => {
      toggleSaved(o);
      const now = Boolean(saved[o.id]);
      star.setAttribute('aria-pressed', String(now));
      star.textContent = now ? '★' : '☆';
      star.setAttribute('aria-label', now ? 'Remove from saved' : 'Save opportunity');
    },
  }, isSaved ? '★' : '☆');

  const toggle = () => {
    if (details) {
      details.remove();
      details = null;
      titleBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    details = opportunityDetails(o);
    card.append(details);
    titleBtn.setAttribute('aria-expanded', 'true');
  };
  const titleBtn = h('button', { 'aria-expanded': 'false', onclick: toggle }, o.title);

  const org = [o.department, o.subTier, o.office].filter(Boolean).join(' › ');
  const place = [o.placeOfPerformance.city, o.placeOfPerformance.state].filter(Boolean).join(', ');

  const card = h('article', { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', {}, titleBtn), star),
    org && h('p', { class: 'org' }, org),
    h('div', { class: 'tags' },
      deadlineTag(o.responseDeadline),
      o.type && h('span', { class: 'tag accent' }, o.type),
      o.setAside && h('span', { class: 'tag', title: o.setAside }, shortSetAside(o)),
      o.naics && h('span', { class: 'tag', title: 'NAICS code' }, `NAICS ${o.naics}`),
      place && h('span', { class: 'tag' }, place),
      h('span', { class: 'tag' }, `Posted ${fmtDate(o.postedDate)}`),
    ),
  );
  return card;
}

function shortSetAside(o) {
  return config.setAsides[o.setAsideCode] || o.setAside.replace(/\s*\(FAR [^)]*\)\s*$/, '');
}

function opportunityDetails(o) {
  const rows = [
    ['Solicitation #', o.solicitationNumber],
    ['Notice ID', o.id],
    ['Response deadline', fmtDateTime(o.responseDeadline)],
    ['Posted', fmtDate(o.postedDate)],
    ['Set-aside', o.setAside],
    ['NAICS / PSC', [o.naics, o.psc].filter(Boolean).join(' / ')],
    ['Place of performance', [o.placeOfPerformance.city, o.placeOfPerformance.state, o.placeOfPerformance.zip].filter(Boolean).join(', ')],
  ];
  if (o.award) {
    rows.push(['Awardee', o.award.awardee], ['Award amount', fmtMoney(o.award.amount)], ['Award date', fmtDate(o.award.date)]);
  }
  for (const c of o.contacts) {
    const who = [c.name, c.email, c.phone].filter(Boolean);
    if (who.length) rows.push([`Contact${c.type ? ` (${c.type})` : ''}`, contactNode(c)]);
  }

  const desc = h('div', { class: 'desc muted' }, o.hasDescription ? 'Loading description…' : 'No description provided.');
  if (o.inlineDescription) {
    desc.textContent = o.inlineDescription;
    desc.classList.remove('muted');
  } else if (o.hasDescription) {
    api(`/api/opportunities/${encodeURIComponent(o.id)}/description`)
      .then(({ description }) => {
        desc.textContent = description || 'No description provided.';
        desc.classList.toggle('muted', !description);
      })
      .catch((err) => {
        desc.textContent = `Couldn't load the description: ${err.message}`;
      });
  }

  const links = h('div', { class: 'links' },
    o.uiLink && h('a', { href: safeUrl(o.uiLink), target: '_blank', rel: 'noopener noreferrer' }, 'View on SAM.gov ↗'),
    o.attachments.slice(0, 10).map((u, i) => h('a', { href: safeUrl(u), target: '_blank', rel: 'noopener noreferrer' }, `Attachment ${i + 1} ↗`)),
  );

  return h('div', { class: 'details' },
    h('dl', {}, rows.filter(([, v]) => v).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    desc,
    links.childElementCount ? links : null,
  );
}

function contactNode(c) {
  const parts = [];
  if (c.name) parts.push(c.name);
  if (c.email) parts.push(h('a', { href: `mailto:${c.email}` }, c.email));
  if (c.phone) parts.push(c.phone);
  return h('span', {}, parts.flatMap((p, i) => (i ? [' · ', p] : [p])));
}

function safeUrl(u) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '#';
  } catch {
    return '#';
  }
}

function toggleSaved(o) {
  if (saved[o.id]) delete saved[o.id];
  else saved[o.id] = { ...o, savedAt: new Date().toISOString() };
  store.set('saved', saved);
  renderSavedCount();
  if (!$('#tab-saved').hidden) renderSaved();
}

function renderSavedCount() {
  const n = Object.keys(saved).length;
  $('#saved-count').textContent = n ? String(n) : '';
}

function renderSaved() {
  const list = $('#saved-list');
  const items = Object.values(saved).sort(byDeadline);
  list.replaceChildren(
    ...(items.length ? items.map(opportunityCard) : [h('div', { class: 'empty' }, 'Nothing saved yet. Star an opportunity to keep it here.')]),
  );
}

// ---------------------------------------------------------------------------
// Search

const state = { results: [], total: 0, offset: 0, limit: 25, lastParams: null };
let config = { demo: false, noticeTypes: {}, setAsides: {} };

const byDeadline = (a, b) => {
  const now = Date.now();
  const key = (o) => {
    const t = o.responseDeadline ? new Date(o.responseDeadline).getTime() : NaN;
    if (Number.isNaN(t)) return Infinity; // no deadline: last
    return t < now ? 1e15 + (now - t) : t; // closed: after open, most recent first
  };
  return key(a) - key(b);
};
const SORTS = {
  deadline: byDeadline,
  posted: (a, b) => String(b.postedDate).localeCompare(String(a.postedDate)),
  title: (a, b) => a.title.localeCompare(b.title),
};

function formParams() {
  const form = $('#search-form');
  const data = new FormData(form);
  const params = {};
  for (const [k, v] of data) if (String(v).trim()) params[k] = String(v).trim();
  params.openOnly = form.openOnly.checked ? '1' : '0';
  return params;
}

function fillForm(params) {
  const form = $('#search-form');
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') el.checked = params[el.name] !== '0';
    else el.value = params[el.name] ?? '';
  }
  if (!form.postedFrom.value) form.postedFrom.value = isoDaysAgo(30);
  if (!form.postedTo.value) form.postedTo.value = isoToday();
}

async function runSearch(offset = 0) {
  const params = { ...formParams(), offset: String(offset), limit: String(state.limit) };
  state.lastParams = params;
  const { offset: _o, limit: _l, ...urlParams } = params;
  history.replaceState(null, '', `?${new URLSearchParams(urlParams)}`);

  const results = $('#results');
  $('#summary').textContent = 'Searching…';
  results.setAttribute('aria-busy', 'true');
  try {
    const data = await api('/api/opportunities', params);
    if (state.lastParams !== params) return; // a newer search started
    Object.assign(state, { results: data.results, total: data.total, offset: data.offset });
    renderResults();
  } catch (err) {
    $('#summary').textContent = '';
    results.replaceChildren(h('div', { class: 'error' }, err.message));
    $('#pager').hidden = true;
    $('#export').disabled = true;
  } finally {
    results.removeAttribute('aria-busy');
  }
}

function renderResults() {
  const { results, total, offset, limit } = state;
  const sorted = [...results].sort(SORTS[$('#sort').value]);
  $('#results').replaceChildren(
    ...(sorted.length
      ? sorted.map(opportunityCard)
      : [h('div', { class: 'empty' }, 'No opportunities match. Try widening the date range or removing a filter.')]),
  );
  $('#summary').textContent = total
    ? `${total.toLocaleString()} opportunit${total === 1 ? 'y' : 'ies'}${config.demo ? ' (sample data)' : ''}`
    : '';
  $('#export').disabled = !results.length;

  const pages = Math.ceil(total / limit);
  $('#pager').hidden = pages <= 1;
  $('#page-info').textContent = `Page ${Math.floor(offset / limit) + 1} of ${pages}`;
  $('#prev').disabled = offset === 0;
  $('#next').disabled = offset + limit >= total;
}

// ---------------------------------------------------------------------------
// Saved searches

function describeSearch(p) {
  const bits = [];
  if (p.q) bits.push(`“${p.q}”`);
  if (p.naics) bits.push(`NAICS ${p.naics}`);
  if (p.setAside) bits.push(p.setAside);
  if (p.type) bits.push(config.noticeTypes[p.type] || p.type);
  if (p.state) bits.push(p.state.toUpperCase());
  if (p.agency) bits.push(p.agency);
  return bits.join(' · ') || 'All opportunities';
}

function renderSavedSearches() {
  const box = $('#saved-searches');
  box.hidden = savedSearches.length === 0;
  box.replaceChildren(
    ...savedSearches.map((s, i) =>
      h('span', { class: 'chip' },
        h('button', {
          type: 'button',
          title: 'Run this search',
          onclick: () => {
            // Saved searches keep their filters but always look at the last 30 days.
            fillForm({ ...s.params, postedFrom: '', postedTo: '' });
            runSearch(0);
          },
        }, s.name),
        h('button', {
          type: 'button',
          class: 'x',
          'aria-label': `Delete saved search ${s.name}`,
          onclick: () => {
            savedSearches.splice(i, 1);
            store.set('searches', savedSearches);
            renderSavedSearches();
          },
        }, '×'),
      ),
    ),
  );
}

function saveCurrentSearch() {
  const { postedFrom, postedTo, ...params } = formParams();
  const name = describeSearch(params);
  if (savedSearches.some((s) => s.name === name)) return;
  savedSearches.push({ name, params });
  store.set('searches', savedSearches);
  renderSavedSearches();
}

// ---------------------------------------------------------------------------
// CSV export

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets treating it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv() {
  const cols = [
    ['Title', (o) => o.title],
    ['Solicitation #', (o) => o.solicitationNumber],
    ['Notice ID', (o) => o.id],
    ['Type', (o) => o.type],
    ['Department', (o) => o.department],
    ['Office', (o) => o.office],
    ['Set-aside', (o) => o.setAside],
    ['NAICS', (o) => o.naics],
    ['PSC', (o) => o.psc],
    ['Posted', (o) => o.postedDate],
    ['Response deadline', (o) => o.responseDeadline],
    ['City', (o) => o.placeOfPerformance.city],
    ['State', (o) => o.placeOfPerformance.state],
    ['Primary contact', (o) => o.contacts[0]?.name],
    ['Contact email', (o) => o.contacts[0]?.email],
    ['Link', (o) => o.uiLink],
  ];
  const rows = [cols.map(([k]) => k), ...state.results.map((o) => cols.map(([, f]) => f(o)))];
  const csv = rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: `sam-opportunities-${isoToday()}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Entities

function entityCard(e) {
  const statusTone = e.status === 'Active' ? 'ok' : 'danger';
  const exp = e.expirationDate ? new Date(`${e.expirationDate}T23:59:59`) : null;
  const daysToExp = exp ? Math.floor((exp - Date.now()) / DAY) : null;
  let expTag = null;
  if (daysToExp != null) {
    if (daysToExp < 0) expTag = h('span', { class: 'tag danger' }, `Expired ${fmtDate(e.expirationDate)}`);
    else if (daysToExp <= 30) expTag = h('span', { class: 'tag warn' }, `Expires in ${daysToExp} day${daysToExp === 1 ? '' : 's'}`);
    else expTag = h('span', { class: 'tag' }, `Expires ${fmtDate(e.expirationDate)}`);
  }
  const addr = [e.address.line1, e.address.city, [e.address.state, e.address.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');

  return h('article', { class: 'card' },
    h('div', { class: 'card-head' }, h('h3', {}, e.name)),
    h('p', { class: 'org' }, [e.dba && `DBA ${e.dba}`, addr].filter(Boolean).join(' · ')),
    h('div', { class: 'tags' },
      e.status && h('span', { class: `tag ${statusTone}` }, e.status),
      expTag,
      e.hasExclusion && h('span', { class: 'tag danger', title: 'This entity has an active exclusion record on SAM.gov' }, 'Active exclusion'),
      e.uei && h('span', { class: 'tag' }, `UEI ${e.uei}`),
      e.cage && h('span', { class: 'tag' }, `CAGE ${e.cage}`),
    ),
    h('div', { class: 'details' },
      h('dl', {},
        e.purpose && [h('dt', {}, 'Registered for'), h('dd', {}, e.purpose)],
        e.businessTypes.length > 0 && [h('dt', {}, 'Business types'), h('dd', {}, e.businessTypes.join(', '))],
        e.naics.length > 0 && [
          h('dt', {}, 'NAICS'),
          h('dd', {}, e.naics.map((n, i) => [
            i ? h('br') : null,
            `${n.code}${n.code === e.primaryNaics ? ' (primary)' : ''}${n.description ? ` – ${n.description}` : ''}${n.smallBusiness ? ' · small' : ''}`,
          ])),
        ],
      ),
    ),
  );
}

async function runEntitySearch(ev) {
  ev.preventDefault();
  const form = $('#entity-form');
  const by = form.by.value;
  const value = form.value.value.trim();
  if (!value) return;
  const list = $('#entity-results');
  $('#entity-summary').textContent = 'Looking up…';
  try {
    const data = await api('/api/entities', { [by]: value });
    $('#entity-summary').textContent = data.total
      ? `${data.total.toLocaleString()} entit${data.total === 1 ? 'y' : 'ies'}${data.demo ? ' (sample data)' : ''}`
      : '';
    list.replaceChildren(
      ...(data.results.length ? data.results.map(entityCard) : [h('div', { class: 'empty' }, 'No registered entities match.')]),
    );
  } catch (err) {
    $('#entity-summary').textContent = '';
    list.replaceChildren(h('div', { class: 'error' }, err.message));
  }
}

// ---------------------------------------------------------------------------
// Tabs and start-up

function showTab(name) {
  for (const btn of document.querySelectorAll('.tabs button')) {
    const on = btn.dataset.tab === name;
    btn.setAttribute('aria-selected', String(on));
    $(`#tab-${btn.dataset.tab}`).hidden = !on;
  }
  if (name === 'saved') renderSaved();
  store.set('tab', name);
}

const ENTITY_PLACEHOLDERS = { name: 'e.g. Demo Secure Systems', uei: '12 characters, e.g. DEMOAB12CD34', cage: '5 characters, e.g. D3M01' };

async function init() {
  for (const btn of document.querySelectorAll('.tabs button')) btn.addEventListener('click', () => showTab(btn.dataset.tab));

  try {
    config = await api('/api/config');
  } catch (err) {
    $('#results').replaceChildren(h('div', { class: 'error' }, `Couldn't reach the SamScout server: ${err.message}`));
    return;
  }
  $('#demo-banner').hidden = !config.demo;

  const form = $('#search-form');
  form.type.append(...Object.entries(config.noticeTypes).map(([v, label]) => h('option', { value: v }, label)));
  form.setAside.append(...Object.entries(config.setAsides).map(([v, label]) => h('option', { value: v }, label)));

  fillForm(Object.fromEntries(new URLSearchParams(location.search)));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    runSearch(0);
  });
  $('#save-search').addEventListener('click', saveCurrentSearch);
  $('#sort').value = store.get('sort', 'deadline');
  $('#sort').addEventListener('change', () => {
    store.set('sort', $('#sort').value);
    renderResults();
  });
  $('#prev').addEventListener('click', () => runSearch(Math.max(0, state.offset - state.limit)));
  $('#next').addEventListener('click', () => runSearch(state.offset + state.limit));
  $('#export').addEventListener('click', exportCsv);

  const eform = $('#entity-form');
  eform.addEventListener('submit', runEntitySearch);
  eform.by.addEventListener('change', () => {
    eform.value.placeholder = ENTITY_PLACEHOLDERS[eform.by.value];
  });

  renderSavedCount();
  renderSavedSearches();
  const tab = store.get('tab', 'search');
  showTab(['search', 'saved', 'entities'].includes(tab) ? tab : 'search');
  runSearch(0);
}

init();
