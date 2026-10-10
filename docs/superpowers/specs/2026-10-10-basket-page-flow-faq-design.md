# Spec 21 — Basket page flow (reference-led) and per-basket FAQ

- **Date:** 2026-10-10
- **Status:** Design approved by the user (brainstorm D1–D5 in `BRAINSTORM-LOG.md`, Spec 21)
- **Branch:** `feat/spec21-basket-page-faq`
- **Reference:** Cesto basket page (screen recording supplied by the user). Copy the structure and the way data is shown, never the theme.

## 1. Intent and success criteria

Research on a basket should read like the best basket products: one header, six tabs, holding cards with live context, a
chart that shows when the strategy changed, a readable timeline of updates, and a sticky invest panel. Managers also get a
**per-basket FAQ** that investors read in its own tab.

Success:
- `/baskets/[slug]` (web) and `basket/[slug]` (mobile) use the tabs **Overview · Performance · Updates · Risk · Resources · FAQ**, each deep-linkable and accessible.
- Holding cards show logo, name, symbol, chains, short contract address with copy, price with source and freshness, 24h change, 30-day sparkline, target weight and band.
- The performance chart shows version markers and keeps `PERFORMANCE_LABEL` verbatim; no benchmark.
- The Updates timeline lists every published version newest first with title, `vN−1 → vN`, date, rationale, weight diff and other changes; a holder sees the version they applied and **Review update** when a newer one exists.
- Risk and Resources render structured content, falling back to the existing free text.
- The invest panel has quick amounts, the labelled simulated figure, fee terms and the existing blockers; no auto-rebalance, no scheduled invest.
- Managers create, edit, reorder and delete up to 20 FAQ items on a draft; the FAQ is reviewed, frozen and carried forward with the version; investors see it in the FAQ tab.
- Bytesac's design system is unchanged (tokens, Geist, navy ink with one blue accent, sky only on bookends).

## 2. Decisions

| # | Decision | Source |
|---|---|---|
| D1 | No benchmark line. The chart gains version markers and range chips only. | User |
| D2 | The FAQ is part of the **basket version**: reviewed by ops, frozen at submit, carried into the next draft, in the content hash and the diff. | User |
| D3 | Optional `changeTitle` (1–120 chars) per version. Fallback "Version N"; version 1 reads "Basket launched". | User |
| D4 | New version fields `keyCharacteristics[]`, `riskFactors[]` (`{ title, body }`) and `dataSources[]` (`{ label, url }`). Submit needs `strategyRisks` **or** at least one risk factor. Older versions fall back to the free text. | User |
| D5 | Header uses the asset logo stack with `+N`; no cover upload. | User |
| R1 | New fields are columns on `basket_versions` (JSONB / text) saved through the existing draft save with `expectedRevision`. No new table, no new endpoint. | Ruling — runtime role has no DELETE, a child table would need revisioning — cost if wrong: one later migration to a table |
| R2 | New fields enter the content hash **only when non-empty**. | Ruling — an approved, unpublished version keeps its hash after the migration, so its publish is not refused — cost if wrong: publish refusals after deploy |
| R3 | FAQ items `{ id: uuid, question 5–200, answer 1–2000 }`, max 20, unique ids; plain text; only `https://` tokens render as links. | Ruling — stable ids for `#faq-<id>` |
| R4 | Diff gains `faq: boolean`. | Ruling |
| R5 | 24h change = CoinMarketCap `percent_change_24h` from the existing quote call; `null` for NAV and unavailable prices. Verify the field against the CMC docs before coding. | Ruling — real 24h figure, no extra request |
| R6 | Sparkline = last 30 daily closes per instrument from `instrument_price_snapshots`, one query in the public basket read. | Ruling — data already stored |
| R7 | Allocation gains `deployments: { chain, address \| null }[]`; `chains` stays. | Ruling — backward compatible |
| R8 | The FAQ tab is always shown; empty state "No questions yet" plus a link to `/how-it-works`. | Ruling — stable tab positions |
| R9 | Invest panel quick amounts are minimum, ×2 and ×5 (no **Max**); it shows fee **terms**; exact `feeLines` stay in the preview. **Get preview** opens `/baskets/<slug>/invest?amount=X`, which validates the amount again. | Ruling — no wallet balance in the response; exact fees need a plan |
| R10 | "Your position" shows only when the viewer holds the basket, from the existing `getPortfolio` matched on `basketSlug`. | Ruling — the invest panel is already the CTA |
| R11 | Sources are shown for the current version in Resources only, not per timeline entry. | Ruling — YAGNI |
| R12 | Mobile invest bar keeps its flow (the invest screen already has amount chips) and adds the "1y · simulated" figure. | Ruling |
| R13 | Draft-save audit (`basket.draft_saved`) adds `changed: string[]` (field names) to its metadata; no separate FAQ audit action. | Ruling — one save path, one audit row |

## 3. Out of scope

Benchmarks, cover images, a **Max** chip from wallet balances, auto-rebalance or scheduled invest (never, ADR-015), per-version
source lists in the timeline, FAQ notifications, editing the FAQ on mobile, FAQ search, drag-and-drop reorder libraries.

## 4. Data model (migration `0024_basket_research_faq`, additive, forward-only)

`app.basket_versions` gains:

| Column | Type | Default | Check |
|---|---|---|---|
| `change_title` | `text` null | — | `length between 1 and 120` |
| `key_characteristics` | `jsonb` not null | `'[]'` | `jsonb_array_length <= 12` |
| `risk_factors` | `jsonb` not null | `'[]'` | `jsonb_array_length <= 12` |
| `data_sources` | `jsonb` not null | `'[]'` | `jsonb_array_length <= 10` |
| `faq` | `jsonb` not null | `'[]'` | `jsonb_array_length <= 20` |

Existing rows get empty arrays and a null title. Shapes are enforced by Zod at the boundary; the checks are a backstop. If
`0024` is taken when the migration is generated, take the next number.

### Validator (`@repo/validator`, `baskets.ts`)

```ts
export const basketFaqItemSchema = z.strictObject({ id: z.uuid(), question: z.string().trim().min(5).max(200), answer: z.string().trim().min(1).max(2000) });
export const basketFaqSchema = z.array(basketFaqItemSchema).max(20).refine((f) => new Set(f.map((x) => x.id)).size === f.length, "Each question needs its own id.");
export const basketRiskItemSchema = z.strictObject({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(1000) });
export const basketDataSourceSchema = z.strictObject({ label: z.string().trim().min(1).max(80), url: z.url({ protocol: /^https$/ }).max(2048) });
```

- `saveBasketDraftRequestSchema` gains `changeTitle: z.string().trim().min(1).max(120).nullable().optional()`, `keyCharacteristics`, `riskFactors` (arrays max 12), `dataSources` (max 10), `faq`.
- `basketVersionViewSchema` and the public `version` object gain the same fields (`.default([])` / `.default(null)` on responses so older fixtures parse).
- `BASKET_SECTIONS` gains `"faq"` before `"review"` (wizard step and review section comments).
- `validateBasketVersion`: `DISCLOSURE_MISSING` only when `strategyRisks` is blank **and** `riskFactors` is empty. `BasketValidationInput.version` gains `riskFactors`.
- `basketDiffSchema` gains `faq: z.boolean().default(false)`; `diffBasketVersions` compares `canonicalJson(prev.faq)` with `next.faq` (false when `prev` is null). `BasketDiffInput.version` gains `faq`.
- Public allocation gains `deployments` and `history: { day, priceUsd }[]` (≤30, ascending); `publicPriceSchema` gains `change24h: z.string().nullable().default(null)` (signed decimal fraction, e.g. `"-0.0123"`).
- Public `versionHistory[]` gains `title: z.string().nullable().default(null)`.

## 5. States and lifecycle

No new state machine. The new fields follow the version: editable in `draft` / `changes_required`, frozen from submit,
copied by "create new version" from the published version, never edited after publish. The hash (submit and publish)
includes each new field only when non-empty (`changeTitle` when non-null). Publish re-runs submit validation as today.

## 6. API

No new routes; the route-table snapshot does not change.

| Route | Change |
|---|---|
| `PATCH /v1/baskets/:bid/draft` (existing save) | Accepts the new fields; same `edit` flag check, `VERSION_CONFLICT`, rate limit; audit metadata adds `changed` |
| `POST /v1/baskets/:bid/versions` (create new version) | Copies the new fields from the published version |
| `GET /v1/baskets/:bid`, preview, diff | Version view carries the new fields; diff carries `faq` |
| Ops review detail | Same version view and diff (ops sees the FAQ and "FAQ changed") |
| `GET /v1/public/baskets/:slug` | `version` gains the new fields; `allocation[]` gains `deployments`, `history`; `prices[]` gain `change24h`; `versionHistory[]` gain `title` |

Errors keep the existing stable codes (`VALIDATION_FAILED`, `VERSION_CONFLICT`, `FORBIDDEN`, `INVALID_TRANSITION`).

## 7. Web (`apps/web`)

### `/baskets/[slug]`
- **Header:** breadcrumb, `AssetStack` (max 5, `+N`), name, organization link, status badge, `Version N · published <date>`, one-line summary, share button (`navigator.share`, else copy link with a "Link copied" status). Key figures: minimum, 1y net simulated (or since launch / "New"), volatility, review frequency. Notices (status, registry, eligibility) stay under the header.
- **Layout:** main column = tab bar + panels; side column = sticky invest card, then "Your position" when held. Phones: invest card after the header, tabs below.
- **Tab bar:** `role="tablist"`, roving tabindex, ←/→/Home/End; active tab from `searchParams.tab` on the server (default `overview`), switched on the client and written with `history.replaceState`. Inactive panels render with `hidden` so all content stays in the HTML. A `#faq-<id>` hash opens the FAQ tab and that item.
  1. **Overview** — allocation ring + legend; holding cards grid (1 col phone, 2 tablet, 3 desktop): `AssetMark`, name and symbol, chain badges, short address `0x12…ab` with copy (two deployments, then `+N networks`), price and "CoinMarketCap · 2 h ago" (stale pill when stale; "Price unavailable" when none), 24h change (success/danger tone with an arrow and sign, so colour is not the only cue), 30-day sparkline (inline SVG `polyline`, `aria-hidden`, plus "30-day range" text for screen readers), target weight and band. Signed-in: the card links to `/assets/<instrumentId>`; signed-out: not a link. Then **About this strategy** (thesis, objective, methodology, intended investor, horizon, assumptions, limitations), sectors and tags, constraints, fees and minimums (with the platform rate and the "Disclosed — not collected" notes), managers (current and former).
  2. **Performance** — existing `PerformanceChart` plus range chips 1W/1M/6M/1Y/All (filter the series client-side), version markers (a vertical tick per `versionHistory` entry inside the range; hover or focus shows `vN · title`), full-screen in a `Dialog`, metric tiles, net/gross, data table, `PERFORMANCE_LABEL` verbatim.
  3. **Updates** — rebalance disclosures (review, drift threshold, minimum trade) and the line "A new version is a proposal. Nothing changes in your wallet unless you review and sign it." Timeline newest first: title, `vN−1 → vN` (v1: "Basket launched"), published date; expandable (`<details>`): rationale (plain text), `WeightDiff` rows with Added / Removed tags, other changes in words (`DiffSummary`, including "FAQ changed"). Holder: "You applied this version" on their applied version and a **Review update** link to `/portfolio/<position>/rebalance` when a newer one exists.
  4. **Risk** — key characteristics and risk factors as bold title + paragraph; if both are empty, the `strategyRisks` text. Liquidity, conflicts of interest, platform disclosures.
  5. **Resources** — thesis (long), methodology, data sources (`label` + domain, `rel="noopener noreferrer nofollow"`, `target="_blank"`, https only), documents (`FileList`). Empty: "No resources published with this version."
  6. **FAQ** — note "Answers come from the basket's managers. They are not financial advice." and "Last updated <version published date>"; accordion of `<details id="faq-<id>">`; answers keep paragraphs, `https://` tokens become links with the same `rel`. Empty: "No questions yet" + "How Bytesac works" link.
- **Invest card:** amount field (decimal, validated with the same min/increment rules as the invest wizard), chips Minimum / ×2 / ×5, "1y · simulated" figure with tooltip text pointing at the label, fee terms on expand (entry fee text, platform rate, "Network fee is estimated in the preview"), "What happens next: you review a plan and sign each step in your wallet", **Get preview** → `/baskets/<slug>/invest?amount=X`. Blocked: today's `InvestButton` reasons and fixes. The invest page reads `amount` and pre-fills step 1 (re-validated; ignored if invalid).
- **Your position card** (signed-in holders): value, headline state, applied version, and the action for the headline (Review update / Repair / Continue / View) plus Sell, using `@repo/app-core` portfolio actions.

### Manager wizard (`basket-wizard.tsx`)
- **FAQ** section (new, before Review): list of items with question input (counter /200) and answer textarea (counter /2000), add (client `crypto.randomUUID()`), delete, Move up / Move down buttons (keyboard reachable), max 20 with the add button disabled at 20, live accordion preview, guideline box ("Answer factually. No promises of returns. Link documents instead of pasting them. Answers are reviewed by Bytesac with this version.").
- **Risks** section: editable lists for key characteristics and risk factors (title /80, body /1000, max 12 each) beside the existing free text.
- **Thesis** section: data sources list (label, https URL, max 10).
- **Review** section: Change title (optional, /120) above the rationale.
- Read-only when the version is not editable, like files. `BasketView` (preview and ops snapshot) renders the new fields.

## 8. Mobile (`apps/mobile`)

- Sky hero as today plus "1y · simulated".
- A horizontal `ScrollView` of `Chip`s as the segmented tab bar (accessibilityRole `tab`, selected state), same six tabs; route params `?tab=<tab>&faq=<id>` select the tab and expand the item.
- Overview: ring, holding cards in two columns (`AssetMark`, symbol, price, 24h change, `react-native-svg` sparkline, weight), tap → `asset/[id]`; address copy uses `expo-clipboard` only if already installed, else the address is selectable text.
- Performance: existing chart + range chips + version markers; Updates: expandable rows (44 pt) with diff lines; Risk, Resources (sources open with `Linking.openURL` after the https check), FAQ accordion (44 pt rows, same note and empty state).
- "Your position" card for holders; sticky Invest bar unchanged in behaviour.

## 9. Security and product truth

- Every new manager write goes through the existing draft save: session, organization membership, `edit` flag, editable status, `expectedRevision`, rate limit, audit. UI hiding is not enforcement.
- All new text is plain text; no HTML is ever rendered. Links: https only, validated on save and checked again on render; shown with their domain.
- Copy never implies automatic trading, scheduled investing or delegated execution; performance is always "simulated" with `PERFORMANCE_LABEL`; FAQ answers carry the "not financial advice" note; disclosure copy stays placeholder until legal review (OPEN-ITEMS).
- Prices show their source and age; stale and unavailable are labelled.

## 10. Testing

- **Validator:** FAQ 20 items ok / 21 refused, question 4 and 201 chars refused, duplicate ids refused; risk items 12/13; data source `http://` and `javascript:` refused; `DISCLOSURE_MISSING` cleared by one risk factor; diff `faq` true/false; hash of a version with empty new fields equals its pre-migration hash (canonical JSON unchanged).
- **API:** save with the new fields (round trip); `VIEWER` / member without `edit` → `FORBIDDEN`; stale revision → `VERSION_CONFLICT`; save after submit → `INVALID_TRANSITION`; new version copies FAQ, risks, sources (not `changeTitle`, which is per version and starts empty); approved version publishes after the migration; public response has `deployments`, `history` (≤30, ascending), `change24h`, `version.faq`, `versionHistory[].title`; audit metadata lists changed fields.
- **Web (Vitest + Testing Library):** tab keyboard navigation and `?tab=` initial tab; `#faq-<id>` opens the item; FAQ and Resources empty states; risk fallback to free text; invest card chips, invalid amount, blocked state; wizard FAQ add / reorder / delete / limit 20.
- **Mobile (jest-expo):** tab switch, `faq` param expands the item, FAQ empty state.
- **Visual:** mock-API fixtures updated (FAQ, sparklines, 24h change, deployments, change titles, structured risks, sources); `e2e/shoot.mjs` at 390/430/768/1280/1440 in light and dark with no horizontal overflow; mobile web at 390/430.

## 11. Execution shape

Four large tasks (Sonnet implementers, one Opus whole-branch review, one fix wave):
1. Validator, migration, API (save, clone, hash, diff, public read incl. CMC field and snapshot history) and mock-API fixtures.
2. Web basket page (tabs, cards, chart markers, timeline, risk, resources, FAQ, invest card, position card), invest `?amount=` prefill, wizard sections, `BasketView`.
3. Mobile basket screen and components.
4. Docs (BASKET-CREATION, USER-FEATURES, FUND-MANAGER-FEATURES, DESIGN-SYSTEM, MOBILE-UX-INVENTORY, register D-123–D-125, ADR-023, OPEN-ITEMS) and the visual pass.

## 12. Open items

- Max chip from the wallet USDC balance (needs a balance read) — OPEN-ITEMS.
- Benchmark source (D1 none for now) and cover images (D5) — OPEN-ITEMS.
- FAQ and disclosure wording legal review — existing OPEN-ITEMS copy row.
