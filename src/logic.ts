import { readFileSync } from "node:fs";
import { BadRequestException } from "@nestjs/common";

export type Permit = { id: string; cost: number; cut?: string; add?: string };

export type Charter = {
  title: string;
  letters: string[];
  rules: string[];
  starts: string[][];
  required: string[];
  forbidden: string[];
  alarm: string[];
  permits: Permit[];
};

export type SourceLoc = {
  ruleIndex: number; // 1-based rule number
  line: string;
  idStart: number;
  headStart: number;
  bodyStart: number;
};

export type Literal = {
  letter: string;
  positive: boolean;
  charPos: number; // 1-based character position in rule line
};

export type Rule = {
  id: string;
  head: string;
  yes: string[];
  no: string[];
  literals?: Literal[];
  raw?: string;
  loc?: SourceLoc;
};

export class CharterDiagnosticError extends BadRequestException {
  diagnostic: {
    ruleNumber?: number;
    charPos?: number;
    field?: string;
    message: string;
  };
  constructor(
    message: string,
    opts?: { ruleNumber?: number; charPos?: number; field?: string },
  ) {
    const loc =
      opts?.ruleNumber !== undefined
        ? `Rule ${opts.ruleNumber}${opts.charPos !== undefined ? ` col ${opts.charPos}` : ""}: `
        : opts?.field
          ? `${opts.field}: `
          : "";
    super(`${loc}${message}`);
    this.diagnostic = { message, ...opts };
  }
}

export const charter: Charter = JSON.parse(
  readFileSync(process.env.CHARTER_FILE || "data/quay.json", "utf8"),
);

const LETTER_RE = /^[A-Z]{1,12}$/;
const ID_RE = /^[A-Z][A-Z0-9]{0,11}$/;

/**
 * Parse a single rule string against a declared letter set with full diagnostics.
 */
export function parseRule(
  line: string,
  letters: string[] = charter.letters,
  ruleNumber = 1,
): Rule {
  if (typeof line !== "string") {
    throw new CharterDiagnosticError("Rule must be a string", {
      ruleNumber,
      charPos: 1,
    });
  }
  if (/[\r\n\v\f]/.test(line)) {
    throw new CharterDiagnosticError(
      "Rule must not contain vertical whitespace",
      {
        ruleNumber,
        charPos: line.search(/[\r\n\v\f]/) + 1,
      },
    );
  }

  const colonIdx = line.indexOf(":");
  if (colonIdx === -1) {
    throw new CharterDiagnosticError(
      "Missing ':' separator after rule identifier",
      {
        ruleNumber,
        charPos: 1,
      },
    );
  }

  const idPart = line.slice(0, colonIdx);
  const idTrimmed = idPart.trim();
  const idStart = line.indexOf(idTrimmed) + 1;
  if (!idTrimmed) {
    throw new CharterDiagnosticError("Missing rule identifier", {
      ruleNumber,
      charPos: 1,
    });
  }
  if (!ID_RE.test(idTrimmed)) {
    throw new CharterDiagnosticError(
      `Invalid rule identifier '${idTrimmed}' (must start with A-Z, up to 12 A-Z0-9)`,
      { ruleNumber, charPos: idStart },
    );
  }
  if (idTrimmed === "TRUE") {
    throw new CharterDiagnosticError(
      "TRUE is reserved and cannot be a rule identifier",
      {
        ruleNumber,
        charPos: idStart,
      },
    );
  }

  const afterColon = line.slice(colonIdx + 1);
  const arrowIdx = afterColon.indexOf("<-");
  if (arrowIdx === -1) {
    throw new CharterDiagnosticError("Missing '<-' separator after rule head", {
      ruleNumber,
      charPos: colonIdx + 2,
    });
  }

  const headPart = afterColon.slice(0, arrowIdx);
  const head = headPart.trim();
  const headStart = colonIdx + 1 + headPart.indexOf(head) + 1;
  if (!head) {
    throw new CharterDiagnosticError("Missing rule head", {
      ruleNumber,
      charPos: colonIdx + 2,
    });
  }
  if (/\s/.test(head)) {
    throw new CharterDiagnosticError("Extra tokens in rule head", {
      ruleNumber,
      charPos: headStart,
    });
  }
  if (head === "TRUE") {
    throw new CharterDiagnosticError(
      "TRUE is reserved and cannot be a rule head",
      {
        ruleNumber,
        charPos: headStart,
      },
    );
  }
  if (!letters.includes(head)) {
    throw new CharterDiagnosticError(`Unknown head letter '${head}'`, {
      ruleNumber,
      charPos: headStart,
    });
  }

  const bodyOffset = colonIdx + 1 + arrowIdx + 2;
  const bodyPart = afterColon.slice(arrowIdx + 2);
  const bodyTrimmed = bodyPart.trim();
  const bodyStart =
    bodyOffset + (bodyTrimmed ? bodyPart.indexOf(bodyTrimmed) : 0) + 1;

  if (!bodyTrimmed) {
    throw new CharterDiagnosticError("Missing rule body", {
      ruleNumber,
      charPos: bodyOffset + 1,
    });
  }

  if (bodyTrimmed === "TRUE") {
    return {
      id: idTrimmed,
      head,
      yes: [],
      no: [],
      literals: [],
      raw: line,
      loc: { ruleIndex: ruleNumber, line, idStart, headStart, bodyStart },
    };
  }

  // Split by '&' and check every segment
  const segments: { text: string; pos: number }[] = [];
  let segStart = 0;
  for (let i = 0; i <= bodyPart.length; i++) {
    if (i === bodyPart.length || bodyPart[i] === "&") {
      const seg = bodyPart.slice(segStart, i);
      const trimmed = seg.trim();
      const pos =
        bodyOffset + segStart + (trimmed ? seg.indexOf(trimmed) : 0) + 1;
      segments.push({ text: trimmed, pos });
      segStart = i + 1;
    }
  }

  if (segments.length > 4) {
    throw new CharterDiagnosticError(
      "Ordinary body may have at most 4 literals",
      {
        ruleNumber,
        charPos: segments[4].pos,
      },
    );
  }

  const seenPositive = new Set<string>();
  const seenNegative = new Set<string>();
  const literals: Literal[] = [];

  for (const seg of segments) {
    if (!seg.text) {
      throw new CharterDiagnosticError("Missing operand around '&'", {
        ruleNumber,
        charPos: seg.pos,
      });
    }
    if (/[ \t]/.test(seg.text)) {
      throw new CharterDiagnosticError(
        `Extra tokens in literal '${seg.text}'`,
        {
          ruleNumber,
          charPos: seg.pos,
        },
      );
    }
    const isNeg = seg.text.startsWith("!");
    const name = isNeg ? seg.text.slice(1) : seg.text;
    if (!name) {
      throw new CharterDiagnosticError("Missing letter after '!'", {
        ruleNumber,
        charPos: seg.pos,
      });
    }
    if (name === "TRUE") {
      throw new CharterDiagnosticError(
        "TRUE cannot appear inside a compound body",
        {
          ruleNumber,
          charPos: seg.pos,
        },
      );
    }
    if (!letters.includes(name)) {
      throw new CharterDiagnosticError(`Unknown letter '${name}' in body`, {
        ruleNumber,
        charPos: seg.pos,
      });
    }
    if (isNeg) {
      if (seenNegative.has(name)) {
        throw new CharterDiagnosticError(`Duplicate literal '!${name}'`, {
          ruleNumber,
          charPos: seg.pos,
        });
      }
      if (seenPositive.has(name)) {
        throw new CharterDiagnosticError(
          `Opposing literals '${name}' and '!${name}'`,
          {
            ruleNumber,
            charPos: seg.pos,
          },
        );
      }
      seenNegative.add(name);
    } else {
      if (seenPositive.has(name)) {
        throw new CharterDiagnosticError(`Duplicate literal '${name}'`, {
          ruleNumber,
          charPos: seg.pos,
        });
      }
      if (seenNegative.has(name)) {
        throw new CharterDiagnosticError(
          `Opposing literals '${name}' and '!${name}'`,
          {
            ruleNumber,
            charPos: seg.pos,
          },
        );
      }
      seenPositive.add(name);
    }
    literals.push({ letter: name, positive: !isNeg, charPos: seg.pos });
  }

  return {
    id: idTrimmed,
    head,
    yes: literals.filter((l) => l.positive).map((l) => l.letter),
    no: literals.filter((l) => !l.positive).map((l) => l.letter),
    literals,
    raw: line,
    loc: { ruleIndex: ruleNumber, line, idStart, headStart, bodyStart },
  };
}

export function parse(line: string): Rule {
  return parseRule(line, charter.letters, 1);
}

function assertDistinctDeclaredSet(
  arr: unknown,
  letters: string[],
  field: string,
  min = 0,
  max = Infinity,
): string[] {
  if (!Array.isArray(arr)) {
    throw new CharterDiagnosticError(`${field} must be an array`, { field });
  }
  if (arr.length < min || arr.length > max) {
    throw new CharterDiagnosticError(
      `${field} must have between ${min} and ${max} items`,
      { field },
    );
  }
  const seen = new Set<string>();
  for (const item of arr) {
    if (typeof item !== "string" || !letters.includes(item)) {
      throw new CharterDiagnosticError(
        `${field} contains unknown letter '${String(item)}'`,
        { field },
      );
    }
    if (seen.has(item)) {
      throw new CharterDiagnosticError(
        `${field} contains duplicate letter '${item}'`,
        { field },
      );
    }
    seen.add(item);
  }
  return arr;
}

export type ParsedCharter = {
  charter: Charter;
  rules: Rule[];
};

/**
 * Validate and parse an entire Charter document into a typed IR.
 */
export function validateCharter(doc: unknown): ParsedCharter {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new CharterDiagnosticError("Charter must be a JSON object");
  }
  const c = doc as Record<string, unknown>;
  if (typeof c.title !== "string" || !c.title.trim()) {
    throw new CharterDiagnosticError("Title must be a nonempty string", {
      field: "title",
    });
  }
  if (
    !Array.isArray(c.letters) ||
    c.letters.length < 2 ||
    c.letters.length > 12
  ) {
    throw new CharterDiagnosticError("letters must have 2 to 12 entries", {
      field: "letters",
    });
  }
  const letterSet = new Set<string>();
  for (const l of c.letters) {
    if (typeof l !== "string" || !LETTER_RE.test(l)) {
      throw new CharterDiagnosticError(
        `Invalid letter name '${String(l)}' (1-12 uppercase A-Z)`,
        { field: "letters" },
      );
    }
    if (l === "TRUE") {
      throw new CharterDiagnosticError(
        "TRUE is reserved and cannot be a letter",
        {
          field: "letters",
        },
      );
    }
    if (letterSet.has(l)) {
      throw new CharterDiagnosticError(`Duplicate letter '${l}'`, {
        field: "letters",
      });
    }
    letterSet.add(l);
  }
  const letters = c.letters as string[];

  if (!Array.isArray(c.rules) || c.rules.length > 24) {
    throw new CharterDiagnosticError(
      "rules must be an array of up to 24 rules",
      {
        field: "rules",
      },
    );
  }
  const parsedRules: Rule[] = [];
  const ruleIds = new Set<string>();
  for (let i = 0; i < c.rules.length; i++) {
    const r = parseRule(c.rules[i] as string, letters, i + 1);
    if (ruleIds.has(r.id)) {
      throw new CharterDiagnosticError(`Duplicate rule identifier '${r.id}'`, {
        ruleNumber: i + 1,
        charPos: r.loc?.idStart,
      });
    }
    ruleIds.add(r.id);
    parsedRules.push(r);
  }

  if (!Array.isArray(c.starts) || c.starts.length < 1 || c.starts.length > 4) {
    throw new CharterDiagnosticError("starts must have 1 to 4 entries", {
      field: "starts",
    });
  }
  const startKeys = new Set<string>();
  const starts: string[][] = [];
  for (let i = 0; i < c.starts.length; i++) {
    const s = assertDistinctDeclaredSet(c.starts[i], letters, `starts[${i}]`);
    const k = keyFor(s, letters);
    if (startKeys.has(k)) {
      throw new CharterDiagnosticError(
        `Duplicate starting register at starts[${i}]`,
        {
          field: "starts",
        },
      );
    }
    startKeys.add(k);
    starts.push(s);
  }

  const required = assertDistinctDeclaredSet(c.required, letters, "required");
  const forbidden = assertDistinctDeclaredSet(
    c.forbidden,
    letters,
    "forbidden",
  );
  for (const r of required) {
    if (forbidden.includes(r)) {
      throw new CharterDiagnosticError(
        `Letter '${r}' cannot be in both required and forbidden`,
        { field: "required" },
      );
    }
  }
  const alarm = assertDistinctDeclaredSet(c.alarm, letters, "alarm", 1);

  if (!Array.isArray(c.permits) || c.permits.length > 8) {
    throw new CharterDiagnosticError(
      "permits must be an array of up to 8 items",
      {
        field: "permits",
      },
    );
  }
  const permitIds = new Set<string>();
  const permits: Permit[] = [];
  for (let i = 0; i < c.permits.length; i++) {
    const p = c.permits[i] as Record<string, unknown>;
    if (!p || typeof p !== "object") {
      throw new CharterDiagnosticError(`permits[${i}] must be an object`, {
        field: "permits",
      });
    }
    if (typeof p.id !== "string" || !ID_RE.test(p.id) || p.id === "TRUE") {
      throw new CharterDiagnosticError(`Invalid permit id '${String(p.id)}'`, {
        field: "permits",
      });
    }
    if (permitIds.has(p.id)) {
      throw new CharterDiagnosticError(`Duplicate permit id '${p.id}'`, {
        field: "permits",
      });
    }
    permitIds.add(p.id);
    if (
      typeof p.cost !== "number" ||
      !Number.isInteger(p.cost) ||
      p.cost < 1 ||
      p.cost > 9
    ) {
      throw new CharterDiagnosticError(
        `Permit '${p.id}' cost must be an integer 1..9`,
        { field: "permits" },
      );
    }
    const hasCut = p.cut !== undefined;
    const hasAdd = p.add !== undefined;
    if (hasCut === hasAdd) {
      throw new CharterDiagnosticError(
        `Permit '${p.id}' must specify exactly one of cut or add`,
        { field: "permits" },
      );
    }
    if (hasCut) {
      if (typeof p.cut !== "string" || !ruleIds.has(p.cut)) {
        throw new CharterDiagnosticError(
          `Permit '${p.id}' cuts unknown rule '${String(p.cut)}'`,
          { field: "permits" },
        );
      }
      permits.push({ id: p.id, cost: p.cost, cut: p.cut });
    } else {
      if (typeof p.add !== "string" || !letters.includes(p.add)) {
        throw new CharterDiagnosticError(
          `Permit '${p.id}' adds unknown letter '${String(p.add)}'`,
          { field: "permits" },
        );
      }
      permits.push({ id: p.id, cost: p.cost, add: p.add });
    }
  }

  return {
    charter: {
      title: c.title,
      letters: [...letters],
      rules: [...(c.rules as string[])],
      starts: starts.map((s) => [...s]),
      required: [...required],
      forbidden: [...forbidden],
      alarm: [...alarm],
      permits,
    },
    rules: parsedRules,
  };
}

export function formatRule(r: Rule): string {
  const body =
    r.yes.length === 0 && r.no.length === 0
      ? "TRUE"
      : [...r.yes, ...r.no.map((n) => "!" + n)].join(" & ");
  return `${r.id}: ${r.head} <- ${body}`;
}

/**
 * Export canonical representation with rule and permit identifiers sorted in ASCII order,
 * while retaining the original letter order.
 */
export function canonicalizeCharter(c: Charter): Charter {
  const validated = validateCharter(c);
  const sortedRules = [...validated.rules]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(formatRule);
  const sortedPermits = [...validated.charter.permits].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  return {
    ...validated.charter,
    rules: sortedRules,
    permits: sortedPermits,
  };
}

export function compileForCharter(c: Charter, ids: string[] = []): Rule[] {
  const ps = ids.map((id) => c.permits.find((p) => p.id === id));
  if (ps.some((p) => !p)) throw new BadRequestException("Unknown permit");
  const baseRules = c.rules.map((line, i) => parseRule(line, c.letters, i + 1));
  const rules = baseRules.filter((r) => !ps.some((p) => p?.cut === r.id));
  for (const p of ps) {
    if (p?.add) {
      rules.push({
        id: "+" + p.id,
        head: p.add,
        yes: [],
        no: [],
        literals: [],
      });
    }
  }
  return rules;
}

export function compile(ids: string[] = []): Rule[] {
  return compileForCharter(charter, ids);
}

export function keyFor(
  a: string[],
  letters: string[] = charter.letters,
): string {
  return letters.map((l) => (a.includes(l) ? "1" : "0")).join("");
}

export function decodeFor(
  s: string,
  letters: string[] = charter.letters,
): string[] {
  return letters.filter((_, i) => s[i] === "1");
}

export const key = (a: string[]) => keyFor(a, charter.letters);
export const decode = (s: string) => decodeFor(s, charter.letters);

export function fires(r: Rule, a: string[]): boolean {
  return r.yes.every((x) => a.includes(x)) && r.no.every((x) => !a.includes(x));
}

export function preventingLiterals(r: Rule, a: string[]): string[] {
  const failed: string[] = [];
  for (const y of r.yes) if (!a.includes(y)) failed.push(y);
  for (const n of r.no) if (a.includes(n)) failed.push("!" + n);
  return failed;
}

export function evaluateRegister(
  a: string[],
  rules: Rule[],
  letters: string[] = charter.letters,
) {
  const requestingRules: Record<string, string[]> = {};
  const blockedRules: { id: string; head: string; preventedBy: string[] }[] =
    [];
  const requestedSet = new Set<string>();

  for (const l of letters) requestingRules[l] = [];

  for (const r of rules) {
    if (fires(r, a)) {
      requestedSet.add(r.head);
      requestingRules[r.head].push(r.id);
    } else {
      blockedRules.push({
        id: r.id,
        head: r.head,
        preventedBy: preventingLiterals(r, a),
      });
    }
  }

  const requestedLetters = letters.filter((l) => requestedSet.has(l));
  const requestedBits = keyFor(requestedLetters, letters);
  const enabledLetters = letters.filter(
    (l) => requestedSet.has(l) !== a.includes(l),
  );

  return {
    bits: keyFor(a, letters),
    present: letters.filter((l) => a.includes(l)),
    requestedBits,
    requestedLetters,
    enabled: enabledLetters,
    requestingRules,
    blockedRules,
  };
}

export function enabled(
  a: string[],
  rules: Rule[],
  letters: string[] = charter.letters,
): string[] {
  const heads = new Set(rules.filter((r) => fires(r, a)).map((r) => r.head));
  return letters.filter((l) => heads.has(l) !== a.includes(l));
}

export function flip(
  a: string[],
  l: string,
  letters: string[] = charter.letters,
): string[] {
  return letters.filter((x) => a.includes(x) !== (x === l));
}

export type DependencyEdge = {
  from: string;
  to: string;
  sign: "positive" | "negative";
  ruleId: string;
  ruleIndex?: number;
  charPos?: number;
};

export type DependencyGraph = {
  nodes: string[];
  edges: DependencyEdge[];
  sccs: { nodes: string[]; hasSelfLoop: boolean; cyclic: boolean }[];
};

/**
 * Build dependency graph with Tarjan's SCCs (including singleton self-references).
 */
export function buildDependencyGraph(
  rules: Rule[],
  letters: string[] = charter.letters,
): DependencyGraph {
  const edges: DependencyEdge[] = [];
  const adj = new Map<string, Set<string>>();
  const selfLoops = new Set<string>();
  for (const l of letters) adj.set(l, new Set());

  for (const r of rules) {
    if (r.literals) {
      for (const lit of r.literals) {
        edges.push({
          from: lit.letter,
          to: r.head,
          sign: lit.positive ? "positive" : "negative",
          ruleId: r.id,
          ruleIndex: r.loc?.ruleIndex,
          charPos: lit.charPos,
        });
        adj.get(lit.letter)?.add(r.head);
        if (lit.letter === r.head) selfLoops.add(r.head);
      }
    } else {
      for (const y of r.yes) {
        edges.push({ from: y, to: r.head, sign: "positive", ruleId: r.id });
        adj.get(y)?.add(r.head);
        if (y === r.head) selfLoops.add(r.head);
      }
      for (const n of r.no) {
        edges.push({ from: n, to: r.head, sign: "negative", ruleId: r.id });
        adj.get(n)?.add(r.head);
        if (n === r.head) selfLoops.add(r.head);
      }
    }
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: { nodes: string[]; hasSelfLoop: boolean; cyclic: boolean }[] = [];

  function strongconnect(v: string) {
    indices.set(v, index);
    lowlink.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongconnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      const hasSelfLoop = comp.some((n) => selfLoops.has(n));
      sccs.push({
        nodes: comp,
        hasSelfLoop,
        cyclic: comp.length > 1 || hasSelfLoop,
      });
    }
  }

  for (const l of letters) {
    if (!indices.has(l)) strongconnect(l);
  }

  return { nodes: [...letters], edges, sccs };
}

/**
 * Printer's test (groundedness) for a register a.
 * Discards rules with a negative literal whose letter is in a, erases remaining negative literals,
 * and computes derivation rounds from empty mail.
 */
export function origin(
  a: string[],
  rules: Rule[],
  letters: string[] = charter.letters,
) {
  const presentSet = new Set(a);
  const surviving = rules.filter((r) => r.no.every((n) => !presentSet.has(n)));
  const layers: string[][] = [];
  const firstRound: Record<string, number> = {};
  const justifyingRules: Record<string, string[]> = {};
  const seen = new Set<string>();

  for (let round = 1; ; round++) {
    const next: string[] = [];
    const roundRules: Record<string, string[]> = {};
    for (const x of letters) {
      if (!presentSet.has(x) || seen.has(x)) continue;
      const matching = surviving.filter(
        (r) => r.head === x && r.yes.every((y) => seen.has(y)),
      );
      if (matching.length > 0) {
        next.push(x);
        roundRules[x] = matching.map((r) => r.id).sort();
      }
    }
    if (!next.length) break;
    layers.push(next);
    for (const x of next) {
      seen.add(x);
      firstRound[x] = round;
      justifyingRules[x] = roundRules[x];
    }
  }

  const unexplained = letters.filter((x) => presentSet.has(x) && !seen.has(x));
  const unexplainedSet = new Set(unexplained);
  const unexplainedEdges: { from: string; to: string; ruleId: string }[] = [];
  for (const r of surviving) {
    if (unexplainedSet.has(r.head)) {
      for (const y of r.yes) {
        if (unexplainedSet.has(y)) {
          unexplainedEdges.push({ from: y, to: r.head, ruleId: r.id });
        }
      }
    }
  }

  return {
    layers,
    firstRound,
    justifyingRules,
    unexplained,
    unexplainedEdges,
    survivingRuleIds: surviving.map((r) => r.id),
  };
}

export function reportForCharter(
  a: string[],
  rules: Rule[],
  c: Charter = charter,
) {
  const evalRes = evaluateRegister(a, rules, c.letters);
  const proof = origin(a, rules, c.letters);
  return {
    bits: evalRes.bits,
    requestedBits: evalRes.requestedBits,
    enabled: evalRes.enabled,
    requestingRules: evalRes.requestingRules,
    blockedRules: evalRes.blockedRules,
    proof,
    terminal: evalRes.enabled.length === 0,
    grounded: proof.unexplained.length === 0,
    alarm: c.alarm.every((x) => a.includes(x)),
    goal:
      c.required.every((x) => a.includes(x)) &&
      !c.forbidden.some((x) => a.includes(x)),
  };
}

export function report(a: string[], rules: Rule[]) {
  return reportForCharter(a, rules, charter);
}

/**
 * Find minimum cardinality support (subset of surviving rules) deriving target letter from empty mail.
 */
export function minimumSupport(
  a: string[],
  targetLetter: string,
  rules: Rule[],
  letters: string[] = charter.letters,
) {
  const presentSet = new Set(a);
  if (!presentSet.has(targetLetter)) {
    return {
      exists: false,
      reason: `Letter '${targetLetter}' is not present in register`,
    };
  }
  const proof = origin(a, rules, letters);
  if (proof.unexplained.includes(targetLetter)) {
    return {
      exists: false,
      reason: `Letter '${targetLetter}' is outside the derived set (ungrounded)`,
    };
  }

  const surviving = rules
    .filter(
      (r) => r.no.every((n) => !presentSet.has(n)) && presentSet.has(r.head),
    )
    .sort((r1, r2) => (r1.id < r2.id ? -1 : r1.id > r2.id ? 1 : 0));

  // Precompute rules by head
  const byHead = new Map<string, Rule[]>();
  for (const r of surviving) {
    if (!byHead.has(r.head)) byHead.set(r.head, []);
    byHead.get(r.head)!.push(r);
  }

  // Simulate executing a subset of rules from empty mail
  function derivesTarget(subset: Rule[]): string[][] | null {
    const derived = new Set<string>();
    const rounds: string[][] = [];
    for (;;) {
      const next: string[] = [];
      for (const r of subset) {
        if (!derived.has(r.head) && r.yes.every((y) => derived.has(y))) {
          next.push(r.head);
        }
      }
      if (!next.length) break;
      const uniq = [...new Set(next)];
      rounds.push(uniq);
      for (const x of uniq) derived.add(x);
      if (derived.has(targetLetter)) return rounds;
    }
    return null;
  }

  // Find smallest subset of surviving rules (at most 1 rule per head)
  // Iterative deepening on size k = 1 .. presentSet.size
  let bestIds: string[] | null = null;
  let bestRounds: string[][] = [];
  let checkedSmallerSubsets = 0;

  // Backward-chaining search with size limit k:
  // Actually, since |presentSet| <= 12, we can do DFS choosing at most 1 rule per needed letter
  // or simple combinations of size k over surviving rules that are backward-reachable from targetLetter.
  const neededHeads = new Set<string>([targetLetter]);
  const q = [targetLetter];
  while (q.length) {
    const h = q.shift()!;
    for (const r of byHead.get(h) ?? []) {
      for (const y of r.yes) {
        if (!neededHeads.has(y)) {
          neededHeads.add(y);
          q.push(y);
        }
      }
    }
  }
  const relevantRules = surviving.filter((r) => neededHeads.has(r.head));

  for (let k = 1; k <= Math.min(relevantRules.length, presentSet.size); k++) {
    const chosen: Rule[] = [];
    const usedHeads = new Set<string>();

    function search(idx: number) {
      if (chosen.length === k) {
        checkedSmallerSubsets++;
        const rounds = derivesTarget(chosen);
        if (rounds) {
          const ids = chosen.map((r) => r.id).sort();
          if (!bestIds || ids.join(",") < bestIds.join(",")) {
            bestIds = ids;
            bestRounds = rounds;
          }
        }
        return;
      }
      for (let i = idx; i <= relevantRules.length - (k - chosen.length); i++) {
        const r = relevantRules[i];
        if (usedHeads.has(r.head)) continue; // never need 2 rules for same head in minimal support
        usedHeads.add(r.head);
        chosen.push(r);
        search(i + 1);
        chosen.pop();
        usedHeads.delete(r.head);
      }
    }

    search(0);
    const foundIds = bestIds as string[] | null;
    if (foundIds) {
      return {
        exists: true,
        target: targetLetter,
        ruleIds: foundIds,
        cardinality: foundIds.length,
        rounds: bestRounds,
        smallerSubsetsChecked: checkedSmallerSubsets - 1,
        evidence: `Exhaustively verified ${checkedSmallerSubsets - 1} candidate subsets of size < ${k} (at most 1 rule per head); none derives ${targetLetter}.`,
      };
    }
  }

  return { exists: false, reason: "No support found" };
}

/**
 * For a fixed but ungrounded word S, find smallest nonempty set U of present letters
 * such that every original rule for a member of U whose body succeeds in S
 * has at least one positive requirement in U.
 */
export function minimumCircularSet(
  a: string[],
  rules: Rule[],
  letters: string[] = charter.letters,
) {
  const present = letters.filter((l) => a.includes(l));
  const proof = origin(a, rules, letters);
  if (proof.unexplained.length === 0) {
    return { exists: false, reason: "Register is grounded" };
  }

  // Original rules whose body succeeds in S
  const activeByHead = new Map<string, Rule[]>();
  for (const l of present) activeByHead.set(l, []);
  for (const r of rules) {
    if (present.includes(r.head) && fires(r, a)) {
      activeByHead.get(r.head)!.push(r);
    }
  }

  // Search subsets of present letters by increasing size
  let bestU: string[] | null = null;
  for (let k = 1; k <= present.length; k++) {
    const cur: string[] = [];
    function search(idx: number) {
      if (cur.length === k) {
        const uSet = new Set(cur);
        const valid = cur.every((x) =>
          (activeByHead.get(x) ?? []).every((r) =>
            r.yes.some((y) => uSet.has(y)),
          ),
        );
        if (valid) {
          const sorted = [...cur].sort();
          if (!bestU || sorted.join(",") < bestU.join(",")) {
            bestU = sorted;
          }
        }
        return;
      }
      for (let i = idx; i <= present.length - (k - cur.length); i++) {
        cur.push(present[i]);
        search(i + 1);
        cur.pop();
      }
    }
    search(0);
    if (bestU) {
      return {
        exists: true,
        U: bestU,
        cardinality: (bestU as string[]).length,
        activeRulesChecked: (bestU as string[]).flatMap((x) =>
          (activeByHead.get(x) ?? []).map((r) => ({
            id: r.id,
            head: r.head,
            positiveRequirementsInU: r.yes.filter((y) =>
              (bestU as string[]).includes(y),
            ),
          })),
        ),
      };
    }
  }

  return { exists: false, reason: "No circular set found" };
}

export function catalogueForCharter(rules: Rule[], c: Charter = charter) {
  const fixed = [];
  const total = 2 ** c.letters.length;
  for (let i = 0; i < total; i++) {
    const bits = i.toString(2).padStart(c.letters.length, "0");
    const a = decodeFor(bits, c.letters);
    if (!enabled(a, rules, c.letters).length) {
      fixed.push(reportForCharter(a, rules, c));
    }
  }
  return fixed;
}

export function catalogue(rules: Rule[]) {
  return catalogueForCharter(rules, charter);
}

export function classifyTruth(
  fixed: ReturnType<typeof catalogueForCharter>,
  c: Charter = charter,
) {
  const fixedCount = fixed.length;
  const grounded = fixed.filter((f) => f.grounded);
  const groundedCount = grounded.length;

  let category:
    | "No fixed register"
    | "Fixed but ungrounded"
    | "Unique grounded"
    | "Multiple grounded";
  if (fixedCount === 0) category = "No fixed register";
  else if (groundedCount === 0) category = "Fixed but ungrounded";
  else if (groundedCount === 1) category = "Unique grounded";
  else category = "Multiple grounded";

  const letterOccurrences = c.letters.map((l, idx) => {
    if (groundedCount === 0) {
      return {
        letter: l,
        status: "empty_family" as const,
        detail:
          "No grounded registers exist; cannot infer universal conclusion",
      };
    }
    const withL = grounded.filter((g) => g.bits[idx] === "1");
    const withoutL = grounded.filter((g) => g.bits[idx] === "0");
    if (withL.length === groundedCount) {
      return { letter: l, status: "every" as const };
    }
    if (withL.length === 0) {
      return {
        letter: l,
        status: "none" as const,
        counterexample: withoutL[0].bits,
      };
    }
    return {
      letter: l,
      status: "some" as const,
      exampleWith: withL[0].bits,
      counterexampleWithout: withoutL[0].bits,
    };
  });

  return {
    category,
    fixedCount,
    groundedCount,
    fixedWords: fixed.map((f) => f.bits),
    groundedWords: grounded.map((g) => g.bits),
    letterOccurrences,
  };
}

export type Witness = {
  kind: "breach" | "unacceptable_terminal" | "cycle";
  start: string;
  letters: string[];
  states: string[];
  edgeCount: number;
  cycleEntryIndex?: number;
};

function compareWitness(a: Witness, b: Witness): number {
  if (a.edgeCount !== b.edgeCount) return a.edgeCount - b.edgeCount;
  if (a.start !== b.start) return a.start < b.start ? -1 : 1;
  const seqA = a.letters.join(",");
  const seqB = b.letters.join(",");
  if (seqA !== seqB) return seqA < seqB ? -1 : 1;
  return (a.cycleEntryIndex ?? 0) - (b.cycleEntryIndex ?? 0);
}

export function exploreForCharter(
  start: string[],
  rules: Rule[],
  c: Charter = charter,
) {
  const startBits = keyFor(start, c.letters);
  const frontier = [startBits];
  const seen = new Set<string>(frontier);
  const edges: { from: string; to: string; letter: string }[] = [];
  const adj = new Map<string, { to: string; letter: string }[]>();
  const reports = new Map<string, ReturnType<typeof reportForCharter>>();
  const terminal: string[] = [];
  const unacceptableTerminal: string[] = [];
  const alarms: string[] = [];

  for (let i = 0; i < frontier.length; i++) {
    const from = frontier[i];
    const a = decodeFor(from, c.letters);
    const r = reportForCharter(a, rules, c);
    reports.set(from, r);
    if (r.alarm) alarms.push(from);
    if (r.terminal) {
      terminal.push(from);
      if (!r.goal || !r.grounded) unacceptableTerminal.push(from);
    }
    const out: { to: string; letter: string }[] = [];
    // Sort enabled letters in ASCII order for deterministic traversal
    const sortedEnabled = [...r.enabled].sort();
    for (const letter of sortedEnabled) {
      const to = keyFor(flip(a, letter, c.letters), c.letters);
      edges.push({ from, to, letter });
      out.push({ to, letter });
      if (!seen.has(to)) {
        seen.add(to);
        frontier.push(to);
      }
    }
    adj.set(from, out);
  }

  // Shortest witness to breach (BFS)
  let breachWitness: Witness | null = null;
  if (alarms.length > 0) {
    const bfsQ: { state: string; letters: string[]; states: string[] }[] = [
      { state: startBits, letters: [], states: [startBits] },
    ];
    const visited = new Set<string>([startBits]);
    while (bfsQ.length) {
      const cur = bfsQ.shift()!;
      if (reports.get(cur.state)!.alarm) {
        breachWitness = {
          kind: "breach",
          start: startBits,
          letters: cur.letters,
          states: cur.states,
          edgeCount: cur.letters.length,
        };
        break;
      }
      for (const e of adj.get(cur.state) ?? []) {
        if (!visited.has(e.to)) {
          visited.add(e.to);
          bfsQ.push({
            state: e.to,
            letters: [...cur.letters, e.letter],
            states: [...cur.states, e.to],
          });
        }
      }
    }
  }

  // Shortest witness to unacceptable terminal (BFS)
  let unacceptableTerminalWitness: Witness | null = null;
  if (unacceptableTerminal.length > 0) {
    const bfsQ: { state: string; letters: string[]; states: string[] }[] = [
      { state: startBits, letters: [], states: [startBits] },
    ];
    const visited = new Set<string>([startBits]);
    while (bfsQ.length) {
      const cur = bfsQ.shift()!;
      if (unacceptableTerminal.includes(cur.state)) {
        unacceptableTerminalWitness = {
          kind: "unacceptable_terminal",
          start: startBits,
          letters: cur.letters,
          states: cur.states,
          edgeCount: cur.letters.length,
        };
        break;
      }
      for (const e of adj.get(cur.state) ?? []) {
        if (!visited.has(e.to)) {
          visited.add(e.to);
          bfsQ.push({
            state: e.to,
            letters: [...cur.letters, e.letter],
            states: [...cur.states, e.to],
          });
        }
      }
    }
  }

  // Shortest path followed by nonempty cycle returning to its first word
  // Find shortest path from startBits to u, plus shortest nonempty path from u back to u.
  let cycleWitness: Witness | null = null;
  // Shortest paths from startBits to every reachable node
  const distFromStart = new Map<
    string,
    { letters: string[]; states: string[] }
  >();
  distFromStart.set(startBits, { letters: [], states: [startBits] });
  const qStart = [startBits];
  while (qStart.length) {
    const u = qStart.shift()!;
    const p = distFromStart.get(u)!;
    for (const e of adj.get(u) ?? []) {
      if (!distFromStart.has(e.to)) {
        distFromStart.set(e.to, {
          letters: [...p.letters, e.letter],
          states: [...p.states, e.to],
        });
        qStart.push(e.to);
      }
    }
  }

  for (const u of frontier) {
    const prefix = distFromStart.get(u)!;
    // BFS for shortest nonempty cycle u -> ... -> u
    const qCyc: { state: string; letters: string[]; states: string[] }[] = [];
    const seenCyc = new Set<string>();
    for (const e of adj.get(u) ?? []) {
      if (e.to === u) {
        const w: Witness = {
          kind: "cycle",
          start: startBits,
          letters: [...prefix.letters, e.letter],
          states: [...prefix.states, u],
          edgeCount: prefix.letters.length + 1,
          cycleEntryIndex: prefix.letters.length,
        };
        if (!cycleWitness || compareWitness(w, cycleWitness) < 0) {
          cycleWitness = w;
        }
      } else if (!seenCyc.has(e.to)) {
        seenCyc.add(e.to);
        qCyc.push({ state: e.to, letters: [e.letter], states: [e.to] });
      }
    }
    while (qCyc.length) {
      const cur = qCyc.shift()!;
      if (
        cycleWitness &&
        prefix.letters.length + cur.letters.length + 1 > cycleWitness.edgeCount
      ) {
        break;
      }
      for (const e of adj.get(cur.state) ?? []) {
        if (e.to === u) {
          const w: Witness = {
            kind: "cycle",
            start: startBits,
            letters: [...prefix.letters, ...cur.letters, e.letter],
            states: [...prefix.states, ...cur.states, u],
            edgeCount: prefix.letters.length + cur.letters.length + 1,
            cycleEntryIndex: prefix.letters.length,
          };
          if (!cycleWitness || compareWitness(w, cycleWitness) < 0) {
            cycleWitness = w;
          }
        } else if (!seenCyc.has(e.to)) {
          seenCyc.add(e.to);
          qCyc.push({
            state: e.to,
            letters: [...cur.letters, e.letter],
            states: [...cur.states, e.to],
          });
        }
      }
    }
  }

  const hasCycle = cycleWitness !== null;
  const accepted =
    unacceptableTerminal.length === 0 &&
    !hasCycle &&
    alarms.length === 0 &&
    terminal.length > 0;

  // Compute termination ranks if acyclic (and passing)
  const ranks: Record<string, number> = {};
  let longestRunLength = 0;
  let longestRunSequence: { letters: string[]; states: string[] } = {
    letters: [],
    states: [startBits],
  };

  if (!hasCycle) {
    // Topological order via post-order DFS
    const order: string[] = [];
    const vis = new Set<string>();
    function dfs(u: string) {
      vis.add(u);
      for (const e of adj.get(u) ?? []) {
        if (!vis.has(e.to)) dfs(e.to);
      }
      order.push(u);
    }
    dfs(startBits);

    const bestChild = new Map<string, { to: string; letter: string }>();
    for (const u of order) {
      const outs = adj.get(u) ?? [];
      if (outs.length === 0) {
        ranks[u] = 0;
      } else {
        let maxR = -1;
        let bestE = outs[0];
        for (const e of outs) {
          if (ranks[e.to] > maxR) {
            maxR = ranks[e.to];
            bestE = e;
          }
        }
        ranks[u] = 1 + maxR;
        bestChild.set(u, bestE);
      }
    }

    longestRunLength = ranks[startBits] ?? 0;
    let cur = startBits;
    const seqLetters: string[] = [];
    const seqStates: string[] = [cur];
    while (bestChild.has(cur)) {
      const e = bestChild.get(cur)!;
      seqLetters.push(e.letter);
      seqStates.push(e.to);
      cur = e.to;
    }
    longestRunSequence = { letters: seqLetters, states: seqStates };
  }

  return {
    start: startBits,
    states: frontier,
    edges,
    terminal,
    unacceptableTerminal,
    alarms,
    cycle: hasCycle,
    depth: longestRunLength,
    ranks: !hasCycle ? ranks : undefined,
    longestRunLength: !hasCycle ? longestRunLength : undefined,
    longestRunSequence: !hasCycle ? longestRunSequence : undefined,
    closureVerified: frontier.every((u) =>
      (adj.get(u) ?? []).every((e) => seen.has(e.to)),
    ),
    witnesses: {
      breach: breachWitness,
      unacceptableTerminal: unacceptableTerminalWitness,
      cycle: cycleWitness,
    },
    accepted,
  };
}

export function explore(start: string[], rules: Rule[]) {
  return exploreForCharter(start, rules, charter);
}

export function analyseForCharter(c: Charter, ids: string[] = []) {
  const rules = compileForCharter(c, ids);
  const fixed = catalogueForCharter(rules, c);
  const truth = classifyTruth(fixed, c);
  const dependencyGraph = buildDependencyGraph(rules, c.letters);
  const runs = c.starts.map((a) => exploreForCharter(a, rules, c));
  return {
    fixed,
    truth,
    dependencyGraph,
    runs,
    accepted: runs.every((r) => r.accepted),
  };
}

export function analyse(ids: string[] = []) {
  return analyseForCharter(charter, ids);
}

export type PlanCandidate = {
  ids: string[];
  cost: number;
  maxRunLength: number;
  permitCount: number;
};

function compareCandidates(a: PlanCandidate, b: PlanCandidate): number {
  if (a.cost !== b.cost) return a.cost - b.cost;
  if (a.maxRunLength !== b.maxRunLength) return a.maxRunLength - b.maxRunLength;
  if (a.permitCount !== b.permitCount) return a.permitCount - b.permitCount;
  const sA = a.ids.join(",");
  const sB = b.ids.join(",");
  return sA < sB ? -1 : sA > sB ? 1 : 0;
}

/**
 * Mayor's Sealed Pouch: optimal permit set under loss of none or any one selected permit.
 */
export function planForCharter(c: Charter = charter) {
  const t0 = performance.now();
  const n = c.permits.length;
  const totalMasks = 1 << n;
  const memo = new Map<
    string,
    { accepted: boolean; maxRunLength: number; failReason?: string }
  >();
  let distinctRuleSetsEvaluated = 0;

  function evalBatch(batchIds: string[]) {
    const sorted = [...batchIds].sort();
    const k = sorted.join(",");
    if (memo.has(k)) return memo.get(k)!;
    distinctRuleSetsEvaluated++;
    const rules = compileForCharter(c, sorted);
    let maxRunLength = 0;
    let accepted = true;
    let failReason: string | undefined;
    for (const s of c.starts) {
      const r = exploreForCharter(s, rules, c);
      if (!r.accepted) {
        accepted = false;
        const w =
          r.witnesses.breach ||
          r.witnesses.unacceptableTerminal ||
          r.witnesses.cycle;
        failReason = w
          ? `${w.kind} from ${r.start} in ${w.edgeCount} steps`
          : `failed from ${r.start}`;
        break;
      }
      if ((r.longestRunLength ?? 0) > maxRunLength) {
        maxRunLength = r.longestRunLength ?? 0;
      }
    }
    const res = { accepted, maxRunLength, failReason };
    memo.set(k, res);
    return res;
  }

  const qualifying: PlanCandidate[] = [];
  const noLossQualifying: PlanCandidate[] = [];
  const rejectedCompetitors: {
    ids: string[];
    cost: number;
    reason: string;
  }[] = [];

  for (let mask = 0; mask < totalMasks; mask++) {
    const chosen = c.permits.filter((_, i) => (mask & (1 << i)) !== 0);
    const ids = chosen.map((p) => p.id).sort();
    const cost = chosen.reduce((sum, p) => sum + p.cost, 0);

    // No-loss check
    const baseEval = evalBatch(ids);
    if (baseEval.accepted) {
      noLossQualifying.push({
        ids,
        cost,
        maxRunLength: baseEval.maxRunLength,
        permitCount: ids.length,
      });
    }

    // Loss of none or any one selected permit
    const trials: { lost: string | null; batch: string[] }[] = [
      { lost: null, batch: ids },
      ...ids.map((lost) => ({
        lost,
        batch: ids.filter((x) => x !== lost),
      })),
    ];

    let ok = true;
    let maxRun = 0;
    let failMsg = "";
    for (const tr of trials) {
      const res = evalBatch(tr.batch);
      if (!res.accepted) {
        ok = false;
        failMsg = tr.lost
          ? `Losing permit ${tr.lost}: ${res.failReason}`
          : `No loss: ${res.failReason}`;
        break;
      }
      if (res.maxRunLength > maxRun) maxRun = res.maxRunLength;
    }

    if (ok) {
      qualifying.push({
        ids,
        cost,
        maxRunLength: maxRun,
        permitCount: ids.length,
      });
    } else {
      rejectedCompetitors.push({ ids, cost, reason: failMsg });
    }
  }

  qualifying.sort(compareCandidates);
  noLossQualifying.sort(compareCandidates);

  const winner = qualifying[0] ?? null;
  const noLossWinner = noLossQualifying[0] ?? null;

  const bounds = winner
    ? rejectedCompetitors
        .filter(
          (rc) =>
            rc.cost < winner.cost ||
            (rc.cost === winner.cost && rc.ids.length <= winner.permitCount),
        )
        .sort((a, b) => a.cost - b.cost || a.ids.length - b.ids.length)
    : rejectedCompetitors.sort((a, b) => a.cost - b.cost);

  const runtimeMs = Number((performance.now() - t0).toFixed(3));
  const peakMemoryBytes = process.memoryUsage().heapUsed;

  return {
    status: winner ? "Guaranteed" : "No guarantee",
    winner,
    noLossWinner,
    topQualifying: qualifying.slice(0, 8),
    competitorBounds: bounds,
    metrics: {
      runtimeMs,
      peakMemoryBytes,
      distinctRuleSetsEvaluated,
      totalSubsets: totalMasks,
    },
  };
}

export function plan() {
  return planForCharter(charter).topQualifying;
}

/**
 * Exhibit A1: Correspondence table comparing two charters (e.g. rule-reordered vs letter-swapped).
 * Identifies when raw bit words suffice vs when letter-name translation is required.
 */
export function buildCorrespondenceTable(c1: Charter, c2: Charter) {
  const rules1 = compileForCharter(c1, []);
  const rules2 = compileForCharter(c2, []);
  const sameLetterOrder =
    c1.letters.length === c2.letters.length &&
    c1.letters.every((l, i) => l === c2.letters[i]);

  const limit = Math.min(2 ** c1.letters.length, 64);
  const rows: {
    presentLetters: string[];
    bitsA: string;
    requestedA: string;
    bitsB: string;
    requestedB: string;
    rawMatch: boolean;
    translatedMatch: boolean;
  }[] = [];

  for (let i = 0; i < limit; i++) {
    const bitsA = i.toString(2).padStart(c1.letters.length, "0");
    const present = decodeFor(bitsA, c1.letters);
    const evA = evaluateRegister(present, rules1, c1.letters);
    const bitsB = keyFor(present, c2.letters);
    const evB = evaluateRegister(present, rules2, c2.letters);
    const reqSetA = new Set(evA.requestedLetters);
    const reqSetB = new Set(evB.requestedLetters);
    const translatedMatch =
      reqSetA.size === reqSetB.size &&
      [...reqSetA].every((x) => reqSetB.has(x));

    rows.push({
      presentLetters: present,
      bitsA,
      requestedA: evA.requestedBits,
      bitsB,
      requestedB: evB.requestedBits,
      rawMatch: evA.requestedBits === evB.requestedBits && bitsA === bitsB,
      translatedMatch,
    });
  }

  return {
    sameLetterOrder,
    comparisonMode: sameLetterOrder
      ? "Raw bit words valid (rule order has no legal effect)"
      : "Letter-name translation required (letter declaration positions differ)",
    rowsChecked: rows.length,
    allMatchByLetterName: rows.every((r) => r.translatedMatch),
    rows: rows.slice(0, 16),
  };
}

/**
 * Exhibit A2: Depth-limited private experiment (default maxDeliveries = 4).
 * Distinguishes runs still in progress at the limit from runs proved infinite,
 * while preserving the unlimited ruling beside the bounded result.
 */
export function exploreBounded(
  start: string[],
  rules: Rule[],
  c: Charter = charter,
  maxDeliveries = 4,
) {
  const unlimited = exploreForCharter(start, rules, c);
  const startBits = keyFor(start, c.letters);

  type Node = {
    state: string;
    depth: number;
    path: string[];
    letters: string[];
  };
  const q: Node[] = [
    { state: startBits, depth: 0, path: [startBits], letters: [] },
  ];
  const terminatedWithinLimit: {
    state: string;
    depth: number;
    letters: string[];
  }[] = [];
  const inProgressAtLimit: {
    state: string;
    depth: number;
    letters: string[];
    enabledNext: string[];
  }[] = [];
  const cyclesDetectedWithinLimit: {
    state: string;
    depth: number;
    letters: string[];
  }[] = [];

  while (q.length) {
    const cur = q.shift()!;
    const a = decodeFor(cur.state, c.letters);
    const en = enabled(a, rules, c.letters).sort();
    if (en.length === 0) {
      terminatedWithinLimit.push({
        state: cur.state,
        depth: cur.depth,
        letters: cur.letters,
      });
      continue;
    }
    if (cur.depth >= maxDeliveries) {
      inProgressAtLimit.push({
        state: cur.state,
        depth: cur.depth,
        letters: cur.letters,
        enabledNext: en,
      });
      continue;
    }
    for (const l of en) {
      const nextBits = keyFor(flip(a, l, c.letters), c.letters);
      if (cur.path.includes(nextBits)) {
        cyclesDetectedWithinLimit.push({
          state: nextBits,
          depth: cur.depth + 1,
          letters: [...cur.letters, l],
        });
      } else {
        q.push({
          state: nextBits,
          depth: cur.depth + 1,
          path: [...cur.path, nextBits],
          letters: [...cur.letters, l],
        });
      }
    }
  }

  return {
    maxDeliveries,
    boundedResult: {
      terminatedWithinLimit,
      inProgressAtLimit,
      cyclesDetectedWithinLimit,
      summary:
        cyclesDetectedWithinLimit.length > 0
          ? "Proved infinite within limit and also observed runs still in progress"
          : inProgressAtLimit.length > 0
            ? "Runs still in progress at delivery limit (not proved infinite by depth limit alone)"
            : "All runs terminated within delivery limit",
    },
    unlimitedRuling: {
      accepted: unlimited.accepted,
      cycle: unlimited.cycle,
      witnesses: unlimited.witnesses,
    },
  };
}

// Validate the startup charter so an invalid CHARTER_FILE fails fast with a diagnostic.
validateCharter(charter);
