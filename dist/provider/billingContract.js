import { createHash } from "node:crypto";
export const BILLING_VERSION = "millwork.billing.v1";
export const BILLING_SCOPES = ["meter:write", "earnings:read", "dispute:prepare"];
export const BILLING_STATES = ["draft", "uploading", "checking", "awaiting_provider", "awaiting_millwork", "complete", "failed"];
export const BILLING_ACTIONS = ["none", "resume_upload", "declare_format", "fix_and_reupload", "reexport_window", "renew_key", "await_millwork", "finance_review"];
export const TOKEN_CLASSES = ["input", "output", "cached_input", "cache_write", "reasoning"];
const SENSITIVE_IDENTIFIER = /solverapi_|sk-|bearer|password|secret/i;
const IDLE_CAPACITY_FIELD = /idle/i;
const COMMITTED_CAPACITY_FIELD = /committed/i;
export class BillingError extends Error {
    code;
    constructor(code) {
        super(code);
        this.code = code;
        this.name = "BillingError";
    }
}
export function digest(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
export function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object")
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
    return JSON.stringify(value);
}
export function record(value, keys) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length
        || keys.some(key => !Object.hasOwn(value, key)))
        throw new BillingError("invalid_billing_fields");
    return value;
}
export function identifier(value) {
    return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(value)
        && !SENSITIVE_IDENTIFIER.test(value);
}
export function sha(value) { return typeof value === "string" && /^[a-f0-9]{64}$/.test(value); }
export function utc(value) {
    return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
        && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
export function origin(value, fixture = false) {
    if (typeof value !== "string" || /solverapi_|sk-[A-Za-z0-9_-]{16,}/i.test(value))
        throw new BillingError("invalid_approved_origin");
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new BillingError("invalid_approved_origin");
    }
    if (url.origin !== value || url.username || url.password || !(url.protocol === "https:"
        || fixture && url.protocol === "http:" && url.hostname === "127.0.0.1"))
        throw new BillingError("invalid_approved_origin");
    return value;
}
// Canonical published coordinates; the SDK regression checks shared CLI agreement.
// The billing folder cannot nominate a new credential destination.
export const BILLING_PRODUCTION_API_ORIGIN = new URL("https://api.getmillwork.dev/v1").origin;
export const BILLING_PRODUCTION_DASHBOARD_ORIGIN = new URL("https://app.getmillwork.dev/keys").origin;
export function assertBillingTransportOrigins(profile, fixture = false) {
    const api = origin(profile.api_origin, fixture), dashboard = origin(profile.dashboard_origin, fixture);
    if (api === BILLING_PRODUCTION_API_ORIGIN && dashboard === BILLING_PRODUCTION_DASHBOARD_ORIGIN)
        return;
    if (fixture && new URL(api).protocol === "http:" && new URL(api).hostname === "127.0.0.1"
        && new URL(dashboard).protocol === "http:" && new URL(dashboard).hostname === "127.0.0.1")
        return;
    throw new BillingError("approved_origin_mismatch");
}
const PROFILE_KEYS = ["schema_version", "supplier_id", "pool_account", "schedule_sha256", "period", "billing_folder", "api_origin", "dashboard_origin", "agent", "emitter_sha256", "reader", "emitter_grain", "settlement_basis", "semantics", "source_revision", "finalization_lag_seconds", "coverage_exclusion_tokens", "tariff"];
export function parseBillingProfile(value, fixture = false) {
    // Capacity remains in the legacy lane even when all other input is valid.
    const capacity = (node) => {
        if (!node || typeof node !== "object")
            return;
        for (const [key, child] of Object.entries(node)) {
            if (/(?:idle|committed|minimum)/i.test(key))
                throw new BillingError(`legacy_capacity_${IDLE_CAPACITY_FIELD.test(key) ? "idle" : COMMITTED_CAPACITY_FIELD.test(key) ? "committed" : "minimum"}_field`);
            capacity(child);
        }
    };
    capacity(value);
    const data = record(value, PROFILE_KEYS);
    if (data.schema_version !== BILLING_VERSION || !identifier(data.supplier_id) || !identifier(data.pool_account)
        || !sha(data.schedule_sha256) || !sha(data.emitter_sha256) || typeof data.period !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(data.period)
        || typeof data.billing_folder !== "string" || !/^\/[A-Za-z0-9_./ -]{1,500}$/.test(data.billing_folder) || /solverapi_|sk-[A-Za-z0-9_-]{16,}/i.test(data.billing_folder)
        || data.billing_folder.split("/").some(part => part === ".." || part.startsWith(".") && part !== "")
        || !["codex", "claude"].includes(String(data.agent)) || !["metadata_proxy", "litellm"].includes(String(data.reader))
        || !["per_request", "per_credential_aggregate", "server_aggregate"].includes(String(data.emitter_grain))
        || !["postpaid", "prepaid"].includes(String(data.settlement_basis)) || !["event", "snapshot"].includes(String(data.semantics))
        || !Number.isSafeInteger(data.source_revision) || Number(data.source_revision) < 1
        || !Number.isSafeInteger(data.finalization_lag_seconds) || Number(data.finalization_lag_seconds) < 0 || Number(data.finalization_lag_seconds) > 2592000
        || typeof data.coverage_exclusion_tokens !== "string" || !/^(0|[1-9]\d{0,29})$/.test(data.coverage_exclusion_tokens))
        throw new BillingError("invalid_billing_profile");
    origin(data.api_origin, fixture);
    origin(data.dashboard_origin, fixture);
    const tariff = record(data.tariff, ["currency", "unit", "model_key", "classes"]);
    if (tariff.currency !== "USD" || tariff.unit !== "token" || !identifier(tariff.model_key) || !Array.isArray(tariff.classes)
        || tariff.classes.length < 1 || tariff.classes.length > TOKEN_CLASSES.length)
        throw new BillingError("invalid_tariff");
    const seen = new Set();
    for (const candidate of tariff.classes) {
        const item = record(candidate, ["token_class", "usd_per_million"]);
        if (!TOKEN_CLASSES.includes(item.token_class) || seen.has(item.token_class)
            || typeof item.usd_per_million !== "string" || !/^(0|[1-9]\d{0,11})(\.\d{1,12})?$/.test(item.usd_per_million))
            throw new BillingError("invalid_tariff");
        seen.add(item.token_class);
    }
    return data;
}
export function parseBillingRow(value, profile) {
    const data = record(value, ["schema_version", "source_id", "record_type", "occurred_at", "model_key", "credential_ref", "token_class", "quantity", "unit"]);
    if (data.schema_version !== "millwork.billing-row.v1" || !identifier(data.source_id) || !utc(data.occurred_at)
        || data.occurred_at.slice(0, 7) !== profile.period || data.model_key !== profile.tariff.model_key || data.credential_ref !== profile.pool_account
        || !profile.tariff.classes.some(row => row.token_class === data.token_class) || data.unit !== "token"
        || typeof data.quantity !== "string" || !/^-?(0|[1-9]\d{0,29})$/.test(data.quantity) || data.quantity === "-0"
        || (profile.semantics === "snapshot" ? data.record_type !== "snapshot" || data.quantity.startsWith("-")
            : !["usage", "retraction"].includes(String(data.record_type)) || (data.record_type === "retraction") !== data.quantity.startsWith("-")))
        throw new BillingError("invalid_billing_row");
    return data;
}
export const BILLING_STATUS_SCHEMA = {
    type: "object", additionalProperties: false,
    required: ["schema_version", "sync_id", "manifest_sha256", "state", "next_actor", "next_action", "observed_at", "checkpoint"],
    properties: { schema_version: { const: BILLING_VERSION }, sync_id: { type: "string", pattern: "^sync_[A-Za-z0-9_-]{1,100}$" },
        manifest_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" }, state: { enum: BILLING_STATES }, next_actor: { enum: ["provider", "operator", "none"] },
        next_action: { enum: BILLING_ACTIONS }, observed_at: { type: "string", format: "date-time" }, checkpoint: { type: "object", additionalProperties: false,
            required: ["next_chunk", "sha256"], properties: { next_chunk: { type: "integer", minimum: 0 }, sha256: { type: "string", pattern: "^[a-f0-9]{64}$" } } } },
};
export function parseBillingStatus(value) {
    const data = record(value, BILLING_STATUS_SCHEMA.required);
    const checkpoint = record(data.checkpoint, ["next_chunk", "sha256"]);
    if (data.schema_version !== BILLING_VERSION || typeof data.sync_id !== "string" || !/^sync_[A-Za-z0-9_-]{1,100}$/.test(data.sync_id)
        || !sha(data.manifest_sha256) || !BILLING_STATES.includes(data.state)
        || !["provider", "operator", "none"].includes(String(data.next_actor)) || !BILLING_ACTIONS.includes(data.next_action)
        || !utc(data.observed_at) || !Number.isSafeInteger(checkpoint.next_chunk) || Number(checkpoint.next_chunk) < 0 || !sha(checkpoint.sha256)
        || (data.state === "complete" && (data.next_actor !== "none" || data.next_action !== "none")))
        throw new BillingError("invalid_job_status");
    return data;
}
export const COMPANION_PATH = '/v1/providers/meter/jobs/companion-dispatches';
export function companionId(value) {
    if (!/^[a-f0-9]{48}$/.test(value))
        throw new BillingError('invalid_companion_id');
    return value;
}
export function companionScope(value = { source_ref: null, candidate_digest: null }) {
    const data = record(value, ['source_ref', 'candidate_digest']);
    if ((data.source_ref === null) !== (data.candidate_digest === null)
        || data.source_ref !== null && (typeof data.source_ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/.test(data.source_ref))
        || data.candidate_digest !== null && !sha(data.candidate_digest))
        throw new BillingError('invalid_companion_scope');
    return Object.freeze({ source_ref: data.source_ref, candidate_digest: data.candidate_digest });
}
/** Exact source-only readout: no URL, token, principal, credential, raw path,
 * arbitrary activity or model-provided authority is accepted. */
export function parseCompanionReadout(value, manifest, manifestSha, id) {
    const data = record(value, ['profile', 'dispatch_id', 'supplier_id', 'period', 'manifest_sha256', 'profile_sha256',
        'source_revision', 'row_count', 'expires_at', 'state', 'sync_id']);
    if (data.profile !== 'millwork.companion-dispatch.v1' || typeof data.dispatch_id !== 'string'
        || !/^[a-f0-9]{48}$/.test(data.dispatch_id) || id !== undefined && data.dispatch_id !== id
        || data.supplier_id !== manifest.supplier_id || data.period !== manifest.period || data.manifest_sha256 !== manifestSha
        || data.profile_sha256 !== manifest.profile_sha256 || data.source_revision !== manifest.source_revision
        || data.row_count !== manifest.row_count || !utc(data.expires_at)
        || !['awaiting_confirmation', 'confirmed', 'cancelled', 'started'].includes(String(data.state))
        || (data.state === 'started' ? typeof data.sync_id !== 'string' || !/^sync_[A-Za-z0-9_-]{1,100}$/.test(data.sync_id) : data.sync_id !== null)) {
        throw new BillingError('invalid_companion_status');
    }
    return data;
}
function closedDisputeRecord(value, keys) {
    if (value && typeof value === "object" && Object.getOwnPropertySymbols(value).length)
        throw new BillingError("invalid_correction_fields");
    return record(value, keys);
}
const DISPUTE_DRAFT_VERSION = "millwork.supplier-dispute-draft.v1";
const DISPUTE_REASONS = ["missing_usage", "incorrect_usage", "incorrect_price", "incorrect_credit"];
function disputeText(value, pattern) {
    if (typeof value !== "string" || !pattern.test(value))
        throw new BillingError("invalid_dispute_draft");
    return value;
}
function disputeRevision(value) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
        throw new BillingError("invalid_dispute_draft");
    return value;
}
export function parseBillingDisputeDraft(value) {
    const draft = closedDisputeRecord(value, ["schema_version", "issue_id", "issue_revision", "root_period",
        "line_id", "reason", "source_ref", "source_revision", "manifest_sha256"]);
    const reason = DISPUTE_REASONS.find(candidate => candidate === draft.reason);
    const sourceRef = disputeText(draft.source_ref, /^[A-Za-z0-9_-]{1,128}$/);
    if (draft.schema_version !== DISPUTE_DRAFT_VERSION || !reason || !sha(draft.manifest_sha256)
        || /^(?:solverapi_[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{16,})$/i.test(sourceRef))
        throw new BillingError("invalid_dispute_draft");
    return {
        schema_version: DISPUTE_DRAFT_VERSION, issue_id: disputeText(draft.issue_id, /^ssi_[A-Za-z0-9]{1,128}$/),
        issue_revision: disputeRevision(draft.issue_revision), root_period: disputeText(draft.root_period, /^[0-9]{4}-(0[1-9]|1[0-2])$/),
        line_id: disputeText(draft.line_id, /^sil_[A-Za-z0-9]{1,128}$/), reason,
        source_ref: sourceRef,
        source_revision: disputeRevision(draft.source_revision), manifest_sha256: draft.manifest_sha256,
    };
}
export function parseBillingDisputePreparation(value, original) {
    const packet = closedDisputeRecord(value, ["state", "draft", "filing_deadline", "next_actor", "next_action"]);
    const draft = parseBillingDisputeDraft(packet.draft);
    const deadline = packet.filing_deadline;
    if (packet.state !== "prepared" || packet.next_actor !== "provider" || packet.next_action !== "review_and_file"
        || (deadline !== null && !utc(deadline)) || canonical(draft) !== canonical(original)) {
        throw new BillingError("invalid_dispute_preparation");
    }
    return { state: "prepared", draft, filing_deadline: deadline, next_actor: "provider", next_action: "review_and_file" };
}
