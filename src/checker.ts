/**
 * Independent Reader / Claim Checker (Part A).
 * Deliberately does NOT import ./logic or any evaluator/search tables.
 */

export type Claim =
  | {
      kind: "support";
      bits: string;
      target: string;
      ruleIds: string[];
      rounds: string[][];
    }
  | {
      kind: "circular";
      bits: string;
      U: string[];
    };

export type CheckerCharter = {
  letters: string[];
  rules: string[];
};

export type Verdict = {
  valid: boolean;
  kind: string;
  firstRejected?: {
    location: string;
    reason: string;
  };
  checkedStatements: number;
};

function parseRuleStandalone(line: string) {
  const m = /^([A-Z][A-Z0-9]{0,11})\s*:\s*([A-Z]{1,12})\s*<-\s*(.+)$/.exec(
    line.trim(),
  );
  if (!m) return null;
  const [, id, head, body] = m;
  const terms =
    body.trim() === "TRUE" ? [] : body.split("&").map((t) => t.trim());
  return {
    id,
    head,
    yes: terms.filter((t) => !t.startsWith("!")),
    no: terms.filter((t) => t.startsWith("!")).map((t) => t.slice(1)),
  };
}

export function verifyClaim(charterDoc: CheckerCharter, claim: Claim): Verdict {
  if (
    !charterDoc ||
    !Array.isArray(charterDoc.letters) ||
    !Array.isArray(charterDoc.rules)
  ) {
    return {
      valid: false,
      kind: claim?.kind ?? "unknown",
      firstRejected: {
        location: "charter",
        reason: "Invalid charter document",
      },
      checkedStatements: 0,
    };
  }

  const letters = charterDoc.letters;
  if (
    typeof claim?.bits !== "string" ||
    claim.bits.length !== letters.length ||
    /[^01]/.test(claim.bits)
  ) {
    return {
      valid: false,
      kind: claim?.kind ?? "unknown",
      firstRejected: {
        location: "claim.bits",
        reason: "Invalid register bit word",
      },
      checkedStatements: 1,
    };
  }

  const present = new Set<string>();
  for (let i = 0; i < letters.length; i++) {
    if (claim.bits[i] === "1") present.add(letters[i]);
  }

  const parsedRules = new Map<
    string,
    NonNullable<ReturnType<typeof parseRuleStandalone>>
  >();
  const allRules: NonNullable<ReturnType<typeof parseRuleStandalone>>[] = [];
  for (const line of charterDoc.rules) {
    const r = parseRuleStandalone(line);
    if (!r) {
      return {
        valid: false,
        kind: claim.kind,
        firstRejected: {
          location: "charter.rules",
          reason: `Unparseable rule: ${line}`,
        },
        checkedStatements: 1,
      };
    }
    parsedRules.set(r.id, r);
    allRules.push(r);
  }

  // Verify fixed register condition independently
  const requested = new Set<string>();
  for (const r of allRules) {
    const fires =
      r.yes.every((y) => present.has(y)) && r.no.every((n) => !present.has(n));
    if (fires) requested.add(r.head);
  }
  for (const l of letters) {
    if (requested.has(l) !== present.has(l)) {
      return {
        valid: false,
        kind: claim.kind,
        firstRejected: {
          location: "claim.bits",
          reason: `Register ${claim.bits} is not fixed at letter ${l}`,
        },
        checkedStatements: 2,
      };
    }
  }

  if (claim.kind === "support") {
    let checked = 2;
    if (!present.has(claim.target)) {
      return {
        valid: false,
        kind: "support",
        firstRejected: {
          location: "claim.target",
          reason: `Target letter '${claim.target}' is not present in ${claim.bits}`,
        },
        checkedStatements: checked,
      };
    }
    if (!Array.isArray(claim.ruleIds) || claim.ruleIds.length === 0) {
      return {
        valid: false,
        kind: "support",
        firstRejected: {
          location: "claim.ruleIds",
          reason: "Support ruleIds must be a nonempty array",
        },
        checkedStatements: checked,
      };
    }

    const supportRules: NonNullable<ReturnType<typeof parseRuleStandalone>>[] =
      [];
    for (let i = 0; i < claim.ruleIds.length; i++) {
      checked++;
      const rid = claim.ruleIds[i];
      const r = parsedRules.get(rid);
      if (!r) {
        return {
          valid: false,
          kind: "support",
          firstRejected: {
            location: `claim.ruleIds[${i}]`,
            reason: `Unknown rule '${rid}'`,
          },
          checkedStatements: checked,
        };
      }
      const blockedNeg = r.no.find((n) => present.has(n));
      if (blockedNeg) {
        return {
          valid: false,
          kind: "support",
          firstRejected: {
            location: `claim.ruleIds[${i}]`,
            reason: `Rule '${rid}' was discarded because negative literal '!${blockedNeg}' fails in ${claim.bits}`,
          },
          checkedStatements: checked,
        };
      }
      supportRules.push(r);
    }

    if (!Array.isArray(claim.rounds)) {
      return {
        valid: false,
        kind: "support",
        firstRejected: {
          location: "claim.rounds",
          reason: "Support rounds must be an array",
        },
        checkedStatements: checked,
      };
    }

    const derived = new Set<string>();
    for (let rIdx = 0; rIdx < claim.rounds.length; rIdx++) {
      const round = claim.rounds[rIdx];
      if (!Array.isArray(round)) {
        return {
          valid: false,
          kind: "support",
          firstRejected: {
            location: `claim.rounds[${rIdx}]`,
            reason: "Round must be an array of letters",
          },
          checkedStatements: checked,
        };
      }
      for (let lIdx = 0; lIdx < round.length; lIdx++) {
        checked++;
        const letter = round[lIdx];
        if (!present.has(letter)) {
          return {
            valid: false,
            kind: "support",
            firstRejected: {
              location: `claim.rounds[${rIdx}][${lIdx}]`,
              reason: `Letter '${letter}' is not present in ${claim.bits}`,
            },
            checkedStatements: checked,
          };
        }
        const canDerive = supportRules.some(
          (sr) => sr.head === letter && sr.yes.every((y) => derived.has(y)),
        );
        if (!canDerive) {
          return {
            valid: false,
            kind: "support",
            firstRejected: {
              location: `claim.rounds[${rIdx}][${lIdx}]`,
              reason: `Fabricated derivation round: '${letter}' has no support rule whose positive requirements were derived before round ${rIdx + 1}`,
            },
            checkedStatements: checked,
          };
        }
      }
      for (const letter of round) derived.add(letter);
    }

    if (!derived.has(claim.target)) {
      return {
        valid: false,
        kind: "support",
        firstRejected: {
          location: "claim.target",
          reason: `Target '${claim.target}' was not derived in the provided rounds`,
        },
        checkedStatements: checked,
      };
    }

    return { valid: true, kind: "support", checkedStatements: checked };
  }

  if (claim.kind === "circular") {
    let checked = 2;
    if (!Array.isArray(claim.U) || claim.U.length === 0) {
      return {
        valid: false,
        kind: "circular",
        firstRejected: {
          location: "claim.U",
          reason: "Circular set U must be nonempty",
        },
        checkedStatements: checked,
      };
    }
    const uSet = new Set<string>();
    for (let i = 0; i < claim.U.length; i++) {
      checked++;
      const l = claim.U[i];
      if (!present.has(l)) {
        return {
          valid: false,
          kind: "circular",
          firstRejected: {
            location: `claim.U[${i}]`,
            reason: `Letter '${l}' in U is not present in register ${claim.bits}`,
          },
          checkedStatements: checked,
        };
      }
      uSet.add(l);
    }

    for (let i = 0; i < claim.U.length; i++) {
      const x = claim.U[i];
      for (const r of allRules) {
        if (r.head !== x) continue;
        const fires =
          r.yes.every((y) => present.has(y)) &&
          r.no.every((n) => !present.has(n));
        if (!fires) continue;
        checked++;
        if (!r.yes.some((y) => uSet.has(y))) {
          return {
            valid: false,
            kind: "circular",
            firstRejected: {
              location: `claim.U[${i}]`,
              reason: `Invalid circular explanation: rule '${r.id}' for '${x}' succeeds in ${claim.bits} without any positive requirement in U`,
            },
            checkedStatements: checked,
          };
        }
      }
    }

    return { valid: true, kind: "circular", checkedStatements: checked };
  }

  return {
    valid: false,
    kind: String((claim as { kind?: unknown })?.kind ?? "unknown"),
    firstRejected: { location: "claim.kind", reason: "Unsupported claim kind" },
    checkedStatements: 1,
  };
}
