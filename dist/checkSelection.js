/** An explicit check wins, then the saved one. A saved check that cannot be
 * used stops the run instead of silently falling back to the basic check. */
export function resolveRunCheck(explicitVerifierId, saved) {
    if (explicitVerifierId !== undefined)
        return { source: "explicit", verifier_id: explicitVerifierId };
    if (saved.state === "none")
        return { source: "basic" };
    if (saved.state === "ready" && saved.verifier_id !== null && saved.verifier_hash !== null) {
        return { source: "saved", verifier_id: saved.verifier_id, verifier_hash: saved.verifier_hash };
    }
    return { source: "blocked", verifier_id: saved.verifier_id, reason: saved.reason ?? "connection_unknown" };
}
// Only a check that sends a key Millwork keeps depends on the connection state.
const MANAGED_KEY_HANDLE = /^cred_v_[a-f0-9]{32}$/;
/** The same rules, in the same order, that the server applies to a saved check. */
function checkRecordReason(check, approvedHash) {
    if (check.retired_at != null)
        return "retired";
    if (check.hash !== approvedHash)
        return "definition_changed";
    const handle = check.endpoint?.auth_ref;
    if (typeof handle === "string" && MANAGED_KEY_HANDLE.test(handle) && check.connection) {
        if (check.connection.status === "unknown")
            return "connection_unknown";
        if (check.connection.status !== "active")
            return "connection_stopped";
    }
    return check.status === "ready" ? null : "not_ready";
}
/** The output repeats what the task contained, so the check must accept the run's data. */
function runCheckProblem(check, approvedHash, dataClasses = []) {
    const reason = checkRecordReason(check, approvedHash);
    if (reason)
        return reason;
    const accepted = check.input_data_classes;
    return accepted && dataClasses.some((dataClass) => !accepted.includes(dataClass)) ? "data_class_not_accepted" : null;
}
const isNotFound = (error) => typeof error === "object" && error !== null && error.status === 404;
/** Settles the check for one run: the basic check when asked for, then the
 * check already sent under this request key, then the named check, then the
 * saved one. `recorded` is undefined when nothing was sent under the key, and
 * null when that submission recorded no check: a retry must repeat the original
 * request, so it never reads a selection that may have changed since. A read that fails is thrown, never treated
 * as "no check". Only a server without saved checks (404) counts as none. */
export async function settleRunCheck(choice, reads, recorded) {
    if (choice.basic)
        return { source: "basic" };
    if (recorded !== undefined) {
        // An argument that contradicts the original stays, and admission refuses it.
        const verifierId = choice.verifier_id ?? recorded?.verifier_id;
        return verifierId === undefined ? { source: "basic" } : { source: "recorded", verifier_id: verifierId,
            verifier_hash: choice.verifier_hash ?? recorded?.verifier_hash ?? null };
    }
    const read = async (verifierId, approvedHash) => {
        try {
            const check = await reads.check(verifierId);
            const reason = runCheckProblem(check, approvedHash ?? check.hash, choice.data_classes);
            return reason ? { source: "blocked", verifier_id: verifierId, reason } : { check };
        }
        catch (error) {
            if (isNotFound(error))
                return { source: "blocked", verifier_id: verifierId, reason: "not_found" };
            throw error;
        }
    };
    if (choice.verifier_id !== undefined) {
        const named = await read(choice.verifier_id, choice.verifier_hash);
        return "source" in named ? named : { source: "explicit", verifier_id: choice.verifier_id,
            verifier_hash: named.check.hash, display_name: named.check.display_name, version: named.check.version };
    }
    let saved;
    try {
        saved = await reads.saved();
    }
    catch (error) {
        if (isNotFound(error))
            return { source: "basic" };
        throw error;
    }
    const resolved = resolveRunCheck(undefined, saved);
    if (resolved.source !== "saved")
        return resolved.source === "blocked" ? resolved : { source: "basic" };
    // The saved selection does not say which data the check accepts. Its record does.
    const current = await read(resolved.verifier_id, resolved.verifier_hash);
    if ("source" in current)
        return current;
    return { ...resolved, display_name: saved.check?.display_name ?? null, version: saved.check?.version ?? null };
}
/** The request fields a settled check adds. The basic check adds none. */
export function runCheckFields(check) {
    if (check.source === "basic" || check.source === "blocked")
        return {};
    return { verifier_id: check.verifier_id, ...(check.verifier_hash ? { verifier_hash: check.verifier_hash } : {}) };
}
/** Names the check for the person who approves the run. */
export function runCheckLabel(check) {
    if (check.source === "basic")
        return "none. Only the basic check runs: it confirms that output is present, not that it is correct";
    if (check.source === "blocked")
        return "unavailable";
    if (check.source === "recorded")
        return check.verifier_id;
    const name = [check.display_name, check.version].filter(Boolean).join(" ");
    const saved = check.source === "saved" ? ", saved for this organization" : "";
    return name ? `${name} (${check.verifier_id}${saved})` : `${check.verifier_id}${saved}`;
}
const UNAVAILABLE_CHECK = {
    definition_changed: { problem: "It changed after it was reviewed.", fix: "Review the current check, then choose it again." },
    retired: { problem: "It is retired.", fix: "Choose another check." },
    not_ready: { problem: "It has not returned a valid result to a connection test.", fix: "Connect its key if it needs one, then test it again." },
    connection_stopped: { problem: "Millwork no longer uses its key.", fix: "Connect a new key." },
    connection_unknown: { problem: "Millwork could not confirm its key.", fix: "Try again in a moment." },
    not_found: { problem: "It does not exist in this organization.", fix: "Choose another check." },
    data_class_not_accepted: { problem: "It does not accept the data class of this run.", fix: "Choose a data class that the check accepts, or another check." },
    not_supported_for_route: { problem: "This model route supports only the basic check.", fix: "Choose a model that supports your check." },
};
/** Shared by the CLI and MCP server. The basic check is offered, never assumed. */
export function checkUnavailableDocument(check, basicCheckOption) {
    const { problem, fix } = UNAVAILABLE_CHECK[check.reason];
    return {
        state: "action_required",
        refusal_code: "check_unavailable",
        reason: check.reason,
        verifier_id: check.verifier_id,
        detail: `The output check for this run cannot be used. ${problem} No run was submitted.`,
        next_action: {
            type: "choose_output_check",
            detail: `${fix} To run this once with only the basic check, which confirms that output is present and not that it is correct, pass ${basicCheckOption}.`,
        },
    };
}
