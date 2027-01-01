import "reflect-metadata";
import { createClient } from "redis";
import { db, Decision } from "./store";
import { Dispatch, Bulletin, PermitJob } from "./mail";
import { reportForCharter, charter, compileForCharter } from "./logic";
import { hostname } from "node:os";

const stream = "postmark:dispatch";
const group = "press";
const CLAIM_IDLE_MS = Number(process.env.PRESS_CLAIM_IDLE_MS || 5000);
const MAX_ATTEMPTS = Number(process.env.PRESS_MAX_ATTEMPTS || 5);

export async function processDispatchItem(uid: string, workerId: string) {
  const dispatchRepo = db.getRepository(Dispatch);
  const job = await dispatchRepo.findOneBy({ uid });
  if (!job || job.quarantined) return { status: "skipped" };

  try {
    const event = await db
      .getRepository(Decision)
      .findOneByOrFail({ hearing: job.hearing, version: job.version });

    const summary = {
      hearing: job.hearing,
      version: job.version,
      charterRevision: event.snapshot.charterRevision ?? "default",
      traceId: job.traceId ?? null,
      worker: workerId,
      ...reportForCharter(
        event.snapshot.letters,
        compileForCharter(
          event.snapshot.charter ?? charter,
          event.snapshot.permits ?? [],
        ),
        event.snapshot.charter ?? charter,
      ),
    };

    // Idempotent save keyed by uid (hearing:version)
    await db
      .getRepository(Bulletin)
      .save({ uid, hearing: job.hearing, version: job.version, summary });

    return { status: "stored", uid };
  } catch (err: unknown) {
    const nextAttempts = job.attempts + 1;
    const msg = err instanceof Error ? err.message : String(err);
    await dispatchRepo.update(uid, {
      attempts: nextAttempts,
      quarantined: nextAttempts >= MAX_ATTEMPTS,
      lastError: msg.slice(0, 500),
    });
    return { status: nextAttempts >= MAX_ATTEMPTS ? "quarantined" : "retry" };
  }
}

/**
 * Update a PermitJob only if the worker holds the current fencing token and lease.
 */
export async function updatePermitJobProgress(
  jobId: string,
  fencingToken: number,
  workerId: string,
  progress: object,
  result?: object,
  status: "running" | "completed" | "failed" = "running",
) {
  const repo = db.getRepository(PermitJob);
  const existing = await repo.findOneBy({ id: jobId });
  if (!existing) throw new Error("Job not found");
  if (existing.status === "cancelled") {
    return { accepted: false, reason: "Job cancelled" };
  }
  if (existing.fencingToken !== fencingToken) {
    return {
      accepted: false,
      reason: `Stale fencing token ${fencingToken} (current ${existing.fencingToken})`,
    };
  }
  if (existing.leaseHolder && existing.leaseHolder !== workerId) {
    return {
      accepted: false,
      reason: `Lease held by ${existing.leaseHolder}`,
    };
  }

  await repo.update(
    { id: jobId, fencingToken },
    {
      progress,
      status,
      ...(result !== undefined ? { result } : {}),
      leaseExpiresAt: new Date(Date.now() + 15000).toISOString(),
    },
  );
  return { accepted: true, fencingToken };
}

async function run() {
  await db.initialize();
  const client = createClient({ url: process.env.REDIS_URL });
  client.on("error", (e) => console.error(e.message));
  await client.connect();
  const workerId = `${hostname()}-${process.pid}`;

  try {
    await client.xGroupCreate(stream, group, "0", { MKSTREAM: true });
  } catch (e) {
    if (!String(e).includes("BUSYGROUP")) throw e;
  }

  for (;;) {
    // 1. Outbox relay: publish unsent non-quarantined dispatches
    const pending = await db.getRepository(Dispatch).find({
      where: { sent: false, quarantined: false },
      take: 40,
      order: { version: "ASC" },
    });
    for (const row of pending) {
      await client.xAdd(stream, "*", {
        uid: row.uid,
        traceId: row.traceId || "",
      });
      await db.getRepository(Dispatch).update(row.uid, { sent: true });
    }

    // 2. Recover pending work from unavailable consumers via XAUTOCLAIM
    try {
      const claimed = (await client.xAutoClaim(
        stream,
        group,
        workerId,
        CLAIM_IDLE_MS,
        "0-0",
        { COUNT: 10 },
      )) as unknown as {
        messages: { id: string; message: { uid: string } }[];
      };
      for (const item of claimed?.messages ?? []) {
        const res = await processDispatchItem(item.message.uid, workerId);
        if (
          res.status === "stored" ||
          res.status === "quarantined" ||
          res.status === "skipped"
        ) {
          await client.xAck(stream, group, item.id);
        }
      }
    } catch {
      // Ignore if stream empty or not yet supported
    }

    // 3. Read new messages
    const batches = (await client.xReadGroup(
      group,
      workerId,
      { key: stream, id: ">" },
      { COUNT: 12, BLOCK: 1000 },
    )) as unknown as
      { messages: { id: string; message: { uid: string } }[] }[] | null;

    for (const batch of batches ?? []) {
      for (const item of batch.messages) {
        const res = await processDispatchItem(item.message.uid, workerId);
        if (
          res.status === "stored" ||
          res.status === "quarantined" ||
          res.status === "skipped"
        ) {
          await client.xAck(stream, group, item.id);
          console.log(
            JSON.stringify({
              uid: item.message.uid,
              offset: item.id,
              worker: workerId,
              status: res.status,
            }),
          );
        }
      }
    }
  }
}

if (require.main === module) {
  run().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
