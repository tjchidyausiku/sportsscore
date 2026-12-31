export class MatchError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(key);
    this.name = 'MatchError';
    this.key = key;
  }
}
