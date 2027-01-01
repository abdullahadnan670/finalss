# Known Limitations and Honest Status (read this before the demo)

This file lists what is actually implemented and verified, and what is NOT done.
Nothing here is hidden: the panel should judge only claims that can be reproduced.

## Verified (run `npm run check`, `npm run build`, `npm test`)

- Charter parser: rule number + character position diagnostics, duplicate/opposing literals,
  reserved TRUE, list/set validation, canonical export (identifiers sorted, letter order kept).
- Captain's test (fixed registers) and printer's test (grounded), four-way category with counts.
- Minimum support (ASCII tie-break) and minimum circular set U; standalone checker
  (`src/checker.ts`, `scripts/checker.cjs`) that does not import `src/logic.ts`.
- Reachable graphs per start, termination ranks, shortest breach / bad-terminal / cycle witnesses.
- Permit search under loss of none or any one permit, with tie-breaks and metrics.
- Hearing roles (clerk/inspector/judge), pinned charter + revision hash at opening, seal on terminal
  or on a CURRENT-word repeat (earlier index + cycle), immutable publication, adverse finding.
- OR-set annotations with contributors; seeded 60-operation three-replica convergence test.
- Idempotent retry returns original response; occupied key with a different command gives 409.
- Refresh-token rotation (only one of two simultaneous renewals succeeds), logout revocation.
- Fencing token rejects a stale job writer; journal replay reconciliation endpoint.

## Bugs found during self-review and fixed (regression test 39)

1. Seal accepted any earlier duplicate in the trace instead of requiring the CURRENT word to repeat.
2. Hearings used the current global charter instead of the charter pinned at opening;
   the printing worker also used the global charter. Both now use the pinned snapshot.

## Partial

- Browser Web Worker only previews fixed registers; it does not yet compare every requested word
  with the server.
- Graph view is a keyboard-operable TABLE, not a drawn graph.
- SSE feed exists on the server but the React client polls instead of subscribing.
- Permit job runs synchronously inside the request; it is not truly resumable across workers.
- Charter revisions are kept in memory (not a `charter_revision` table).
- Exhibit A1 correspondence table and Exhibit A2 four-delivery experiment are not exported.

## Not done (needs Docker / more time)

- Docker Compose run, NGINX with two replicas, PostgreSQL/Redis integration tests (Docker was not
  installable on the exam PC: Windows "Virtual Machine Platform" needs administrator rights).
- OpenTelemetry tracing, Grafana alerts, measured 1,200-request experiment, query plan over
  10,000 journal entries, backup/restore run, release promotion and rollback rehearsal.
- Three automated browser journeys (Playwright) and an Agile board.

## AI assistance

An AI assistant wrote most of this code during the exam (AI tools were permitted).
I reviewed it against the paper, found and fixed the two bugs above, and kept the list of gaps honest.
