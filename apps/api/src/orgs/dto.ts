import { normaliseSlug } from '@ss/core';
import { OrgType, Role } from '@ss/db';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { normaliseEmail, PlainEmail } from '../auth/email';

/** No C0/C1 control characters (incl. \\r \\n \\t) anywhere. */
const NO_CONTROL_CHARS = /^[^\p{Cc}\p{Cs}]*$/u;

export class CreateOrgDto {
  @IsEnum(OrgType)
  type!: OrgType;

  // Trim spaces only, so a leading/trailing \n or \t still fails the check below.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/^ +| +$/g, '') : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, { message: 'name must not contain control characters' })
  name!: string;

  /** Normalised here; the rules (pattern + reserved words) are checked by validateSlug. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normaliseSlug(value) : value,
  )
  @IsString()
  @MaxLength(100)
  slug!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  countryCode!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  parentId?: string;
}

export class CreateInvitationDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normaliseEmail(value) : value,
  )
  @IsEmail()
  @MaxLength(254)
  @PlainEmail()
  email!: string;

  @IsEnum(Role)
  role!: Role;
}
