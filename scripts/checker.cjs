const fs = require("node:fs");
const { verifyClaim } = require("../dist/checker");

const [charterPath, claimPath] = process.argv.slice(2);
if (!charterPath || !claimPath) {
  console.error("Usage: node scripts/checker.cjs <charter.json> <claim.json>");
  process.exit(2);
}

const charterDoc = JSON.parse(fs.readFileSync(charterPath, "utf8"));
const claimDoc = JSON.parse(fs.readFileSync(claimPath, "utf8"));
const verdict = verifyClaim(charterDoc, claimDoc);
console.log(JSON.stringify(verdict, null, 2));
if (!verdict.valid) process.exitCode = 1;
