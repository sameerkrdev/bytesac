# Prompt: basket page flow (reference-led) + per-basket FAQ

> Paste everything below the line into a new Claude Code session at the repository root. Attach the reference video
> (`Cesto _ Nancy Pelosi Tracker _ +21.1% returns.mp4`) if the session can read it; the observed patterns are also
> written out in §2 so the prompt works without it.

---

You are working in the **Bytesac** monorepo (web: Next.js 16 `apps/web`, mobile: Expo SDK 57 `apps/mobile`, API:
Express 5 `apps/api`, shared packages in `packages/*`). Bytesac is a manager-led, multi-chain investment-basket
platform with **self-custody**: assets stay in the investor's wallet and the investor signs every step.

## 0. Load context first (mandatory)

Before planning, read: `AGENTS.md`, `docs/README.md`, `docs/architecture/ARCHITECTURE.md`,
`docs/decisions/DECISION-REGISTER.md` (and ADR-011 baskets, ADR-012 discovery, ADR-013 custody, ADR-015 rebalance,
ADR-019 files), `docs/domains/BASKET-CREATION.md`, `docs/domains/USER-FEATURES.md`,
`docs/domains/FUND-MANAGER-FEATURES.md`, `docs/design/DESIGN-SYSTEM.md`, `docs/design/MOBILE-UX-INVENTORY.md`,
`docs/engineering/CODING-STANDARDS.md`, `docs/OPEN-ITEMS.md`, and the current code for the basket research page:
`apps/web/app/baskets/[slug]/page.tsx`, `apps/web/components/baskets/*` (basket-view, performance-chart,
version-history, basket-files, sections.ts), the manager editor `apps/web/components/baskets/basket-wizard.tsx`,
the mobile screen `apps/mobile/src/app/(app)/basket/[slug].tsx` with `apps/mobile/src/components/basket/*`, and the
schemas in `packages/validator/src/baskets.ts` and `packages/validator/src/performance.ts`.

Follow the working method in `docs/superpowers/HANDOFF.md`: brainstorm (one question at a time, recommended option
first) → spec → plan → implement → review → verify. Ask the user before anything that touches money, permissions,
data migration or public-facing copy. Do not install packages without asking.

## 1. Goal

Rework the **basket page information architecture and flow** on web and mobile so research reads like the best
investment-basket products (the reference is Cesto's basket page), and add a new feature: a **per-basket FAQ written
by the basket's managers**.

**Copy the structure and the way data is shown. Do not copy the theme.** Keep Bytesac's design system exactly as it
is: light/dark tokens, Geist type, navy ink with the single blue accent, sky/glass only on bookends, calm cards with
hairlines, the existing components and motion rules (`docs/design/DESIGN-SYSTEM.md`). No neon greens, no dark-only
look, no meme imagery, no points badges.

## 2. What the reference does (observed) and how Bytesac adapts it

| # | Reference pattern | Adopt in Bytesac as | Do NOT adopt |
|---|---|---|---|
| 1 | Breadcrumb `Baskets / <name>`; header with a cover image, name, a short one-line strategy, a stack of asset logos with `+N`, a share button | Breadcrumb, header with the basket's mark/cover (optional manager-uploaded cover; fall back to the asset stack), name, organization, status badge, version, one-line summary, asset stack `+N`, share/copy-link | Sticker/points badges ("3x Pts") |
| 2 | Five tabs under the header: **About · Historical · Rebalances · Risk · Resources** | Tabs: **Overview · Performance · Updates · Risk · Resources · FAQ** (each tab deep-linkable `?tab=` / `#`; keyboard and screen-reader accessible; mobile = scrollable segmented tabs) | — |
| 3 | About: allocation **donut + two-column legend** (symbol + %), then a **grid of holding cards**: logo, symbol, name, token address with copy, price, 24h change (green/red), a **mini sparkline**, "ALLOCATION 17%" | Overview: allocation ring + legend (existing `AllocationRing`), then holding cards: logo (`AssetMark`), name and symbol, chain badges per deployment, contract address with copy (short form), current price, **24h change** and a **30-day sparkline from `instrument_price_snapshots`** (daily data we already store), **target weight** and weight band. Cards open the asset page. Below: "About this strategy" (objective, methodology, intended investor, horizon) | Implying live prices: label the price source and freshness ("CoinMarketCap · updated 2 h ago"); stale prices marked stale |
| 4 | Historical: "Backtested Performance" line chart with **version markers on the time axis** (Launch, v2, v4…), dots where trades happened, range chips 1W/1M/6M/1Y/3Y, **benchmark overlay** (S&P 500), expand to full screen, a disclaimer line | Performance: the existing simulated chart, plus **version markers** (Launch, v2, v3… from `versionHistory`, tap/hover shows the change title), range chips (1W, 1M, 6M, 1Y, All), full-screen expand, net vs gross, metric tiles. Keep the mandatory label `PERFORMANCE_LABEL` verbatim ("Simulated model performance — not actual investor results…") | A benchmark line **unless** the user approves a benchmark source (decision D1). Never call it "backtested" or "returns" without "simulated" |
| 5 | Rebalances: "Every allocation change published for this basket, newest first." A timeline of cards: **title**, `v7 → v8`, date, expand to see **bullet rationale**, a short paragraph, **weight changes per asset `6% → 0%`** (red/green), "N sources", and the first entry "Basket went live" | Updates: the version timeline newest first. Each entry: change title, `vN → vM`, published date, expandable: rationale, per-asset weight diff rows (old → new, coloured up/down, added/removed tags), constraint/fee/rebalance-rule changes in words, linked documents/sources, and "Basket launched" as the last entry. If the viewer holds the basket, mark the version they applied and show **Review update** for a newer one | Any wording that implies investors were moved automatically. Bytesac never trades without the holder's consent (ADR-015) |
| 6 | Risk: **Key characteristics** and **Risk factors**, each a bold term followed by a one-paragraph explanation | Risk: two structured lists (characteristics, risk factors) of `{ title, body }`, plus liquidity notes, conflicts of interest and platform disclosures. Fall back to the existing free-text `strategyRisks` for older versions | — |
| 7 | Resources: **Thesis** (long text) and **Data sources** (labelled links) | Resources: thesis, methodology, **data sources** (labelled `https` links set by the manager), and the version's **documents** (existing basket files) | Unvetted external links: https only, shown with the domain, `rel="noopener noreferrer nofollow"` |
| 8 | Sticky right **Invest panel**: wallet balance, amount input with **Half / Max**, "1 Year Return +21.14%", fee, auto-rebalance toggle, a status note, primary CTA | Sticky invest panel (web) / sticky bottom bar (mobile): amount with quick chips (minimum, ×2, ×5 and Max when the wallet USDC balance is known), **"1y · simulated"** figure, the full fee breakdown on expand (`feeLines`), "what happens next" note (you will review a plan and sign each step), and **Get preview**. Disabled state with the server's reasons and fixes (existing `InvestBlockers`) | **Auto-rebalance toggle** (contradicts per-version consent), "Market closed, we'll invest when it opens / schedule invest" (no scheduled or delegated execution exists), an unlabelled "1 Year Return" |
| 9 | Below the tabs: **Positions / Rebalance** with **Available / History** sub-tabs and an empty state "No open position" | "Your position in this basket": if the viewer holds it, a compact summary (value, headline state, applied version, Review update / Repair / Sell); otherwise an empty state with the invest CTA. Signed-out visitors see nothing personal | — |

## 3. New feature: per-basket FAQ (set by the manager)

### Product rules

- Managers (members with basket edit permission, `myPermissions`) write question-and-answer pairs for a basket so
  investors get answers to recurring questions ("How often is this reviewed?", "Why no Bitcoin?").
- Shown in a **FAQ** tab on the basket page (web and mobile) as an accordion, each item deep-linkable
  (`#faq-<id>`), with "Last updated <date>".
- FAQ answers are **not advice and not promises**: no return guarantees, no statements that override disclosures.
  Show a short line: "Answers come from the basket's managers. They are not financial advice."
- Platform-wide questions (how custody, fees and updates work) stay in the existing help content; optionally link to
  it under the basket FAQ ("How Bytesac works").

### Decisions to ask the user (do not assume)

- **D1 – Benchmark on the performance chart:** none (recommended, no new data source) / a crypto benchmark computed
  from our own snapshots (for example BTC or an equal-weight index) / an external index (needs a provider and terms).
- **D2 – FAQ lifecycle:** part of the **basket version** (recommended: reviewed by ops like the rest of the
  research, frozen on submit, carried into the next draft, included in the content hash and diff) / editable live on
  the basket outside versions (faster, but unreviewed public content).
- **D3 – Change titles for the Updates timeline:** a new optional manager field per version ("Change title", 120
  chars; recommended) / derive the first sentence of the rationale.
- **D4 – Structured risk lists and data sources:** new version fields (recommended) / keep free text.
- **D5 – Cover image for the header:** manager-uploaded (reuse the logo/file upload pipeline and its checks) / asset
  stack only (recommended for now).

### Data model (assuming D2 = versioned; adjust if the user decides otherwise)

- Table `basket_version_faqs` (or a JSONB column on `basket_versions` if the spec prefers): `id`, `version_id`,
  `position`, `question` (5–200 chars), `answer` (1–2,000 chars, plain text with paragraphs and `https` links only;
  no HTML), `created_at`. At most **20** items per version. Insert-only for the runtime role like other version
  content; a new draft copies the previous version's FAQ.
- Zod schemas in `@repo/validator` (`basketFaqItemSchema`, list limits), included in the version content hash and in
  the diff (`faqChanged: boolean`, or added/removed/edited counts).
- Migration: additive, forward-only; existing versions have an empty FAQ.

### API

- Manager: read and write the FAQ on the open draft through the existing basket draft endpoints (or
  `PUT /v1/organizations/:orgId/baskets/:basketId/draft/faq`), permission-checked server-side, rate-limited,
  audited (`basket.faq.updated`).
- Ops review: the review detail includes the FAQ and its diff against the published version.
- Public: `GET /v1/public/baskets/:slug` returns `faq: { id, question, answer }[]` for the published version.
- Errors use stable codes from `@repo/validator`.

### Manager UI

- New "FAQ" step in the basket wizard (`basket-wizard.tsx`, step-form pattern): add, edit, delete, reorder (drag and
  keyboard), character counters, live preview of the accordion, and a short guideline box (no promises of returns,
  keep answers factual, link documents instead of pasting them).
- Read-only after submit (frozen with the version), like files.

### Investor UI

- Web: FAQ tab with accordion, search-in-page optional, empty state "No questions yet" (tab hidden when empty is also
  acceptable; pick one and be consistent).
- Mobile: FAQ section in the basket screen tabs, accordion rows (44 pt targets), deep links from notifications open
  the item.

## 4. Mobile mapping (`apps/mobile`)

Same information architecture: sky hero (existing), scrollable segmented tabs (Overview, Performance, Updates, Risk,
Resources, FAQ), holdings as two-column cards or a horizontal rail with sparklines, the performance chart with version
markers and scrubbing (existing), the updates timeline with expandable rows, the sticky Invest bar (existing), and the
"Your position" block. Reuse the existing UI kit (`Card`, `Sheet`, `AllocationRing`, `AssetMark`, `StatusBadge`,
`Chip`).

## 5. Non-negotiable product truths

- Strategy, the investor's allocation and verified holdings are never conflated.
- A manager's new version is never consent: updates are reviewed and signed by the holder; skipping never trades.
- Performance is a simulated model, always labelled with `PERFORMANCE_LABEL`; no invented numbers, no benchmark
  without an approved source.
- Fees are listed before signing; nothing is charged on the basket page.
- No new security claims; legal and disclosure copy stays marked as placeholder until reviewed.
- Server-side authorization for every manager write; UI hiding is not enforcement.

## 6. Data you may need to add (call these out in the plan)

| Need | Source today | Gap |
|---|---|---|
| 24h change and 30-day sparkline per holding | `instrument_price_snapshots` (daily) | A public endpoint or a field on the basket response with the last 30 daily closes per instrument |
| Contract address per holding | instrument deployments | Expose the deployment address and chain on the public allocation |
| Version markers on the chart | `versionHistory` (number, date) | none |
| Change titles | `rationale` only | D3 |
| Structured risks and data sources | free text fields | D4 |
| Wallet USDC balance for "Max" | not in the basket response | Read on the client from the connected wallet, or omit Max |
| FAQ | — | §3 |

## 7. Deliverables

1. A spec in `docs/superpowers/specs/<date>-basket-page-flow-faq-design.md` with the decisions D1–D5 recorded, the
   tab structure, every component, empty and error states, and the mobile mapping.
2. A plan, then the implementation: validator schemas, migration, API (manager, review, public), web basket page and
   wizard step, mobile basket screen, mock-API fixtures (`apps/web/e2e/mock-api`) updated with FAQ, sparklines and
   change titles.
3. Tests: validator limits; API permission, validation, audit, freeze-on-submit, carry-forward and diff; web
   rendering (tabs, accordion, deep link, empty states, invest panel states); mobile equivalents; Playwright visual
   pass at 390/430/768/1280/1440 in light and dark with no horizontal overflow.
4. Docs: `BASKET-CREATION.md` (FAQ rules and limits), `USER-FEATURES.md`, `DESIGN-SYSTEM.md` (new patterns:
   holding card with sparkline, timeline entry, tab bar), `MOBILE-UX-INVENTORY.md`, a decision-register line and an
   ADR for the FAQ lifecycle, `OPEN-ITEMS.md` for anything deferred.

## 8. Acceptance criteria

- [ ] Basket page uses the six-tab structure on web and mobile; each tab is deep-linkable and accessible.
- [ ] Holding cards show logo, name, symbol, chains, address copy, price with source and freshness, 24h change,
      30-day sparkline and target weight; they open the asset page.
- [ ] The performance chart shows version markers and keeps the simulated label verbatim; no benchmark unless D1
      approved one.
- [ ] The Updates timeline shows every version newest first with title, `vN → vM`, date, rationale, weight diffs and
      sources; the holder sees their applied version and Review update when a newer one exists.
- [ ] Risk and Resources render the structured content (or fall back to the free text).
- [ ] The invest panel has quick amounts, the labelled simulated figure, the fee breakdown and the blockers; no
      auto-rebalance and no scheduled invest.
- [ ] Managers can create, edit, reorder and delete up to 20 FAQ items on a draft; the FAQ is reviewed, frozen and
      carried forward as decided in D2; investors see it in the FAQ tab.
- [ ] All lint, typecheck and test suites pass; the visual pass is clean in both themes.
