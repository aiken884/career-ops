// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Taiwan Jobs (台灣就業通) provider — Ministry of Labor Workforce Development
// Agency public employment service. Same class as jobbankca.mjs / mycareersfuture.mjs:
// a national no-auth open-data feed.
//
// Dual role (do not delete either export):
//   - default { id, detect, fetch } → Job[] for scan.mjs
//   - fetchObservations + parse* → MarketObservation[] for market-salary.mjs
//
// jobno=08 is 資訊／軟體／系統 (通俗職業分類; JOBOOKS / data.gov.tw dataset 30932).
// Wire in:
//
//   - name: 台灣就業通（資訊／軟體／系統）
//     provider: taiwanjobs
//     enabled: true
//
// PUBLIC OPEN DATA, NO AUTH. GET
//   https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx?jobno=08&count=1000&T=CSV
// License: 政府資料開放授權條款第 1 版 (data.gov.tw dataset 44062).
// Cap: 1000 rows per request; count_returned === 1000 → truncated warning.
// Observation job URLs are display-only and are NEVER fetched (SSRF).

import { decodeEntities } from './_html-entities.mjs';
import { intInRange } from './_config-utils.mjs';

const FEED_ORIGIN = 'https://free.taiwanjobs.gov.tw';
const FEED_PATH = '/webservice_taipei/webservice.ashx';
const TRUSTED_FETCH_HOST = 'free.taiwanjobs.gov.tw';
const OBSERVATION_URL_HOSTS = new Set([
  'job.taiwanjobs.gov.tw',
  'www.taiwanjobs.gov.tw',
  'taiwanjobs.gov.tw',
]);

/** @type {Readonly<string>} */
export const DEFAULT_JOBNO = '08';
/** @type {Readonly<number>} */
export const DEFAULT_SALARY_FLOOR = 15_000;
/** @type {Readonly<string>} */
export const SALARY_FLOOR_AS_OF = '2026-08-22';
export const MAX_COUNT = 1000;
export const SOURCE_ID = 'taiwanjobs';
/** Official 台灣就業通 city= codes (介接說明). Omit city → feed defaults to 台北. */
export const TAIWAN_CITY_CODES = Object.freeze([
  '01', '31', '11', '33', '12', '34', '35', '13', '38', '37', '39',
  '14', '40', '15', '02', '43', '32', '45', '46', '44', '23', '24',
]);
const CITY_RE = /^\d{2}$/;
const CITY_DELAY_MS = 200;

const JOBNO_RE = /^\d{2,6}$/;

const FIELD_KEYS = [
  'OCCU_DESC', 'COMPNAME', 'CITYNAME', 'URL_QUERY', 'NT_L', 'NT_U',
  'SALARYCD', 'JOB_DETAIL', 'EXPERIENCE', 'EDGRDESC', 'TRANDATE', 'WK_TYPE',
  'JOB_PERSON',
];

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeTaiwanJobsFieldName(raw) {
  let s = String(raw ?? '').trim();
  const cut = s.search(/[（(]/);
  if (cut !== -1) s = s.slice(0, cut).trim();
  return s.toUpperCase();
}

/**
 * RFC4180-subset CSV parser. Exported for tests.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      continue;
    }
    if (c === ',') {
      row.push(field);
      field = '';
      continue;
    }
    if (c === '\r') continue;
    if (c === '\n') {
      row.push(field);
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      continue;
    }
    field += c;
  }
  if (inQuotes) {
    // Unterminated quote: still emit what we have so a broken board surfaces
    // as parseable-but-odd rather than silent empty.
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

/**
 * @param {string} url
 * @returns {string}
 */
export function assertTaiwanJobsUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`taiwanjobs: invalid URL: ${url}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`taiwanjobs: URL must use HTTPS: ${url}`);
  }
  if (parsed.hostname !== TRUSTED_FETCH_HOST) {
    throw new Error(`taiwanjobs: untrusted hostname "${parsed.hostname}" — must be ${TRUSTED_FETCH_HOST}`);
  }
  const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
  if (path !== FEED_PATH) {
    throw new Error(`taiwanjobs: untrusted pathname "${parsed.pathname}"`);
  }
  return url;
}

/**
 * Pure string check. Never fetches. Returns '' when unusable.
 * @param {unknown} raw
 * @returns {string}
 */
export function assertObservationUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'https:') return '';
  if (!OBSERVATION_URL_HOSTS.has(parsed.hostname.toLowerCase())) return '';
  return parsed.href;
}

/**
 * @param {{ jobno?: string, count?: number, format?: 'csv'|'xml', city?: string }} [opts]
 * @returns {string}
 */
export function buildTaiwanJobsUrl(opts = {}) {
  const jobno = typeof opts.jobno === 'string' && JOBNO_RE.test(opts.jobno.trim())
    ? opts.jobno.trim()
    : DEFAULT_JOBNO;
  const count = intInRange(opts.count, MAX_COUNT, 1, MAX_COUNT);
  const url = new URL(FEED_PATH, FEED_ORIGIN);
  url.searchParams.set('jobno', jobno);
  url.searchParams.set('count', String(count));
  if (typeof opts.city === 'string' && CITY_RE.test(opts.city)) {
    url.searchParams.set('city', opts.city);
  }
  if (opts.format !== 'xml') url.searchParams.set('T', 'CSV');
  return assertTaiwanJobsUrl(url.href);
}

/**
 * @param {unknown} raw
 * @returns {{ kind: 'empty'|'negotiable'|'non_numeric'|'num', value?: number }}
 */
function parseNt(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || s === '—' || s === '–') return { kind: 'empty' };
  if (/面議/.test(s)) return { kind: 'negotiable' };
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return { kind: 'non_numeric' };
  return { kind: 'num', value: Math.trunc(n) };
}

/**
 * @param {unknown} salaryCd
 * @returns {boolean}
 */
export function salaryCdIsHourlyOrDaily(salaryCd) {
  const n = String(salaryCd ?? '').normalize('NFKC');
  return n.includes('時薪') || n.includes('日薪');
}

/**
 * @param {{ ntL?: unknown, ntU?: unknown, salaryCd?: unknown, floor?: number }} input
 * @returns {{ salaryMin?: number, salaryMax?: number, salarySkipReason?: string }}
 */
export function interpretSalary({ ntL, ntU, salaryCd, floor = DEFAULT_SALARY_FLOOR }) {
  if (salaryCdIsHourlyOrDaily(salaryCd)) {
    return { salarySkipReason: 'hourly_or_daily' };
  }
  const left = parseNt(ntL);
  const right = parseNt(ntU);
  const nums = [];
  if (left.kind === 'num') nums.push({ side: 'L', value: left.value });
  if (right.kind === 'num') nums.push({ side: 'U', value: right.value });

  if (nums.length === 0) {
    if (left.kind === 'negotiable' || right.kind === 'negotiable' || /面議/.test(String(salaryCd ?? ''))) {
      return { salarySkipReason: 'negotiable' };
    }
    if (left.kind === 'non_numeric' || right.kind === 'non_numeric') {
      return { salarySkipReason: 'non_numeric' };
    }
    return { salarySkipReason: 'missing' };
  }
  if (nums.every((x) => x.value === 0)) {
    return { salarySkipReason: 'zero' };
  }
  const usable = nums.filter((x) => x.value !== 0);
  const bound = usable.find((x) => x.side === 'L') ?? usable[0];
  if (bound.value < floor) {
    return { salarySkipReason: 'below_floor' };
  }
  /** @type {{ salaryMin?: number, salaryMax?: number }} */
  const out = {};
  const l = usable.find((x) => x.side === 'L');
  const u = usable.find((x) => x.side === 'U');
  if (l) out.salaryMin = l.value;
  else if (u) out.salaryMin = u.value;
  if (u) out.salaryMax = u.value;
  return out;
}

/**
 * @param {Record<string, string>} fields
 * @param {{ jobno?: string, salaryFloor?: number }} [opts]
 * @returns {object|null}
 */
function parseHireCount(raw) {
  const n = Number(String(raw ?? '').replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.trunc(n);
}

export function normalizeTaiwanJobsRow(fields, opts = {}) {
  const title = String(fields.OCCU_DESC ?? '').trim();
  if (!title) return null;
  const url = assertObservationUrl(fields.URL_QUERY);
  if (!url) return null;
  const salaryCd = String(fields.SALARYCD ?? '').trim();
  const salary = interpretSalary({
    ntL: fields.NT_L,
    ntU: fields.NT_U,
    salaryCd,
    floor: opts.salaryFloor ?? DEFAULT_SALARY_FLOOR,
  });
  return {
    title,
    company: String(fields.COMPNAME ?? '').trim(),
    location: String(fields.CITYNAME ?? '').trim(),
    url,
    ...salary,
    salaryMode: salaryCd,
    source: SOURCE_ID,
    jobno: opts.jobno || DEFAULT_JOBNO,
    description: String(fields.JOB_DETAIL ?? '').trim(),
    experience: String(fields.EXPERIENCE ?? '').trim(),
    education: String(fields.EDGRDESC ?? '').trim(),
    updatedOn: String(fields.TRANDATE ?? '').trim(),
    hireCount: parseHireCount(fields.JOB_PERSON),
  };
}

/**
 * @param {string[]} header
 * @param {string[]} cells
 * @returns {{ fields: Record<string, string>, unknownColumns: string[] }}
 */
function rowToFields(header, cells) {
  /** @type {Record<string, string>} */
  const fields = {};
  const unknownColumns = [];
  const wanted = new Set(FIELD_KEYS);
  for (let i = 0; i < header.length; i++) {
    const key = normalizeTaiwanJobsFieldName(header[i]);
    if (!key) continue;
    if (!wanted.has(key)) {
      unknownColumns.push(key);
      continue;
    }
    fields[key] = cells[i] ?? '';
  }
  return { fields, unknownColumns };
}

/**
 * @param {string} text
 * @param {{ jobno?: string, salaryFloor?: number }} [opts]
 * @returns {{ observations: object[], rowCount: number }}
 */
export function parseTaiwanJobsCsvDetailed(text, opts = {}) {
  const rows = parseCsv(text);
  if (rows.length === 0) return { observations: [], rowCount: 0 };
  const header = rows[0];
  const data = rows.slice(1);
  const observations = [];
  for (const cells of data) {
    const { fields } = rowToFields(header, cells);
    const obs = normalizeTaiwanJobsRow(fields, opts);
    if (obs) observations.push(obs);
  }
  return { observations, rowCount: data.length };
}

/**
 * @param {string} text
 * @param {{ jobno?: string, salaryFloor?: number }} [opts]
 */
export function parseTaiwanJobsCsv(text, opts = {}) {
  return parseTaiwanJobsCsvDetailed(text, opts).observations;
}

function xmlInnerText(inner) {
  const cdata = String(inner).match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata) return cdata[1].trim();
  return decodeEntities(String(inner)).trim();
}

/**
 * @param {string} text
 * @param {{ jobno?: string, salaryFloor?: number }} [opts]
 * @returns {{ observations: object[], rowCount: number }}
 */
export function parseTaiwanJobsXmlDetailed(text, opts = {}) {
  const blocks = String(text ?? '').match(/<Data\b[^>]*>[\s\S]*?<\/Data>/gi) || [];
  const observations = [];
  for (const block of blocks) {
    const inner = block.replace(/^<Data\b[^>]*>/i, '').replace(/<\/Data>\s*$/i, '');
    /** @type {Record<string, string>} */
    const fields = {};
    const re = /<([^\s>/]+)[^>]*>([\s\S]*?)<\/\1>/g;
    let m;
    while ((m = re.exec(inner))) {
      const key = normalizeTaiwanJobsFieldName(m[1]);
      if (!key) continue;
      fields[key] = xmlInnerText(m[2]);
    }
    const obs = normalizeTaiwanJobsRow(fields, opts);
    if (obs) observations.push(obs);
  }
  return { observations, rowCount: blocks.length };
}

/**
 * @param {string} text
 * @param {{ jobno?: string, salaryFloor?: number }} [opts]
 */
export function parseTaiwanJobsXml(text, opts = {}) {
  return parseTaiwanJobsXmlDetailed(text, opts).observations;
}

/**
 * @param {object[]} observations
 * @returns {Array<{title: string, url: string, company: string, location: string, description: string}>}
 */
export function observationsToJobs(observations) {
  return observations.map((o) => ({
    title: o.title,
    url: o.url,
    company: o.company,
    location: o.location,
    description: o.description || '',
  }));
}

/**
 * @param {any} entry
 * @returns {{ jobno: string, count: number, format: 'csv'|'xml', salaryFloor: number, cities: string[] }}
 */
export function parseTaiwanJobsConfig(entry) {
  const cfg = (entry && entry.taiwanjobs) || {};
  const jobno = typeof cfg.jobno === 'string' && JOBNO_RE.test(cfg.jobno.trim())
    ? cfg.jobno.trim()
    : DEFAULT_JOBNO;
  const count = intInRange(cfg.count, MAX_COUNT, 1, MAX_COUNT);
  const format = cfg.format === 'xml' ? 'xml' : 'csv';
  let salaryFloor = DEFAULT_SALARY_FLOOR;
  if (cfg.salary_floor !== undefined && cfg.salary_floor !== null && cfg.salary_floor !== '') {
    const n = Number(cfg.salary_floor);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error('taiwanjobs: salary_floor must be a positive number');
    }
    salaryFloor = n;
  }
  /** @type {string[]} */
  let cities;
  if (Array.isArray(cfg.cities)) {
    cities = cfg.cities.filter((c) => typeof c === 'string' && CITY_RE.test(c.trim())).map((c) => c.trim());
  } else if (cfg.nationwide === false) {
    cities = [];
  } else {
    cities = [...TAIWAN_CITY_CODES];
  }
  return { jobno, count, format, salaryFloor, cities };
}

/**
 * @param {any} entry
 * @param {any} ctx
 * @returns {Promise<{ observations: object[], meta: { query_url: string, fetched_at: string, count_returned: number, truncated: boolean } }>}
 */
export async function fetchObservations(entry, ctx) {
  const cfg = parseTaiwanJobsConfig(entry);
  if (typeof ctx?.maxPages === 'number' && ctx.maxPages > 0) {
    cfg.count = Math.min(cfg.count, intInRange(ctx.maxPages, cfg.count, 1, MAX_COUNT));
    if (ctx.maxPages === 1) cfg.cities = cfg.cities.slice(0, 1);
  }
  if (typeof ctx?.fetchText !== 'function') {
    throw new Error('taiwanjobs: ctx.fetchText is required');
  }
  const cityList = cfg.cities.length ? cfg.cities : [null];
  const parseBody = (body) => (cfg.format === 'xml'
    ? parseTaiwanJobsXmlDetailed(body, { jobno: cfg.jobno, salaryFloor: cfg.salaryFloor })
    : parseTaiwanJobsCsvDetailed(body, { jobno: cfg.jobno, salaryFloor: cfg.salaryFloor }));

  /** @type {Map<string, object>} */
  const byUrl = new Map();
  let rawRows = 0;
  let truncated = false;
  const queryUrls = [];

  for (let i = 0; i < cityList.length; i++) {
    const city = cityList[i];
    const queryUrl = buildTaiwanJobsUrl({
      jobno: cfg.jobno,
      count: cfg.count,
      format: cfg.format,
      ...(city ? { city } : {}),
    });
    queryUrls.push(queryUrl);
    if (i > 0 && typeof ctx.sleep === 'function') await ctx.sleep(CITY_DELAY_MS);
    else if (i > 0) await new Promise((res) => setTimeout(res, CITY_DELAY_MS));
    const body = await ctx.fetchText(queryUrl, { redirect: 'error', timeoutMs: 30_000 });
    const parsed = parseBody(body);
    rawRows += parsed.rowCount;
    if (parsed.rowCount === MAX_COUNT) truncated = true;
    for (const obs of parsed.observations) {
      if (!byUrl.has(obs.url)) byUrl.set(obs.url, obs);
    }
  }

  if (truncated) {
    console.error('WARN: result may be truncated, consider adding city pagination');
  }
  const observations = [...byUrl.values()];
  return {
    observations,
    meta: {
      query_url: queryUrls[0],
      query_urls: queryUrls,
      fetched_at: new Date().toISOString(),
      count_returned: observations.length,
      raw_rows: rawRows,
      truncated,
    },
  };
}

/** @type {Provider} */
export default {
  id: SOURCE_ID,

  detect(entry) {
    return entry?.provider === SOURCE_ID ? { url: buildTaiwanJobsUrl(parseTaiwanJobsConfig(entry)) } : null;
  },

  /**
   * @param {any} entry
   * @param {any} ctx
   */
  async fetch(entry, ctx) {
    const { observations } = await fetchObservations(entry, ctx);
    return observationsToJobs(observations);
  },
};
