export declare const SUPPLIER_CORRECTION_VERSION: "millwork.supplier-correction.v1";
export declare const CORRECTION_FIELDS: readonly ["request_key", "timestamp", "input_tokens", "output_tokens"];
export declare const CORRECTION_REASONS: readonly ["source_mapping", "source_format", "unmapped_class", "under_review", "feedback_limit_reached"];
export declare const CORRECTION_ACTIONS: readonly ["repair_source", "reupload", "finance_review", "wait"];
export declare const CORRECTION_RULES: readonly ["trim_identifier", "identifier_alias", "timestamp_utc", "canonical_integer"];
export type CorrectionField = typeof CORRECTION_FIELDS[number];
export interface SupplierCorrectionPacket {
    schema_version: typeof SUPPLIER_CORRECTION_VERSION;
    reason_code: typeof CORRECTION_REASONS[number];
    field_path: CorrectionField | null;
    rule_id: typeof CORRECTION_RULES[number] | null;
    source_ref: string;
    manifest_sha256: string;
    source_group_band: '5-9' | '10-49' | '50+' | null;
    next_action: typeof CORRECTION_ACTIONS[number];
}
export declare const CORRECTION_IDENTIFIER_PATTERN: string;
/** Matches the meter-row grammar; opaque source references use correctionRef instead. */
export declare function correctionIdentifier(value: unknown): value is string;
export declare function correctionRef(value: unknown): string;
export declare function correctionHash(value: unknown): string;
/** The packet projection contains only the closed public correction vocabulary. */
export declare function parseSupplierCorrectionPacket(value: unknown): SupplierCorrectionPacket;
/** Bands describe provider-owned source groups, never private comparison results. */
export declare function sourceGroupBand(providerOwnedCount: number): SupplierCorrectionPacket['source_group_band'];
export interface SourceRule {
    field: CorrectionField;
    operation: typeof CORRECTION_RULES[number];
    aliases: Readonly<Record<string, string>>;
}
export declare function parseSourceRule(value: unknown): SourceRule;
/** A transform sees a provider-owned cell; it cannot infer a missing number or timezone. */
export declare function applySourceRule(raw: unknown, ruleValue: SourceRule): string;
/** Include unchanged identifiers when checking alias injectivity. */
export declare function applySourceIdentifierRule(values: readonly string[], rule: SourceRule): string[];
