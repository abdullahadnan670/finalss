import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
  Module,
  Param,
  Query,
  Req,
  Injectable,
  ExecutionContext,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  ValidationPipe,
  Header,
  Sse,
  Catch,
  ExceptionFilter,
  ArgumentsHost,
  HttpException,
} from "@nestjs/common";
import { static as files, Request, Response, NextFunction } from "express";
import { compare, hashSync } from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { hostname } from "node:os";
import { collectDefaultMetrics, register, Histogram } from "prom-client";
import { timer, concatMap, from } from "rxjs";
import { init, db, Ledger, getActiveCharter, setActiveCharter } from "./store";
import {
  Command,
  Login,
  RefreshDto,
  findEarliestCommonRegister,
} from "./hearing";
import {
  analyseForCharter,
  planForCharter,
  compileForCharter,
  decodeFor,
  reportForCharter,
  validateCharter,
  canonicalizeCharter,
  minimumSupport,
  minimumCircularSet,
  CharterDiagnosticError,
} from "./logic";
import {
  MarginNote,
  Note,
  visible,
  Bulletin,
  PermitJob,
  SessionRecord,
} from "./mail";

const secret = process.env.JWT_SECRET || randomBytes(48).toString("hex");
if (
  process.env.DATABASE_URL &&
  (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
) {
  throw new Error("Set a shared signing key");
}

const credentials = new Map(
  ["clerk", "inspector", "judge"].map((role) => {
    const pass = process.env[role.toUpperCase() + "_PASSWORD"];
    if (process.env.DATABASE_URL && !pass) {
      throw new Error("Configure role passwords");
    }
    return [role, hashSync(pass || role + "-local", 10)];
  }),
);

const authCfg = { issuer: "postmark", audience: "console" };
const latency = new Histogram({
  name: "postmark_http_seconds",
  help: "HTTP latency",
  labelNames: ["method", "status"],
  buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
});
collectDefaultMetrics();

function sha256(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

@Catch()
class StructuredErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = res.getHeader("X-Request-Id") || randomUUID();
    const instance = hostname();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const msg =
        typeof body === "string"
          ? body
          : ((body as { message?: string | string[] }).message ??
            exception.message);
      const diagnostic =
        exception instanceof CharterDiagnosticError
          ? exception.diagnostic
          : undefined;
      res.status(status).json({
        statusCode: status,
        error: exception.name,
        message: msg,
        ...(diagnostic ? { diagnostic } : {}),
        requestId,
        instance,
      });
      return;
    }

    res.status(500).json({
      statusCode: 500,
      error: "InternalServerError",
      message: "Unexpected server error",
      requestId,
      instance,
    });
  }
}

@Injectable()
class SessionGuard {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    try {
      const payload = jwt.verify(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
        secret,
        { ...authCfg, algorithms: ["HS256"] },
      ) as { sub: string; sid?: string };
      if (payload.sid) {
        const rec = await db
          .getRepository(SessionRecord)
          .findOneBy({ id: payload.sid });
        if (!rec || rec.revoked || new Date(rec.expiresAt) < new Date()) {
          throw new UnauthorizedException("Session revoked or expired");
        }
        req.sid = payload.sid;
      }
      req.actor = payload.sub;
    } catch {
      throw new UnauthorizedException();
    }
    if (req.params.id && !/^[a-z0-9-]{1,40}$/.test(req.params.id)) {
      throw new BadRequestException("Invalid hearing");
    }
    return true;
  }
}

@Controller()
class AuthController {
  @Get("health")
  async health() {
    await db.query("SELECT 1");
    return { ok: true, node: hostname() };
  }

  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  metrics() {
    return register.metrics();
  }

  @Post("login")
  async login(@Body() input: Login) {
    if (!(await compare(input.password, credentials.get(input.name)!))) {
      throw new UnauthorizedException();
    }
    const sid = randomUUID();
    const refreshToken = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
    await db.getRepository(SessionRecord).insert({
      id: sid,
      actor: input.name,
      refreshTokenHash: sha256(refreshToken),
      expiresAt,
      revoked: false,
    });
    return {
      role: input.name,
      token: jwt.sign({ sid }, secret, {
        ...authCfg,
        subject: input.name,
        expiresIn: "15m",
      }),
      refreshToken,
      expiresIn: 900,
    };
  }

  @Post("refresh")
  async refresh(@Body() dto: RefreshDto) {
    const hash = sha256(dto.refreshToken);
    const repo = db.getRepository(SessionRecord);
    const rec = await repo.findOneBy({ refreshTokenHash: hash });
    if (!rec || rec.revoked || new Date(rec.expiresAt) < new Date()) {
      throw new UnauthorizedException("Invalid refresh token");
    }
    const nextRefresh = randomBytes(32).toString("hex");
    const res = await repo.update(
      { id: rec.id, refreshTokenHash: hash, revoked: false },
      { refreshTokenHash: sha256(nextRefresh) },
    );
    if (!res.affected) {
      throw new UnauthorizedException("Refresh token already rotated");
    }
    return {
      role: rec.actor,
      token: jwt.sign({ sid: rec.id }, secret, {
        ...authCfg,
        subject: rec.actor,
        expiresIn: "15m",
      }),
      refreshToken: nextRefresh,
      expiresIn: 900,
    };
  }

  @Post("logout")
  @UseGuards(SessionGuard)
  async logout(@Req() req: Request & { sid?: string }) {
    if (req.sid) {
      await db
        .getRepository(SessionRecord)
        .update({ id: req.sid }, { revoked: true });
    }
    return { ok: true };
  }
}

@Controller("api")
@UseGuards(SessionGuard)
class CharterAndAnalysisController {
  @Get("charter")
  charter() {
    return getActiveCharter();
  }

  @Post("charter")
  updateCharter(@Body() body: unknown) {
    const validated = validateCharter(body);
    setActiveCharter(validated.charter);
    return {
      accepted: true,
      charter: validated.charter,
      canonical: canonicalizeCharter(validated.charter),
    };
  }

  @Post("charter/canonical")
  canonical(@Body() body: unknown) {
    const validated = validateCharter(body);
    return canonicalizeCharter(validated.charter);
  }

  @Get("hearing/:id/plan")
  plan() {
    return planForCharter(getActiveCharter()).topQualifying;
  }

  @Get("hearing/:id/plan/full")
  planFull() {
    return planForCharter(getActiveCharter());
  }

  @Get("hearing/:id/analysis")
  analysis(@Query("permits") ids = "") {
    const list = ids ? ids.split(",").filter(Boolean) : [];
    if (list.length > 8) throw new BadRequestException("Too many permits");
    return analyseForCharter(getActiveCharter(), list);
  }

  @Post("hearing/:id/check")
  check(@Body() data: { bits: string; permits?: string[] }) {
    const c = getActiveCharter();
    if (
      typeof data?.bits !== "string" ||
      data.bits.length !== c.letters.length ||
      /[^01]/.test(data.bits)
    ) {
      throw new BadRequestException("Invalid word");
    }
    return reportForCharter(
      decodeFor(data.bits, c.letters),
      compileForCharter(c, data.permits),
      c,
    );
  }

  @Post("hearing/:id/support")
  support(@Body() data: { bits: string; target: string; permits?: string[] }) {
    const c = getActiveCharter();
    if (
      typeof data?.bits !== "string" ||
      data.bits.length !== c.letters.length ||
      /[^01]/.test(data.bits)
    ) {
      throw new BadRequestException("Invalid word");
    }
    return minimumSupport(
      decodeFor(data.bits, c.letters),
      data.target,
      compileForCharter(c, data.permits),
      c.letters,
    );
  }

  @Post("hearing/:id/circular")
  circular(@Body() data: { bits: string; permits?: string[] }) {
    const c = getActiveCharter();
    if (
      typeof data?.bits !== "string" ||
      data.bits.length !== c.letters.length ||
      /[^01]/.test(data.bits)
    ) {
      throw new BadRequestException("Invalid word");
    }
    return minimumCircularSet(
      decodeFor(data.bits, c.letters),
      compileForCharter(c, data.permits),
      c.letters,
    );
  }

  @Post("hearing/:id/jobs")
  async startJob(@Param("id") id: string) {
    const c = getActiveCharter();
    const jobId = randomUUID();
    const repo = db.getRepository(PermitJob);
    await repo.insert({
      id: jobId,
      hearing: id,
      status: "running",
      fencingToken: 1,
      leaseHolder: hostname(),
      leaseExpiresAt: new Date(Date.now() + 15000).toISOString(),
      charterSnapshot: c,
      progress: { processedMasks: 0, totalMasks: 1 << c.permits.length },
      createdAt: new Date().toISOString(),
    });
    const res = planForCharter(c);
    const existing = await repo.findOneBy({ id: jobId });
    if (
      existing &&
      existing.status !== "cancelled" &&
      existing.fencingToken === 1
    ) {
      await repo.update(
        { id: jobId, fencingToken: 1 },
        {
          status: "completed",
          progress: {
            processedMasks: 1 << c.permits.length,
            totalMasks: 1 << c.permits.length,
          },
          result: res,
        },
      );
    }
    return repo.findOneBy({ id: jobId });
  }

  @Get("hearing/:id/jobs/:jobId")
  async getJob(@Param("jobId") jobId: string) {
    const job = await db.getRepository(PermitJob).findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    return job;
  }

  @Post("hearing/:id/jobs/:jobId/cancel")
  async cancelJob(@Param("jobId") jobId: string) {
    const repo = db.getRepository(PermitJob);
    const job = await repo.findOneBy({ id: jobId });
    if (!job) throw new BadRequestException("Unknown job");
    if (job.status === "completed") {
      return { ...job, cancellationOutcome: "already_completed" };
    }
    await repo.update(
      { id: jobId },
      { status: "cancelled", failureReason: "Cancelled by user" },
    );
    return repo.findOneBy({ id: jobId });
  }
}

@Controller("api")
@UseGuards(SessionGuard)
class HearingAndMarginsController {
  constructor(private readonly ledger: Ledger) {}

  @Get("hearing/:id/bulletins")
  async bulletins(@Param("id") id: string) {
    const rows = await db
      .getRepository(Bulletin)
      .find({ where: { hearing: id }, order: { version: "ASC" } });
    const versions = rows.map((r) => r.version).sort((a, b) => a - b);
    let highestContiguous = 0;
    for (const v of versions) {
      if (v === highestContiguous + 1) highestContiguous = v;
      else if (v > highestContiguous + 1) break;
    }
    const highestStored = versions.at(-1) ?? 0;
    const oldestGap =
      highestContiguous < highestStored ? highestContiguous + 1 : null;
    return {
      rows,
      highestStored,
      highestContiguous,
      oldestGap,
      // Keep array-like compatibility? Wait: web/main.jsx checked bulletins.length, let's update web/main.jsx too!
    };
  }

  @Get("hearing/:id/reconcile")
  reconcile(@Param("id") id: string) {
    return this.ledger.replayAndReconcile(id);
  }

  @Get("hearing/:id/notes")
  async notes(@Param("id") id: string) {
    const rows = await db
      .getRepository(MarginNote)
      .find({ where: { hearing: id }, order: { uid: "ASC" } });
    return { rows, visible: visible(rows) };
  }

  @Post("hearing/:id/notes")
  async write(
    @Param("id") id: string,
    @Body() note: Note,
    @Req() req: Request & { actor: string },
  ) {
    const trimmed = note.text.trim();
    if (trimmed.length < 1 || trimmed.length > 90) {
      throw new BadRequestException("Annotation text must be 1..90 characters");
    }
    const normalizedNote: Note = { ...note, text: trimmed };
    const repo = db.getRepository(MarginNote);
    const uid = `${id}:${normalizedNote.tag}`;
    const prev = await repo.findOneBy({ uid });
    if (prev) {
      if (
        prev.actor !== req.actor ||
        JSON.stringify(prev.payload) !== JSON.stringify(normalizedNote)
      ) {
        throw new ConflictException("Note tag in use");
      }
    } else {
      await repo.insert({
        uid,
        actor: req.actor,
        hearing: id,
        payload: normalizedNote,
      });
    }
    return this.notes(id);
  }

  @Sse("hearing/:id/feed")
  feed(@Param("id") id: string, @Query("after") after = "0") {
    let cursor = Number(after) || 0;
    return timer(0, 1000).pipe(
      concatMap(() => this.ledger.events(id)),
      concatMap((rows) =>
        from(
          rows
            .filter((e) => e.version > cursor)
            .map((e) => {
              cursor = e.version;
              return {
                id: String(cursor),
                data: {
                  version: cursor,
                  action: e.command.action,
                  actor: e.actor,
                  at: e.at,
                },
              };
            }),
        ),
      ),
    );
  }

  @Get("hearing/:id")
  state(@Param("id") id: string, @Query("at") at?: string) {
    return this.ledger.read(id, at === undefined ? undefined : Number(at));
  }

  @Get("hearing/:id/events")
  events(@Param("id") id: string) {
    return this.ledger.events(id);
  }

  @Get("hearing/:id/fork")
  async fork(
    @Param("id") id: string,
    @Query("at") at: string,
    @Query("letter") altLetter: string,
  ) {
    const ver = Number(at);
    const events = await this.ledger.events(id);
    const evAt = events.find((e) => e.version === ver);
    if (!evAt || evAt.snapshot.phase !== "Active") {
      throw new BadRequestException("Select an Active version to fork");
    }
    const nextEv = events.find((e) => e.version === ver + 1);
    const offNext =
      nextEv?.command.action === "deliver" && nextEv.command.letter
        ? nextEv.command.letter
        : altLetter;
    return findEarliestCommonRegister(
      evAt.snapshot.letters,
      offNext,
      altLetter,
      getActiveCharter(),
    );
  }

  @Post("hearing/:id")
  command(
    @Param("id") id: string,
    @Body() c: Command,
    @Req() req: Request & { actor: string; traceId?: string },
  ) {
    return this.ledger.apply(id, c, req.actor, req.traceId);
  }
}

@Module({
  controllers: [
    AuthController,
    CharterAndAnalysisController,
    HearingAndMarginsController,
  ],
  providers: [SessionGuard, Ledger],
})
export class AppModule {}

async function main() {
  await init();
  const app = await NestFactory.create(AppModule);
  app.useGlobalFilters(new StructuredErrorFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.use(
    (
      req: Request & { traceId?: string },
      res: Response,
      next: NextFunction,
    ) => {
      const request = randomUUID();
      const traceId = (req.headers["x-trace-id"] as string) || randomUUID();
      req.traceId = traceId;
      const stop = latency.startTimer();
      res.setHeader("X-Request-Id", request);
      res.setHeader("X-Trace-Id", traceId);
      res.setHeader("X-Node", hostname());
      res.on("finish", () => {
        const seconds = stop({
          method: req.method,
          status: String(res.statusCode),
        });
        // Redact sensitive query/header values from logs
        console.log(
          JSON.stringify({
            request,
            traceId,
            node: hostname(),
            method: req.method,
            path: req.path,
            status: res.statusCode,
            seconds,
          }),
        );
      });
      next();
    },
  );
  app.use(files("public"));
  await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
}

if (require.main === module) {
  void main();
}
