import { type ManagedAccessPreview, type ManagedQuoteInput, type ManagedQuoteResponse, type ManagedRequestOutcome } from "./managedAccessPreview.js";
type ManagedIntent = {
    input: ManagedQuoteInput;
    quoted: ManagedQuoteResponse;
    requestKey: string;
};
export declare function submitManagedWithHostApproval(access: ManagedAccessPreview, intent: ManagedIntent, refuseBaseline?: boolean): Promise<Record<string, unknown>>;
export declare function closeManagedWithHostRecovery(access: ManagedAccessPreview, intent: Omit<ManagedIntent, "input"> & {
    input?: ManagedQuoteInput;
}): Promise<ManagedRequestOutcome>;
export {};
