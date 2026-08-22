# 設計藍圖：台灣勞動市場商情 v1（政府公開資訊）

**狀態：** 修訂稿（納入 PPLX round-1 的 B1–B3）  
**日期：** 2026-08-22  
**產品擁有者：** 群兆資訊內部使用（非求職者投遞工具）

## 1. 產品是什麼

群兆內部用的勞動市場商情切片：從**政府公開、免登入**職缺與官方薪資統計，觀察台灣 IT／MSP／SI 相關職缺目前怎麼開價、開在哪、要求什麼年資與學歷，再聚合成薪資與人力成本觀點。

這不是 career-ops 的求職管線。v1 **不**產出履歷、求職信、投遞表單、面試準備，也**不**改寫 `data/applications.md` 的應徵追蹤語意。

既有 career-ops 仍服務「一個人對一個職缺」。本切片的資料單位是**職缺觀察卡**，真相來源是政府開放資料，不是 `cv.md`。

## 2. 第一版要回答的問題

只回答 A：目前市場上的**薪資開價**與可計算的**雇主人力成本區間**。

具體輸出（對一組觀察）：

- 觀察筆數、其中有數字薪資的筆數、面議／缺值筆數
- 有數字薪資者之 `NT_L`／`NT_U` 的 min、max、p25、p50、p75（新台幣月薪，來源原樣，不年薪化、不發明數字）
- 依北／中／南（由 `CITYNAME` 對照，對不上則 `其他`）切一層
- 可選：用**具名、具 `as_of` 的費率表**把月薪換算成雇主全成本區間（勞健保雇主負擔＋勞退 6%＋可設定年終月數）。費率不寫死在程式裡。

B／C／D（服務方向、內部招募標竿、業務商機）共用同一批觀察卡，v1 不另做產品面。

## 3. 職缺宇宙

台灣、群兆相關 IT：維運、網管、系統、資安、雲端、MSP／SI、駐點。

v1 主切片對應台灣就業通通俗職業大類 **`jobno=08`（資訊／軟體／系統）**。2026-08-22 實測 `jobno=08&count=1000&T=CSV` 回傳 **57** 筆（遠小於 1000 上限），含系統工程師、網管、MIS、網路安全等職稱。`jobno=08` 的通俗名稱須寫在 provider JSDoc（查詢入口：JOBOOKS／data.gov.tw 通俗職業分類 dataset 30932）。

**覆蓋限制（必須寫在每個輸出裡）：** 台灣就業通是政府就業服務職缺，不是 104 全市場。IT 商業職缺量偏少，v1 數字代表「政府公開板當日切片」，**不得**標成「台灣 IT 市場行情」。

## 4. 資料來源（僅政府公開資訊）

| 角色 | 來源 | 介面 | v1 用法 |
|---|---|---|---|
| 職缺觀察（主） | 勞動部勞動力發展署台灣就業通 Open Data | `https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx`（data.gov.tw dataset 44062；政府資料開放授權條款第 1 版） | 自動抓取、解析、正規化成觀察卡 |
| 薪資錨（輔） | 勞動部職類別薪資調查、主計總處受僱員工薪資 | 官方發布之表／開放資料檔，**使用者放入具名 TSV**，不爬查詢網頁 UI | 可選對照層；沒有檔就只報職缺開價 |
| 次來源 | Yourator `/api/v4/jobs` | 已存在 `providers/yourator.mjs` | **v1 驗收不要求**；不當作 MSP 薪資代表 |

**明確不碰：** 104／1111／CakeResume 登入或 TLS 偽裝爬蟲、Apify／Parse.bot 等第三方爬蟲當原始來源、104 企業履歷／ATS API。

凍結的台灣就業通查詢（IT 切片、CSV）：

```
https://free.taiwanjobs.gov.tw/webservice_taipei/webservice.ashx?jobno=08&count=1000&T=CSV
```

參數：`jobno` 通俗職業代碼、`city` 縣市、`zipno` 三碼郵遞區號、`count` 回傳筆數（**每次最多 1000**）、`T=CSV` 否則 XML。v1 IT 主查詢單次請求 `count=1000`，不縣市分頁。

**B1 截斷偵測（強制）：** 每次抓取把 `count_returned` 寫進 provenance／summary。若 `count_returned === 1000`（API 上限），輸出必須含可見警告 `WARN: result may be truncated, consider adding city pagination`，不得靜默當成完整盤點。低於 1000 則視為該查詢的完整回傳。若未來要加縣市分頁，每一跳仍 allowlist + `redirect:'error'`。

官方文件：https://free.taiwanjobs.gov.tw/webservice_taipei/A17000000J-030144-Taiwanjobs-OpenData.pdf

## 5. 建議架構（沿 career-ops，不另起產品）

三層，對齊現有 `providers/` 合約與 `salary-gap.mjs` 這類純函式＋CLI：

1. **抓取（I/O）** — `providers/taiwanjobs.mjs`：只打 allowlist 主機、HTTPS、`redirect:'error'`，把 body 當字串交給解析。
2. **解析／正規化（純函式）** — 同一模組具名 export：CSV 或 XML → `MarketObservation[]`。測試只餵 fixture 字串。
3. **聚合（純函式）** — `market-salary.mjs`：觀察陣列 → 薪資／人力成本 roll-up。CLI 可讀 fixture 或呼叫 provider。

觀察結果可寫入使用者層 `data/market-observations.tsv`（append-only，類似 `data/salary-observations.tsv`）。updater 永不碰。

`scan.mjs` 可把 `provider: taiwanjobs` 當一般 job board 跑（`Job` 形狀：title／url／company／location／description）。薪資欄是商情切片的延伸，掃描器不需理解才能工作。

## 6. 觀察卡欄位（v1 最小集）

每一筆至少：

| 欄 | 來源 | 規則 |
|---|---|---|
| `title` | `OCCU_DESC` | trim；空則丟棄該列 |
| `company` | `COMPNAME` | trim；可空 |
| `location` | `CITYNAME` | trim；可空 |
| `url` | `URL_QUERY` | **純字串驗證、零網路：** scheme 必須是 `https:`；hostname 必須是 `job.taiwanjobs.gov.tw`、`www.taiwanjobs.gov.tw` 或 `taiwanjobs.gov.tw`（2026-08-22 實測 URL_QUERY 為 `https://job.taiwanjobs.gov.tw/Internet/jobwanted/JobDetail.aspx?...`）。`javascript:`／`data:`／相對路徑無法解析成上述絕對 https URL → 丟棄該列，`skip_reason=bad_url`。v1 **不** GET 此 URL。 |
| `salaryMin` / `salaryMax` | `NT_L` / `NT_U` | 見下方薪資過濾。通過才寫入整數；否則省略，不發明 |
| `salaryMode` | `SALARYCD` | 原文 trim；可空；並參與過濾 |
| `source` | 常數 | `taiwanjobs` |
| `provenance` | 查詢 URL + 擷取日 | 可追溯 |
| `jobno` | 查詢參數 | 例如 `08` |
| `description` | `JOB_DETAIL` | 可選；列表 payload 已帶則填（零 extra request） |
| `experience` / `education` | `EXPERIENCE` / `EDGRDESC` | 原文；v1 聚合不依此切，只保留 |

### 6.1 欄名正規化（B3，強制）

CSV header 與 XML tag：

1. `trim()`
2. 若含全形 `（`／`）` 或半形 `(`／`)`，取**第一個開括號之前**再 `trim()`。例：`OCCU_DESC（職務名稱）` → `OCCU_DESC`；`OCCU_DESC (職務名稱)` → `OCCU_DESC`
3. 對照表鍵為正規化後的大寫 ASCII 代碼（`OCCU_DESC`、`NT_L`、`NT_U`、`CITYNAME`、`COMPNAME`、`URL_QUERY`、`SALARYCD`、`JOB_DETAIL`、`EXPERIENCE`、`EDGRDESC`、`TRANDATE`）
4. 未知欄只記 `unknown_column` 警告，不拋錯、不丟整份 payload

測試 fixture 三種 header 必須得到同一組觀察：裸欄名、全形括號（實測 2026-08-22 CSV/XML 即此形）、半形括號。2026-08-22 實測 CSV header 為 `OCCU_DESC（職務名稱）` 等；`CITYNAME` 代碼無空格。

`providers/taiwanjobs.mjs` 同時 export `fetch → Job[]`（給 scan）與 `parse* → MarketObservation[]`（給商情）。兩者並存不是重複；文件頂部須說明雙重角色。

### 6.2 薪資過濾（B2，強制）

一筆要寫入 `salaryMin`／`salaryMax` 必須**全部**成立：

1. `NT_L`／`NT_U` 可解析為整數（去掉逗號）。`-`、空、`面議`、非數字 → 不寫薪資，`skip_reason` 分別為 `missing`／`negotiable`／`non_numeric`（`NT_L=0` 為 `zero`）。
2. 通過的數字 ≥ `salary_floor`（預設 **15000** TWD／月）。低於 → 不寫薪資，`skip_reason=below_floor`。視為時薪／日薪／垃圾值。
3. **`SALARYCD` 含「時薪」或「日薪」**（子字串，大小寫／全半形不敏感）→ 即使數字 ≥ floor **也不得**進入月薪 percentile；`skip_reason=hourly_or_daily`。`SALARYCD` 含「月薪」或未標薪給週期（例如「依學經歷核薪」且 NT 為 `-`）走一般數字規則。
4. 輸出每次必印 `salary_floor` 與生效來源（`config default, as_of: …` 或覆寫值）。覆寫不得靜默。

沒通過的列**仍可成為觀察卡**（職稱／公司／地點／url），只是沒有薪資欄。空 title 或 bad_url 才丟棄整列。

## 7. 聚合規則

對「有 `salaryMin` 的觀察」：

- `count`、`filled`、`unfilled`
- `min`／`max`／p25／p50／p75 of `salaryMin`，以及有 `salaryMax` 者同樣一套
- 百分位：排序後取 index `round(p/100 * (n-1))`（與實測腳本一致，寫進測試）
- 地區：`CITYNAME` 含台北／新北／基隆／桃園／新竹 → 北；台中／苗栗／彰化／南投／雲林 → 中；台南／高雄／嘉義／屏東 → 南；宜蘭／花蓮／台東／離島與其他 → 其他。金門／連江歸其他。
- 雇主成本：`loaded = monthly * (1 + laborInsuranceEmployer + nhisEmployer + laborPension) * (1 + yearEndMonths/12)`，係數只來自 `templates/taiwan-employer-cost-rates.yml`（或使用者 `config/` 覆寫）。讀取時 **assert `as_of` 為有效日期**，缺則拋錯、不算 loaded。沒有費率表則省略 loaded，不靜默用內建魔術數字。YAML 檔頭須註明費率會過期、loaded 不是法律意見。
- 每份輸出強制、不可關閉的來源標示：「勞動部勞動力發展署台灣就業通 Open Data，政府資料開放授權條款第 1 版」＋覆蓋限制（非政府板 ≠ 台灣 IT 市場行情）。

官方職類薪資 TSV（可選）只當對照列印，不與職缺開價平均成一個假「市場價」。

## 8. 安全

- Fetch 目標：`https:` + hostname ∈ `{free.taiwanjobs.gov.tw}`（僅 webservice）。觀察卡 `url` 只作顯示／去重，**純字串驗證、v1 不 GET**。
- 每個 HTTP 呼叫 `redirect: 'error'`（對齊 `tests/providers/ats-ssrf-hardening.test.mjs`）。
- 不接受呼叫端傳入任意 URL 當 webservice 位址。
- User-Agent 用專案既有 `_http.mjs` 識別，不偽裝瀏覽器（政府 Open Data 已對誠實 UA 回 200）。

## 9. 資料契約

| 路徑 | 層 |
|---|---|
| `providers/taiwanjobs.mjs`、`market-salary.mjs`、`docs/taiwan-labor-market-v1-blueprint.md`、`docs/taiwan-labor-market-v1-design.md`、`templates/taiwan-employer-cost-rates.yml`、測試與 fixture | 系統層（`providers/`、`docs/`、`tests/` 已在 SYSTEM_PATHS；新 root script 與 template 必須列入 SYSTEM_PATHS 具名項） |
| `data/market-observations.tsv`、使用者放入的官方薪資 TSV、`config/` 費率覆寫 | 使用者層 |

不把觀察寫進 `cv.md`、`modes/_shared.md` 或 applications tracker。

## 10. 非目標（v1）

- 改寫整個 career-ops 為商情產品
- 104／1111 自動抓取
- B／C／D 獨立產品
- 求職者 CV／apply／interview
- 把職缺開價標成「台灣市場薪資真相」
- 在程式碼硬編碼勞保／健保費率或市場月薪中位數
- 為了湊 1000 筆而對全縣市暴力掃（IT 切片用不到）

## 11. 建議的技術決策（請 PPLX 同意或提出替代）

1. **Provider + 純函式聚合，不另起 repo。** 理由：與 jobbankca／mycareersfuture（國家就業服務）同一類；scan 可重用；商情 CLI 獨立。
2. **`MarketObservation` 與 `Job` 分離；provider.fetch 映射到 `Job`，薪資留在觀察卡。** 不把 salary 強加進全域 Job 合約（避免 scan／去重／內容過濾副作用）。
3. **v1 只查 `jobno=08`。** `jobno=10`（技術／維修／操作）混進電機／空調，會污染 MSP IT 薪資。需要時當獨立切片，不預設合併。
4. **單次 `count=1000`，不縣市分頁。** 實測 2026-08-22 jobno=08 回傳 57 筆。`count_returned === 1000` 必須警告可能截斷。
5. **薪資門檻 15000 TWD／月** 才視為月薪數字；**`SALARYCD` 標時薪／日薪者排除出月薪 percentile**。門檻放設定，每次輸出標明。
6. **雇主成本費率表可選、具 `as_of`；缺表則不算 loaded。** 避免把過期費率當法定事實。
7. **官方薪資調查不在 v1 自動抓網頁。** 使用者可放 TSV；沒有就不顯示錨。勞動部動態查詢 UI 不是穩定機器介面。
8. **CSV 為預設傳輸；XML 解析仍要測。** 實測 CSV `text/csv;charset=UTF-8` 穩定；XML 標籤含中文後綴。
9. **職缺 URL 不去 fetch。** 降低 SSRF 與對就業通詳情頁的爬取。
10. **輸出語言：** CLI `--summary` 用繁中；JSON 鍵用英文。

## 12. 驗收對齊（本藍圖）

- 文件寫明：內部商情、非 apply／CV、IT／MSP 切片、政府來源具名。
- 實作：解析政府 CSV／XML → 觀察卡（職稱、雇主、地點、有則薪資、source／provenance）。
- 聚合：fixture 上的 count／min-max／百分位由同一份 fixture 算出，不寫死無關魔術薪資。
- 面議／缺值不發明數字。
- Fetch host allowlist + `redirect:'error'`。
- 活體 GET 可選；失敗則留下網路證據，不以假成功過關。

## 13. PPLX 審查紀錄

- Round 1（2026-08-22）：CONSENSUS: NO。Blocking：B1 截斷警告、B2 SALARYCD 時薪／日薪排除、B3 URL 純字串驗證與欄名正規化＋三種 fixture。已全部寫入本修訂稿。
