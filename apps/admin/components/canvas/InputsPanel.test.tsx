// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import type { BindingSource } from '@/lib/canvas/bindings';
import type { CanvasIssue, JsonSchema } from '@/lib/canvas/types';
import { InputsPanel } from './InputsPanel';

afterEach(cleanup);

const SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'The CSV text' },
    limit: { type: 'number' },
    header: { type: 'boolean' },
    options: { type: 'object' },
  },
  required: ['text'],
};

const SOURCES: BindingSource[] = [
  { ref: 'nodes.download.output.body', label: 'body', group: 'Download', optional: false },
  { ref: 'nodes.download.output.contentType', label: 'contentType', group: 'Download', optional: true },
  { ref: 'run.input.url', label: 'url', group: 'Run input', optional: true },
];

function Harness({
  initial,
  spy,
  schema = SCHEMA,
  issues = [],
  sources = SOURCES,
}: {
  initial?: unknown;
  spy: (v: unknown) => void;
  schema?: JsonSchema;
  issues?: CanvasIssue[];
  sources?: BindingSource[];
}) {
  const [value, setValue] = useState<unknown>(initial ?? {});
  return (
    <InputsPanel
      idBase="n1"
      schema={schema}
      input={value}
      sources={sources}
      issues={issues}
      onChange={(next) => {
        spy(next);
        setValue(next);
      }}
    />
  );
}

const last = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.at(-1)?.[0];
const source = (label: string) => screen.getByLabelText(`${label} source`) as HTMLSelectElement;
const pick = (label: string, value: string) => fireEvent.change(source(label), { target: { value } });

describe('InputsPanel', () => {
  it('shows a row per input property with required markers and descriptions', () => {
    render(<Harness spy={vi.fn()} />);
    expect(screen.getByText('(required)')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('The CSV text')).toBeTruthy();
    expect(source('Text').value).toBe('unbound');
  });

  it('lists the sources grouped, marks optional ones, and writes the chosen $ref', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const groups = [...source('Text').querySelectorAll('optgroup')].map((g) => g.label);
    expect(groups).toEqual(['Download', 'Run input']);
    expect(
      within(source('Text')).getByRole('option', { name: 'Download: contentType (may be missing)' }),
    ).toBeTruthy();
    pick('Text', 'ref:nodes.download.output.body');
    expect(last(spy)).toEqual({ text: { $ref: 'nodes.download.output.body' } });
    expect(screen.getByText('nodes.download.output.body', { selector: 'code' })).toBeTruthy();
  });

  it('says where each source comes from in the option text itself, so a closed select shows it too', () => {
    render(<Harness spy={vi.fn()} initial={{ text: { $ref: 'run.input.url' } }} />);
    const select = source('Text');
    expect(select.selectedOptions[0]?.textContent).toBe('Run input: url (may be missing)');
    expect(within(select).getByRole('option', { name: 'Download: body' })).toBeTruthy();
  });

  it('keeps the inside of an artifact out of the list until asked for', () => {
    const detail = (n: string): BindingSource => ({
      ref: `nodes.download.output.artifact.${n}`,
      label: `artifact.${n}`,
      group: 'Download',
      optional: true,
      detail: true,
    });
    const many = [
      ...SOURCES,
      { ref: 'nodes.download.output.artifact', label: 'artifact', group: 'Download', optional: false },
      detail('key'),
      detail('sizeBytes'),
      detail('mimeType'),
    ];
    const spy = vi.fn();
    render(<Harness spy={spy} sources={many} />);
    const names = () =>
      within(source('Text'))
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(names()).toContain('Download: artifact');
    expect(names().some((n) => n?.includes('artifact.key'))).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Show 3 artifact details' })[0]!);
    expect(names()).toContain('Download: artifact.key (may be missing)');
    expect(screen.getByRole('button', { name: 'Hide artifact details' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Hide artifact details' })[0]!);
    expect(names().some((n) => n?.includes('artifact.key'))).toBe(false);
  });

  it('keeps a chosen artifact detail visible even while the others are collapsed', () => {
    const chosen: BindingSource = {
      ref: 'nodes.download.output.artifact.key',
      label: 'artifact.key',
      group: 'Download',
      optional: true,
      detail: true,
    };
    render(
      <Harness
        spy={vi.fn()}
        sources={[...SOURCES, chosen]}
        initial={{ text: { $ref: 'nodes.download.output.artifact.key' } }}
      />,
    );
    expect(source('Text').selectedOptions[0]?.textContent).toBe('Download: artifact.key (may be missing)');
  });

  it('writes and clears a typed string, and goes back to not set', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    pick('Text', 'literal');
    expect(last(spy)).toEqual({});
    fireEvent.change(screen.getByLabelText('Text value'), { target: { value: 'a,b' } });
    expect(last(spy)).toEqual({ text: 'a,b' });
    fireEvent.change(screen.getByLabelText('Text value'), { target: { value: '' } });
    expect(last(spy)).toEqual({});
    expect(screen.getByLabelText('Text value')).toBeTruthy(); // still the typed-value control
    pick('Text', 'unbound');
    expect(screen.queryByLabelText('Text value')).toBeNull();
  });

  it('commits a number only when it is one and flags the rest', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    pick('Limit', 'literal');
    fireEvent.change(screen.getByLabelText('Limit value'), { target: { value: '12.5' } });
    expect(last(spy)).toEqual({ limit: 12.5 });
    fireEvent.change(screen.getByLabelText('Limit value'), { target: { value: '12x' } });
    expect(screen.getByRole('alert').textContent).toBe('Enter a number.');
    expect(last(spy)).toEqual({ limit: 12.5 }); // the bad text was not committed
    fireEvent.change(screen.getByLabelText('Limit value'), { target: { value: '' } });
    expect(last(spy)).toEqual({});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('writes a yes/no value', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    pick('Header', 'literal');
    expect(last(spy)).toEqual({ header: true });
    fireEvent.change(screen.getByLabelText('Header value'), { target: { value: 'no' } });
    expect(last(spy)).toEqual({ header: false });
  });

  it('commits JSON values and refuses invalid JSON', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    pick('Options', 'literal');
    fireEvent.change(screen.getByLabelText('Options value (JSON)'), { target: { value: '{"a":1}' } });
    expect(last(spy)).toEqual({ options: { a: 1 } });
    fireEvent.change(screen.getByLabelText('Options value (JSON)'), { target: { value: '{"a":' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Not valid JSON/);
    expect(last(spy)).toEqual({ options: { a: 1 } });
  });

  it('writes a custom reference, trimming it, and clears it when emptied', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    pick('Text', 'custom');
    fireEvent.change(screen.getByLabelText('Text reference'), { target: { value: ' item.body ' } });
    expect(last(spy)).toEqual({ text: { $ref: 'item.body' } });
    fireEvent.change(screen.getByLabelText('Text reference'), { target: { value: '' } });
    expect(last(spy)).toEqual({});
    expect(screen.getByLabelText('Text reference')).toBeTruthy(); // not lost while erasing
  });

  it('shows an existing reference as its source, and a reference that is no source as custom', () => {
    render(
      <Harness
        spy={vi.fn()}
        initial={{ text: { $ref: 'run.input.url' }, limit: { $ref: 'nodes.gone.output.n' } }}
      />,
    );
    expect(source('Text').value).toBe('ref:run.input.url');
    expect(source('Limit').value).toBe('custom');
    expect((screen.getByLabelText('Limit reference') as HTMLInputElement).value).toBe('nodes.gone.output.n');
  });

  it('edits the default of a reference and keeps it when the source changes', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} initial={{ text: { $ref: 'run.input.url' } }} />);
    fireEvent.change(screen.getByLabelText('Default if missing (JSON)'), {
      target: { value: '"https://example.com"' },
    });
    expect(last(spy)).toEqual({ text: { $ref: 'run.input.url', default: 'https://example.com' } });
    fireEvent.change(screen.getByLabelText('Default if missing (JSON)'), { target: { value: '"x' } });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(last(spy)).toEqual({ text: { $ref: 'run.input.url', default: 'https://example.com' } });
    fireEvent.change(screen.getByLabelText('Default if missing (JSON)'), {
      target: { value: '"https://example.com"' },
    });
    pick('Text', 'ref:nodes.download.output.body');
    expect(last(spy)).toEqual({
      text: { $ref: 'nodes.download.output.body', default: 'https://example.com' },
    });
    fireEvent.change(screen.getByLabelText('Default if missing (JSON)'), { target: { value: '' } });
    expect(last(spy)).toEqual({ text: { $ref: 'nodes.download.output.body' } });
  });

  it('keeps keys of the template that are not inputs of the step', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} initial={{ extra: 1, text: 'a' }} />);
    pick('Text', 'unbound');
    expect(last(spy)).toEqual({ extra: 1 });
  });

  it('says so when the whole input is one reference, and shows no rows', () => {
    render(<Harness spy={vi.fn()} initial={{ $ref: 'nodes.download.output' }} />);
    expect(screen.getByText(/whole input is bound to/).textContent).toContain('nodes.download.output');
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('says when a step takes no input', () => {
    render(<Harness spy={vi.fn()} schema={{ type: 'object', properties: {} }} />);
    expect(screen.getByText('This step takes no input.')).toBeTruthy();
  });

  it('explains alternatives', () => {
    render(
      <Harness
        spy={vi.fn()}
        schema={{
          anyOf: [
            { type: 'object', properties: { records: { type: 'array' } }, required: ['records'] },
            { type: 'object', properties: { items: { type: 'array' } }, required: ['items'] },
          ],
        }}
      />,
    );
    expect(screen.getByText('Bind one of these: records or items.')).toBeTruthy();
  });

  it('edits the template as raw JSON', () => {
    const spy = vi.fn();
    render(<Harness spy={spy} initial={{ text: 'a' }} />);
    fireEvent.change(screen.getByLabelText('Input (JSON)'), {
      target: { value: '{"text":{"$ref":"run.input.url"},"limit":3}' },
    });
    expect(last(spy)).toEqual({ text: { $ref: 'run.input.url' }, limit: 3 });
    expect(source('Text').value).toBe('ref:run.input.url');
  });

  it('shows the server messages under the right row, and others above the rows', () => {
    const issues: CanvasIssue[] = [
      {
        nodeId: 'n1',
        path: 'nodes.0.input.text',
        message: 'Required input "text" is not bound',
        level: 'error',
        code: 'missing_input',
      },
      {
        nodeId: 'n1',
        path: 'nodes.0.input.limit',
        message: 'Reference may be missing',
        level: 'warn',
        code: 'optional_output_path',
      },
      {
        nodeId: 'n1',
        path: 'nodes.0.input',
        message: 'Input is wrong',
        level: 'error',
        code: 'invalid_input',
      },
    ];
    render(<Harness spy={vi.fn()} issues={issues} />);
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Required input "text" is not bound')).toBeTruthy();
    expect(within(rows[1]!).getByText('Reference may be missing')).toBeTruthy();
    expect(source('Text').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Input is wrong')).toBeTruthy();
    expect(rows.some((r) => within(r).queryByText('Input is wrong'))).toBe(false);
  });

  it('uses a different issue prefix for a nested input', () => {
    const issues: CanvasIssue[] = [
      {
        nodeId: 'n1',
        path: 'nodes.0.config.body.input.text',
        message: 'Body text is not bound',
        level: 'error',
        code: 'x',
      },
    ];
    render(
      <InputsPanel
        idBase="b"
        schema={SCHEMA}
        input={{}}
        onChange={() => {}}
        sources={[]}
        issues={issues}
        issuePrefix="config.body.input"
      />,
    );
    expect(within(screen.getAllByRole('listitem')[0]!).getByText('Body text is not bound')).toBeTruthy();
  });
});
