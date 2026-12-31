import type { SignOffRole } from '@ss/db';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import { NO_CONTROL_CHARS, QueryInt, Trim } from '../club/common';
import { LogEventDto, MAX_CLOCK_MS, MAX_LINEUP, MAX_SIDE_VALUE } from '../matches/dto';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FORMAT = { message: '$property must be a date as YYYY-MM-DD' };

export const MAX_OPS = 100;
/** A phone's clock may be wrong, but only by an amount that is still a date we can store. */
const MAX_PHONE_TIME = Date.UTC(2100, 0, 1);

/** Days in the organisation's time zone. Real dates and their order: checked by the service. */
export class ScoringFixturesQuery {
  @IsOptional()
  @IsString()
  @Matches(DATE, DATE_FORMAT)
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(DATE, DATE_FORMAT)
  to?: string;
}

/** `revision`: the one that the phone has. */
export class ScoringStateQuery {
  @IsOptional()
  @QueryInt()
  @IsInt()
  @Min(0)
  revision?: number;
}

/** A team of the match: checked by the service. */
export class MatchCodeDto {
  @IsString()
  teamId!: string;
}

const HASH = /^[0-9a-f]{64}$/;

/** `recordHash`: of the state that the person saw. */
export class SignDto {
  @IsIn(['home', 'away'])
  side!: 'home' | 'away';

  @IsString()
  @Matches(HASH)
  recordHash!: string;
}

/** `recordHash`: of the state that the person saw. */
export class RefereeSignDto {
  @Trim()
  @IsString()
  @Length(1, 120)
  @Matches(NO_CONTROL_CHARS)
  name!: string;

  @IsString()
  @Matches(HASH)
  recordHash!: string;
}

export class ConfirmDto {
  @Trim()
  @IsString()
  @Length(1, 200)
  @Matches(NO_CONTROL_CHARS)
  reason!: string;

  @IsString()
  @Matches(HASH)
  recordHash!: string;
}

/** What an admin decides about a flag. `event`: the entry that was missing, to log it. */
export class FlagDecisionDto {
  @IsIn(['upheld', 'dismissed'])
  outcome!: 'upheld' | 'dismissed';

  @IsOptional()
  @ValidateNested()
  @Type(() => LogEventDto)
  event?: LogEventDto | null;
}

const phoneTime = z.number().int().min(0).max(MAX_PHONE_TIME);
const id = z.string().max(64);
const playedMs = z.number().int().min(0).max(MAX_CLOCK_MS);
const score = z.number().int().min(0).max(MAX_SIDE_VALUE);
/** An event of a phone by the id that phone gave it, or one logged on the web by its own. */
const eventRef = { eventOpId: z.string().uuid().optional(), eventId: id.optional() };
const side = z.enum(['home', 'away']);
/** The roles whose names are typed on a phone. The others sign with an account. */
const TYPED_ROLES = ['HOME_CAPTAIN', 'AWAY_CAPTAIN', 'REFEREE'] as const satisfies SignOffRole[];
const base = { opId: z.string().uuid(), at: phoneTime };

const lineupEntry = z
  .object({
    playerId: id,
    starter: z.boolean(),
    shirtNumber: z.number().int().min(0).max(999).nullish(),
    position: id.nullish(),
  })
  .strict();

export interface EventRef {
  eventOpId?: string | undefined;
  eventId?: string | undefined;
}

const operation = z
  .discriminatedUnion('kind', [
    z
      .object({
        ...base,
        kind: z.literal('lineup'),
        teamId: id,
        entries: z.array(lineupEntry).max(MAX_LINEUP),
      })
      .strict(),
    z
      .object({
        ...base,
        kind: z.literal('clock'),
        period: z.number().int(),
        running: z.boolean(),
        periodEnded: z.boolean(),
        elapsedMs: playedMs,
      })
      .strict(),
    z
      .object({
        ...base,
        kind: z.literal('event'),
        type: z.string().min(1).max(64),
        teamId: id,
        playerId: id.optional(),
        secondaryPlayerId: id.optional(),
        position: id.optional(),
        period: z.number().int(),
        clockMs: playedMs,
        replaces: z.object(eventRef).strict().optional(),
        /** The flag that asked for it. It is only a hint, so nothing is refused for it. */
        answers: id.optional(),
      })
      .strict(),
    z
      .object({
        ...base,
        kind: z.literal('void'),
        ...eventRef,
      })
      .strict(),
    z
      .object({
        ...base,
        kind: z.literal('flag'),
        /** The side that flags. It is about the other one. */
        side,
        about: z.object(eventRef).strict().optional(),
        missing: z
          .object({ type: z.string().min(1).max(64), period: z.number().int(), clockMs: playedMs })
          .strict()
          .optional(),
        note: z
          .string()
          .trim()
          .max(200)
          .regex(NO_CONTROL_CHARS)
          .transform((note) => note || undefined)
          .optional(),
      })
      .strict(),
    z.object({ ...base, kind: z.literal('withdrawFlag'), flagOpId: z.string().uuid() }).strict(),
    /** Everything that the side has recorded has arrived. */
    z.object({ ...base, kind: z.literal('done'), side }).strict(),
    z.object({ ...base, kind: z.literal('finish') }).strict(),
    z
      .object({
        ...base,
        kind: z.literal('signOff'),
        role: z.enum(TYPED_ROLES),
        name: z.string().trim().min(1).max(120).regex(NO_CONTROL_CHARS),
        homeScore: score,
        awayScore: score,
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
    if (op.kind === 'clock' && op.running && op.periodEnded) {
      ctx.addIssue({ code: 'custom', message: 'a period that ended has no running clock' });
    }
    if (op.kind === 'flag' && (op.about === undefined) === (op.missing === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'exactly one of about and missing' });
    }
    const event = refOf(op);
    if (event && (event.eventOpId === undefined) === (event.eventId === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'exactly one of eventOpId and eventId' });
    }
  });

/** The entry that an operation is about, if it is about one. */
export function refOf(
  op: { kind: string; replaces?: EventRef; about?: EventRef } & EventRef,
): EventRef | undefined {
  if (op.kind === 'void') return op;
  return op.kind === 'event' ? op.replaces : op.kind === 'flag' ? op.about : undefined;
}

/** The body of a sync: only its form. Whether an operation fits the match is settled one by one. */
export const syncSchema = z
  .object({
    deviceId: z.string().min(1).max(64).regex(NO_CONTROL_CHARS),
    take: z
      .array(z.enum(['home', 'away', 'clock']))
      .max(3)
      .optional(),
    cover: z.array(side).max(2).optional(),
    sentAt: phoneTime,
    ops: z.array(operation).max(MAX_OPS),
  })
  .strict();

export type SyncInput = z.infer<typeof syncSchema>;
export type ScoringOp = SyncInput['ops'][number];
