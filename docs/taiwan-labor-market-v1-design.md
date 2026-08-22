# 設計文件：台灣勞動市場商情 v1

**狀態：** 修訂稿（關閉 PPLX design B1–B3）  
**日期：** 2026-08-22

本文件是實作規格。產品定位、來源合法性、非目標以藍圖為準；此處只寫模組邊界、函式合約、失敗行為與測試。

## Key Decisions

| 決策 | 選擇 | 理由 |
|---|---|---|
| 放哪 | career-ops `providers/` + root CLI，不另起 repo | 與 jobbankca／mycareersfuture 同類；scan 可重用 |
| 資料單位 | `MarketObservation` ≠ `Job` | 薪資統計不污染 scan 去重 |
| 主查詢 | `jobno=08`、`count=1000`、`T=CSV` | 資訊／軟體／系統；2026-08-22 回傳 57 筆 |
| 不合併 `jobno=10` | 獨立切片才開 | 技術／維修含電機空調，污染 MSP IT 薪資 |
| 薪資 | 不發明數字；floor=15000；SALARYCD 時薪／日薪排除 | PPLX B2 |
| 截斷 | `count_returned===1000` 必警告 | PPLX B1 |
| 費率 | 可選 YAML + `as_of`；缺表不算 loaded | 費率會過期 |
| Fetch | 只打 `free.taiwanjobs.gov.tw`，`redirect:'error'` | SSRF |
| 職缺 URL | 純字串驗證，不 GET | PPLX B3 |
| 官方薪資調查 | 使用者 TSV，不爬 UI | UI 非機器介面 |

## 1. 模組地圖

```
providers/taiwanjobs.mjs     # detect + fetch(I/O) + 純函式 parse/normalize
market-salary.mjs            # 純函式 aggregate + CLI
templates/taiwan-employer-cost-rates.yml   # 可選費率；as_of 必填
data/market-observations.tsv # 使用者層、append-only（CLI --write 才寫）
tests/providers/taiwanjobs.test.mjs
tests/market-salary.test.mjs
tests/fixtures/taiwanjobs-fullwidth.csv
tests/fixtures/taiwanjobs-bare.csv
tests/fixtures/taiwanjobs-ascii-parens.csv
tests/fixtures/taiwanjobs-sample.xml
```

`providers/taiwanjobs.mjs` **雙重角色**（勿刪其一）：

- `export default { id, detect, fetch }` → **僅** `scan.mjs` 的 `Job[]`（scan 不要 meta）
- `fetchObservations(entry, ctx)` → `{ observations, meta }`（**CLI 走這條**，才能拿到 `count_returned`／`truncated`）
- 其餘具名 export：純函式 parse／normalize／interpretSalary（測試直接打）

## 2. 凍結的 HTTP 合約

**唯一允許的 fetch URL 前綴：**

- protocol `https:`
- hostname 精確等於 `free.taiwanjobs.gov.tw`
- pathname 精確等於 `/webservice_taipei/webservice.ashx`（大小寫不敏感比對 pathname）

v1 組出的預設 URL：

```
https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx?jobno=08&count=1000&T=CSV
```

`buildTaiwanJobsUrl({ jobno, count, format })`：

- `jobno` 預設 `'08'`；只允許 `/^\d{2,6}$/`（通俗職業代碼）
- `count` 預設 1000，clamp 到 1..1000
- `format` 預設 `'csv'` → `T=CSV`；`'xml'` 不帶 `T`
- **禁止**呼叫端傳入完整任意 URL

`fetchObservations(entry, ctx)`（CLI 與測試的活體路徑）：

1. `url = buildTaiwanJobsUrl(...)`；`assertTaiwanJobsUrl(url)`
2. `body = await ctx.fetchText(url, { redirect: 'error', timeoutMs: 30_000 })`
3. 依是否帶 `T=CSV` 呼叫 `parseTaiwanJobsCsv` 或 `parseTaiwanJobsXml`
4. `count_returned` = parser 讀到的**資料列數**（header 不算；含稍後因空 title／bad url 丟棄的列）。不是 `observations.length`。
5. `truncated = count_returned === 1000`
6. 若 truncated，stderr 印 `WARN: result may be truncated, consider adding city pagination`
7. 回傳 `{ observations, meta: { query_url, fetched_at, count_returned, truncated } }`

`fetch(entry, ctx)`（只給 scan）：`const { observations } = await fetchObservations(entry, ctx); return observationsToJobs(observations);`

`detect(entry)`：`entry.provider === 'taiwanjobs'` 時回 `{ url: buildTaiwanJobsUrl(...) }`，否則 `null`。不從 `careers_url` 自動偵測。

CLI **禁止**用 `default.fetch` 組 JSON（那條路徑沒有 meta）。CLI 活體呼叫 `fetchObservations`。

## 3. `MarketObservation`

```js
/**
 * @typedef {object} MarketObservation
 * @property {string} title
 * @property {string} company
 * @property {string} location
 * @property {string} url
 * @property {number} [salaryMin]  整數 TWD 月薪；省略 = 無可用數字
 * @property {number} [salaryMax]
 * @property {string} salaryMode   SALARYCD 原文，可 ''
 * @property {string} [salarySkipReason]  missing|zero|negotiable|non_numeric|below_floor|hourly_or_daily
 * @property {string} source       'taiwanjobs'
 * @property {string} jobno
 * @property {string} [description]
 * @property {string} [experience]
 * @property {string} [education]
 * @property {string} [updatedOn]  TRANDATE 原文 YYYYMMDD
 */
```

`provenance` 是**批次**欄位（查詢 URL、擷取日 ISO、`count_returned`、`truncated`、`salary_floor`），由 CLI／fetch 包裝，不複製進每一列以免 TSV 膨脹。JSON 輸出頂層：

```json
{
  "product": "taiwan-labor-market-v1",
  "disclaimer": "勞動部勞動力發展署台灣就業通 Open Data，政府資料開放授權條款第 1 版。此為政府就業服務板切片，不是台灣 IT 市場行情。",
  "salary_floor": 15000,
  "salary_floor_source": "config default, as_of: 2026-08-22",
  "query_url": "https://...",
  "fetched_at": "2026-08-22T00:00:00.000Z",
  "count_returned": 57,
  "truncated": false,
  "observations": [ ],
  "roll_up": { }
}
```

`disclaimer` 不可關閉。

## 4. 欄名正規化

`normalizeTaiwanJobsFieldName(raw)`：

1. String(raw).trim()
2. 在第一個 `（` 或 `(` 處切開，取左側 trim
3. 回傳 `.toUpperCase()`

對照表鍵：`OCCU_DESC` `COMPNAME` `CITYNAME` `URL_QUERY` `NT_L` `NT_U` `SALARYCD` `JOB_DETAIL` `EXPERIENCE` `EDGRDESC` `TRANDATE` `WK_TYPE`。未知鍵計入 `unknown_columns`，不失敗。

**2026-08-22 活體 CSV header 原文（`jobno=08&count=3&T=CSV`，UTF-8 BOM 去掉後）：**

```
OCCU_DESC（職務名稱）,WK_TYPE（職務性質）,CJOB1_COUNT（職務大類別代碼）,CJOB_NAME1（職務大類別名稱）,CJOB2_COUNT（職務小類別代碼）,CJOB_NAME2（職務小類別名稱）,JOB_PERSON（雇用人數）,STOP_DATE（應徵截止日期）,JOB_DETAIL（工作內容）,CITYNAME（工作地點）,EXPERIENCE（工作經驗）,WKTIME（工作時間）,SALARYCD（核薪方式）,NT_L（薪資範圍下限）,NT_U（薪資範圍上限）,EDGRDESC（最低學歷要求）,URL_QUERY（職缺資料URL）,COMPNAME（公司名稱）,TRANDATE（職缺更新日期）
```

正規化期望（節錄）：`OCCU_DESC（職務名稱）`→`OCCU_DESC`；`NT_L（薪資範圍下限）`→`NT_L`；`NT_U（薪資範圍上限）`→`NT_U`；`SALARYCD（核薪方式）`→`SALARYCD`；`CITYNAME（工作地點）`→`CITYNAME`；`URL_QUERY（職缺資料URL）`→`URL_QUERY`。

三個 fixture 的 **header 第一列**（同一 2 列 body，僅 header 形不同）：

| 檔 | header 形 | 例 |
|---|---|---|
| `taiwanjobs-fullwidth.csv` | 活體原文 | `OCCU_DESC（職務名稱）,...,NT_L（薪資範圍下限）,NT_U（薪資範圍上限）,...` |
| `taiwanjobs-bare.csv` | 裸代碼 | `OCCU_DESC,...,NT_L,NT_U,...` |
| `taiwanjobs-ascii-parens.csv` | 半形括號 | `OCCU_DESC (職務名稱),...,NT_L (薪資範圍下限),NT_U (薪資範圍上限),...` |

三種 parse 結果必須 deep-equal。XML fixture 用活體 tag 形 `<NT_L（薪資範圍下限）>`。

CSV：RFC4180 子集（逗號分隔、雙引號包欄、`""` 跳脫、UTF-8 BOM 去掉）。不引第三方 csv 套件。第一列是 header。空檔 → `[]`。

XML：`<DataList><Data>…</Data></DataList>`。每個 `<Data>` 內以 tag 名正規化後取值；CDATA 展開；其餘走既有 `decodeEntities`。

三種 fixture（同一 2 列資料、不同 header 形）必須得到 deep-equal 的觀察陣列。

## 5. 列正規化 `normalizeTaiwanJobsRow(fields, opts)`

`opts.jobno` 預設 `'08'`；`opts.salaryFloor` 預設 `15000`。

1. `title` = trim(OCCU_DESC)。空 → 函式回 `null`（**丟列，不進陣列**）。
2. `url` = `assertObservationUrl(URL_QUERY)`：
   - `new URL` 失敗、protocol ≠ `https:`、hostname ∉ `{job.taiwanjobs.gov.tw, www.taiwanjobs.gov.tw, taiwanjobs.gov.tw}` → 函式回 `null`（**與空 title 相同：丟列**）
   - **不 fetch**
3. `company`／`location` trim，可 `''`
4. 薪資：見 §6
5. 其餘原文 trim

`assertObservationUrl` 與 `assertTaiwanJobsUrl` **不是同一個 allowlist**（職缺頁 vs webservice）。測試必須分開打。

## 6. 薪資過濾 `interpretSalary({ ntL, ntU, salaryCd, floor })`

回傳 `{ salaryMin?, salaryMax?, salarySkipReason? }`。

解析數字：trim、去掉逗號；`''` / `'-'` / `'—'` / `'面議'` → 無數字。`0` → 有數字 0。非數字 → 無數字。

優先序（先命中先停）：

1. `salaryCd` 正規化（NFKC）後含 `時薪` 或 `日薪` → 不寫 min/max，`hourly_or_daily`（即使 NT≥floor）
2. 無任何可解析 NT → `negotiable`（若 salaryCd 或原文含面議）否則 `missing`
3. 可解析值皆為 0 → `zero`
4. 可解析的 min（有 L 用 L，否則 U）< floor → `below_floor`
5. 否則寫入整數 `salaryMin`／`salaryMax`（只有一邊有數字就只寫那邊）

`hourly_or_daily` 的列**仍產出觀察卡**，只是沒有薪資數字，且**不得**進入 percentile。

## 7. `Job` 映射

`observationsToJobs(obs)`：`{ title, url, company, location, description: description || '' }`。無 `postedAt`。salary 不進 Job。

## 8. 聚合 `rollUpSalaries(observations, opts)`

只對 `typeof salaryMin === 'number'` 的列算月薪統計（因此 hourly_or_daily 自動排除）。

地區桶與頂層共用同一 `RegionRollUp`：

```js
/** @typedef {{ min: number, max: number, p25: number, p50: number, p75: number }} SalaryStats */

/**
 * @typedef {object} RegionRollUp
 * @property {number} count     該集合觀察總數（含無薪資列）
 * @property {number} filled    typeof salaryMin==='number' 的列數
 * @property {number} unfilled  count - filled
 * @property {SalaryStats|null} salaryMin  filled===0 → null；否則對 salaryMin 數列
 * @property {SalaryStats|null} salaryMax  該集合中有 salaryMax 的列數為 0 → null
 */

/**
 * rollUpSalaries 回傳：
 * {
 *   ...RegionRollUp,          // 全域，count = observations.length
 *   byRegion: {
 *     北: RegionRollUp,       // 該區無觀察 → count=0, filled=0, unfilled=0, salaryMin=null, salaryMax=null
 *     中: RegionRollUp,
 *     南: RegionRollUp,
 *     其他: RegionRollUp
 *   },
 *   loaded: null | { as_of: string, salaryMin: SalaryStats, salaryMax: SalaryStats|null }
 * }
 */
```

四個地區鍵**永遠都在**（即使該區 count=0），避免呼叫端可選鏈漏檢查。`loaded` 只對全域 filled 列加乘，v1 不按地區再算 loaded。

百分位：將數值升序排序，`values[Math.round((p/100) * (n-1))]`。測試用同一 fixture 在測試內重算期望值，禁止寫死與輸入無關的魔術薪資。

地區 `regionOf(city)`：

- 北：台北、臺北、新北、基隆、桃園、新竹
- 中：台中、臺中、苗栗、彰化、南投、雲林
- 南：台南、臺南、高雄、嘉義、屏東
- 其他：其餘（含宜蘭、花蓮、台東、澎湖、金門、連江、空字串）

子字串匹配（`city.includes(token)`）。「台北市內湖區」→ 北。

### 8.1 雇主成本

`loadEmployerCostRates(text)`：YAML 物件必須有 `as_of`（`YYYY-MM-DD`）、`labor_insurance_employer`、`nhis_employer`、`labor_pension`、`year_end_months`（皆 finite number，年終 ≥0）。缺 `as_of` 或格式錯 → throw。檔不存在 → CLI 的 `loaded: null`，不 throw。

`loadedMonthly(monthly, rates) = monthly * (1 + li + nhis + pension) * (1 + yearEndMonths/12)`

對每個有 `salaryMin` 的列算 loaded 再百分位。Template 檔頭註解：費率會過期；loaded 不是法律意見。

預設 template **不填真實法定費率當永恆真理**；填清楚的 placeholder 並把 `as_of` 設為文件日，註明「請以勞動部當年度公告覆寫」。若 template 存在且 YAML 合法，CLI 會算 loaded——因此 template 必須是**結構合法、數字為 0 的空殼**（全部係數 0、`year_end_months: 0`），這樣 loaded === monthly，等價「未加乘」，避免把猜測費率散佈出去。使用者要真實加乘時覆寫 `config/taiwan-employer-cost-rates.yml`。

PPLX 須同意：系統層 template 用零係數空殼，避免過期法定數字進 repo。

## 9. CLI `node market-salary.mjs`

| 旗標 | 行為 |
|---|---|
| （無） | JSON（上述包裝） |
| `--summary` | 繁中人類可讀；含 disclaimer、floor、count、truncated、百分位、地區 |
| `--fixture <path>` | 讀本地 CSV/XML，**不網路** |
| `--format csv\|xml` | 搭配 fixture |
| `--write` | append `data/market-observations.tsv` |
| `--self-test` | 跑內建最小 sanity（可選；正式測試在 tests/） |

無 `--fixture` 時呼叫 `fetchObservations`（活體）。活體失敗時非零退出，不捏造列。

TSV 欄（append-only，與 salary-observations 精神相同）：  
`date\tsource\tjobno\ttitle\tcompany\tlocation\turl\tsalary_min\tsalary_max\tsalary_mode\tsalary_skip_reason`

`date` 為擷取日 **ISO 日期** `YYYY-MM-DD`（本地日，與 `lib/local-today.mjs` 若存在則用之，否則 `new Date()` 的 UTC 日）。缺薪資欄寫 `-`。

無 `--fixture` 時 CLI 呼叫 `fetchObservations`（不是 `default.fetch`），用回傳的 `meta` 填 JSON 頂層。

## 10. 安全測試

- `fetch` 的 `ctx.fetchText` 收到的 url host 必為 `free.taiwanjobs.gov.tw`，`opts.redirect === 'error'`
- `assertTaiwanJobsUrl('https://evil.example/...')` throw
- `assertTaiwanJobsUrl('http://free.taiwanjobs.gov.tw/...')` throw
- `assertObservationUrl('javascript:alert(1)')` 失敗
- `assertObservationUrl('https://evil.example/x')` 失敗
- 觀察 URL **沒有**對應的 fetch 呼叫（mock ctx 計數為 0 次對 job.taiwanjobs.gov.tw）

## 11. Fixture 測試（驗收對齊）

`tests/providers/taiwanjobs.test.mjs`：

- id / detect 正反
- 三種 CSV header → 相同觀察
- XML 樣本（實測 tag 形）→ 與 CSV 同一職稱／公司／薪資
- 面議／`NT_L=-` → 無 salaryMin
- `NT_L=0` → 無 salaryMin，`zero`
- `NT_L=12000` → `below_floor`
- SALARYCD `時薪` 且 NT_L=20000 → 無 salaryMin，`hourly_or_daily`
- SALARYCD `月薪` 且 35000–48000 → salaryMin 35000 salaryMax 48000
- 空 title、bad url → 不進陣列
- fetch mock：組出 jobno=08 URL、redirect error、回傳 Job[] 無 salary 欄

`tests/market-salary.test.mjs`：

- 用上述月薪列算 roll-up；期望 min/max/p50 **在測試內從同一陣列算出**
- 時薪列不進 filled
- 北中南分桶
- 無費率表 loaded=null
- 費率缺 as_of throw
- 零係數 rates → loaded 百分位等於月薪百分位

## 12. 資料契約／SYSTEM_PATHS

新增系統層具名項：`market-salary.mjs`、`templates/taiwan-employer-cost-rates.yml`（`providers/`、`tests/`、`docs/` 已是目錄項）。

`DATA_CONTRACT.md` 使用者層加 `data/market-observations.tsv` 一行。`data/` 已在 USER_PATHS，updater 不會碰。

`docs/SUPPORTED_JOB_BOARDS.md` 加台灣就業通行。`docs/SOURCE_INDEXING_LOG.md` 加一則：政府就業服務、零 auth、rule 2 用板方職缺 URL（無獨立雇主 ATS 欄）、完整盤點受 1000 cap + truncated 警告約束。

`templates/portals.example.yml` 加註解示例 `provider: taiwanjobs`（不強制使用者 portals.yml）。

## 13. 非目標（實作邊界）

- 不改 oferta／pdf／apply
- 不抓 104
- 不合併 jobno=10
- 不跟隨 URL_QUERY
- 不把開價標成全國行情
- v1 官方薪資 TSV 對照可做「若檔存在就印 raw 列」的最小讀取；沒有檔不失敗。完整對映職類代碼不在 v1 必做（避免範圍膨脹）。**PPLX：同意 v1 官方錨為可選 no-op。**

## 14. PR Plan

單一可審 PR 即可（本切片小於多 PR 切分的協調成本）：

1. **PR: Taiwan Jobs provider + market-salary CLI**  
   檔案：上列模組、測試、fixture、docs、DATA_CONTRACT、SYSTEM_PATHS、SUPPORTED_JOB_BOARDS、SOURCE_INDEXING_LOG、portals.example 註解、零係數 rates template。  
   依賴：無。

## 15. PPLX 審查紀錄

- Design round 1：CONSENSUS: NO。B1 byRegion shape、B2 CLI 拿不到 truncated、B3 活體 CSV header 未規格化。本修訂關閉。
