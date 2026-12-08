# O01 workstream G: the seven GHL `partial_success` runs

Status: bounded, read-only analysis from code and previously sanitized evidence. No retry, no repair,
no LeadConnector call, no production read in this workstream.

## Evidence in hand

- The 19 hour production log window in PR #404 recorded 7 GHL association runs, all `partial_success`
  (7 of 7), no `succeeded` and no `failed`.
- Audit #378, section 1a, established for two of them (24 Nov 10:41 PM ET and 25 Nov 4:57 AM ET) that
  the contact exists in GoHighLevel and on the sheet, and that no `ghl_request_failed` line was logged.
- The only logged GHL HTTP error in that audit was an opportunity `POST` 400 on a `failed` run, which
  is a different run.

## What `partial_success` means in code

`deriveLiveCanaryRunStatus` (`ghl-live-canary-step-requirements.ts`):

- `failed`: contact upsert failed or no contact id, a configured opportunity step failed, tags failed,
  any required step hard-failed, a flag-required step (owner, workflow, custom-field stamp) did not
  complete, or the source stamp failed.
- `partial_success`: the required path is complete (contact, tags, and the opportunity when
  configured, all `succeeded`) and any of `assign_owner`, `start_workflow`, `stamp_custom_fields`,
  `write_intake_summary_note` is `skipped`, `optional_failed`, `failed` or `partial_success`.
- `succeeded`: none of those.

So a `partial_success` run:

1. Has a created or updated contact with tags applied. It is not evidence of a failed contact create.
2. Cannot have a workflow that was required and not enrolled. A required but incomplete workflow forces
   `failed`, not `partial_success`.
3. Can have a workflow that is not required and was skipped, an owner step left unchanged, an empty
   custom-field map, or a skipped note. Each is enough on its own.

## Separation of concerns (what the system can and cannot say today)

| Concern | Where it is recorded | Separable today |
| --- | --- | --- |
| Contact creation | `create_or_update_contact` step and receipt; `contact.result` in the diagnostic (`upserted`, `replayed`, `ambiguous`, `rejected`, `failed`, `not_attempted`) | Yes |
| Workflow enrollment | `start_workflow` step, `workflow.result` (`enrolled`, `skipped`, `blocked`, `rejected`, `ambiguous`, `not_enrolled`, `replayed`), `requiredOperations.workflowIncomplete` | Yes |
| Ancillary operations | `stamp_custom_fields`, `assign_owner`, `write_intake_summary_note`, `add_tags`, `create_or_update_opportunity` step rows | Yes, per step |
| Receipt classification | `receiptOutcome` per step (`completed`, `ambiguous`, `rejected`, `skipped`, `failed_before_send`) | Yes |
| Run status | one stored enum | No: it collapses all of the above |

The run diagnostic (`ghl-run-diagnostic.ts`) already derives `contributors` (which steps forced the
status and whether each is required) and a `verdict` (`canonical`, `contactReceived`). The scoped
projection keeps all of these and removes provider identifiers and free text.

## What cannot be concluded without a production read

For each of the seven runs: which optional step produced `partial_success`, whether the workflow was
required on that run, and whether any step was `ambiguous` (an unrecorded outcome). None of this was
read in this task because the scoped credential is not deployed.

## Exact sanitized reads needed (after PR1 to PR3 are deployed and the scoped key is set)

All reads use the scoped key, are `GET`, and return no provider ids or free text:

```
SA360_DIAGNOSTICS_READ_KEY=... node scripts/delivery-diagnostics.readonly.mjs runs --credential diagnostics --window 24h --status partial_success
SA360_DIAGNOSTICS_READ_KEY=... node scripts/delivery-diagnostics.readonly.mjs run <runId> [<runId> ...] --credential diagnostics
```

(The scoped key is limited to the 24 hour window and 25 rows, which covers seven runs. Runs older than
24 hours need an administrator read or a wider scoped window, which would be a contract change.)

Per run, record only: `run.status`, `workflowStartRequiredRecorded`, `contact.result`,
`contact.receiptOutcome`, `workflow.result`, each step's `stepType`, `status`, `required`,
`receiptOutcome`, `errorCode`, the `contributors` list, `verdict.canonical`,
`verdict.contactReceived`, and `retry.disposition`.

Expected reading if the earlier hypothesis holds: `contact.result` is `upserted`, `contactReceived`
is true, `verdict.canonical` is true or null, `contributors` names one or more of `assign_owner`,
`stamp_custom_fields`, `start_workflow` or the note as `skipped`, and `retry.disposition` is `hold`.

Anything that does not fit (an `ambiguous` receipt, a `rejected` contact, or a required workflow with
`not_enrolled`) is a real delivery problem and must be escalated, not retried.

## Do not do

- Do not retry, replay or repair these runs. `deliveryRetryDisposition` holds `partial_success` and
  `failed` runs with an HTTP 4xx. Holding is correct while the above is unread.
- Do not treat the stored run status as a delivery verdict for customers. The customer badge can say
  delivered while the stored status is `partial_success`. The step rows are the evidence.

## Follow-up (needs another lane or a contract change)

A run status that follows the contact receipt, with a separate automation result for opportunity and
workflow, would remove the ambiguity. That is a status-model change in the delivery lane, not part of O01.
