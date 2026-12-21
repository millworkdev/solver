import { isManagedRequestConflict, managedOutputCheckLabel, matchesManagedOutcome, requireRequestKey, verifyManagedQuote, } from "./managedAccessPreview.js";
import { hostOneRunApprovalRequest, previewRunRequest, readHostOneRunApproval, RunAdmissionStore, } from "./runAdmission.js";
import { resolveRunAuthorizationBoundary, unsupportedRunBoundaryReport } from "./runAuthorizationBoundary.js";
function managedContext(intent) {
    requireRequestKey(intent.requestKey);
    const original = verifyManagedQuote(intent.quoted, intent.input);
    const { quote } = intent.quoted;
    const validMoney = (value) => Number.isSafeInteger(value) && value >= 0;
    if (!quote.tenant_id || !quote.model?.deployment_id || !quote.provider_id
        || quote.currency !== "USD" || quote.tax_microusd !== 0
        || !validMoney(quote.provider_maximum_microusd) || !validMoney(quote.platform_fee_microusd)
        || !validMoney(quote.total_maximum_microusd)
        || quote.provider_maximum_microusd + quote.platform_fee_microusd !== quote.total_maximum_microusd) {
        throw new Error("The exact quote must bind the tenant, deployment, provider and all-in USD maximum.");
    }
    return {
        account_id: quote.tenant_id,
        request: {
            task: { objective: intent.input.objective },
            policy: { data_classes: ["sandbox"],
                budget: { max_cost_usd: quote.provider_maximum_microusd / 1_000_000, max_runtime_s: intent.input.max_runtime_s } },
        },
        arm_id: quote.model.deployment_id, provider_id: quote.provider_id, access_lane: "millwork_pool",
        platform_fee_usd: quote.platform_fee_microusd / 1_000_000, managed_quote: original,
    };
}
function outcomeUnknown(requestKey) {
    return {
        state: "outcome_unknown",
        refusal_code: "run_outcome_unknown",
        detail: "The managed submission may already have been accepted. Its host reservation is retained.",
        request_key: requestKey,
        next_action: { type: "recover_original_managed_request", detail: "Read the original request outcome using this exact request key. Recover the existing run, or retry the original approved submit while its quote and credential are still usable. Close the original request before starting replacement work." },
    };
}
export async function submitManagedWithHostApproval(access, intent, refuseBaseline = false) {
    if (refuseBaseline)
        return {
            state: "action_required", refusal_code: "baseline_submit_refused",
            detail: "This host refuses output-presence-only paid submissions. No run was submitted.",
        };
    const context = managedContext(intent);
    const resolved = await resolveRunAuthorizationBoundary();
    if (!resolved.supported)
        return { state: "action_required", ...unsupportedRunBoundaryReport(resolved) };
    const preview = previewRunRequest(context);
    const { requestKey } = intent;
    const original = { request_key: requestKey, output_check: managedOutputCheckLabel };
    const approval = await readHostOneRunApproval(resolved.boundary, preview, requestKey);
    if (!approval)
        return {
            ...original, state: "action_required", refusal_code: "host_approval_required",
            detail: "The host must approve this exact quote, request and request key. No run was submitted.",
            host_approval: hostOneRunApprovalRequest(resolved.boundary, preview, requestKey),
        };
    const account = await access.account();
    if (account.tenant_id !== context.account_id)
        throw new Error("The quote belongs to a different organization.");
    const store = new RunAdmissionStore({ boundary: resolved.boundary });
    const grant = await store.admit({ preview, replayKey: requestKey, oneRunApproval: approval });
    try {
        if (grant.action === "inspect") {
            const outcome = await access.outcome(requestKey);
            if (matchesManagedOutcome(outcome, context.managed_quote)
                && outcome.state === "accepted" && outcome.execution_id === grant.execution_id)
                return { ...outcome, ...original };
            return outcomeUnknown(requestKey);
        }
        const outcome = await access.submit(intent.input, intent.quoted, requestKey);
        if (outcome.state === "accepted")
            await store.markAccepted(grant, outcome.execution_id);
        if (outcome.state === "closed_without_acceptance")
            await store.releaseAfterAuthoritativeRefusal(grant, outcome.code);
        return { ...outcome, ...original };
    }
    catch (error) {
        if (isManagedRequestConflict(error)) {
            if (grant.action === "submit")
                await store.releaseAfterAuthoritativeRefusal(grant, "HTTP 409: idempotency_conflict");
            return {
                ...original, state: "action_required", refusal_code: "idempotency_conflict",
                detail: "This request key already belongs to different inputs or a different quote.",
                next_action: { type: "recover_original_managed_request", detail: "Inspect the existing intent and use the exact original quote and inputs for recovery." },
            };
        }
        // A transport or ingress error cannot resolve an earlier paid submission.
        return outcomeUnknown(requestKey);
    }
}
export async function closeManagedWithHostRecovery(access, intent) {
    requireRequestKey(intent.requestKey);
    const original = verifyManagedQuote(intent.quoted, intent.input);
    if ((await access.account()).tenant_id !== intent.quoted.quote.tenant_id)
        throw new Error("The quote belongs to a different organization.");
    const outcome = await access.close(original, intent.requestKey);
    if (outcome.state !== "closed_without_acceptance" || intent.input === undefined)
        return outcome;
    const resolved = await resolveRunAuthorizationBoundary();
    if (!resolved.supported)
        return outcome;
    const context = managedContext({ ...intent, input: intent.input });
    await new RunAdmissionStore({ boundary: resolved.boundary })
        .releaseClosedManagedIntent(previewRunRequest(context), intent.requestKey, outcome.code);
    return outcome;
}
