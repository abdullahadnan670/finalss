# Individual Engineering Record & Release Evidence

## 1. Definition of Done (DoD)
- `npm run check` (`prettier --check` + `tsc --noEmit`) passes with 0 errors.
- `npm run build` (`tsc` + `vite build`) completes cleanly.
- `npm test` runs >= 36 automated tests (38 passing cases) across interpreter, graph algorithms, permit selection, independent checker, OR-Set, API, auth rotation, idempotency, fencing, and reconciliation.
- `node scripts/generate_evidence.cjs` produces reproducible JSON evidence in `exports/evidence.json`.
- No secrets, `.env`, `node_modules`, `dist`, `public`, or `*.sqlite` files are committed or included in the submission archive.

## 2. Substantive Changes & Self-Review Evidence
1. **Charter Interpreter, Diagnostics & Canonicalization (`src/logic.ts`)**
   - *Reproducer*: Invalid rules (duplicate literals, opposing literals, reserved `TRUE`) previously threw generic `"Invalid rule"`.
   - *Expected*: Exact rule number, character position, readable diagnostic, and canonical export sorting rule/permit IDs while preserving letter order.
   - *Observed & Decision*: Added `CharterDiagnosticError`, `parseRule`, `validateCharter`, `canonicalizeCharter`, and Tarjan's SCC dependency graph.
   - *Regression Check*: Tests 05–11.

2. **Two Kinds of Truth, Minimum Supports & Independent Checker (`src/logic.ts`, `src/checker.ts`, `scripts/checker.cjs`)**
   - *Reproducer*: Baseline only computed `origin()` layers without minimum supports, circular sets `U`, or an independent checker.
   - *Expected*: Minimum cardinality support (ASCII tie-break), minimum circular set `U`, and standalone checker rejecting discarded rules or fabricated rounds without importing `logic.ts`.
   - *Observed & Decision*: Implemented `minimumSupport`, `minimumCircularSet`, `classifyTruth`, and standalone `verifyClaim`.
   - *Regression Check*: Tests 12–18 (including seeded random charters).

3. **Order of Delivery & Mayor's Sealed Pouch (`src/logic.ts`)**
   - *Reproducer*: Baseline `plan()` only tested `starts[0]` and did not compute termination ranks, shortest witnesses, or competitor bounds.
   - *Expected*: Exhaustive state graphs for all starts, termination ranks, shortest witnesses (breach, unacceptable terminal, cycle), and optimal permit set under single-permit loss with competitor bounds and runtime/memory metrics.
   - *Observed & Decision*: Implemented `exploreForCharter` and `planForCharter`.
   - *Regression Check*: Tests 19–24.

4. **Hearing Service, OR-Set Annotations & Offline/Live Frontend (`src/hearing.ts`, `src/mail.ts`, `web/*`)**
   - *Reproducer*: Baseline `visible()` used naive `Map.set`/`delete` instead of an OR-Set; frontend lacked React Router, Charter Editor, Split Docket, Service Worker, and Appeal panel.
   - *Expected*: Commutative/associative/idempotent OR-Set with actor attribution, repeat-cycle sealing, forked rehearsal, routed UI, and offline IndexedDB/SW support.
   - *Observed & Decision*: Implemented full OR-Set in `src/mail.ts`, `findEarliestCommonRegister` in `src/hearing.ts`, `web/sw.js`, `web/worker.js`, and routed UI in `web/main.jsx`.
   - *Regression Check*: Tests 25–33.

5. **Transactional Outbox, Auth Rotation, Fencing & Reconciliation (`src/store.ts`, `src/worker.ts`, `src/main.ts`)**
   - *Reproducer*: Baseline idempotency ignored `c.version`; no refresh token rotation, no fencing tokens, no `XAUTOCLAIM` recovery or quarantine.
   - *Expected*: Canonical idempotency equality including `version`, short-lived JWT + rotating refresh token + logout revocation, `XAUTOCLAIM` + quarantine, `fencingToken` check on `PermitJob`, and `replayAndReconcile`.
   - *Observed & Decision*: Updated `store.ts`, `worker.ts`, `main.ts`, `ops/schema.sql`, `ops/migrations/001_initial_and_upgrade.sql`, and `ops/openapi.yaml`.
   - *Regression Check*: Tests 34–38.

## 3. AI Assistance Log
- Used AI assistant for implementing TypeScript modules, NestJS controllers, React Router UI, test suite expansion, and evidence generation. Every generated component was verified by `tsc --noEmit`, `vite build`, and 38 automated `node --test` cases.
