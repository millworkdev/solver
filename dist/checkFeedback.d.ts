/** What a run's output check reported, in one shape for people and agents.
 * It is read from the receipt and never inferred: when the evidence cannot be
 * read, the answer says so and is never a pass. */
export type CheckFeedback = {
    availability: "available";
    execution_id: string;
    check_id: string | null;
    verifier_id: string;
    verifier_hash: string | null;
    outcome: "valid_verdict";
    is_correct: boolean;
    quality_score: number;
    /** Each named rule and whether it passed. Null when the check named no rules. */
    rules: Record<string, boolean> | null;
} | {
    availability: "available";
    execution_id: string;
    check_id: string | null;
    verifier_id: string | null;
    verifier_hash: string | null;
    outcome: "technical_failure";
    failure_class: string;
} | {
    availability: "basic_check_only" | "platform_test" | "pending" | "not_evaluated" | "redacted" | "denied" | "unavailable";
    execution_id: string;
};
/** Member receipts expose one check directly. Organization receipts carry it on a slice. */
export declare function checkFeedbackFromReceipt(executionId: string, receipt: unknown): CheckFeedback;
/** Loads the receipt and reads it. A failed or refused read becomes part of
 * the answer, so it can never fail the status call that asked for it. */
export declare function readCheckFeedback(executionId: string, loadReceipt: () => Promise<unknown>): Promise<CheckFeedback>;
