// SAM.gov API client: query validation, request building, and response
// normalisation. Everything here is pure except the fetch helpers at the end.

export const NOTICE_TYPES = {
  o: 'Solicitation',
  k: 'Combined Synopsis/Solicitation',
  p: 'Presolicitation',
  r: 'Sources Sought',
  s: 'Special Notice',
  a: 'Award Notice',
  u: 'Justification (J&A)',
  i: 'Intent to Bundle',
  g: 'Sale of Surplus Property',
};

export const SET_ASIDES = {
  SBA: 'Total Small Business',
  SBP: 'Partial Small Business',
  '8A': '8(a) Set-Aside',
  '8AN': '8(a) Sole Source',
  HZC: 'HUBZone Set-Aside',
  HZS: 'HUBZone Sole Source',
  SDVOSBC: 'Service-Disabled Veteran-Owned SB Set-Aside',
  SDVOSBS: 'Service-Disabled Veteran-Owned SB Sole Source',
  WOSB: 'Women-Owned SB Program Set-Aside',
  WOSBSS: 'Women-Owned SB Program Sole Source',
  EDWOSB: 'Economically Disadvantaged WOSB Set-Aside',
  EDWOSBSS: 'Economically Disadvantaged WOSB Sole Source',
  VSA: 'Veteran-Owned SB Set-Aside (VA)',
  VSS: 'Veteran-Owned SB Sole Source (VA)',
  ISBEE: 'Indian Small Business Economic Enterprise',
  IEE: 'Indian Economic Enterprise',
};

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

export class UpstreamError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
  }
}

const MAX_RANGE_DAYS = 365; // SAM.gov rejects posted-date ranges over a year.
const DAY_MS = 86_400_000;

export function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

export function addDays(d, n) {
  return new Date(d.getTime() + n * DAY_MS);
}

function parseIso(value, field) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = m && new Date(`${value}T00:00:00Z`);
  if (!d || Number.isNaN(d.getTime()) || isoDate(d) !== value) {
    throw new ValidationError(`${field} must be a date in YYYY-MM-DD form`);
  }
  return d;
}

/** YYYY-MM-DD → MM/dd/yyyy, the format SAM.gov expects. */
export function toSamDate(iso) {
  const [y, m, d] = iso.split('-');
  return `${m}/${d}/${y}`;
}

function clean(value) {
  if (value === undefined || value === null) return '';
  return String(Array.isArray(value) ? value[0] : value).trim();
}

function int(value, field, { min, max, fallback }) {
  const s = clean(value);
  if (s === '') return fallback;
  if (!/^\d+$/.test(s)) throw new ValidationError(`${field} must be a whole number`);
  const n = Number(s);
  if (n < min || n > max) throw new ValidationError(`${field} must be between ${min} and ${max}`);
  return n;
}

/**
 * Validate an incoming opportunity search (from our own query string) into a
 * normalised object. Shared by the live API path and demo mode so both behave
 * the same.
 */
export function parseOpportunityQuery(query = {}, now = new Date()) {
  const today = isoDate(now);
  const postedTo = clean(query.postedTo) || today;
  const postedFrom = clean(query.postedFrom) || isoDate(addDays(parseIso(postedTo, 'postedTo'), -30));
  const from = parseIso(postedFrom, 'postedFrom');
  const to = parseIso(postedTo, 'postedTo');
  if (from > to) throw new ValidationError('postedFrom must be on or before postedTo');
  if ((to - from) / DAY_MS > MAX_RANGE_DAYS) {
    throw new ValidationError(`The posted date range can be at most ${MAX_RANGE_DAYS} days`);
  }

  const naics = clean(query.naics);
  if (naics && !/^\d{2,6}$/.test(naics)) throw new ValidationError('NAICS must be 2–6 digits');

  const setAside = clean(query.setAside).toUpperCase();
  if (setAside && !(setAside in SET_ASIDES)) throw new ValidationError(`Unknown set-aside "${setAside}"`);

  const type = clean(query.type).toLowerCase();
  if (type && !(type in NOTICE_TYPES)) throw new ValidationError(`Unknown notice type "${type}"`);

  const state = clean(query.state).toUpperCase();
  if (state && !/^[A-Z]{2}$/.test(state)) throw new ValidationError('State must be a two-letter code');

  const keywords = clean(query.q);
  const agency = clean(query.agency);
  const solnum = clean(query.solnum);
  for (const [field, v] of [['Keywords', keywords], ['Agency', agency], ['Solicitation number', solnum]]) {
    if (v.length > 200) throw new ValidationError(`${field} is too long`);
  }

  const openOnly = ['1', 'true', 'on', 'yes'].includes(clean(query.openOnly).toLowerCase());

  return {
    keywords,
    naics,
    setAside,
    type,
    state,
    agency,
    solnum,
    postedFrom,
    postedTo,
    openOnly,
    today,
    limit: int(query.limit, 'limit', { min: 1, max: 100, fallback: 25 }),
    offset: int(query.offset, 'offset', { min: 0, max: 10_000, fallback: 0 }),
  };
}

/** Normalised query → SAM.gov Opportunities v2 search parameters (no API key). */
export function toSamOpportunityParams(q) {
  const p = new URLSearchParams();
  p.set('postedFrom', toSamDate(q.postedFrom));
  p.set('postedTo', toSamDate(q.postedTo));
  p.set('limit', String(q.limit));
  p.set('offset', String(q.offset));
  if (q.keywords) p.set('title', q.keywords);
  if (q.naics) p.set('ncode', q.naics);
  if (q.setAside) p.set('typeOfSetAside', q.setAside);
  if (q.type) p.set('ptype', q.type);
  if (q.state) p.set('state', q.state);
  if (q.agency) p.set('organizationName', q.agency);
  if (q.solnum) p.set('solnum', q.solnum);
  if (q.openOnly) p.set('rdlfrom', toSamDate(q.today));
  return p;
}

function nonEmpty(v) {
  return v === undefined || v === null || v === '' ? null : v;
}

/** One SAM.gov opportunity record → the shape the UI uses. */
export function normalizeOpportunity(raw = {}) {
  const path = String(raw.fullParentPathName || raw.department || '')
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
  const pop = raw.placeOfPerformance || {};
  const award = raw.award || null;
  const description = typeof raw.description === 'string' ? raw.description : '';

  return {
    id: String(raw.noticeId || ''),
    title: raw.title || '(untitled)',
    solicitationNumber: nonEmpty(raw.solicitationNumber),
    department: path[0] || null,
    subTier: path.length > 2 ? path[1] : null,
    office: path.length > 1 ? path[path.length - 1] : null,
    type: raw.type || raw.baseType || null,
    setAside: nonEmpty(raw.typeOfSetAsideDescription),
    setAsideCode: nonEmpty(raw.typeOfSetAside),
    naics: nonEmpty(raw.naicsCode),
    psc: nonEmpty(raw.classificationCode),
    postedDate: nonEmpty(raw.postedDate),
    responseDeadline: nonEmpty(raw.responseDeadLine),
    archiveDate: nonEmpty(raw.archiveDate),
    active: raw.active === undefined ? true : String(raw.active).toLowerCase() === 'yes',
    placeOfPerformance: {
      city: pop.city?.name || null,
      state: pop.state?.code || null,
      zip: pop.zip || null,
      country: pop.country?.code || null,
    },
    contacts: (raw.pointOfContact || []).map((c) => ({
      type: c.type || null,
      name: c.fullName || null,
      email: c.email || null,
      phone: c.phone || null,
    })),
    award: award
      ? {
          amount: award.amount != null && award.amount !== '' ? Number(award.amount) : null,
          date: award.date || null,
          awardee: award.awardee?.name || null,
        }
      : null,
    // SAM.gov returns the description as a URL that needs the API key, so the
    // client fetches it through our server instead of following it directly.
    hasDescription: description.length > 0,
    inlineDescription: description && !/^https?:\/\//.test(description) ? htmlToText(description) : null,
    uiLink: nonEmpty(raw.uiLink),
    attachments: (raw.resourceLinks || []).filter((u) => typeof u === 'string'),
  };
}

export function normalizeOpportunityResponse(json = {}, q) {
  return {
    total: Number(json.totalRecords || 0),
    limit: q.limit,
    offset: q.offset,
    results: (json.opportunitiesData || []).map(normalizeOpportunity),
  };
}

/** Validate an entity lookup. Exactly one of uei, cage or name. */
export function parseEntityQuery(query = {}) {
  const uei = clean(query.uei).toUpperCase();
  const cage = clean(query.cage).toUpperCase();
  const name = clean(query.name);
  const given = [uei, cage, name].filter(Boolean).length;
  if (given === 0) throw new ValidationError('Enter a UEI, CAGE code, or business name');
  if (given > 1) throw new ValidationError('Search by one of UEI, CAGE code, or business name');
  if (uei && !/^[A-Z0-9]{12}$/.test(uei)) throw new ValidationError('A UEI is 12 letters and digits');
  if (cage && !/^[A-Z0-9]{5}$/.test(cage)) throw new ValidationError('A CAGE code is 5 letters and digits');
  if (name.length > 200) throw new ValidationError('Business name is too long');
  return { uei, cage, name };
}

export function toSamEntityParams(q) {
  const p = new URLSearchParams();
  if (q.uei) p.set('ueiSAM', q.uei);
  if (q.cage) p.set('cageCode', q.cage);
  if (q.name) p.set('legalBusinessName', q.name);
  p.set('includeSections', 'entityRegistration,coreData,assertions');
  return p;
}

export function normalizeEntity(raw = {}) {
  const reg = raw.entityRegistration || {};
  const core = raw.coreData || {};
  const addr = core.physicalAddress || {};
  const goods = raw.assertions?.goodsAndServices || {};
  return {
    uei: reg.ueiSAM || null,
    cage: nonEmpty(reg.cageCode),
    name: reg.legalBusinessName || '(unnamed)',
    dba: nonEmpty(reg.dbaName),
    status: reg.registrationStatus || null,
    purpose: nonEmpty(reg.purposeOfRegistrationDesc),
    registrationDate: nonEmpty(reg.registrationDate),
    expirationDate: nonEmpty(reg.registrationExpirationDate),
    hasExclusion: String(reg.exclusionStatusFlag || '').toUpperCase() === 'Y',
    address: {
      line1: addr.addressLine1 || null,
      city: addr.city || null,
      state: addr.stateOrProvinceCode || null,
      zip: addr.zipCode || null,
      country: addr.countryCode || null,
    },
    businessTypes: (core.businessTypes?.businessTypeList || [])
      .map((b) => b.businessTypeDesc)
      .filter(Boolean),
    primaryNaics: nonEmpty(goods.primaryNaics),
    naics: (goods.naicsList || []).map((n) => ({
      code: n.naicsCode,
      description: n.naicsDescription || null,
      smallBusiness: n.sbaSmallBusiness === 'Y',
    })),
  };
}

export function normalizeEntityResponse(json = {}) {
  return {
    total: Number(json.totalRecords || 0),
    results: (json.entityData || []).map(normalizeEntity),
  };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Turn SAM.gov's description HTML into plain text, keeping paragraph breaks. */
export function htmlToText(html = '') {
  return String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, code) => {
      if (code[0] === '#') {
        const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return ENTITIES[code.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Network

/** A small TTL cache so repeat searches don't burn the daily API quota. */
export class TtlCache {
  constructor({ ttlMs, maxEntries = 200 }) {
    this.ttlMs = ttlMs;
    this.max = maxEntries;
    this.map = new Map();
  }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key, value) {
    if (this.ttlMs <= 0) return;
    this.map.delete(key);
    this.map.set(key, { value, expires: Date.now() + this.ttlMs });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
}

export function createSamClient({ apiKey, base = 'https://api.sam.gov', cache, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const redact = (s) => (apiKey ? String(s).split(apiKey).join('***') : String(s));

  async function get(path, params, { as = 'json' } = {}) {
    const url = new URL(path, base);
    params.forEach((v, k) => url.searchParams.set(k, v));
    const cacheKey = url.toString(); // key not yet added, so it never lands in the cache key
    const cached = cache?.get(cacheKey);
    if (cached !== undefined) return cached;

    url.searchParams.set('api_key', apiKey);
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { Accept: as === 'json' ? 'application/json' : '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      throw new UpstreamError(502, `SAM.gov ${reason}`);
    }

    const text = await res.text();
    if (!res.ok) {
      let detail = '';
      try {
        const body = JSON.parse(text);
        detail = body.error?.message || body.errorMessage || body.message || body.detail || '';
      } catch {
        detail = text.slice(0, 200);
      }
      if (res.status === 429) {
        throw new UpstreamError(429, 'SAM.gov rate limit reached for this API key. Public keys have a small daily quota; try again tomorrow or use a key with a higher limit.');
      }
      if (res.status === 401 || res.status === 403) {
        throw new UpstreamError(502, 'SAM.gov rejected the API key. Check SAM_API_KEY, and note that keys expire every 90 days.');
      }
      throw new UpstreamError(502, redact(`SAM.gov returned ${res.status}${detail ? `: ${detail}` : ''}`));
    }

    let value = text;
    if (as === 'json') {
      try {
        value = JSON.parse(text);
      } catch {
        throw new UpstreamError(502, 'SAM.gov returned a response that was not JSON');
      }
    }
    cache?.set(cacheKey, value);
    return value;
  }

  return {
    async searchOpportunities(q) {
      const json = await get('/opportunities/v2/search', toSamOpportunityParams(q));
      return normalizeOpportunityResponse(json, q);
    },
    async opportunityDescription(noticeId) {
      const json = await get('/prod/opportunities/v1/noticedesc', new URLSearchParams({ noticeid: noticeId }));
      return htmlToText(json?.description || '');
    },
    async searchEntities(q) {
      const json = await get('/entity-information/v3/entities', toSamEntityParams(q));
      return normalizeEntityResponse(json);
    },
  };
}
