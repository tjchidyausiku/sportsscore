export type EquationErrorCode =
  'syntax' | 'unknownVariable' | 'unknownFunction' | 'tooLong' | 'tooDeep';

export class EquationError extends Error {
  readonly code: EquationErrorCode;
  /** 0-based offset into the source. */
  readonly position: number;
  /** Set by callers when a table column's expression fails. */
  column?: string;

  constructor(code: EquationErrorCode, position: number, message?: string, column?: string) {
    super(message ?? `${code} at ${position}`);
    this.name = 'EquationError';
    this.code = code;
    this.position = position;
    if (column !== undefined) this.column = column;
  }
}

export interface CompiledEquation {
  evaluate(vars: ReadonlyMap<string, number>): number;
  variables: ReadonlySet<string>;
}

export const MAX_EQUATION_LENGTH = 500;
export const MAX_EQUATION_DEPTH = 32;

type Tok =
  | { t: 'num'; v: number; pos: number }
  | { t: 'id'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number }
  | { t: 'eof'; pos: number };

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'un'; op: '-' | 'not'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

const FUNCTIONS: Record<string, { min: number; max: number }> = {
  if: { min: 3, max: 3 },
  min: { min: 1, max: Infinity },
  max: { min: 1, max: Infinity },
  abs: { min: 1, max: 1 },
};
const KEYWORDS = new Set(['and', 'or', 'not']);

const isDigit = (c: string): boolean => c >= '0' && c <= '9';
const isAlpha = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
    } else if (isDigit(c)) {
      const start = i;
      while (isDigit(src.charAt(i))) i++;
      if (src.charAt(i) === '.') {
        i++;
        if (!isDigit(src.charAt(i))) throw new EquationError('syntax', start, 'malformed number');
        while (isDigit(src.charAt(i))) i++;
      }
      const next = src.charAt(i);
      if (isAlpha(next) || next === '.' || next === '_') {
        throw new EquationError('syntax', start, 'malformed number');
      }
      const v = Number(src.slice(start, i));
      if (!Number.isFinite(v)) throw new EquationError('syntax', start, 'number out of range');
      out.push({ t: 'num', v, pos: start });
    } else if (isAlpha(c)) {
      const start = i;
      while (isAlpha(src.charAt(i)) || isDigit(src.charAt(i))) i++;
      out.push({ t: 'id', v: src.slice(start, i), pos: start });
    } else {
      const two = src.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
        out.push({ t: 'op', v: two, pos: i });
        i += 2;
      } else if ('+-*/<>(),'.includes(c)) {
        out.push({ t: 'op', v: c, pos: i });
        i++;
      } else {
        throw new EquationError('syntax', i, `unexpected character`);
      }
    }
  }
  out.push({ t: 'eof', pos: src.length });
  return out;
}

class Parser {
  private i = 0;
  private depth = 0;
  readonly variables = new Set<string>();

  constructor(
    private readonly toks: Tok[],
    private readonly allowed: ReadonlySet<string>,
  ) {}

  private get cur(): Tok {
    return this.toks[this.i] as Tok;
  }

  private isOp(v: string): boolean {
    const c = this.cur;
    return c.t === 'op' && c.v === v;
  }

  private isWord(v: string): boolean {
    const c = this.cur;
    return c.t === 'id' && c.v === v;
  }

  private enter(pos: number): void {
    if (++this.depth > MAX_EQUATION_DEPTH) throw new EquationError('tooDeep', pos);
  }

  private leave(): void {
    this.depth--;
  }

  parse(): Node {
    const n = this.or();
    if (this.cur.t !== 'eof') throw new EquationError('syntax', this.cur.pos, 'unexpected token');
    return n;
  }

  private or(): Node {
    let a = this.and();
    while (this.isWord('or')) {
      this.i++;
      a = { k: 'bin', op: 'or', a, b: this.and() };
    }
    return a;
  }

  private and(): Node {
    let a = this.cmp();
    while (this.isWord('and')) {
      this.i++;
      a = { k: 'bin', op: 'and', a, b: this.cmp() };
    }
    return a;
  }

  private cmp(): Node {
    let a = this.add();
    for (;;) {
      const c = this.cur;
      if (c.t === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(c.v)) {
        this.i++;
        a = { k: 'bin', op: c.v, a, b: this.add() };
      } else return a;
    }
  }

  private add(): Node {
    let a = this.mul();
    for (;;) {
      const c = this.cur;
      if (c.t === 'op' && (c.v === '+' || c.v === '-')) {
        this.i++;
        a = { k: 'bin', op: c.v, a, b: this.mul() };
      } else return a;
    }
  }

  private mul(): Node {
    let a = this.unary();
    for (;;) {
      const c = this.cur;
      if (c.t === 'op' && (c.v === '*' || c.v === '/')) {
        this.i++;
        a = { k: 'bin', op: c.v, a, b: this.unary() };
      } else return a;
    }
  }

  private unary(): Node {
    const c = this.cur;
    if ((c.t === 'op' && c.v === '-') || (c.t === 'id' && c.v === 'not')) {
      this.enter(c.pos);
      this.i++;
      const a = this.unary();
      this.leave();
      return { k: 'un', op: c.t === 'op' ? '-' : 'not', a };
    }
    return this.atom();
  }

  private atom(): Node {
    const c = this.cur;
    if (c.t === 'num') {
      this.i++;
      return { k: 'num', v: c.v };
    }
    if (c.t === 'op' && c.v === '(') {
      this.enter(c.pos);
      this.i++;
      const n = this.or();
      this.expect(')');
      this.leave();
      return n;
    }
    if (c.t === 'id' && !KEYWORDS.has(c.v)) {
      this.i++;
      if (this.isOp('(')) return this.call(c);
      if (!this.allowed.has(c.v)) {
        throw new EquationError('unknownVariable', c.pos, `unknown variable ${c.v}`);
      }
      this.variables.add(c.v);
      return { k: 'var', name: c.v };
    }
    throw new EquationError('syntax', c.pos, 'unexpected token');
  }

  private call(name: Extract<Tok, { t: 'id' }>): Node {
    const spec = Object.prototype.hasOwnProperty.call(FUNCTIONS, name.v)
      ? FUNCTIONS[name.v]
      : undefined;
    if (!spec) throw new EquationError('unknownFunction', name.pos, `unknown function ${name.v}`);
    this.enter(name.pos);
    this.i++; // (
    const args: Node[] = [];
    if (!this.isOp(')')) {
      for (;;) {
        args.push(this.or());
        if (this.isOp(',')) this.i++;
        else break;
      }
    }
    const close = this.cur;
    this.expect(')');
    if (args.length < spec.min || args.length > spec.max) {
      throw new EquationError('syntax', close.pos, `wrong argument count for ${name.v}`);
    }
    this.leave();
    return { k: 'call', fn: name.v, args };
  }

  private expect(v: string): void {
    if (!this.isOp(v)) throw new EquationError('syntax', this.cur.pos, `expected ${v}`);
    this.i++;
  }
}

const fin = (n: number): number => (Number.isFinite(n) ? n : 0);

function run(n: Node, vars: ReadonlyMap<string, number>): number {
  switch (n.k) {
    case 'num':
      return n.v;
    case 'var':
      return fin(vars.get(n.name) ?? 0);
    case 'un': {
      const a = run(n.a, vars);
      return n.op === '-' ? fin(-a) : a === 0 ? 1 : 0;
    }
    case 'bin': {
      if (n.op === 'and') return run(n.a, vars) !== 0 && run(n.b, vars) !== 0 ? 1 : 0;
      if (n.op === 'or') return run(n.a, vars) !== 0 || run(n.b, vars) !== 0 ? 1 : 0;
      const a = run(n.a, vars);
      const b = run(n.b, vars);
      switch (n.op) {
        case '+':
          return fin(a + b);
        case '-':
          return fin(a - b);
        case '*':
          return fin(a * b);
        case '/':
          return b === 0 ? 0 : fin(a / b);
        case '<':
          return a < b ? 1 : 0;
        case '<=':
          return a <= b ? 1 : 0;
        case '>':
          return a > b ? 1 : 0;
        case '>=':
          return a >= b ? 1 : 0;
        case '==':
          return a === b ? 1 : 0;
        default:
          return a !== b ? 1 : 0;
      }
    }
    case 'call': {
      const [first, second, third] = n.args;
      if (n.fn === 'if') {
        return run(first as Node, vars) !== 0
          ? run(second as Node, vars)
          : run(third as Node, vars);
      }
      const vals = n.args.map((x) => run(x, vars));
      if (n.fn === 'abs') return Math.abs(vals[0] as number);
      return n.fn === 'min' ? Math.min(...vals) : Math.max(...vals);
    }
  }
}

export function compileEquation(src: string, allowed: ReadonlySet<string>): CompiledEquation {
  if (src.length > MAX_EQUATION_LENGTH) {
    throw new EquationError('tooLong', MAX_EQUATION_LENGTH, 'equation too long');
  }
  const parser = new Parser(tokenize(src), allowed);
  const ast = parser.parse();
  return {
    variables: parser.variables,
    evaluate: (vars) => fin(run(ast, vars)),
  };
}
