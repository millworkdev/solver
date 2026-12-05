import { type BillingProfile } from "./billingContract.js";
export declare function parseBillingCommand(args: string[]): {
    command: string;
    flags: Map<string, string>;
};
export declare function sampleBillingProfile(directory: string, agent: "codex" | "claude"): BillingProfile;
/** Shared handoff payload only: a host may display it in the existing full-page composer. */
export declare function composeBillingTask(input: BillingProfile): {
    task: string;
    task_sha256: string;
    profile_sha256: string;
};
export declare function runBillingCli(args: string[]): Promise<void>;
