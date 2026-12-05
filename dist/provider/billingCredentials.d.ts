import { type BillingProfile } from "./billingContract.js";
import { type BillingCredentialReader } from "./billingClient.js";
import { type ProviderCredentialStore } from "./supplierCli.js";
export declare function refuseBillingEnvironment(environment?: NodeJS.ProcessEnv): void;
/** Explicitly approved headless storage, outside the billing folder; never a dotenv key reader. */
export declare function billingPrivateFileStore(file: string, billingFolder: string): ProviderCredentialStore;
export declare function billingCredentialReader(store: ProviderCredentialStore): BillingCredentialReader;
export declare function renewBillingCredential(profile: BillingProfile, store: ProviderCredentialStore, options?: {
    fixture?: boolean;
    fetchImpl?: typeof fetch;
    showApproval?: (text: string) => void;
    timeoutMs?: number;
    environment?: NodeJS.ProcessEnv;
}): Promise<{
    key_renewed: true;
}>;
export declare function defaultBillingStore(): ProviderCredentialStore;
/** Renewal is advice only; an expired credential cannot dispatch a request. */
export declare function billingRenewalNotice(expiresAt: string, now?: number): "renew_within_2_days" | "renew_within_7_days" | "expired" | null;
