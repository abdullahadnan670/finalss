import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  IsIn,
  Matches,
  IsOptional,
  IsBoolean,
  Length,
  Min,
} from "class-validator";
import { createHash } from "node:crypto";
import {
  Charter,
  canonicalizeCharter,
  charter,
  compileForCharter,
  decodeFor,
  enabled,
  exploreForCharter,
  flip,
  keyFor,
  reportForCharter,
} from "./logic";

export class Login {
  @IsIn(["clerk", "inspector", "judge"]) name!: string;
  @IsString() @Length(8, 120) password!: string;
}

export class RefreshDto {
  @IsString() @Length(10, 512) refreshToken!: string;
}

export class Command {
  @Matches(/^[A-Za-z0-9_-]{1,80}$/) key!: string;
  @IsInt() @Min(0) version!: number;
  @IsIn(["open", "deliver", "seal", "publish"]) action!: string;
  @IsOptional() @IsInt() @Min(0) start?: number;
  @IsOptional() @IsString() letter?: string;
  @IsOptional() @IsBoolean() adverse?: boolean;
  @IsOptional() @IsString() @Length(0, 300) findingNote?: string;
}

export type State = {
  phase: "Closed" | "Active" | "Sealed" | "Published";
  version: number;
  letters: string[];
  trace: string[];
  charterRevision?: string;
  charter?: Charter;
  permits?: string[];
  repeatInfo?: {
    earlierIndex: number;
    cycle: string[];
  };
  adverseFinding?: boolean;
  findingNote?: string;
};

export function charterHash(c: Charter = charter): string {
  const canon = canonicalizeCharter(c);
  return createHash("sha256")
    .update(JSON.stringify(canon))
    .digest("hex")
    .slice(0, 16);
}

export function opening(): State {
  return { phase: "Closed", version: 0, letters: [], trace: [] };
}

export function validateActionPayload(c: Command) {
  if (c.action === "open") {
    if (
      c.letter !== undefined ||
      c.adverse !== undefined ||
      c.findingNote !== undefined
    ) {
      throw new BadRequestException("Unexpected fields for open action");
    }
  } else if (c.action === "deliver") {
    if (
      c.start !== undefined ||
      c.adverse !== undefined ||
      c.findingNote !== undefined
    ) {
      throw new BadRequestException("Unexpected fields for deliver action");
    }
    if (!c.letter) {
      throw new BadRequestException("deliver requires letter");
    }
  } else if (c.action === "seal") {
    if (
      c.start !== undefined ||
      c.letter !== undefined ||
      c.adverse !== undefined ||
      c.findingNote !== undefined
    ) {
      throw new BadRequestException("Unexpected fields for seal action");
    }
  } else if (c.action === "publish") {
    if (c.start !== undefined || c.letter !== undefined) {
      throw new BadRequestException("Unexpected fields for publish action");
    }
  }
}

export function canonicalCommandKey(c: Command): string {
  return JSON.stringify({
    action: c.action,
    version: c.version,
    start: c.start ?? null,
    letter: c.letter ?? null,
    adverse: c.adverse ?? null,
    findingNote: c.findingNote ?? null,
  });
}

export function decide(
  before: State,
  c: Command,
  actor: string,
  currentCharter: Charter = charter,
): State {
  validateActionPayload(c);
  // A hearing uses the charter pinned at opening; only "open" reads the current one.
  const activeCharter: Charter =
    c.action === "open" ? currentCharter : (before.charter ?? currentCharter);
  const expectedActor =
    c.action === "seal"
      ? "inspector"
      : c.action === "publish"
        ? "judge"
        : "clerk";
  if (actor !== expectedActor) {
    throw new ForbiddenException(
      `Role '${actor}' cannot perform '${c.action}' (requires '${expectedActor}')`,
    );
  }
  if (before.version !== c.version) {
    throw new ConflictException("Refresh the hearing");
  }
  if (before.phase === "Published") {
    throw new ConflictException("Published hearing is immutable");
  }

  const s = structuredClone(before);
  const rules = compileForCharter(activeCharter, s.permits ?? []);

  if (c.action === "open" && s.phase === "Closed") {
    const a = activeCharter.starts[c.start ?? 0];
    if (!a) throw new BadRequestException("Unknown start");
    s.letters = [...a];
    s.trace = [keyFor(a, activeCharter.letters)];
    s.phase = "Active";
    s.charterRevision = charterHash(activeCharter);
    s.charter = structuredClone(activeCharter);
    s.permits = [];
  } else if (c.action === "deliver" && s.phase === "Active") {
    if (
      !c.letter ||
      !enabled(s.letters, rules, activeCharter.letters).includes(c.letter)
    ) {
      throw new BadRequestException("No change available");
    }
    s.letters = flip(s.letters, c.letter, activeCharter.letters);
    s.trace.push(keyFor(s.letters, activeCharter.letters));
  } else if (c.action === "seal" && s.phase === "Active") {
    const hasEnabled =
      enabled(s.letters, rules, activeCharter.letters).length > 0;
    // Repeat means the CURRENT word already appeared earlier in this trace.
    const isRepeat =
      s.trace.indexOf(s.trace[s.trace.length - 1]) < s.trace.length - 1;
    if (hasEnabled && !isRepeat) {
      throw new ConflictException("Hearing still active");
    }
    if (isRepeat) {
      const lastWord = s.trace[s.trace.length - 1];
      const earlierIndex = s.trace.indexOf(lastWord);
      s.repeatInfo = {
        earlierIndex,
        cycle: s.trace.slice(earlierIndex),
      };
    }
    s.phase = "Sealed";
  } else if (c.action === "publish" && s.phase === "Sealed") {
    s.phase = "Published";
    if (c.adverse !== undefined) s.adverseFinding = c.adverse;
    if (c.findingNote !== undefined) s.findingNote = c.findingNote;
  } else {
    throw new ConflictException("Unavailable transition");
  }
  s.version++;
  return s;
}

export function view(s: State, currentCharter: Charter = charter) {
  const activeCharter = s.charter ?? currentCharter;
  const rules = compileForCharter(activeCharter, s.permits ?? []);
  return {
    ...s,
    deliveryIndex: Math.max(0, s.trace.length - 1),
    ...reportForCharter(s.letters, rules, activeCharter),
    title: activeCharter.title,
  };
}

/**
 * Fork a private rehearsal at a selected Active state with an alternative first delivery,
 * and find the earliest common register after the fork.
 */
export function findEarliestCommonRegister(
  officialLetters: string[],
  officialNextLetter: string,
  forkLetter: string,
  activeCharter: Charter = charter,
) {
  const rules = compileForCharter(activeCharter, []);
  const offSucc = flip(
    officialLetters,
    officialNextLetter,
    activeCharter.letters,
  );
  const forkSucc = flip(officialLetters, forkLetter, activeCharter.letters);

  const gOff = exploreForCharter(offSucc, rules, activeCharter);
  const gFork = exploreForCharter(forkSucc, rules, activeCharter);

  // Compute shortest distances from offSucc and forkSucc
  function bfsDist(startWord: string, edges: { from: string; to: string }[]) {
    const dist = new Map<string, number>([[startWord, 0]]);
    const q = [startWord];
    while (q.length) {
      const u = q.shift()!;
      const d = dist.get(u)!;
      for (const e of edges) {
        if (e.from === u && !dist.has(e.to)) {
          dist.set(e.to, d + 1);
          q.push(e.to);
        }
      }
    }
    return dist;
  }

  const dOff = bfsDist(keyFor(offSucc, activeCharter.letters), gOff.edges);
  const dFork = bfsDist(keyFor(forkSucc, activeCharter.letters), gFork.edges);

  let best: {
    register: string;
    officialDistance: number;
    forkDistance: number;
    totalDistance: number;
  } | null = null;

  for (const [reg, dist1] of dOff.entries()) {
    if (dFork.has(reg)) {
      const dist2 = dFork.get(reg)!;
      const total = dist1 + dist2;
      if (
        !best ||
        total < best.totalDistance ||
        (total === best.totalDistance && reg < best.register)
      ) {
        best = {
          register: reg,
          officialDistance: dist1,
          forkDistance: dist2,
          totalDistance: total,
        };
      }
    }
  }

  return {
    officialSuccessor: keyFor(offSucc, activeCharter.letters),
    forkSuccessor: keyFor(forkSucc, activeCharter.letters),
    common: best,
  };
}
