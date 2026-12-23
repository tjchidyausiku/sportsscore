import { PlayerGender, TeamGender } from '@ss/db';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { NO_CONTROL_CHARS, QueryBool, QueryInt, Trim, TrimOrNull } from './common';

const NO_CONTROL = { message: '$property must not contain control characters' };

// --- venues ----------------------------------------------------------------

export class CreateVenueDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name!: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  address?: string | null;

  /** Latitude and longitude come together or not at all (checked by the service). */
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  capacity?: number | null;
}

/** PATCH: omitted = unchanged, null = clear (optional fields only). */
export class UpdateVenueDto {
  @Trim()
  @ValidateIf((o: UpdateVenueDto) => o.name !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name?: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  address?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  capacity?: number | null;
}

// --- teams -----------------------------------------------------------------

export class CreateTeamDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name!: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(5)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  shortName?: string | null;

  /** A sport key; checked against the registry by the service. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sport!: string;

  @IsEnum(TeamGender)
  gender!: TeamGender;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  ageGroup?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  homeVenueId?: string | null;
}

/** PATCH: `sport` is immutable and not accepted. */
export class UpdateTeamDto {
  @Trim()
  @ValidateIf((o: UpdateTeamDto) => o.name !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  name?: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(5)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  shortName?: string | null;

  @ValidateIf((o: UpdateTeamDto) => o.gender !== undefined)
  @IsEnum(TeamGender)
  gender?: TeamGender;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  ageGroup?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  homeVenueId?: string | null;
}

export class ListTeamsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sport?: string;

  @QueryBool()
  @IsOptional()
  @IsBoolean()
  includeArchived?: boolean;
}

// --- players ---------------------------------------------------------------

export class CreatePlayerDto {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  firstName!: string;

  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  lastName!: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  displayName?: string | null;

  /** YYYY-MM-DD, a real date, not in the future (checked by the service). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  dateOfBirth?: string | null;

  @IsEnum(PlayerGender)
  gender!: PlayerGender;
}

export class UpdatePlayerDto {
  @Trim()
  @ValidateIf((o: UpdatePlayerDto) => o.firstName !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  firstName?: string;

  @Trim()
  @ValidateIf((o: UpdatePlayerDto) => o.lastName !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  lastName?: string;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  displayName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  dateOfBirth?: string | null;

  @ValidateIf((o: UpdatePlayerDto) => o.gender !== undefined)
  @IsEnum(PlayerGender)
  gender?: PlayerGender;

  @ValidateIf((o: UpdatePlayerDto) => o.hiddenFromPublic !== undefined)
  @IsBoolean()
  hiddenFromPublic?: boolean;
}

export class ListPlayersQuery {
  /** Trimmed, then at most 100 characters. */
  @Trim()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  q?: string;

  /** Validated by the service (unknown or foreign -> 400 players.invalidCursor). */
  @IsOptional()
  @IsString()
  cursor?: string;

  @QueryInt()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @QueryBool()
  @IsOptional()
  @IsBoolean()
  includeArchived?: boolean;
}
