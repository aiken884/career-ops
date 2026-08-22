# Source Indexing Log

Every source that goes through the [Source Indexing Policy](../CONTRIBUTING.md#source-indexing-policy) gets an entry here: what was proposed, who proposed it, which rules were checked, and how they were verified. The point is that a stranger can reconstruct any decision from the outside without asking anyone.

Two things this log deliberately is not: a ranking, and a promise. Rule 4 says it plainly — indexing is not endorsement, and distribution is not owed.

**How to read an entry.** "Verified" means someone ran a command and reported the output, not that a claim was accepted. Where a check could only be done against a live endpoint, the entry says what was sampled and when, because live checks expire: a source that passed in August can drift in November, and re-verification is normal rather than an accusation.

**Adding an entry.** A source is logged when its provider merges. Anyone can open a [source proposal](https://github.com/santifer/career-ops/issues/new?template=source-proposal.yml); the discussion happens in the issue and the PR, and this file is the durable summary with links back to both.

---

## 台灣就業通 (Taiwan Jobs)

| | |
|---|---|
| **Proposed by** | Megapower-internal labor-market slice (this checkout) |
| **Provider** | `providers/taiwanjobs.mjs` |
| **PR** | local v1 (not yet upstream) |
| **Merged** | — |
| **Status** | Listed in this checkout |

National public employment service, same class as Job Bank Canada / MyCareersFuture / Arbeitsagentur. Sampled 2026-08-22: `jobno=08&count=1000&T=CSV` returned 57 rows over HTTPS with no auth cookie; CSV header used `OCCU_DESC（職務名稱）` / `NT_L（薪資範圍下限）` forms; `URL_QUERY` pointed at `job.taiwanjobs.gov.tw`.

**Rule 1 (real listings, identifiable employer, free for candidates).** Verified: `COMPNAME` names the employer; the Open Data feed is free to read; apply happens on the public job-detail URL.

**Rule 2 (canonical URL).** The feed has no separate employer-ATS field. The emitted URL is the board's own `URL_QUERY` (https://job.taiwanjobs.gov.tw/...), host-allowlisted and never fetched by the provider.

**Rule 3 (complete inventory, no paid placement).** One request walks the occupation code up to the documented 1000-row cap. `jobno=08` sampled well below the cap (57). Hitting exactly 1000 sets `truncated` and prints `WARN: result may be truncated`. No promoted-placement field exists in the payload.

**Rule 4 (operator declared).** 勞動部勞動力發展署, named on data.gov.tw dataset 44062.

**Rule 5 (aggregation stays in core).** The provider reads this source only. Salary roll-up lives in `market-salary.mjs`.

**Also checked:** zero-auth `curl` 200; fetch host pinned to `free.taiwanjobs.gov.tw` with `redirect:'error'`.

---

## remotli.ch

| | |
|---|---|
| **Proposed by** | @eliador90, **who operates the source** (declared in the proposal) |
| **Provider** | `providers/remotli.mjs` |
| **PR** | [#2465](https://github.com/santifer/career-ops/pull/2465) · issue [#2464](https://github.com/santifer/career-ops/issues/2464) |
| **Merged** | 2026-08-07 |
| **Status** | Listed |

First source reviewed under the written policy. The operator proposing their own board is exactly the case the rules exist for: the disclosure came first, and the rules decided rather than a conversation.

**Rule 1 (real listings, identifiable employer, free for candidates).** Verified: listings resolve to named employers, no candidate-side paywall or registration on the source.

**Rule 2 (canonical URL is the employer's).** The provider prefers each listing's upstream `applyUrl` and falls back to the board page only when that is missing or not `https:`. Verified by sampling 121 rows across pages 1, 9 and 19 of the live feed: zero rows without an employer URL, zero non-https, zero pointing back at remotli.ch. The host distribution was ordinary employer infrastructure (Greenhouse, Workday, Ashby, Lever, Recruitee, company career pages), with no tracking hop in between.

**Rule 3 (complete inventory, no paid placement).** The operator disclosed a coverage gap in his own proposal: without the `remote=all` parameter the feed serves 392 of 921 roles, 42.6% of the board. The merged provider walks all 19 pages. No promoted or sponsored field exists in the payload.

**Rule 4 (operator declared).** The [supported boards table](SUPPORTED_JOB_BOARDS.md) row carries `operator: eliador90` with a link to this policy.

**Rule 5 (aggregation stays in core).** The provider reads its own source only. Ranking and cross-source work stay where they always were.

**Also checked, outside the policy:** zero-auth (a plain `curl` with no key, cookie or session returns the feed), and two HIGH CodeQL alerts raised in review were resolved before merge.

---

## a16z speedrun talent network

| | |
|---|---|
| **Proposed by** | @justma16ze (community contributor, not affiliated with the source) |
| **Provider** | `providers/a16z-speedrun.mjs` |
| **PR** | [#2231](https://github.com/santifer/career-ops/pull/2231) |
| **Merged** | 2026-07-29 |
| **Status** | Listed |

Merged before the policy was written, and logged here because it is the case that prompted writing it: a large, well-connected talent network is exactly where "does indexing imply endorsement?" stops being theoretical.

**Rule 3, retroactively.** Two coverage defects were found and fixed after listing, both by contributors reading the live feed rather than the code: the page size was set to 100 while the feed serves 50, so the fetch stopped silently after one page ([#2419](https://github.com/santifer/career-ops/pull/2419)), and a single transient upstream failure aborted the whole board fetch ([#2506](https://github.com/santifer/career-ops/issues/2506)). Both are the failure mode rule 3 targets: partial coverage that reads as complete.

**Rule 4.** Listed with its operator declared. Rule 4's 40% ceiling exists so no single source, however large, dominates the registry.
