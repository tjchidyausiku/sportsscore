import { OfficialRole } from '@ss/db';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PlainEmail } from '../auth/email';
import { NO_CONTROL_CHARS, QueryBool, Trim, TrimOrNull } from '../club/common';

const NO_CONTROL = { message: '$property must not contain control characters' };

/** Phone and email, as in the site's settings. */
class Contact {
  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  phone?: string | null;

  @TrimOrNull()
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  @PlainEmail()
  email?: string | null;
}

export class CreateOfficialDto extends Contact {
  @Trim()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  fullName!: string;
}

/** Only what is given changes. */
export class UpdateOfficialDto extends Contact {
  @Trim()
  @ValidateIf((o: UpdateOfficialDto) => o.fullName !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  fullName?: string;

  /** False brings an archived official back. */
  @ValidateIf((o: UpdateOfficialDto) => o.archived !== undefined)
  @IsBoolean()
  archived?: boolean;
}

export class ListOfficialsQuery {
  @IsOptional()
  @QueryBool()
  @IsBoolean()
  includeArchived?: boolean;
}

/** One of a list: who has which role in a match. */
export class AppointmentDto {
  @IsEnum(OfficialRole)
  role!: OfficialRole;

  /** Whether it exists is checked by the service. */
  @IsString()
  @MaxLength(64)
  officialId!: string;
}
