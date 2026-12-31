import { Type } from 'class-transformer';
import { FixtureStatus } from '@ss/db';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { NO_CONTROL_CHARS, QueryInt, Trim } from '../club/common';

const NO_CONTROL = { message: '$property must not contain control characters' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_FORMAT = { message: '$property must be a date as YYYY-MM-DD' };
const TIME_FORMAT = { message: '$property must be a time as HH:mm' };

export const MAX_ENTRIES = 64;
export const MAX_SQUAD = 200;

export class CreateCompetitionDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name!: string;

  /** A sport key; checked against the registry by the service. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sport!: string;

  @ValidateIf((o: CreateCompetitionDto) => o.refereeMustSign !== undefined)
  @IsBoolean()
  refereeMustSign?: boolean;
}

export class UpdateCompetitionDto {
  /** Counts for matches that get their result from now on. */
  @ValidateIf((o: UpdateCompetitionDto) => o.refereeMustSign !== undefined)
  @IsBoolean()
  refereeMustSign?: boolean;
}

export class CreateSeasonDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name!: string;

  /** Real dates and their order are checked by the service (seasons.invalidDates). */
  @IsString()
  @Matches(DATE, DATE_FORMAT)
  startsOn!: string;

  @IsString()
  @Matches(DATE, DATE_FORMAT)
  endsOn!: string;
}

export class SetTableConfigDto {
  /** A table config, or null for the sport's default. The service validates the shape. */
  @IsDefined()
  @ValidateIf((o: SetTableConfigDto) => o.config !== null)
  @IsObject()
  config!: Record<string, unknown> | null;
}

export class CreateDivisionDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name!: string;
}

export class SetEntriesDto {
  /** Unique, existing, same-sport teams: checked by the service. */
  @IsArray()
  @ArrayMaxSize(MAX_ENTRIES)
  @IsString({ each: true })
  teamIds!: string[];
}

export class SquadMemberDto {
  @IsString()
  playerId!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  shirtNumber?: number | null;

  /** One of the sport's positions: checked by the service. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  position?: string | null;
}

export class SetSquadDto {
  @IsArray()
  @ArrayMaxSize(MAX_SQUAD)
  @ValidateNested({ each: true })
  @Type(() => SquadMemberDto)
  members!: SquadMemberDto[];
}

export class GenerateFixturesDto {
  @IsBoolean()
  doubleRound!: boolean;

  /** A real date within the supported years: checked by the service (fixtures.invalidDate). */
  @IsString()
  @Matches(DATE, DATE_FORMAT)
  firstRoundDate!: string;

  @IsInt()
  @Min(1)
  @Max(28)
  daysBetweenRounds!: number;

  @IsString()
  @Matches(TIME, TIME_FORMAT)
  kickoffTime!: string;

  @IsBoolean()
  useHomeVenues!: boolean;
}

export class CreateFixtureDto {
  @IsInt()
  @Min(1)
  @Max(999)
  round!: number;

  @IsString()
  homeTeamId!: string;

  @IsString()
  awayTeamId!: string;

  @IsString()
  @Matches(DATE, DATE_FORMAT)
  kickoffDate!: string;

  @IsString()
  @Matches(TIME, TIME_FORMAT)
  kickoffTime!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  venueId?: string | null;
}

/** PATCH: omitted = unchanged; `venueId: null` clears the venue. */
export class UpdateFixtureDto {
  @ValidateIf((o: UpdateFixtureDto) => o.kickoffDate !== undefined)
  @IsString()
  @Matches(DATE, DATE_FORMAT)
  kickoffDate?: string;

  @ValidateIf((o: UpdateFixtureDto) => o.kickoffTime !== undefined)
  @IsString()
  @Matches(TIME, TIME_FORMAT)
  kickoffTime?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  venueId?: string | null;

  @ValidateIf((o: UpdateFixtureDto) => o.status !== undefined)
  @IsEnum(FixtureStatus)
  status?: FixtureStatus;
}

export class ListFixturesQuery {
  @QueryInt()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  round?: number;

  /**
   * An opaque position in the list: the previous page's `nextCursor`, sent back unchanged.
   * It is not a fixture id. Anything else -> 400 fixtures.invalidCursor.
   */
  @IsOptional()
  @IsString()
  cursor?: string;

  @QueryInt()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
