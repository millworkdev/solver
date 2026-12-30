/** Known values aid discovery; future server codes remain available to callers. */
type ByokBlockerCode = "access_unverified" | "binding_revoked" | "binding_rotated" | "identity_unbound" | "policy_disabled" | "authority_expired" | "price_incomplete" | "spend_bound_missing" | "capability_unverified" | "model_details_unverified" | "data_policy_unknown" | "task_unsupported" | "source_unavailable" | "profile_status_unverified" | "evidence_expired" | "snapshot_changed" | "plan_changed" | "consent_missing" | "quote_expired" | "invocation_access_unverified" | "source_profile_unproven" | "version_incompatible" | "unknown_paid" | "usage_unreliable" | "bound_exceeded" | (string & {});
interface ByokBlocker {
    code: ByokBlockerCode;
    actor: string;
    action: string;
    message: string;
    evidence_refs: string[];
}
/** Customer-facing projection, negotiated independently of legacy diagnostics. */
interface ByokCustomerAction {
    state: "listed_only" | "temporary" | "account_action" | "unset" | "excluded" | "available" | (string & {});
    code: string;
    actor: string;
    remedy: string;
    settings_path: string | null;
    contributing_causes: Array<ByokBlocker | {
        code: string;
    }>;
    access_source: string | null;
    arrived_at: string | null;
    revision: string | null;
}
/**
 * Wire shape of an RFC-7807 Problem response, per the public API contract
 * Sec8 and the backend problem response's ProblemResponseBody on the backend.
 */
export interface FieldError {
    field: string;
    message: string;
}
export interface ProblemBody {
    type: string;
    title: string;
    status: number;
    detail?: string;
    instance: string;
    errors?: FieldError[];
    retry_after_s?: number;
    reason?: "agreement_terminated" | "agreement_recovery_required" | "price_changed" | "named_verifier_result_grant_required" | "selection_changed" | "definition_changed" | "retired" | "not_ready" | "connection_stopped" | "connection_unknown" | "proposal_baseline_changed" | "proposal_content_removed";
    customer_action?: ByokCustomerAction;
    /** Additive server recovery fields, including future codes, remain available. */
    [extension: string]: unknown;
}
/**
 * Thrown for every non-2xx response. Carries the parsed Problem body
 * verbatim -- no string-parsing of `message` is ever required by a caller,
 * per the SDK documentation's Errors section.
 */
export declare class SolverApiError extends Error {
    readonly problem: ProblemBody;
    readonly type: string;
    readonly status: number;
    readonly detail?: string;
    readonly instance: string;
    readonly errors?: FieldError[];
    readonly retryAfterS?: number;
    readonly reason?: ProblemBody["reason"];
    constructor(problem: ProblemBody);
}
/**
 * Thrown when a response could not be parsed as a Problem body at all (a
 * network failure that produced no body, or a genuinely non-conformant
 * server response) -- kept distinct from SolverApiError so callers can tell
 * "the server told me it failed" apart from "something below HTTP broke".
 */
export declare class SolverApiNetworkError extends Error {
    readonly cause?: unknown;
    /** HTTP status when the response existed but its Problem body was unreadable. */
    readonly status?: number;
    constructor(message: string, cause?: unknown, status?: number);
}
