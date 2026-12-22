import { describe, expect, it } from 'vitest';
import { compileEquation, EquationError } from '../src';

const set = (a: string[]): ReadonlySet<string> => new Set(a);
const map = (o: Record<string, number>): ReadonlyMap<string, number> => new Map(Object.entries(o));
const ev = (src: string, vars: Record<string, number> = {}): number =>
  compileEquation(src, set(Object.keys(vars))).evaluate(map(vars));
const err = (src: string, allowed: string[] = []): EquationError => {
  try {
    compileEquation(src, set(allowed));
  } catch (e) {
    expect(e).toBeInstanceOf(EquationError);
    return e as EquationError;
  }
  throw new Error('did not throw');
};

describe('compileEquation', () => {
  it('evaluates arithmetic', () => {
    expect(ev('W*3 + D', { W: 2, D: 1 })).toBe(7);
  });
  it('if()', () => {
    expect(ev('if(TF >= 4, 1, 0)', { TF: 4 })).toBe(1);
    expect(ev('if(TF >= 4, 1, 0)', { TF: 3 })).toBe(0);
  });
  it('precedence of and / comparison / minus', () => {
    expect(ev('L and A - F <= 7', { L: 1, A: 31, F: 24 })).toBe(1);
  });
  it('not binds tighter than or', () => {
    expect(ev('not W or D', { W: 0, D: 0 })).toBe(1);
    expect(ev('not W or D', { W: 1, D: 1 })).toBe(1);
    expect(ev('not W or D', { W: 1, D: 0 })).toBe(0);
  });
  it('and binds tighter than or', () => {
    expect(ev('W or L and D', { W: 1, L: 0, D: 0 })).toBe(1);
  });
  it('multiplication binds tighter than addition, minus is left-associative', () => {
    expect(ev('2 + 3 * 4')).toBe(14);
    expect(ev('10 - 4 - 3')).toBe(3);
    expect(ev('-W * 3', { W: 2 })).toBe(-6);
  });
  it('division by zero yields 0', () => {
    expect(ev('W / P', { W: 3, P: 0 })).toBe(0);
  });
  it('functions', () => {
    expect(ev('max(1, 2, 3) - min(4, 5) + abs(-2)')).toBe(1);
  });
  it('decimals and tracks variables', () => {
    const c = compileEquation('0.5 + W', set(['W', 'D']));
    expect(c.evaluate(map({ W: 1 }))).toBe(1.5);
    expect([...c.variables]).toEqual(['W']);
  });
  it('non-finite results yield 0', () => {
    expect(ev('W * W * W', { W: 1e200 })).toBe(0);
  });
});

describe('errors', () => {
  it('non-finite literal is a syntax error at the literal', () => {
    const e = err(`1 + ${'9'.repeat(400)}`);
    expect([e.code, e.position]).toEqual(['syntax', 4]);
  });
  it('syntax position', () => {
    const e = err('2 + * 3');
    expect([e.code, e.position]).toEqual(['syntax', 4]);
  });
  it('end of input uses source length', () => {
    const e = err('2 +');
    expect([e.code, e.position]).toEqual(['syntax', 3]);
  });
  it('rejects prototype names', () => {
    for (const s of ['constructor', '__proto__', 'toString']) {
      expect(['unknownVariable', 'syntax']).toContain(err(s).code);
    }
    expect(err('constructor').code).toBe('unknownVariable');
    expect(err('toString(1)').code).toBe('unknownFunction');
  });
  it('process.exit()', () => {
    expect(err('process.exit()').code).toBe('syntax');
  });
  it('unknown function', () => {
    expect(err('eval(1)').code).toBe('unknownFunction');
  });
  it('too long, checked before tokenizing', () => {
    expect(err('1'.repeat(501)).code).toBe('tooLong');
    expect(err('@'.repeat(501)).code).toBe('tooLong');
  });
  it('too deep: parentheses', () => {
    expect(err('('.repeat(40) + '1' + ')'.repeat(40)).code).toBe('tooDeep');
  });
  it('too deep: unary chains', () => {
    expect(err('-'.repeat(200) + '1').code).toBe('tooDeep');
    expect(err('not '.repeat(100) + '1').code).toBe('tooDeep');
  });
  it('too deep: nested calls', () => {
    expect(err('abs('.repeat(40) + '1' + ')'.repeat(40)).code).toBe('tooDeep');
  });
  it('allows depth exactly 32', () => {
    expect(ev('('.repeat(32) + '1' + ')'.repeat(32))).toBe(1);
  });
  it('malformed numbers are syntax', () => {
    for (const s of ['1.', '1.2.3', '12abc', '.5']) expect(err(s).code).toBe('syntax');
  });
  it('wrong argument counts are syntax', () => {
    for (const s of ['if(1,2)', 'if(1,2,3,4)', 'abs()', 'abs(1,2)', 'min()']) {
      expect(err(s).code).toBe('syntax');
    }
  });
  it('unknown variable has position', () => {
    const e = err('1 + Z', ['W']);
    expect([e.code, e.position]).toEqual(['unknownVariable', 4]);
  });
  it('column is optional and settable', () => {
    const e = err('+');
    expect(e.column).toBeUndefined();
    e.column = 'PTS';
    expect(e.column).toBe('PTS');
  });
});
