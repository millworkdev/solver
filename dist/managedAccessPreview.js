import { createHash } from "node:crypto";
import { HttpClient } from "./httpClient.js";
const path = "member-managed-pool";
const digest = /^[a-f0-9]{64}$/;
const quoteId = /^mmq_[0-9A-HJKMNP-TV-Z]{26}$/;
const requestId = /^mpr_[0-9A-HJKMNP-TV-Z]{26}$/;
export const managedOutputCheckLabel = "No customer check selected: output-presence check only";
export function matchesManagedOutcome(outcome, original) {
    return outcome.quote_id === original.quote_id && outcome.quote_sha256 === original.quote_sha256
        && outcome.input_sha256 === original.input_sha256;
}
export function isManagedRequestConflict(error) {
    return typeof error === "object" && error !== null && "status" in error && error.status === 409
        && "type" in error && typeof error.type === "string" && error.type.split("/").at(-1) === "idempotency_conflict";
}
export function requireRequestKey(key) {
    if (typeof key !== "string" || !/^[!-~]{1,128}$/.test(key) || key.includes(",") || /solverapi_member_/i.test(key)) {
        throw new Error("Pass one original request key of at most 128 visible ASCII characters.");
    }
}
function ownedRunPath(id) {
    if (typeof id !== "string" || !requestId.test(id))
        throw new Error("Pass the permanent managed request ID.");
    return `${path}/runs/${id}`;
}
export function requireManagedInput(input) {
    if (!input || Object.keys(input).some(key => !["model_id", "objective", "max_runtime_s", "max_output_tokens"].includes(key))
        || typeof input.model_id !== "string" || !input.model_id.trim() || input.model_id.length > 160
        || /[\u0000-\u001f]|solverapi_member_/i.test(input.model_id)
        || typeof input.objective !== "string" || !input.objective.trim() || input.objective.length > 4000
        || /solverapi_member_/i.test(input.objective)
        || !Number.isInteger(input.max_runtime_s) || input.max_runtime_s < 1 || input.max_runtime_s > 30
        || !Number.isInteger(input.max_output_tokens) || input.max_output_tokens < 1 || input.max_output_tokens > 128) {
        throw new Error("Pass a model ID and text objective, runtime of 1–30 seconds, and 1–128 output tokens. Managed access only offers its built-in output-presence check.");
    }
}
function validateClose(input) {
    if (!input || Object.keys(input).some(key => !["quote_id", "quote_sha256", "input_sha256"].includes(key))
        || !quoteId.test(input.quote_id) || !digest.test(input.quote_sha256) || !digest.test(input.input_sha256)) {
        throw new Error("Pass the original quote ID and digests to close the original managed request.");
    }
}
export function managedOriginalQuote(quoted) {
    const original = { quote_id: quoted?.quote?.quote_id, quote_sha256: quoted?.quote_sha256,
        input_sha256: quoted?.quote?.input_sha256 };
    validateClose(original);
    return original;
}
function canonicalQuoteBytes(value) {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(canonicalQuoteBytes).join(",")}]`;
    const object = value;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalQuoteBytes(object[key])}`).join(",")}}`;
}
export function verifyManagedQuote(quoted, input) {
    const original = managedOriginalQuote(quoted);
    if (input !== undefined) {
        requireManagedInput(input);
        matchInput(quoted, input);
    }
    if (createHash("sha256").update(canonicalQuoteBytes(quoted.quote), "utf8").digest("hex") !== original.quote_sha256) {
        throw new Error("Use the unmodified quote response retained for this request.");
    }
    return original;
}
function matchInput(quoted, input) {
    // These are the four original fields, ordered exactly as the server's canonical JSON hash.
    const bytes = JSON.stringify({ max_output_tokens: input.max_output_tokens, max_runtime_s: input.max_runtime_s,
        model_id: input.model_id, objective: input.objective });
    if (createHash("sha256").update(bytes, "utf8").digest("hex") !== quoted.quote.input_sha256) {
        throw new Error("Use the original objective, model, runtime and output limit from this exact quote.");
    }
}
export function isManagedMemberKey(value) {
    return typeof value === "string" && /^solverapi_member_[A-Za-z0-9_-]{43}$/.test(value);
}
/** Installed only in the private candidate. The public SDK facade does not expose this transport. */
export class ManagedAccessPreview {
    transport;
    constructor(transport) {
        this.transport = transport;
    }
    async account() {
        const account = await this.transport.request({ method: "GET", path: "account" });
        if (typeof account?.tenant_id !== "string" || !account.tenant_id
            || account.authenticated_principal_id !== null || account.balance !== null || account.billing !== null) {
            throw new Error("The configured credential did not return the safe member account projection.");
        }
        return { tenant_id: account.tenant_id };
    }
    models() {
        return this.transport.request({ method: "GET", path: `${path}/models` });
    }
    quote(input) {
        requireManagedInput(input);
        return this.transport.request({ method: "POST", path: `${path}/quotes`, body: input });
    }
    submit(input, quoted, originalKey) {
        requireRequestKey(originalKey);
        const original = verifyManagedQuote(quoted, input);
        const { quote_id, quote_sha256 } = original;
        return this.transport.request({ method: "POST", path: `${path}/runs`,
            body: { ...input, quote_id, quote_sha256 }, idempotencyKey: originalKey }).catch(async (error) => {
            if (isManagedRequestConflict(error))
                throw error;
            const recovered = await this.outcome(originalKey).catch(() => undefined);
            if (!recovered || !matchesManagedOutcome(recovered, original))
                throw error;
            const { quote_id: _quote, quote_sha256: _digest, input_sha256: _input, ...outcome } = recovered;
            return outcome;
        });
    }
    outcome(originalKey) {
        requireRequestKey(originalKey);
        return this.transport.request({ method: "GET", path: `${path}/requests`, idempotencyKey: originalKey });
    }
    close(original, originalKey) {
        requireRequestKey(originalKey);
        validateClose(original);
        return this.transport.request({ method: "POST", path: `${path}/requests/close`,
            body: original, idempotencyKey: originalKey });
    }
    status(id) {
        return this.transport.request({ method: "GET", path: ownedRunPath(id) });
    }
    result(id) {
        return this.transport.request({ method: "GET", path: `${ownedRunPath(id)}/result` });
    }
    receipt(id) {
        return this.transport.request({ method: "GET", path: `${ownedRunPath(id)}/receipt` });
    }
    cancel(id) {
        return this.transport.request({ method: "POST", path: `${ownedRunPath(id)}/cancel` });
    }
}
export function createManagedAccessPreview(options) {
    if (!isManagedMemberKey(options.apiKey))
        throw new Error("Configure the private managed client with your member key.");
    return new ManagedAccessPreview(new HttpClient({ ...options, maxRetries: options.maxRetries ?? 0 }));
}
