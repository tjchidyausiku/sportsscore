import { isHexColour } from '@ss/core';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';
import { NO_CONTROL_CHARS, Trim, TrimOrNull } from '../club/common';

const NO_CONTROL = { message: '$property must not contain control characters' };

/** NO_CONTROL_CHARS, but for multi-line text: `\n` is allowed. */
const MULTILINE_TEXT = /^(?:\n|[^\p{Cc}\p{Cs}])*$/u;

/**
 * No control characters and no `"`: isEmail lets a quoted local part hold line
 * breaks and markup, and this address is shown publicly and put in a mailto link.
 */
const PLAIN_EMAIL = /^[^\p{Cc}\p{Cs}"]*$/u;

/** TrimOrNull for multi-line text: `\r\n` becomes `\n` first. */
const MultilineOrNull = (): PropertyDecorator =>
  Transform(
    ({ value }: { value: unknown }) => {
      if (typeof value !== 'string') return value;
      const t = value.replace(/\r\n/g, '\n').trim();
      return t === '' ? null : t;
    },
    { toClassOnly: true },
  );

const HexColour = (): PropertyDecorator =>
  ValidateBy({
    name: 'isHexColour',
    validator: {
      validate: (value: unknown) => typeof value === 'string' && isHexColour(value),
      defaultMessage: () => '$property must be a #rrggbb colour',
    },
  });

const LowerCase = (): PropertyDecorator =>
  Transform(
    ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value),
    { toClassOnly: true },
  );

/**
 * An `https://` URL without credentials. Whitespace and control characters are
 * refused first: the URL parser would silently drop or encode them.
 */
function isSafeLink(value: unknown): boolean {
  if (typeof value !== 'string' || !/^https:\/\/[^\s\p{Cc}\p{Cs}]+$/iu.test(value)) return false;
  try {
    const url = new URL(value);
    return url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** A link field: trimmed, blank = null, at most 300 characters. */
function Link(): PropertyDecorator {
  const decorators = [
    TrimOrNull(),
    IsOptional(),
    MaxLength(300),
    ValidateBy({
      name: 'isSafeLink',
      validator: {
        validate: isSafeLink,
        defaultMessage: () => '$property must be an https:// link without credentials',
      },
    }),
  ];
  return (target, key) => decorators.forEach((decorate) => decorate(target, key));
}

/** PATCH: omitted = unchanged, null or blank = clear (text fields and the colour). */
export class UpdateSiteSettingsDto {
  @ValidateIf((o: UpdateSiteSettingsDto) => o.published !== undefined)
  @IsBoolean()
  published?: boolean;

  @ValidateIf((o: UpdateSiteSettingsDto) => o.showPlayers !== undefined)
  @IsBoolean()
  showPlayers?: boolean;

  @LowerCase()
  @TrimOrNull()
  @IsOptional()
  @HexColour()
  primaryColor?: string | null;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  tagline?: string | null;

  @MultilineOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @Matches(MULTILINE_TEXT, NO_CONTROL)
  about?: string | null;

  @TrimOrNull()
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  @Matches(PLAIN_EMAIL, {
    message: '$property must not be a quoted address or contain control characters',
  })
  contactEmail?: string | null;

  @TrimOrNull()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  @Matches(NO_CONTROL_CHARS, NO_CONTROL)
  contactPhone?: string | null;

  @Link()
  facebookUrl?: string | null;

  @Link()
  instagramUrl?: string | null;

  @Link()
  xUrl?: string | null;

  @Link()
  youtubeUrl?: string | null;
}

/** A news title is one line: no control characters and no Unicode line breaks. */
const ONE_LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]*$/u;

/** A news body: MULTILINE_TEXT, with tabs too. */
const BODY_TEXT = /^(?:[\n\t]|[^\p{Cc}\p{Cs}])*$/u;

/**
 * 1 to `max` code points. Unlike MaxLength, invisible variation selectors count,
 * so they cannot be used to store an unlimited amount of text.
 */
const Characters = (max: number): PropertyDecorator =>
  ValidateBy({
    name: 'characters',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && value !== '' && [...value].length <= max,
      defaultMessage: () => `$property must be 1 to ${max} characters`,
    },
  });

/** A required news title, trimmed. */
function NewsTitle(): PropertyDecorator {
  const decorators = [Trim(), Characters(160), Matches(ONE_LINE, NO_CONTROL)];
  return (target, key) => decorators.forEach((decorate) => decorate(target, key));
}

/** A required news body: `\r\n` becomes `\n`, then trimmed. */
function NewsBody(): PropertyDecorator {
  const decorators = [
    Transform(
      ({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : value,
      { toClassOnly: true },
    ),
    Characters(20000),
    Matches(BODY_TEXT, NO_CONTROL),
  ];
  return (target, key) => decorators.forEach((decorate) => decorate(target, key));
}

export class CreateNewsPostDto {
  @NewsTitle()
  title!: string;

  @NewsBody()
  body!: string;
}

/** PATCH: omitted = unchanged; none of the three can be cleared. */
export class UpdateNewsPostDto {
  @ValidateIf((o: UpdateNewsPostDto) => o.title !== undefined)
  @NewsTitle()
  title?: string;

  @ValidateIf((o: UpdateNewsPostDto) => o.body !== undefined)
  @NewsBody()
  body?: string;

  @ValidateIf((o: UpdateNewsPostDto) => o.published !== undefined)
  @IsBoolean()
  published?: boolean;
}
