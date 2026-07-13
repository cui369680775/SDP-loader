# Control Results Page Consolidation

## Scope

This change addresses the control-layer runtime and result views, plus the
application-model persistence failure caused by browser storage quota limits.

## Runtime View

- Derive the sample count from the control result rows so it reflects the same
  aggregate used by the displayed success and failure counts.
- Remove the execution-command card beneath the start controls. The command
  remains present in the execution log, which is the single source of truth.
- Remove the runtime error field that permanently displays `-`. Failure detail
  remains available through the control-layer failure samples card.

## Result View

The result view presents information in this order:

1. **Throughput and response-time trend**: RPS as bars and P50/P95 response
   time as lines, using two Y axes.
2. **Throughput and concurrency trend**: RPS and concurrent-user count over
   the same timeline.
3. **Scenario / interface statistics**: one expandable table replacing the
   unified result tree, layered statistics table, and interface detail table.
4. **Control-layer failure samples**: the sole failure-detail card.

The tree has one top-level row per configured scenario and child rows for its
interfaces. Top-level scenario rows follow the scenario-library order.
Interface child rows follow the interface-library order for their scenario.
Result records with no configured scenario or interface are grouped after the
configured rows without disturbing their configured order.

## Persistence

`localStorage` stores configuration only, never large run-result or log data.
The write path catches quota failures and retries with a minimal durable model
containing the configuration required to restore the editor. If that fallback
also cannot be stored, the app continues running and surfaces a concise notice
instead of throwing an uncaught `QuotaExceededError`.

## Tests

- A storage test proves large transient data is excluded and quota failure does
  not escape the persistence boundary.
- Result-tree tests prove configured scenario and interface order is retained,
  while unconfigured data is appended.
- Focused UI checks prove the duplicate command, error, result, and failure
  cards are absent and the two requested trend cards are present.
