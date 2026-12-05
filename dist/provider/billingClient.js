import { BillingError, assertBillingTransportOrigins, BILLING_VERSION, canonical, COMPANION_PATH, companionId, companionScope, digest, origin, parseBillingDisputeDraft, parseBillingDisputePreparation, parseBillingStatus, parseCompanionReadout, record, sha, } from "./billingContract.js";
import { compileBillingFolder, readSealedBillingManifest } from "./billingFolder.js";
const MAX_RATE_RETRIES = 3, MAX_RETRY_AFTER_MS = 30_000;
function retryAfterMs(value, now) {
    if (!value || value.length > 128)
        return 1000;
    const text = value.trim();
    const delay = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;
    return Number.isNaN(delay) ? 1000 : Math.min(MAX_RETRY_AFTER_MS, Math.max(0, delay));
}
function assertManifest(value, profile) {
    const item = record(value, ["schema_version", "supplier_id", "period", "schedule_sha256", "profile_sha256", "source_sha256", "source_revision", "supersedes_manifest_sha256", "semantics", "emitter_grain", "settlement_basis", "finalization_lag_seconds", "coverage_exclusion_tokens", "row_count", "totals", "chunks"]);
    if (item.schema_version !== BILLING_VERSION || item.supplier_id !== profile.supplier_id || item.period !== profile.period
        || item.schedule_sha256 !== profile.schedule_sha256 || item.profile_sha256 !== digest(canonical(profile)) || !sha(item.source_sha256)
        || item.source_revision !== profile.source_revision || item.semantics !== profile.semantics || item.emitter_grain !== profile.emitter_grain
        || item.settlement_basis !== profile.settlement_basis || item.finalization_lag_seconds !== profile.finalization_lag_seconds || item.coverage_exclusion_tokens !== profile.coverage_exclusion_tokens
        || item.supersedes_manifest_sha256 !== null && !sha(item.supersedes_manifest_sha256) || !Number.isSafeInteger(item.row_count) || Number(item.row_count) < 0
        || !Array.isArray(item.chunks) || item.chunks.length > 10000 || !item.totals || typeof item.totals !== "object" || Array.isArray(item.totals))
        throw new BillingError("invalid_billing_manifest");
    for (const [key, quantity] of Object.entries(item.totals)) {
        if (!profile.tariff.classes.some(row => row.token_class === key) || typeof quantity !== "string" || !/^-?(0|[1-9]\d{0,39})$/.test(quantity))
            throw new BillingError("invalid_billing_manifest");
    }
    let rows = 0;
    for (const [index, candidate] of item.chunks.entries()) {
        const chunk = record(candidate, ["index", "name", "sha256", "bytes", "rows"]);
        if (chunk.index !== index || chunk.name !== `chunk-${String(index).padStart(6, "0")}.jsonl` || !sha(chunk.sha256)
            || !Number.isSafeInteger(chunk.bytes) || Number(chunk.bytes) < 1 || Number(chunk.bytes) > 262144
            || !Number.isSafeInteger(chunk.rows) || Number(chunk.rows) < 1 || Number(chunk.rows) > 500)
            throw new BillingError("invalid_billing_manifest");
        rows += Number(chunk.rows);
    }
    if (rows !== item.row_count)
        throw new BillingError("invalid_billing_manifest");
    return item;
}
export class BillingClient {
    profile;
    credentials;
    options;
    endpoint;
    renewalNotice;
    constructor(profile, credentials, options = {}) {
        this.profile = profile;
        this.credentials = credentials;
        this.options = options;
        this.endpoint = origin(profile.api_origin, options.fixture);
    }
    async jsonRequest(path, body, scope = "meter:write", rateRetries = 0) {
        assertBillingTransportOrigins(this.profile, this.options.fixture);
        const environment = this.options.environment ?? process.env;
        if (environment.MILLWORK_PROVIDER_API_KEY || environment.SOLVERAPI_API_KEY || environment.MILLWORK_PROVIDER_KEY_FILE)
            throw new BillingError("environment_credential_refused");
        if (environment.MILLWORK_PROVIDER_API_URL && environment.MILLWORK_PROVIDER_API_URL !== this.endpoint)
            throw new BillingError("approved_origin_mismatch");
        const credential = this.credentials.read();
        if (!credential || !/^solverapi_scoped_[A-Za-z0-9_-]{20,200}$/.test(credential.key) || credential.api_origin !== this.endpoint
            || !Number.isFinite(Date.parse(credential.expires_at)) || Date.parse(credential.expires_at) <= (this.options.now?.() ?? Date.now())
            || !credential.scopes.includes(scope))
            throw new BillingError("renew_key");
        const remaining = Date.parse(credential.expires_at) - (this.options.now?.() ?? Date.now());
        if (remaining <= 7 * 86400000) {
            const notice = remaining <= 2 * 86400000 ? "renew_within_2_days" : "renew_within_7_days";
            if (this.renewalNotice !== notice) {
                this.renewalNotice = notice;
                this.options.onRenewalNotice?.(notice);
            }
        }
        try {
            const response = await (this.options.fetchImpl ?? globalThis.fetch)(new URL(path, this.endpoint), {
                method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(30000),
                headers: { authorization: `Bearer ${credential.key}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
                ...(body === undefined ? {} : { body: canonical(body) }),
            });
            if (scope === "meter:write" && response.status === 429 && rateRetries < MAX_RATE_RETRIES) {
                const wait = retryAfterMs(response.headers.get('retry-after'), this.options.now?.() ?? Date.now());
                await response.body?.cancel().catch(() => undefined);
                await (this.options.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))))(wait);
                // Retry only this definitive refusal, with the same path/body. The next
                // attempt revalidates the credential; uncertainty still requires status.
                return this.jsonRequest(path, body, scope, rateRetries + 1);
            }
            if (!response.ok || !response.body) {
                await response.body?.cancel().catch(() => undefined);
                throw new BillingError(response.status === 401 ? "renew_key" : "billing_request_failed");
            }
            const reader = response.body.getReader();
            const bytes = [];
            let size = 0;
            try {
                for (;;) {
                    const result = await reader.read();
                    if (result.done)
                        break;
                    size += result.value.length;
                    if (size > 16384)
                        throw new BillingError(scope === "dispute:prepare" ? "invalid_dispute_preparation" : "invalid_job_status");
                    bytes.push(result.value);
                }
            }
            finally {
                await reader.cancel().catch(() => undefined);
            }
            return JSON.parse(Buffer.concat(bytes).toString("utf8"));
        }
        catch (error) {
            if (error instanceof BillingError)
                throw error;
            throw new BillingError(scope === "dispute:prepare" ? "dispute_preparation_unavailable" : "billing_request_uncertain_read_status");
        }
    }
    async request(path, body) {
        return parseBillingStatus(await this.jsonRequest(path, body));
    }
    async prepareDispute(folder, value) {
        const draft = parseBillingDisputeDraft(value);
        const { profile, manifest } = readSealedBillingManifest(folder, this.options.fixture);
        if (draft.root_period !== profile.period || draft.manifest_sha256 !== digest(canonical(manifest))) {
            throw new BillingError("dispute_manifest_mismatch");
        }
        const payload = await this.jsonRequest(`/v1/providers/issued-payable/${draft.issue_id}/disputes/prepare`, draft, "dispute:prepare");
        return parseBillingDisputePreparation(payload, draft);
    }
    async status(syncId) {
        if (!/^sync_[A-Za-z0-9_-]{1,100}$/.test(syncId))
            throw new BillingError("invalid_sync_id");
        const status = await this.request(`/v1/providers/meter/jobs/${syncId}`);
        if (status.sync_id !== syncId)
            throw new BillingError("job_identity_mismatch");
        return status;
    }
    prepareSource(folder) {
        const manifest = assertManifest(folder.json("manifest.json", 4 * 1024 * 1024), this.profile);
        // Recheck provider source before any egress: a forged local manifest is never an upload allowlist.
        const checked = compileBillingFolder(folder, { fixture: this.options.fixture, ...(manifest.supersedes_manifest_sha256 ? { supersedes: manifest.supersedes_manifest_sha256 } : {}) });
        if (canonical(checked) !== canonical(manifest))
            throw new BillingError("billing_source_changed");
        const manifestSha = digest(canonical(manifest));
        const source = { source_id: this.profile.pool_account, model_key: this.profile.tariff.model_key,
            token_classes: this.profile.tariff.classes.map(item => item.token_class) };
        // Source-only draft identity belongs to the durable job, independently of
        // any assistant run. No local path, prompt, key, or model text leaves here.
        const draftSha = digest(canonical({ profile_sha256: manifest.profile_sha256, source_sha256: manifest.source_sha256, source_revision: manifest.source_revision }));
        return { manifest, start: { manifest, manifest_sha256: manifestSha, source, draft_sha256: draftSha } };
    }
    async resume(folder) {
        const prepared = this.prepareSource(folder);
        const status = await this.request('/v1/providers/meter/jobs', prepared.start);
        return this.upload(folder, prepared.manifest, status);
    }
    /** Continue a recorded job, independent of a conversation/current draft.
     * This first reads actual SS3 truth and never calls either start endpoint. */
    async resumeExisting(folder, syncId) {
        const prepared = this.prepareSource(folder), status = await this.status(syncId);
        return this.upload(folder, prepared.manifest, status);
    }
    async prepareCompanion(folder, scope) {
        const prepared = this.prepareSource(folder), binding = companionScope(scope);
        return this.prepareCompanionSource(prepared, binding);
    }
    async companionStatus(folder, dispatchId) {
        const id = companionId(dispatchId), prepared = this.prepareSource(folder);
        return parseCompanionReadout(await this.jsonRequest(COMPANION_PATH + '/' + id), prepared.manifest, prepared.start.manifest_sha256, id);
    }
    /** Read-only exact-job recovery; no consent or new job is manufactured. */
    async recoverCompanion(folder, scope) {
        return this.recoverPrepared(this.prepareSource(folder), companionScope(scope));
    }
    async resumeCompanion(folder, dispatchId, scope) {
        const prepared = this.prepareSource(folder), binding = companionScope(scope);
        const observed = await this.observeCompanion(prepared, companionId(dispatchId), binding);
        const current = this.prepareAfterWait(folder, prepared);
        return 'job' in observed ? this.upload(folder, current.manifest, observed.job)
            : this.continueCompanion(folder, current, binding, observed.pending);
    }
    /** Bounded waiting, with no confirm method or normal-start fallback. An
     * interruption pauses this companion; host Cancel is the human operation. */
    async dispatchCompanion(folder, options = {}) {
        const prepared = this.prepareSource(folder), binding = companionScope(options.scope);
        const startedAt = this.options.now?.() ?? Date.now();
        let observed = options.dispatchId === undefined
            ? { pending: await this.prepareCompanionSource(prepared, binding) }
            : await this.observeCompanion(prepared, companionId(options.dispatchId), binding);
        for (let polls = 0; polls <= 300; polls++) {
            if ('job' in observed)
                return this.upload(folder, this.prepareAfterWait(folder, prepared).manifest, observed.job);
            const pending = observed.pending;
            if (pending.state === 'cancelled')
                throw new BillingError('companion_cancelled');
            const deadline = Math.min(startedAt + 300_000, Date.parse(pending.expires_at));
            const remaining = deadline - (this.options.now?.() ?? Date.now());
            if (remaining <= 0 || polls === 300)
                throw new BillingError('companion_confirmation_expired');
            if (pending.state !== 'awaiting_confirmation')
                return this.continueCompanion(folder, this.prepareAfterWait(folder, prepared), binding, pending);
            await options.onPending?.({ ...pending });
            await (this.options.wait ?? (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))))(Math.min(1000, remaining));
            observed = await this.observeCompanion(prepared, pending.dispatch_id, binding);
        }
        throw new BillingError('companion_confirmation_expired');
    }
    prepareAfterWait(folder, previous) {
        const current = this.prepareSource(folder);
        if (canonical(current.start) !== canonical(previous.start))
            throw new BillingError('billing_source_changed');
        return current;
    }
    async prepareCompanionSource(prepared, scope) {
        return parseCompanionReadout(await this.jsonRequest(COMPANION_PATH, { start: prepared.start, ...scope }), prepared.manifest, prepared.start.manifest_sha256);
    }
    async recoverPrepared(prepared, scope) {
        const status = await this.request(COMPANION_PATH + '/recover', { start: prepared.start, ...scope });
        this.boundStatus(prepared.manifest, status, status.sync_id);
        return status;
    }
    async observeCompanion(prepared, id, scope) {
        try {
            return { pending: parseCompanionReadout(await this.jsonRequest(COMPANION_PATH + '/' + id), prepared.manifest, prepared.start.manifest_sha256, id) };
        }
        catch (error) {
            if (!(error instanceof BillingError) || !['billing_request_failed', 'billing_request_uncertain_read_status'].includes(error.code))
                throw error;
            return { job: await this.recoverPrepared(prepared, scope) }; // Reads only; unknown consent cannot create a job.
        }
    }
    async continueCompanion(folder, prepared, scope, pending) {
        if (pending.state === 'cancelled')
            throw new BillingError('companion_cancelled');
        if (pending.state === 'awaiting_confirmation')
            throw new BillingError('companion_confirmation_required');
        if (pending.state === 'started')
            return this.upload(folder, prepared.manifest, await this.status(pending.sync_id));
        let status;
        try {
            status = await this.request(COMPANION_PATH + '/' + pending.dispatch_id + '/start', prepared.start);
        }
        catch (error) {
            if (!(error instanceof BillingError) || error.code !== 'billing_request_uncertain_read_status')
                throw error;
            status = await this.recoverPrepared(prepared, scope);
        }
        return this.upload(folder, prepared.manifest, status);
    }
    boundStatus(manifest, current, identity) {
        const manifestSha = digest(canonical(manifest));
        if (current.sync_id !== identity || current.manifest_sha256 !== manifestSha || current.checkpoint.next_chunk > manifest.chunks.length
            || current.checkpoint.sha256 !== digest(canonical({ manifest_sha256: manifestSha, next_chunk: current.checkpoint.next_chunk })))
            throw new BillingError('checkpoint_identity_mismatch');
    }
    async upload(folder, manifest, initial) {
        let status = initial;
        const manifestSha = digest(canonical(manifest));
        const identity = status.sync_id;
        const bound = (current) => this.boundStatus(manifest, current, identity);
        const uploadPrescribed = (current) => ["draft", "uploading"].includes(current.state)
            && current.next_actor === "provider" && current.next_action === "resume_upload";
        bound(status);
        if (!uploadPrescribed(status))
            return status;
        for (let index = status.checkpoint.next_chunk; index < manifest.chunks.length; index++) {
            const chunk = manifest.chunks[index];
            const bytes = folder.read(chunk.name);
            if (bytes.length !== chunk.bytes || digest(bytes) !== chunk.sha256)
                throw new BillingError("chunk_digest_mismatch");
            status = await this.request(`/v1/providers/meter/jobs/${identity}/chunks/${index}`, {
                manifest_sha256: manifestSha, checkpoint_sha256: status.checkpoint.sha256, chunk_sha256: chunk.sha256, ndjson: bytes.toString("utf8"),
            });
            bound(status);
            if (!uploadPrescribed(status))
                return status;
            if (status.checkpoint.next_chunk !== index + 1)
                throw new BillingError("checkpoint_did_not_advance");
        }
        status = await this.request(`/v1/providers/meter/jobs/${identity}/seal`, { manifest_sha256: manifestSha, checkpoint_sha256: status.checkpoint.sha256 });
        bound(status);
        return status;
    }
}
