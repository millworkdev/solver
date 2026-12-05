import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BillingError, canonical, digest, parseBillingProfile, parseBillingRow, parseBillingStatus, record } from "./billingContract.js";
import { compileBillingFolder, readSealedBillingManifest } from "./billingFolder.js";
// Both package builds place the canonical grammar beside the provider validator.
// Its existing import anchor works from the SDK and the MCP's nested SDK copy,
// without adding an import entry to the held MCP package manifest.
const providerValidatorPath = createRequire(import.meta.url).resolve("#provider-feed-validator");
const correctionGrammarUrl = pathToFileURL(resolve(dirname(providerValidatorPath), "supplierCorrectionGrammar.js"));
const correctionGrammar = await import(correctionGrammarUrl.href);
const { applySourceRule, parseSourceRule, parseSupplierCorrectionPacket } = correctionGrammar;
// Provider-visible correction data carries no feedback-confirmation authority.
export const BILLING_CORRECTION_VERSION = correctionGrammar.SUPPLIER_CORRECTION_VERSION;
export const BILLING_CORRECTION_FIELDS = correctionGrammar.CORRECTION_FIELDS;
export const BILLING_CORRECTION_RULES = correctionGrammar.CORRECTION_RULES;
function closed(value, keys) {
    if (value && typeof value === "object" && Object.getOwnPropertySymbols(value).length)
        throw new BillingError("invalid_correction_fields");
    return record(value, keys);
}
export function parseBillingCorrectionPacket(value) {
    try {
        return parseSupplierCorrectionPacket(value);
    }
    catch {
        throw new BillingError("invalid_correction_packet");
    }
}
export function parseBillingSourceRule(value) {
    try {
        return parseSourceRule(value);
    }
    catch {
        throw new BillingError("invalid_source_rule");
    }
}
export function parseBillingCorrectionRequest(value) {
    const input = closed(value, ["packet", "rule"]);
    const packet = parseBillingCorrectionPacket(input.packet), rule = parseBillingSourceRule(input.rule);
    if (!["repair_source", "reupload"].includes(packet.next_action) || packet.field_path !== rule.field || packet.rule_id !== rule.operation)
        throw new BillingError("correction_requires_provider_review");
    return { packet, rule };
}
/** A rule sees a provider-owned cell only. It cannot infer a missing number or timezone. */
export function applyBillingSourceRule(raw, ruleValue) {
    const rule = parseBillingSourceRule(ruleValue);
    try {
        return applySourceRule(raw, rule);
    }
    catch (error) {
        const code = error instanceof Error && ["source_value_required", "invalid_source_value", "unknown_timezone"].includes(error.message)
            ? error.message : "invalid_source_value";
        throw new BillingError(code);
    }
}
function correctedRow(row, rule, profile) {
    const changed = { ...row };
    if (rule.field === "request_key")
        changed.source_id = applyBillingSourceRule(row.source_id, rule);
    if (rule.field === "timestamp")
        changed.occurred_at = applyBillingSourceRule(row.occurred_at, rule);
    if (rule.field === "input_tokens" && row.token_class === "input" || rule.field === "output_tokens" && row.token_class === "output")
        changed.quantity = applyBillingSourceRule(row.quantity, rule);
    return parseBillingRow(changed, profile);
}
export function repairBillingFolder(source, outputDirectory, value, options = {}) {
    const { packet, rule } = parseBillingCorrectionRequest(value), { profile, manifest } = readSealedBillingManifest(source, options.fixture);
    const oldDigest = digest(canonical(manifest));
    if (packet.manifest_sha256 !== oldDigest)
        throw new BillingError("correction_manifest_mismatch");
    // Sealing has already canonicalized identifiers, timestamps and integers.
    // These cell-level normalizers cannot repair this immutable source format,
    // including signed event retractions which are not unsigned integer cells.
    if (rule.operation !== "identifier_alias")
        throw new BillingError("rule_not_applicable_to_sealed_source");
    if (!isAbsolute(outputDirectory))
        throw new BillingError("new_billing_folder_required");
    const target = resolve(outputDirectory);
    if (target === source.path || target.startsWith(source.path + "/"))
        throw new BillingError("new_billing_folder_required");
    const revised = parseBillingProfile({ ...profile, source_revision: profile.source_revision + 1, billing_folder: target }, options.fixture);
    let changed = 0;
    const aliases = new Map(), beforeHash = createHash("sha256");
    for (const row of source.rows(profile, bytes => { beforeHash.update(bytes); })) {
        const result = correctedRow(row, rule, revised);
        if (profile.semantics === "event" && result.source_id !== row.source_id)
            throw new BillingError("event_correction_requires_retraction");
        const previous = aliases.get(result.source_id);
        if (previous !== undefined && previous !== row.source_id)
            throw new BillingError("many_to_one_source_alias");
        aliases.set(result.source_id, row.source_id);
        if (canonical(row) !== canonical(result))
            changed++;
    }
    if (beforeHash.digest("hex") !== manifest.source_sha256)
        throw new BillingError("billing_source_changed");
    if (!changed)
        throw new BillingError("correction_has_no_source_change");
    // No writes occur before packet, source, rule and whole-identifier-set checks.
    const destination = source.createRevisionFolder(outputDirectory);
    try {
        destination.write("profile.json", canonical(revised) + "\n");
        destination.write("usage.jsonl", "");
        const afterHash = createHash("sha256");
        for (const row of source.rows(profile, bytes => { afterHash.update(bytes); }))
            destination.append(correctedRow(row, rule, revised), revised);
        // A raced source leaves no sealed/uploadable destination manifest.
        if (afterHash.digest("hex") !== manifest.source_sha256)
            throw new BillingError("billing_source_changed");
        const result = compileBillingFolder(destination, { fixture: options.fixture, supersedes: oldDigest });
        return { authority: "provider_source_only", job_created: false, source_revision: revised.source_revision,
            supersedes_manifest_sha256: oldDigest, manifest_sha256: digest(canonical(result)), changed_rows: changed };
    }
    catch (error) {
        try {
            destination.discardRevision();
        }
        catch {
            const failure = new BillingError("billing_revision_cleanup_refused");
            failure.cause = error;
            throw failure;
        }
        throw error;
    }
    finally {
        destination.close();
    }
}
/** This fixture demonstrates evidence shape only; real issue/filing requires the authenticated human workflow. */
export function prepareBillingDisputeFixture(source, value, options = {}) {
    const packet = parseBillingCorrectionPacket(value), { profile, manifest } = readSealedBillingManifest(source, options.fixture);
    if (packet.manifest_sha256 !== digest(canonical(manifest)))
        throw new BillingError("correction_manifest_mismatch");
    return { schema_version: "millwork.supplier-dispute-evidence.fixture.v1", authority: "fixture_only_not_filed",
        supplier_id: profile.supplier_id, period: profile.period, source_ref: packet.source_ref,
        manifest_sha256: packet.manifest_sha256, source_revision: profile.source_revision, packet_sha256: digest(canonical(packet)),
        reason_code: packet.reason_code, next_action: "human_issue_review" };
}
export function summarizeBillingStatus(value) {
    const status = parseBillingStatus(value);
    return { ...status, last_confirmed_at: status.observed_at, authority: "job_observation_only" };
}
