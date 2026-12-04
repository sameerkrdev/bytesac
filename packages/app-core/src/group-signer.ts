import { ApiError } from "@repo/api-client";
import type { GroupRequest, GroupResponse, GroupSent, GroupSubmit, OperationView } from "@repo/validator";
import bs58 from "bs58";
import { legErrorInfo, sleepMs, type Signer } from "./leg-signer";
import { WalletRejectedError, WrongWalletError } from "./wallet";

export const OUTCOME_UNKNOWN = "OUTCOME_UNKNOWN";

/** What one signing group is doing (web, Solana). The machine only displays server values; it never decides an amount. */
export type GroupSignerState =
  | { kind: "idle" }
  | { kind: "quoting" }
  /** The previous batch's fee is not confirmed on chain yet; the request is repeated (spec 22 B-26). */
  | { kind: "feeConfirming" }
  | { kind: "priceMoved"; group: GroupResponse }
  | { kind: "signing"; group: GroupResponse }
  | { kind: "sending"; group: GroupResponse }
  /** Sign-and-send ended without signatures (a rejected popup): the server checks the chain for what the wallet already broadcast before anything is freed. */
  | { kind: "releasing" }
  | { kind: "done"; op: OperationView }
  | { kind: "needsAction"; op: OperationView }
  /** `details` is the API error's extra data (the SOL shortfall of `SOL_REQUIRED`, the USDC needed). */
  | { kind: "failed"; code: string; message: string; details?: unknown };

export type GroupSignerEvent =
  | { type: "reset" }
  | { type: "quoteRequested" }
  | { type: "feeConfirming" }
  | { type: "quoted"; group: GroupResponse }
  | { type: "accepted" }
  | { type: "signed" }
  | { type: "releasing" }
  | { type: "finished"; op: OperationView }
  | { type: "failed"; code: string; message: string; details?: unknown };

export const initialGroupSignerState: GroupSignerState = { kind: "idle" };

/** Which states each event may leave; anything else is ignored (a late event never rewinds the flow). */
const FROM: Record<GroupSignerEvent["type"], GroupSignerState["kind"][] | "any"> = {
  reset: "any",
  failed: "any",
  quoteRequested: "any",
  feeConfirming: ["quoting", "feeConfirming"],
  quoted: ["quoting", "feeConfirming"],
  accepted: ["priceMoved"],
  signed: ["signing"],
  releasing: ["signing", "sending"],
  finished: ["sending", "releasing"],
};

export function groupSignerReducer(state: GroupSignerState, e: GroupSignerEvent): GroupSignerState {
  const from = FROM[e.type];
  if (from !== "any" && !from.includes(state.kind)) return state;
  switch (e.type) {
    case "reset": return initialGroupSignerState;
    case "quoteRequested": return { kind: "quoting" };
    case "feeConfirming": return { kind: "feeConfirming" };
    case "quoted": return { kind: e.group.priceMoved ? "priceMoved" : "signing", group: e.group };
    case "accepted": return state.kind === "priceMoved" ? { kind: "signing", group: state.group } : state;
    case "signed": return state.kind === "signing" ? { kind: "sending", group: state.group } : state;
    case "releasing": return { kind: "releasing" };
    case "finished": return e.op.status !== "COMPLETED" && e.op.needsAction ? { kind: "needsAction", op: e.op } : { kind: "done", op: e.op };
    case "failed": return { kind: "failed", code: e.code, message: e.message, details: e.details };
  }
}

export type GroupSignerApi = {
  requestGroup(id: string, b: GroupRequest): Promise<GroupResponse>;
  submitGroup(id: string, g: string, b: GroupSubmit): Promise<OperationView>;
  claimGroup(id: string, g: string): Promise<OperationView>;
  sentGroup(id: string, g: string, b: GroupSent): Promise<OperationView>;
  releaseGroup(id: string, g: string): Promise<OperationView>;
};

const UNSUPPORTED = /not supported|unsupported|not implemented|not a function/i;

const FEE_RETRY_MS = 1_000;
/** A released sign-and-send claim is resolved from the chain once its blockhash expired (about 60 to 90 s after the quote): asked every 5 s for up to 2.5 minutes. */
const RELEASE_RETRY_MS = 5_000;
const RELEASE_RETRY_MAX = 30;
const FEE_RETRY_MAX = 60;
const feeConfirming = (err: unknown) => err instanceof ApiError && err.code === "OPERATION_IN_PROGRESS" && (err.details as { reason?: string } | undefined)?.reason === "fee_confirming";

/**
 * One chunk: quote, (accept new prices), wallet, submit. Tier `single` signs one transaction per popup (the server then forms groups of one leg, so the 40 s
 * window holds); `sign_all` one popup for the whole batch. A wallet that cannot sign a batch downgrades (`onDowngrade`) to `single` BEFORE the quote when that is
 * known, else a fresh `single` group is requested (the batch it was shown is too big to sign one by one). A cancelled popup never downgrades. Returns null when
 * the user declined new prices or the chunk failed (the state says why); nothing here resends a submitted group.
 *
 * Tier `sign_and_send`: the wallet is checked, the server claims the group BEFORE the wallet is opened, the wallet signs and broadcasts, and the signatures it
 * returns are reported. A rejection is NOT proof that nothing was broadcast: a wallet with one popup per transaction (MetaMask) sends each approved one before
 * the user rejects a later one, and the rejection loses those signatures. So a rejected or wrong-wallet popup asks the server to release, and the server
 * releases only what the chain shows never landed, records what did, and keeps the rest claimed; the release is repeated until nothing of the group is still
 * claimed ("releasing"), else the flow ends `OUTCOME_UNKNOWN` for the sweep. Any other wallet error ends `OUTCOME_UNKNOWN` with the claim kept. Never sign again
 * after that.
 *
 * The request for the next group is repeated every second, up to a minute, while the server answers that the previous fee is not confirmed yet.
 */
export async function runGroup(
  api: GroupSignerApi, signer: Signer, opId: string, dispatch: (e: GroupSignerEvent) => void,
  opts: { tier: "sign_all" | "sign_and_send" | "single"; walletName?: string; acceptNewPrices(g: GroupResponse): Promise<boolean>; onDowngrade(): void },
): Promise<OperationView | null> {
  let claimed = false;
  let group: GroupResponse | undefined;
  try {
    let tier = opts.tier;
    if (tier === "sign_all" && !signer.signSolanaAll) { opts.onDowngrade(); tier = "single"; }
    dispatch({ type: "quoteRequested" });
    const body: GroupRequest = { chain: "solana", tier, walletName: opts.walletName, idempotencyKey: crypto.randomUUID() };
    for (let n = 0; !group; n++) {
      try {
        group = await api.requestGroup(opId, body);
      } catch (err) {
        if (!feeConfirming(err) || n >= FEE_RETRY_MAX) throw err;
        dispatch({ type: "feeConfirming" });
        await sleepMs(FEE_RETRY_MS);
      }
    }
    dispatch({ type: "quoted", group });
    if (group.priceMoved) {
      if (!(await opts.acceptNewPrices(group))) { dispatch({ type: "reset" }); return null; }
      dispatch({ type: "accepted" });
    }
    const txs = group.transactions.map((t) => t.serializedBase64);
    if (tier === "sign_and_send") {
      await signer.checkSolanaWallet?.(); // a wrong wallet is refused before anything is claimed
      await api.claimGroup(opId, group.groupId);
      claimed = true;
      const signatures = await signer.signAndSendSolanaAll!(txs);
      dispatch({ type: "signed" });
      const op = await api.sentGroup(opId, group.groupId, { signatures: group.transactions.flatMap((t, i) => (signatures[i] ? [{ legId: t.legId, signature: bs58.encode(signatures[i]) }] : [])) });
      dispatch({ type: "finished", op });
      return op;
    }
    let signed: string[];
    if (tier === "single") {
      signed = [];
      for (const t of txs) signed.push(await signer.signSolana(t));
    } else {
      try {
        signed = await signer.signSolanaAll!(txs);
      } catch (err) {
        if (err instanceof WalletRejectedError || !UNSUPPORTED.test(err instanceof Error ? err.message : "")) throw err;
        opts.onDowngrade();
        return runGroup(api, signer, opId, dispatch, { ...opts, tier: "single" }); // the quoted batch is dropped by the next quote
      }
    }
    dispatch({ type: "signed" });
    const op = await api.submitGroup(opId, group.groupId, { signed: group.transactions.map((t, i) => ({ legId: t.legId, signedTx: signed[i]! })) });
    dispatch({ type: "finished", op });
    return op;
  } catch (err) {
    if (claimed && group && (err instanceof WalletRejectedError || err instanceof WrongWalletError)) {
      dispatch({ type: "releasing" });
      const op = await settleRelease(api, opId, group);
      if (!op) {
        dispatch({ type: "failed", code: OUTCOME_UNKNOWN, message: "Confirming with the network — don't sign again" });
        return null;
      }
      // Part of the batch was broadcast before the rejection: those legs are tracked, the rest wait for Continue.
      if (group.transactions.some((t) => op.legs.some((l) => l.id === t.legId && l.status !== "PLANNED"))) {
        dispatch({ type: "finished", op });
        return op;
      }
    } else if (claimed && !(err instanceof ApiError)) {
      dispatch({ type: "failed", code: OUTCOME_UNKNOWN, message: "Confirming with the network — don't sign again" });
      return null;
    }
    dispatch({ type: "failed", ...legErrorInfo(err), details: err instanceof ApiError ? err.details : undefined });
    return null;
  }
}

/**
 * Asks the server to release a sign-and-send claim until none of the group's legs is still claimed without a signature (the server frees only what the chain
 * shows never landed). Null when it is still unresolved after the retries; the server sweep then decides.
 */
async function settleRelease(api: GroupSignerApi, opId: string, group: GroupResponse): Promise<OperationView | null> {
  const ids = new Set(group.transactions.map((t) => t.legId));
  for (let n = 0; n < RELEASE_RETRY_MAX; n++) {
    if (n) await sleepMs(RELEASE_RETRY_MS);
    try {
      const op = await api.releaseGroup(opId, group.groupId);
      if (!op.legs.some((l) => ids.has(l.id) && l.status === "SUBMITTING")) return op;
    } catch {
      /* a failed request is asked again; the claim stays until the chain decides */
    }
  }
  return null;
}
