#!/usr/bin/env node
/**
 * market-salary.mjs — Taiwan labor-market salary / employer-cost roll-up (v1)
 *
 * Reads 台灣就業通 Open Data observations (fixture or live fetchObservations)
 * and prints a JSON (default) or Traditional Chinese --summary. Never invents
 * salary numbers. Disclaimer is not optional.
 *
 *   node market-salary.mjs --fixture tests/fixtures/taiwanjobs-fullwidth.csv
 *   node market-salary.mjs --fixture tests/fixtures/taiwanjobs-sample.xml --format xml --summary
 *   node market-salary.mjs
 *   node market-salary.mjs --write
 */

import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { localToday } from './lib/local-today.mjs';
import { fetchText } from './providers/_http.mjs';
import {
  DEFAULT_JOBNO,
  DEFAULT_SALARY_FLOOR,
  SALARY_FLOOR_AS_OF,
  SOURCE_ID,
  fetchObservations,
  parseTaiwanJobsCsvDetailed,
  parseTaiwanJobsXmlDetailed,
} from './providers/taiwanjobs.mjs';

const CAREER_OPS = dirname(fileURLToPath(import.meta.url));
const DISCLAIMER = '勞動部勞動力發展署台灣就業通 Open Data，政府資料開放授權條款第 1 版。此為政府就業服務板切片，不是台灣 IT 市場行情。';
const NORTH = ['台北', '臺北', '新北', '基隆', '桃園', '新竹'];
const CENTRAL = ['台中', '臺中', '苗栗', '彰化', '南投', '雲林'];
const SOUTH = ['台南', '臺南', '高雄', '嘉義', '屏東'];
const REGION_KEYS = ['北', '中', '南', '其他'];

/**
 * @param {number[]} values
 * @param {number} p
 * @returns {number|null}
 */
export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.round((p / 100) * (s.length - 1))];
}

/**
 * @param {string} city
 * @returns {'北'|'中'|'南'|'其他'}
 */
export function regionOf(city) {
  const s = String(city ?? '');
  if (NORTH.some((t) => s.includes(t))) return '北';
  if (CENTRAL.some((t) => s.includes(t))) return '中';
  if (SOUTH.some((t) => s.includes(t))) return '南';
  return '其他';
}

function emptyRegion() {
  return { count: 0, filled: 0, unfilled: 0, salaryMin: null, salaryMax: null };
}

/**
 * @param {object[]} observations
 * @returns {{ count: number, filled: number, unfilled: number, salaryMin: object|null, salaryMax: object|null }}
 */
export function statsFrom(observations) {
  const filled = observations.filter((o) => typeof o.salaryMin === 'number');
  const mins = filled.map((o) => o.salaryMin);
  const maxes = observations.filter((o) => typeof o.salaryMax === 'number').map((o) => o.salaryMax);
  const pack = (nums) => (nums.length
    ? { n: nums.length, min: Math.min(...nums), max: Math.max(...nums), p25: percentile(nums, 25), p50: percentile(nums, 50), p75: percentile(nums, 75) }
    : null);
  return {
    count: observations.length,
    filled: filled.length,
    unfilled: observations.length - filled.length,
    salaryMin: pack(mins),
    salaryMax: pack(maxes),
  };
}

/**
 * @param {string} text
 * @returns {{ as_of: string, laborInsuranceEmployer: number, nhisEmployer: number, laborPension: number, yearEndMonths: number }}
 */
export function loadEmployerCostRates(text) {
  /** @type {Record<string, string>} */
  const obj = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-z_]+):\s*(.+)$/);
    if (!m) continue;
    obj[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(obj.as_of || '')) {
    throw new Error('employer-cost-rates: as_of must be YYYY-MM-DD');
  }
  const num = (k) => {
    const n = Number(obj[k]);
    if (!Number.isFinite(n)) throw new Error(`employer-cost-rates: ${k} must be a number`);
    return n;
  };
  const yearEndMonths = num('year_end_months');
  if (yearEndMonths < 0) throw new Error('employer-cost-rates: year_end_months must be >= 0');
  return {
    as_of: obj.as_of,
    laborInsuranceEmployer: num('labor_insurance_employer'),
    nhisEmployer: num('nhis_employer'),
    laborPension: num('labor_pension'),
    yearEndMonths,
  };
}

/**
 * @param {number} monthly
 * @param {{ laborInsuranceEmployer: number, nhisEmployer: number, laborPension: number, yearEndMonths: number }} rates
 */
export function loadedMonthly(monthly, rates) {
  return monthly
    * (1 + rates.laborInsuranceEmployer + rates.nhisEmployer + rates.laborPension)
    * (1 + rates.yearEndMonths / 12);
}

/**
 * @param {object[]} observations
 * @param {{ rates?: ReturnType<typeof loadEmployerCostRates>|null }} [opts]
 */
export function rollUpSalaries(observations, opts = {}) {
  const byRegion = {
    北: emptyRegion(),
    中: emptyRegion(),
    南: emptyRegion(),
    其他: emptyRegion(),
  };
  /** @type {Record<string, object[]>} */
  const buckets = { 北: [], 中: [], 南: [], 其他: [] };
  for (const o of observations) {
    buckets[regionOf(o.location)].push(o);
  }
  for (const k of REGION_KEYS) {
    byRegion[k] = statsFrom(buckets[k]);
  }
  const top = statsFrom(observations);
  let loaded = null;
  if (opts.rates) {
    const filled = observations.filter((o) => typeof o.salaryMin === 'number');
    const loadedMins = filled.map((o) => loadedMonthly(o.salaryMin, opts.rates));
    const loadedMaxes = observations
      .filter((o) => typeof o.salaryMax === 'number')
      .map((o) => loadedMonthly(o.salaryMax, opts.rates));
    const pack = (nums) => (nums.length
      ? { n: nums.length, min: Math.min(...nums), max: Math.max(...nums), p25: percentile(nums, 25), p50: percentile(nums, 50), p75: percentile(nums, 75) }
      : null);
    loaded = {
      as_of: opts.rates.as_of,
      salaryMin: pack(loadedMins),
      salaryMax: pack(loadedMaxes),
    };
  }
  return { ...top, byRegion, loaded };
}

function resolveRates() {
  const override = join(CAREER_OPS, 'config/taiwan-employer-cost-rates.yml');
  const fallback = join(CAREER_OPS, 'templates/taiwan-employer-cost-rates.yml');
  const path = existsSync(override) ? override : fallback;
  if (!existsSync(path)) return null;
  return loadEmployerCostRates(readFileSync(path, 'utf8'));
}

function officialAnchorRows() {
  const path = join(CAREER_OPS, 'data/taiwan-official-salary.tsv');
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8');
  return text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
}

function tsvCell(v) {
  if (v === undefined || v === null || v === '') return '-';
  return String(v).replace(/\t/g, ' ').replace(/\n/g, ' ');
}

function appendObservations(observations, date) {
  const dir = join(CAREER_OPS, 'data');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'market-observations.tsv');
  if (!existsSync(path)) {
    appendFileSync(path, 'date\tsource\tjobno\ttitle\tcompany\tlocation\turl\tsalary_min\tsalary_max\tsalary_mode\tsalary_skip_reason\n');
  }
  const lines = observations.map((o) => [
    date,
    tsvCell(o.source || SOURCE_ID),
    tsvCell(o.jobno || DEFAULT_JOBNO),
    tsvCell(o.title),
    tsvCell(o.company),
    tsvCell(o.location),
    tsvCell(o.url),
    typeof o.salaryMin === 'number' ? String(o.salaryMin) : '-',
    typeof o.salaryMax === 'number' ? String(o.salaryMax) : '-',
    tsvCell(o.salaryMode || '-'),
    tsvCell(o.salarySkipReason || '-'),
  ].join('\t'));
  appendFileSync(path, `${lines.join('\n')}\n`);
}

function formatStats(label, s) {
  if (!s || !s.salaryMin) return `${label}：無可用月薪數字（count=${s?.count ?? 0}, filled=0）`;
  const m = s.salaryMin;
  return `${label}：n=${s.count} filled=${s.filled} min=${m.min} p25=${m.p25} p50=${m.p50} p75=${m.p75} max=${m.max}`;
}

function printSummary(report) {
  const r = report.roll_up;
  const lines = [
    DISCLAIMER,
    `salary_floor: ${report.salary_floor} TWD/month (${report.salary_floor_source})`,
    `count_returned: ${report.count_returned}${report.truncated ? ' TRUNCATED' : ''}`,
    formatStats('全體', r),
    formatStats('北', r.byRegion.北),
    formatStats('中', r.byRegion.中),
    formatStats('南', r.byRegion.南),
    formatStats('其他', r.byRegion.其他),
  ];
  if (report.truncated) lines.push('WARN: result may be truncated, consider adding city pagination');
  if (r.loaded?.salaryMin) {
    const m = r.loaded.salaryMin;
    lines.push(`雇主成本（as_of ${r.loaded.as_of}，零係數時等於月薪）：min=${m.min} p50=${m.p50} max=${m.max}`);
  }
  console.log(lines.join('\n'));
}

async function main() {
  const args = process.argv.slice(2);
  const summaryMode = args.includes('--summary');
  const writeMode = args.includes('--write');
  const fixtureIdx = args.indexOf('--fixture');
  const fixturePath = fixtureIdx !== -1 ? args[fixtureIdx + 1] : null;
  const formatIdx = args.indexOf('--format');
  let format = formatIdx !== -1 ? args[formatIdx + 1] : null;

  let observations;
  let meta;
  const salaryFloor = DEFAULT_SALARY_FLOOR;
  const salaryFloorSource = `config default, as_of: ${SALARY_FLOOR_AS_OF}`;

  if (fixturePath) {
    const abs = fixturePath.startsWith('/') ? fixturePath : join(process.cwd(), fixturePath);
    const rooted = CAREER_OPS.endsWith('/') ? CAREER_OPS : `${CAREER_OPS}/`;
    if (!abs.startsWith(rooted) && abs !== CAREER_OPS) {
      throw new Error('market-salary: --fixture must be inside the career-ops checkout');
    }
    const text = readFileSync(abs, 'utf8');
    const xml = format === 'xml' || abs.endsWith('.xml');
    const parsed = xml
      ? parseTaiwanJobsXmlDetailed(text, { salaryFloor })
      : parseTaiwanJobsCsvDetailed(text, { salaryFloor });
    observations = parsed.observations;
    meta = {
      query_url: `fixture:${abs}`,
      fetched_at: new Date().toISOString(),
      count_returned: parsed.rowCount,
      truncated: parsed.rowCount === 1000,
    };
  } else {
    const ctx = { fetchText };
    const live = await fetchObservations({ provider: SOURCE_ID }, ctx);
    observations = live.observations;
    meta = live.meta;
  }

  let rates = null;
  try {
    rates = resolveRates();
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(1);
  }

  const roll_up = rollUpSalaries(observations, { rates });
  const report = {
    product: 'taiwan-labor-market-v1',
    disclaimer: DISCLAIMER,
    salary_floor: salaryFloor,
    salary_floor_source: salaryFloorSource,
    query_url: meta.query_url,
    fetched_at: meta.fetched_at,
    count_returned: meta.count_returned,
    truncated: meta.truncated,
    observations,
    roll_up,
    official_anchor_rows: officialAnchorRows(),
  };

  if (writeMode) appendObservations(observations, localToday());

  if (summaryMode) printSummary(report);
  else console.log(JSON.stringify(report, null, 2));
}

function invokedAsCli() {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
}
if (invokedAsCli()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
