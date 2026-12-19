import { describe, expect, it } from 'vitest';
import { parseOcrQuestion } from './ocr-question.js';

describe('OCR question letter mapping', () => {
  it('parses synthetic OCR with bare labels, ideographic spaces and a bold wrapper', () => {
    const result = parseOcrQuestion(
      '&#x20; **单选题　1分  当 x=1/2 时，以下哪个等式成立？  A　两倍的 x 等于 1。  B　两倍的 x 等于 3。** &#x20;',
    );
    expect(result).toEqual({
      prompt:
        '单选题　1分  当 x=1/2 时，以下哪个等式成立？',
      options: [
        { key: 'A', text: '两倍的 x 等于 1。' },
        { key: 'B', text: '两倍的 x 等于 3。' },
      ],
    });
  });
  it.each([
    '题干\nA 第一项\nB 第二项',
    '题干 A 第一项 B 第二项',
    '题干\nＡ　第一项\nＢ　第二项',
    '题干\n**A** 第一项\n**B** 第二项',
    '题干 A  第一项 B  第二项',
    '题干 A\t第一项 B\t第二项',
    '题干 A&nbsp;第一项 B&nbsp;第二项',
  ])(
    'supports whitespace-delimited labels without inventing order: %s',
    (raw) => {
      expect(parseOcrQuestion(raw).options).toEqual([
        { key: 'A', text: '第一项' },
        { key: 'B', text: '第二项' },
      ]);
    },
  );
  it('does not read uppercase algebra variables as option labels', () => {
    expect(parseOcrQuestion('计算 A x + B y')).toMatchObject({
      options: [],
      optionMappingIssue: expect.any(String),
    });
  });
  it.each([
    '题干 A　第一项 A　重复项',
    '题干\nA 第一项\nC 第三项',
    '题干\nA 第一项 B 重复项\nB 重复项',
  ])('still rejects ambiguous bare labels: %s', (raw) => {
    expect(parseOcrQuestion(raw)).toMatchObject({
      options: [],
      optionMappingIssue: expect.any(String),
    });
  });
  it('keeps the letter with its text even when OCR reads columns in a different order', () => {
    expect(
      parseOcrQuestion('题干\nB. 第二项\nD. 第四项\nA. 第一项\nC. 第三项'),
    ).toEqual({
      prompt: '题干',
      options: [
        { key: 'A', text: '第一项' },
        { key: 'B', text: '第二项' },
        { key: 'C', text: '第三项' },
        { key: 'D', text: '第四项' },
      ],
    });
  });
  it('preserves multiline math and recognizes explicit full-width/markdown labels', () => {
    expect(parseOcrQuestion('题干\n**Ａ．** x² + y²\n下一行\nＢ、 β')).toEqual({
      prompt: '题干',
      options: [
        { key: 'A', text: 'x² + y²\n下一行' },
        { key: 'B', text: 'β' },
      ],
    });
  });
  it('handles explicit labels within a single OCR line', () => {
    expect(parseOcrQuestion('题干 A. 第一项 B. 第二项').options).toEqual([
      { key: 'A', text: '第一项' },
      { key: 'B', text: '第二项' },
    ]);
  });
  it('sorts mixed line-start and inline matcher results before selecting labels', () => {
    expect(
      parseOcrQuestion('题干 A 第一项\nB 第二项 C 第三项\nD 第四项', 4),
    ).toEqual({
      prompt: '题干',
      options: [
        { key: 'A', text: '第一项' },
        { key: 'B', text: '第二项' },
        { key: 'C', text: '第三项' },
        { key: 'D', text: '第四项' },
      ],
    });
  });
  it('deduplicates matcher hits on each visible option letter before ordering', () => {
    expect(
      parseOcrQuestion('题干\nA 第一项\nB 第二项\nC 第三项\nD 第四项', 4)
        .options,
    ).toEqual([
      { key: 'A', text: '第一项' },
      { key: 'B', text: '第二项' },
      { key: 'C', text: '第三项' },
      { key: 'D', text: '第四项' },
    ]);
  });
  it('flags duplicated labels in mixed OCR paragraphs instead of accepting the first A/B pair', () => {
    expect(parseOcrQuestion('题干\nA 第一项 B 重复项\nB 重复项')).toMatchObject(
      {
        options: [],
        optionMappingIssue: expect.any(String),
      },
    );
  });
  it.each([
    '题干\nA. one\nA. two',
    '题干\nA. one\nC. three',
    '没有可确认的字母',
    '题干\n1. one\n2. two',
    '题干\nA.\nB. two',
    '题干\nA. [无法辨认]\nB. two',
  ])('does not invent a mapping for %s', (text) => {
    expect(parseOcrQuestion(text)).toMatchObject({
      prompt: text,
      options: [],
      optionMappingIssue: expect.any(String),
    });
  });
});
