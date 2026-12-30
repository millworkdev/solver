import { SolverApiError, SolverApiNetworkError } from "./errors.js";
function checkedStopChoice(choice) {
    if (choice.kind === "no_expiration" && Object.keys(choice).length === 1)
        return { kind: choice.kind };
    if (choice.kind === "preset_days" && Object.keys(choice).length === 2 && [30, 90, 180, 365].includes(choice.days)) {
        return { kind: choice.kind, days: choice.days };
    }
    if (choice.kind === "calendar_date" && Object.keys(choice).length === 3
        && /^\d{4}-\d{2}-\d{2}$/.test(choice.date) && typeof choice.time_zone === "string" && choice.time_zone.length > 0) {
        return { kind: choice.kind, date: choice.date, time_zone: choice.time_zone };
    }
    throw new TypeError("Invalid verifier stop choice");
}
function refusal(error, connection) {
    if (error instanceof SolverApiError) {
        if (error.status === 401 || error.status === 403)
            throw error;
        if (error.status < 500 && error.status !== 408 && error.status !== 429) {
            return { state: "refused", next_action: "inspect", connection,
                error: { status: error.status, title: error.message } };
        }
        return null;
    }
    if (error instanceof SolverApiNetworkError) {
        if (error.status === 401 || error.status === 403)
            throw error;
        if (error.status !== undefined && error.status < 500 && error.status !== 408 && error.status !== 429) {
            return { state: "refused", next_action: "inspect", connection,
                error: { status: error.status, title: `HTTP ${error.status}: unreadable Problem response` } };
        }
        return null;
    }
    throw error;
}
/** What one connection read proves about the key of one private page. Anything
 *  it does not prove is unknown. `rememberedHandle` is the key this setup is
 *  already known to have saved. All clients share this rule and its case table. */
export function privateKeyState(view, now, rememberedHandle) {
    const recordUnreadable = view.last_operation?.status !== undefined;
    const last = recordUnreadable ? null : view.last_operation;
    const recorded = typeof last?.resulting_state?.handle === "string" ? last.resulting_state.handle : undefined;
    const inUse = (handle) => handle !== undefined && view.status === "active" && view.handle === handle;
    if (last?.kind === "promote" && last.phase === "committed")
        return inUse(recorded) ? "connected" : "completed";
    if (view.status === "unknown")
        return "unknown";
    const own = last?.kind === "stage" ? recorded ?? rememberedHandle : rememberedHandle;
    if (own !== undefined) {
        if (view.pending_key?.handle === own)
            return "waiting";
        if (inUse(own))
            return "connected";
        if (view.last_test?.outcome === "failed" && view.last_test.handle === own)
            return "failed";
        return recordUnreadable ? "unknown" : "replaced";
    }
    if (last?.kind !== "intent" || last.phase !== "created")
        return "unknown";
    const expiresAt = Date.parse(String(last.resulting_state?.expires_at));
    if (Number.isNaN(expiresAt) || typeof last.generation !== "number" || typeof view.generation !== "number")
        return "unknown";
    return expiresAt <= now || last.generation !== view.generation ? "closed" : "open";
}
function lifecycleOutcome(state, connection) {
    switch (state) {
        case "connected":
        case "completed": return { state: "done", next_action: null, connection };
        case "failed": return { state: "test_failed", next_action: "start_again", connection };
        case "waiting": return { state: "pending", next_action: "resume", connection };
        case "open": return { state: "action_required", next_action: "enter_key", connection };
        case "closed":
        case "replaced": return { state: "changed", next_action: "inspect", connection };
        default: return { state: "unknown", next_action: "resume", connection };
    }
}
/** Secretless protected verifier lifecycle. Enter the key only on the private page. */
export class VerifierConnection {
    http;
    constructor(http) {
        this.http = http;
    }
    async createIntent(verifierId, stopChoice, opts) {
        return this.http.request({
            method: "POST", path: `verifiers/${encodeURIComponent(verifierId)}/connection-intents`,
            body: { stop_choice: checkedStopChoice(stopChoice) }, idempotencyKey: opts?.idempotencyKey,
        });
    }
    async inspect(verifierId, opts) {
        return this.http.request({
            method: "GET", path: `verifiers/${encodeURIComponent(verifierId)}/connection`,
            query: opts?.operationKey ? { operation_key: opts.operationKey } : undefined,
        });
    }
    /** A resume keeps operationKey, but uses a fresh request idempotencyKey. */
    async testAndPromote(verifierId, input, opts) {
        if (typeof input.handle !== "string" || !Number.isInteger(input.captured_generation)) {
            throw new TypeError("A staged handle and captured generation are required");
        }
        return this.http.request({
            method: "POST", path: `verifiers/${encodeURIComponent(verifierId)}/connection/test`,
            body: opts?.operationKey
                ? { handle: input.handle, captured_generation: input.captured_generation, operation_key: opts.operationKey }
                : { handle: input.handle, captured_generation: input.captured_generation },
            idempotencyKey: opts?.idempotencyKey,
        });
    }
    async revoke(verifierId, opts) {
        return this.http.request({
            method: "POST", path: `verifiers/${encodeURIComponent(verifierId)}/connection/revoke`,
            body: opts?.operationKey ? { operation_key: opts.operationKey } : undefined,
            idempotencyKey: opts?.idempotencyKey,
        });
    }
    /** Continue only the key staged for this intent, then read back the actual state. */
    async continue(verifierId, operationKey, requestKey) {
        const initial = await this.safeInspect(verifierId, operationKey);
        if (initial.refused)
            return initial.refused;
        const before = initial.view;
        if (!before)
            return { state: "unknown", next_action: "resume", connection: null };
        const found = privateKeyState(before, Date.now());
        const pending = before.pending_key;
        if (found !== "waiting" || !pending)
            return lifecycleOutcome(found, before);
        let writeRefusal = null;
        try {
            await this.testAndPromote(verifierId, { handle: pending.handle, captured_generation: pending.captured_generation }, { operationKey, idempotencyKey: requestKey });
        }
        catch (error) {
            writeRefusal = refusal(error, before);
        }
        const readBack = await this.safeInspect(verifierId, operationKey);
        if (readBack.refused)
            return readBack.refused;
        const after = readBack.view;
        if (!after)
            return writeRefusal ?? { state: "unknown", next_action: "resume", connection: null };
        const outcome = lifecycleOutcome(privateKeyState(after, Date.now(), pending.handle), after);
        return writeRefusal && outcome.state !== "test_failed" && outcome.state !== "done"
            ? { ...writeRefusal, connection: after } : outcome;
    }
    /** Explicit confirmation is required because disconnect is a write. */
    async disconnect(verifierId, operationKey, requestKey, confirmed) {
        if (!confirmed)
            throw new Error("Verifier disconnect requires explicit confirmation");
        let writeRefusal = null;
        try {
            await this.revoke(verifierId, { operationKey, idempotencyKey: requestKey });
        }
        catch (error) {
            writeRefusal = refusal(error, null);
        }
        const readBack = await this.safeInspect(verifierId, operationKey);
        if (readBack.refused)
            return readBack.refused;
        const view = readBack.view;
        if (!view)
            return writeRefusal ?? { state: "unknown", next_action: "resume", connection: null };
        if (view.status === "revoked" || (view.last_operation?.status !== "unknown" && view.last_operation?.kind === "revoke" && view.last_operation.phase === "committed")) {
            return { state: "done", next_action: null, connection: view };
        }
        if (writeRefusal)
            return { ...writeRefusal, connection: view };
        return { state: "unknown", next_action: "resume", connection: view };
    }
    async safeInspect(verifierId, operationKey) {
        try {
            return { view: await this.inspect(verifierId, { operationKey }) };
        }
        catch (error) {
            const refused = refusal(error, null);
            return refused ? { view: null, refused } : { view: null };
        }
    }
}
