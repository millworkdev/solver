import { readFileSync } from "node:fs";
import { BillingError, digest, parseBillingRow, record } from "./billingContract.js";
/** Pins the actual installed reference reader, not an editable profile label. */
export function billingEmitterDigest() { return digest(readFileSync(new URL(import.meta.url))); }
export function assertBillingEmitter(profile) {
    if (profile.emitter_sha256 !== billingEmitterDigest())
        throw new BillingError("emitter_pin_mismatch");
}
/** Accept already content-free gateway metadata. Never persist the gateway response itself. */
export function emitBillingUsage(folder, profile, input) {
    assertBillingEmitter(profile);
    let metadata;
    let usage;
    if (profile.reader === "litellm") {
        const event = record(input, ["request_id", "start_time", "model", "credential_alias", "usage"]);
        usage = record(event.usage, ["prompt_tokens", "completion_tokens"]);
        metadata = { source_id: event.request_id, occurred_at: event.start_time, model_key: event.model, credential_ref: event.credential_alias };
    }
    else {
        const event = record(input, ["source_id", "occurred_at", "model_key", "credential_ref", "usage"]);
        usage = record(event.usage, ["input_tokens", "output_tokens"]);
        metadata = event;
    }
    if (profile.semantics !== "event" || profile.emitter_grain !== "per_request")
        throw new BillingError("reader_requires_per_request_event_profile");
    // Validate the entire event before the first write. Input numbers are refused to avoid precision loss.
    const rows = ["input", "output"].map(tokenClass => parseBillingRow({
        schema_version: "millwork.billing-row.v1", source_id: metadata.source_id, record_type: "usage", occurred_at: metadata.occurred_at,
        model_key: metadata.model_key, credential_ref: metadata.credential_ref, token_class: tokenClass,
        quantity: usage[profile.reader === "litellm" ? tokenClass === "input" ? "prompt_tokens" : "completion_tokens" : `${tokenClass}_tokens`], unit: "token",
    }, profile));
    for (const row of rows)
        folder.append(row, profile);
    return rows.length;
}
