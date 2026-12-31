import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  NotEquals,
  ValidateNested,
} from 'class-validator';
import { NO_CONTROL_CHARS, Trim } from '../club/common';

export const MAX_LINEUP = 60;
/** The most that a side can have of anything. */
export const MAX_SIDE_VALUE = 99_999;
export const MAX_CLOCK_MS = 86_400_000;

export class LineupEntryDto {
  @IsString()
  @MaxLength(64)
  playerId!: string;

  @IsBoolean()
  starter!: boolean;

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

export class SetLineupDto {
  @IsArray()
  @ArrayMaxSize(MAX_LINEUP)
  @ValidateNested({ each: true })
  @Type(() => LineupEntryDto)
  entries!: LineupEntryDto[];
}

export class LogEventDto {
  /** One of the sport's actions: checked by the service (results.unknownAction). */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  type!: string;

  @IsString()
  @MaxLength(64)
  teamId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  playerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  secondaryPlayerId?: string | null;

  @IsInt()
  @Min(0)
  @Max(MAX_CLOCK_MS)
  clockMs!: number;

  /** From 1; past the sport's periods is extra time. Checked by the service (results.invalidPeriod). */
  @IsOptional()
  @IsInt()
  period?: number | null;

  /** One of the sport's positions: checked by the service (players.invalidPosition). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  position?: string | null;
}

export class AdjustmentDto {
  @IsString()
  @MaxLength(64)
  teamId!: string;

  /** A `sum` column of the effective table: checked by the service. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  column!: string;

  @IsInt()
  @Min(-1000)
  @Max(1000)
  @NotEquals(0)
  delta!: number;

  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  @Matches(NO_CONTROL_CHARS, { message: '$property must not contain control characters' })
  reason!: string;
}
