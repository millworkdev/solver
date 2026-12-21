import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { createManagedAccessPreview, isManagedMemberKey, managedOutputCheckLabel, requireManagedInput, requireRequestKey, verifyManagedQuote, } from "./managedAccessPreview.js";
import { closeManagedWithHostRecovery, submitManagedWithHostApproval } from "./managedHostApproval.js";
const usage = `
Private managed model access
  millwork managed-access models
  millwork managed-access quote --model-id ID --objective TEXT --max-runtime-s SECONDS --max-output-tokens TOKENS
  millwork managed-access submit --quote-file FILE --request-key KEY --model-id ID --objective TEXT --max-runtime-s SECONDS --max-output-tokens TOKENS
  millwork managed-access outcome --request-key KEY
  millwork managed-access close --quote-file FILE --request-key KEY
  millwork managed-access status|result|receipt|cancel --request-id ID

Set SOLVERAPI_MANAGED_FIXTURE_PROFILE=1 and configure SOLVERAPI_MANAGED_MEMBER_KEY and SOLVERAPI_MANAGED_BASE_URL privately.
Save the quote command's JSON to a file. Retry submit using the same file, inputs and request key.
Submit requires the host's approval for that exact request.
`.trim();
const plan = {
    "model-id": { type: "string" }, objective: { type: "string" },
    "max-runtime-s": { type: "string" }, "max-output-tokens": { type: "string" },
};
const boundQuote = { "quote-file": { type: "string" }, "request-key": { type: "string" } };
const owned = { "request-id": { type: "string" } };
const commands = {
    models: {},
    quote: plan,
    submit: { ...plan, ...boundQuote },
    outcome: { "request-key": { type: "string" } },
    close: { ...boundQuote, ...plan },
    status: owned, result: owned, receipt: owned, cancel: owned,
};
function option(values, name) {
    const value = values[name];
    return typeof value === "string" ? value : "";
}
function inputFrom(values) {
    const input = { model_id: option(values, "model-id"), objective: option(values, "objective"),
        max_runtime_s: Number(option(values, "max-runtime-s")), max_output_tokens: Number(option(values, "max-output-tokens")) };
    requireManagedInput(input);
    return input;
}
export async function runManagedAccessPreview(args) {
    if (process.env.SOLVERAPI_MANAGED_FIXTURE_PROFILE !== "1") {
        throw new Error("This command requires the private managed fixture profile.");
    }
    const [command, ...tail] = args;
    if (command === "help" || command === "--help" || command === undefined) {
        process.stdout.write(`${usage}\n`);
        return 0;
    }
    if (!Object.hasOwn(commands, command))
        throw new Error(usage);
    const action = command;
    const parsed = parseArgs({ args: tail, options: { ...commands[action], json: { type: "boolean" } }, tokens: true });
    const seen = new Set();
    for (const token of parsed.tokens) {
        if (token.kind !== "option")
            continue;
        if (seen.has(token.name))
            throw new Error(`Pass --${token.name} once.`);
        seen.add(token.name);
    }
    const values = parsed.values;
    const requestKey = option(values, "request-key");
    if (action === "submit" || action === "outcome" || action === "close")
        requireRequestKey(requestKey);
    const requestId = option(values, "request-id");
    if (["status", "result", "receipt", "cancel"].includes(action)
        && !/^mpr_[0-9A-HJKMNP-TV-Z]{26}$/.test(requestId))
        throw new Error("Pass the permanent managed request ID.");
    const hasClosePlan = action === "close" && Object.keys(plan).some(field => values[field] !== undefined);
    const input = action === "quote" || action === "submit" || hasClosePlan ? inputFrom(values) : undefined;
    let quoted;
    if (action === "submit" || action === "close") {
        const file = option(values, "quote-file");
        if (!file)
            throw new Error("Pass the file containing the original managed quote JSON.");
        quoted = JSON.parse(await readFile(file, "utf8"));
        verifyManagedQuote(quoted, input);
    }
    const apiKey = process.env.SOLVERAPI_MANAGED_MEMBER_KEY;
    const baseUrl = process.env.SOLVERAPI_MANAGED_BASE_URL;
    if (!isManagedMemberKey(apiKey) || !baseUrl) {
        throw new Error("Configure your member key and private fixture API base URL through the private environment.");
    }
    const access = createManagedAccessPreview({ apiKey, baseUrl });
    let output;
    switch (action) {
        case "submit":
            output = await submitManagedWithHostApproval(access, { input: input, quoted: quoted, requestKey });
            break;
        case "close":
            output = await closeManagedWithHostRecovery(access, { input, quoted: quoted, requestKey });
            break;
        default:
            await access.account();
            switch (action) {
                case "models":
                    output = await access.models();
                    break;
                case "quote":
                    output = { ...await access.quote(input) };
                    break;
                case "outcome":
                    output = { ...await access.outcome(requestKey) };
                    break;
                case "status":
                    output = { ...await access.status(requestId), output_check: managedOutputCheckLabel };
                    break;
                case "result":
                    output = { ...await access.result(requestId), output_check: managedOutputCheckLabel };
                    break;
                case "receipt":
                    output = { ...await access.receipt(requestId), output_check: managedOutputCheckLabel };
                    break;
                case "cancel":
                    output = { ...await access.cancel(requestId) };
                    break;
            }
    }
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    if (output.state === "action_required")
        return 2;
    return output.state === "closed_without_acceptance" && action === "submit" || output.state === "outcome_unknown" ? 1 : 0;
}
