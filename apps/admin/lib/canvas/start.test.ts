import { describe, expect, it } from 'vitest';
import { RUN_INPUT_NAME, namedRows, runInputProblems, runInputSchema } from './start';
import { branchesOf, nextBranch } from './branches';

describe('run input', () => {
  it('becomes a JSON Schema with required names', () => {
    expect(
      runInputSchema([
        { name: 'url', type: 'string', required: true, description: ' Address ' },
        { name: 'limit', type: 'integer', required: false },
        { name: '', type: 'string', required: true },
        { name: 'has space', type: 'string', required: true },
      ]),
    ).toEqual({
      type: 'object',
      properties: { url: { type: 'string', description: 'Address' }, limit: { type: 'integer' } },
      required: ['url'],
    });
  });

  it('has no schema without named rows, and omits an empty required list', () => {
    expect(runInputSchema(undefined)).toBeUndefined();
    // A name used twice counts once, as the last row says: a later optional row is not required.
    expect(
      runInputSchema([
        { name: 'a', type: 'string', required: true },
        { name: 'a', type: 'number', required: false },
      ]),
    ).toEqual({ type: 'object', properties: { a: { type: 'number' } } });
    expect(runInputSchema([{ name: '', type: 'string', required: false }])).toBeUndefined();
    expect(runInputSchema([{ name: 'a', type: 'boolean', required: false }])).toEqual({
      type: 'object',
      properties: { a: { type: 'boolean' } },
    });
  });

  it('reports duplicate and unusable names', () => {
    const rows = [
      { name: 'a', type: 'string' as const, required: false },
      { name: 'a', type: 'number' as const, required: false },
      { name: 'b.c', type: 'string' as const, required: false },
      { name: '', type: 'string' as const, required: false },
    ];
    expect(runInputProblems(rows)).toEqual({ duplicates: ['a'], invalid: ['b.c'] });
    expect(namedRows(rows).map((r) => r.name)).toEqual(['a', 'a']);
    expect(RUN_INPUT_NAME.test('run-id_2')).toBe(true);
    expect(RUN_INPUT_NAME.test('2x')).toBe(false);
  });
});

describe('branches', () => {
  it('knows the branches of If and Switch only', () => {
    expect(branchesOf('core.if', {})).toEqual(['true', 'false']);
    expect(
      branchesOf('core.switch', {
        cases: [{ branch: 'paid' }, { branch: 'free' }, { branch: 'paid' }, { branch: '' }],
      }),
    ).toEqual(['paid', 'free', '', 'default']);
    expect(branchesOf('core.switch', { cases: [], defaultBranch: 'other' })).toEqual(['other']);
    // The same rule as the server lint: any string is a branch name.
    expect(branchesOf('core.switch', { cases: [], defaultBranch: '' })).toEqual(['']);
    expect(branchesOf('core.filter', {})).toBeUndefined();
  });

  it('suggests the first branch no connection follows yet', () => {
    expect(nextBranch('core.if', {}, [])).toBe('true');
    expect(nextBranch('core.if', {}, [{ source: 'a', target: 'b', data: { branch: 'true' } }])).toBe('false');
    expect(
      nextBranch('core.if', {}, [
        { source: 'a', target: 'b', data: { branch: 'true' } },
        { source: 'a', target: 'c', data: { branch: 'false' } },
      ]),
    ).toBe('true');
    expect(nextBranch('core.filter', {}, [])).toBeUndefined();
  });
});
