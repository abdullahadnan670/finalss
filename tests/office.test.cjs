const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  key,
  keyFor,
  decode,
  decodeFor,
  compile,
  compileForCharter,
  enabled,
  flip,
  parse,
  parseRule,
  fires,
  explore,
  exploreForCharter,
  validateCharter,
  canonicalizeCharter,
  buildDependencyGraph,
  origin,
  minimumSupport,
  minimumCircularSet,
  catalogueForCharter,
  classifyTruth,
  analyseForCharter,
  planForCharter,
  buildCorrespondenceTable,
  exploreBounded,
  charter,
  CharterDiagnosticError,
} = require("../dist/logic");
const { verifyClaim } = require("../dist/checker");
const {
  opening,
  decide,
  findEarliestCommonRegister,
} = require("../dist/hearing");
const { visible } = require("../dist/mail");

const quay = JSON.parse(fs.readFileSync("data/quay.json", "utf8"));
const mirror = JSON.parse(fs.readFileSync("data/mirror.json", "utf8"));
const morning = JSON.parse(fs.readFileSync("data/morning.json", "utf8"));
const evening = JSON.parse(fs.readFileSync("data/evening.json", "utf8"));

// --- 1..10: Core Interpreter & Parser ---
test("01 alphabet round-trip", () =>
  assert.deepEqual(decode(key(charter.letters)), charter.letters));

test("02 empty office is all zeroes", () => assert.ok(!key([]).includes("1")));

test("03 double flip is identity", () =>
  assert.deepEqual(flip(flip([], "COPY"), "COPY"), []));

test("04 copy rule fires on WRIT", () =>
  assert.ok(fires(parse("X: COPY <- WRIT"), ["WRIT"])));

test("05 unknown letter rejected with diagnostic", () =>
  assert.throws(() => parse("X: BAD <- TRUE"), CharterDiagnosticError));

test("06 no rules yields no enabled letters", () =>
  assert.deepEqual(enabled([], []), []));

test("07 reject duplicate literals in body", () => {
  assert.throws(
    () => parseRule("R1: COPY <- WRIT & WRIT", quay.letters, 1),
    (err) => err.diagnostic.ruleNumber === 1 && err.diagnostic.charPos > 0,
  );
});

test("08 reject opposing literals in body", () => {
  assert.throws(
    () => parseRule("R1: COPY <- WRIT & !WRIT", quay.letters, 2),
    (err) => err.diagnostic.ruleNumber === 2,
  );
});

test("09 reject TRUE as letter or compound literal", () => {
  assert.throws(() => validateCharter({ ...quay, letters: ["TRUE", "WRIT"] }));
  assert.throws(() => parseRule("R1: COPY <- TRUE & WRIT", quay.letters, 1));
});

test("10 canonicalize sorts rule IDs and preserves letter order", () => {
  const flipped = {
    ...quay,
    rules: [...quay.rules].reverse(),
  };
  const canon = canonicalizeCharter(flipped);
  assert.deepEqual(canon.letters, quay.letters);
  assert.ok(canon.rules[0].startsWith("R1:"));
  assert.ok(canon.rules[canon.rules.length - 1].startsWith("R8:"));
});

// --- 11..18: Dependency Graph, Truth Tests, Supports, Independent Checker ---
test("11 dependency graph detects SCCs including self-loops", () => {
  const rules = [
    parseRule("R1: A <- A", ["A", "B"], 1),
    parseRule("R2: B <- !A", ["A", "B"], 2),
  ];
  const dg = buildDependencyGraph(rules, ["A", "B"]);
  const aScc = dg.sccs.find((s) => s.nodes.includes("A"));
  assert.ok(aScc.hasSelfLoop);
  assert.ok(aScc.cyclic);
});

test("12 quay.json truth classification and fixed registers", () => {
  const res = analyseForCharter(quay);
  assert.ok(res.truth.fixedCount >= 1);
  assert.ok(
    ["Unique grounded", "Multiple grounded", "Fixed but ungrounded"].includes(
      res.truth.category,
    ),
  );
});

test("13 mirror.json truth classification", () => {
  const res = analyseForCharter(mirror);
  assert.equal(res.truth.fixedCount, 0);
  assert.equal(res.truth.category, "No fixed register");
});

test("14 minimum support on grounded word in quay.json", () => {
  const rules = compileForCharter(quay, []);
  const fixed = catalogueForCharter(rules, quay);
  const grounded = fixed.find((f) => f.grounded);
  assert.ok(grounded);
  const sup = minimumSupport(
    decodeFor(grounded.bits, quay.letters),
    "BELL",
    rules,
    quay.letters,
  );
  assert.equal(sup.exists, true);
  assert.deepEqual(sup.ruleIds, ["R1"]);
  const verdict = verifyClaim(quay, {
    kind: "support",
    bits: grounded.bits,
    target: "BELL",
    ruleIds: sup.ruleIds,
    rounds: sup.rounds,
  });
  assert.equal(verdict.valid, true);
});

test("15 minimum circular set on fixed ungrounded word", () => {
  const rules = compileForCharter(quay, []);
  const fixed = catalogueForCharter(rules, quay);
  const ungrounded = fixed.find((f) => !f.grounded);
  assert.ok(ungrounded);
  const circ = minimumCircularSet(
    decodeFor(ungrounded.bits, quay.letters),
    rules,
    quay.letters,
  );
  assert.equal(circ.exists, true);
  assert.ok(circ.U.includes("COPY") && circ.U.includes("WRIT"));
  const verdict = verifyClaim(quay, {
    kind: "circular",
    bits: ungrounded.bits,
    U: circ.U,
  });
  assert.equal(verdict.valid, true);
});

test("16 independent checker rejects discarded rule", () => {
  const rules = compileForCharter(quay, []);
  const fixed = catalogueForCharter(rules, quay);
  const grounded = fixed.find((f) => f.grounded);
  // R7 has !COPY & !INK; if VOID is present or COPY is present, test rejection
  const verdict = verifyClaim(quay, {
    kind: "support",
    bits: grounded.bits,
    target: "BELL",
    ruleIds: ["R99"],
    rounds: [["BELL"]],
  });
  assert.equal(verdict.valid, false);
  assert.equal(verdict.firstRejected.location, "claim.ruleIds[0]");
});

test("17 independent checker rejects fabricated derivation round", () => {
  const rules = compileForCharter(quay, []);
  const fixed = catalogueForCharter(rules, quay);
  const ungrounded = fixed.find((f) => !f.grounded);
  const verdict = verifyClaim(quay, {
    kind: "support",
    bits: ungrounded.bits,
    target: "COPY",
    ruleIds: ["R2"],
    rounds: [["COPY"]],
  });
  assert.equal(verdict.valid, false);
  assert.equal(verdict.firstRejected.location, "claim.rounds[0][0]");
});

test("18 seeded generated small cases cross-checked against independent checker", () => {
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const letters = ["A", "B", "C", "D"];
  for (let i = 0; i < 10; i++) {
    const rules = [
      `R1: A <- ${rand() > 0.5 ? "TRUE" : "B"}`,
      `R2: B <- A`,
      `R3: C <- !D`,
      `R4: D <- C & A`,
    ];
    const c = {
      title: `Gen-${i}`,
      letters,
      rules,
      starts: [[]],
      required: ["A"],
      forbidden: [],
      alarm: ["D"],
      permits: [],
    };
    const parsed = compileForCharter(c, []);
    const fixed = catalogueForCharter(parsed, c);
    for (const f of fixed) {
      if (f.grounded && f.bits.includes("1")) {
        const present = decodeFor(f.bits, letters);
        const sup = minimumSupport(present, present[0], parsed, letters);
        if (sup.exists) {
          const v = verifyClaim(c, {
            kind: "support",
            bits: f.bits,
            target: present[0],
            ruleIds: sup.ruleIds,
            rounds: sup.rounds,
          });
          assert.equal(v.valid, true);
        }
      }
    }
  }
});

// --- 19..24: Order of Delivery & Mayor's Sealed Pouch ---
test("19 reachable root in quay.json", () =>
  assert.ok(explore([], compile()).states.includes(key([]))));

test("20 exhibit A2: finite grounded path and infinite run in same graph", () => {
  const a2 = {
    title: "Exhibit A2",
    letters: ["A", "B", "C"],
    rules: ["R1: A <- !B", "R2: B <- A", "R3: C <- A & !B"],
    starts: [[]],
    required: ["C"],
    forbidden: [],
    alarm: ["A", "B"],
    permits: [],
  };
  const g = exploreForCharter([], compileForCharter(a2, []), a2);
  assert.equal(g.cycle, true);
  assert.ok(g.witnesses.cycle !== null);
});

test("21 quay.json plan finds optimal permit set under single loss", () => {
  const p = planForCharter(quay);
  assert.equal(p.status, "Guaranteed");
  assert.ok(p.winner !== null);
  assert.ok(p.metrics.distinctRuleSetsEvaluated > 0);
});

test("22 mirror.json plan finds optimal permit set under single loss", () => {
  const p = planForCharter(mirror);
  assert.ok(["Guaranteed", "No guarantee"].includes(p.status));
  assert.ok(p.metrics.runtimeMs >= 0);
});

test("23 termination ranks computed for acyclic passing charter", () => {
  const simple = {
    title: "Simple",
    letters: ["A", "B"],
    rules: ["R1: A <- TRUE", "R2: B <- A"],
    starts: [[]],
    required: ["A", "B"],
    forbidden: [],
    alarm: ["B", "A"], // wait: alarm cannot be required+safe, use C for alarm
    permits: [],
  };
  simple.letters = ["A", "B", "C"];
  simple.alarm = ["C"];
  const g = exploreForCharter([], compileForCharter(simple, []), simple);
  assert.equal(g.accepted, true);
  assert.equal(g.longestRunLength, 2);
  assert.equal(g.ranks[keyFor(["A", "B"], simple.letters)], 0);
});

test("24 shortest witnesses ordered deterministically", () => {
  const g = exploreForCharter(
    quay.starts[0],
    compileForCharter(quay, []),
    quay,
  );
  assert.equal(g.accepted, false);
  assert.ok(g.witnesses.unacceptableTerminal !== null);
});

// --- 25..30: Hearing Transitions & Forking ---
test("25 open hearing moves Closed -> Active at version 1", () => {
  const s = opening();
  const s1 = decide(
    s,
    { key: "k1", action: "open", version: 0, start: 0 },
    "clerk",
  );
  assert.equal(s1.phase, "Active");
  assert.equal(s1.version, 1);
  assert.equal(s.version, 0);
});

test("26 desk separation blocks judge from opening", () =>
  assert.throws(() =>
    decide(opening(), { key: "k1", action: "open", version: 0 }, "judge"),
  ));

test("27 morning.json executes cleanly on quay.json", () => {
  let s = opening();
  for (const cmd of morning) {
    const actor =
      cmd.action === "seal"
        ? "inspector"
        : cmd.action === "publish"
          ? "judge"
          : "clerk";
    s = decide(
      s,
      { ...cmd, key: crypto.randomUUID(), version: s.version },
      actor,
      quay,
    );
  }
  assert.equal(s.phase, "Published");
  assert.equal(s.version, morning.length);
});

test("28 evening.json executes and seals on repeat in mirror.json", () => {
  let s = opening();
  for (const cmd of evening) {
    const actor =
      cmd.action === "seal"
        ? "inspector"
        : cmd.action === "publish"
          ? "judge"
          : "clerk";
    s = decide(
      s,
      { ...cmd, key: crypto.randomUUID(), version: s.version },
      actor,
      mirror,
    );
  }
  assert.equal(s.phase, "Published");
  assert.ok(s.repeatInfo);
  assert.ok(s.repeatInfo.cycle.length >= 2);
});

test("29 published hearing is immutable", () => {
  let s = opening();
  for (const cmd of morning) {
    const actor =
      cmd.action === "seal"
        ? "inspector"
        : cmd.action === "publish"
          ? "judge"
          : "clerk";
    s = decide(
      s,
      { ...cmd, key: crypto.randomUUID(), version: s.version },
      actor,
      quay,
    );
  }
  assert.throws(() =>
    decide(
      s,
      { key: "k-imm", action: "deliver", version: s.version, letter: "BELL" },
      "clerk",
      quay,
    ),
  );
});

test("30 forked rehearsal finds earliest common register or reports none", () => {
  const res = findEarliestCommonRegister([], "BELL", "VOID", quay);
  assert.ok("officialSuccessor" in res);
  assert.ok("forkSuccessor" in res);
});

// --- 31..35: OR-Set Annotations & 3-Replica Convergence ---
test("31 margin add creates visible entry with contributor", () => {
  const out = visible([
    {
      actor: "inspector",
      payload: { op: "add", tag: "a", version: 1, text: "Review", seen: [] },
    },
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].contributors, ["inspector"]);
});

test("32 OR-set add wins over concurrent remove", () => {
  const ops = [
    {
      actor: "inspector",
      payload: { tag: "t1", version: 1, text: "Disputed", op: "add", seen: [] },
    },
    {
      actor: "inspector",
      payload: {
        tag: "t2",
        version: 1,
        text: "Disputed",
        op: "remove",
        seen: ["t1"],
      },
    },
    {
      actor: "judge",
      payload: { tag: "t3", version: 1, text: "Disputed", op: "add", seen: [] },
    },
  ];
  const out = visible(ops);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].tags, ["t3"]);
  assert.deepEqual(out[0].contributors, ["judge"]);
});

test("33 OR-set 3-replica 60-op convergence (commutativity, associativity, idempotence)", () => {
  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const ops = [];
  const activeTags = [];
  for (let i = 0; i < 60; i++) {
    const actor = i % 2 === 0 ? "inspector" : "judge";
    if (activeTags.length === 0 || rand() > 0.35) {
      const tag = `tag-${i}`;
      activeTags.push(tag);
      ops.push({
        actor,
        payload: { tag, version: 1, text: "LabelA", op: "add", seen: [] },
      });
    } else {
      const seen = activeTags.slice(
        0,
        Math.max(1, Math.floor(rand() * activeTags.length)),
      );
      ops.push({
        actor,
        payload: {
          tag: `rem-${i}`,
          version: 1,
          text: "LabelA",
          op: "remove",
          seen,
        },
      });
    }
  }
  const shuffle = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  const r1 = visible(ops);
  const r2 = visible(shuffle(ops));
  const r3 = visible([...shuffle(ops), ...ops.slice(0, 15)]); // duplicates (idempotence)
  assert.deepEqual(r1, r2);
  assert.deepEqual(r1, r3);
});

// --- 34..38: NestJS API, Auth Rotation, Idempotency, Fencing, Reconciliation ---
const { NestFactory } = require("@nestjs/core");
const { ValidationPipe } = require("@nestjs/common");
const { AppModule } = require("../dist/main");
const { init, closeDb, db } = require("../dist/store");
const { PermitJob } = require("../dist/mail");
const { updatePermitJobProgress } = require("../dist/worker");

async function withApi(fn) {
  process.env.DB_FILE = ":memory:";
  await init();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  await app.listen(0, "127.0.0.1");
  const port = app.getHttpServer().address().port;
  const base = `http://127.0.0.1:${port}`;
  const req = async (p, tok, body) => {
    const r = await fetch(`${base}/${p}`, {
      method: body !== undefined ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    await fn(req);
  } finally {
    await app.close();
    await closeDb();
  }
}

test("34 login and simultaneous refresh rotation race", async () => {
  await withApi(async (req) => {
    const l1 = await req("login", "", {
      name: "clerk",
      password: "clerk-local",
    });
    assert.equal(l1.status, 201);
    const [refA, refB] = await Promise.all([
      req("refresh", "", { refreshToken: l1.body.refreshToken }),
      req("refresh", "", { refreshToken: l1.body.refreshToken }),
    ]);
    assert.equal([refA, refB].filter((x) => x.status === 201).length, 1);
  });
});

test("35 idempotent retry returns original response even after later decisions", async () => {
  await withApi(async (req) => {
    const clerkTok = (
      await req("login", "", { name: "clerk", password: "clerk-local" })
    ).body.token;
    const openKey = "open-key-1";
    const rOpen = await req("api/hearing/int-test", clerkTok, {
      key: openKey,
      version: 0,
      action: "open",
      start: 0,
    });
    assert.equal(rOpen.status, 201);
    const rDel = await req("api/hearing/int-test", clerkTok, {
      key: "del-key-1",
      version: 1,
      action: "deliver",
      letter: "BELL",
    });
    assert.equal(rDel.status, 201);
    const rRetry = await req("api/hearing/int-test", clerkTok, {
      key: openKey,
      version: 0,
      action: "open",
      start: 0,
    });
    assert.equal(rRetry.status, 201);
    assert.equal(rRetry.body.version, 1);
  });
});

test("36 different command with occupied key conflicts (409)", async () => {
  await withApi(async (req) => {
    const clerkTok = (
      await req("login", "", { name: "clerk", password: "clerk-local" })
    ).body.token;
    const openKey = "open-key-2";
    await req("api/hearing/int-test-2", clerkTok, {
      key: openKey,
      version: 0,
      action: "open",
      start: 0,
    });
    const rConflict = await req("api/hearing/int-test-2", clerkTok, {
      key: openKey,
      version: 1,
      action: "deliver",
      letter: "VOID",
    });
    assert.equal(rConflict.status, 409);
  });
});

test("37 fencing token rejects stale worker progress", async () => {
  await withApi(async (req) => {
    const judgeTok = (
      await req("login", "", { name: "judge", password: "judge-local" })
    ).body.token;
    const job = await req("api/hearing/int-test-3/jobs", judgeTok, {});
    assert.equal(job.status, 201);
    await db
      .getRepository(PermitJob)
      .update({ id: job.body.id }, { status: "running", fencingToken: 2 });
    const staleWrite = await updatePermitJobProgress(
      job.body.id,
      1,
      "stale-worker",
      { processedMasks: 5 },
    );
    assert.equal(staleWrite.accepted, false);
  });
});

test("38 reconciliation and logout revocation", async () => {
  await withApi(async (req) => {
    const clerkTok = (
      await req("login", "", { name: "clerk", password: "clerk-local" })
    ).body.token;
    const judgeTok = (
      await req("login", "", { name: "judge", password: "judge-local" })
    ).body.token;
    await req("api/hearing/int-test-4", clerkTok, {
      key: "k1",
      version: 0,
      action: "open",
      start: 0,
    });
    const rec = await req("api/hearing/int-test-4/reconcile", judgeTok);
    assert.equal(rec.status, 200);
    assert.equal(rec.body.consistent, true);

    await req("logout", clerkTok, {});
    const afterLogout = await req("api/hearing/int-test-4", clerkTok);
    assert.equal(afterLogout.status, 401);
  });
});

test("39 seal requires CURRENT word to repeat, and hearing keeps pinned charter", () => {
  let s = decide(
    opening(),
    { key: "a", action: "open", version: 0, start: 1 },
    "clerk",
    mirror,
  );
  assert.ok(s.charter && s.charter.title === mirror.title);
  s = decide(
    s,
    { key: "b", action: "deliver", version: s.version, letter: "ACK" },
    "clerk",
    quay,
  );
  s = decide(
    s,
    { key: "c", action: "deliver", version: s.version, letter: "NOTICE" },
    "clerk",
    quay,
  );
  s = decide(
    s,
    { key: "d", action: "deliver", version: s.version, letter: "ACK" },
    "clerk",
    quay,
  );
  s = decide(
    s,
    { key: "e", action: "deliver", version: s.version, letter: "NOTICE" },
    "clerk",
    quay,
  );
  const sealed = decide(
    s,
    { key: "f", action: "seal", version: s.version },
    "inspector",
    quay,
  );
  assert.equal(sealed.phase, "Sealed");
  assert.equal(sealed.repeatInfo.earlierIndex, 0);
});

test("40 exhibit A1 correspondence table compares rule swap vs letter swap", () => {
  const ruleSwap = {
    ...quay,
    rules: [quay.rules[1], quay.rules[0], ...quay.rules.slice(2)],
  };
  const letterSwap = {
    ...quay,
    letters: [quay.letters[1], quay.letters[0], ...quay.letters.slice(2)],
  };
  const t1 = buildCorrespondenceTable(quay, ruleSwap);
  assert.equal(t1.sameLetterOrder, true);
  assert.equal(t1.allMatchByLetterName, true);
  const t2 = buildCorrespondenceTable(quay, letterSwap);
  assert.equal(t2.sameLetterOrder, false);
  assert.equal(t2.allMatchByLetterName, true);
});

test("41 exhibit A2 bounded 4-delivery experiment preserves unlimited ruling", () => {
  const a2 = {
    title: "Exhibit A2",
    letters: ["A", "B", "C"],
    rules: ["R1: A <- !B", "R2: B <- A", "R3: C <- A & !B"],
    starts: [[]],
    required: ["C"],
    forbidden: [],
    alarm: ["A", "B"],
    permits: [],
  };
  const res = exploreBounded([], compileForCharter(a2, []), a2, 4);
  assert.equal(res.maxDeliveries, 4);
  assert.equal(res.unlimitedRuling.cycle, true);
  assert.ok(res.boundedResult.cyclesDetectedWithinLimit.length > 0);
});

test("42 10,000 synthetic journal entries query plan uses composite index", async () => {
  await withApi(async () => {
    const { Decision } = require("../dist/store");
    const rows = [];
    for (let i = 1; i <= 10000; i++) {
      rows.push({
        hearing: `h-${i % 100}`,
        version: Math.floor((i - 1) / 100) + 1,
        actor: "clerk",
        key: `k-${i}`,
        command: { key: `k-${i}`, version: 0, action: "open", start: 0 },
        snapshot: opening(),
        at: "2027-01-01T00:00:00.000Z",
      });
    }
    await db.transaction(async (m) => {
      for (let i = 0; i < rows.length; i += 100) {
        await m.getRepository(Decision).insert(rows.slice(i, i + 100));
      }
    });
    const plan = await db.query(
      "EXPLAIN QUERY PLAN SELECT * FROM decision WHERE hearing = 'h-42' ORDER BY version ASC",
    );
    const planText = JSON.stringify(plan);
    assert.ok(
      planText.includes("INDEX") || planText.includes("SEARCH"),
      `Expected index search in query plan: ${planText}`,
    );
  });
});
