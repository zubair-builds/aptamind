import { describe, expect, it } from 'vitest';
import {
  emptyConfig,
  fieldsFor,
  jsonText,
  labelFor,
  needsRawConfig,
  normalizeValue,
  parseJsonText,
  setConfigField,
} from './form-schema';
import type { JsonSchema } from './types';

// Shapes as served by GET /api/canvas/capabilities (zod io: input).
const httpConfig: JsonSchema = {
  type: 'object',
  properties: {
    method: { type: 'string', enum: ['GET', 'HEAD'], default: 'GET' },
    timeoutMs: { type: 'integer', exclusiveMinimum: 0, maximum: 600000 },
    storeArtifact: { type: 'boolean', default: true },
    acceptStatus: { type: 'array', items: { type: 'integer' }, default: [] },
    scope: {
      type: 'object',
      properties: {
        allowedHosts: { type: 'array', items: { type: 'string' }, minItems: 1 },
        allowSubdomains: { type: 'boolean', default: true },
      },
      required: ['allowedHosts'],
    },
    mimeTypeOverride: { type: 'string' },
  },
};

describe('labelFor', () => {
  it('sentence-cases camelCase and snake_case names', () => {
    expect(labelFor('inlineTextMaxBytes')).toBe('Inline text max bytes');
    expect(labelFor('keep_unmapped')).toBe('Keep unmapped');
  });
});

describe('fieldsFor', () => {
  it('maps http_request config to typed fields, one level of nesting, json fallback otherwise', () => {
    const fields = fieldsFor(httpConfig);
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
    expect(byName.method).toMatchObject({ kind: 'enum', options: ['GET', 'HEAD'], default: 'GET' });
    expect(byName.timeoutMs).toMatchObject({ kind: 'integer', max: 600000 });
    expect(byName.storeArtifact?.kind).toBe('boolean');
    expect(byName.acceptStatus?.kind).toBe('json'); // array of integers
    expect(byName.mimeTypeOverride?.kind).toBe('string');
    expect(byName.scope?.kind).toBe('object');
    expect(byName.scope?.fields?.map((f) => [f.name, f.kind, f.required])).toEqual([
      ['allowedHosts', 'string-list', true],
      ['allowSubdomains', 'boolean', false],
    ]);
  });

  it('falls back to raw JSON for unions, records, arrays of objects and {}', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        union: { anyOf: [{ type: 'string' }, { type: 'object' }] },
        record: {
          type: 'object',
          propertyNames: { type: 'string' },
          additionalProperties: { type: 'string' },
        },
        list: { type: 'array', items: { type: 'object' } },
        any: {},
      },
      required: ['union'],
    };
    expect(fieldsFor(schema).map((f) => f.kind)).toEqual(['json', 'json', 'json', 'json']);
  });

  it('is empty for a schema without properties, so the whole config is raw JSON', () => {
    expect(fieldsFor(undefined)).toEqual([]);
    expect(needsRawConfig({ type: 'object' })).toBe(true);
    expect(needsRawConfig(httpConfig)).toBe(false);
  });
});

describe('values', () => {
  const fields = Object.fromEntries(fieldsFor(httpConfig).map((f) => [f.name, f]));

  it('normalizes numbers and empty optional strings away', () => {
    expect(normalizeValue(fields.timeoutMs!, '5000')).toBe(5000);
    expect(normalizeValue(fields.timeoutMs!, '')).toBeUndefined();
    expect(normalizeValue(fields.timeoutMs!, 'abc')).toBeUndefined();
    expect(normalizeValue(fields.mimeTypeOverride!, '')).toBeUndefined();
  });

  it('setConfigField sets, removes and keeps unknown keys', () => {
    const cfg = { legacy: 1, mimeTypeOverride: 'text/csv' };
    expect(setConfigField(cfg, fields.mimeTypeOverride!, '')).toEqual({ legacy: 1 });
    expect(setConfigField(cfg, fields.timeoutMs!, 100)).toEqual({
      legacy: 1,
      mimeTypeOverride: 'text/csv',
      timeoutMs: 100,
    });
    expect(setConfigField({}, fields.scope!, { allowedHosts: ['a.com'] })).toEqual({
      scope: { allowedHosts: ['a.com'] },
    });
    expect(setConfigField({ scope: { allowedHosts: ['a.com'] } }, fields.scope!, {})).toEqual({});
  });

  it('emptyConfig fills required fields only', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { type: 'array', items: { type: 'string' } },
        c: { type: 'string' },
      },
      required: ['a', 'b'],
    };
    expect(emptyConfig(schema)).toEqual({ a: '', b: [] });
  });

  it('parses and prints raw JSON', () => {
    expect(parseJsonText('')).toEqual({ ok: true, value: undefined });
    expect(parseJsonText('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonText('{')).toMatchObject({ ok: false });
    expect(jsonText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(jsonText(undefined)).toBe('');
  });
});
