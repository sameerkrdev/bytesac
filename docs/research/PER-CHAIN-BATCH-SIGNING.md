# Research: one wallet approval per chain for invest and rebalance

Status: **research / proposal**. Nothing here is approved. Section 6 is written so it can become an ADR amendment (ADR-014, ADR-015) once the product owner decides.
Date: 2026-10-11. Inputs: ADR-013/014/015/017/021, D-024, D-068, D-071 to D-079, D-119 to D-121, the installed AppKit 1.8.24 adapters (read from `node_modules`), and current wallet and provider docs (sources at the end).

**Evidence labels used below:** **[doc]** stated in the vendor's current docs; **[code]** read in the AppKit 1.8.24 adapter we ship; **[inference]** reasoned from protocol rules, needs no spike; **[spike]** unknown until tested on a real wallet on mainnet.

---

## 1. Executive answer

| Chain | 1 approval per chain per operation? | Mechanism | Main caveat |
|---|---|---|---|
| **Solana** | **Yes for invest. Rebalance needs 2: sells, then buys.** Large groups split into chunks of about 8 to 10. | Multi-sign: `signAllTransactions` (N transactions, one wallet call). Sign-only, so the server still validates each transaction and co-signs as fee payer afterwards. | Signed transactions expire with their blockhash (about 60 to 90 s), so everything signed together has to be sent within that window. Hub buys are sized from sell proceeds, so they can't be signed before the sells land. |
| **Ethereum** | **Partial.** 1 approval only with an EIP-5792 wallet (MetaMask). Otherwise 2 per sell (approve + swap), the same as today. | API batch: `wallet_sendCalls`. In MetaMask an atomic batch upgrades the EOA through EIP-7702. | The 7702 upgrade delegates the user's account to MetaMask's contract, which is a custody-relevant change that needs its own ADR. Our hash checks, LI.FI status lookup and gas-drop model all assume one LI.FI transaction per on-chain transaction. |
| **Base** | Same as Ethereum, as a **separate** approval. | Same as Ethereum. | `wallet_sendCalls` takes exactly one `chainId`. No EOA wallet merges Ethereum and Base into one approval. |
| **Bitcoin** | **Yes in practice, because a basket holds at most one native BTC deployment.** | One PSBT per LI.FI quote. No merge. | Two LI.FI PSBTs can't be merged (each has its own deposit output and OP_RETURN memo) and may spend the same UTXOs. AppKit only exposes single `signPSBT` [code]. |

**We don't know which wallets users have, so nothing here depends on wallet brand.** Users bring any wallet AppKit can connect, and each chain can come from a different wallet (D-120, D-121). The design therefore works from **capability tiers**. Each tier is detected at runtime for each chain address, when the plan is confirmed:

| Tier | Meaning | How it is detected |
|---|---|---|
| **S1** | Solana wallet can batch-sign without sending | AppKit provider exposes `signAllTransactions`; a WalletConnect session lists `solana_signAllTransactions`; or a Wallet Standard wallet accepts several inputs to `solana:signTransaction`. The call is tried, and a refusal falls back to S0 for that session. |
| **S0** | One approval per Solana transaction | Anything else. This is today's flow. |
| **E2** | EVM wallet can run an all-or-nothing batch on this chain | `wallet_getCapabilities(address, [chainId])` → `atomic.status = "supported"` |
| **E1** | EVM wallet can batch, but sends each call as its own transaction | `atomic.status = "ready"` (needs an upgrade the user hasn't accepted) used with `atomicRequired: false`, or a wallet that sends calls sequentially |
| **E0** | No batching | No `wallet_sendCalls` support. This is today's flow. |
| **B** | Bitcoin | Always 1 approval (one BTC leg) |

Every count below is given for the best tier (S1 + E1/E2), the middle case (S1 + E0) and the worst tier (S0 + E0). **The worst tier is exactly today's counts, so the change never makes UX worse for any wallet.** The vendor docs in section 2.2 only indicate which tier a wallet is likely to land in; the plan never relies on them.

**Learn the real wallet mix before tuning:** log the connected connector name and the detected tier per chain at plan confirm (wallet brand and capability only, no address in analytics). This shows how many users actually benefit, before EVM batching (P1) is built.

**Realistic floor for a hub rebalance:** 2 Solana approvals + 1 per EVM chain that has sells + 1 for BTC. That is **≤ 5**, not ≤ 4. The extra one is structural: Solana buys can't be signed until the sell proceeds exist. Section 4.4 lists two ways to remove it; both need an ADR.

**Recommendation for the meeting:**
1. **Build Solana group signing now (P0).** It covers every invest (invest is all Solana-source) and both Solana phases of a rebalance. It is the largest reduction per engineering week and needs no change to custody or authorization.
2. **For Ethereum and Base, use the wallet-API batch (EIP-5792), not our own multicall.** Start with approve + swap of a single leg (P1a). Batch a whole chain (P1b) only after a mainnet spike and an ADR on the 7702 upgrade. A Bytesac multicall contract would need a standing token approval to our contract, which conflicts with D-024. Rejected.
3. **Leave Bitcoin as it is.** It is already 1 approval.
4. **Expected counts for a 50-asset basket under the recommended design:**
   - Invest: 1 to 2 Solana approvals in total (one per chunk) on S1 wallets, versus about 50 today.
   - Example 3 rebalance: 6 with S1 + E1/E2, 16 with S1 + E0, and 36 (today) with S0 + E0.

---

## 2. Mechanism table

### 2.1 Mechanisms per chain

| Chain | API | Kind | Fits our server checks? |
|---|---|---|---|
| Solana | `signAllTransactions` (wallet adapter / Wallet Standard `solana:signTransaction` with several inputs / WalletConnect `solana_signAllTransactions`) | Multi-sign: N transactions, one call, returns signed bytes and doesn't send | **Yes.** The flow stays: sign, then the server compares each message hash (`TX_MISMATCH` with the ComputeBudget allowance), co-signs the fee payer, claims and sends. |
| Solana | `signAndSendAllTransactions` (Phantom, recommended by Phantom) / MetaMask `solana:signAndSendTransaction` with several inputs | Multi-sign, and the wallet sends | **No.** The fee payer would have to sign before the user, so the server can no longer verify the wallet's final bytes, and claim-before-send (D-071) is lost because the wallet broadcasts. Use it only if a wallet offers nothing sign-only, and then only after an ADR. |
| Solana | One VersionedTransaction carrying several intents | True merge | **No (not recommended).** LI.FI returns one transaction per quote. Merging means editing LI.FI's instructions and ALTs within 1,232 bytes, and the result no longer matches the quote. |
| EVM (per chain) | `wallet_sendCalls` v2.0.0 (EIP-5792), `wallet_getCapabilities`, `wallet_getCallsStatus` | API batch. Atomic (`atomicRequired: true`, 7702 in MetaMask) or sequential (`false`) | **Partly.** Atomic: one on-chain transaction whose `to` is the user's own (delegated) address and whose data is a batch-execute call. The checks against `from`/`to`/`data` hash have to decode the inner calls. Sequential: N hashes from `getCallsStatus`, close to today. |
| EVM | Bytesac multicall contract | True merge | **No.** It needs approvals to a Bytesac contract (standing spend authority, D-024), LI.FI quotes would be built for the contract's address, and refunds would land in our contract (custody, D-022). |
| EVM | `sendTransaction` × N | One approval per transaction | Today's flow. |
| Bitcoin | `signPSBT` (AppKit) | One PSBT per quote | Today's flow. |
| Bitcoin | Xverse `signMultipleTransactions` (sats-connect), Dynamic/OneKey `signPsbts` | Multi-sign | Not exposed by the AppKit Bitcoin adapter [code]. Not needed (one BTC asset). |

### 2.2 Wallet support matrix (indicative only)

This table shows which tier a wallet is likely to land in. It is not a support list, and the product doesn't branch on wallet names.

| Wallet | Solana multi-sign, sign-only | EVM EIP-5792 | BTC multi-PSBT | Confidence |
|---|---|---|---|---|
| Phantom (web extension) | `signAllTransactions` on `window.solana`. Phantom marks it "not recommended" and says it is outside its Wallet Standard implementation and may be removed. Wallet Standard `signTransaction` with several inputs needs testing. | Not documented | n/a | [doc] for the Solana call; whether it shows one modal is [spike]. EVM is [spike]. |
| Phantom (mobile deeplink, RN) | Deeplink `signAllTransactions` exists | n/a in our RN stack | n/a | [spike] (D-041: Phantom signing is still unverified on device) |
| Solflare (web / deeplink) | `signAllTransactions` | n/a | n/a | [spike] |
| MetaMask Solana (extension) | Docs describe batching only through `solana:signAndSendTransaction` with several inputs ("no separate signAndSendAllTransactions feature"). Sign-only `solana:signTransaction` with several inputs isn't documented. | n/a | n/a | [doc]; sign-only is [spike] |
| MetaMask Solana (mobile over WalletConnect) | D-041: MetaMask connected **EVM only** over WalletConnect on Android on 2026-10-09 | | | [doc/our test] means no Solana on mobile today |
| MetaMask EVM (extension) | n/a | **Yes.** `wallet_sendCalls` 2.0.0. An atomic batch may prompt the user to upgrade to a MetaMask smart account (7702). Errors 5710 (7702 not supported on this chain), 5750 (upgrade rejected). | n/a | [doc] |
| Rabby, Coinbase / Base Account | n/a | Base Account documents `wallet_sendCalls`. Rabby: check. | n/a | [doc] Base, [spike] Rabby |
| Any WalletConnect wallet (Solana) | `solana_signAllTransactions`, used only when the session lists it (AppKit runs `checkIfMethodIsSupported`) [code] | `wallet_sendCalls` only when the wallet advertises it | | [code] |
| Trust Wallet (RN, EVM + Solana per D-041) | Depends on the WalletConnect session methods | Depends | | [spike] |
| Xverse | n/a | n/a | `signMultipleTransactions` (Xverse only; one-modal UI not documented) | [doc] |
| Leather, Unisat, OKX via AppKit | n/a | n/a | AppKit adapter: single `signPSBT` only | [code] |

**AppKit 1.8.24 (web), read in the installed source:** the Solana adapter implements `signAllTransactions` in its Wallet Standard, WalletConnect, Auth and Coinbase providers. The WalletConnect provider calls `solana_signAllTransactions` only after checking that the session supports it. The Bitcoin adapter exposes `signPSBT` (single, broadcast off for Wallet Standard) and `sendTransfer`, with no multi-PSBT method. The wagmi adapter references `wallet_getCapabilities`. wagmi's `useSendCalls` / `useCapabilities` are the EVM entry point.

---

## 3. Answers by question

### A. Solana

1. **Wallet support:** see 2.2. Phantom, Solflare and Backpack have long supported `signAllTransactions` through the injected provider. AppKit wraps it for every provider type. MetaMask Solana documents only the batch sign-and-send. WalletConnect is per session.
2. **"One approval":** the API is one call. Whether the wallet shows one summary screen or steps through N screens inside one flow differs by wallet and isn't documented for Phantom or MetaMask. **[spike]**, and record it per wallet as a number of taps.
3. **Fee-payer co-sign in a batch:** yes [inference]. Each transaction is signed independently. The wallet adds its signature with the fee payer slot (index 0) empty, and the server then runs today's per-transaction check (byte-identical, or ComputeBudget-only rewrite), co-signs and sends. Phantom adds priority fees only to transactions that have **no signatures and no ComputeBudget instructions** [doc]. LI.FI transactions and our fee transfer already contain ComputeBudget, so a rewrite is unlikely, but the allowlisted-padding path (D-072) stays. Ordering: `signAllTransactions` returns in input order (WalletConnect requires this) [doc]. Match by message hash anyway, never by array index.
4. **Limits:**
   - 1,232 bytes and the CU limit apply per transaction. Batching doesn't change them.
   - Every leg writes the user's USDC token account, so the transactions are locked in sequence across slots. That is fine.
   - **The real limit is blockhash life (about 60 to 90 s, 150 slots).** Quoting, signing and sending must all fit inside it.
   - No wallet documents a maximum batch size. Cap a chunk at about 8 to 10 until a spike shows the wallet UI copes with more.
5. **Transaction 1 lands, transaction 2 fails:** today's leg-level rules already cover this. See Example 6. Useful property: **a signed Solana transaction that isn't sent dies with its blockhash**, so unsent signed bytes can't be replayed later. The server still has to purge them.
6. **LI.FI Solana to ETH/BTC bridge transactions in the same batch as the fee and Solana swaps:** yes for multi-sign. Each is its own LI.FI transaction with `svmSponsor`. A true single-transaction merge isn't possible.
7. **MetaMask as the Solana wallet:**
   - Web extension: injected Wallet Standard. The documented batch is sign-and-send, which doesn't fit our flow (table 2.1). Sign-only multi-input `solana:signTransaction` is the spike.
   - Mobile: not connected over WalletConnect today (D-041).
   - Until the spike passes, MetaMask Solana falls back to one approval per leg.

### B. EVM (Ethereum and Base are separate chains)

1. **Batch API:** EIP-5792 `wallet_sendCalls` (`version: "2.0.0"`, `from`, `chainId`, `calls[]`, `atomicRequired`), with capability discovery through `wallet_getCapabilities` → `atomic` and status through `wallet_getCallsStatus` [doc]. MetaMask supports it and may ask to upgrade the EOA through 7702 for an atomic batch [doc]. Phantom EVM and Rabby: [spike].
2. **Same-chain multicall:** a wallet-API batch is safe because each call is a LI.FI transaction unchanged, with the user's EOA (or its 7702 delegate) as `msg.sender`. A Bytesac-built multicall is unsafe (table 2.1). LI.FI calldata is built for `fromAddress` = the user, and some tools also check `msg.sender`/receiver, so routing it through another contract can break routes or misdirect refunds.
3. **Approve + swap in one approval:** yes, with `wallet_sendCalls` `[approve(exact), lifiTx]`. This is the safest first EVM step: it changes nothing about the number of LI.FI transactions per on-chain transaction when the wallet runs it sequentially, and an atomic run removes the "approval mined, swap never sent" dangling state.
4. **Ethereum and Base can't share an approval.** `wallet_sendCalls` has one `chainId`. The only exceptions are chain-abstraction smart accounts that sign one multichain authorization (a merkle root of user operations on several chains). They need a smart account and usually a session or executor, which is out of scope and would be a separate custody and authorization ADR.
5. **Gas:**
   - Atomic batch: one transaction and one nonce. The drop should be sized for the whole group (sum of LI.FI estimates plus 7702 batch overhead, times 1.5), and the first 7702 upgrade adds authorization gas.
   - Today's "one drop per leg" unique index and the "≤ 5 drops per user per chain per day" cap need a group drop instead. **Note:** today a basket with 6 Ethereum sells already hits that 5-drop cap.
   - Sequential batch: the wallet manages nonces. Our per-leg drops still work, but all drops must be confirmed before the batch is requested.
6. **Cross-chain LI.FI steps from Ethereum:** batchable as calls. The risk is tracking: LI.FI `/status` is keyed by `txHash`, and an atomic batch puts several LI.FI transfers in one hash. Whether `/status` can tell them apart (by `bridge`, `fromToken` or log index) is an **open question for LI.FI**. Until it is answered, use only one cross-chain LI.FI call per atomic batch, or sequential (`atomicRequired: false`) batches.

### C. Bitcoin

1. **One PSBT per LI.FI quote.** Each LI.FI PSBT carries its own deposit output, OP_RETURN memo and change output (D-074). Merging two would change the outputs LI.FI's indexer matches against, so it isn't possible.
2. **Multi-PSBT wallets:** Xverse `signMultipleTransactions`, and `signPsbts` in Dynamic and OneKey. Not in AppKit [code].
3. **Merge risks:** a changed OP_RETURN, deposit amount or output order risks an unmatched deposit (funds stuck until the bridge refunds them). Two separately quoted PSBTs may also select the **same UTXOs**, so the second would be a double-spend. A basket can only hold native BTC (D-053/ADR-014 §5), so there is at most one BTC leg. **No action needed.**

### D. Planner and backend

1. **Dropping "settle leg N before quoting leg N+1":**
   - Invest legs are independent: each spends a fixed slice of the deposit. The only real dependency is fee → assets, which is already "the fee is on chain".
   - Sells within a rebalance are independent.
   - **Hub buys depend on the proceeds that actually arrived (D-076).** That is the one gate that must stay, so a rebalance has two Solana groups.
2. **Pre-quote all Solana legs, sign them in one call, send them in order with gates:**
   - Yes, as long as the gates are short: the fee transaction at `confirmed` (about 1 s) before the buys go out, not `finalized` (about 13 s).
   - Settlement and ledgering stay on `finalized` and chain evidence (D-075). Only the *send* gate moves to `confirmed`.
   - If the fee transaction fails, the buys are never sent.
3. **Quote expiry:**
   - Quote all legs in a group **in parallel** at the moment the user presses Confirm, not at plan time.
   - Show one review screen, then sign.
   - The group is valid only while every quote is less than 60 s old and every blockhash is valid. If the user waits too long, re-quote the whole group (one more approval, never one per leg).
   - Price guard (D-073) per leg, unchanged. A `PRICE_MOVED` on one leg drops that leg from the group (it stays `PLANNED`) and doesn't block the others.
   - Keep groups small enough to quote in about 5 s (LI.FI rate limits).
4. **Idempotency, claims, sponsor budget:**
   - Add a `leg_group` (id, operation, chain, phase, legs in order, status, idempotency key).
   - Signed bytes are stored per leg against the verified quote hash.
   - **Claims stay per leg** (D-071): just before each send, `PLANNED → SUBMITTING`. No group claim, because a group claim would hide partial sends.
   - Gas reservation is already per operation at plan time (D-068). Only the EVM drop moves from per leg to per group when an atomic batch is used.
   - The fee-payer exposure check stays per transaction.
5. **LI.FI batch APIs:**
   - `/v1/quote` returns one transaction per quote.
   - `/v1/advanced/routes` plus `stepTransaction` gives a multi-step route, still one transaction per step.
   - LI.FI bundles its own multi-transaction Solana routes through Jito internally.
   - No public endpoint merges *different* routes into one transaction. Keep N parallel `/quote` calls and ask LI.FI about status lookup by batch hash.

### E. UX and risk

1. **Shape for 50+ assets:**
   - One review screen per group: chain, number of transactions, total in and total minimum out, a per-leg list (asset, amount, minimum received, route), and fees.
   - Then one wallet approval per chunk, and a live per-leg tracker.
   - A rebalance shows its phases up front: "Step 1 Sell on Solana (1 approval) · Step 2 Sell on Ethereum (1) · Step 3 Sell on Base (1) · Step 4 Buy (1–2)".
2. **Wallet matrix:** see 2.2. Every unsupported case falls back to today's per-leg flow, chosen at runtime by capability detection, not by wallet name.
3. **Security:** batch approvals make blind signing more likely. Phantom simulates each transaction, but the user stops reading after the third.
   - Our review screen has to carry the totals and minimum outs.
   - The server-side checks (quote hash, `TX_MISMATCH`, sponsor exposure, delivery to the user's own address, D-013) are what keep a batch safe, and they all stay per transaction.
   - Never batch a transaction the server didn't build or validate.
   - Show the 7702 upgrade prompt as its own explained step, not mixed into a trade.
4. **Phased delivery:** section 5.

---

## 4. Worked examples

Here an "approval" is one wallet confirmation the user handles. Platform actions (gas drops, fee-payer co-signs) aren't counted. "Today" follows ADR-014/015: one approval per leg, plus a separate exact-amount `approve` for each ERC-20 sell. **Counts are given per capability tier (section 1), not per wallet.** The wallets named in the brief only matter for the spike (section 7). Solana chunks hold up to 8 transactions.

### Example 1: first invest ($1,000; SOL 10, ETH 20, AAPL-on-Ethereum 40, NVDA xStock 30)
Legs: `network_fee`, SOL swap, ETH cross-chain, AAPL cross-chain, NVDA swap. **5 legs, all Solana-source.** The EVM wallet doesn't matter, because it signs nothing during an invest.

| Tier | Approvals |
|---|---|
| Today / S0 | 5 |
| S1 | **1** (send the fee, wait for `confirmed`, then send the 4 asset legs) |
| True merge | 1. Merging gains nothing. |

### Example 2: rebalance adds BTC, trims SOL and AAPL
Legs: fee (Solana; must come first from free USDC because there is an EVM sell, D-079) · SOL sell (Solana) · AAPL sell (Ethereum: platform drop, then approve + swap) · BTC buy (Solana-source, sized from both sells' proceeds).

| Tier (Solana / Ethereum) | Approvals |
|---|---|
| Today = S0 / E0 | fee 1 + SOL 1 + AAPL 2 + BTC 1 = **5** |
| S1 / E0 | {fee, SOL sell} 1 + AAPL 2 + buy 1 = **4** |
| S1 / E1 or E2 | 1 + 1 + 1 = **3** |
| S0 / E1 or E2 | 1 + 1 + 1 + 1 = **4** |

The BTC buy waits for the AAPL proceeds to bridge to Solana (minutes), so it is always a second Solana approval.

### Example 3: wide rebalance (50 assets on Solana, Ethereum, Base, BTC)
Assumed split: Solana 7 sells / 8 buys, Ethereum 4 sells / 4 buys, Base 2 sells / 3 buys, BTC 1 sell. All 15 buys are Solana-source through the hub. Fee first.

| Tier (Solana / Ethereum / Base) | Approvals |
|---|---|
| Today = S0 / E0 / E0 | fee 1 + Solana sells 7 + Ethereum 8 + Base 4 + BTC 1 + buys 15 = **36** |
| S1 / E0 / E0 | 1 + 8 + 4 + 1 + 2 = **16** |
| S1 / E1-2 / E0 (e.g. Base not batchable in that wallet) | 1 + 1 + 4 + 1 + 2 = **9** |
| S1 / E1-2 / E1-2 | 1 + 1 + 1 + 1 + 2 = **6** |
| S0 / E1-2 / E1-2 | 8 + 1 + 1 + 1 + 15 = **26** |

Tier is detected separately for each chain: the same wallet can be E2 on Ethereum and E0 on Base (MetaMask error 5710: 7702 isn't supported on that chain). Other blockers: the per-chain gas-drop cap, and LI.FI status lookup inside an atomic batch (B.6).

### Example 4: EVM-heavy sells, then Solana buys
3 ERC-20 sells on Ethereum, 2 on Base, then 10 Solana-source buys. Fee first.

| Tier | Approvals |
|---|---|
| Today = S0 / E0 | 1 + 6 + 4 + 10 = **21** |
| S1 / E0 | 1 + 6 + 4 + 2 = **13** |
| S1 / approve + swap batched per leg (P1a) | 1 + 3 + 2 + 2 = **8** |
| S1 / whole chain batched (P1b) | 1 + 1 + 1 + 2 = **5** |

### Example 5: different wallets per chain
Users can link a different wallet per chain (D-120), so tiers mix freely. The counts in Examples 1 to 4 already cover this, because each chain's row is chosen independently. Two known gaps limit what a given pairing can reach:
- **Solana batches the wallet sends itself.** A Solana wallet whose only batch call signs *and sends* is treated as S0, because that call doesn't fit our co-sign-after model. MetaMask Solana's documented batch looks like this [doc]; sign-only is [spike].
- **Mobile.** React Native has one wallet per family and no Reown multi-wallet support (D-121). MetaMask connects EVM only over WalletConnect today (D-041).

### Example 6: partial failure after a Solana batch sign (S1)
6 transactions signed: fee + buys 1 to 5. Fee, buy 1 and buy 2 land. Buy 3 expires or fails. Buys 4 and 5 are unsent.

Ledger and state:

| Leg | State | Ledger effect |
|---|---|---|
| Fee | `SETTLED` | Fee recorded |
| Buy 1, buy 2 | `SETTLED` | Ledgered from chain evidence |
| Buy 3, definitive failure (blockhash expired without landing, or preflight refusal) | `FAILED` | Nothing ledgered |
| Buy 3, outcome unknown | `SUBMITTED` / `UNKNOWN`, tracked as today | Never resent |
| Buys 4 and 5 | **Back to `PLANNED`.** Signed bytes and quote are discarded (the blockhash expires anyway). They were never claimed. | None. The money stays as free USDC (invest) or basket cash (rebalance). |

- Operation: `IN_PROGRESS` while the user decides. Stop gives `PARTIAL`.
- Policy: stop sending the rest of the group after the first **definitive** failure.

UX:
- "3 of 6 done. NVDA buy failed: price moved. 2 buys not sent; nothing was spent on them."
- Buttons: **Buy remaining 3 (1 approval)** re-quotes buys 3 to 5 as a new group, or **Stop here** (`PARTIAL`).
- If buy 3 is `UNKNOWN`, offer only Stop, or Continue for buys 4 and 5. Never resend buy 3.
- On an S0 wallet nothing changes: today's per-leg flow already produces this state.

### Example 7: three Ethereum sells, by mechanism (= tier)

| | (a) 3 × `sendTransaction` (E0) | (b) `wallet_sendCalls` (E1 sequential / E2 atomic) | (c) Bytesac multicall |
|---|---|---|---|
| Approvals | 6 | 1 | 1, plus a one-off standing approval to our contract |
| On-chain transactions | 6 | E1: 6. E2: 1. | 1 |
| Nonce | Wallet; we wait for each approve to be mined | E1: wallet. E2: 1 nonce. | 1 |
| Gas drop | 3 drops (per leg, ×2 for ERC-20) | E1: per leg as today, all confirmed before the request. E2: 1 group drop (sum + batch overhead + first-time 7702 authorization). | 1 |
| LI.FI fit | Native | Calls are unchanged LI.FI transactions. E2 puts 3 bridge transfers under one hash, so `/status` is uncertain. | Breaks: `fromAddress`/`msg.sender` mismatch, refunds go to our contract |
| Server checks | Unchanged | E1: per-call hashes from `getCallsStatus`. E2: decode batch calldata. | New contract audit |
| Custody and authorization | Unchanged | E2 in MetaMask = 7702 delegation → **ADR**. E1 doesn't need it. | Conflicts with D-024 → **rejected** |
| Partial outcome | Possible | E1: possible. E2: all or nothing on this chain. | All or nothing |

**Implication:** ship E1 first (P1a/P1b with `atomicRequired: false`). It works for any 5792 wallet without the 7702 question, and E2 becomes an optional upgrade.

## 4b. Ten scenarios across chains, wallets, first investments and rebalances

The wallet names are **illustrations** of plausible setups. The product never branches on them; the tier is detected at runtime (section 1). Where a wallet's tier is unverified, both outcomes are shown.

How the counts are worked out (ADR-014/015 rules):
- Invest: every leg is Solana-source. Today = fee + one per asset. S1 = one approval per chunk of up to 8 transactions.
- Rebalance:
  - **Fee placement.** The fee goes first when free USDC covers it. With Solana-only sells and not enough free USDC, it goes between the sells and the buys. With any non-Solana sell and not enough free USDC, the plan is refused.
  - **Order.** Solana sells come first, then each EVM chain and BTC (in parallel), then the Solana buys sized from what actually arrived.
  - **Approvals per sell.** An ERC-20 sell is 2 approvals at E0 (approve + swap). A native-ETH sell is 1, because it needs no approve.

**Summary**

| # | Scenario | Chains signing | Today | Recommended, best tier | Recommended, worst tier |
|---|---|---|---|---|---|
| 1 | Invest, 4 Solana assets, Phantom | Solana | 5 | 1 | 5 |
| 2 | Invest, 10 assets on 4 chains, Solflare | Solana | 11 | 2 | 11 |
| 3 | Invest, 50 assets, Trust Wallet (WalletConnect) | Solana | 51 | 7 | 51 |
| 4 | Invest, 6 assets, Solana wallet that only sign-and-sends | Solana | 7 | 7 | 7 |
| 5 | Rebalance, Solana only, Phantom | Solana | 6 | 2 | 6 |
| 6 | Rebalance, sell native ETH + Base ERC-20, Phantom + Rabby | Solana, Ethereum, Base | 6 | 4 | 6 |
| 7 | Rebalance, add BTC, Phantom + MetaMask + Xverse | Solana, Ethereum | 8 | 3 | 8 |
| 8 | Rebalance, trim BTC, buy Base + Solana, Solflare + Leather | Solana, Bitcoin | 4 | 3 | 4 |
| 9 | Rebalance on mobile, Phantom + MetaMask (WalletConnect) | Solana, Base | 9 | 3 | 9 |
| 10 | Invest, then rebalance, with an Arbitrum asset the wallet can't sign | Solana (+ Arbitrum blocked) | 6, then blocked | 1, then blocked | 6, then blocked |

"Worst tier" = S0 for Solana and E0 for EVM, which is exactly today's count. Nothing gets worse.

---

### Scenario 1: first investment, Solana-only basket
- **Wallets:** Phantom (Solana). Likely S1 [spike].
- **Basket:** SOL 25, JUP 25, BONK 20, NVDAx 30. Invest $200.
- **Legs:** fee + 4 Solana swaps = 5, all Solana-source.

| Tier | Approvals |
|---|---|
| Today / S0 | 5 |
| S1 | **1** (5 transactions in one chunk) |

All five transactions have to land within one blockhash window. The fee is sent first and the swaps follow once it is `confirmed`.

### Scenario 2: first investment, 10 assets on 4 chains
- **Wallets:** Solflare (Solana, likely S1). The user has also linked an Ethereum/Base address (any EVM wallet) and a Bitcoin address. Those wallets sign nothing during an invest; they only receive.
- **Basket:** 4 Solana, 3 Ethereum, 2 Base, 1 BTC.
- **Legs:** fee + 4 Solana swaps + 5 Solana → EVM bridges (3 Ethereum, 2 Base) + 1 Solana → BTC bridge = **11, all Solana-source.**

| Tier | Approvals |
|---|---|
| Today / S0 | 11 |
| S1 | **2** (chunks of 8 + 3) |

**Precondition:** delivery needs a linked address on every destination chain (D-120). A missing Bitcoin address blocks the BTC leg at plan time. This is unrelated to batching.

### Scenario 3: first investment, 50-asset basket over WalletConnect
- **Wallets:** Trust Wallet on mobile over WalletConnect. The Solana tier depends on whether the session lists `solana_signAllTransactions` [spike].
- **Legs:** fee + 50 = **51 Solana-source transactions.**

| Tier | Approvals |
|---|---|
| Today / S0 | 51 |
| S1 | **7** (6 chunks of 8 + 1 chunk of 3) |

- Each chunk is quoted when the user confirms that chunk, so 50 quotes are never held at once. That keeps quotes fresh and stays within LI.FI rate limits.
- The progress screen should say "Approval 3 of 7".
- Raising the chunk size (to say 12 or 16) is the main lever once the spike shows the wallet handles it.

### Scenario 4: first investment, Solana wallet that only sign-and-sends
- **Wallets:** a Solana wallet whose only multi-transaction call signs *and broadcasts*. MetaMask Solana's documented batch looks like this [doc]; sign-only is [spike].
- **Basket:** 6 Solana assets. **Legs:** 7.

| Tier | Approvals |
|---|---|
| S0 (forced) | **7**, same as today |

The wallet would broadcast before our server could check and co-sign, so detection treats it as S0. An "approve each step" note in the review screen sets expectations.

### Scenario 5: rebalance, Solana only
- **Wallets:** Phantom (S1).
- **Change:** sell 3 Solana assets, buy 2 Solana assets. **Legs:** fee + 3 sells + 2 buys = 6.
- **Fee placement:** if free USDC covers the fee, it is first in the sell group; if not, it goes between sells and buys and joins the buy group.

| Tier | Approvals |
|---|---|
| Today / S0 | 6 |
| S1 | **2** (sell group with up to 4 transactions, then buy group with 2–3) |

Even here the buys need a second approval, because they are sized from what the sells actually brought in (D-076).

### Scenario 6: rebalance, sell native ETH on Ethereum and an ERC-20 on Base
- **Wallets:** Phantom (Solana, S1) + Rabby (EVM, tier per chain [spike]).
- **Change:** trim ETH (native, Ethereum), trim AERO (ERC-20, Base), buy 2 Solana assets.
- **Legs:** fee (Solana, must be first: non-Solana sells, D-079) · ETH sell (1 send, no approve) · AERO sell (approve + swap) · 2 Solana buys.

| Tier (Solana / Ethereum / Base) | Approvals |
|---|---|
| Today = S0 / E0 / E0 | 1 + 1 + 2 + 2 = **6** |
| S1 / E0 / E0 | 1 + 1 + 2 + 1 = **5** |
| S1 / E1-2 / E1-2 | 1 + 1 + 1 + 1 = **4** |

- The ETH sell needs no gas drop when the balance covers gas plus the amount sold. AERO gets one drop (×2 estimate).
- If the user has less free USDC on Solana than the fee, the plan is refused with "Add at least $X USDC on Solana…". This is unchanged.

### Scenario 7: rebalance adds BTC (three wallets)
- **Wallets:** Phantom (Solana, S1) + MetaMask (EVM; E1, and E2 on chains where 7702 is available) + Xverse (Bitcoin, receive only here).
- **Change:** sell 2 ERC-20s on Ethereum (AAPL, TSLA tokens), sell 1 Solana asset, buy BTC (Solana-source bridge) and 1 Solana asset.
- **Legs:** fee · Solana sell · 2 Ethereum sells (2 approvals each at E0) · BTC buy · Solana buy.

| Tier (Solana / Ethereum) | Approvals |
|---|---|
| Today = S0 / E0 | 1 + 1 + 4 + 1 + 1 = **8** |
| S1 / E0 | 1 + 4 + 1 = **6** |
| S1 / E1 (approve + swap per leg, P1a) | 1 + 2 + 1 = **4** |
| S1 / E1-2 whole chain (P1b) | 1 + 1 + 1 = **3** |

The buy group waits for both Ethereum bridges to deliver USDC on Solana (minutes). The Bitcoin wallet never signs, because buying BTC only needs its address.

### Scenario 8: rebalance trims BTC, buys on Base and Solana
- **Wallets:** Solflare (Solana, S1) + Leather (Bitcoin, single `signPSBT` through AppKit) + any EVM address linked for Base delivery.
- **Change:** sell part of BTC; buy a Base token (Solana-source bridge to Base) and 1 Solana asset.
- **Legs:** fee (first, from free USDC; treated like the EVM rule because the sell isn't on Solana) · BTC sell (PSBT, miner fee paid from the user's BTC) · 2 Solana-source buys.

| Tier | Approvals |
|---|---|
| Today / S0 | **4** |
| S1 | fee 1 + BTC 1 + buy group 1 = **3** |

- The fee is alone in its Solana group, so batching saves nothing there. Putting the fee into the buy group would save 1, but that needs a D-079 change for non-Solana sells.
- Bitcoin needs 2 confirmations before the proceeds can count, so the buy approval comes noticeably later.

### Scenario 9: rebalance on mobile (one wallet per family)
- **Wallets:** React Native with Phantom (Solana, deeplink; whether `signAllTransactions` works there is [spike], D-041) + MetaMask over WalletConnect (EVM; whether `wallet_sendCalls` works over WalletConnect is [spike]).
- **Change:** sell 2 ERC-20s on Base, sell 1 Solana asset, buy 3 Solana assets.
- **Legs:** fee · Solana sell · 2 Base sells (2 approvals each at E0) · 3 Solana buys.

| Tier (Solana / Base) | Approvals |
|---|---|
| Today = S0 / E0 | 1 + 1 + 4 + 3 = **9** |
| S1 / E0 | 1 + 4 + 1 = **6** |
| S1 / E1-2 | 1 + 1 + 1 = **3** |

- Every approval on mobile is also an app switch (Bytesac → wallet → Bytesac), so each one saved matters more than on web.
- D-121: no multi-wallet on mobile, so this user can't add a second EVM wallet for another chain.

### Scenario 10: an asset on a chain the wallet can't sign
- **Wallets:** Phantom only (Solana + Phantom's EVM chains, **no Arbitrum**, as noted in D-119).
- **First investment:** basket with 4 Solana assets + 1 Arbitrum token (ARB). Legs: fee + 5, all Solana-source → today **6**, S1 **1**. Investing is allowed after the D-119 warning, because the EOA address receives on Arbitrum too.
- **Later rebalance that trims ARB:** the ARB sell is an Arbitrum-source transaction and Phantom can't sign it.
  - **Blocked** until the user links a wallet that signs on Arbitrum for that address. Batching doesn't change this.
  - Once it is linked, the Arbitrum sell adds 1 approval per chain (E1/E2) or 2 (E0).
  - The plan screen should name the missing chain before any approval is requested.


---

## 5. Phased plan

| Phase | Scope | Approvals saved | Engineering risk | Size |
|---|---|---|---|---|
| **P0 – Solana groups** | `leg_group` model. Quote a group in parallel when the user confirms. Capability check for `signAllTransactions` with a per-leg fallback. Per-transaction validation and co-sign, per-leg claim and send. Fee send gate at `confirmed`. Stop after the first definitive failure. Purge unsent signed bytes. Chunks ≤ 8. Web first (AppKit). Per-chain tier detection plus wallet/tier logging at plan confirm, to learn the real wallet mix. | Invest goes from N+1 to 1. Rebalance Solana phases go from N to 2. | Low to medium. Reuses every existing check; new risk is concurrency in group submit. | ~1.5 to 2 weeks with tests |
| **P0-spike** | Mainnet wallet matrix (section 7) | – | – | 2 to 3 days, in parallel |
| **P1a – EVM approve + swap** | `wallet_sendCalls` with `[approve, lifiTx]`, `atomicRequired: false`. Fallback to today's flow. Verify with `getCallsStatus` hashes. | 1 per ERC-20 sell | Low. One LI.FI transaction per hash is preserved. | ~1 week |
| **P1b – whole EVM chain** | One batch per chain per phase. Group gas drop. Decode batch calldata. LI.FI status resolution. | (sells per chain) − 1 | Medium to high. Needs the 7702 ADR and a LI.FI answer. | ~2 weeks after the ADR |
| **P2 – single Solana approval per rebalance** | Option A: durable-nonce Solana transactions (add `AdvanceNonce` to LI.FI transactions, nonce account per user), so the buys can be signed with the sells and sent later. Option B: size buys from the sells' **minimum-out** floors (the surplus stays as basket cash), with the buys still sent only after the sells settle. | −1 per rebalance | High. A: changes LI.FI bytes, creates long-lived signed transactions, revocation UX. B: changes D-076 sizing, and cross-chain proceeds take minutes. | Research |
| Mobile | Phantom/Solflare deeplink `signAllTransactions`. WalletConnect method detection. | Same as P0 on mobile | Medium (D-041: transaction signing on device is still unverified) | After P0 |

BTC: no work.

---

## 6. ADR-ready recommendation (proposed amendment to ADR-014 §2/§3 and ADR-015)

**Decision (proposed):**
1. An operation's legs are executed in **leg groups**. A group is the legs of one source chain and one phase (Solana: fee + sells, or buys; Ethereum sells; Base sells; Bitcoin sell) whose inputs exist when the group is quoted.
2. Groups run in order: fee/Solana sells → EVM and BTC sells (in parallel across chains once the fee has settled) → Solana buys sized from the proceeds that actually arrived (D-076 unchanged).
3. A group is quoted in parallel when the user confirms, reviewed on one screen, and signed with **one sign-only wallet call** when the wallet advertises it (Solana `signAllTransactions`; EVM `wallet_sendCalls` as in P1). Otherwise it falls back to one call per leg. Sign-and-send batch APIs are not used.
4. Every check stays **per transaction**: quote hash, `TX_MISMATCH` with ComputeBudget allowance, fee payer at index 0, `sponsorExposure`, price guard, delivery address.
5. **Claim before send stays per leg** (D-071). A group never claims as a unit.
6. Sending within a group is ordered. The fee transaction must be `confirmed` before the asset legs are sent. Settlement stays at `finalized` with chain evidence (D-075).
7. After the first definitive failure in a group, no further leg in that group is sent. Unsent legs go back to `PLANNED`, their signed bytes are deleted, and they can be re-grouped through Continue (a new quote and a new signature). Unknown outcomes are tracked and never resent (D-070).
8. A group expires when any quote in it is more than 60 s old or any blockhash has expired. Expiry re-quotes the whole group.
9. Gas reservation stays per operation. The EVM drop becomes per group only when an atomic batch is used (P1b).
10. Out of scope, each needing its own ADR: EIP-7702 account upgrade, durable-nonce pre-signing, cross-chain multichain authorizations, session keys, any Bytesac contract that holds token approvals.

**Consequences:**
- Invest becomes 1 approval in most cases.
- A rebalance needs 2 Solana approvals plus 1 or 2 per EVM chain (1 with EIP-5792) plus 1 for BTC.
- `PARTIAL` semantics are unchanged.
- New code for the group state, parallel quoting under rate limits, and wallet capability detection.
- One more error path: group expired while the wallet was open.

---

## 7. Open questions: mainnet spike plan

Test on mainnet with small amounts (about $2 legs), using the real `svmSponsor` fee payer. Record for each: method name, number of screens and taps, whether the returned bytes are identical to what was sent (or ComputeBudget rewritten), and the batch size at which the wallet fails or the UI breaks.

| # | Wallet / device | Test |
|---|---|---|
| 1 | Phantom extension (Chrome), through AppKit | `signAllTransactions` with 2, 5, 10 transactions with the fee payer unsigned. One modal or several? Bytes rewritten? |
| 2 | Phantom iOS + Android (RN deeplink) | Same as #1 (also closes the D-041 gap) |
| 3 | Solflare extension + mobile | Same as #1 |
| 4 | MetaMask extension (Solana) | Does Wallet Standard `solana:signTransaction` with several inputs sign without sending? One modal? |
| 5 | Backpack extension | Same as #1 |
| 6 | Trust Wallet Android over WalletConnect | Does the session list `solana_signAllTransactions`? `wallet_sendCalls` capabilities? |
| 7 | MetaMask extension (Ethereum, Base) | `wallet_getCapabilities`. `wallet_sendCalls` with `atomicRequired: false` vs `true`. Upgrade-prompt UX. Error 5710 on Base? Resulting transaction shape and hashes. |
| 8 | Phantom EVM, Rabby | Same as #7 |
| 9 | LI.FI (email or support) | `/status` for several LI.FI transfers inside one 7702 batch transaction. Rate limits for about 20 parallel `/quote` calls. Any change to how `svmSponsor` transactions get their blockhash. |
| 10 | Xverse / Leather | Only if BTC scope grows beyond native BTC |

---

## Sources

- MetaMask: [Batch transactions with EIP-5792](https://docs.metamask.io/metamask-connect/evm/guides/send-transactions/batch-transactions.md), [`wallet_sendCalls`](https://docs.metamask.io/metamask-connect/evm/reference/json-rpc-api/wallet_sendCalls.md), [`wallet_getCapabilities`](https://docs.metamask.io/metamask-connect/evm/reference/json-rpc-api/wallet_getCapabilities.md), [Solana batch transactions](https://docs.metamask.io/metamask-connect/solana/guides/batch-transactions/)
- Phantom: [Sending a transaction (signAndSendAllTransactions / signAllTransactions)](https://docs.phantom.com/solana/sending-a-transaction.md), [Solana priority fees](https://docs.phantom.com/developer-powertools/solana-priority-fees)
- Solana: [Partial signing](https://solana.com/docs/core/transactions/partial-signing)
- Base: [`wallet_sendCalls`](https://docs.base.org/base-account/reference/core/provider-rpc-methods/wallet_sendCalls), [Batch transactions](https://docs.base.org/base-account/improve-ux/batch-transactions)
- WalletConnect: [EIP-5792 blog](https://walletconnect.com/blog/eip-5792-the-ux-breakthrough-everyone-s-ignoring), [Solana methods](https://docs.walletconnect.com/wallets/chains/solana.md)
- LI.FI: [Multi-step Solana transactions with Jito bundles](https://li.fi/knowledge-hub/how-li-fi-lands-multi-step-transactions-on-solana-with-jito-bundles), [Solana API docs](https://docs.li.fi/li.fi-api/solana)
- Bitcoin: [Xverse signMultipleTransactions](https://docs.xverse.app/sats-connect/bitcoin-methods/signmultipletransactions), [Xverse signPsbt](https://docs.xverse.app/sats-connect/bitcoin-methods/signpsbt), [Reown Bitcoin recipe](https://docs.reown.com/appkit/recipes/bitcoin-send-transaction), [Dynamic signPsbts](https://www.dynamic.xyz/docs/javascript/reference/bitcoin/sign-psbts)
- Code: `@reown/appkit-adapter-solana` and `@reown/appkit-adapter-bitcoin` 1.8.24 (`providers/*Provider.js`, `connectors/WalletStandardConnector.js`), `apps/mobile/src/lib/wallet/use-signer.ts`
