const REDACTED = "[redacted]";
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
const text = (value) => (typeof value === "string" && value.length > 0 ? value : null);
function namedRules(value) {
    if (!isRecord(value))
        return null;
    const rules = Object.entries(value).filter((entry) => typeof entry[1] === "boolean");
    return rules.length > 0 ? Object.fromEntries(rules) : null;
}
/** The definition hash recorded with this same check, or null. */
function recordedHash(slice, checkId, verifierId) {
    const checks = Array.isArray(slice.verification_checks) ? slice.verification_checks.filter(isRecord) : [];
    const recorded = checkId === null ? undefined : checks.find((check) => check.check_id === checkId);
    if (recorded)
        return text(recorded.verifier_hash);
    return isRecord(slice.verifier) && slice.verifier.verifier_id === verifierId ? text(slice.verifier.hash) : null;
}
/** Member receipts expose one check directly. Organization receipts carry it on a slice. */
export function checkFeedbackFromReceipt(executionId, receipt) {
    const unread = (availability) => ({ availability, execution_id: executionId });
    if (!isRecord(receipt))
        return unread("unavailable");
    if (receipt.slices === undefined && isRecord(receipt.check) && isRecord(receipt.accepted_verifier)) {
        const { check, accepted_verifier: accepted } = receipt;
        const verifierId = text(accepted.verifier_id);
        const verifierHash = text(accepted.hash);
        if (receipt.execution_id !== executionId || !verifierId || !verifierHash)
            return unread("unavailable");
        const identity = { execution_id: executionId, check_id: text(check.check_id), verifier_id: verifierId, verifier_hash: verifierHash };
        switch (check.outcome) {
            case "passed":
            case "rejected": {
                if (check.correctness === REDACTED || check.quality === REDACTED)
                    return unread("redacted");
                // Never attach a verdict to another check or infer a pass from the run status.
                if (check.verifier_id !== verifierId || check.hash !== verifierHash ||
                    typeof check.correctness !== "boolean" || check.correctness !== (check.outcome === "passed") || typeof check.quality !== "number" ||
                    !Number.isFinite(check.quality) || check.quality < 0 || check.quality > 1)
                    return unread("unavailable");
                return { availability: "available", ...identity, outcome: "valid_verdict", is_correct: check.correctness,
                    quality_score: check.quality, rules: namedRules(check.anchor_results) };
            }
            case "unresolved":
            case "technical_failure": {
                // A caught timeout records the failed check even when delivery is
                // unknown. A lost worker can leave only an authorization behind.
                const failureClass = text(check.failure_class);
                if (check.outcome === "unresolved" && (!identity.check_id || !failureClass))
                    return unread("unavailable");
                return { availability: "available", ...identity, outcome: "technical_failure",
                    failure_class: failureClass ?? "internal" };
            }
            case "withheld":
            case "not_attempted": return unread("not_evaluated");
            default: return unread("unavailable");
        }
    }
    const slices = Array.isArray(receipt.slices) ? receipt.slices.filter(isRecord) : [];
    const slice = slices.find((candidate) => isRecord(candidate.recorded_check));
    if (!slice || !isRecord(slice.recorded_check))
        return unread("unavailable");
    const recorded = slice.recorded_check;
    const checkId = text(recorded.check_id);
    switch (recorded.state) {
        case "customer_verdict": {
            if (recorded.is_correct === REDACTED || recorded.quality_score === REDACTED)
                return unread("redacted");
            const verifierId = text(recorded.verifier_id);
            if (verifierId === null || typeof recorded.is_correct !== "boolean" || typeof recorded.quality_score !== "number") {
                return unread("unavailable");
            }
            return {
                availability: "available", execution_id: executionId, check_id: checkId,
                verifier_id: verifierId, verifier_hash: recordedHash(slice, checkId, verifierId),
                outcome: "valid_verdict", is_correct: recorded.is_correct, quality_score: recorded.quality_score,
                rules: namedRules(recorded.anchor_results),
            };
        }
        case "customer_unavailable": {
            const verifierId = text(recorded.attempted_verifier_id);
            return {
                availability: "available", execution_id: executionId, check_id: checkId,
                verifier_id: verifierId,
                verifier_hash: verifierId === null ? null : recordedHash(slice, checkId, verifierId),
                outcome: "technical_failure", failure_class: text(recorded.failure_class) ?? "internal",
            };
        }
        case "baseline": return unread("basic_check_only");
        case "platform_test": return unread("platform_test");
        case "pending_evaluation": return unread("pending");
        case "terminal_no_evaluation": return unread("not_evaluated");
        default: return unread("unavailable");
    }
}
/** Loads the receipt and reads it. A failed or refused read becomes part of
 * the answer, so it can never fail the status call that asked for it. */
export async function readCheckFeedback(executionId, loadReceipt) {
    try {
        return checkFeedbackFromReceipt(executionId, await loadReceipt());
    }
    catch (error) {
        const status = isRecord(error) ? error.status : undefined;
        return { availability: status === 401 || status === 403 ? "denied" : "unavailable", execution_id: executionId };
    }
}
