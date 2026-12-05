import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { BILLING_SCOPES, BillingError, assertBillingTransportOrigins, record, utc } from "./billingContract.js";
import { detectOsCredentialStore, runProviderLogin } from "./supplierCli.js";
export function refuseBillingEnvironment(environment = process.env) {
    if (environment.MILLWORK_PROVIDER_API_KEY || environment.SOLVERAPI_API_KEY || environment.MILLWORK_PROVIDER_KEY_FILE)
        throw new BillingError("environment_credential_refused");
}
function parseCredential(raw) {
    try {
        const value = record(JSON.parse(raw), ["key", "api_origin", "expires_at", "scopes"]);
        const scopes = value.scopes;
        if (typeof value.key !== "string" || !/^solverapi_scoped_[A-Za-z0-9_-]{20,200}$/.test(value.key) || !utc(value.expires_at)
            || !Array.isArray(scopes) || scopes.length !== 3 || BILLING_SCOPES.some(scope => !scopes.includes(scope)))
            throw new Error();
        return value;
    }
    catch {
        throw new BillingError("renew_key");
    }
}
/** Explicitly approved headless storage, outside the billing folder; never a dotenv key reader. */
export function billingPrivateFileStore(file, billingFolder) {
    const path = resolve(file);
    if (process.platform !== "linux" || !file.startsWith("/") || !path.endsWith("/billing-credential") || file.split("/").includes("..")
        || path === resolve(billingFolder) || path.startsWith(resolve(billingFolder) + "/"))
        throw new BillingError("private_credential_path_refused");
    const access = (write, operation) => {
        let parent = openSync("/", constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        try {
            for (const component of dirname(path).split("/").filter(Boolean)) {
                const candidate = `/proc/self/fd/${parent}/${component}`;
                const before = lstatSync(candidate);
                if (!before.isDirectory() || before.isSymbolicLink())
                    throw new BillingError("private_credential_directory_required");
                const next = openSync(candidate, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
                closeSync(parent);
                parent = next;
                const opened = fstatSync(parent);
                if (opened.dev !== before.dev || opened.ino !== before.ino)
                    throw new BillingError("private_credential_directory_required");
            }
            const directory = fstatSync(parent);
            if (!directory.isDirectory() || (directory.mode & 0o077) || directory.uid !== process.getuid())
                throw new BillingError("private_credential_directory_required");
            const descriptor = openSync(`/proc/self/fd/${parent}/billing-credential`, (write ? constants.O_WRONLY | constants.O_CREAT : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
            try {
                const stat = fstatSync(descriptor);
                if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.size > 8192)
                    throw new BillingError("private_credential_file_required");
                return operation(descriptor);
            }
            finally {
                closeSync(descriptor);
            }
        }
        finally {
            closeSync(parent);
        }
    };
    return { available: true, write(raw) { access(true, descriptor => { ftruncateSync(descriptor, 0); const bytes = Buffer.from(raw); if (writeSync(descriptor, bytes) !== bytes.length)
            throw new BillingError("credential_storage_failed"); }); },
        read() { try {
            return access(false, descriptor => readFileSync(descriptor, "utf8"));
        }
        catch {
            return undefined;
        } } };
}
export function billingCredentialReader(store) {
    return { read() { const raw = store.read(); return raw ? parseCredential(raw) : undefined; } };
}
export async function renewBillingCredential(profile, store, options = {}) {
    refuseBillingEnvironment(options.environment);
    const environment = options.environment ?? process.env;
    if (environment.MILLWORK_PROVIDER_API_URL && environment.MILLWORK_PROVIDER_API_URL !== profile.api_origin)
        throw new BillingError("approved_origin_mismatch");
    assertBillingTransportOrigins(profile, options.fixture);
    if (!store.available)
        throw new BillingError("approve_private_credential_fallback");
    let renewed;
    const showApproval = options.showApproval ?? (text => { process.stderr.write(text); });
    showApproval(`Approved API origin: ${profile.api_origin}\nScopes: ${BILLING_SCOPES.join(", ")}\nMaximum lifetime: 30 days. Review in your signed-in owner session.\n`);
    const transport = async (input, init) => {
        if (new URL(String(input)).origin !== profile.api_origin)
            throw new BillingError("approved_origin_mismatch");
        const response = await (options.fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) });
        if (!response.ok)
            return new Response(null, { status: response.status });
        if (!response.body)
            throw new BillingError("billing_login_failed");
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        try {
            for (;;) {
                const part = await reader.read();
                if (part.done)
                    break;
                size += part.value.length;
                if (size > 16384)
                    throw new BillingError("billing_login_failed");
                chunks.push(part.value);
            }
        }
        finally {
            await reader.cancel().catch(() => undefined);
        }
        const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (String(input).endsWith("/exchange")) {
            if (raw.api_origin !== profile.api_origin || raw.credential_kind !== "provider_scoped_keys")
                throw new BillingError("approved_origin_mismatch");
            renewed = parseCredential(JSON.stringify({ key: raw.key, api_origin: profile.api_origin, expires_at: raw.expires_at, scopes: raw.scopes }));
            const lifetime = Date.parse(renewed.expires_at) - Date.now();
            if (lifetime <= 0 || lifetime > 30 * 86400000)
                throw new BillingError("invalid_credential_lifetime");
            return new Response(JSON.stringify({ key: renewed.key, scopes: renewed.scopes }), { status: response.status });
        }
        if (typeof raw.handoff_id !== "string" || !/^plh_[A-Za-z0-9_-]{1,100}$/.test(raw.handoff_id)
            || raw.approval_path !== `/provider/handoff/${raw.handoff_id}`)
            throw new BillingError("billing_login_failed");
        return new Response(JSON.stringify({ handoff_id: raw.handoff_id, approval_path: raw.approval_path }), { status: response.status });
    };
    const adapter = { available: true, read: () => undefined, write() {
            if (!renewed)
                throw new BillingError("renew_key");
            store.write(JSON.stringify(renewed));
        } };
    try {
        await runProviderLogin(new Map([["--client", "Billing companion"], ["--scopes", BILLING_SCOPES.join(",")], ["--days", "30"]]), {
            apiUrl: profile.api_origin, dashboardUrl: profile.dashboard_origin, osStore: adapter, fetchImpl: transport,
            timeoutMs: options.timeoutMs, stdout() { }, stderr: showApproval,
        });
    }
    catch (error) {
        if (error instanceof BillingError)
            throw error;
        throw new BillingError("billing_login_failed");
    }
    return { key_renewed: true };
}
export function defaultBillingStore() { return detectOsCredentialStore("millwork-billing-key"); }
/** Renewal is advice only; an expired credential cannot dispatch a request. */
export function billingRenewalNotice(expiresAt, now = Date.now()) {
    const remaining = Date.parse(expiresAt) - now;
    if (!Number.isFinite(remaining) || remaining <= 0)
        return "expired";
    if (remaining <= 2 * 86400000)
        return "renew_within_2_days";
    return remaining <= 7 * 86400000 ? "renew_within_7_days" : null;
}
