// tests/market-salary.test.mjs
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import { execFileSync } from 'child_process';

console.log('\nmarket-salary roll-up');

try {
  const tj = await import(pathToFileURL(join(ROOT, 'providers/taiwanjobs.mjs')).href);
  const ms = await import(pathToFileURL(join(ROOT, 'market-salary.mjs')).href);
  const { parseTaiwanJobsCsv } = tj;
  const { rollUpSalaries, regionOf, percentile, loadEmployerCostRates, loadedMonthly } = ms;

  const observations = parseTaiwanJobsCsv(
    readFileSync(join(ROOT, 'tests/fixtures/taiwanjobs-fullwidth.csv'), 'utf8'),
  );

  const filledMins = observations.filter((o) => typeof o.salaryMin === 'number').map((o) => o.salaryMin);
  const roll = rollUpSalaries(observations);
  const expectedP50 = percentile(filledMins, 50);
  if (
    roll.count === observations.length
    && roll.filled === filledMins.length
    && roll.unfilled === observations.length - filledMins.length
    && roll.salaryMin
    && roll.salaryMin.min === Math.min(...filledMins)
    && roll.salaryMin.max === Math.max(...filledMins)
    && roll.salaryMin.p50 === expectedP50
    && roll.salaryMin.n === filledMins.length
  ) {
    pass('roll-up min/max/p50 computed from the same fixture (not a hardcoded magic salary)');
  } else fail(`roll = ${JSON.stringify(roll)}`);

  const extra = [
    ...observations,
    {
      title: '時薪網管',
      company: 'X',
      location: '台中市',
      url: 'https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?EMPLOYER_ID=9&HIRE_ID=9',
      salaryMode: '時薪',
      salarySkipReason: 'hourly_or_daily',
      source: 'taiwanjobs',
      jobno: '08',
    },
  ];
  const withHourly = rollUpSalaries(extra);
  if (withHourly.filled === roll.filled && withHourly.count === roll.count + 1) {
    pass('hourly rows count toward unfilled and never enter filled percentiles');
  } else fail(`hourly roll = ${JSON.stringify({ filled: withHourly.filled, count: withHourly.count })}`);

  if (regionOf('台北市內湖區') === '北' && regionOf('台中市西屯區') === '中'
    && regionOf('高雄市') === '南' && regionOf('花蓮縣') === '其他' && regionOf('') === '其他') {
    pass('regionOf buckets 北中南/其他');
  } else fail('regionOf failed');

  if (roll.byRegion.北.count === 2 && roll.byRegion.北.filled === 1
    && roll.byRegion.中.count === 0 && roll.byRegion.中.salaryMin === null
    && Object.keys(roll.byRegion).join(',') === '北,中,南,其他') {
    pass('byRegion always has 北/中/南/其他; empty regions are zero/null');
  } else fail(`byRegion = ${JSON.stringify(roll.byRegion)}`);

  const noRates = rollUpSalaries(observations, {});
  if (noRates.loaded === null) pass('loaded is null when no rates given');
  else fail(`loaded without rates = ${JSON.stringify(noRates.loaded)}`);

  let asOfThrew = false;
  try { loadEmployerCostRates('labor_insurance_employer: 0\nnhis_employer: 0\nlabor_pension: 0\nyear_end_months: 0\n'); } catch { asOfThrew = true; }
  if (asOfThrew) pass('loadEmployerCostRates throws when as_of missing');
  else fail('as_of missing should throw');

  const zeroRates = loadEmployerCostRates(readFileSync(join(ROOT, 'templates/taiwan-employer-cost-rates.yml'), 'utf8'));
  const zeroRoll = rollUpSalaries(observations, { rates: zeroRates });
  if (zeroRates.as_of === '2026-08-22'
    && zeroRoll.loaded
    && zeroRoll.loaded.salaryMin
    && zeroRoll.loaded.salaryMin.p50 === roll.salaryMin.p50
    && loadedMonthly(35000, zeroRates) === 35000) {
    pass('zero-coefficient template loaded percentiles equal monthly percentiles');
  } else fail(`zero loaded = ${JSON.stringify(zeroRoll.loaded)}`);

  // CLI fixture path — drive the shipped entry
  const jsonOut = execFileSync(process.execPath, [
    join(ROOT, 'market-salary.mjs'),
    '--fixture', join(ROOT, 'tests/fixtures/taiwanjobs-fullwidth.csv'),
  ], { encoding: 'utf8', cwd: ROOT });
  const parsed = JSON.parse(jsonOut);
  if (
    parsed.product === 'taiwan-labor-market-v1'
    && parsed.disclaimer.includes('政府資料開放授權條款')
    && parsed.disclaimer.includes('不是台灣 IT 市場行情')
    && parsed.salary_floor === 15000
    && parsed.count_returned === 2
    && parsed.truncated === false
    && parsed.observations.length === 2
    && parsed.roll_up.filled === filledMins.length
    && parsed.roll_up.salaryMin.p50 === expectedP50
    && parsed.official_anchor_rows === null
  ) {
    pass('CLI --fixture JSON includes disclaimer, floor, count_returned, fixture-derived p50');
  } else fail(`CLI json keys = ${JSON.stringify({ d: parsed.disclaimer, floor: parsed.salary_floor, n: parsed.count_returned, filled: parsed.roll_up?.filled })}`);

  const summaryOut = execFileSync(process.execPath, [
    join(ROOT, 'market-salary.mjs'),
    '--fixture', join(ROOT, 'tests/fixtures/taiwanjobs-fullwidth.csv'),
    '--summary',
  ], { encoding: 'utf8', cwd: ROOT });
  if (summaryOut.includes('不是台灣 IT 市場行情') && summaryOut.includes('salary_floor: 15000')) {
    pass('CLI --summary prints Traditional Chinese disclaimer and salary_floor');
  } else fail(`summary = ${summaryOut.slice(0, 300)}`);
} catch (e) {
  fail(`market-salary tests crashed: ${e.stack || e.message}`);
}
