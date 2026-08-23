// tests/providers/taiwanjobs.test.mjs
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';

console.log('\nProvider — taiwanjobs');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/taiwanjobs.mjs')).href);
  const taiwanjobs = mod.default;
  const {
    assertTaiwanJobsUrl,
    assertObservationUrl,
    buildTaiwanJobsUrl,
    normalizeTaiwanJobsFieldName,
    interpretSalary,
    parseTaiwanJobsCsv,
    parseTaiwanJobsCsvDetailed,
    parseTaiwanJobsXml,
    fetchObservations,
    observationsToJobs,
    parseTaiwanJobsConfig,
    DEFAULT_JOBNO,
    DEFAULT_SALARY_FLOOR,
  } = mod;

  if (taiwanjobs.id === 'taiwanjobs') pass('taiwanjobs.id is "taiwanjobs"');
  else fail(`taiwanjobs.id is ${JSON.stringify(taiwanjobs.id)}`);

  const hit = taiwanjobs.detect({ name: 'TW', provider: 'taiwanjobs' });
  if (hit && String(hit.url).startsWith('https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx')) {
    pass('taiwanjobs.detect() claims explicit provider: taiwanjobs');
  } else fail(`detect hit = ${JSON.stringify(hit)}`);

  if (taiwanjobs.detect({ name: 'X', provider: 'yourator' }) === null) {
    pass('taiwanjobs.detect() ignores other provider ids');
  } else fail('detect should be null for other providers');

  // ── field names ──
  if (normalizeTaiwanJobsFieldName('OCCU_DESC（職務名稱）') === 'OCCU_DESC'
    && normalizeTaiwanJobsFieldName('NT_L (薪資範圍下限)') === 'NT_L'
    && normalizeTaiwanJobsFieldName('  nt_u  ') === 'NT_U') {
    pass('normalizeTaiwanJobsFieldName strips fullwidth/ascii parens and uppercases');
  } else fail('field name normalize failed');

  // ── URL guards ──
  let threw = false;
  try { assertTaiwanJobsUrl('https://evil.example/webservice_taipei/webservice.ashx'); } catch { threw = true; }
  if (threw) pass('assertTaiwanJobsUrl rejects non-allowlisted host');
  else fail('assertTaiwanJobsUrl should throw on evil host');

  threw = false;
  try { assertTaiwanJobsUrl('http://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx'); } catch { threw = true; }
  if (threw) pass('assertTaiwanJobsUrl rejects http');
  else fail('assertTaiwanJobsUrl should reject http');

  const built = buildTaiwanJobsUrl({});
  if (built.includes('jobno=08') && built.includes('count=1000') && built.includes('T=CSV')) {
    pass('buildTaiwanJobsUrl defaults jobno=08 count=1000 T=CSV');
  } else fail(`buildTaiwanJobsUrl = ${built}`);

  const built100 = buildTaiwanJobsUrl({ count: 100 });
  if (new URL(built100).searchParams.get('count') === '100') {
    pass('buildTaiwanJobsUrl({count:100}) keeps count=100 (intInRange is value,default,min,max)');
  } else fail(`count=100 url = ${built100}`);

  let floorThrew = false;
  try { parseTaiwanJobsConfig({ taiwanjobs: { salary_floor: 0 } }); } catch { floorThrew = true; }
  if (floorThrew) pass('parseTaiwanJobsConfig rejects salary_floor <= 0');
  else fail('salary_floor 0 should throw');

  if (assertObservationUrl('https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=2')) {
    pass('assertObservationUrl accepts job.taiwanjobs.gov.tw https');
  } else fail('observation url should accept live host');

  if (assertObservationUrl('javascript:alert(1)') === ''
    && assertObservationUrl('https://evil.example/x') === ''
    && assertObservationUrl('http://job.taiwanjobs.gov.tw/x') === '') {
    pass('assertObservationUrl rejects javascript/data/foreign/http');
  } else fail('assertObservationUrl should reject unsafe URLs');

  // ── salary filter ──
  const monthly = interpretSalary({ ntL: '35000', ntU: '48000', salaryCd: '月薪' });
  if (monthly.salaryMin === 35000 && monthly.salaryMax === 48000 && !monthly.salarySkipReason) {
    pass('interpretSalary maps 月薪 35000-48000');
  } else fail(`monthly = ${JSON.stringify(monthly)}`);

  const missing = interpretSalary({ ntL: '-', ntU: '-', salaryCd: '依學經歷、證照核薪(每月經常性薪資達4萬元以上)' });
  if (!('salaryMin' in missing) && missing.salarySkipReason === 'missing') {
    pass('interpretSalary treats NT_L=- as missing, does not invent a number');
  } else fail(`missing = ${JSON.stringify(missing)}`);

  const negotiable = interpretSalary({ ntL: '面議', ntU: '', salaryCd: '' });
  if (negotiable.salarySkipReason === 'negotiable' && !('salaryMin' in negotiable)) {
    pass('interpretSalary 面議 does not invent a number');
  } else fail(`negotiable = ${JSON.stringify(negotiable)}`);

  const zero = interpretSalary({ ntL: '0', ntU: '0', salaryCd: '月薪' });
  if (zero.salarySkipReason === 'zero' && !('salaryMin' in zero)) {
    pass('interpretSalary NT_L=0 is skip_reason zero');
  } else fail(`zero = ${JSON.stringify(zero)}`);

  const floor = interpretSalary({ ntL: '12000', ntU: '14000', salaryCd: '月薪' });
  if (floor.salarySkipReason === 'below_floor' && !('salaryMin' in floor)) {
    pass('interpretSalary below salary_floor is excluded');
  } else fail(`floor = ${JSON.stringify(floor)}`);

  const hourly = interpretSalary({ ntL: '20000', ntU: '25000', salaryCd: '時薪' });
  if (hourly.salarySkipReason === 'hourly_or_daily' && !('salaryMin' in hourly)) {
    pass('interpretSalary 時薪 excluded even when NT ≥ floor');
  } else fail(`hourly = ${JSON.stringify(hourly)}`);

  const daily = interpretSalary({ ntL: '20000', ntU: '20000', salaryCd: '日薪' });
  if (daily.salarySkipReason === 'hourly_or_daily') pass('interpretSalary 日薪 excluded');
  else fail(`daily = ${JSON.stringify(daily)}`);

  // ── three CSV fixtures → same observations ──
  const full = parseTaiwanJobsCsv(readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-fullwidth.csv'), 'utf8'));
  const bare = parseTaiwanJobsCsv(readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-bare.csv'), 'utf8'));
  const ascii = parseTaiwanJobsCsv(readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-ascii-parens.csv'), 'utf8'));
  const xml = parseTaiwanJobsXml(readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-sample.xml'), 'utf8'));

  const key = (o) => `${o.title}|${o.company}|${o.salaryMin ?? ''}|${o.salaryMax ?? ''}|${o.salarySkipReason ?? ''}|${o.url}`;
  const same = (a, b) => a.length === b.length && a.every((row, i) => key(row) === key(b[i]));
  if (same(full, bare) && same(full, ascii)) pass('three CSV header shapes parse to the same observations');
  else fail(`csv variants diverged full=${full.length} bare=${bare.length} ascii=${ascii.length}`);

  if (same(full, xml)) pass('XML sample matches CSV observations');
  else fail(`xml vs csv: ${JSON.stringify({ csv: full.map(key), xml: xml.map(key) })}`);

  if (full.length === 2
    && full[0].salaryMin === 35000
    && full[0].salaryMax === 48000
    && full[0].company === '軟訊資訊有限公司'
    && full[0].location === '台北市內湖區'
    && full[0].hireCount === 1
    && full[1].hireCount === 2
    && !('salaryMin' in full[1])
    && full[1].salarySkipReason === 'missing') {
    pass('fixture: numeric range kept; dash salary omitted not invented; JOB_PERSON → hireCount');
  } else fail(`fixture rows = ${JSON.stringify(full)}`);

  const emptyTitle = parseTaiwanJobsCsv('OCCU_DESC,URL_QUERY,NT_L,NT_U,SALARYCD,COMPNAME,CITYNAME\n,https://job.taiwanjobs.gov.tw/x,35000,35000,月薪,Co,台北市\n');
  if (emptyTitle.length === 0) pass('empty title drops the row');
  else fail(`empty title rows = ${emptyTitle.length}`);

  const badUrl = parseTaiwanJobsCsv('OCCU_DESC,URL_QUERY,NT_L,NT_U,SALARYCD,COMPNAME,CITYNAME\n工程師,https://evil.example/job,35000,35000,月薪,Co,台北市\n');
  if (badUrl.length === 0) pass('bad observation URL drops the row');
  else fail(`bad url rows = ${badUrl.length}`);

  // rowCount includes dropped rows
  const detailed = parseTaiwanJobsCsvDetailed('OCCU_DESC,URL_QUERY\n,https://evil.example/x\n工程師,https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=2\n');
  if (detailed.rowCount === 2 && detailed.observations.length === 1) {
    pass('rowCount counts dropped rows; observations keep only valid ones');
  } else fail(`detailed = ${JSON.stringify({ n: detailed.rowCount, keep: detailed.observations.length })}`);

  // ── fetch / SSRF ──
  const requested = [];
  const csvBody = readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-fullwidth.csv'), 'utf8');
  const jobs = await taiwanjobs.fetch(
    { name: '台灣就業通', provider: 'taiwanjobs', taiwanjobs: { nationwide: false } },
    {
      fetchText: async (url, opts) => {
        requested.push({ url, redirect: opts?.redirect });
        return csvBody;
      },
    },
  );
  if (
    jobs.length === 2
    && jobs[0].title === '網路系統工程師'
    && !('salaryMin' in jobs[0])
    && requested.length === 1
    && requested[0].redirect === 'error'
    && new URL(requested[0].url).hostname === 'free.taiwanjobs.gov.tw'
    && new URL(requested[0].url).searchParams.get('jobno') === DEFAULT_JOBNO
  ) {
    pass('fetch hits allowlisted host with redirect:error, Job[] has no salary fields');
  } else fail(`fetch = ${JSON.stringify({ jobs, requested })}`);

  const obsCalls = [];
  const pack = await fetchObservations(
    { provider: 'taiwanjobs', taiwanjobs: { nationwide: false } },
    { fetchText: async (url, opts) => { obsCalls.push({ url, redirect: opts?.redirect }); return csvBody; } },
  );
  if (pack.meta.count_returned === 2 && pack.meta.truncated === false && pack.observations.length === 2
    && obsCalls.every((c) => c.redirect === 'error')) {
    pass('fetchObservations returns meta.count_returned and truncated');
  } else fail(`fetchObservations pack = ${JSON.stringify(pack.meta)}`);

  // truncated: 1000 data rows
  const header = 'OCCU_DESC,URL_QUERY,NT_L,NT_U,SALARYCD,COMPNAME,CITYNAME';
  const line = '工程師,https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=2,35000,35000,月薪,Co,台北市';
  const thousand = `${header}\n${Array.from({ length: 1000 }, () => line).join('\n')}\n`;
  const warns = [];
  const origErr = console.error;
  console.error = (...a) => { warns.push(a.join(' ')); };
  try {
    const big = await fetchObservations(
      { provider: 'taiwanjobs', taiwanjobs: { nationwide: false } },
      { fetchText: async () => thousand },
    );
    if (big.meta.raw_rows === 1000 && big.meta.truncated === true
      && big.meta.count_returned === 1
      && warns.some((w) => w.includes('WARN: result may be truncated'))) {
      pass('1000 raw rows set truncated; count_returned is unique URLs');
    } else fail(`truncated = ${JSON.stringify({ meta: big.meta, warns })}`);
  } finally {
    console.error = origErr;
  }

  const mapped = observationsToJobs(full);
  if (mapped.every((j) => !('salaryMin' in j) && j.title && j.url)) {
    pass('observationsToJobs strips salary from Job shape');
  } else fail(`mapped = ${JSON.stringify(mapped)}`);

  const cityA = 'OCCU_DESC,URL_QUERY,NT_L,NT_U,SALARYCD,COMPNAME,CITYNAME\n工程師,https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=2,35000,35000,月薪,Co,台北市\n';
  const cityB = 'OCCU_DESC,URL_QUERY,NT_L,NT_U,SALARYCD,COMPNAME,CITYNAME\n工程師,https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=1&HIRE_ID=2,35000,35000,月薪,Co,台北市\n網管,https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=9&HIRE_ID=9,40000,40000,月薪,Co,新竹市\n';
  const cityUrls = [];
  const merged = await fetchObservations(
    { provider: 'taiwanjobs', taiwanjobs: { cities: ['01', '12'] } },
    {
      sleep: async () => {},
      fetchText: async (url) => {
        cityUrls.push(new URL(url).searchParams.get('city'));
        return cityUrls.length === 1 ? cityA : cityB;
      },
    },
  );
  if (
    cityUrls[0] === '01' && cityUrls[1] === '12'
    && merged.observations.length === 2
    && merged.meta.count_returned === 2
  ) {
    pass('nationwide city fan-out dedupes by URL');
  } else fail(`city fan-out = ${JSON.stringify({ cityUrls, n: merged.observations.length, meta: merged.meta })}`);

  if (DEFAULT_SALARY_FLOOR === 15000) pass('DEFAULT_SALARY_FLOOR is 15000');
  else fail(`floor = ${DEFAULT_SALARY_FLOOR}`);
} catch (e) {
  fail(`taiwanjobs tests crashed: ${e.stack || e.message}`);
}
