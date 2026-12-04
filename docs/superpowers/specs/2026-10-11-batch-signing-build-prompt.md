# Build prompt: one approval per chain for invest, rebalance, drift fix, sell and repair

> **How to use this file.** It is a complete brief for an engineer or coding agent. Paste it as the task, or point the agent at this path. It records the product owner's decisions of 2026-10-11, the research behind them, the target design for every money-moving flow, the popup counts, the fallbacks, failure recovery, and the order of work.
>
> **Status:** decisions in §2 marked **DECIDED** come from the product owner and override the ADRs they name. Items marked **DEFAULT** were recommended in research and not explicitly confirmed. Build them as written, but list them in the implementation plan for sign-off before merging.

---

## 0. Before you start (mandatory)

1. Follow `AGENTS.md`. Read `docs/README.md`, `docs/architecture/ARCHITECTURE.md`, `docs/decisions/DECISION-REGISTER.md`, ADR-013, ADR-014, ADR-015, ADR-016, ADR-017, ADR-021, `docs/domains/INVESTMENT-REBALANCING-DRIFT-FIX.md`, `docs/engineering/CODING-STANDARDS.md`, `docs/superpowers/HANDOFF.md`, `docs/OPEN-ITEMS.md`.
2. Read the code you will change. Start with:
   - API: `apps/api/src/modules/operations/` (`plan.service.ts`, `quote.service.ts`, `submit.service.ts`, `gas.service.ts`, `operations.service.ts`, routes and controllers), `apps/api/src/modules/rebalance/rebalance.service.ts`, `apps/api/src/modules/portfolio/` (`reconciliation.service.ts`, `tracking.service.ts`, `valuation.service.ts`, positions and portfolio routes), `apps/api/src/modules/fees/fees.service.ts`, `apps/api/src/providers/routes/lifi.ts`, `apps/api/src/providers/solana-tx.ts`, `apps/api/src/providers/evm-rpc.ts`, `apps/api/src/providers/bitcoin.ts`.
   - DB: `packages/db/src/schema/execution.ts`, `enums.ts`, `fees.ts`.
   - Shared: `packages/validator` (request/response schemas), `packages/app-core`, `packages/api-client`.
   - Web: `apps/web/lib/wallet/use-leg-signer.ts`, `apps/web/lib/wallet/use-wallet-for-chain*`, `apps/web/components/invest/*` (`invest-flow.tsx`, `invest-wizard.tsx`, `leg-progress.tsx`), `apps/web/components/portfolio/rebalance-review.tsx`, `repair-panel.tsx`, `apps/web/app/(app)/portfolio/**`, `apps/web/app/baskets/[slug]/invest`.
   - Tests: `apps/api/test/**`, `apps/web/test/*` (`use-leg-signer.test.tsx`, `leg-progress.test.tsx`, `invest-wizard.test.tsx`, `rebalance-review.test.tsx`, `repair-panel.test.tsx`).
3. Before coding, write the implementation plan: files to change, assumptions, migrations, tests, and every **DEFAULT** item from §2 that needs sign-off.
4. **Scope: website only.** Mobile (`apps/mobile`) is out of scope. Do not break it: the API must keep serving the existing per-leg endpoints until mobile moves over.
5. Never sign or broadcast real transactions outside the agreed mainnet wallet test (§13). Never retry a transaction whose outcome is unknown.

---

## 1. Goal

Reduce wallet popups to **about one approval per source chain per operation**, without weakening custody:
- Assets always stay in the user's own wallets.
- The user signs every value-moving transaction.
- There are no session keys, standing permissions, vaults, Solana smart wallets, EIP-7702 upgrades or unlimited approvals.

Today every leg is its own quote → popup → submit → wait-until-settled step, so a 50-asset first investment is 51 popups and can take many minutes. The target is in §11.

---

## 2. Decisions

| # | Decision | Status | Supersedes or amends |
|---|---|---|---|
| B-01 | **Non-custodial is the only fixed rule**, together with fewer popups. Only the user holds assets (their own addresses on each chain). No smart-wallet program accounts, vaults, session keys, ERC-7715 permissions, SPL or ERC-20 delegates to Bytesac, or 7702 delegation. | DECIDED | ADR-013 stays |
| B-02 | **Website only** for this work. | DECIDED | – |
| B-03 | **The user pays Solana gas in a first investment.** No `svmSponsor`, no platform fee payer, no SOL top-up. | DECIDED | D-068 (Solana co-sign), D-072, D-067 (gas part) for invest |
| B-04 | **The user pays Solana gas in every other flow too** (rebalance, drift fix, sell, repair, recovery). The platform Solana fee payer is retired once all flows have moved. | DEFAULT (follows from B-03 and B-06: "gas drop for EVM sells only") | D-068, D-072, D-108 (Solana part) |
| B-05 | **Not enough SOL means an error, never a top-up.** Estimate at plan time and show the error before the review screen. Recheck at group quote with the exact quotes. Error `409 SOL_REQUIRED` with `requiredLamports`, `balanceLamports`, `shortfallLamports`. If SOL runs out mid-batch, that transaction is refused before execution and the stop/continue rules apply. | DECIDED | D-094 (becomes an explicit pre-check) |
| B-06 | **Keep the platform gas drop for EVM sells only.** The user never needs ETH, BNB or POL. One drop per **chain signing group** (not per leg), sent only after the operation's fee transaction has settled. | DECIDED | D-068 (EVM part kept, per group) |
| B-07 | **No LI.FI integrator fee.** Fees stay our own server-built Solana USDC transfer transaction (D-089), never edited into LI.FI transactions. | DECIDED | – |
| B-08 | **Signing groups replace "legs are strictly sequential."** Legs of the same source chain whose inputs exist at quote time are quoted together, approved with one wallet call, then sent in our order. | DECIDED (core of the work) | ADR-014 §2 sequencing, `quote.service.ts:44` gate |
| B-09 | **Solana method order:** (1) sign-only batch (`solana:signTransaction` with several inputs / `signAllTransactions` / WalletConnect `solana_signAllTransactions`); (2) sign-and-send batch (`solana:signAndSendTransaction` with several inputs / `signAndSendAllTransactions`); (3) one transaction at a time. Detected at runtime per wallet, never by wallet name. | DECIDED | – |
| B-10 | **The fee transaction is always sent first** (as today), so platform gas and manager fees are paid before anything else. Sign-only: the fee is the first transaction in the batch and the server sends it first. Sign-and-send-only wallets: the fee gets **its own approval first**, then the batch. | DECIDED | D-089 placement |
| B-11 | **EVM: `wallet_sendCalls` (EIP-5792) per chain, `atomicRequired: false`**, falling back to today's approve-then-send. Ethereum, Base, BNB, Arbitrum and Polygon are always separate approvals. No 7702 upgrade is requested. | DEFAULT | ADR-014 §3 EVM |
| B-12 | **Rebalance uses direct routes** (sell asset → buy asset in one LI.FI route, same-chain or cross-chain), **with the USDC-on-Solana hub only as fallback**. The hub is used when a pair has no route, when one BTC PSBT would have to fund several buys, or for dust. | DEFAULT (recommended; ADR-015 listed this as a deferred alternative) | D-076 |
| B-13 | **Fee per signing group.** Each fee transaction covers only the legs of its own group (or chunk). A group never sent is never charged. The first group of an operation carries the operation-level network fee (EVM gas drops). | DEFAULT | D-090 (fees charged once, up front, no refund) |
| B-14 | **Stop after the first definitive failure in a sign-only group.** Unsent legs go back to `PLANNED`, their signed bytes are deleted, and they are offered through Continue. | DEFAULT | – |
| B-15 | **Continue does not charge a new fee** for legs whose fee was already paid (their group's fee). It re-quotes at current prices and lets the user change slippage. It never reuses old signed bytes. | DECIDED (fee part DEFAULT under B-13) | D-082 ("Continue … a new network fee") |
| B-16 | **An unfinished operation stays open** (`IN_PROGRESS`, needs action) until Continue or Stop, and is auto-stopped after 7 days with a notification (as D-109 does for recovery). | DEFAULT | ADR-014 §2 (PARTIAL terminal on stop) |
| B-17 | **No Solana fee money from proceeds for EVM- or BTC-only sells.** If free USDC on Solana doesn't cover the fee, the plan is refused with `409 USDC_REQUIRED` ("Add at least $X USDC on Solana…"). Solana-only sells may pay the fee from proceeds, sent after the sells in the same sign-only batch. | DEFAULT (keeps D-071/D-079 intent) | D-079 |
| B-19 | **Guided shortfall choice.** The repair panel shows the three outcomes side by side with live figures before the user picks: **Buy back** (cost in USDC, basket back to its previous value, 1 approval), **Sync + Fix drift** (no new money, basket at the reduced value on target weights, 0 + n approvals), **Sync + Keep custom** (no new money, basket at the reduced value on its current weights, 0 approvals). | DEFAULT | UI only (ADR-015 §5 rules unchanged) |
| B-20 | **Sync never trades.** After a Sync the server recomputes allocation and drift for the affected positions **in the same request** and returns them. When a position is now drifted, the UI immediately offers **Fix drift** (with its approval count) or **Keep custom**. Nothing is bought or sold until the user chooses Fix drift and signs. | DEFAULT (the "never trades" part is existing behaviour, ADR-013 / D-080) | D-081 (drift no longer waits for the next reconciliation after a Sync) |
| B-18 | **Durable nonces, transaction merging, multichain signatures, smart accounts, paymasters, the LI.FI integrator fee and mobile are out of scope.** | DECIDED | – |
| — | Unchanged: D-070 (unknown never resent), D-073 price guard (pilot waiver still on), D-074 PSBT limits, D-075 ledger from chain evidence, D-077 trade thresholds, D-078 basket cash, D-080 repair/sync, D-081 states and drift, D-096 recovery leg, D-110 auto-close, D-119/D-120/D-121 wallet coverage and per-chain addresses. | – | – |

When you finish, update `DECISION-REGISTER.md` (new rows B-01..B-20 as D-122 onwards, and rewrite the superseded rows in place) and amend ADR-014, ADR-015 and ADR-016. Alternatively, write one new ADR-023 "Signing groups and user-paid Solana gas" and link it from those three.

---

## 3. Research you can rely on (and its limits)

### 3.1 Solana signing methods

| Method | What it does | Fits our flow? |
|---|---|---|
| `solana:signTransaction` (Wallet Standard; takes one **or several** inputs) / legacy `signTransaction`, `signAllTransactions` | Signs and returns bytes; does **not** send | ✅ Preferred. The server checks and sends in our order. |
| `solana:signAndSendTransaction` (several inputs) / `signAndSendAllTransactions` | Signs and broadcasts itself, returns signatures | ✅ Fallback. With the user paying gas nobody co-signs after the user, so it is usable. We lose ordering and stop-after-failure. |
| WalletConnect `solana_signAllTransactions` | Sign-only batch, only if the session lists it | ✅ (web WalletConnect sessions) |
| WalletConnect batch send | **Doesn't exist** (only single `solana_signAndSendTransaction`) | ❌ |

**Wallet support from vendor docs** (browser extensions; "?" = undocumented, so detect at runtime):

| Wallet | Sign one | Sign-only batch | Sign-and-send one | Sign-and-send batch |
|---|---|---|---|---|
| Phantom | ✅ (legacy) | ✅ `signAllTransactions` (legacy, "may be removed"); Wallet Standard multi-input expected | ✅ | ✅ `signAndSendAllTransactions` (recommended) |
| MetaMask (Solana) | ? | ? (not documented) | ✅ | ✅ several inputs to `signAndSendTransaction` |
| Solflare | ✅ | ✅ | ✅ | ? |
| Coinbase Wallet | ✅ | ✅ | ✅ | ? |
| Bitget | ✅ | ✅ | ✅ | ? |
| Brave | ✅ (deprecated) | ✅ (deprecated) | ✅ | ❌ |
| OneKey | ✅ | ✅ | ✅ | ? |
| WalletConnect wallets | ✅ | ✅ if listed | ✅ | ❌ |
| Backpack, OKX, Trust extension, Magic Eden, Exodus | ? | ? | ? | ? |

Even when a wallet declares a feature, how it handles several transactions is wallet-specific: one popup, a stepper of N screens, or a rejection. **Only the wallet test (§13) settles this.** AppKit 1.8.24 (web) already wraps `signAllTransactions` for its Wallet Standard, WalletConnect, Auth and Coinbase providers (read in `node_modules`).

### 3.2 Solana limits
- 1,232 bytes per transaction (the v1 format at 4,096 bytes isn't relied on), 64 accounts, 1.4M CU.
- **The blockhash lives about 60–90 s.** Everything signed together must be sent inside that window. LI.FI builds each transaction with its own recent blockhash, so **a group must be quoted right before the popup**, and large groups are chunked.
- One LI.FI swap is about 800–1,200 bytes and 20–40 accounts, so **two swaps don't fit in one transaction. Don't merge LI.FI routes.** Combining several simple transfers in one transaction is fine; the fee transaction already does that (D-089).
- Rent: 0.00203928 SOL per new token account. This is the main SOL cost. It is a deposit the user owns and can reclaim by closing the account.
- Phantom adds priority fees only to transactions without signatures and without ComputeBudget. LI.FI transactions already contain ComputeBudget.

### 3.3 EVM
- EIP-5792: `wallet_getCapabilities(address, [chainIds])` returns `atomic.status` `supported` / `ready` per chain, and omits chains where the wallet won't batch. `wallet_sendCalls` takes `version: "2.0.0"`, `chainId`, `from`, `calls[]`, `atomicRequired`. Status comes from `wallet_getCallsStatus`.
- MetaMask errors: 5700 missing capability, **5710 chain not supported**, 5720 duplicate id, **5740 batch too large**, **5750 upgrade rejected**, 4001 user rejected.
- With `atomicRequired: false`, MetaMask doesn't need the 7702 upgrade. Never request atomic.
- Listed EIP-5792 wallets (eip5792.xyz): MetaMask, Coinbase Smart Wallet / Base Account, Safe, Ambire, TokenPocket, Reown embedded, thirdweb, Openfort, Abstract. **Unknown:** Rabby, Phantom EVM, Trust, OKX, Rainbow, Zerion. Detect at runtime.
- `wallet_sendCalls` takes **one chainId**, so one approval per EVM chain is the floor. Wallets only let an account upgrade to their own contract, so a "one signature for all EVM chains" design isn't possible with external wallets. Rejected.

### 3.4 Bitcoin
- One PSBT per LI.FI quote. Each has its own deposit output, OP_RETURN memo and change output (D-074). PSBTs can't be merged.
- Two quoted PSBTs may spend the same UTXOs, so **at most one BTC PSBT per operation.**
- The AppKit Bitcoin adapter exposes only single `signPSBT`. Bitcoin approvals are therefore always 1 per BTC sell, and a basket holds at most one native BTC deployment.

### 3.5 LI.FI
- `/v1/quote` returns one transaction per quote. There is no public endpoint that merges different routes.
- Status is tracked by source `txHash`. Keep **one LI.FI route per on-chain transaction**, which a non-atomic `wallet_sendCalls` batch preserves.
- Direct token→token routes exist on the same chain and across chains, including ERC-20 → Solana token, Solana token → BTC, and BTC → token. Route availability per pair must be quoted; a missing route falls back to the hub.
- Solana quotes **without** `svmSponsor` make the user's wallet the fee payer. This removes the "unsponsorable tool" exclusion (Titan, OKX, DFlow become usable).
- LI.FI already refuses wallets with no SOL (code 1002, mapped at `providers/routes/lifi.ts:61`).

---

## 4. Core concepts to implement

### 4.1 Wallet capability tiers (detected per wallet, per chain, at plan confirm)

| Tier | Solana | Detection |
|---|---|---|
| `S_SIGN_BATCH` | Sign-only batch | Wallet Standard `solana:signTransaction` accepting several inputs, provider `signAllTransactions`, or a WalletConnect session listing `solana_signAllTransactions`. Try it, and on refusal downgrade for the session. |
| `S_SEND_BATCH` | Sign-and-send batch only | `solana:signAndSendTransaction` accepting several inputs / `signAndSendAllTransactions` |
| `S_SINGLE` | One at a time | Anything else |

| Tier | EVM (per chain) | Detection |
|---|---|---|
| `E_BATCH` | `wallet_sendCalls` with `atomicRequired: false` | `wallet_getCapabilities` lists the chain, or the call succeeds. 5710 → `E_SINGLE` for that chain. 5740 → halve the batch. |
| `E_SINGLE` | Approve, then send, per leg (today) | Otherwise |

Bitcoin is always one PSBT.

The client sends the detected tier with the group quote request. The server uses it only to shape the group (chunk size, fee placement); it never trusts it for safety. **Log the wallet name and tier per chain at confirm** (no addresses) to learn the real wallet mix.

### 4.2 Signing group
A **signing group** = the legs of **one source chain** in **one phase** of an operation, approved with one wallet call.
- Contents: kind (`solana` / `evm:<chainId>` / `bitcoin`), legs in send order, tier, chunk index, status, `quotedAt`, `expiresAt` = quote time + 60 s (and never past the earliest blockhash expiry), idempotency key, and the group fee row(s).
- A group is created at **group quote**, never at plan time, and is immutable once quoted. A re-quote creates a new group; the old one becomes `EXPIRED`.
- **Chunking:** a Solana group holds at most `K` transactions (`K = 8` default, a server constant per tier, raised after the wallet test). Chunk *n+1* is quoted only after chunk *n* has been fully sent.
- **Claims stay per leg** (D-071): `PLANNED → SUBMITTING` just before each send (sign-only), or for all legs just before opening the wallet (sign-and-send, "claim before sign"). A group is never claimed as a unit.

### 4.3 Dependency phases
- **Phase A (independent now):** fee, invest buys, direct-route rebalance legs, sells from any chain, repair buy.
- **Phase B (depends on proceeds):** hub buys only (fallback). Quoted after the hub sells they depend on have settled and the actual cash is known (D-076 sizing, `buy_scale`, unchanged).
- **Order across chains:** Solana group first (it carries the fee). Then the EVM and BTC groups, which can be shown back-to-back (the EVM gas drop needs the fee settled). Then any Phase B Solana group.

### 4.4 SOL requirement (B-05)
```
required = Σ over Solana txs in the operation:
             5,000 lamports × signatures
           + CU_limit × CU_price / 1e6          (from the built tx; LI.FI includes ComputeBudget)
         + 2,039,280 lamports × new token accounts the txs create for the user
           (check each destination ATA with getMultipleAccounts; idempotent creation of an existing ATA costs 0)
         + transient wSOL rent if a route wraps SOL (2,039,280, returned in the same tx but needed up front)
         + rent for fee-recipient ATAs that don't exist yet (should be 0: ops pre-create treasury ATAs; a payout ATA is checked)
         + 890,880 lamports kept as the account's minimum balance
required_with_buffer = required × 1.3
```
- **Plan time:** estimate with LI.FI `estimate` gas and fee costs plus the ATA checks. If the balance is short, return `409 SOL_REQUIRED` before the review.
- **Group quote:** recompute from the exact built transactions and recheck. Same error with the exact shortfall.
- **Mid-batch:** a transaction refused for lack of SOL fails preflight, so nothing executes. Apply §4.6.

Message: *"You need about {required} SOL in your Solana wallet for network fees. You have {balance} SOL. Add at least {shortfall} SOL to continue."*

### 4.5 Fees (B-07, B-10, B-13, B-17)
- **Composition per group:** manager fee share + platform fee share + (first group only) **network fee = EVM gas drops for the whole operation × 1.2** (D-067, now EVM-only). There is no Solana gas component anymore, because the user pays Solana gas directly.
- One server-built Solana transaction per group (D-089 builder in `quote.service.ts`): ComputeBudget, then for each charged fee an idempotent recipient ATA creation (**payer = the user**, normally a no-op) and `TransferChecked`. The user is fee payer.
- A group whose fee sum is 0 (all waived or dust) has no fee transaction.
- **Split:** for invest and rebalance, each group's fee share is in proportion to its deployable amount (or sold value). The last group takes the rounding remainder. Fee rows record `groupId`. Per D-086 fees are computed on the planned amount; per B-13 only the groups actually sent are charged.
- **Placement:**
  - `S_SIGN_BATCH`: the fee is transaction #1 of its Solana group. The server sends it, waits for **`confirmed`**, then sends the rest. If the fee fails, nothing else in the group is sent.
  - `S_SEND_BATCH`: the fee transaction is its **own approval** (single sign-and-send), confirmed before the batch popup opens. That's +1 approval for these wallets.
  - `S_SINGLE`: the fee is sent first, as today.
  - Solana-only sells with too little free USDC: the fee is sent **after** the sells. Sign-only: same batch, the server sends the sells, waits for `confirmed`, then sends the fee. Otherwise its own approval.
  - EVM- or BTC-only sells with too little free USDC: `409 USDC_REQUIRED` (B-17). The EVM gas drop still waits for the settled fee (B-06).
- Manager fee rules (D-086) are unchanged: no manager fee on drift fixes, repairs, syncs or sells. Waivers (D-091) are unchanged.

### 4.6 Sending, failure and stop rules
- **Sign-only (server sends):**
  1. Verify every signed transaction (§9.3).
  2. Claim and send the fee, then wait for `confirmed`.
  3. Claim and send each leg in order (sequential sends; they can be fired back-to-back, no need to wait for confirmation between asset legs).
  4. **After the first definitive failure** (preflight refusal, blockhash expired without landing, simulation error), stop. Every unsent leg goes back to `PLANNED`, with its signed bytes and quote fields cleared.
  5. A send whose outcome is unknown → `SUBMITTED` and tracked. Never resend (D-070).
- **Sign-and-send (wallet sends):** claim every leg of the group before opening the wallet.
  - Wallet returns signatures: mark `SUBMITTED` and track each.
  - Wallet rejects before signing (4001): release all claims back to `PLANNED`.
  - Ambiguous error: keep the legs claimed. Look up the user's recent signatures (`getSignaturesForAddress`, since the claim time) and match the landed transactions to the prepared messages. After the blockhash expires, anything not found is `FAILED` (definitive).
  - Several legs can fail independently, so there is no stop rule.
- **EVM `E_BATCH`:** gas drop confirmed → `wallet_sendCalls` → poll `wallet_getCallsStatus` → per call receipt → verify each hash (`from`, `to`, data hash, value) against its quote → `SUBMITTED` per leg.
  - If the wallet stops after a reverted call, the remaining legs are `FAILED` (not sent) and are offered through Continue.
  - A landed approve whose swap failed leaves an exact-amount allowance. Continue reuses it, and the UI offers "revoke approval" (1 approval).
- **Bitcoin:** unchanged (D-074): `signPSBT`, exact inputs and outputs, claim, finalize, broadcast.

### 4.7 Continue, stop, auto-stop (B-14..B-16)
An operation with legs `FAILED`, or legs back to `PLANNED` after a stop, stays `IN_PROGRESS` with the flag `needsAction = true`. The UI offers:
- **Continue:** a new group quote for the remaining legs at current prices (fresh `minOut`, D-073 guard, user may change slippage within 0–300 bps). Their fee is already paid, so no new fee transaction for them. Unsent groups are charged their own fee when sent.
- **Skip asset and continue:** mark that leg `FAILED` with reason `SKIPPED_BY_USER`. For invest its USDC stays free; for rebalance it stays as the old asset or basket cash.
- **Stop here:** the operation becomes `PARTIAL` (or `FAILED` when nothing but fees settled), and unsent legs become `CANCELLED`.
- **Auto-stop after 7 days** with a notification (dedupe per operation). This reuses the D-109 job pattern.
- **Rebalance and drift fix Continue re-plans from current reconciled holdings** to the same target version. The planner reruns on what is actually held, because prices and partial results changed the gaps. Implement it as a **continuation operation** (`continuationOf = <op id>`) with fee rows waived (reason `continuation`) for amounts already charged. The append-only history stays intact.
- Before any Continue, recheck the balances: USDC/cash, SOL (B-05) and tokens to sell. If the user spent them meanwhile, offer "invest what's available" (invest) or a re-plan (rebalance), or Stop.

---

## 5. Flow A: First investment (and top-up investments)

### 5.1 Steps
1. **Plan** (`POST /v1/operations/invest`, unchanged inputs):
   - Compute fees (ADR-016) and deployable `D` split by weight.
   - Estimate legs with LI.FI `estimate`.
   - **Run the SOL pre-check (§4.4).**
   - Check that USDC ≥ amount and that a linked destination address exists for every destination chain (D-120). A missing BTC or EVM address returns `409 ADDRESS_REQUIRED` naming the chain.
   - Store the plan: legs with `phase = A`, no quotes.
2. **Review screen:** every asset (chain, amount in, estimated out, minimum received at the chosen slippage, route summary), fees (manager, platform, network = 0 for invest), the SOL estimate, the approval count ("1 wallet approval", or "N approvals" when chunked or sign-and-send), and the wallet tier.
3. **Group quote** (`POST /v1/operations/:id/groups`, body `{ chain: "solana", tier, legIds?: [...] }`; omit `legIds` for "next chunk"):
   - The server picks the next ≤ K PLANNED legs in order (fee first when present and unpaid).
   - **Quotes them in parallel.** Use LI.FI with the user as fee payer: no `svmSponsor`, and the deny lists (ADR-017) still apply.
   - **Validates each built transaction** (§9.3), stores message hashes and prepared bytes, and runs the D-073 guard (pilot waiver stays).
   - Rechecks the SOL requirement against the exact transactions.
   - Returns `{ groupId, expiresAt, transactions: [{ legId, serializedBase64 }], feeLegId? }`.
4. **Wallet:**
   - `S_SIGN_BATCH`: one call signs all.
   - `S_SEND_BATCH`: one call for the fee alone (single sign-and-send), wait for confirmed, then one call for the rest.
   - `S_SINGLE`: per transaction.
5. **Group submit** (`POST /v1/operations/:id/groups/:groupId/submit`, body `{ signed: [{ legId, signedBase64 }] }` for sign-only, or `{ sent: [{ legId, signature }] }` for sign-and-send). The server applies §4.6. The response is the operation view.
6. **Next chunk:** if PLANNED legs remain and nothing failed, the client requests the next group (step 3).
7. **Tracking:** unchanged `track-leg` (Solana `finalized`; cross-chain via the LI.FI status API; recovery per ADR-017). **The user can leave the page after the last chunk is sent.**

### 5.2 First-investment popup counts
Assumptions: the user holds enough SOL (otherwise the `SOL_REQUIRED` error and 0 popups), K = 8 (16 after the wallet test), and a fee transaction is present. Without fees, subtract the fee transaction, and `S_SEND_BATCH` needs one approval less.

| Basket | Txs (fee + buys) | Today | `S_SIGN_BATCH` (K=8 → K=16) | `S_SEND_BATCH` | `S_SINGLE` |
|---|---|---|---|---|---|
| 4 Solana assets | 5 | 5 | **1** | 2 | 5 |
| SOL 10, ETH 20, AAPL-on-Ethereum 40, NVDA xStock 30 | 5 | 5 | **1** | 2 | 5 |
| 10 assets on Solana/Ethereum/Base/BTC | 11 | 11 | **2 → 1** | 3 → 2 | 11 |
| 20 assets | 21 | 21 | **3 → 2** | 4 → 3 | 21 |
| 50 assets across all 7 chains | 51 | 51 | **7 → 4** | 8 → 5 | 51 |
| Basket incl. an Arbitrum asset, Phantom-only user | 6 | 6 | **1** | 2 | 6 |

Only the Solana wallet ever signs an invest. EVM and BTC addresses only receive, so the EVM and Bitcoin wallets don't matter.

### 5.3 First-investment failures

| Situation | Where the money is | UI | Actions |
|---|---|---|---|
| `SOL_REQUIRED` at plan or group quote | Untouched | Exact shortfall | Add SOL, retry |
| User rejects in the wallet | Untouched; claims released | "You cancelled the approval" | Approve again, or cancel the investment (`CANCELLED` if nothing was ever sent) |
| Group expired (> 60 s in the wallet) | Untouched | "The prices expired. Review the new prices." | Re-quote = 1 more approval |
| Fee transaction fails | Untouched; nothing else is sent | "Fees couldn't be paid" + reason | Continue (re-quote) / cancel |
| Buy k fails (price beyond slippage, no liquidity) | USDC stays (the transaction reverted) | "3 of 5 bought. NVDA failed: price moved more than your 1% slippage. $X USDC still in your wallet." | Continue · raise slippage and continue · skip asset · stop |
| SOL ran out mid-batch | USDC stays | "Add ~{n} SOL to continue" | Add SOL → Continue |
| Cross-chain: Solana side landed, destination swap failed | Delivered token (e.g. USDC on Ethereum) or refund in progress | "Delivered as USDC on Ethereum" | Recovery leg (ADR-017, 1 approval, user-paid gas; EVM-source recovery gets a gas drop) |
| Outcome unknown | Tracked | "Confirming…" | Wait. Never resent. On Solana it resolves within ~90 s. |
| `S_SEND_BATCH`: several buys fail at once | Each failed buy's USDC stays | "45 of 50 bought; 5 failed" | Continue the 5 (1 approval, no new fee) |

The position ledger is written only from chain evidence at settlement (D-075). An unfinished invest's position shows "Not fully invested: finish investment" until Continue or Stop.

---

## 6. Flow B: Rebalance (apply a new version)

### 6.1 Planner (`rebalance.service.ts`, `plan.service.ts`)
1. Reconcile first (ADR-015 §5 rules unchanged): refuse on `REPAIR_REQUIRED`, `DATA_STALE`, `NOT_INVESTABLE` and the in-flight rules.
2. Compute target gaps with the D-077 thresholds (50 bps / 5 USDC or version overrides). A removed asset is sold in full.
3. Build `sells[] = {deployment, chain, valueUsd, tokenAmount}` and `buys[] = {deployment, chain, valueUsd}`. Scale buys to `Σ sells − Σ fees paid from proceeds` (plus basket cash, D-078, minus nothing else).
4. **Match sells to buys (B-12),** a greedy transport plan:
   1. **Same chain first:** pair sells and buys on the same chain, largest first. Same-chain swaps need no bridge and are cheapest.
   2. **Then cross-chain:** pair the remaining sells with the remaining buys, largest first.
   3. **BTC rule:** a BTC sell must go to **one** destination. If a single buy ≥ the BTC sell value exists, pair it fully. Otherwise route the BTC sell to USDC on Solana (hub), and the buys it was meant to fund become Phase B hub buys.
   4. **Dust:** no leg below the trade threshold (5 USDC default). Merge remainders into the largest leg of the same sell.
   5. At most `|sells| + |buys| − 1` legs. Each leg carries `fromDeploymentId`, `toDeploymentId`, `amountIn` (the share of the sold token) and `plannedValueUsd`.
5. **Estimate each pair with LI.FI.** A pair with no route falls back to the hub: a sell→USDC (Solana) leg in Phase A, and the buy becomes a Phase B hub buy sized by `buy_scale` from the cash that arrived (D-076 logic unchanged for these legs).
6. **Fee (§4.5)** and the **SOL pre-check (§4.4)** for all Solana-source legs. **EVM gas reservation** per chain group (§7.2).
7. Store the plan with `phase` per leg and the expected group layout: which chains, how many approvals, shown in the review.

### 6.2 Execution order and groups

| Order | Group | Contains | Approvals |
|---|---|---|---|
| 1 | Solana A | Fee (first) + every Solana-source leg (direct pairs and hub sells) | 1 per chunk (`S_SEND_BATCH`: +1 for the fee) |
| 2 | One per EVM chain with sells | Gas drop (platform, no popup) → approvals + swaps for that chain's legs | 1 (`E_BATCH`) or approve + swap per leg (`E_SINGLE`; one exact approval per token covering all its legs when every quote has the same `approvalAddress`) |
| 3 | Bitcoin | One PSBT | 1 |
| 4 | Solana B (fallback only) | Hub buys sized from the arrived cash | 1 per chunk |

Groups 2 and 3 can be requested right after group 1's fee has settled, back-to-back, with no waiting for proceeds. Group 4 exists only when the hub fallback was needed.

### 6.3 Rebalance popup counts
Solana wallet `S_SIGN_BATCH`; "E_BATCH" / "E_SINGLE" refers to the EVM wallet.

| Rebalance | Today | **New, E_BATCH** | New, E_SINGLE |
|---|---|---|---|
| Solana only: 3 sells, 2 buys | 6 | **1** | 1 |
| Trim SOL + AAPL (Ethereum ERC-20), add BTC | 5 | **2** | 3 |
| Sell native ETH (Ethereum) + AERO (Base), buy 2 Solana assets | 6 | **3** | 4 |
| 2 Ethereum ERC-20 + 1 Solana sell → BTC + 1 Solana buy | 8 | **2** | 5 |
| Trim BTC only → buy a Base and a Solana asset (BTC can't split, so hub) | 4 | **2** (BTC 1 + Solana B 1, fee in the Solana B group) | 2 |
| 50 assets: Solana 7 sells / 8 buys, Ethereum 4/4, Base 2/3, BTC 1 sell | 36 | **4–5** | ~20 |
| 60 assets, sells on all 7 chains, 20 buys | 47 | **7–8** | ~25 |

- Rule of thumb: **1 (Solana) + 1 per EVM chain you sell on + 1 if you sell BTC (+1 only when a hub fallback is needed).** What you buy doesn't add popups.
- With an `S_SEND_BATCH` Solana wallet, add 1 for the fee approval.
- With an `S_SINGLE` wallet, the Solana part is one approval per Solana-source leg.

### 6.4 Rebalance failures and recovery

| Failure | Where the money is | Next |
|---|---|---|
| Direct swap reverted (slippage) | Still the old (sold) token | Continue (re-plan) |
| Leg not sent (stop after failure / EVM batch stopped) | Still the old token | Continue |
| Cross-chain direct leg: source landed, destination swap failed | Bridged token or refund | Recovery leg (1 approval) into the intended asset, or keep as basket cash (USDC on Solana) |
| Hub sell landed, Phase B buy failed | Basket cash (USDC on Solana) | Continue: the buy is re-quoted from the cash |
| Approve landed, swap failed (EVM) | Token stays, exact allowance left open | Continue reuses it, or revoke |
| Gas drop refused or unknown | Untouched (D-108: never auto-retried) | Ops alert. That chain's group can't start, so the user may Stop or wait. |
| Unknown | Tracked | Wait. Never resent. |

- **Continue** = continuation operation, re-planned from current holdings to the same target, no new fee for amounts already charged (§4.7).
- The applied version changes only when the operation, or its continuation, completes (D-082).
- **Stop** = `PARTIAL`. The position headline shows "Execution incomplete".
- Publishing a newer version cancels a not-started continuation (D-082 invalidation rules apply to continuations).

---

## 7. Flows C–F: Drift fix, Keep custom, Sell/exit, Repair/Sync

### 7.1 Drift fix (D-081)
Same planner and groups as §6, targeting the **current** version. No manager fee (D-086). Popup counts as in §6.3. Keep custom, Revert custom and the drift notices are unchanged (no transaction, 0 popups).

### 7.2 EVM gas drop per chain group (B-06)
- One drop per (operation, chain, group): the sum of the LI.FI gas estimates of that group's calls × 1.5, ×2 for ERC-20 approvals. It is skipped when the balance covers gas plus any native amount being sold.
- **Sent only after the operation's fee transaction has settled,** recorded under the operation row lock, and the client waits for its confirmation before opening the wallet.
- The unique index changes from per leg to per `(operation, chain, group)`. The daily cap counts drops (per group), so a 6-sell chain no longer hits the 5-drops/day cap.
- Reservation lifecycle (D-072/D-108, EVM part): reserved at plan time per chain, released on every terminal path and on Stop.

### 7.3 Sell / exit (Sell to USDC %, Sell former, Leave, Close dust)
- Sells go to **USDC on Solana** (the target is cash), one leg per held deployment. These are hub-like by nature and have no Phase B.
- Groups: Solana sells (1 approval; the fee is first when free USDC covers it, otherwise sent after the sells, §4.5) + 1 per EVM chain + 1 for BTC.
- EVM/BTC sells without enough free USDC for the fee get `409 USDC_REQUIRED` (B-17).
- **Leave** and **Close dust** need no transaction (0 popups).

| Sell | Today | New (E_BATCH / E_SINGLE) |
|---|---|---|
| Sell 100% of a 5-asset basket: 3 Solana, 1 Ethereum ERC-20, 1 BTC | 7 | **3 / 4** |
| Sell 50% of a Solana-only 10-asset basket, fee from proceeds | 11 | **1–2** (chunks) |
| Sell former: 2 Base ERC-20 + 2 Polygon ERC-20 | 9 | **3 / 9** |

Failures: a sell that reverted keeps the token, and Continue re-quotes it. A cross-chain sell delivering a different token gets a recovery leg (ADR-017). The release of basket cash on first settled sell is unchanged (D-078).

### 7.4 Repair (Buy back) and Sync (D-080)
- **Buy back:** one repair operation per short deployment, fee first, then one buy from free USDC on Solana. **1 approval** in `S_SIGN_BATCH` (fee + buy in one group; today 2), 2 in `S_SEND_BATCH`.
  - If the short asset's buy is cross-chain, the route is still Solana-source, so still 1.
  - Received-amount splitting across baskets is unchanged.
- **Sync:** no transaction, **0 popups**. Unchanged, including `SHORTFALL_CHANGED` and idempotency.

### 7.6 Drift versus manual wallet activity (user sells or moves assets outside Bytesac)

Bytesac never holds the assets, so the user can always sell, send or buy tokens directly in their wallet. Reconciliation (`reconcile-positions`: nightly, and on portfolio read at most once a minute) compares the wallet balances with the position ledger and sorts the difference into one of three cases. **None of the three ever triggers an automatic transaction** (ADR-013).

| What happened | Detected as | What the user sees | Options | Popups |
|---|---|---|---|---|
| **Prices moved** (the user did nothing) | Drift: `|actual − target| ≥ 500 bps` (D-081), basket holdings still match the wallet | "Your basket drifted" (notice at most once per 7 days) | **Fix drift** = rebalance to the current version (§7.1) · **Keep custom** (silence until it moves further) | Fix: as a rebalance (§6.3). Keep custom: 0. |
| **User sold or sent some of a basket asset from their wallet** | Shortfall: wallet balance < ledger quantity. Split pro-rata across baskets holding it, position marked `SHORT` (D-023) | "You hold less ETH than your baskets expect" · banner on each affected basket | **Buy back** (restore the missing amount) · **Sync** (accept the new reality) | Buy back **1** (§7.4). Sync **0**. |
| **User bought or received more of a basket asset** | Surplus: wallet balance > ledger quantity | Shown as "outside baskets" in the portfolio | Nothing required. It isn't added to a basket automatically. | 0 |
| **User spent USDC that was basket cash** | Cash shortfall (D-078) | Same as a shortfall, for the basket's cash | **Sync only** (cash is never bought back) | 0 |

**Rules that stay as they are:**
- **A shortfall blocks rebalance, drift fix and keep custom** (409 `REPAIR_REQUIRED`) until the user resolves it with Buy back or Sync. The basket can't be rebalanced from holdings that don't exist. Sell/exit stays possible: it sells `min(ledger × %, wallet balance)`.
- **While a Bytesac leg is in flight, reconciliation skips the assets on that leg** (both sides of a pair leg), so a pending trade is never mistaken for a manual sell (ADR-015 §5).
- **Sync** records the new quantities with no transaction: the user splits the shortfall across the affected baskets (prefilled pro-rata), and the server rechecks the figures (`SHORTFALL_CHANGED` when they moved). After Sync the weights are off target, so the basket usually becomes **drifted**, and the user can Fix drift (1 Solana approval plus EVM/BTC as needed) or Keep custom.
- **Buy back** is one repair operation per short asset across every affected basket: a fee transaction plus one buy from free USDC on Solana. With signing groups it is **1 approval** (2 on sign-and-send-only wallets). It needs the SOL pre-check (§4.4) and enough free USDC; otherwise `SOL_REQUIRED` / `INSUFFICIENT_BALANCE`.
- A position whose holdings and cash all reach 0 after a Sync closes itself (D-110).

**Buy back vs Sync, worked example (B-19, B-20).** Basket 50% SOL / 50% ETH, invested $100 → $50 / $50. The user sends $10 of ETH away in their wallet → `SHORT` on ETH.

| Path | What happens | Result | New money | Approvals |
|---|---|---|---|---|
| **Buy back** | Repair operation: fee transaction + buy ~$10 of ETH from free USDC on Solana | $50 / $50 = **$100**, on target | ~$10 + fee + Solana gas | **1** (2 on sign-and-send-only wallets) |
| **Sync + Fix drift** | Sync records ETH at the new quantity (no transaction) → the position is 55.6 / 44.4, drifted → Fix drift sells ~$5 SOL and buys ~$5 ETH (a pair leg, §6) | ~$45 / $45 = **~$90**, on target (minus slippage and fees) | None | **0 + 1** (+1 per EVM chain the fix sells on) |
| **Sync + Keep custom** | Sync, then snapshot the current weights | $50 / $40 = **$90** at 55.6 / 44.4 | None | **0** |

- Sync works in **quantities**: "you now hold 0.008 ETH". The $90 is only today's value and moves with prices.
- When the change is under the drift threshold (e.g. $3 sent: 51.5 / 48.5), the position stays `ALIGNED` after Sync, and Fix drift isn't offered. The trade thresholds (D-077) would skip trades that small anyway.
- If one asset sits in several baskets, Sync splits the loss across them (prefilled pro-rata, editable). Fix drift then runs **per basket**, each its own operation.
- Cash shortfalls (spent basket USDC) offer Sync only (cash is never bought back), then Fix drift / Keep custom the same way.

**Typical journey:** the user sells half their ETH in MetaMask → next portfolio read shows `SHORT` on ETH in 2 baskets → the user picks **Sync** (0 popups) → both baskets become drifted → **Fix drift** on one basket = a rebalance of 1 Solana approval (+1 per EVM chain it sells on), or **Keep custom** (0).

### 7.7 Recovery legs (D-096, ADR-017)
- Unchanged semantics: chain-sized, user-signed, last in the operation.
- Gas: Solana-source recovery is user-paid (SOL pre-check). EVM-source recovery gets a gas drop (group of one).
- A recovery joins the next Continue group of the same chain when one exists, otherwise it is its own approval.

---

## 8. Data model (migration in `packages/db`)

Follow existing migration conventions: no DELETE grants, RLS, revoked default privileges, `bytesac_api` DML only, append-only financial history.

- **`signing_groups`** (new):
  - Columns: `id`, `operation_id`, `chain` (`solana` | `evm` | `bitcoin`), `evm_chain_id` (nullable), `phase` (`A` | `B`), `tier` (`S_SIGN_BATCH` | `S_SEND_BATCH` | `S_SINGLE` | `E_BATCH` | `E_SINGLE` | `BTC`), `chunk_index`, `status` (`QUOTED` → `SIGNING` → `SUBMITTED` | `EXPIRED` | `REJECTED` | `PARTIAL_SENT`), `quoted_at`, `expires_at`, `idempotency_key` (unique), `wallet_name`, `created_at`, `updated_at`.
  - Index: one open group per operation and chain.
- **`operation_legs`** (add):
  - `group_id` (nullable FK; the latest group that quoted the leg; history goes in an audit row), `phase`, `signed_payload_hash` (sign-only verification), `send_mode` (`server` | `wallet`), `skipped_by_user` (reason enum value `SKIPPED_BY_USER`).
  - **Direct pairs:** a leg may have **both** `from_deployment_id` and `to_deployment_id` set. Fix every place that infers "buy" from `fromDeploymentId === null` (e.g. `quote.service.ts` `isBuy`) to use an explicit `leg_role` (`fee` | `buy` | `sell` | `pair` | `hub_sell` | `hub_buy` | `recovery`).
- **`operations`** (add): `needs_action` (bool), `continuation_of` (nullable FK), `auto_stop_at`.
- **`operation_fees`** (add): `group_id`. Allow multiple fee rows per kind (one per group), and waived reason `continuation`.
- **`gas_drops`** (or the existing drop table): change the unique key to `(operation_id, chain_id, group_id)`.
- **Ledger:** a `pair` leg writes, at settlement and from chain evidence, a **debit** of the sold deployment and a **credit** of the bought deployment in one transaction (`position_ledger_entries`). Hub legs write cash entries as today (D-078).
- Enum additions: error codes `SOL_REQUIRED` (exists; add the amount fields), `USDC_REQUIRED`, `GROUP_EXPIRED`, `ADDRESS_REQUIRED`, `WALLET_CAPABILITY_MISMATCH`; leg failure reason `SKIPPED_BY_USER`; group statuses.

---

## 9. API (`apps/api`, validated with `packages/validator`)

### 9.1 Endpoints
- `POST /v1/operations/invest | /rebalance | /sell | /repair`: unchanged inputs. Responses add `signingPlan: [{ chain, evmChainId?, phase, approvalsEstimate }]`, `solRequired: { lamports, balance }`, `fees[]` per group.
- `POST /v1/operations/:id/groups` **(new):** body `{ chain, evmChainId?, tier, walletName?, idempotencyKey }`. Returns `{ groupId, expiresAt, items: [{ legId, kind: "solana" | "evm" | "psbt", payload, approval? }], gasDrop? }`.
  - Quotes in parallel and validates.
  - Errors: 409 `SOL_REQUIRED` / `USDC_REQUIRED` / `INSUFFICIENT_BALANCE` / `PRICE_MOVED` (when re-enabled) / `OPERATION_IN_PROGRESS` / `INVALID_TRANSITION`, 503 `ROUTE_UNAVAILABLE` (that leg is excluded and reported; the rest of the group still quotes).
- `POST /v1/operations/:id/groups/:groupId/submit` **(new):** body is one of:
  - `{ mode: "signed", signed: [{ legId, signedBase64 }] }` (Solana sign-only)
  - `{ mode: "sent", sent: [{ legId, signature }] }` (Solana sign-and-send)
  - `{ mode: "evm_calls", callsId, hashes: [{ legId, hash }] }` (EVM)
  - `{ mode: "psbt", legId, signedPsbtBase64 }` (Bitcoin)

  Idempotent per `idempotencyKey`. Returns the operation view. A submit after `expiresAt` → 409 `GROUP_EXPIRED` (nothing sent).
- `POST /v1/operations/:id/groups/:groupId/release` **(new):** the user rejected in the wallet; releases claims (sign-and-send) and expires the group.
- `POST /v1/operations/:id/continue` **(new):**
  - Invest: re-opens the remaining legs for a new group quote.
  - Rebalance and drift fix: creates the continuation operation and returns its plan.
  - Body `{ slippageBps?, skipLegIds?: [] }`.
- `POST /v1/operations/:id/stop` (existing cancel/stop path): `PARTIAL` / `FAILED` / `CANCELLED` per §4.7.
- **Keep** `POST /:id/legs/:legId/quote` and `/submit` working for mobile and the `S_SINGLE` path (they become a group of one internally).

### 9.2 Concurrency and idempotency
- Every group quote and submit runs under the operation lock (`lockOperation`).
- One open group per (operation, chain).
- Group quote is idempotent per key (same key → same group, or `GROUP_EXPIRED`). Submit is idempotent per key.
- Claim before send per leg (D-071). The 5-minute sweep picks up stuck claims. Sign-and-send ambiguous outcomes use the signature lookup (§4.6).

### 9.3 Server-side checks per transaction (keep all, adapted)
- **Solana, before returning it to the wallet:** decode it. Fee payer = **the user's address** at index 0. Every instruction's programs and accounts match the LI.FI quote. Delivery is to the user's linked address on the destination chain (D-013). `minOut` is present and matches the stored leg. Store the message hash and prepared bytes.
- **Solana sign-only submit:** the signed message is byte-identical, **or** differs only in ComputeBudget instructions (the user pays, so any ComputeBudget change is accepted). Every other instruction must match exactly. Otherwise 409 `TX_MISMATCH`, nothing sent.
- **Solana sign-and-send:** after landing, fetch the transaction by signature and compare non-ComputeBudget instructions. A mismatch → ops alert plus audit. The ledger still comes only from chain evidence.
- **The `sponsorExposure` / fee-payer allowlist checks are removed** for user-paid transactions. Delete the code only after B-04 is done for all flows.
- **EVM:** each call's `from`, `to`, data hash, value against its quote, and the exact approval amount and spender.
- **Bitcoin:** D-074 unchanged.

---

## 10. Web (`apps/web`)

- **`use-leg-signer.ts`:** add
  - `detectSolanaTier()`
  - `signSolanaBatch(txs[]) → signed[]` (Wallet Standard `solana:signTransaction` with several inputs; fall back to provider `signAllTransactions`)
  - `signAndSendSolanaBatch(txs[]) → signatures[]`
  - `detectEvmTier(chainId)` (`wallet_getCapabilities`)
  - `sendEvmCalls(chainId, calls[]) → { callsId, hashes[] }` (wagmi `useSendCalls` / `getCallsStatus`)
  - Keep `signSolana`, `sendEvm`, `signPsbt` as the single path.
  - Map errors: 4001 → `WalletRejectedError`; 5710 / 5740 / 5750 → tier downgrade; size errors → split the batch.
- **Review screen** (invest, rebalance, drift fix, sell, repair): per-leg list (asset, chain, amount, estimated and minimum out, route), fees per group, the SOL needed versus held, and the **expected approvals per chain** ("Solana 1 · Ethereum 1 · Bitcoin 1").
- **Signing progress:** "Approval 2 of 4 (Ethereum)". Per-leg tracker (`leg-progress.tsx`) with states, explorer links, and partial results.
- **Needs-action panel:** Continue, Raise slippage, Skip asset, Stop, Revoke approval (EVM). Shows where the money is for each failed leg (§5.3 / §6.4 wording).
- **Repair panel** (`repair-panel.tsx`, B-19): replace the bare Buy back / Sync tabs with an outcome chooser showing, per affected basket, the value and weights after each path (Buy back → previous value on target; Sync + Fix drift → reduced value on target; Sync + Keep custom → reduced value on current weights), the USDC cost and the approval count. Then:
  - **Buy back** opens the repair review (fee + buy, 1 approval).
  - **Sync** submits the split form as today. With the allocation the server returns (B-20), it shows **"Your basket is now drifted: Fix drift (n approvals) · Keep custom"** inline, or "Still aligned, nothing else to do".
  - Fix drift opens the rebalance review targeting the current version.
- **Errors:** `SOL_REQUIRED` and `USDC_REQUIRED` show exact amounts with a copyable address; `GROUP_EXPIRED` → "Prices expired, review again"; `ADDRESS_REQUIRED` → link to add the chain account.
- **Telemetry:** wallet name and tiers per chain at confirm, approvals used, group expiries, tier downgrades. No addresses.
- Accessibility and the design system follow `docs/design/DESIGN-SYSTEM.md` and the Spec 17 web redesign.

---

## 11. Master popup table (all flows, recommended design)

Assumptions: Solana `S_SIGN_BATCH`, EVM `E_BATCH`, K = 8, enough SOL and USDC. In parentheses: `S_SEND_BATCH` Solana / `E_SINGLE` EVM.

| Flow | Example | Today | **New** |
|---|---|---|---|
| First invest | 4 Solana assets | 5 | **1** (2) |
| First invest | SOL / ETH / AAPL-Ethereum / NVDA | 5 | **1** (2) |
| First invest | 10 assets, 4 chains | 11 | **2** → 1 with K=16 (3) |
| First invest | 50 assets, 7 chains | 51 | **7** → 4 with K=16 (8) |
| Rebalance | Solana only, 3 sells / 2 buys | 6 | **1** (2) |
| Rebalance | Trim SOL + AAPL-Ethereum, add BTC | 5 | **2** (EVM single: 3) |
| Rebalance | ETH + AERO-Base sells, 2 Solana buys | 6 | **3** (EVM single: 4) |
| Rebalance | 50 assets, Solana/Ethereum/Base/BTC | 36 | **4–5** (EVM single: ~20) |
| Rebalance | 60 assets, all 7 chains | 47 | **7–8** (EVM single: ~25) |
| Drift fix | Same as rebalance, current version | = rebalance | = rebalance |
| Sell 100% | 3 Solana + 1 Ethereum + 1 BTC | 7 | **3** (EVM single: 4) |
| Repair | Buy back one asset | 2 | **1** (2) |
| Sell to USDC (%), Sell former | 1 approval for the Solana sells + 1 per EVM chain + 1 for BTC (see §7.3) | see §7.3 | see §7.3 |
| No-transaction actions: Sync, Leave, Close dust, Keep custom, Skip version | Bytesac only records a decision; nothing moves on chain | 0 | **0** |
| Manual wallet sell, then Buy back | §7.6 | 2 | **1** |
| Manual wallet sell, then Sync | §7.6 | 0 | **0** |
| Any flow | Wallet with no batching (`S_SINGLE` + `E_SINGLE`) | – | Same as today; never worse |

---

## 12. Tests (required; add to the existing suites)

**API unit and service tests:**
- Planner matching:
  - Same-chain preference.
  - Leg count ≤ sells + buys − 1.
  - Dust merge.
  - BTC single destination, and BTC → hub fallback.
  - Missing pair route → hub.
  - Removed asset sold in full.
  - Thresholds (D-077).
- Fee split per group: sums, remainder, waivers, dust, `continuation` waiver, no fee on drift, repair or sell manager fees.
- SOL requirement: ATA exists/missing, wSOL, buffer, plan-time versus group-quote recheck, mid-batch preflight failure.
- Group quote:
  - Parallel quoting.
  - One leg's `ROUTE_UNAVAILABLE` doesn't sink the group.
  - Idempotency.
  - One open group per chain.
  - Expiry.
  - Concurrent quote/submit/cancel under the lock.
- Submit, sign-only:
  - Order (fee first, wait for confirmed).
  - Stop after the first definitive failure, unsent → `PLANNED` with bytes cleared.
  - Unknown → `SUBMITTED` never resent.
  - `TX_MISMATCH`; ComputeBudget-only change accepted.
- Submit, sign-and-send:
  - Claim before sign; release on reject.
  - Ambiguous error → signature lookup.
  - After-the-fact mismatch alert.
- EVM:
  - `wallet_sendCalls` hashes verified per call.
  - Group gas drop sizing, unique key, only after fee settled, cap per group, release on stop.
  - Approve-landed/swap-failed state.
- Continue: invest re-open, rebalance continuation op from current holdings, no double fee, skip asset, balance recheck, invalidation by newer version, auto-stop after 7 days.
- Ledger: pair leg debit and credit from chain evidence only; hub cash entries; recovery accounting (ADR-017).
- Reconciliation still skips in-flight legs, including pair legs on both deployments.
- Sync (B-20): no transaction or ledger trade entry. Allocation and drift are recomputed in the same request and returned per affected position. Drifted versus still-aligned outcomes. `SHORTFALL_CHANGED` and idempotency unchanged. Fix drift after a Sync plans from the synced quantities.
- Repair panel outcome chooser (B-19): figures for all three paths. Cash shortfall offers Sync only. The post-Sync prompt renders Fix drift / Keep custom or "still aligned".
- Regression: per-leg endpoints still work (mobile).

**Web tests:**
- Tier detection and downgrade.
- `signSolanaBatch` / `signAndSendSolanaBatch` / `sendEvmCalls` wrappers.
- Review screen approvals estimate.
- Progress and needs-action panel actions.
- `SOL_REQUIRED` / `USDC_REQUIRED` / `GROUP_EXPIRED` rendering.

**E2E** (`apps/web/e2e`, mocked API): invest happy path, partial plus continue, rebalance multi-chain.

---

## 13. Order of work

| Phase | Scope | Size |
|---|---|---|
| **P0 – wallet test (mainnet, tiny amounts, with approval)** | Solana: Phantom, Solflare, Backpack, MetaMask Solana, Coinbase, Bitget, OKX, Trust (WalletConnect). Batches of 2/5/10/20/30 user-paid transactions: one popup or a stepper? Bytes rewritten? Max size? Order kept on sign-and-send? Behaviour on a reverting transaction. EVM: MetaMask, Coinbase, Rabby, Phantom EVM, Trust, OKX on all 5 chains: `wallet_getCapabilities`, `wallet_sendCalls` approve + swap + swap, behaviour on revert. LI.FI: user-fee-payer Solana quotes, ERC-20→Solana token and Solana token→BTC direct routes. Output: the tier matrix and K per tier. | 2–3 days |
| **P1 – first investment** | §4, §5, §8 (groups, fee per group, SOL pre-check), §9 group endpoints, §10 web invest. User-paid Solana gas for invest (B-03). | ~2 weeks |
| **P2 – sell/exit + repair** | §7.3, §7.4, §7.6 on groups; user-paid Solana gas; EVM group gas drop; guided shortfall chooser and post-Sync drift prompt (B-19, B-20). | ~1 week |
| **P3 – rebalance + drift fix** | §6, §7.1, §7.2: direct-route planner, pair legs and ledger, EVM `wallet_sendCalls`, hub fallback, continuation operations. | ~3 weeks |
| **P4 – cleanup** | Retire the Solana fee payer (`svmSponsor`, `sponsorExposure`, Solana gas caps and secret) after B-04 covers every flow. Update docs, ADRs, register, OPEN-ITEMS, HANDOFF. | ~3 days |

---

## 14. Docs to update with the code

- **ADR-014:** sequencing → signing groups, Solana gas user-paid, EVM drop per group, fee per group.
- **ADR-015:** hub → direct routes with hub fallback, continuation operations.
- **ADR-016:** fee per group, D-090 refund wording.
- **ADR-017:** recovery gas.
- **Or** one new ADR-023 linking all of the above.
- `DECISION-REGISTER.md` (new rows, superseded rows rewritten in place), `docs/domains/INVESTMENT-REBALANCING-DRIFT-FIX.md`, `docs/OPEN-ITEMS.md` (wallet test results, open defaults), `docs/superpowers/HANDOFF.md`.
- User-facing copy for help and fees pages: "You pay Solana network fees in SOL; Bytesac covers EVM gas for sells."

## 15. Open questions to raise in the implementation plan
1. Confirm the DEFAULT items B-04, B-11, B-12, B-13, B-14, B-16, B-17, B-19, B-20.
2. K per tier after P0. Is the user allowed more than 60 s in the wallet for big chunks? If not, smaller K.
3. Re-enable the D-073 price guard before public launch (pilot waiver).
4. Legal and fees review of per-group fee charging versus D-090 "charged up front, no refund".
5. LI.FI rate limits for parallel quoting (8–16 quotes per group).
6. Should the review screen require a confirm checkbox for groups above N legs (blind-signing risk)? The wallet shows N transactions and our screen must carry the totals and minimum outputs.

## Sources
- [Phantom: sending transactions](https://docs.phantom.com/solana/sending-a-transaction), [Phantom priority fees](https://docs.phantom.com/developer-powertools/solana-priority-fees)
- [MetaMask Solana batch](https://docs.metamask.io/metamask-connect/solana/guides/batch-transactions/), [wallet_sendCalls](https://docs.metamask.io/metamask-connect/evm/reference/json-rpc-api/wallet_sendCalls.md), [wallet_getCapabilities](https://docs.metamask.io/metamask-connect/evm/reference/json-rpc-api/wallet_getCapabilities.md)
- [Solflare signAllTransactions](https://docs.solflare.com/solflare/technical/deeplinks/provider-methods/signalltransactions), [Coinbase Wallet Solana](https://docs.cdp.coinbase.com/coinbase-wallet/solana-developers/injected-solana-provider/sending-transactions), [Bitget Solana](https://web3.bitget.com/en/docs/connect/mainnet/solana/), [Brave Solana](https://wallet-docs.brave.com/solana/provider-api/methods), [OneKey Solana](https://developer.onekey.so/en/connect-to-software/provider/solana/sending-a-transaction/), [WalletConnect Solana](https://docs.walletconnect.com/wallets/chains/solana)
- [Solana batch payments](https://solana.com/docs/payments/send-payments/payment-processing/batch-payments), [Solana partial signing](https://solana.com/docs/core/transactions/partial-signing)
- [EIP-5792 wallet list](https://www.eip5792.xyz/ecosystem/wallets), [EIP-7677](https://eips.ethereum.org/EIPS/eip-7677), [Alchemy: EIP-7702 and wallets](https://www.alchemy.com/overviews/eip-7702-metamask-and-wallets.md), MetaMask delegation-framework `documents/Deployments.md`
- [LI.FI multi-step Solana with Jito bundles](https://li.fi/knowledge-hub/how-li-fi-lands-multi-step-transactions-on-solana-with-jito-bundles)
- [Xverse signMultipleTransactions](https://docs.xverse.app/sats-connect/bitcoin-methods/signmultipletransactions), [Reown Bitcoin](https://docs.reown.com/appkit/recipes/bitcoin-send-transaction)
- [ERC-7920](https://ercs.ethereum.org/ERCS/erc-7920), [ERC-7730](https://developers.ledger.com/docs/clear-signing/references/erc7730-standard)
