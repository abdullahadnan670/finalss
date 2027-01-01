# Architectural Decision Records (ADRs)

## ADR-001: Separate Pure Interpreter & Standalone Independent Checker
- **Context**: Part A requires an executable ruling on postal law, plus an independent reader (`scripts/checker.cjs`) that verifies claims without importing the evaluator, search engine, or derived tables.
- **Decision**: Keep `src/logic.ts` as a pure, side-effect-free TypeScript module usable by both NestJS services and CLI scripts (`scripts/ruling.cjs`), and implement `src/checker.ts` with its own standalone rule parser and verifier.
- **Alternatives Considered**: Sharing a common AST library between `logic.ts` and `checker.ts` (rejected because it weakens independence of verification).
- **Reconsideration Criteria**: If the charter grammar expands significantly, a formal schema spec could generate both parsers independently.

## ADR-002: Observed-Remove Set (OR-Set) for Offline Margin Annotations
- **Context**: Inspectors edit margin annotations while offline on separate ferries. Wall-clock timestamps cannot settle concurrent add/remove edits across partitions.
- **Decision**: Implement an OR-Set in `src/mail.ts` keyed by `(version, trimmed text)` where each `add` generates a globally unique tag and each `remove` records only the add tags observed locally (`seen`), merging via set union.
- **Alternatives Considered**: Last-Write-Wins (LWW) with client timestamps (rejected due to clock skew and silent data loss on concurrent add/remove).
- **Reconsideration Criteria**: If annotation volume grows to millions per hearing, add periodic tombstone compaction after global causal stability.

## ADR-003: Transactional Outbox + Redis Streams + Fencing Tokens
- **Context**: Accepted decisions must be durable even if a connection drops immediately after commit, and printing press workers must not duplicate bulletins or overwrite newer permit search progress after a pause.
- **Decision**: Write `Hearing`, `Decision`, and `Dispatch` in a single ACID transaction using `pg_advisory_xact_lock` + `pessimistic_write` (and canonical idempotency key checking including observed `version`). Workers consume from Redis Streams via `XREADGROUP`/`XAUTOCLAIM`, write `Bulletin` idempotently by `uid = hearing:version`, and guard `PermitJob` progress with monotonically increasing `fencingToken`.
- **Alternatives Considered**: Direct Redis publish inside HTTP handler (rejected due to dual-write inconsistency if DB commits and Redis fails).
- **Reconsideration Criteria**: For multi-region active-active writes, replace advisory locks with partitioned Raft/consensus or CDC-based outbox tailing (Debezium).
