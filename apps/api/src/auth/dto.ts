import { isLocale } from '@ss/i18n';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateBy,
  type ValidationOptions,
} from 'class-validator';
import { normaliseEmail, PlainEmail } from './email';

const normaliseIfString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? normaliseEmail(value) : value;
const trimIfString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

function IsLocale(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isLocale',
      validator: {
        validate: (value: unknown) => typeof value === 'string' && isLocale(value),
        defaultMessage: () => 'locale must be a supported locale',
      },
    },
    options,
  );
}

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

export class RegisterDto {
  @Transform(normaliseIfString)
  @IsEmail()
  @MaxLength(254)
  @PlainEmail()
  email!: string;

  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password!: string;

  @Transform(trimIfString)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  displayName!: string;

  @IsOptional()
  @IsLocale()
  locale?: string;
}

export class LoginDto {
  @Transform(normaliseIfString)
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  email!: string;

  // No min length here: the policy is enforced at register, and login must
  // not hint at it. Max bounds the argon2 input.
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  password!: string;
}

export class RefreshTokenDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  refreshToken!: string;
}
