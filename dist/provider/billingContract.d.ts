export declare const BILLING_VERSION: "millwork.billing.v1";
export declare const BILLING_SCOPES: readonly ["meter:write", "earnings:read", "dispute:prepare"];
export declare const BILLING_STATES: readonly ["draft", "uploading", "checking", "awaiting_provider", "awaiting_millwork", "complete", "failed"];
export declare const BILLING_ACTIONS: readonly ["none", "resume_upload", "declare_format", "fix_and_reupload", "reexport_window", "renew_key", "await_millwork", "finance_review"];
export declare const TOKEN_CLASSES: readonly ["input", "output", "cached_input", "cache_write", "reasoning"];
export type TokenClass = typeof TOKEN_CLASSES[number];
export declare class BillingError extends Error {
    readonly code: string;
    constructor(code: string);
}
export declare function digest(bytes: string | Uint8Array): string;
export declare function canonical(value: unknown): string;
export declare function record(value: unknown, keys: readonly string[]): Record<string, unknown>;
export declare function identifier(value: unknown): value is string;
export declare function sha(value: unknown): value is string;
export declare function utc(value: unknown): value is string;
export declare function origin(value: unknown, fixture?: boolean): string;
export declare const BILLING_PRODUCTION_API_ORIGIN: string;
export declare const BILLING_PRODUCTION_DASHBOARD_ORIGIN: string;
export declare function assertBillingTransportOrigins(profile: {
    api_origin: string;
    dashboard_origin: string;
}, fixture?: boolean): void;
export interface BillingProfile {
    schema_version: typeof BILLING_VERSION;
    supplier_id: string;
    pool_account: string;
    schedule_sha256: string;
    period: string;
    billing_folder: string;
    api_origin: string;
    dashboard_origin: string;
    agent: "codex" | "claude";
    emitter_sha256: string;
    reader: "metadata_proxy" | "litellm";
    emitter_grain: "per_request" | "per_credential_aggregate" | "server_aggregate";
    settlement_basis: "postpaid" | "prepaid";
    semantics: "event" | "snapshot";
    source_revision: number;
    finalization_lag_seconds: number;
    coverage_exclusion_tokens: string;
    tariff: {
        currency: "USD";
        unit: "token";
        model_key: string;
        classes: Array<{
            token_class: TokenClass;
            usd_per_million: string;
        }>;
    };
}
export declare function parseBillingProfile(value: unknown, fixture?: boolean): BillingProfile;
export interface BillingRow {
    schema_version: "millwork.billing-row.v1";
    source_id: string;
    record_type: "usage" | "retraction" | "snapshot";
    occurred_at: string;
    model_key: string;
    credential_ref: string;
    token_class: TokenClass;
    quantity: string;
    unit: "token";
}
export declare function parseBillingRow(value: unknown, profile: BillingProfile): BillingRow;
export interface BillingChunk {
    index: number;
    name: string;
    sha256: string;
    bytes: number;
    rows: number;
}
export interface BillingManifest {
    schema_version: typeof BILLING_VERSION;
    supplier_id: string;
    period: string;
    schedule_sha256: string;
    profile_sha256: string;
    source_sha256: string;
    source_revision: number;
    supersedes_manifest_sha256: string | null;
    semantics: BillingProfile["semantics"];
    emitter_grain: BillingProfile["emitter_grain"];
    settlement_basis: BillingProfile["settlement_basis"];
    finalization_lag_seconds: number;
    coverage_exclusion_tokens: string;
    row_count: number;
    totals: Partial<Record<TokenClass, string>>;
    chunks: BillingChunk[];
}
export interface BillingStatus {
    schema_version: typeof BILLING_VERSION;
    sync_id: string;
    manifest_sha256: string;
    state: typeof BILLING_STATES[number];
    next_actor: "provider" | "operator" | "none";
    next_action: typeof BILLING_ACTIONS[number];
    observed_at: string;
    checkpoint: {
        next_chunk: number;
        sha256: string;
    };
}
export declare const BILLING_STATUS_SCHEMA: {
    readonly type: "object";
    readonly additionalProperties: false;
    readonly required: readonly ["schema_version", "sync_id", "manifest_sha256", "state", "next_actor", "next_action", "observed_at", "checkpoint"];
    readonly properties: {
        readonly schema_version: {
            readonly const: "millwork.billing.v1";
        };
        readonly sync_id: {
            readonly type: "string";
            readonly pattern: "^sync_[A-Za-z0-9_-]{1,100}$";
        };
        readonly manifest_sha256: {
            readonly type: "string";
            readonly pattern: "^[a-f0-9]{64}$";
        };
        readonly state: {
            readonly enum: readonly ["draft", "uploading", "checking", "awaiting_provider", "awaiting_millwork", "complete", "failed"];
        };
        readonly next_actor: {
            readonly enum: readonly ["provider", "operator", "none"];
        };
        readonly next_action: {
            readonly enum: readonly ["none", "resume_upload", "declare_format", "fix_and_reupload", "reexport_window", "renew_key", "await_millwork", "finance_review"];
        };
        readonly observed_at: {
            readonly type: "string";
            readonly format: "date-time";
        };
        readonly checkpoint: {
            readonly type: "object";
            readonly additionalProperties: false;
            readonly required: readonly ["next_chunk", "sha256"];
            readonly properties: {
                readonly next_chunk: {
                    readonly type: "integer";
                    readonly minimum: 0;
                };
                readonly sha256: {
                    readonly type: "string";
                    readonly pattern: "^[a-f0-9]{64}$";
                };
            };
        };
    };
};
export declare function parseBillingStatus(value: unknown): BillingStatus;
export interface BillingCompanionScope {
    source_ref: string | null;
    candidate_digest: string | null;
}
export interface BillingCompanionReadout {
    profile: 'millwork.companion-dispatch.v1';
    dispatch_id: string;
    supplier_id: string;
    period: string;
    manifest_sha256: string;
    profile_sha256: string;
    source_revision: number;
    row_count: number;
    expires_at: string;
    state: 'awaiting_confirmation' | 'confirmed' | 'cancelled' | 'started';
    sync_id: string | null;
}
export interface BillingCompanionOptions {
    dispatchId?: string;
    scope?: BillingCompanionScope;
    /** Observation only. The SDK has no human review/confirmation operation. */
    onPending?: (readout: Readonly<BillingCompanionReadout>) => void | Promise<void>;
}
export declare const COMPANION_PATH = "/v1/providers/meter/jobs/companion-dispatches";
export declare function companionId(value: string): string;
export declare function companionScope(value?: BillingCompanionScope): Readonly<BillingCompanionScope>;
/** Exact source-only readout: no URL, token, principal, credential, raw path,
 * arbitrary activity or model-provided authority is accepted. */
export declare function parseCompanionReadout(value: unknown, manifest: BillingManifest, manifestSha: string, id?: string): BillingCompanionReadout;
declare const DISPUTE_DRAFT_VERSION = "millwork.supplier-dispute-draft.v1";
declare const DISPUTE_REASONS: readonly ["missing_usage", "incorrect_usage", "incorrect_price", "incorrect_credit"];
export interface BillingDisputeDraft {
    schema_version: typeof DISPUTE_DRAFT_VERSION;
    issue_id: string;
    issue_revision: number;
    root_period: string;
    line_id: string;
    reason: typeof DISPUTE_REASONS[number];
    source_ref: string;
    source_revision: number;
    manifest_sha256: string;
}
export declare function parseBillingDisputeDraft(value: unknown): BillingDisputeDraft;
export declare function parseBillingDisputePreparation(value: unknown, original: BillingDisputeDraft): {
    state: "prepared";
    draft: BillingDisputeDraft;
    filing_deadline: string | null;
    next_actor: "provider";
    next_action: "review_and_file";
};
export {};
