import 'reflect-metadata';
import { getMetadataStorage, type ValidationArguments } from 'class-validator';
import * as auth from './auth/dto';
import * as club from './club/dto';
import * as competitions from './competitions/dto';
import * as devices from './devices/dto';
import * as matches from './matches/dto';
import * as officials from './officials/dto';
import * as orgs from './orgs/dto';
import * as scoring from './scoring/dto';
import * as sites from './sites/dto';

type Dto = abstract new () => object;

/** Every validation message of a DTO, as a client would read it, with its property. */
function messagesOf(dto: Dto): { property: string; message: string }[] {
  const storage = getMetadataStorage();
  return storage.getTargetValidationMetadatas(dto, '', true, false).flatMap((metadata) => {
    const property = metadata.propertyName;
    const args: ValidationArguments = {
      targetName: dto.name,
      property,
      object: {},
      value: undefined,
      constraints: metadata.constraints ?? [],
    };
    // A message given to the decorator replaces the validator's own.
    const custom =
      typeof metadata.message === 'function' ? metadata.message(args) : metadata.message;
    const own = metadata.constraintCls
      ? storage
          .getTargetValidatorConstraints(metadata.constraintCls)
          .map((constraint) => constraint.instance.defaultMessage?.(args))
      : [];
    // The library's own "each value in ..." messages for lists are not custom ones;
    // @ValidateNested writes its one as if it were.
    if (metadata.type === 'nestedValidation' || (custom === undefined && metadata.each)) return [];
    return (custom === undefined ? own : [custom]).flatMap((message) =>
      message ? [{ property, message: message.replace('$property', property) }] : [],
    );
  });
}

describe('DTO validation messages', () => {
  const dtos = [
    auth,
    club,
    competitions,
    devices,
    matches,
    officials,
    orgs,
    scoring,
    sites,
  ].flatMap(
    (module) => Object.values(module).filter((value) => typeof value === 'function') as Dto[],
  );

  // The web app marks the input a refusal is about by the start of its message.
  it('each name their property', () => {
    const all = dtos.flatMap((dto) =>
      messagesOf(dto).map((found) => ({ dto: dto.name, ...found })),
    );
    expect(all.length).toBeGreaterThan(100);
    const unnamed = all.filter(({ property, message }) => !message.startsWith(`${property} `));
    expect(unnamed.map(({ dto, property, message }) => `${dto}.${property}: ${message}`)).toEqual(
      [],
    );
  });
});
