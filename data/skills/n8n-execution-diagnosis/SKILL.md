---
name: n8n-execution-diagnosis
description: "Use when someone reports that a bot or automated workflow misbehaved for one customer or one conversation (\"the bot did not answer conversation 4821 around 3 pm\", \"why did this order fail\") and you must find THAT execution and say where and why it failed. Read-only diagnosis through n8n_executions: search by a business identifier (a Chatwoot conversation id, an order id) in a narrow time window, read only the relevant nodes with redact:true, and summarise node, error and the input that caused it without copying personal data. Complements the Chatwoot MCP diagnosis skill, which ends by handing over the conversation id and the message time this skill needs. Never retries, edits or activates anything."
---

# n8n execution diagnosis (read-only)

Goal: given a workflow, a business identifier and an approximate time, find the one execution that handled it and
report **which node failed, with what error, and which input value caused it**. You do not fix anything here.

## What you need before you start

| Input | Example | Where it comes from |
|---|---|---|
| `workflowId` | the support bot's id | `n8n_list_workflows`, or the user |
| business identifier | Chatwoot conversation id `4821` | the user, or the Chatwoot MCP diagnosis skill |
| approximate time | "around 15:10 Mexico City" | the message time from the conversation |

This skill is the second half of a pair. The **Chatwoot MCP diagnosis skill** (the one that reads the conversation
in Chatwoot) ends by giving you the conversation id and the time of the message that went wrong: exactly the two
inputs this skill needs. Run that one first when you only have a customer complaint.

## Steps

1. **Narrow window.** Convert the time to UTC (a date-time without a zone is read as UTC) and use about 15 minutes
   either side, widening only if nothing matches:
   `startedAfter: "2026-12-03T21:00:00Z"`, `startedBefore: "2026-12-03T21:30:00Z"`.
2. **Search by the identifier.**
   `n8n_executions({action: "search", workflowId, matchPath: "body.conversation.id", matchValue: "4821", startedAfter, startedBefore})`
   - `matchPath` is a dotted path into the trigger node's first item. For a Webhook node fed by Chatwoot it is
     `body.conversation.id`; if nothing matches, read ONE execution with `mode: "preview"` to learn the real shape
     before guessing other paths.
   - The answer is metadata only (`id`, `startedAt`, `status`, `durationMs`) plus `scanned`, `matched`, `capReached`.
     If `capReached` is true the window is too wide: narrow it, do not raise `maxScanned` first.
   - Several matches: a customer can trigger many executions. Take the one whose `startedAt` is closest to the
     reported time, and say you chose it.
3. **Read only what you need, always masked.**
   - Status `error`: `n8n_executions({action: "get", id, mode: "error", redact: true})`. This returns the failing
     node, the error and a sample of the upstream input.
   - Status `success` but wrong behaviour (no reply, wrong branch): `mode: "filtered"` with `nodeNames` of the nodes
     around the decision (the IF/Switch, the node that should have replied), `itemsLimit: 2`, `redact: true`.
   - Never `mode: "full"` for a diagnosis: it is large and carries the customer's whole payload.
4. **Summarise.** Report: workflow, execution id, time, status; the node that failed or took the wrong branch; the
   exact error message; the input value that caused it (a field name and its shape, for example "`contact.phone`
   was empty"); and the likely cause. Describe personal data, do not copy it: no names, phones, emails or message
   text in your answer. If `redaction.maskedValues` is greater than zero you saw masked values; do not try to
   recover them.
5. **Optional context.** `n8n_get_workflow({id, mode: "structure"})` shows how the failing node is wired;
   `n8n_workflow_static_data({workflowId, action: "list"})` shows whether the workflow keeps state (a cursor, a
   dedupe list) that may explain a skipped message; `n8n_community_packages` or `chatwoot_doctor` tell you which
   version of the Chatwoot node the instance really runs.

## Do NOT

- Do not **retry** the execution (`action: "retry"`): it is a real run and a bot can message the customer a second time.
- Do not **edit** the workflow, change settings, or **activate / deactivate** it. Propose the fix in your report and
  let the owner apply it.
- Do not **delete** executions, and do not clear `staticData` (there is no tool for it on purpose).
- Do not call `n8n_test_workflow`: it also runs the workflow.
- Do not paste tokens, headers, webhook routes or personal data from execution data into the answer or into notes,
  even though masking is on.
- If the instance reports `retry` or `delete` as disabled by policy, that is intentional. Do not look for a way around it.

## When nothing is found

- `matched: 0` with `capReached: false`: the identifier path may be wrong (see step 2) or the execution is outside
  the window. Widen by one hour once, then report "no execution found for <id> between <times>".
- The workflow does not save successful executions (Workflow Settings → Save successful executions): only failures
  exist. Say so instead of concluding the bot never ran.
- The execution was pruned: n8n keeps executions for a limited time.
