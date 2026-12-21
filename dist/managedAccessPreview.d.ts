import { type SolverClientOptions } from "./httpClient.js";
export declare const managedOutputCheckLabel = "No customer check selected: output-presence check only";
export interface ManagedQuoteInput {
    model_id: string;
    objective: string;
    max_runtime_s: number;
    max_output_tokens: number;
}
export interface ManagedQuoteResponse {
    quote: {
        quote_id: string;
        quote_revision: number;
        tenant_id: string;
        member_key_id: string;
        input_sha256: string;
        model: {
            id: string;
            release: string;
            deployment_id: string;
        };
        provider_id: string;
        provider_region: string;
        route_id: string;
        route_revision: string;
        grant_revision: number;
        grant_sha256: string;
        tariff_revision: string;
        tariff_sha256: string;
        terms_version: string;
        terms_sha256: string;
        provider_maximum_microusd: number;
        platform_fee_microusd: number;
        platform_fee_revision: string;
        tax_microusd: 0;
        total_maximum_microusd: number;
        max_runtime_s: number;
        maximum_output_tokens: number;
        currency: "USD";
        expires_at: string;
    };
    quote_sha256: string;
}
export interface ManagedCloseInput {
    quote_id: string;
    quote_sha256: string;
    input_sha256: string;
}
export type ManagedRequestOutcome = {
    state: "pending";
} | {
    state: "accepted";
    request_id: string;
    execution_id: string;
} | {
    state: "closed_without_acceptance";
    code: string;
};
export type ManagedRecoveredOutcome = ManagedRequestOutcome & ManagedCloseInput;
export declare function matchesManagedOutcome(outcome: ManagedRecoveredOutcome, original: ManagedCloseInput): boolean;
export declare function isManagedRequestConflict(error: unknown): boolean;
export interface ManagedOwnedResult {
    request_id: string;
    execution_id: string;
    final_text: string;
    retention_expires_at?: string | null;
}
export interface ManagedOwnedRun {
    request_id: string;
    execution_id: string;
    model_id: string;
    status: string;
    updated_at: string;
}
export interface ManagedOwnedReceipt {
    request_id: string;
    execution_id: string;
    [field: string]: unknown;
}
interface PreviewTransport {
    request<Response>(options: {
        method: "GET" | "POST";
        path: string;
        body?: unknown;
        idempotencyKey?: string;
    }): Promise<Response>;
}
export declare function requireRequestKey(key: string): void;
export declare function requireManagedInput(input: ManagedQuoteInput): void;
export declare function managedOriginalQuote(quoted: ManagedQuoteResponse): ManagedCloseInput;
export declare function verifyManagedQuote(quoted: ManagedQuoteResponse, input?: ManagedQuoteInput): ManagedCloseInput;
export declare function isManagedMemberKey(value: string | undefined): value is string;
/** Installed only in the private candidate. The public SDK facade does not expose this transport. */
export declare class ManagedAccessPreview {
    private readonly transport;
    constructor(transport: PreviewTransport);
    account(): Promise<{
        tenant_id: string;
    }>;
    models(): Promise<{
        models: Array<{
            model_id: string;
        }>;
    }>;
    quote(input: ManagedQuoteInput): Promise<ManagedQuoteResponse>;
    submit(input: ManagedQuoteInput, quoted: ManagedQuoteResponse, originalKey: string): Promise<ManagedRequestOutcome>;
    outcome(originalKey: string): Promise<ManagedRecoveredOutcome>;
    close(original: ManagedCloseInput, originalKey: string): Promise<ManagedRequestOutcome>;
    status(id: string): Promise<ManagedOwnedRun>;
    result(id: string): Promise<ManagedOwnedResult>;
    receipt(id: string): Promise<ManagedOwnedReceipt>;
    cancel(id: string): Promise<ManagedOwnedRun>;
}
export declare function createManagedAccessPreview(options: SolverClientOptions): ManagedAccessPreview;
export {};
