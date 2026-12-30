import { type RunAuthorizationBoundary } from "./runAuthorizationBoundary.js";
import type { DataClass, ExecutionRequest, NamedVerifierQuote, NamedVerifierQuoteRequest, TestedByokQuote, TestedByokRunApproval } from "./types.js";
import type { ByokAuthorityWire, ByokInventoryApproval, ByokQuoteWire } from "./modelInventory.js";
export { readCheckFeedback } from "./checkFeedback.js";
export type { CheckFeedback } from "./checkFeedback.js";
export { checkUnavailableDocument, runCheckFields, settleRunCheck } from "./checkSelection.js";
export type { CheckRecord, CheckSelection, SettledRunCheck } from "./checkSelection.js";
declare const ONE_RUN_APPROVAL_BRAND: unique symbol;
declare const ONE_RUN_APPROVAL_SCHEMA = "millwork.one-run-approval/v1";
export type RunAccessLane = "byok" | "millwork_pool";
/** Shared by CLI and MCP; none of these codes grants spending authority. */
export declare const testedByokPrecheckCodes: readonly ["insufficient_credit", "payment_unavailable", "billing_unavailable", "quote_unavailable", "price_changed"];
export type TestedByokPrecheckCode = typeof testedByokPrecheckCodes[number];
export declare class TestedByokPrecheckError extends Error {
    readonly code: TestedByokPrecheckCode;
    constructor(code: TestedByokPrecheckCode, message: string);
}
export declare const MANAGED_POOL_QUOTE_REQUIRED = "managed_pool_quote_required";
export declare function managedPoolQuoteRequiredDocument(): {
    state: string;
    refusal_code: string;
    detail: string;
    next_action: {
        type: string;
        detail: string;
    };
};
export declare function testedByokPrecheckDocument(error: TestedByokPrecheckError): {
    state: string;
    refusal_code: "price_changed" | "insufficient_credit" | "payment_unavailable" | "billing_unavailable" | "quote_unavailable";
    detail: string;
    next_action: {
        type: string;
        detail: string;
    };
};
export interface TestedByokFundingAccount {
    balance?: {
        balance_usd?: unknown;
    } | null;
    billing?: {
        payment_unavailable_reason?: unknown;
    } | null;
}
/** A refusal only: read the settled balance before requesting a new approval. */
export declare function assertTestedByokFunding(account: TestedByokFundingAccount, feeUsd: unknown): void;
/** Bind to the server's exact quote; never silently replace an approved price. */
export declare function testedByokRunConsent(request: ExecutionRequest, deploymentId: string, quote: TestedByokQuote): {
    model_deployment_id: string;
    provider_usage_budget_usd: number;
    price_approval_sha256: string;
};
/** Reprice the original request on the server. Keep its original quote token for exact HTTP replay. */
export declare function namedVerifierQuoteInput(request: ExecutionRequest, replayKey: string): NamedVerifierQuoteRequest;
export declare function checkedNamedVerifierQuote(request: ExecutionRequest, quote: NamedVerifierQuote): number;
export declare function requireCurrentNamedVerifierApproval(approval: TestedByokRunApproval | undefined): void;
/** Check the original execute plan and quote; this never plans, renews or grants permission. */
export declare function inventoryRunConsent(request: ExecutionRequest, authority: ByokAuthorityWire, quote: ByokQuoteWire): ByokInventoryApproval;
/** A partial cost is not a settled invoice. Unknown exposure keeps the original reservation. */
export declare function settledReceiptCharge(receipt: unknown): number | null;
interface ManagedQuoteApprovalBinding {
    quote_id: string;
    quote_sha256: string;
    input_sha256: string;
}
export interface RunAdmissionContext {
    account_id: string;
    request: ExecutionRequest;
    arm_id: string;
    provider_id: string;
    access_lane: RunAccessLane;
    platform_fee_usd: number | null;
    managed_quote?: ManagedQuoteApprovalBinding;
}
export interface RunRequestPreview {
    request_hash: string;
    account_id: string;
    task: ExecutionRequest["task"];
    verifier_id: string;
    /** Present only when the run names an exact check definition. */
    verifier_hash?: string;
    arm_id: string;
    provider_id: string;
    access_lane: RunAccessLane;
    policy: ExecutionRequest["policy"];
    model_budget_usd: number;
    platform_fee_usd: number | null;
    declared_maximum_usd: number | null;
    tested_byok?: TestedByokRunApproval;
    byok_inventory?: ByokInventoryApproval;
    managed_quote?: ManagedQuoteApprovalBinding;
}
export interface StandingRunAuthorization {
    authorization_id: string;
    coverage: {
        account_id: string;
        verifier_ids: string[];
        arm_ids: string[];
        provider_ids: string[];
        access_lanes: RunAccessLane[];
        policy: {
            data_classes: DataClass[];
            max_runtime_s: number;
            on_eval?: Array<"gate" | "fallback" | "repair_retry">;
        };
    };
    per_run_cap_usd: number;
    lifetime_cap_usd: number;
    expires_at: string;
    revoked_at?: string | null;
}
export interface RecordedRunCheck {
    verifier_id: string;
    verifier_hash: string;
}
/** The settings one run was sent with. They rebuild the original request after
 * the current model, price or limits changed. Never the task text. */
export interface RecordedRunTerms {
    account_id: string;
    arm_id: string;
    provider_id: string;
    access_lane: RunAccessLane;
    policy: ExecutionRequest["policy"];
    /** Absent for a signed member quote, which the caller keeps in its own file. */
    tested_byok?: TestedByokRunApproval;
}
/** What this machine recorded about a run that was already sent. */
export interface RecordedRun {
    /** The check sent with it, or null when it recorded none. */
    check: RecordedRunCheck | null;
    /** Null for a run recorded by an older client. */
    terms: RecordedRunTerms | null;
    execution_id: string | null;
    /** Its outcome is unknown and the server no longer recognizes its request
     * key, so sending it again could start a second run. */
    replay_window_closed: boolean;
}
export interface OneRunApproval {
    kind: "one_run";
    approved_request_hash: string;
    /** The replay identity the host approved. One approval buys one submission. */
    approved_replay_key: string;
    /**
     * The instant the host's approval stops being an approval. It travels with
     * the capability because reading and admitting are two exported calls: a
     * caller can read before expiry, hold the value, and admit afterwards, so
     * the window has to be re-checked where a new run is actually started.
     */
    approved_not_after: string;
    readonly [ONE_RUN_APPROVAL_BRAND]: true;
}
export interface RunAdmissionGrant {
    action: "submit" | "replay" | "inspect";
    replay_key: string;
    request_hash: string;
    authorization_kind: "one_run" | "standing";
    authorization_id: string | null;
    declared_maximum_usd: number | null;
    execution_id: string | null;
}
export type RunAdmissionErrorCode = "missing_authorization" | "authorization_expired" | "authorization_revoked" | "authorization_out_of_coverage" | "charge_estimate_unavailable" | "per_run_cap_exceeded" | "aggregate_exhausted" | "approval_request_mismatch" | "approval_not_host_issued" | "approval_expired" | "replay_request_mismatch" | "replay_closed" | "replay_window_closed" | "authorization_file_invalid" | "admission_storage_insecure" | "admission_storage_unavailable";
export declare class RunAdmissionError extends Error {
    readonly code: RunAdmissionErrorCode;
    constructor(code: RunAdmissionErrorCode, message: string);
}
/** Shared by the CLI and MCP server when an unconfirmed run is too old to send again. */
export declare function replayWindowClosedDocument(replayKey: string): {
    state: "outcome_unknown";
    refusal_code: "replay_window_closed";
    detail: string;
    replay_key: string;
    next_action: {
        type: "reconcile_in_runs";
        detail: string;
    };
};
export interface RunAdmissionStoreOptions {
    /**
     * The resolved trust boundary. Only `resolveRunAuthorizationBoundary` proves
     * a real one; the store spends no effort re-deciding what that proof already
     * decided, and it can name no path the boundary did not name.
     */
    boundary: RunAuthorizationBoundary;
    now?: () => Date;
}
export declare function previewRunRequest(context: RunAdmissionContext): RunRequestPreview;
export declare function createRunReplayKey(preview: RunRequestPreview): string;
/**
 * The exact document the host writes to approve one run, and the exact place
 * it writes it. The caller may print this; it may not produce it, because the
 * directory belongs to the host principal.
 */
export declare function hostOneRunApprovalRequest(boundary: RunAuthorizationBoundary, preview: RunRequestPreview, replayKey: string): {
    approval_file: string | null;
    document: {
        schema_version: typeof ONE_RUN_APPROVAL_SCHEMA;
        account_id: string;
        request_hash: string;
        replay_key: string;
        declared_maximum_usd: number | null;
        expires_at: string;
    };
};
/**
 * Read the host's approval for exactly this request, if the host has written
 * one. Returns null when the host offers no channel or has not answered yet —
 * waiting is the caller's business, and neither waiting nor being asked in a
 * terminal is an answer.
 */
export declare function readHostOneRunApproval(boundary: RunAuthorizationBoundary, preview: RunRequestPreview, replayKey: string, now?: () => Date): Promise<OneRunApproval | null>;
export declare class RunAdmissionStore {
    private readonly boundary;
    private readonly ledgerFile;
    private readonly journalFile;
    private readonly now;
    constructor(options: RunAdmissionStoreOptions);
    /** What was already sent under this key, or undefined when nothing was. It
     * only rebuilds the original request, whose hash the host still approves. */
    recordedRun(replayKey: string): Promise<RecordedRun | undefined>;
    /** An unreadable or future time is not evidence that the key is still known. */
    private replayWindowClosed;
    /** An unconfirmed run is sent again only while the server still recognizes
     * its key. A managed quote is exempt: the server keeps that claim for good. */
    private assertReplayable;
    /** Recover a recorded execution, or explicitly replay an uncertain original
     * submission. The caller-owned amount only rebuilds the original hash: exact
     * current host approval and its read-only ledger remain authoritative. This
     * method never creates a reservation. A replay must send only the unchanged
     * request/key; the server still refuses expired inputs if it never accepted. */
    recoverAccepted(input: {
        context: RunAdmissionContext;
        replayKey: string;
        /** Callers must preserve the original body/key and server expiry checks. */
        recoverUncertain?: boolean;
    }): Promise<{
        preview: RunRequestPreview;
        grant: RunAdmissionGrant;
    } | null>;
    /**
     * Admission answers two separate questions in a fixed order, and the order
     * is the security property.
     *
     * First: may this exact request happen at all? That is decided only by the
     * host -- by an approval it wrote where this principal cannot write. Nothing
     * this process can touch contributes to that answer.
     *
     * Only then: has it already been sent? That is a local bookkeeping question,
     * answered from this process's own journal, and it can only turn an
     * already-authorized `submit` into a `replay` or an `inspect`. A journal row
     * on its own is never a grant, so planting one buys nothing: the forger is
     * left exactly where they started, needing the host's approval.
     */
    admit(input: {
        preview: RunRequestPreview;
        replayKey: string;
        oneRunApproval?: OneRunApproval;
        /** May only narrow new submissions; accepted/unknown outcomes stay recoverable. */
        beforeNewReservation?: () => void;
    }): Promise<RunAdmissionGrant>;
    markAccepted(grant: RunAdmissionGrant, executionId: string): Promise<void>;
    settle(grant: RunAdmissionGrant, chargedUsd: number): Promise<void>;
    /**
     * Settle an accepted reservation from an authoritative receipt when the
     * caller recovered through another surface (for example MCP after CLI, or
     * CLI after MCP) and therefore no longer holds the original in-memory grant.
     */
    settleAcceptedExecution(executionId: string, chargedUsd: number): Promise<boolean>;
    releaseAfterAuthoritativeRefusal(grant: RunAdmissionGrant, reason: string): Promise<void>;
    releaseClosedManagedIntent(preview: RunRequestPreview, replayKey: string, reason: string): Promise<void>;
    private readHostLedger;
    /**
     * Who says this run may happen. Exactly one answer is possible here: the
     * host's approval for this exact request and this exact replay identity.
     */
    private establishAuthority;
    /**
     * A standing authorization is a promise about many future runs, and a
     * promise with a lifetime cap is only worth the record of what has been
     * spent against it. In this profile that record is the host's ledger, which
     * this process cannot write -- so it cannot consume allowance, and a cap
     * that never advances is not a cap. Rather than pretend otherwise, standing
     * authorization admits nothing here and says why.
     *
     * The host's file is still inspected first, so a standing authorization the
     * caller could have edited, or one that is malformed, is still named as the
     * broken thing it is instead of being quietly stepped over.
     */
    private refuseStandingAuthorization;
    private updateReservation;
}
