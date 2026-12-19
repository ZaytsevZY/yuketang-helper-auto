import { BrowserEnvironment } from '@ykt/contracts';
import { describe, expect, it } from 'vitest';
import { hostAdapterFor } from './host-adapter.js';

function parse(
  options: unknown,
  environment: BrowserEnvironment = BrowserEnvironment.Standard,
) {
  return hostAdapterFor(environment).parsePresentation(
    {
      data: {
        slides: [
          {
            id: 'slide',
            problem: {
              problemId: 'problem',
              problemType: 1,
              options,
            },
          },
        ],
      },
    },
    'lesson',
    'deck',
  ).slides[0]!.problem!;
}

describe('server option letter mapping', () => {
  it.each(Object.values(BrowserEnvironment))(
    'keeps explicit letters across shuffled responses on %s',
    (environment) => {
      const options = [
        { key: 'B', value: 'beta' },
        { key: 'C', value: 'gamma' },
        { key: 'A', value: 'alpha' },
      ];
      const original = structuredClone(options);
      expect(parse(options, environment).options).toEqual([
        'alpha',
        'beta',
        'gamma',
      ]);
      expect(options).toEqual(original);
      expect(
        parse([options[2], options[0], options[1]], environment).options,
      ).toEqual(['alpha', 'beta', 'gamma']);
    },
  );

  it('accepts keyed maps and normalized letter keys', () => {
    expect(parse({ B: 'beta', A: 'alpha' }).options).toEqual(['alpha', 'beta']);
    expect(
      parse([
        { key: ' b ', content: 'beta' },
        { key: 'a', text: 'alpha' },
      ]).options,
    ).toEqual(['alpha', 'beta']);
  });

  it('preserves positions, empty content and duplicate content in unkeyed arrays', () => {
    expect(parse(['beta', '', 'alpha', 'alpha']).options).toEqual([
      'beta',
      '',
      'alpha',
      'alpha',
    ]);
    expect(
      parse([{ value: 'beta' }, { content: '' }, { text: 'alpha' }]).options,
    ).toEqual(['beta', '', 'alpha']);
  });

  it.each([
    [
      [
        { key: 'A', value: 'one' },
        { key: 'A', value: 'two' },
      ],
    ],
    [
      [
        { key: 'A', value: 'one' },
        { key: 'C', value: 'three' },
      ],
    ],
    [[{ key: 'A', value: 'one' }, { value: 'two' }]],
    [
      [
        { key: 0, value: 'one' },
        { key: 1, value: 'two' },
      ],
    ],
    [{ A: { key: 'B', value: 'conflict' } }],
  ])(
    'rejects ambiguous mapping without shifting later letters: %j',
    (options) => {
      expect(parse(options)).toMatchObject({
        options: [],
        optionMappingIssue: expect.any(String),
      });
    },
  );
});
