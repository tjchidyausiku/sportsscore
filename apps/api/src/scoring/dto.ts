import { SignOffRole } from '@ss/db';
import { IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import { z } from 'zod';
import { NO_CONTROL_CHARS, QueryInt } from '../club/common';
import { MAX_CLOCK_MS, MAX_LINEUP, MAX_SIDE_VALUE } from '../matches/dto';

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

const phoneTime = z.number().int().min(0).max(MAX_PHONE_TIME);
const id = z.string().max(64);
const playedMs = z.number().int().min(0).max(MAX_CLOCK_MS);
const score = z.number().int().min(0).max(MAX_SIDE_VALUE);
/** An event of a phone by the id that phone gave it, or one logged on the web by its own. */
const eventRef = { eventOpId: z.string().uuid().optional(), eventId: id.optional() };
const base = { opId: z.string().uuid(), at: phoneTime };

const lineupEntry = z
  .object({
    playerId: id,
    starter: z.boolean(),
    shirtNumber: z.number().int().min(0).max(999).nullish(),
    position: id.nullish(),
  })
  .strict();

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
      })
      .strict(),
    z
      .object({
        ...base,
        kind: z.literal('void'),
        ...eventRef,
      })
      .strict(),
    z.object({ ...base, kind: z.literal('finish') }).strict(),
    z
      .object({
        ...base,
        kind: z.literal('signOff'),
        role: z.nativeEnum(SignOffRole),
        name: z.string().trim().min(1).max(80).regex(NO_CONTROL_CHARS),
        homeScore: score,
        awayScore: score,
      })
      .strict(),
  ])
  .superRefine((op, ctx) => {
    if (op.kind === 'clock' && op.running && op.periodEnded) {
      ctx.addIssue({ code: 'custom', message: 'a period that ended has no running clock' });
    }
    const event = op.kind === 'void' ? op : op.kind === 'event' ? op.replaces : undefined;
    if (event && (event.eventOpId === undefined) === (event.eventId === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'exactly one of eventOpId and eventId' });
    }
  });

/** The body of a sync: only its form. Whether an operation fits the match is settled one by one. */
export const syncSchema = z
  .object({
    deviceId: z.string().min(1).max(64).regex(NO_CONTROL_CHARS),
    take: z
      .array(z.enum(['home', 'away', 'clock']))
      .max(3)
      .optional(),
    cover: z
      .array(z.enum(['home', 'away']))
      .max(2)
      .optional(),
    sentAt: phoneTime,
    ops: z.array(operation).max(MAX_OPS),
  })
  .strict();

export type SyncInput = z.infer<typeof syncSchema>;
export type ScoringOp = SyncInput['ops'][number];
