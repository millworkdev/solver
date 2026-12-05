// One pure correction grammar for the server and the installed companion.
// This module reads no source files, credentials, private facts or feedback state.
export const SUPPLIER_CORRECTION_VERSION = 'millwork.supplier-correction.v1';
export const CORRECTION_FIELDS = ['request_key', 'timestamp', 'input_tokens', 'output_tokens'];
export const CORRECTION_REASONS = ['source_mapping', 'source_format', 'unmapped_class', 'under_review', 'feedback_limit_reached'];
export const CORRECTION_ACTIONS = ['repair_source', 'reupload', 'finance_review', 'wait'];
export const CORRECTION_RULES = ['trim_identifier', 'identifier_alias', 'timestamp_utc', 'canonical_integer'];
const SHA = /^[a-f0-9]{64}$/;
const HANDLE = /^[A-Za-z0-9_-]{1,128}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;
const SENSITIVE_IDENTIFIER = /solverapi_|sk-|bearer|password|secret/i;
export const CORRECTION_IDENTIFIER_PATTERN = IDENTIFIER.source;
/** Matches the meter-row grammar; opaque source references use correctionRef instead. */
export function correctionIdentifier(value) {
    return typeof value === 'string' && IDENTIFIER.test(value) && !SENSITIVE_IDENTIFIER.test(value);
}
export function correctionRef(value) {
    if (typeof value !== 'string' || !HANDLE.test(value))
        throw new Error('invalid_source_reference');
    return value;
}
export function correctionHash(value) {
    if (typeof value !== 'string' || !SHA.test(value))
        throw new Error('invalid_source_reference');
    return value;
}
function closed(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getOwnPropertySymbols(value).length
        || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)))
        throw new Error('invalid_correction');
    return value;
}
/** The packet projection contains only the closed public correction vocabulary. */
export function parseSupplierCorrectionPacket(value) {
    const packet = closed(value, ['schema_version', 'reason_code', 'field_path', 'rule_id', 'source_ref', 'manifest_sha256', 'source_group_band', 'next_action']);
    if (packet.schema_version !== SUPPLIER_CORRECTION_VERSION
        || !CORRECTION_REASONS.includes(packet.reason_code)
        || !(packet.field_path === null || CORRECTION_FIELDS.includes(packet.field_path))
        || !(packet.rule_id === null || CORRECTION_RULES.includes(packet.rule_id))
        || ![null, '5-9', '10-49', '50+'].includes(packet.source_group_band)
        || !CORRECTION_ACTIONS.includes(packet.next_action))
        throw new Error('invalid_correction');
    correctionRef(packet.source_ref);
    correctionHash(packet.manifest_sha256);
    return Object.freeze({ ...packet });
}
/** Bands describe provider-owned source groups, never private comparison results. */
export function sourceGroupBand(providerOwnedCount) {
    if (!Number.isSafeInteger(providerOwnedCount) || providerOwnedCount < 0)
        throw new Error('invalid_source_count');
    return providerOwnedCount < 5 ? null : providerOwnedCount < 10 ? '5-9' : providerOwnedCount < 50 ? '10-49' : '50+';
}
export function parseSourceRule(value) {
    const rule = closed(value, ['field', 'operation', 'aliases']);
    if (!CORRECTION_FIELDS.includes(rule.field) || !CORRECTION_RULES.includes(rule.operation)
        || !rule.aliases || typeof rule.aliases !== 'object' || Array.isArray(rule.aliases))
        throw new Error('invalid_source_rule');
    const aliases = Object.entries(rule.aliases);
    if (aliases.length > 100 || Object.getOwnPropertySymbols(rule.aliases).length
        || aliases.some(([key, value]) => !correctionIdentifier(key) || !correctionIdentifier(value))
        || new Set(aliases.map(([, value]) => value)).size !== aliases.length)
        throw new Error('invalid_source_rule');
    if ((rule.operation === 'trim_identifier' || rule.operation === 'identifier_alias') && rule.field !== 'request_key'
        || rule.operation === 'timestamp_utc' && rule.field !== 'timestamp'
        || rule.operation === 'canonical_integer' && !['input_tokens', 'output_tokens'].includes(String(rule.field))
        || rule.operation !== 'identifier_alias' && aliases.length > 0)
        throw new Error('invalid_source_rule');
    return Object.freeze({ field: rule.field, operation: rule.operation, aliases: Object.freeze({ ...rule.aliases }) });
}
/** A transform sees a provider-owned cell; it cannot infer a missing number or timezone. */
export function applySourceRule(raw, ruleValue) {
    const rule = parseSourceRule(ruleValue);
    if (typeof raw !== 'string' || raw.length > 512)
        throw new Error('source_value_required');
    switch (rule.operation) {
        case 'trim_identifier': {
            const value = raw.trim();
            if (!correctionIdentifier(value))
                throw new Error('invalid_source_value');
            return value;
        }
        case 'identifier_alias': {
            const value = Object.hasOwn(rule.aliases, raw) ? rule.aliases[raw] : raw;
            if (!correctionIdentifier(value))
                throw new Error('invalid_source_value');
            return value;
        }
        case 'canonical_integer': {
            const value = raw.trim();
            if (!/^-?\d{1,30}$/.test(value))
                throw new Error('invalid_source_value');
            return BigInt(value).toString();
        }
        case 'timestamp_utc': {
            if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw))
                throw new Error('unknown_timezone');
            const date = new Date(raw), canonical = raw.includes('.') ? raw : raw.replace('Z', '.000Z');
            if (!Number.isFinite(date.getTime()) || date.toISOString() !== canonical)
                throw new Error('invalid_source_value');
            return date.toISOString();
        }
    }
}
/** Include unchanged identifiers when checking alias injectivity. */
export function applySourceIdentifierRule(values, rule) {
    if (rule.field !== 'request_key')
        throw new Error('identifier_rule_required');
    const result = values.map(value => applySourceRule(value, rule));
    if (new Set(result).size !== new Set(values).size)
        throw new Error('many_to_one_source_alias');
    return result;
}
