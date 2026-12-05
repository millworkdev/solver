import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { BillingError, BILLING_VERSION, canonical, digest, parseBillingProfile, parseBillingRow, sha } from "./billingContract.js";
import { assertBillingEmitter } from "./billingEmitter.js";
const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_ROW_BYTES = 4096;
const MAX_SOURCE_BYTES = 1024 * 1024 * 1024;
function anchored(descriptor, name) {
    if (process.platform !== "linux")
        throw new BillingError("billing_companion_requires_linux");
    return `/proc/self/fd/${descriptor}/${name}`;
}
function privateFile(descriptor) {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o022) !== 0 || process.getuid && stat.uid !== process.getuid())
        throw new BillingError("billing_file_not_private");
}
/** Descriptor-relative traversal prevents ancestor replacements changing the selected folder. */
export class BillingFolder {
    descriptor;
    revisionOwner;
    revisionFiles = new Map();
    path;
    constructor(selectedPath) {
        if (process.platform !== "linux")
            throw new BillingError("billing_companion_requires_linux");
        if (!selectedPath.startsWith("/") || selectedPath.split("/").includes("..") || /[\u0000-\u001f]/.test(selectedPath))
            throw new BillingError("invalid_billing_folder");
        this.path = resolve(selectedPath);
        let descriptor = openSync("/", constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try {
            for (const component of this.path.split("/").filter(Boolean)) {
                const path = anchored(descriptor, component);
                const selected = lstatSync(path);
                if (!selected.isDirectory())
                    throw new BillingError("billing_folder_not_directory");
                const next = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
                try {
                    const opened = fstatSync(next);
                    if (!opened.isDirectory() || opened.dev !== selected.dev || opened.ino !== selected.ino)
                        throw new BillingError("billing_folder_changed");
                }
                catch (error) {
                    closeSync(next);
                    throw error;
                }
                const previous = descriptor;
                descriptor = next;
                closeSync(previous);
            }
            const stat = fstatSync(descriptor);
            if (!stat.isDirectory() || (stat.mode & 0o022) !== 0 || process.getuid && stat.uid !== process.getuid())
                throw new BillingError("billing_folder_not_private");
            this.descriptor = descriptor;
            this.assertInventory();
        }
        catch {
            closeSync(descriptor);
            throw new BillingError("unsafe_billing_folder");
        }
    }
    close() {
        try {
            closeSync(this.descriptor);
        }
        finally {
            if (this.revisionOwner)
                closeSync(this.revisionOwner.parentDescriptor);
        }
    }
    /** Create only beneath the opened parent, then verify the selected destination
     * is that exact inode before any provider bytes can be written. */
    createRevisionFolder(selectedPath) {
        if (!selectedPath.startsWith("/") || selectedPath.split("/").includes("..") || /[\u0000-\u001f]/.test(selectedPath))
            throw new BillingError("invalid_billing_folder");
        const source = fstatSync(this.descriptor), components = resolve(selectedPath).split("/").filter(Boolean);
        if (!components.length)
            throw new BillingError("new_billing_folder_required");
        let parent = openSync("/", constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        let retainedParent = false;
        try {
            for (const component of components.slice(0, -1)) {
                const path = anchored(parent, component), selected = lstatSync(path);
                if (!selected.isDirectory())
                    throw new BillingError("billing_folder_not_directory");
                const next = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
                try {
                    const opened = fstatSync(next);
                    if (!opened.isDirectory() || opened.dev !== selected.dev || opened.ino !== selected.ino)
                        throw new BillingError("billing_folder_changed");
                    if (opened.dev === source.dev && opened.ino === source.ino)
                        throw new BillingError("new_billing_folder_required");
                }
                catch (error) {
                    closeSync(next);
                    throw error;
                }
                const previous = parent;
                parent = next;
                closeSync(previous);
            }
            const name = components[components.length - 1], path = anchored(parent, name);
            try {
                mkdirSync(path, { mode: 0o700 });
            }
            catch (error) {
                if (error.code === "EEXIST")
                    throw new BillingError("billing_destination_exists");
                throw error;
            }
            const selected = lstatSync(path);
            if (!selected.isDirectory())
                throw new BillingError("billing_folder_changed");
            const created = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
            try {
                const expected = fstatSync(created);
                if (!expected.isDirectory() || expected.dev !== selected.dev || expected.ino !== selected.ino)
                    throw new BillingError("billing_folder_changed");
                const destination = new BillingFolder(selectedPath);
                try {
                    const actual = fstatSync(destination.descriptor);
                    if (actual.dev !== expected.dev || actual.ino !== expected.ino)
                        throw new BillingError("billing_folder_changed");
                    destination.revisionOwner = { parentDescriptor: parent, name, dev: expected.dev, ino: expected.ino };
                    retainedParent = true;
                    return destination;
                }
                catch (error) {
                    destination.close();
                    throw error;
                }
            }
            finally {
                closeSync(created);
            }
        }
        finally {
            if (!retainedParent)
                closeSync(parent);
        }
    }
    assertRevisionFile(name, descriptor) {
        if (!this.revisionOwner)
            return;
        const expected = this.revisionFiles.get(name), actual = fstatSync(descriptor);
        if (!expected || expected.dev !== actual.dev || expected.ino !== actual.ino)
            throw new BillingError("billing_file_changed");
    }
    /** Roll back only this instance's newly created revision. Unknown or replaced
     * entries are preserved; a pathname is never a recursive deletion authority. */
    discardRevision() {
        const owner = this.revisionOwner, actual = fstatSync(this.descriptor);
        if (!owner || owner.dev !== actual.dev || owner.ino !== actual.ino)
            throw new BillingError("billing_revision_cleanup_refused");
        let refused = false;
        for (const name of readdirSync(anchored(this.descriptor, "."))) {
            if (!this.revisionFiles.has(name)) {
                refused = true;
                continue;
            }
            let descriptor;
            try {
                descriptor = openSync(this.name(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                privateFile(descriptor);
                this.assertRevisionFile(name, descriptor);
                const selected = lstatSync(this.name(name)), opened = fstatSync(descriptor);
                if (!selected.isFile() || selected.dev !== opened.dev || selected.ino !== opened.ino)
                    throw new BillingError("billing_file_changed");
                unlinkSync(this.name(name));
                this.revisionFiles.delete(name);
            }
            catch {
                refused = true;
            }
            finally {
                if (descriptor !== undefined)
                    closeSync(descriptor);
            }
        }
        try {
            const selected = lstatSync(anchored(owner.parentDescriptor, owner.name));
            if (refused || !selected.isDirectory() || selected.dev !== owner.dev || selected.ino !== owner.ino
                || readdirSync(anchored(this.descriptor, ".")).length !== 0)
                throw new BillingError("billing_revision_cleanup_refused");
            rmdirSync(anchored(owner.parentDescriptor, owner.name));
        }
        catch {
            throw new BillingError("billing_revision_cleanup_refused");
        }
    }
    name(name) {
        if (!/^(?:profile\.json|usage\.jsonl|manifest\.json|chunk-\d{6}\.jsonl)$/.test(name))
            throw new BillingError("billing_filename_refused");
        return anchored(this.descriptor, name);
    }
    assertInventory() {
        const entries = readdirSync(anchored(this.descriptor, "."));
        if (entries.length > 10004)
            throw new BillingError("billing_folder_too_many_files");
        for (const name of entries) {
            const descriptor = openSync(this.name(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                privateFile(descriptor);
                this.assertRevisionFile(name, descriptor);
            }
            finally {
                closeSync(descriptor);
            }
        }
    }
    read(name, maximum = MAX_CHUNK_BYTES) {
        const descriptor = openSync(this.name(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const stat = fstatSync(descriptor);
            privateFile(descriptor);
            this.assertRevisionFile(name, descriptor);
            if (!stat.isFile() || stat.size > maximum)
                throw new BillingError("billing_file_refused");
            const buffer = Buffer.alloc(stat.size + 1);
            let length = 0;
            while (length < buffer.length) {
                const count = readSync(descriptor, buffer, length, buffer.length - length, null);
                if (!count)
                    break;
                length += count;
            }
            const after = fstatSync(descriptor);
            if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
                throw new BillingError("billing_file_changed");
            return buffer.subarray(0, length);
        }
        finally {
            closeSync(descriptor);
        }
    }
    json(name, maximum) {
        try {
            return JSON.parse(this.read(name, maximum).toString("utf8"));
        }
        catch {
            throw new BillingError("invalid_billing_file");
        }
    }
    write(name, bytes) {
        let descriptor;
        try {
            descriptor = openSync(this.name(name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        }
        catch (error) {
            if (this.revisionOwner && !this.revisionFiles.has(name))
                throw new BillingError("billing_output_conflict");
            if (error.code === "EEXIST" && this.read(name, 4 * 1024 * 1024).equals(Buffer.from(bytes)))
                return;
            throw new BillingError("billing_output_conflict");
        }
        try {
            privateFile(descriptor);
            const created = fstatSync(descriptor);
            if (!created.isFile())
                throw new BillingError("billing_special_file_refused");
            if (this.revisionOwner)
                this.revisionFiles.set(name, { dev: created.dev, ino: created.ino });
            const buffer = Buffer.from(bytes);
            let offset = 0;
            while (offset < buffer.length)
                offset += writeSync(descriptor, buffer, offset);
        }
        finally {
            closeSync(descriptor);
        }
    }
    append(row, profile) {
        const validated = parseBillingRow(row, profile);
        const descriptor = openSync(this.name("usage.jsonl"), constants.O_WRONLY | (this.revisionOwner ? 0 : constants.O_CREAT) | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
        try {
            privateFile(descriptor);
            this.assertRevisionFile("usage.jsonl", descriptor);
            const bytes = Buffer.from(canonical(validated) + "\n");
            if (bytes.length > MAX_ROW_BYTES || writeSync(descriptor, bytes) !== bytes.length)
                throw new BillingError("billing_spool_incomplete");
        }
        finally {
            closeSync(descriptor);
        }
    }
    *rows(profile, onBytes) {
        const descriptor = openSync(this.name("usage.jsonl"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const stat = fstatSync(descriptor);
            privateFile(descriptor);
            this.assertRevisionFile("usage.jsonl", descriptor);
            if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES)
                throw new BillingError("billing_source_refused");
            const buffer = Buffer.alloc(65536);
            let pending = Buffer.alloc(0);
            let total = 0;
            for (;;) {
                const count = readSync(descriptor, buffer, 0, buffer.length, null);
                if (!count)
                    break;
                total += count;
                if (total > MAX_SOURCE_BYTES)
                    throw new BillingError("billing_source_refused");
                const bytes = buffer.subarray(0, count);
                onBytes?.(bytes);
                pending = Buffer.concat([pending, bytes]);
                let start = 0;
                let newline;
                while ((newline = pending.indexOf(10, start)) >= 0) {
                    const line = pending.subarray(start, newline);
                    start = newline + 1;
                    if (line.length < 1 || line.length > MAX_ROW_BYTES)
                        throw new BillingError("invalid_billing_row");
                    try {
                        yield parseBillingRow(JSON.parse(line.toString("utf8")), profile);
                    }
                    catch {
                        throw new BillingError("invalid_billing_row");
                    }
                }
                pending = pending.subarray(start);
                if (pending.length > MAX_ROW_BYTES)
                    throw new BillingError("invalid_billing_row");
            }
            const after = fstatSync(descriptor);
            if (pending.length || total !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
                throw new BillingError("billing_source_changed_or_truncated");
        }
        finally {
            closeSync(descriptor);
        }
    }
}
export function folderProfile(folder, fixture = false) {
    const profile = parseBillingProfile(folder.json("profile.json", 32768), fixture);
    assertBillingEmitter(profile);
    if (profile.billing_folder !== folder.path)
        throw new BillingError("profile_folder_mismatch");
    return profile;
}
export function compileBillingFolder(folder, options = {}) {
    folder.assertInventory();
    const profile = folderProfile(folder, options.fixture);
    if (options.supersedes !== undefined && !sha(options.supersedes))
        throw new BillingError("invalid_supersession_digest");
    const chunks = [];
    const totals = {};
    const sourceHash = createHash("sha256");
    let rows = 0;
    let chunk = "";
    let chunkRows = 0;
    let chunkBytes = 0;
    const flush = () => {
        if (!chunkRows)
            return;
        const index = chunks.length;
        if (index >= 10000)
            throw new BillingError("billing_chunk_limit");
        const name = `chunk-${String(index).padStart(6, "0")}.jsonl`;
        if (options.verifyOnly) {
            if (!folder.read(name).equals(Buffer.from(chunk)))
                throw new BillingError("billing_source_changed");
        }
        else
            folder.write(name, chunk);
        chunks.push({ index, name, sha256: digest(chunk), bytes: Buffer.byteLength(chunk), rows: chunkRows });
        chunk = "";
        chunkRows = 0;
        chunkBytes = 0;
    };
    for (const row of folder.rows(profile, bytes => { sourceHash.update(bytes); })) {
        const line = canonical(row) + "\n";
        const bytes = Buffer.byteLength(line);
        if (chunkBytes + bytes > MAX_CHUNK_BYTES || chunkRows === 500)
            flush();
        chunk += line;
        chunkBytes += bytes;
        chunkRows++;
        rows++;
        totals[row.token_class] = (totals[row.token_class] ?? 0n) + BigInt(row.quantity);
    }
    flush();
    const manifest = { schema_version: BILLING_VERSION, supplier_id: profile.supplier_id, period: profile.period,
        schedule_sha256: profile.schedule_sha256, profile_sha256: digest(canonical(profile)), source_sha256: sourceHash.digest("hex"),
        source_revision: profile.source_revision, supersedes_manifest_sha256: options.supersedes ?? null, semantics: profile.semantics,
        emitter_grain: profile.emitter_grain, settlement_basis: profile.settlement_basis, finalization_lag_seconds: profile.finalization_lag_seconds,
        coverage_exclusion_tokens: profile.coverage_exclusion_tokens, row_count: rows,
        totals: Object.fromEntries(Object.entries(totals).map(([key, quantity]) => [key, String(quantity)])), chunks };
    if (options.verifyOnly) {
        if (canonical(folder.json("manifest.json", 4 * 1024 * 1024)) !== canonical(manifest))
            throw new BillingError("billing_source_changed");
    }
    else
        folder.write("manifest.json", canonical(manifest) + "\n");
    return manifest;
}
export function readSealedBillingManifest(folder, fixture = false) {
    const profile = folderProfile(folder, fixture), supplied = folder.json("manifest.json", 4 * 1024 * 1024);
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied))
        throw new BillingError("invalid_billing_manifest");
    const prior = supplied.supersedes_manifest_sha256;
    if (prior !== null && !sha(prior))
        throw new BillingError("invalid_billing_manifest");
    // Verify the existing source, chunks and manifest without writing to the folder.
    const manifest = compileBillingFolder(folder, { fixture, ...(prior === null ? {} : { supersedes: prior }), verifyOnly: true });
    return { profile, manifest };
}
export function billingPreview(folder) {
    const rows = [];
    for (const row of folder.rows(folderProfile(folder))) {
        rows.push(row);
        if (rows.length === 6)
            break;
    }
    return { authority: "provider_source_only", rows: rows.slice(0, 5), more: rows.length > 5 };
}
