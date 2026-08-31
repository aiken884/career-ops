#!/usr/bin/env node
/**
 * Render the Taiwan labor-market HTML briefing from live Open Data or a fixture.
 *   node render-market-html.mjs
 *   node render-market-html.mjs --out output/taiwan-labor-market.html
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { fetchText } from './providers/_http.mjs';
import {
  fetchObservations,
  parseTaiwanJobsCsvDetailed,
  parseTaiwanJobsXmlDetailed,
  SOURCE_ID,
} from './providers/taiwanjobs.mjs';
import { rollUpSalaries, regionOf, loadEmployerCostRates } from './market-salary.mjs';
import { localToday } from './lib/local-today.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));

export const MIN_N_MEDIAN = 5;
export const FLOOR_MARK = 28590;
export const MAX_SANE = 100000;

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function fmtN(n) {
  return typeof n === 'number' ? n.toLocaleString('zh-TW') : '—';
}
function fmtD(d) {
  const s = String(d || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return s || '—';
}
function nw(s) {
  return `<span class="nowrap">${esc(s)}</span>`;
}
function nwHtml(inner) {
  return `<span class="nowrap">${inner}</span>`;
}

/** Keyword cluster on OCCU_DESC. Order matters: 駐點 before 維運, 資安 before MIS. */
export function cluster(title) {
  const t = String(title || '');
  if (/駐點|駐廠|駐院|現場/.test(t)) return '駐點／現場';
  if (/資安|Cybersecurity/.test(t)) return '資安';
  if (/講師/.test(t)) return '培訓／講師';
  if (/業務/.test(t)) return '業務';
  if (/專案經理|專案管理/.test(t)) return '專案管理';
  if (/ERP|SAP/.test(t)) return 'ERP／套裝';
  if (/資料庫|DBA/.test(t)) return '資料庫';
  if (/測試|QA|品保/.test(t)) return '測試／QA';
  if (/技術支援|Help\s*Desk|支援工程/.test(t)) return '技術支援';
  if (/MIS|網管|維運|維修|維護|系統工程|資訊系統|資管|資訊人員|資訊專員|資訊中心/.test(t)) return '維運／MIS';
  if (/程式|軟體|Java|\.NET|Android|Firmware|後端|開發|Unity/.test(t)) return '軟體開發';
  return '其他資訊職';
}

export function expBand(raw) {
  const t = String(raw ?? '').trim();
  if (!t || /不拘/.test(t)) return '年資不拘／未填';
  if (/10\s*年|十年/.test(t)) return '10 年以上';
  if (/[6-9]\s*年|[五5]\s*年/.test(t)) return '5 年以上';
  if (/[3-4]\s*年|三年/.test(t)) return '3–4 年以上';
  if (/[12]\s*年|一年|兩年/.test(t)) return '1–2 年以上';
  if (/無經驗|未滿/.test(t)) return '無經驗／未滿 1 年';
  return '其它年資敘述';
}

export function eduBand(raw) {
  const t = String(raw ?? '').trim();
  if (/博士|碩士/.test(t)) return '碩士以上';
  if (/大學/.test(t)) return '大學';
  if (/專科/.test(t)) return '專科';
  if (/高中|高職|國中|國小/.test(t)) return '高中職以下';
  if (!t || /不拘/.test(t)) return '學歷不拘／未填';
  return '其它學歷敘述';
}

export function widthClass(w) {
  if (w === 0) return '單一數字';
  if (w < 5000) return '窄薪（<5千）';
  if (w > 15000) return '寬薪（>1.5萬）';
  return '中等帶寬';
}

function med(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.round(0.5 * (s.length - 1))];
}

export function weightedMedian(items) {
  const pairs = items.filter((x) => typeof x.value === 'number' && x.weight > 0);
  if (!pairs.length) return null;
  const sorted = [...pairs].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((s, x) => s + x.weight, 0);
  let acc = 0;
  const target = total / 2;
  for (const x of sorted) {
    acc += x.weight;
    if (acc >= target) return x.value;
  }
  return sorted[sorted.length - 1].value;
}

export function packStats(obs) {
  const list = obs || [];
  const filled = list.filter((o) => typeof o.salaryMin === 'number');
  const mins = filled.map((o) => o.salaryMin).sort((a, b) => a - b);
  const maxes = filled
    .filter((o) => typeof o.salaryMax === 'number' && o.salaryMax <= MAX_SANE && o.salaryMax >= o.salaryMin)
    .map((o) => o.salaryMax);
  const widths = filled
    .filter((o) => typeof o.salaryMin === 'number' && typeof o.salaryMax === 'number' && o.salaryMax <= MAX_SANE && o.salaryMax >= o.salaryMin)
    .map((o) => o.salaryMax - o.salaryMin);
  const nFill = mins.length;
  const show = nFill >= MIN_N_MEDIAN;
  return {
    n: list.length,
    filled: nFill,
    showMedian: show,
    p50: show ? mins[Math.round(0.5 * (nFill - 1))] : null,
    p25: show ? mins[Math.round(0.25 * (nFill - 1))] : null,
    p75: show ? mins[Math.round(0.75 * (nFill - 1))] : null,
    min: nFill ? mins[0] : null,
    max: nFill ? mins[nFill - 1] : null,
    maxP50: maxes.length >= MIN_N_MEDIAN ? med(maxes) : null,
    widthP50: widths.length >= MIN_N_MEDIAN ? med(widths) : null,
    widthN: widths.length,
  };
}

export function cellMedian(b) {
  if (b.filled === 0) return '無公開月薪';
  if (!b.showMedian) return `樣本不足（有薪 N=${b.filled}）`;
  return `${fmtN(b.p50)}（有薪 N=${b.filled}）`;
}

function ymdAddDays(when, days) {
  const d = new Date(when);
  d.setDate(d.getDate() + days);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function seatsOf(o) {
  return typeof o.hireCount === 'number' && o.hireCount > 0 ? o.hireCount : 1;
}

function groupStats(list, keyFn, order) {
  /** @type {Record<string, object[]>} */
  const map = {};
  for (const o of list) {
    const k = keyFn(o);
    if (!map[k]) map[k] = [];
    map[k].push(o);
  }
  const keys = order || Object.keys(map);
  return keys
    .filter((k) => (map[k] || []).length)
    .map((k) => ({ name: k, ...packStats(map[k]) }));
}

function statsTable(rows, extraHead = '', extraCell = null) {
  return rows.map((b) => `<tr>
    <td>${esc(b.name)}</td>
    <td class="col-pay">${b.n}</td>
    <td class="col-pay">${b.filled}</td>
    <td class="col-pay">${cellMedian(b)}</td>
    <td class="col-pay">${b.showMedian ? `${fmtN(b.p25)}–${fmtN(b.p75)}` : '—'}</td>
    ${extraCell ? extraCell(b) : extraHead}
  </tr>`).join('');
}

export function renderMarketHtml(report) {
  const obs = report.observations;
  const filled = obs.filter((o) => typeof o.salaryMin === 'number')
    .sort((a, b) => a.salaryMin - b.salaryMin);
  const unfilled = obs.filter((o) => typeof o.salaryMin !== 'number')
    .sort((a, b) => fmtD(b.updatedOn).localeCompare(fmtD(a.updatedOn)));
  const msp = filled.filter((o) => /駐點|駐廠|駐院|維運|維修|維護|網管|MIS|系統工程|資訊系統|資訊人員|資安|網路系統|助理工程|資管工程/.test(o.title));

  const when = new Date(report.fetched_at);
  const pad = (n) => String(n).padStart(2, '0');
  const whenLocal = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  const dates = obs.map((o) => o.updatedOn).filter((d) => /^\d{8}$/.test(d)).sort();
  const dateMin = fmtD(dates[0]);
  const dateMax = fmtD(dates[dates.length - 1]);
  const cutoff30 = ymdAddDays(when, -30);
  const cutoff90 = ymdAddDays(when, -90);
  const cutoff365 = ymdAddDays(when, -365);
  const recent30 = dates.filter((d) => d >= cutoff30).length;

  const byMonth = {};
  for (const d of dates) {
    const k = `${d.slice(0, 4)}-${d.slice(4, 6)}`;
    byMonth[k] = (byMonth[k] || 0) + 1;
  }
  const cities = {};
  for (const o of obs) cities[o.location] = (cities[o.location] || 0) + 1;
  const cityRows = Object.entries(cities).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const maxCity = cityRows[0]?.[1] || 1;

  const layerOf = (ymd) => {
    if (!ymd) return '未知';
    if (ymd >= cutoff30) return '新鮮（≤30 天）';
    if (ymd >= cutoff90) return '過期（31–90 天）';
    return '幽靈（>90 天）';
  };

  const buckets = {};
  for (const o of obs) {
    const k = cluster(o.title);
    if (!buckets[k]) buckets[k] = [];
    buckets[k].push(o);
  }
  const bucketOrder = ['駐點／現場', '維運／MIS', '資安', '軟體開發', '專案管理', 'ERP／套裝', '資料庫', '測試／QA', '技術支援', '培訓／講師', '業務', '其他資訊職'];
  const bucketRows = bucketOrder
    .map((k) => ({ name: k, ...packStats(buckets[k] || []) }))
    .filter((b) => b.n > 0);

  const allStats = packStats(obs);
  const exFloor = packStats(filled.filter((o) => o.salaryMin > FLOOR_MARK));
  const exNear = packStats(filled.filter((o) => o.salaryMin > 30000));
  const floorExact = filled.filter((o) => o.salaryMin === FLOOR_MARK).length;
  const floorN = filled.filter((o) => o.salaryMin <= FLOOR_MARK).length;
  const nearFloorN = filled.filter((o) => o.salaryMin <= 30000).length;
  const outlierN = filled.filter((o) => (o.salaryMax || 0) > MAX_SANE).length;
  const stale90 = obs.filter((o) => o.updatedOn && o.updatedOn < cutoff90).length;
  const stale365 = obs.filter((o) => o.updatedOn && o.updatedOn < cutoff365).length;
  const freshFilled = filled.filter((o) => o.updatedOn && o.updatedOn >= cutoff30);
  const freshStats = packStats(freshFilled);
  const pubPct = obs.length ? Math.round((filled.length / obs.length) * 100) : 0;
  const recentPct = obs.length ? Math.round((recent30 / obs.length) * 100) : 0;

  const bands = [
    ['≤30,000（公開底薪帶）', filled.filter((o) => o.salaryMin <= 30000).length],
    ['30,001–35,000', filled.filter((o) => o.salaryMin > 30000 && o.salaryMin <= 35000).length],
    ['35,001–40,000', filled.filter((o) => o.salaryMin > 35000 && o.salaryMin <= 40000).length],
    ['40,001–45,000', filled.filter((o) => o.salaryMin > 40000 && o.salaryMin <= 45000).length],
    ['>45,000', filled.filter((o) => o.salaryMin > 45000).length],
  ];

  const regions = ['北', '中', '南', '其他'];
  const regionRows = regions.map((rk) => ({
    name: rk === '其他' ? '其他（花東／離島等）' : `${rk}部`,
    ...packStats(obs.filter((o) => regionOf(o.location) === rk)),
  }));
  const crossKeys = ['駐點／現場', '維運／MIS', '軟體開發', '資安'];
  const crossRows = crossKeys.map((ck) => {
    const cells = ['北', '中', '南'].map((rk) => packStats((buckets[ck] || []).filter((o) => regionOf(o.location) === rk)));
    return { name: ck, cells };
  }).filter((row) => (buckets[row.name] || []).length);

  const southMix = packStats(obs.filter((o) => regionOf(o.location) === '南'));
  const southSoft = packStats((buckets['軟體開發'] || []).filter((o) => regionOf(o.location) === '南'));
  const southOps = packStats((buckets['維運／MIS'] || []).filter((o) => regionOf(o.location) === '南'));
  const northOps = packStats((buckets['維運／MIS'] || []).filter((o) => regionOf(o.location) === '北'));

  const mspOnsite = packStats(buckets['駐點／現場'] || []);
  const mspOps = packStats(buckets['維運／MIS'] || []);
  const mspDev = packStats(buckets['軟體開發'] || []);
  const mspSec = packStats(buckets['資安'] || []);
  const otherInfo = packStats(buckets['其他資訊職'] || []);

  const layerRows = ['新鮮（≤30 天）', '過期（31–90 天）', '幽靈（>90 天）'].map((name) => {
    const subset = obs.filter((o) => layerOf(o.updatedOn) === name);
    return { name, ...packStats(subset) };
  });

  const widthRows = filled.filter((o) => typeof o.salaryMax === 'number' && o.salaryMax <= MAX_SANE && o.salaryMax >= o.salaryMin);
  const widthBuckets = groupStats(
    widthRows,
    (o) => widthClass(o.salaryMax - o.salaryMin),
    ['單一數字', '窄薪（<5千）', '中等帶寬', '寬薪（>1.5萬）'],
  );
  const missingMax = filled.filter((o) => typeof o.salaryMax !== 'number').length;

  const jobSeats = obs.reduce((s, o) => s + seatsOf(o), 0);
  const filledSeats = filled.reduce((s, o) => s + seatsOf(o), 0);
  const wMed = weightedMedian(filled.map((o) => ({ value: o.salaryMin, weight: seatsOf(o) })));
  const hireKnown = obs.filter((o) => typeof o.hireCount === 'number').length;
  const topHires = [...obs]
    .filter((o) => (o.hireCount || 0) >= 5)
    .sort((a, b) => b.hireCount - a.hireCount)
    .slice(0, 8);

  const expRows = groupStats(obs, (o) => expBand(o.experience), [
    '年資不拘／未填', '無經驗／未滿 1 年', '1–2 年以上', '3–4 年以上', '5 年以上', '10 年以上', '其它年資敘述',
  ]);
  const eduRows = groupStats(obs, (o) => eduBand(o.education), [
    '學歷不拘／未填', '高中職以下', '專科', '大學', '碩士以上', '其它學歷敘述',
  ]);

  const ghostByBucket = bucketOrder
    .map((k) => ({ name: k, ...packStats((buckets[k] || []).filter((o) => o.updatedOn && o.updatedOn < cutoff90)) }))
    .filter((b) => b.n > 0);

  const analysis = `
    <p><strong>30 秒結論。</strong>這份是台灣就業通（政府就業服務板）資訊類職缺的<strong>開缺下限</strong>，<strong>${nw('不是 104')}、${nw('不是到手薪')}、${nw('不能當科技業行情')}、${nw('不能當員工調薪表')}</strong>。有公開月薪的 ${filled.length} 筆裡，下限中位數為 ${nwHtml(`<strong>${fmtN(allStats.p50)}</strong>（NT_L，N=${filled.length}）`)}，快照 ${nw(whenLocal)}。${floorN ? `排除 ${nw(`≤ ${fmtN(FLOOR_MARK)}`)} 標記後，中位數是 ${nw(cellMedian(exFloor))}。` : `本批沒有 ${nw(`NT_L ≤ ${fmtN(FLOOR_MARK)}`)} 的職缺。`}排除 ${nw('≤30,000')} 後，中位數是 ${nw(cellMedian(exNear))}。</p>
    <p><strong>群兆估駐點／維運：</strong>對得上的帶是「駐點／現場」${nw(cellMedian(mspOnsite))}、「維運／MIS」${nw(cellMedian(mspOps))}。這是雇主公開開出的<strong>最低薪錨點</strong>，內部成本還要加勞健保、勞退、管銷，不能直接當客戶報價。本表<strong>不發明</strong>加乘後的報價帶。</p>
    <p><strong>不要混報：</strong>軟體開發 ${nw(cellMedian(mspDev))}，通常高於駐點。混進駐點報價會讓客戶預期錯置。資安職缺 ${mspSec.n} 筆、有薪 ${mspSec.filled} 筆，${mspSec.showMedian ? `中位 ${nw(`${fmtN(mspSec.p50)}（有薪 N=${mspSec.filled}）`)}` : '有薪不足 5 筆，不引用中位數，改個案詢價'}。</p>
    <p><strong>怎麼讀中位數。</strong>${nw('NT_L')} 是職缺上的月薪下限，不是談成的薪。約 ${pubPct}% 職缺公開此數字；其餘常寫「經常性薪資達 4 萬以上」，通常更像正職 IT，會讓「有寫薪」的中位數偏低。下限 ${nw('≤30,000')} 者 ${nearFloorN} 筆（有薪的 ${filled.length ? Math.round(nearFloorN / filled.length * 100) : 0}%）。報價優先看「新鮮缺」中位 ${nw(cellMedian(freshStats))}。</p>
    <p><strong>南部略高</strong>（${nw(cellMedian(southMix))}）不一定是「南部比較貴」，可能是職能組成不同：南部軟體開發 ${southSoft.n} 筆（有薪 ${southSoft.filled}）、維運／MIS ${southOps.n} 筆（有薪 ${southOps.filled}）；北部維運／MIS ${northOps.n} 筆。交叉表有薪 ${nw('N≥5')} 才給中位數。</p>
    ${outlierN ? `<p>上限 &gt; 10 萬者 ${outlierN} 筆，多為獎金／業務，不進入工程師上限與帶寬統計。</p>` : ''}
  `;

  const theadFilled = '<tr><th>更新日期</th><th>職稱</th><th>公司</th><th>地點</th><th>下限</th><th>上限</th><th>人數</th><th>年資</th><th>學歷</th></tr>';
  const theadOpen = '<tr><th>更新日期</th><th>職稱</th><th>公司</th><th>地點</th><th>人數</th><th>年資</th><th>學歷</th></tr>';

  function hireCell(o) {
    return typeof o.hireCount === 'number' ? String(o.hireCount) : '—';
  }
  function rowFilled(o) {
    const flag = (o.salaryMax || 0) > MAX_SANE
      ? ' <span class="status status--cancelled"><span class="status__icon">⊘</span>上限異常</span>'
      : '';
    return `<tr>
      <td class="col-date">${esc(fmtD(o.updatedOn))}</td>
      <td class="col-title">${esc(o.title)}${flag}</td>
      <td class="col-co">${esc(o.company)}</td>
      <td class="col-loc">${esc(o.location)}</td>
      <td class="col-pay">${fmtN(o.salaryMin)}</td>
      <td class="col-pay">${fmtN(o.salaryMax)}</td>
      <td class="col-pay">${hireCell(o)}</td>
      <td class="col-meta">${esc(o.experience)}</td>
      <td class="col-meta">${esc(o.education)}</td>
    </tr>`;
  }
  function rowOpen(o) {
    return `<tr>
      <td class="col-date">${esc(fmtD(o.updatedOn))}</td>
      <td class="col-title">${esc(o.title)}</td>
      <td class="col-co">${esc(o.company)}</td>
      <td class="col-loc">${esc(o.location)}</td>
      <td class="col-pay">${hireCell(o)}</td>
      <td class="col-meta">${esc(o.experience)}</td>
      <td class="col-meta">${esc(o.education)}</td>
    </tr>`;
  }

  return `<!DOCTYPE html>
<html lang="zh-Hant" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>台灣資訊產業薪資參考｜群兆資訊</title>
  <link rel="stylesheet" href="https://www.megapower.asia/ds/megapower.css">
  <style>
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-4); margin: var(--space-8) 0; align-items: stretch; }
    @media (max-width: 1100px) { .kpis { grid-template-columns: 1fr 1fr; } }
    @media (max-width: 520px) { .kpis { grid-template-columns: 1fr; } }
    .kpis .card, .dates .card { margin-top: 0; padding: var(--space-4) var(--space-6); }
    .kpi-value { font-size: var(--text-xl); font-weight: 700; color: var(--color-text); line-height: 1.2; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .kpi-label { color: var(--color-text); margin-top: var(--space-2); font-size: var(--text-sm); word-break: keep-all; }
    .kpi-meta { color: var(--color-text-muted); font-size: var(--text-sm); margin-top: var(--space-2); white-space: nowrap; }
    .lede { font-size: var(--text-lg); color: var(--color-text); overflow-wrap: break-word; }
    .nowrap { white-space: nowrap; }
    .meta { color: var(--color-text-muted); font-size: var(--text-sm); margin-top: var(--space-4); }
    .logo { height: 36px; width: auto; }
    h1 { margin: var(--space-4) 0 var(--space-2); }
    h2 { margin: 0 0 var(--space-4); }
    .section__inner > .card + .card { margin-top: var(--space-6); }
    .stack { display: flex; flex-direction: column; gap: var(--space-4); }
    .dates { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-4); margin: var(--space-6) 0; }
    @media (max-width: 640px) { .dates { grid-template-columns: 1fr; } }
    .table-wrap { overflow-x: auto; }
    table.data { width: 100%; border-collapse: collapse; font-size: var(--text-sm); }
    table.data th, table.data td {
      text-align: left;
      padding: var(--space-3) var(--space-4);
      border-bottom: 1px solid var(--color-border);
      vertical-align: top;
      line-height: 1.5;
    }
    table.data th { color: var(--color-text-muted); font-weight: 600; white-space: nowrap; }
    table.data td.col-date { white-space: nowrap; width: 7.5rem; font-variant-numeric: tabular-nums; }
    table.data td.col-pay { white-space: nowrap; width: 5.5rem; font-variant-numeric: tabular-nums; text-align: right; }
    table.data td.col-meta { white-space: nowrap; }
    table.data td.col-title { min-width: 12rem; overflow-wrap: anywhere; }
    table.data td.col-co { min-width: 8rem; overflow-wrap: anywhere; }
    table.data td.col-loc { min-width: 7rem; white-space: nowrap; }
    .bars { display: flex; flex-direction: column; gap: var(--space-3); }
    .bar-row { display: grid; grid-template-columns: 9rem 1fr 2.5rem; gap: var(--space-4); align-items: center; }
    .bar-track { height: 8px; background: var(--color-bg-soft); border-radius: var(--radius-full); overflow: hidden; }
    .bar-fill { height: 100%; background: var(--color-primary); border-radius: var(--radius-full); }
    .analysis p { margin: 0 0 var(--space-4); overflow-wrap: break-word; }
    .analysis p:last-child { margin-bottom: 0; }
    .notice { border: 1px solid var(--color-border); background: var(--color-bg-soft); padding: var(--space-4) var(--space-6); border-radius: var(--radius-md); margin: var(--space-6) 0; word-break: keep-all; overflow-wrap: break-word; }
    .notice strong { display: block; margin-bottom: var(--space-2); }
  </style>
</head>
<body>
  <a class="skip-link" href="#main">跳到主要內容</a>
  <header class="section">
    <div class="section__inner">
      <img class="logo" src="https://www.megapower.asia/ds/logo/logo-full-light.png" alt="群兆資訊">
      <p class="meta">群兆資訊內部 · 資訊產業薪資參考 · 接案人力估算 · 不是員工薪酬表</p>
      <h1>台灣資訊產業薪資參考</h1>
      <p class="lede">台灣就業通公開資訊類職缺的<strong>開缺下限</strong>觀察。22 縣市去重 ${obs.length} 筆，其中 ${filled.length} 筆有月薪。</p>
      <div class="notice">
        <strong>資料定位（請先讀）</strong>
        來源是勞動部台灣就業通 Open Data，不是 104。數字是雇主在職缺上寫的月薪下限（${nw('NT_L')}），不是到手薪、不是科技大廠行情。有薪中位數僅基於有填數字的職缺（${nw(`N=${filled.length}`)}，快照 ${nw(whenLocal)}，TRANDATE ${nw(`${dateMin}～${dateMax}`)}）。樣本少於 5 筆有薪者不顯示中位數。不得對外當「台灣 IT 市場薪資」引用，也不得當內部調薪依據。
      </div>
      <div class="dates">
        <div class="card card--accent">
          <p class="meta" style="margin:0">快照時間（我們抓取的時間點）</p>
          <p style="margin: var(--space-2) 0 0; font-weight:700;">${esc(whenLocal)}（台灣時間）</p>
        </div>
        <div class="card">
          <p class="meta" style="margin:0">職缺更新日期（TRANDATE）</p>
          <p style="margin: var(--space-2) 0 0; font-weight:700;">${esc(dateMin)} ～ ${esc(dateMax)}</p>
        </div>
      </div>
      <p class="meta">來源：台灣就業通 Open Data · 政府資料開放授權條款第 1 版 · 職類 jobno=08。TRANDATE 是就業通上的更新日期，不是首次刊登日。2022–2026 的舊缺薪資條件可能已過時。</p>
    </div>
  </header>
  <main id="main">
    <section class="section section--soft">
      <div class="section__inner">
        <div class="kpis">
          <div class="card">
            <div class="kpi-value">${obs.length}</div>
            <div class="kpi-label">去重職缺</div>
            <div class="kpi-meta">22 縣市</div>
          </div>
          <div class="card">
            <div class="kpi-value">${filled.length}</div>
            <div class="kpi-label">有寫月薪</div>
            <div class="kpi-meta">${pubPct}% · 下限 NT_L</div>
          </div>
          <div class="card card--accent">
            <div class="kpi-value">${fmtN(allStats.p50)}</div>
            <div class="kpi-label">下限中位數</div>
            <div class="kpi-meta">NT_L · N=${filled.length}</div>
          </div>
          <div class="card">
            <div class="kpi-value">${freshStats.showMedian ? fmtN(freshStats.p50) : '—'}</div>
            <div class="kpi-label">新鮮缺中位</div>
            <div class="kpi-meta">≤30 天 · N=${freshStats.filled}</div>
          </div>
        </div>
        <h2>給決策者的三句話</h2>
        <div class="card card--accent analysis">${analysis}</div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>資料能不能信</h2>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>指標</th><th>數字</th><th>怎麼讀</th></tr></thead>
              <tbody>
                <tr><td>去重職缺</td><td class="col-pay">${obs.length}</td><td>22 縣市 URL 去重，職類 08</td></tr>
                <tr><td>有寫月薪下限</td><td class="col-pay">${filled.length}（${pubPct}%）</td><td>中位數只算這一批（N=${filled.length}）</td></tr>
                <tr><td>下限 = ${fmtN(FLOOR_MARK)}</td><td class="col-pay">${floorExact}</td><td>貼齊標記門檻的筆數（非正式條確認）</td></tr>
                <tr><td>下限 ≤ ${fmtN(FLOOR_MARK)}</td><td class="col-pay">${floorN}</td><td>含標記門檻與更低者</td></tr>
                <tr><td>下限 ≤ 30,000</td><td class="col-pay">${nearFloorN}</td><td>公開底薪帶，會拉低整體中位數</td></tr>
                <tr><td>排除標記後下限中位</td><td class="col-pay">${cellMedian(exFloor)}</td><td>NT_L &gt; ${fmtN(FLOOR_MARK)}</td></tr>
                <tr><td>排除 ≤30,000 後下限中位</td><td class="col-pay">${cellMedian(exNear)}</td><td>較接近「有寫得出去的正職 IT」</td></tr>
                <tr><td>上限 &gt; 10 萬</td><td class="col-pay">${outlierN}</td><td>排除後才看上限中位與帶寬</td></tr>
                <tr><td>TRANDATE &gt; 90 天</td><td class="col-pay">${stale90}</td><td>條件可能已過時</td></tr>
                <tr><td>TRANDATE &gt; 365 天</td><td class="col-pay">${stale365}</td><td>高度疑似常駐／幽靈缺</td></tr>
                <tr><td>快照前 30 天有更新</td><td class="col-pay">${recent30}（${recentPct}%）</td><td>相對新鮮的開缺訊號</td></tr>
                <tr><td>有填雇用人數</td><td class="col-pay">${hireKnown}/${obs.length}</td><td>未填者以 1 人計入加權</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>新鮮／過期／幽靈缺的開缺下限</h2>
        <p class="meta">依 TRANDATE 相對快照日。報價優先看「新鮮」層（有薪 N≥${MIN_N_MEDIAN} 才給中位數）。幽靈缺常是長期補人，薪資條件可能已失效，不宜當今年行情。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>層次</th><th>職缺 N</th><th>有薪 N</th><th>下限中位數</th><th>下限 p25–p75</th><th>最低–最高</th></tr></thead>
              <tbody>${statsTable(layerRows, '', (b) => `<td class="col-pay">${b.min == null ? '—' : `${fmtN(b.min)}–${fmtN(b.max)}`}</td>`)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>群兆可引用的開缺錨點</h2>
        <p class="meta">就業通只提供市場<strong>下限錨點</strong>。內部成本與客戶報價請自行加勞健保、勞退、管銷與利潤；本表不發明加乘後數字，以免把假設寫成行情。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>角色帶</th><th>職缺 N</th><th>有薪 N</th><th>開缺下限中位</th><th>下限 p25–p75</th><th>上限中位</th><th>建議用法</th></tr></thead>
              <tbody>
                <tr><td>駐點／現場</td><td class="col-pay">${mspOnsite.n}</td><td class="col-pay">${mspOnsite.filled}</td><td class="col-pay">${cellMedian(mspOnsite)}</td><td class="col-pay">${mspOnsite.showMedian ? `${fmtN(mspOnsite.p25)}–${fmtN(mspOnsite.p75)}` : '—'}</td><td class="col-pay">${mspOnsite.maxP50 == null ? '—' : fmtN(mspOnsite.maxP50)}</td><td>估駐點人力的公開底板</td></tr>
                <tr><td>維運／MIS</td><td class="col-pay">${mspOps.n}</td><td class="col-pay">${mspOps.filled}</td><td class="col-pay">${cellMedian(mspOps)}</td><td class="col-pay">${mspOps.showMedian ? `${fmtN(mspOps.p25)}–${fmtN(mspOps.p75)}` : '—'}</td><td class="col-pay">${mspOps.maxP50 == null ? '—' : fmtN(mspOps.maxP50)}</td><td>內場／客戶端維運錨點</td></tr>
                <tr><td>軟體開發</td><td class="col-pay">${mspDev.n}</td><td class="col-pay">${mspDev.filled}</td><td class="col-pay">${cellMedian(mspDev)}</td><td class="col-pay">${mspDev.showMedian ? `${fmtN(mspDev.p25)}–${fmtN(mspDev.p75)}` : '—'}</td><td class="col-pay">${mspDev.maxP50 == null ? '—' : fmtN(mspDev.maxP50)}</td><td>勿與駐點混報</td></tr>
                <tr><td>資安</td><td class="col-pay">${mspSec.n}</td><td class="col-pay">${mspSec.filled}</td><td class="col-pay">${cellMedian(mspSec)}</td><td class="col-pay">${mspSec.showMedian ? `${fmtN(mspSec.p25)}–${fmtN(mspSec.p75)}` : '—'}</td><td class="col-pay">${mspSec.maxP50 == null ? '—' : fmtN(mspSec.maxP50)}</td><td>有薪過少則個案詢價</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>職能帶的開缺下限</h2>
        <p class="meta">依職稱關鍵字分類（不是就業通 CJOB2）。中位數 = NT_L 的 p50。有薪少於 ${MIN_N_MEDIAN} 筆不給中位數。上限中位已排除 &gt;10 萬。其餘未歸類者見「其他資訊職」${otherInfo.n} 筆。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>職能帶</th><th>職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th><th>上限中位</th><th>帶寬中位</th><th>下限最低–最高</th></tr></thead>
              <tbody>
                ${bucketRows.map((b) => `<tr>
                  <td class="col-title">${esc(b.name)}</td>
                  <td class="col-pay">${b.n}</td>
                  <td class="col-pay">${b.filled}</td>
                  <td class="col-pay">${cellMedian(b)}</td>
                  <td class="col-pay">${b.showMedian ? `${fmtN(b.p25)}–${fmtN(b.p75)}` : '—'}</td>
                  <td class="col-pay">${b.maxP50 == null ? '—' : fmtN(b.maxP50)}</td>
                  <td class="col-pay">${b.widthP50 == null ? '—' : fmtN(b.widthP50)}</td>
                  <td class="col-pay">${b.min == null ? '—' : `${fmtN(b.min)}–${fmtN(b.max)}`}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>職能 × 地區（有薪 N≥${MIN_N_MEDIAN} 才給中位）</h2>
        <p class="meta">用來檢查「南部較高」是不是職能組成不同，而不是南部比較貴。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>職能帶</th><th>北部</th><th>中部</th><th>南部</th></tr></thead>
              <tbody>
                ${crossRows.map((row) => `<tr>
                  <td>${esc(row.name)}</td>
                  ${row.cells.map((c) => `<td>N=${c.n}／有薪 ${c.filled}<br>${cellMedian(c)}</td>`).join('')}
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>地區（北／中／南／其他）</h2>
        <p class="meta">北＝北北基桃竹；中＝苗中彰投雲；南＝嘉南高屏；其他＝花東／離島等。南部中位若高於北部，先看上一張交叉表的職能組成。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>地區</th><th>職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th></tr></thead>
              <tbody>${statsTable(regionRows)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>開缺帶寬（NT_U − NT_L）</h2>
        <p class="meta">只計上限 ≤10 萬且 ≥下限的 ${widthRows.length} 筆。另有 ${missingMax} 筆有下限、無可用上限。窄薪＝雇主預算清楚，報價要準；寬薪＝規格鬆，適合主動提案。單一數字常是「只填一個月薪」。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>帶寬</th><th>職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th></tr></thead>
              <tbody>${statsTable(widthBuckets)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>雇用人數加權</h2>
        <p class="meta">就業通 JOB_PERSON。未填或 0 者以 1 計。職缺 ${obs.length} 筆、加總席次 ${jobSeats}；有薪職缺席次 ${filledSeats}。加權中位會被「一人職缺貼 50 人」拉走，那是專案規模，不是市場常態。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>指標</th><th>數字</th></tr></thead>
              <tbody>
                <tr><td>有薪下限中位（一缺一票）</td><td class="col-pay">${fmtN(allStats.p50)}</td></tr>
                <tr><td>有薪下限加權中位（依雇用人數）</td><td class="col-pay">${fmtN(wMed)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        ${topHires.length ? `<div class="card">
          <p class="meta" style="margin-top:0">雇用人數 ≥5 的職缺（可能拉動加權）</p>
          <div class="table-wrap">
            <table class="data">
              <thead>${theadFilled}</thead>
              <tbody>${topHires.map(rowFilled).join('')}</tbody>
            </table>
          </div>
        </div>` : ''}
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>年資與學歷切面</h2>
        <p class="meta">來自 EXPERIENCE／EDGRDESC 原文關鍵字，不是雇主真實錄取條件。</p>
        <div class="card">
          <h3 class="meta" style="margin-top:0">年資要求</h3>
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>年資帶</th><th>職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th></tr></thead>
              <tbody>${statsTable(expRows)}</tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <h3 class="meta" style="margin-top:0">最低學歷</h3>
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>學歷帶</th><th>職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th></tr></thead>
              <tbody>${statsTable(eduRows)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>幽靈缺落在哪些職能</h2>
        <p class="meta">TRANDATE &gt; 90 天。長期補不到人的職能，議價空間通常比較硬；但薪資數字本身可能已過時。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead><tr><th>職能帶</th><th>幽靈職缺 N</th><th>有薪 N</th><th>下限中位</th><th>下限 p25–p75</th></tr></thead>
              <tbody>${statsTable(ghostByBucket)}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>有薪下限落在哪一檔</h2>
        <p class="meta">N=${filled.length}。≤30,000 視為公開底薪帶。</p>
        <div class="card">
          <table class="data">
            <thead><tr><th>下限區間</th><th>筆數</th></tr></thead>
            <tbody>${bands.map(([k, n]) => `<tr><td>${k}</td><td class="col-pay">${n}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>職缺更新日期分布</h2>
        <p class="meta">依 TRANDATE。快照前 30 天內更新 ${recent30} 筆（${recentPct}%）。</p>
        <div class="card">
          <table class="data">
            <thead><tr><th>年月</th><th>筆數</th></tr></thead>
            <tbody>${Object.entries(byMonth).sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => `<tr><td class="col-date">${k}</td><td class="col-pay">${n}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>跟群兆比較接近的缺</h2>
        <p class="meta">篩選條件：職稱含駐點、駐廠、維運、維修、MIS、網管、系統工程、資訊系統、資安。系統關鍵字，不是人工挑選。第一欄是職缺更新日期。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead>${theadFilled}</thead>
              <tbody>${msp.map(rowFilled).join('')}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>有寫月薪的 ${filled.length} 筆（依下限由低到高）</h2>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead>${theadFilled}</thead>
              <tbody>${filled.map(rowFilled).join('')}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner">
        <h2>沒寫數字的 ${unfilled.length} 筆</h2>
        <p class="meta">依更新日期新到舊。多數標「經常性 4 萬以上」，不進入中位數。</p>
        <div class="card">
          <div class="table-wrap">
            <table class="data">
              <thead>${theadOpen}</thead>
              <tbody>${unfilled.map(rowOpen).join('')}</tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section class="section section--soft">
      <div class="section__inner">
        <h2>工作地點（前 12）</h2>
        <div class="card">
          <div class="bars">
            ${cityRows.map(([name, n]) => {
              const pct = Math.round((n / maxCity) * 100);
              return `<div class="bar-row"><div>${esc(name)}</div><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div><div>${n}</div></div>`;
            }).join('')}
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section__inner--narrow">
        <h2>方法</h2>
        <div class="card card--soft">
          <ul>
            <li>來源僅台灣就業通 Open Data，職類 08。依 22 縣市分別抓取，再用職缺 URL 去重。</li>
            <li>「快照時間」是打 API 的時間點；「更新日期」是每筆 TRANDATE。</li>
            <li>月薪來自 NT_L／NT_U。面議、缺值、0、時薪／日薪、低於 15,000 不列入百分位。</li>
            <li>中位數是下限 p50，一律標有薪 N。有薪少於 ${MIN_N_MEDIAN} 筆不顯示中位數。</li>
            <li>職能帶是 OCCU_DESC 關鍵字（駐點／資安／MIS／開發／PM／ERP／DBA／QA／支援等），不是官方小類。</li>
            <li>上限 &gt; ${fmtN(MAX_SANE)} 不進上限中位與帶寬。基本工資標記 ${fmtN(FLOOR_MARK)} 僅用來觀察貼近底薪的開缺，非正式條查核。</li>
            <li>雇用人數缺值以 1 計。雇主成本費率表目前為空殼，故不輸出「內部成本」或「客戶報價帶」。</li>
            <li>這不是 104 樣本，也不與 104 做沒有來源的百分比比較。</li>
          </ul>
        </div>
        <p class="meta">群兆資訊內部文件 · career-ops</p>
      </div>
    </section>
  </main>
</body>
</html>`;
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const out = outIdx !== -1 ? args[outIdx + 1] : join(ROOT, 'output', `taiwan-labor-market-${localToday()}.html`);
  const fixtureIdx = args.indexOf('--fixture');
  let observations;
  let meta;
  if (fixtureIdx !== -1) {
    const fp = args[fixtureIdx + 1];
    const text = readFileSync(fp, 'utf8');
    const parsed = fp.endsWith('.xml')
      ? parseTaiwanJobsXmlDetailed(text)
      : parseTaiwanJobsCsvDetailed(text);
    observations = parsed.observations;
    meta = { fetched_at: new Date().toISOString(), query_url: `fixture:${fp}`, truncated: false };
  } else {
    const live = await fetchObservations({ provider: SOURCE_ID }, { fetchText, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
    observations = live.observations;
    meta = live.meta;
  }
  let rates = null;
  const ratePath = existsSync(join(ROOT, 'config/taiwan-employer-cost-rates.yml'))
    ? join(ROOT, 'config/taiwan-employer-cost-rates.yml')
    : join(ROOT, 'templates/taiwan-employer-cost-rates.yml');
  if (existsSync(ratePath)) rates = loadEmployerCostRates(readFileSync(ratePath, 'utf8'));
  const html = renderMarketHtml({
    observations,
    fetched_at: meta.fetched_at,
    query_url: meta.query_url,
    truncated: meta.truncated,
    roll_up: rollUpSalaries(observations, { rates }),
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html, 'utf8');
  const stable = join(ROOT, 'output', 'taiwan-labor-market.html');
  if (out !== stable) writeFileSync(stable, html, 'utf8');
  console.log(`wrote ${out} (${observations.length} jobs)`);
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
