# @millwork/solver

TypeScript client for Millwork Solver.

## Install

```bash
npm install @millwork/solver
```

`npm install @millwork/solver` resolves the `latest` dist-tag. Pin an exact
version for reproducible application builds.

## CLI

Start the complete terminal setup with one command:

```bash
npx --yes @millwork/solver tenant start
```

First [configure your organization's Millwork API key](https://docs.getmillwork.dev/get-started/tenant-start#configure-your-api-key)
as `SOLVERAPI_API_KEY` in the terminal where you will run Millwork. Reuse a key
you saved or create one in [API keys](https://app.getmillwork.dev/keys).
`millwork doctor --json` checks this terminal without contacting the API.
A passing local check does not verify the key or account access.

To use your own provider account, add `--template byok-open-model` to the
setup command. Choose from the providers and models offered to your
organization. OpenRouter uses browser approval; other enabled providers use
Millwork's private key-entry page. Keep provider keys and approval codes out
of the terminal and conversation. Return to the terminal where you started.

Review each plan's effects, model, payer, platform fee, model budget and time
limit. A funded Millwork-model plan can include the free test and paid run in
one approval. Connecting your own provider account asks separately before
its paid run. A model call already running can exceed its budget.

Keep the application ID and the printed inspection and continuation commands.
Use inspection to read progress and continuation when you are ready to proceed.
If the browser cannot open here, use the private link on your browser device.
The [CLI guide](https://docs.getmillwork.dev/get-started/tenant-start) covers
expired links, interrupted setup, funding and failed runs. A completed setup
retains its answer and receipt; continuing it does not repeat the paid run.

With the CLI installed, `millwork provider list` reads available providers
separately from existing connections. `provider connect <source-id>` starts
the guided journey and may reuse a connection. `provider rotate <connection-id>`
checks replacement access before switching. `provider disconnect <connection-id>`
shows affected models before disabling that connection and scheduling saved-key
removal. Follow [provider connection guidance](https://docs.getmillwork.dev/guides/connect-a-source)
for returned IDs, confirmations and recovery.

After setup, `millwork tenant show` reports the selected model and preset.
Use that preset with `millwork run --preset <id> --objective "<task>"` for
another task. To change models, read `millwork models list` and use the model
key and deployment ID from one row. Review the provider, payer and any paid
test before approving; a failed replacement preserves the prior selection.

Name the output check for a run with `--verifier-id`. If you name none, the CLI
with an organization key uses the check saved for your organization and shows it
before you approve the run. If that check cannot be used, the run stops before submission and gives the
reason. If none is saved, only the basic check runs: it confirms that output is
present, not that it is correct. `--basic-check` chooses the basic check for one
run. Direct SDK calls never read the saved check, so pass `verifier_id` yourself.

`millwork run --execution-id <id> --json` returns `check_feedback` for that run.
Report a pass only when `availability` is `available` and `is_correct` is `true`.

Live runs by one organization member share that member's monthly allowance,
whether they use a Millwork model or your own provider account. If a run returns
`managed_pool_capacity_exhausted`, read its detail and the member's remaining
allowance before you approve a smaller run or ask an owner to change the limit.

`millwork --version --json` reports the installed version; `millwork docs`
links to the current guides. Read [API, SDK and MCP](https://docs.getmillwork.dev/guides/api-sdk-mcp)
for the available interfaces. A provider named in an example is not
necessarily available to your organization.

## Smallest working example

```ts
import { Solver, SolverApiError } from "@millwork/solver";

const solver = new Solver({
  apiKey: process.env.SOLVERAPI_API_KEY!,
  baseUrl: "https://api.getmillwork.dev/v1",
});

const { items } = await solver.arms.list();
console.log(items.length);
```

`baseUrl` stays explicit and the SDK never rewrites a caller-configured
origin. `https://api.getmillwork.dev/v1` is the documented production API
base; use the base and API key your administrator gives you. `bootstrapTenant`
is a tenant-provisioning call, not the first-run step; see the optional
section below.

## Verifier lifecycle

`verifiers` supports register, list, get, update, test and retire. This public
example runs with an installed `@millwork/solver` package and an endpoint that
implements the [output-check contract](https://docs.getmillwork.dev/cookbook/output-checks/build-the-dock#the-endpoint-contract):

```js
import { randomUUID } from "node:crypto";
import { Solver } from "@millwork/solver";

const solver = new Solver({ apiKey: process.env.SOLVERAPI_API_KEY,
  baseUrl: "https://api.getmillwork.dev/v1" });
const registered = await solver.verifiers.create({
  display_name: "My output check", version: "1.0.0", kind: "endpoint",
  endpoint: { url: process.env.VERIFIER_URL, auth_ref: "" },
  input_data_classes: ["public"],
  scoring: { correctness: "boolean_anchors", quality: "scalar_0_1" },
}, { idempotencyKey: randomUUID() });
console.log(registered.verifier_id, await solver.verifiers.test(registered.verifier_id,
  { idempotencyKey: randomUUID() }));
```

For a protected endpoint, register that endpoint with the same secretless
`verifiers.create` body, then use **its** `verifier_id` for the private handoff.
The SDK does not send an `access` field: the protected connection is established
by `verifierConnection`. Give `continue_url` only to the intended person through
your host's private browser handoff. The callback below belongs to that host
and must not log or expose the URL. Enter the endpoint key only on the private
page, never in SDK arguments.

```js
import { randomUUID } from "node:crypto";
export async function startProtected(solver, verifierId, trustedAppOrigin, openPrivateUrl) {
  const intent = await solver.verifierConnection.createIntent(verifierId,
    { kind: "preset_days", days: 90 }, { idempotencyKey: randomUUID() });
  if (new URL(intent.continue_url).origin !== new URL(trustedAppOrigin).origin)
    throw new Error("Unexpected private-entry origin");
  await openPrivateUrl(intent.continue_url);
  return intent.intent_id;
}

export async function continueProtected(solver, verifierId, operationKey) {
  return solver.verifierConnection.continue(verifierId, operationKey, randomUUID());
}
```

If `next_action` is `enter_key`, finish private entry and continue again.
If it is `resume`, keep the **same** operation key with a **fresh** request
idempotency key. `start_again` means the endpoint test failed; fix the endpoint
or key and create a new intent. `inspect` means another state intervened; read
`solver.verifierConnection.inspect(verifierId, { operationKey })` before acting.
`refused` means the server rejected the change with a non-retryable client error;
read its `error.status` and `error.title`, inspect that operation, and correct the
cause before another action. A `401` or `403` throws `SolverApiError` instead
of returning a lifecycle outcome. `done` is based on a connection
read, not a write acknowledgement. To replace an active key or restore a
disconnected one, create a new intent and follow the same private-entry path.
To disconnect, call `solver.verifierConnection.disconnect(verifierId, operationKey, requestKey, true)` only after
your caller has explicitly confirmed the action. Millwork stopping use of its
key does not revoke it at your endpoint. A governed run still requires its own
authorization and uses the registered `verifier_id`.

## Move a saved model to your own provider account

Connect and test the provider account first. Then name the tested deployment of
the same model:

```ts
await solver.arms.update(armId, {
  replacement_model_access: { model_deployment_id: deploymentId },
}, { idempotencyKey });
```

For an account model your organization authorized, pass its
`route_authority_id` instead. Millwork checks that the provider and model match
before it switches the saved model.

## Status

- `arms`, `verifiers`, `apiKeys`, `executions`, `receipts`, `proposals`, and
  `usage` wrap the live backend routes when you supply a key and base URL.
- `executions.events()` polls with `after=<event_id>` and stops after a
  terminal execution lifecycle event. It does not invent a socket transport.
- Eligible live routes invoke the selected ready arm. Check the terminal result
  and receipt: a `running` status alone is not proof that a provider answered.

## Compatibility

Named support is Node 20 and Node 22. `engines.node` is `>=20`.
License is Apache-2.0.

## Errors

Non-2xx responses throw `SolverApiError` with the parsed Problem body
(`type`, `status`, `detail`, `instance`, `errors`, `retryAfterS`). Network or
unparseable bodies throw `SolverApiNetworkError`. Do not string-parse
`error.message`. Automatic retries apply only to safe reads and mutations that
already carry a caller-owned idempotency key.

## Optional: tenant bootstrap

`bootstrapTenant` creates a tenant and first API key in environments where
that provisioning route is enabled. For the hosted service, obtain your
organization's access and key through the dashboard. This function is not
an alternative when a local key is missing.

```ts
import { bootstrapTenant } from "@millwork/solver";

const tenant = await bootstrapTenant({
  baseUrl: "https://api.getmillwork.dev/v1",
  displayName: "Acme Corp",
});
```

## Release notes

See the version history on the
[npm package page](https://www.npmjs.com/package/@millwork/solver?activeTab=versions).

## Provider tools

The separate `@millwork/solver/provider` entry checks model-route metadata
without an API key or network. From the directory containing this installed
package, create and check a local practice feed:

```bash
npx --no-install millwork supplier init --directory my-provider-feed
cd my-provider-feed
npx --no-install millwork offer check --profile profile.json --feed feed.json --context context.json --json
npx --no-install millwork offer --help
```

The sample uses a fixture identity. Replace it with your profile and complete
workspace-issued validation context before submitting. A nonconformant report
exits with code 2; correct the findings before any submission.

For JavaScript or TypeScript, import `checkProviderFeed` and `ProviderClient`
from `@millwork/solver/provider`. The offline check accepts the feed and a
context containing the profile. Online methods include `workspace()`,
`checkFeedOnline(feed, feedEtag)` and
`routeLifecycle(routeId, { revision_id, subject_sha256, lifecycle: "deprecated" }, feedEtag)`.
Read the workspace first and retain its exact feed token with the draft.
Writes make one attempt; a conflict needs a new read and your explicit
comparison before another submission.

Online access is by invitation and must be enabled for your organization.
An owner or admin creates an expiring provider machine key in the browser.
Use only the permitted scopes and pass its secret privately as
`MILLWORK_PROVIDER_API_KEY`, with `MILLWORK_PROVIDER_API_URL` including `/v1`.
A customer execution key cannot replace it. Keep secrets out of command
arguments, files and logs. The package enables no organization or route.
See [the provider guide](https://docs.getmillwork.dev/providers/index).

## Prepare a billing-only folder

This source candidate adds an offline billing companion for Linux and a typed
upload client. Production ingestion is not available from this change. Check
`millwork supplier billing --help` in the installed version before proceeding.
Codex and Claude use the same commands and data contract; the `--agent` choice
changes only the prepared handoff label. The companion requires Node.js 20 or
later and Linux `/proc/self/fd` directory traversal. It refuses other systems
before opening a folder. A native macOS or Windows companion is not claimed.

1. Select an absolute, billing-only folder on the machine running the gateway.
   Do not select the application directory or a folder containing a dotenv file,
   account configuration, keys, prompts, responses, customer IDs or bank data.
   Create the new folder with one of these commands:

   ```bash
   millwork supplier billing init --directory /srv/provider/billing-export --agent codex
   # For Claude, use the same command with --agent claude.
   ```

   The sample has example identity and no network side effects. An existing
   directory is never replaced. The folder may contain only `profile.json`,
   `usage.jsonl`, compiled `chunk-000000.jsonl` files and `manifest.json`.
   The companion rejects symlinks, special files, hardlinks, files owned by
   another user, and group/world-writable files or folders.

2. Review `profile.json` with the provider. Replace the example supplier, isolated
   Pool Account, Schedule digest, UTC period, model, token classes, exact decimal
   Tariff rates and approved API/dashboard origins. Keep `billing_folder` equal
   to the selected absolute path and `emitter_sha256` equal to the installed
   reference reader digest supplied by `init`. Record source revision, event or
   cumulative-snapshot semantics, finalization lag and any declared coverage
   exclusion. Idle, committed-capacity and minimum-charge fields require the
   legacy process: the revised-mode profile refuses them and names the class of
   field. A bare vLLM reader is not supported. `server_aggregate` is cross-check
   only and cannot establish an amount.

3. Configure the shipped metadata reader rather than asking an agent to write
   metering code. `metadata_proxy` reads closed events shaped as follows; each
   quantity is a decimal integer string, including values above JavaScript's
   safe-integer limit:

   ```json
   {"source_id":"evt_1","occurred_at":"2026-11-01T00:00:00.000Z","model_key":"example/model","credential_ref":"pool_example","usage":{"input_tokens":"120","output_tokens":"18"}}
   ```

   The LiteLLM-style reader accepts only `request_id`, `start_time`, `model`,
   `credential_alias` and `usage: {prompt_tokens, completion_tokens}`. It expects
   a metadata-only export in that shape, not a raw LiteLLM request/response log.
   For either reader, the credential reference is the profile's Pool Account
   alias, never an API key. Both reference readers currently emit per-request
   event input/output classes. Other contracted classes and snapshot or aggregate
   exports must supply typed billing rows matching the declared profile.

   ```bash
   millwork supplier billing emit --directory /srv/provider/billing-export < metadata-only.jsonl
   millwork supplier billing doctor --directory /srv/provider/billing-export
   millwork supplier billing compile --directory /srv/provider/billing-export
   millwork supplier billing preview --directory /srv/provider/billing-export
   millwork supplier billing task --directory /srv/provider/billing-export
   ```

   Emission validates the whole metadata event before appending canonical typed
   rows. Keep the provider's original export outside this folder. Replaying the
   spool preserves source ID, correction type and token class; it does not create
   new source identity. The compiler reads at most a bounded line/chunk at a time,
   seals source/profile/chunk hashes and writes chunks of at most 500 rows and
   256 KiB. An exact compile retry reuses identical bytes. A changed source needs
   a new folder/source revision, with `compile --supersedes <old-manifest-sha256>`;
   it never overwrites an old manifest. Retractions have negative quantities;
   a lone retraction remains valid. Snapshot totals in the manifest are raw
   transport control totals across rows, not a summed period balance. Server
   reconciliation must apply snapshot supersession before determining any floor.
   No local total is accepted payable.

   Preview shows at most five typed source rows and whether more exist. Task
   output is a static, digest-bound payload usable by the existing full-page
   handoff composer; it creates no second dashboard shell and copies no source
   prose into instructions. An agent treats every source value as data. A
   support or recovery request never permits adding the application environment
   or account configuration to this folder or to a support bundle.

4. When the production job service is released for your organization, the
   signed-in owner renews machine access through the human loopback-PKCE flow:

   ```bash
   millwork supplier billing login --directory /srv/provider/billing-export
   millwork supplier billing resume --directory /srv/provider/billing-export
   millwork supplier billing status --directory /srv/provider/billing-export --sync sync_returned_id
   ```

   Login shows the approved host, scopes and lifetime for human review. The new
   path requires organization-scoped `meter:write`, `earnings:read` and
   `dispute:prepare` access, with a lifetime at most 30 days. Existing user-login
   credentials cannot substitute. Renewal prints only `key_renewed`; the secret
   stays in a separately named OS credential store. If the store is unavailable,
   the human may explicitly approve a file named `billing-credential` outside the
   billing folder using `--private-credential-file <path> --approve-private-file`.
   Its existing parent must be owned by that user with mode 0700; the file must
   be mode 0600. Repeat both options for subsequent commands using that fallback.
   No key is accepted from an environment variable, dotenv file or command flag
   on the new path. A different `MILLWORK_PROVIDER_API_URL` is refused. Existing
   `offer` and `supplier` commands retain their current environment-key behavior.

   An upload makes one attempt per operation. After an uncertain response,
   explicitly run `resume` with the same sealed folder. The server returns the
   original `sync_id` and checkpoint; completed chunks are not resent. Every
   authenticated request refuses redirects, including same-origin redirects.
   The client checks the original source again before any upload, so replacing
   a local manifest cannot authorize sending an arbitrary file.

The closed job schema is exported as `BILLING_STATUS_SCHEMA` from
`@millwork/solver/provider`:

| Field | Meaning |
|---|---|
| `schema_version` | `millwork.billing.v1` |
| `sync_id`, `manifest_sha256` | Original job and sealed-manifest identity |
| `state` | `draft`, `uploading`, `checking`, `awaiting_provider`, `awaiting_millwork`, `complete`, `failed` |
| `next_actor` | `provider`, `operator`, `none` |
| `next_action` | `none`, `resume_upload`, `declare_format`, `fix_and_reupload`, `reexport_window`, `renew_key`, `await_millwork`, `finance_review` |
| `observed_at` | Authoritative observation time; the CLI reports it as last confirmed, not a claim of current freshness |
| `checkpoint` | `next_chunk` and SHA-256 of canonical `{manifest_sha256,next_chunk}` |

Unknown fields/enums are refused. `complete` means all chunks were received and
checked, not that a period was issued or paid. A missing meter feed is represented
by `awaiting_provider` and a renew/resume/re-export action, without inventing a new
state. The client paths are `/v1/providers/meter/jobs`, `/{sync_id}`,
`/{sync_id}/chunks/{index}` and `/{sync_id}/seal` under that collection. Only the
SDK test fixture implements these paths in this change. The existing production
login enum and backend remain unchanged. The fixture extends the shipped
single-use PKCE flow for organization credentials; it is not live access evidence.


### Correct a sealed provider feed

Use the closed correction packet from the authorized reconciliation workspace.
Its schema is `millwork.supplier-correction.v1`; the companion accepts only the
reason, field, rule, opaque source reference, manifest digest, source-group band
and next action. It rejects extra prose, expected amounts, comparison details and
confirmation tokens. A packet asking for finance review or waiting is not repair
authority.

The source SDK and server share one maintained correction grammar. Opaque packet
references contain 1–128 ASCII letters, digits, underscores or hyphens; `task-1`
is a valid reference. Source row identifiers instead use the meter identifier
grammar, including dots, colons and slashes after an initial letter or digit,
with its credential exclusions. Neither field is a place for credentials.

Create `correction-request.json` with exactly `packet` and `rule`. The packet is
the complete closed packet. The rule has exactly `field`, `operation` and
`aliases`, and must match the packet's named field and rule. For an identifier
mapping, use `field: "request_key"`, `operation: "identifier_alias"` and an object
mapping provider-owned source identifiers to their corrected identifiers. The
companion checks collisions against unchanged identifiers too. Sealed-folder
repair supports identifier aliases only for a declared snapshot profile. The raw
cell helpers can trim identifiers, normalize lexical integers without changing
their value, or normalize explicitly UTC timestamps; those rules cannot change
already canonical sealed rows and return `rule_not_applicable_to_sealed_source`,
including signed event-retraction quantities. They never infer a timezone, turn
null into zero, or change a rate, amount, tax or credit.

```bash
millwork supplier billing repair --directory /srv/provider/billing-export --output-directory /srv/provider/billing-corrected < correction-request.json
millwork supplier billing preview --directory /srv/provider/billing-corrected
millwork supplier billing resume --directory /srv/provider/billing-corrected
millwork supplier billing status --directory /srv/provider/billing-corrected --sync <returned-sync-id>
```

Repair is offline and creates no job. It verifies the packet against every sealed
source, chunk and manifest byte, leaves the original folder untouched, and writes
a new source revision in a new folder. The new manifest names the old manifest as
`supersedes_manifest_sha256`. A no-op, wrong manifest, changed source, alias
collision or existing destination refuses. Source-format values rejected before
sealing must be corrected in the provider's metadata and passed through the pinned
reader again; a sealed canonical value is not an invitation to invent new usage.

An existing destination returns `billing_destination_exists`. If copying or
compiling the new revision fails, repair removes only files it created, checked
against their recorded inodes through the opened directory. Replaced or unknown
entries are preserved; `billing_revision_cleanup_refused` retains the original
failure as its cause. It never recursively removes a selected pathname.

The new revision keeps the profile's declared semantics. Any identifier-changing
event repair returns `event_correction_requires_retraction` before creating a
destination or job: a supersession link cannot cancel an old event. Repair does
not manufacture compensating retractions or switch the source to snapshot mode.
Snapshot projection uses the revised snapshot. Local manifest totals and job
receipt projections are transport and retained-evidence controls, not proof of
cancellation, compensation or accepted payable.

Explicit resume reuses the protected credential and bounded upload/checkpoint
flow. Query the returned `sync_id`; a new repaired manifest has its own job, while
retries and status reads retain that job identity. A lost response is not an
instruction to re-send a chunk blindly: run resume to read the retained checkpoint.
`last_confirmed_at` remains the server's observation time. Complete still means
chunks checked, not an issued period or payment.
Renewal advice is written to stderr; stdout contains one typed JSON result even
when the protected credential is near expiry.

For an offline, typed dispute-evidence example, supply the same closed packet:

```bash
millwork supplier billing dispute-fixture --directory /srv/provider/billing-export < closed-packet.json
```

The result is explicitly `fixture_only_not_filed`, containing source/packet
identities and a human-review next action. It contains no issued amount, case,
acceptance or payment claim and sends no request. Real issued-basis review and
formal dispute filing belong to the authenticated human workflow. These commands
cannot confirm a charged recheck or file a dispute, and do not change existing
supplier statement commands.
