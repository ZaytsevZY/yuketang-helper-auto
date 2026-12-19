export interface OcrQuestion {
  prompt: string;
  options: { key: string; text: string }[];
  optionMappingIssue?: string;
}

// Explicit labels establish mappings; array position never invents a letter.
export function parseOcrQuestion(
  raw: string,
  expectedOptionCount?: number,
): OcrQuestion {
  const text = unwrapBold(
    raw
      .replace(/\r\n?/g, '\n')
      .replace(/&(?:nbsp|#(?:0*32|0*160)|#x(?:0*20|0*a0));/gi, ' ')
      .trim(),
  );
  const linePattern =
    /^[ \t\u00a0\u3000]*(?:[-*][ \t]+)?(?:\*\*)?([A-Za-zＡ-Ｚａ-ｚ])(?:[ \t\u00a0\u3000]*[.．、:：)）](?:\*\*)?[ \t\u00a0\u3000]*|(?:\*\*)?[ \t\u00a0\u3000]+)(?=\S)/gm;
  // Bare inline letters need a clear separator (wide space/tab/multiple
  // spaces), or Chinese option text. Do not split formulas like "A x + B y".
  const inlinePattern =
    /(?:^|[ \t\u00a0\u3000\n]+)(?:\*\*)?([A-ZＡ-Ｚ])(?:[ \t\u00a0\u3000]*[.．、:：)）](?:\*\*)?[ \t\u00a0\u3000]*|(?:\*\*)?(?:[\t\u00a0\u3000]+| {2,}| +(?=[\u3400-\u9fff])))(?=\S)/g;
  const lineMatches = [...text.matchAll(linePattern)];
  const inlineMatches = [...text.matchAll(inlinePattern)];
  const byLabelPosition = new Map<number, RegExpMatchArray>();
  for (const match of [...lineMatches, ...inlineMatches]) {
    const labelPosition = match.index! + match[0].indexOf(match[1]!);
    // Both expressions can match one visible label while consuming different whitespace.
    if (!byLabelPosition.has(labelPosition))
      byLabelPosition.set(labelPosition, match);
  }
  const allMatches = [...byLabelPosition.values()].sort(
    (left, right) =>
      left.index! +
      left[0].indexOf(left[1]!) -
      right.index! -
      right[0].indexOf(right[1]!),
  );
  const keys = allMatches.map((match) =>
    match[1]!.normalize('NFKC').toUpperCase(),
  );
  if (new Set(keys).size !== keys.length) {
    return {
      prompt: text,
      options: [],
      optionMappingIssue:
        'OCR 中存在重复的选项字母，请核对官方课件；不会猜测对应关系。',
    };
  }
  const matches = chooseOptionMatches(allMatches, expectedOptionCount);
  if (!validLabels(matches))
    return {
      prompt: text,
      options: [],
      optionMappingIssue:
        'OCR 未能确认完整且唯一的选项字母，请核对官方课件；不会按识别顺序自动重编号。',
    };
  const options = matches.map((match, index) => ({
    key: match[1]!.normalize('NFKC').toUpperCase(),
    text: unwrapBold(
      text
        .slice(
          match.index! + match[0].length,
          matches[index + 1]?.index ?? text.length,
        )
        .trim(),
    ),
  }));
  if (
    options.some((option) => !option.text || /\[无法辨认\]/.test(option.text))
  ) {
    return {
      prompt: text,
      options: [],
      optionMappingIssue: 'OCR 选项内容为空或无法辨认，请核对官方课件。',
    };
  }
  options.sort((a, b) => a.key.localeCompare(b.key));
  return { prompt: text.slice(0, matches[0]!.index).trim(), options };
}

function chooseOptionMatches(
  all: RegExpMatchArray[],
  expected?: number,
): RegExpMatchArray[] {
  const counts =
    expected && expected >= 2 && expected <= 26
      ? [expected]
      : Array.from(
          { length: Math.min(26, all.length) - 1 },
          (_, index) => Math.min(26, all.length) - index,
        );
  for (const count of counts) {
    const wanted = Array.from({ length: count }, (_, index) =>
      String.fromCharCode(65 + index),
    );
    const candidates: RegExpMatchArray[][] = [];
    for (let start = 0; start + count <= all.length; start++) {
      const window = all.slice(start, start + count);
      const keys = window
        .map((item) => item[1]!.normalize('NFKC').toUpperCase())
        .sort();
      if (keys.every((key, index) => key === wanted[index]))
        candidates.push(window);
    }
    if (candidates.length)
      return candidates.sort(
        (a, b) => (b.at(-1)?.index ?? 0) - (a.at(-1)?.index ?? 0),
      )[0]!;
  }
  return [];
}

function unwrapBold(text: string): string {
  return text.replace(/^\*\*([\s\S]*)\*\*$/, '$1').trim();
}

function validLabels(matches: RegExpMatchArray[]): boolean {
  if (matches.length < 2 || matches.length > 26) return false;
  const keys = matches
    .map((match) => match[1]!.normalize('NFKC').toUpperCase())
    .sort();
  return keys.every((key, index) => key === String.fromCharCode(65 + index));
}
