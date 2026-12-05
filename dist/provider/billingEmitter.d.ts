import { type BillingProfile } from "./billingContract.js";
import { BillingFolder } from "./billingFolder.js";
/** Pins the actual installed reference reader, not an editable profile label. */
export declare function billingEmitterDigest(): string;
export declare function assertBillingEmitter(profile: BillingProfile): void;
/** Accept already content-free gateway metadata. Never persist the gateway response itself. */
export declare function emitBillingUsage(folder: BillingFolder, profile: BillingProfile, input: unknown): number;
