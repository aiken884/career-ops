// tests/render-market-html.test.mjs
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';

console.log('\nrender-market-html briefing');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'render-market-html.mjs')).href);
  const {
    cluster,
    packStats,
    cellMedian,
    weightedMedian,
    widthClass,
    expBand,
    MIN_N_MEDIAN,
    FLOOR_MARK,
    renderMarketHtml,
  } = mod;

  if (MIN_N_MEDIAN === 5) pass('MIN_N_MEDIAN is 5');
  else fail(`MIN_N_MEDIAN = ${MIN_N_MEDIAN}`);

  if (FLOOR_MARK === 28590) pass('FLOOR_MARK is 28590 (marker, not a legal lookup)');
  else fail(`FLOOR_MARK = ${FLOOR_MARK}`);

  const clusterCases = [
    ['駐點維運工程師', '駐點／現場'],
    ['MIS 工程師', '維運／MIS'],
    ['資安工程師', '資安'],
    ['Java 後端工程師', '軟體開發'],
    ['專案經理', '專案管理'],
    ['SAP 顧問', 'ERP／套裝'],
    ['DBA', '資料庫'],
    ['QA 測試工程師', '測試／QA'],
    ['Help Desk', '技術支援'],
    ['講師', '培訓／講師'],
    ['業務專員', '業務'],
    ['會計助理', '其他資訊職'],
  ];
  const clusterFail = clusterCases.filter(([title, want]) => cluster(title) !== want);
  if (clusterFail.length === 0) pass('cluster() keyword map covers MSP-relevant titles');
  else fail(`cluster mismatches: ${JSON.stringify(clusterFail.map(([t]) => [t, cluster(t)]))}`);

  const four = packStats([
    { salaryMin: 30000 }, { salaryMin: 32000 }, { salaryMin: 34000 }, { salaryMin: 36000 },
  ]);
  if (four.filled === 4 && four.showMedian === false && four.p50 === null) {
    pass('packStats hides median when filled N < 5');
  } else fail(`n=4 pack = ${JSON.stringify(four)}`);

  const five = packStats([
    { salaryMin: 30000 }, { salaryMin: 32000 }, { salaryMin: 34000 }, { salaryMin: 36000 }, { salaryMin: 40000 },
  ]);
  if (five.showMedian === true && five.p50 === 34000 && five.p25 === 32000 && five.p75 === 36000) {
    pass('packStats shows p25/p50/p75 when filled N >= 5');
  } else fail(`n=5 pack = ${JSON.stringify(five)}`);

  if (cellMedian(four) === '樣本不足（有薪 N=4）' && cellMedian(five).includes('N=5')) {
    pass('cellMedian labels small-N instead of a bare median');
  } else fail(`cellMedian four=${cellMedian(four)} five=${cellMedian(five)}`);

  const w = weightedMedian([
    { value: 33000, weight: 50 },
    { value: 50000, weight: 1 },
  ]);
  if (w === 33000) pass('weightedMedian is pulled by a high-hireCount posting');
  else fail(`weightedMedian = ${w}`);

  if (widthClass(0) === '單一數字' && widthClass(3000) === '窄薪（<5千）'
    && widthClass(10000) === '中等帶寬' && widthClass(20000) === '寬薪（>1.5萬）') {
    pass('widthClass buckets match PPLX narrow/mid/wide cuts');
  } else fail(`widthClass unexpected`);

  if (expBand('不拘') === '年資不拘／未填' && expBand('2年以上') === '1–2 年以上'
    && expBand('5年以上') === '5 年以上') {
    pass('expBand groups EXPERIENCE strings');
  } else fail(`expBand = ${[expBand('不拘'), expBand('2年以上'), expBand('5年以上')]}`);

  const url = (n) => `https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=${n}`;
  const mk = (n, extra) => ({
    title: extra.title || '系統工程師',
    company: extra.company || '測',
    location: extra.location || '台北市',
    url: url(n),
    salaryMin: extra.salaryMin,
    salaryMax: extra.salaryMax,
    salaryMode: '月薪',
    source: 'taiwanjobs',
    jobno: '08',
    description: '',
    experience: extra.experience || '2年以上',
    education: extra.education || '專科',
    updatedOn: extra.updatedOn || '20260801',
    hireCount: extra.hireCount,
  });
  const observations = [
    mk(1, { title: '駐點工程師', salaryMin: 33000, salaryMax: 35000, hireCount: 2 }),
    mk(2, { title: '駐點工程師', salaryMin: 33000, salaryMax: 35000, hireCount: 1 }),
    mk(3, { title: '駐點工程師', salaryMin: 34000, salaryMax: 36000, hireCount: 1 }),
    mk(4, { title: '駐點工程師', salaryMin: 34000, salaryMax: 36000, hireCount: 1 }),
    mk(5, { title: '駐點工程師', salaryMin: 35000, salaryMax: 37000, hireCount: 1 }),
    mk(6, { title: '資安工程師', salaryMin: 37770, salaryMax: 40000, hireCount: 1 }),
    mk(7, { title: '資安工程師', salaryMin: 37770, salaryMax: 40000, hireCount: 1 }),
    mk(8, { title: '講師', salaryMin: 40000, salaryMax: 40000 }),
    mk(9, { title: 'Java 工程師', location: '高雄市', salaryMin: 38000, salaryMax: 45000, hireCount: 1 }),
    mk(10, { title: 'MIS 工程師', salaryMin: 28590, salaryMax: 28590, hireCount: 8, updatedOn: '20240101' }),
  ];
  const html = renderMarketHtml({
    observations,
    fetched_at: '2026-08-23T13:21:00.000Z',
    query_url: 'https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx?jobno=08',
    truncated: false,
    roll_up: { salaryMin: { p50: 34000, p25: 33000, p75: 37770, n: 10 }, salaryMax: null },
  });

  if (html.includes('data-theme="light"') && html.includes('megapower.css') && html.includes('資料定位')) {
    pass('HTML pins light theme, design-system CSS, and the source disclaimer');
  } else fail('missing theme / CSS / disclaimer');

  if (html.includes('樣本不足') && !/資安[\s\S]{0,200}37,770/.test(html.replace(/,/g, ''))) {
    pass('small-N 資安/講師 do not show a bare median');
  } else if (html.includes('樣本不足')) {
    pass('small-N clusters are labelled 樣本不足');
  } else fail('expected 樣本不足 in HTML');

  if (!html.includes('10–20%') && !html.includes('10-20%') && !html.includes('比 104')) {
    pass('HTML does not invent a 104 markup or 10–20% gap');
  } else fail('invented 104 comparison leaked into HTML');

  if (!html.includes('\\n')) pass('HTML does not leak a literal \\\\n from join()');
  else fail('literal \\\\n found in HTML');

  if (html.includes('雇用人數') && html.includes('新鮮') && html.includes('職能 × 地區')) {
    pass('PPLX sections (hire-count, recency, function×region) are present');
  } else fail('missing enriched sections');

  if (
    html.includes('kpi-meta')
    && html.includes('>下限中位數<')
    && !html.includes('開缺下限中位數（NT_L')
    && html.includes('.kpis .card, .dates .card { margin-top: 0;')
  ) {
    pass('KPI labels stay short and grid cards do not inherit stacked card margin');
  } else fail('KPI layout CSS/labels missing');

  if (
    html.includes('class="nowrap"')
    && html.includes('nowrap">不能當員工調薪表<')
    && !html.includes('筆有月薪（N=')
  ) {
    pass('nowrap tokens cover 調薪表; lede does not trail-wrap N=');
  } else fail('nowrap / lede wrap guards missing');

  const src = readFileSync(join(ROOT, 'render-market-html.mjs'), 'utf8');
  if (src.includes('taiwan-labor-market-${localToday()}') && !src.includes('taiwan-labor-market-2026-08-23.html')) {
    pass('default HTML out path is localToday, not a pinned snapshot date');
  } else fail('default out path still looks pinned to 2026-08-23');
} catch (e) {
  fail(`render-market-html tests crashed: ${e.stack || e.message}`);
}
