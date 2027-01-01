import {
  MarginNote,
  Dispatch,
  Bulletin,
  PermitJob,
  SessionRecord,
} from "./mail";
import {
  DataSource,
  Entity,
  Column,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Index,
} from "typeorm";
import {
  Injectable,
  ConflictException,
  BadRequestException,
} from "@nestjs/common";
import { createClient } from "redis";
import {
  Command,
  State,
  canonicalCommandKey,
  decide,
  opening,
  view,
} from "./hearing";
import { Charter, charter as initialCharter } from "./logic";
import { Counter, Histogram } from "prom-client";

@Entity()
export class Hearing {
  @PrimaryColumn() id!: string;
  @Column("simple-json") state!: State;
}

@Entity()
@Index(["hearing", "version"], { unique: true })
@Index(["hearing", "key"], { unique: true })
export class Decision {
  @PrimaryGeneratedColumn() seq!: number;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column() actor!: string;
  @Column() key!: string;
  @Column("simple-json") command!: Command;
  @Column("simple-json") snapshot!: State;
  @Column() at!: string;
}

let activeCharter: Charter = structuredClone(initialCharter);
export function getActiveCharter(): Charter {
  return activeCharter;
}
export function setActiveCharter(c: Charter) {
  activeCharter = structuredClone(c);
}

const url = process.env.DATABASE_URL;
const common = {
  entities: [
    Hearing,
    Decision,
    MarginNote,
    Dispatch,
    Bulletin,
    PermitJob,
    SessionRecord,
  ],
  synchronize: !url,
};

export const db = new DataSource(
  url
    ? { type: "postgres", url, ...common }
    : {
        type: "sqljs",
        location: process.env.DB_FILE || "postmark.sqlite",
        autoSave: true,
        ...common,
      },
);

const hits = new Counter({
  name: "postmark_cache_reads_total",
  help: "Read paths",
  labelNames: ["result"],
});
const commits = new Counter({
  name: "postmark_decisions_total",
  help: "Decisions",
  labelNames: ["action"],
});
const conflicts = new Counter({
  name: "postmark_conflicts_total",
  help: "Decision conflicts",
  labelNames: ["reason"],
});
const txWait = new Histogram({
  name: "postmark_tx_wait_seconds",
  help: "Transaction wait and execution duration",
  buckets: [0.002, 0.01, 0.05, 0.1, 0.5, 1, 3],
});

const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;
cache?.on("error", () => console.warn("Cache offline"));

export async function init() {
  await db.initialize();
  if (cache)
    void cache.connect().catch(() => console.warn("Cache unavailable"));
}

export async function closeDb() {
  if (cache?.isOpen) await cache.quit().catch(() => null);
  if (db.isInitialized) await db.destroy();
}

@Injectable()
export class Ledger {
  private tail = Promise.resolve();

  async events(id: string) {
    return db
      .getRepository(Decision)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
  }

  async read(id: string, cut?: number) {
    const cacheKey =
      cut === undefined ? `hearing:${id}:live` : `hearing:${id}:v:${cut}`;
    const cached = cache?.isReady
      ? await cache.get(cacheKey).catch(() => null)
      : null;
    if (cached) {
      hits.inc({ result: "hit" });
      return JSON.parse(cached);
    }
    hits.inc({ result: "miss" });

    let state =
      (await db.getRepository(Hearing).findOneBy({ id }))?.state ?? opening();
    if (cut !== undefined) {
      if (!Number.isInteger(cut) || cut < 0 || cut > state.version) {
        throw new BadRequestException("Unknown version");
      }
      state =
        (await this.events(id)).filter((e) => e.version <= cut).at(-1)
          ?.snapshot ?? opening();
    }
    const data = view(state, getActiveCharter());
    if (cache?.isReady) {
      await cache
        .set(cacheKey, JSON.stringify(data), {
          EX: cut === undefined ? 20 : 120,
        })
        .catch(() => null);
    }
    return data;
  }

  async apply(id: string, c: Command, actor: string, traceId?: string) {
    const currentCharter = getActiveCharter();
    const stopTimer = txWait.startTimer();

    const executeTx = () =>
      db.transaction(async (manager) => {
        const repo = manager.getRepository(Hearing);
        if (url) {
          await manager.query("SET LOCAL lock_timeout = '3000ms'");
          await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
            id,
          ]);
        }
        let hearing = await repo.findOne({
          where: { id },
          ...(url ? { lock: { mode: "pessimistic_write" as const } } : {}),
        });
        if (!hearing) hearing = repo.create({ id, state: opening() });

        const journal = manager.getRepository(Decision);
        const prev = await journal.findOneBy({ hearing: id, key: c.key });
        if (prev) {
          if (
            prev.actor !== actor ||
            canonicalCommandKey(prev.command) !== canonicalCommandKey(c)
          ) {
            conflicts.inc({ reason: "idempotency_mismatch" });
            throw new ConflictException("Key taken");
          }
          // Return original response at that decision's snapshot, even after later decisions
          return view(prev.snapshot, currentCharter);
        }

        try {
          hearing.state = decide(hearing.state, c, actor, currentCharter);
        } catch (err) {
          if (err instanceof ConflictException) {
            conflicts.inc({ reason: "version_or_phase" });
          }
          throw err;
        }

        await repo.save(hearing);
        await journal.insert({
          hearing: id,
          version: hearing.state.version,
          key: c.key,
          actor,
          command: c,
          snapshot: hearing.state,
          at: new Date().toISOString(),
        });
        await manager.insert(Dispatch, {
          uid: `${id}:${hearing.state.version}`,
          hearing: id,
          version: hearing.state.version,
          sent: false,
          attempts: 0,
          quarantined: false,
          traceId,
        });
        return view(hearing.state, currentCharter);
      });

    // Bounded retry policy for lock timeout / serialization failures
    const runWithRetry = async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await executeTx();
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e);
          if (
            (msg.includes("lock timeout") || msg.includes("40001")) &&
            attempt < 2
          ) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
            continue;
          }
          throw e;
        }
      }
      throw lastErr;
    };

    try {
      const op = url ? runWithRetry() : this.tail.then(runWithRetry);
      if (!url) {
        this.tail = op.then(
          () => {},
          () => {},
        );
      }
      const state = await op;
      commits.inc({ action: c.action });
      if (cache?.isReady) {
        await cache.del(`hearing:${id}:live`).catch(() => null);
      }
      return state;
    } finally {
      stopTimer();
    }
  }

  /**
   * Replay a hearing from opening charter and accepted commands alone,
   * comparing every reconstructed word with saved snapshots and bulletins.
   */
  async replayAndReconcile(id: string) {
    const currentCharter = getActiveCharter();
    const events = await this.events(id);
    const bulletins = await db
      .getRepository(Bulletin)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
    const dispatches = await db
      .getRepository(Dispatch)
      .find({ where: { hearing: id }, order: { version: "ASC" } });

    let reconstructed = opening();
    const mismatches: {
      version: number;
      field: string;
      expected: unknown;
      actual: unknown;
    }[] = [];

    for (const ev of events) {
      reconstructed = decide(
        reconstructed,
        ev.command,
        ev.actor,
        currentCharter,
      );
      if (
        reconstructed.version !== ev.snapshot.version ||
        JSON.stringify(reconstructed.trace) !==
          JSON.stringify(ev.snapshot.trace)
      ) {
        mismatches.push({
          version: ev.version,
          field: "snapshot.trace",
          expected: ev.snapshot.trace,
          actual: reconstructed.trace,
        });
      }
      const bul = bulletins.find((b) => b.version === ev.version);
      if (bul) {
        const s = bul.summary as { bits?: string };
        const expectedBits = ev.snapshot.trace.at(-1);
        if (s.bits && expectedBits && s.bits !== expectedBits) {
          mismatches.push({
            version: ev.version,
            field: "bulletin.bits",
            expected: expectedBits,
            actual: s.bits,
          });
        }
      }
    }

    const storedVersions = bulletins
      .map((b) => b.version)
      .sort((a, b) => a - b);
    let highestContiguous = 0;
    for (const v of storedVersions) {
      if (v === highestContiguous + 1) highestContiguous = v;
      else if (v > highestContiguous + 1) break;
    }
    const highestStored = storedVersions.at(-1) ?? 0;
    const oldestGap =
      highestContiguous < events.length ? highestContiguous + 1 : null;

    return {
      hearing: id,
      acceptedDecisions: events.length,
      dispatches: dispatches.length,
      bulletins: bulletins.length,
      highestStored,
      highestContiguous,
      oldestGap,
      reconstructedFinalPhase: reconstructed.phase,
      reconstructedTrace: reconstructed.trace,
      mismatches,
      consistent: mismatches.length === 0,
    };
  }
}
