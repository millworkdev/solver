/** The output check an organization saved for the Millwork app, command line
 * and MCP server. Direct API runs never read it. */
export type CheckSelectionReason = "definition_changed" | "retired" | "not_ready" | "connection_stopped" | "connection_unknown" | "not_found";
export interface CheckSelection {
    /** 0 when no check was ever saved. */
    selection_revision: number;
    verifier_id: string | null;
    /** The definition that was approved when the check was saved. */
    verifier_hash: string | null;
    selected_by: string | null;
    updated_at: string | null;
    state: "none" | "ready" | "unavailable";
    reason: CheckSelectionReason | null;
    check: {
        display_name: string;
        version: string;
        current_hash: string;
        endpoint_address: string | null;
    } | null;
}
export interface PutCheckSelectionInput {
    verifier_id: string | null;
    verifier_hash: string | null;
    expected_selection_revision: number;
}
export type RunCheck = 
/** Send exactly these values with the run. */
{
    source: "explicit";
    verifier_id: string;
} | {
    source: "saved";
    verifier_id: string;
    verifier_hash: string;
}
/** Nothing named and nothing saved: only the built-in output-presence check runs. */
 | {
    source: "basic";
}
/** Stop before submission. Never continue with the basic check unasked. */
 | {
    source: "blocked";
    verifier_id: string | null;
    reason: CheckSelectionReason;
};
/** An explicit check wins, then the saved one. A saved check that cannot be
 * used stops the run instead of silently falling back to the basic check. */
export declare function resolveRunCheck(explicitVerifierId: string | undefined, saved: CheckSelection): RunCheck;
/** What the caller asked for on this run. Nothing set means the saved check. */
export interface RunCheckChoice {
    verifier_id?: string;
    /** The reviewed definition. Without it the current definition is used and shown for approval. */
    verifier_hash?: string;
    /** Use only the built-in output-presence check, although a check may be saved. */
    basic?: boolean;
    /** The data classes this run sends. A check that does not accept them stops the run. */
    data_classes?: readonly string[];
}
/** The parts of GET /v1/verifiers/{id} that decide whether a check can be used. */
export interface CheckRecord {
    display_name: string;
    version: string;
    hash: string;
    status?: unknown;
    retired_at?: unknown;
    input_data_classes?: readonly string[];
    endpoint?: {
        auth_ref?: unknown;
    };
    connection?: {
        status?: unknown;
    };
}
/** Why one run cannot use a check that may be fine for another run. */
export type RunCheckProblem = CheckSelectionReason | "data_class_not_accepted";
/** The check one run sends, or why the run stops before anything is submitted. */
export type SettledRunCheck = {
    source: "basic";
} | {
    source: "explicit" | "saved";
    verifier_id: string;
    verifier_hash: string;
    display_name: string | null;
    version: string | null;
}
/** The check of an earlier submission under the same request key. Older
 * submissions did not record a hash. */
 | {
    source: "recorded";
    verifier_id: string;
    verifier_hash: string | null;
} | {
    source: "blocked";
    verifier_id: string | null;
    reason: RunCheckProblem;
};
/** Settles the check for one run: the basic check when asked for, then the
 * check already sent under this request key, then the named check, then the
 * saved one. `recorded` is undefined when nothing was sent under the key, and
 * null when that submission recorded no check: a retry must repeat the original
 * request, so it never reads a selection that may have changed since. A read that fails is thrown, never treated
 * as "no check". Only a server without saved checks (404) counts as none. */
export declare function settleRunCheck(choice: RunCheckChoice, reads: {
    saved: () => Promise<CheckSelection>;
    check: (verifierId: string) => Promise<CheckRecord>;
}, recorded?: {
    verifier_id: string;
    verifier_hash: string;
} | null): Promise<SettledRunCheck>;
/** The request fields a settled check adds. The basic check adds none. */
export declare function runCheckFields(check: SettledRunCheck): {
    verifier_id?: string;
    verifier_hash?: string;
};
/** Names the check for the person who approves the run. */
export declare function runCheckLabel(check: SettledRunCheck): string;
/** Shared by the CLI and MCP server. The basic check is offered, never assumed. */
export declare function checkUnavailableDocument(check: {
    verifier_id: string | null;
    reason: RunCheckProblem | "not_supported_for_route";
}, basicCheckOption: string): {
    state: "action_required";
    refusal_code: "check_unavailable";
    reason: RunCheckProblem | "not_supported_for_route";
    verifier_id: string | null;
    detail: string;
    next_action: {
        type: "choose_output_check";
        detail: string;
    };
};
