const fs = require("node:fs");
const {
  validateCharter,
  canonicalizeCharter,
  analyseForCharter,
  planForCharter,
  compileForCharter,
  minimumSupport,
  minimumCircularSet,
  decodeFor,
} = require("../dist/logic");
const { verifyClaim } = require("../dist/checker");
const { opening, decide } = require("../dist/hearing");
const { visible } = require("../dist/mail");

fs.mkdirSync("exports", { recursive: true });

const quay = JSON.parse(fs.readFileSync("data/quay.json", "utf8"));
const mirror = JSON.parse(fs.readFileSync("data/mirror.json", "utf8"));
const morning = JSON.parse(fs.readFileSync("data/morning.json", "utf8"));
const evening = JSON.parse(fs.readFileSync("data/evening.json", "utf8"));

const quayAnalysis = analyseForCharter(quay);
const quayPlan = planForCharter(quay);
const mirrorAnalysis = analyseForCharter(mirror);
const mirrorPlan = planForCharter(mirror);

// Independent checker verification on quay grounded & ungrounded words
const quayRules = compileForCharter(quay, []);
const groundedWord = quayAnalysis.fixed.find((f) => f.grounded);
const ungroundedWord = quayAnalysis.fixed.find((f) => !f.grounded);
const sup = minimumSupport(
  decodeFor(groundedWord.bits, quay.letters),
  "BELL",
  quayRules,
  quay.letters,
);
const circ = minimumCircularSet(
  decodeFor(ungroundedWord.bits, quay.letters),
  quayRules,
  quay.letters,
);

const checkerPositive = verifyClaim(quay, {
  kind: "support",
  bits: groundedWord.bits,
  target: "BELL",
  ruleIds: sup.ruleIds,
  rounds: sup.rounds,
});
const checkerAltered = verifyClaim(quay, {
  kind: "support",
  bits: groundedWord.bits,
  target: "BELL",
  ruleIds: ["R99"],
  rounds: sup.rounds,
});

// Hearing simulations
function runCommands(c, cmds) {
  let s = opening();
  const rows = [];
  for (const cmd of cmds) {
    const actor =
      cmd.action === "seal"
        ? "inspector"
        : cmd.action === "publish"
          ? "judge"
          : "clerk";
    const before = s.trace.at(-1) || "CLOSED";
    s = decide(
      s,
      { ...cmd, key: crypto.randomUUID(), version: s.version },
      actor,
      c,
    );
    rows.push({
      version: s.version,
      actor,
      action: cmd.action,
      letter: cmd.letter || null,
      before,
      after: s.trace.at(-1) || "CLOSED",
      phase: s.phase,
    });
  }
  return { finalState: s, rows };
}

const morningRun = runCommands(quay, morning);
const eveningRun = runCommands(mirror, evening);

const evidence = {
  generatedAt: new Date().toISOString(),
  quay: {
    canonical: canonicalizeCharter(quay),
    truth: quayAnalysis.truth,
    plan: quayPlan,
    minimumSupportBELL: sup,
    minimumCircularSet: circ,
    checkerPositive,
    checkerAltered,
  },
  mirror: {
    canonical: canonicalizeCharter(mirror),
    truth: mirrorAnalysis.truth,
    plan: mirrorPlan,
  },
  hearings: {
    morningOnQuay: morningRun,
    eveningOnMirror: eveningRun,
  },
};

fs.writeFileSync("exports/evidence.json", JSON.stringify(evidence, null, 2));
console.log("Generated exports/evidence.json");
