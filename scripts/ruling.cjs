const fs = require("node:fs");
const [file = "data/quay.json", action = "summary", ...args] =
  process.argv.slice(2);
process.env.CHARTER_FILE = file;
const {
  charter,
  validateCharter,
  canonicalizeCharter,
  analyseForCharter,
  planForCharter,
  compile,
  report,
  decode,
  parse,
  minimumSupport,
  minimumCircularSet,
} = require("../dist/logic");

function execute() {
  switch (action) {
    case "validate":
      return validateCharter(charter);
    case "canonical":
      return canonicalizeCharter(charter);
    case "rules":
      return charter.rules.map(parse);
    case "plan":
      return planForCharter(charter);
    case "word": {
      const [word, ...ids] = args;
      if (!word || word.length !== charter.letters.length || /[^01]/.test(word))
        throw Error("Enter one bit per letter");
      return report(decode(word), compile(ids));
    }
    case "support": {
      const [word, target, ...ids] = args;
      if (!word || word.length !== charter.letters.length || /[^01]/.test(word))
        throw Error("Enter one bit per letter");
      return minimumSupport(decode(word), target, compile(ids));
    }
    case "circular": {
      const [word, ...ids] = args;
      if (!word || word.length !== charter.letters.length || /[^01]/.test(word))
        throw Error("Enter one bit per letter");
      return minimumCircularSet(decode(word), compile(ids));
    }
    case "graph":
      return analyseForCharter(charter, args);
    case "summary": {
      const { fixed, truth, runs, accepted } = analyseForCharter(charter, args);
      return {
        title: charter.title,
        accepted,
        truth,
        fixed: fixed.map((v) => ({ bits: v.bits, grounded: v.grounded })),
        runs: runs.map((r) => ({
          initial: r.start,
          states: r.states.length,
          transitions: r.edges.length,
          terminal: r.terminal,
          ranks: r.ranks,
          longestRunLength: r.longestRunLength,
          witnesses: r.witnesses,
          accepted: r.accepted,
        })),
      };
    }
    default:
      throw Error("Unknown action");
  }
}

console.log(JSON.stringify(execute(), null, 2));
