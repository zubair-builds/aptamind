import { describe, expect, it } from 'vitest';
import {
  bodyKindOf,
  casesFromValue,
  conditionsFromValue,
  acceptsJsonValue,
  defaultValue,
  duplicateTargets,
  kindOfValue,
  mappingToRows,
  opNeedsValue,
  parseValueText,
  rowsToMapping,
  switchBodyKind,
  valueKindsFor,
  withOp,
} from './editors';

describe('mapping rows', () => {
  it('round-trips plain and object specs', () => {
    const mapping = {
      name: 'Name',
      url: { path: 'Website', transforms: ['trim', 'lower'], default: 'n/a' },
    };
    const rows = mappingToRows(mapping);
    expect(rows).toEqual([
      { target: 'name', path: 'Name', transforms: [] },
      { target: 'url', path: 'Website', transforms: ['trim', 'lower'], default: 'n/a' },
    ]);
    expect(rowsToMapping(rows)).toEqual(mapping);
  });

  it('keeps a plain path as a string and uses the object form only when needed', () => {
    expect(rowsToMapping([{ target: 'a', path: 'A', transforms: [] }])).toEqual({ a: 'A' });
    expect(rowsToMapping([{ target: 'a', path: 'A', transforms: ['number'] }])).toEqual({
      a: { path: 'A', transforms: ['number'] },
    });
    expect(rowsToMapping([{ target: 'a', path: 'A', transforms: [], default: 0 }])).toEqual({
      a: { path: 'A', transforms: [], default: 0 },
    });
  });

  it('drops blank targets, ignores unknown transforms, flags duplicates', () => {
    expect(rowsToMapping([{ target: ' ', path: 'x', transforms: [] }])).toEqual({});
    expect(mappingToRows({ a: { path: 'A', transforms: ['bogus', 'trim'] } })[0]?.transforms).toEqual([
      'trim',
    ]);
    expect(mappingToRows(null)).toEqual([]);
    expect(
      duplicateTargets([
        { target: 'a', path: '1', transforms: [] },
        { target: 'a', path: '2', transforms: [] },
        { target: 'b', path: '3', transforms: [] },
      ]),
    ).toEqual(['a']);
  });
});

describe('conditions', () => {
  it('knows which operators take a value and of what kind', () => {
    for (const op of ['exists', 'not_exists', 'empty', 'not_empty'] as const)
      expect(opNeedsValue(op)).toBe(false);
    expect(valueKindsFor('in')).toEqual(['json']);
    expect(valueKindsFor('gt')).toEqual(['number']);
    expect(valueKindsFor('contains')).toEqual(['text']);
    expect(valueKindsFor('eq')).toEqual(['text', 'number', 'boolean', 'json']);
    expect(kindOfValue(null)).toBe('json');
    expect(defaultValue('eq', 'json')).toBeNull();
    expect(acceptsJsonValue('in', { a: 1 })).toBe(false);
    expect(acceptsJsonValue('nin', ['a'])).toBe(true);
    expect(acceptsJsonValue('eq', null)).toBe(true);
    expect(kindOfValue(true)).toBe('boolean');
    expect(kindOfValue(3)).toBe('number');
    expect(kindOfValue(['a'])).toBe('json');
    expect(kindOfValue('x')).toBe('text');
  });

  it('parses typed value text, undefined when not valid for the kind', () => {
    expect(parseValueText('text', '5')).toBe('5');
    expect(parseValueText('number', '5.5')).toBe(5.5);
    expect(parseValueText('number', 'x')).toBeUndefined();
    expect(parseValueText('number', '')).toBeUndefined();
    expect(parseValueText('boolean', 'true')).toBe(true);
    expect(parseValueText('boolean', 'false')).toBe(false);
    expect(parseValueText('json', '["a"]')).toEqual(['a']);
    expect(parseValueText('json', '[')).toBeUndefined();
    expect(defaultValue('exists')).toBeUndefined();
    expect(defaultValue('in')).toEqual([]);
    expect(defaultValue('gt')).toBe(0);
  });

  it('resets or drops the value when the operator changes kind', () => {
    expect(withOp({ path: 'a', op: 'eq', value: 'x' }, 'exists')).toEqual({ path: 'a', op: 'exists' });
    expect(withOp({ path: 'a', op: 'eq', value: 'x' }, 'gt')).toEqual({ path: 'a', op: 'gt', value: 0 });
    expect(withOp({ path: 'a', op: 'eq', value: 'x' }, 'neq')).toEqual({ path: 'a', op: 'neq', value: 'x' });
    expect(withOp({ path: 'a', op: 'exists' }, 'in')).toEqual({ path: 'a', op: 'in', value: [] });
  });

  it('reads conditions and switch cases defensively', () => {
    expect(conditionsFromValue([{ path: 'a', op: 'bogus' }, 'x', { path: 1, op: 'gt', value: 2 }])).toEqual([
      { path: 'a', op: 'eq' },
      { path: '', op: 'gt', value: 2 },
    ]);
    expect(
      casesFromValue([{ branch: 'big', conditions: [{ path: 'n', op: 'gt', value: 10 }] }, null]),
    ).toEqual([{ branch: 'big', conditions: [{ path: 'n', op: 'gt', value: 10 }] }]);
    expect(conditionsFromValue(undefined)).toEqual([]);
  });
});

describe('for_each body', () => {
  it('detects and switches the body kind keeping the input', () => {
    expect(bodyKindOf({ capability: { type: 'x', version: 1 } })).toBe('capability');
    expect(bodyKindOf({ workflow: { key: 'canvas.a' } })).toBe('workflow');
    expect(bodyKindOf(undefined)).toBe('capability');
    const wf = switchBodyKind(
      { capability: { type: 'x', version: 1 }, config: { a: 1 }, input: { $ref: 'item' } },
      'workflow',
    );
    expect(wf).toEqual({ workflow: { key: '' }, input: { $ref: 'item' } });
    expect(
      switchBodyKind(
        {
          capability: { type: 'core.parse_json', version: 1 },
          config: {},
          retry: { attempts: 2 },
          timeoutMs: 5,
        },
        'workflow',
      ),
    ).toEqual({ workflow: { key: '' }, retry: { attempts: 2 }, timeoutMs: 5 });
    const cap = switchBodyKind(wf, 'capability');
    expect(cap).toMatchObject({
      capability: { type: 'core.http_request', version: 1 },
      input: { $ref: 'item' },
    });
    expect(cap).not.toHaveProperty('workflow');
  });
});
