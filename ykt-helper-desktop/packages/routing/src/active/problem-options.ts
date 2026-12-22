interface ParsedOptions {
  options: string[];
  optionMappingIssue?: string;
}

// Downstream display, AI prompts and answer submission all use array index as
// the option letter. Canonicalize explicit server keys before discarding them.
export function parseProblemOptions(value: unknown): ParsedOptions {
  if (value === null || value === undefined) return { options: [] };
  const entries: { key: unknown; text: string }[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const option = asRecord(item);
      entries.push({
        key: option?.key,
        text: text(
          option ? (option.content ?? option.text ?? option.value) : item,
        ),
      });
    }
  } else {
    const mapping = asRecord(value);
    if (!mapping) return invalid();
    for (const [key, item] of Object.entries(mapping)) {
      const option = asRecord(item);
      if (option?.key !== undefined && letter(option.key) !== letter(key))
        return invalid();
      entries.push({
        key,
        text: text(
          option ? (option.content ?? option.text ?? option.value) : item,
        ),
      });
    }
  }
  if (!entries.some((entry) => entry.key !== undefined)) {
    return { options: entries.map((entry) => entry.text) };
  }
  const keyed = entries.map((entry) => ({
    ...entry,
    letter: letter(entry.key),
  }));
  if (keyed.some((entry) => entry.letter === null)) return invalid();
  keyed.sort((a, b) => a.letter!.localeCompare(b.letter!));
  if (
    keyed.some(
      (entry, index) => entry.letter !== String.fromCharCode(65 + index),
    )
  )
    return invalid();
  return { options: keyed.map((entry) => entry.text) };
}

function invalid(): ParsedOptions {
  return {
    options: [],
    optionMappingIssue:
      '选项标识缺失、重复或不连续，无法确认字母对应关系。请在官方页面核对并作答。',
  };
}

function letter(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return /^[A-Z]$/.test(normalized) ? normalized : null;
}

function text(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number'
      ? String(value)
      : '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
