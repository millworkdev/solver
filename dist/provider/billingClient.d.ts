import { type BillingCompanionOptions, type BillingCompanionReadout, type BillingCompanionScope, type BillingProfile, type BillingStatus } from "./billingContract.js";
import { BillingFolder } from "./billingFolder.js";
export interface BillingCredential {
    key: string;
    api_origin: string;
    expires_at: string;
    scopes: readonly string[];
}
export interface BillingCredentialReader {
    read(): BillingCredential | undefined;
}
export declare class BillingClient {
    readonly profile: BillingProfile;
    private readonly credentials;
    private readonly options;
    private readonly endpoint;
    private renewalNotice;
    constructor(profile: BillingProfile, credentials: BillingCredentialReader, options?: {
        fetchImpl?: typeof fetch;
        fixture?: boolean;
        environment?: NodeJS.ProcessEnv;
        now?: () => number;
        wait?: (milliseconds: number) => Promise<void>;
        onRenewalNotice?: (notice: "renew_within_2_days" | "renew_within_7_days") => void;
    });
    private jsonRequest;
    private request;
    prepareDispute(folder: BillingFolder, value: unknown): Promise<{
        state: "prepared";
        draft: import("./billingContract.js").BillingDisputeDraft;
        filing_deadline: string | null;
        next_actor: "provider";
        next_action: "review_and_file";
    }>;
    status(syncId: string): Promise<BillingStatus>;
    private prepareSource;
    resume(folder: BillingFolder): Promise<BillingStatus>;
    /** Continue a recorded job, independent of a conversation/current draft.
     * This first reads actual SS3 truth and never calls either start endpoint. */
    resumeExisting(folder: BillingFolder, syncId: string): Promise<BillingStatus>;
    prepareCompanion(folder: BillingFolder, scope?: BillingCompanionScope): Promise<BillingCompanionReadout>;
    companionStatus(folder: BillingFolder, dispatchId: string): Promise<BillingCompanionReadout>;
    /** Read-only exact-job recovery; no consent or new job is manufactured. */
    recoverCompanion(folder: BillingFolder, scope?: BillingCompanionScope): Promise<BillingStatus>;
    resumeCompanion(folder: BillingFolder, dispatchId: string, scope?: BillingCompanionScope): Promise<BillingStatus>;
    /** Bounded waiting, with no confirm method or normal-start fallback. An
     * interruption pauses this companion; host Cancel is the human operation. */
    dispatchCompanion(folder: BillingFolder, options?: BillingCompanionOptions): Promise<BillingStatus>;
    private prepareAfterWait;
    private prepareCompanionSource;
    private recoverPrepared;
    private observeCompanion;
    private continueCompanion;
    private boundStatus;
    private upload;
}
