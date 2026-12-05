import { type BillingStatus } from "./billingContract.js";
import { BillingFolder } from "./billingFolder.js";
import type { SourceRule, SupplierCorrectionPacket } from "#supplier-correction-grammar";
export declare const BILLING_CORRECTION_VERSION: "millwork.supplier-correction.v1";
export declare const BILLING_CORRECTION_FIELDS: readonly ["request_key", "timestamp", "input_tokens", "output_tokens"];
export declare const BILLING_CORRECTION_RULES: readonly ["trim_identifier", "identifier_alias", "timestamp_utc", "canonical_integer"];
export type BillingCorrectionPacket = SupplierCorrectionPacket;
export type BillingSourceRule = SourceRule;
export interface BillingCorrectionRequest {
    packet: BillingCorrectionPacket;
    rule: BillingSourceRule;
}
export declare function parseBillingCorrectionPacket(value: unknown): BillingCorrectionPacket;
export declare function parseBillingSourceRule(value: unknown): BillingSourceRule;
export declare function parseBillingCorrectionRequest(value: unknown): BillingCorrectionRequest;
/** A rule sees a provider-owned cell only. It cannot infer a missing number or timezone. */
export declare function applyBillingSourceRule(raw: unknown, ruleValue: BillingSourceRule): string;
export interface BillingCorrectionResult {
    authority: "provider_source_only";
    job_created: false;
    source_revision: number;
    supersedes_manifest_sha256: string;
    manifest_sha256: string;
    changed_rows: number;
}
export declare function repairBillingFolder(source: BillingFolder, outputDirectory: string, value: unknown, options?: {
    fixture?: boolean;
}): BillingCorrectionResult;
/** This fixture demonstrates evidence shape only; real issue/filing requires the authenticated human workflow. */
export declare function prepareBillingDisputeFixture(source: BillingFolder, value: unknown, options?: {
    fixture?: boolean;
}): {
    schema_version: "millwork.supplier-dispute-evidence.fixture.v1";
    authority: "fixture_only_not_filed";
    supplier_id: string;
    period: string;
    source_ref: string;
    manifest_sha256: string;
    source_revision: number;
    packet_sha256: string;
    reason_code: "source_mapping" | "source_format" | "unmapped_class" | "under_review" | "feedback_limit_reached";
    next_action: "human_issue_review";
};
export declare function summarizeBillingStatus(value: unknown): BillingStatus & {
    last_confirmed_at: string;
    authority: "job_observation_only";
};
