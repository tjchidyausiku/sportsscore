import { FollowKind, DevicePlatform } from '@ss/db';
import { SUPPORTED_LOCALES, type Locale } from '@ss/i18n';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export const MAX_FOLLOWS = 200;
const MAX_PUSH_TOKEN = 200;
/** What Expo gives a phone to be notified by. */
const EXPO_PUSH_TOKEN = /^Expo(nent)?PushToken\[[\x21-\x5a\x5c\x5e-\x7e]+\]$/;

export class RegisterDeviceDto {
  @IsEnum(DevicePlatform)
  platform!: DevicePlatform;

  @IsIn(SUPPORTED_LOCALES)
  locale!: Locale;
}

export class UpdateDeviceDto {
  /** null: stop notifying. Left out: unchanged. */
  @ValidateIf((_dto, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(MAX_PUSH_TOKEN)
  @Matches(EXPO_PUSH_TOKEN, { message: '$property must be an Expo push token' })
  pushToken?: string | null;

  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;
}

export class FollowDto {
  /** Any text: a slug with no public site is left out of the answer. */
  @IsString()
  @MaxLength(64)
  slug!: string;

  @IsEnum(FollowKind)
  kind!: FollowKind;

  @IsString()
  @MaxLength(64)
  targetId!: string;
}

export class SetFollowsDto {
  @IsArray()
  @ArrayMaxSize(MAX_FOLLOWS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => FollowDto)
  follows!: FollowDto[];
}
