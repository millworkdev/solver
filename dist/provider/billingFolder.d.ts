import { type BillingManifest, type BillingProfile, type BillingRow } from "./billingContract.js";
/** Descriptor-relative traversal prevents ancestor replacements changing the selected folder. */
export declare class BillingFolder {
    private readonly descriptor;
    private revisionOwner?;
    private readonly revisionFiles;
    readonly path: string;
    constructor(selectedPath: string);
    close(): void;
    /** Create only beneath the opened parent, then verify the selected destination
     * is that exact inode before any provider bytes can be written. */
    createRevisionFolder(selectedPath: string): BillingFolder;
    private assertRevisionFile;
    /** Roll back only this instance's newly created revision. Unknown or replaced
     * entries are preserved; a pathname is never a recursive deletion authority. */
    discardRevision(): void;
    private name;
    assertInventory(): void;
    read(name: string, maximum?: number): Buffer;
    json(name: string, maximum?: number): unknown;
    write(name: string, bytes: string): void;
    append(row: BillingRow, profile: BillingProfile): void;
    rows(profile: BillingProfile, onBytes?: (bytes: Buffer) => void): Generator<BillingRow>;
}
export declare function folderProfile(folder: BillingFolder, fixture?: boolean): BillingProfile;
export declare function compileBillingFolder(folder: BillingFolder, options?: {
    fixture?: boolean;
    supersedes?: string;
    verifyOnly?: boolean;
}): BillingManifest;
export declare function readSealedBillingManifest(folder: BillingFolder, fixture?: boolean): {
    profile: BillingProfile;
    manifest: BillingManifest;
};
export declare function billingPreview(folder: BillingFolder): {
    authority: "provider_source_only";
    rows: BillingRow[];
    more: boolean;
};
