import { Entity, PrimaryColumn, Column } from "typeorm";
import {
  IsIn,
  IsString,
  Min,
  IsInt,
  Length,
  Matches,
  IsArray,
  ArrayMaxSize,
} from "class-validator";

export class Note {
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/) tag!: string;
  @IsInt() @Min(0) version!: number;
  @IsString() @Length(1, 90) text!: string;
  @IsIn(["add", "remove"]) op!: string;
  @IsArray() @ArrayMaxSize(256) @IsString({ each: true }) seen!: string[];
}

@Entity()
export class MarginNote {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() actor!: string;
  @Column("simple-json") payload!: Note;
}

@Entity()
export class Dispatch {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column({ default: false }) sent!: boolean;
  @Column({ default: 0 }) attempts!: number;
  @Column({ default: false }) quarantined!: boolean;
  @Column({ nullable: true }) traceId?: string;
  @Column({ nullable: true }) lastError?: string;
}

@Entity()
export class Bulletin {
  @PrimaryColumn() uid!: string;
  @Column() hearing!: string;
  @Column() version!: number;
  @Column("simple-json") summary!: object;
}

@Entity()
export class PermitJob {
  @PrimaryColumn() id!: string;
  @Column() hearing!: string;
  @Column() status!: string; // pending | running | completed | cancelled | failed
  @Column({ default: 0 }) fencingToken!: number;
  @Column({ nullable: true }) leaseHolder?: string;
  @Column({ nullable: true }) leaseExpiresAt?: string;
  @Column("simple-json") charterSnapshot!: object;
  @Column("simple-json") progress!: object;
  @Column("simple-json", { nullable: true }) result?: object;
  @Column({ nullable: true }) failureReason?: string;
  @Column() createdAt!: string;
}

@Entity()
export class SessionRecord {
  @PrimaryColumn() id!: string;
  @Column() actor!: string;
  @Column() refreshTokenHash!: string;
  @Column() expiresAt!: string;
  @Column({ default: false }) revoked!: boolean;
}

export type VisibleAnnotation = {
  version: number;
  text: string;
  tag: string; // primary tag for backwards compatibility
  tags: string[];
  contributors: string[];
};

/**
 * Observed-Remove Set (OR-Set) merge for annotations.
 * Identity of a label is (version, trimmed text) preserving case.
 * A label is visible iff at least one of its add tags is absent from the removed set.
 * Removals received before their addition remain effective because removedTags is a set union.
 */
export function visible(
  rows: (Note & { actor?: string })[] | { actor: string; payload: Note }[],
): VisibleAnnotation[] {
  const normalized: { actor: string; note: Note }[] = [];
  for (const r of rows) {
    if ("payload" in r) {
      normalized.push({ actor: r.actor, note: r.payload });
    } else {
      normalized.push({ actor: r.actor ?? "unknown", note: r });
    }
  }

  // Group by label identity: (version, trimmed text)
  const addsByLabel = new Map<
    string,
    Map<string, { tag: string; actor: string; version: number; text: string }>
  >();
  const removedByLabel = new Map<string, Set<string>>();

  for (const { actor, note } of normalized) {
    const trimmed = note.text.trim();
    if (trimmed.length < 1 || trimmed.length > 90) continue;
    const key = `${note.version}\0${trimmed}`;
    if (!addsByLabel.has(key)) addsByLabel.set(key, new Map());
    if (!removedByLabel.has(key)) removedByLabel.set(key, new Set());

    if (note.op === "add") {
      addsByLabel.get(key)!.set(note.tag, {
        tag: note.tag,
        actor,
        version: note.version ?? 0,
        text: trimmed,
      });
    } else if (note.op === "remove") {
      const remSet = removedByLabel.get(key)!;
      for (const t of note.seen ?? []) {
        remSet.add(t);
      }
    }
  }

  const out: VisibleAnnotation[] = [];
  for (const [key, addMap] of addsByLabel.entries()) {
    const remSet = removedByLabel.get(key)!;
    const activeAdds = [...addMap.values()].filter((a) => !remSet.has(a.tag));
    if (activeAdds.length > 0) {
      activeAdds.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
      const contributors = [...new Set(activeAdds.map((a) => a.actor))].sort();
      out.push({
        version: activeAdds[0].version,
        text: activeAdds[0].text,
        tag: activeAdds[0].tag,
        tags: activeAdds.map((a) => a.tag),
        contributors,
      });
    }
  }

  return out.sort(
    (a, b) =>
      a.version - b.version || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
  );
}
