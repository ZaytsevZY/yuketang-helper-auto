import { describe, expect, it } from 'vitest';
import { BrowserLessonCollector } from './browser-lesson-collector.js';
import { confirmsRetry } from './submission-receipt.js';

describe('retry receipts', () => {
  it('requires explicit success for every exact problem ID', () => {
    for (const response of [
      null,
      {},
      { code: 0 },
      { code: 1, data: { success: ['13'] } },
      { code: 0, data: { success: [] } },
      { code: 0, data: { success: '13' } },
      { code: 0, data: { success: ['other'] } },
      { code: 0, data: { success: [Number.MAX_SAFE_INTEGER + 1] } },
    ]) {
      expect(confirmsRetry(response, ['13'])).toBe(false);
    }
    expect(confirmsRetry({ code: 0, data: { success: [13] } }, ['13'])).toBe(
      true,
    );
    expect(
      confirmsRetry({ code: 0, data: { success: ['9007199254740993'] } }, [
        '9007199254740993',
      ]),
    ).toBe(true);
    expect(
      confirmsRetry({ code: 0, data: { success: ['13'] } }, ['13', '14']),
    ).toBe(false);
  });

  it('does not let browser observation mark an unconfirmed retry as answered', async () => {
    const collector = new BrowserLessonCollector();
    const observations: unknown[] = [];
    collector.watchLesson('standard', 'lesson', 'deck', (event) => {
      observations.push(event);
    });
    await collector.observeHttp({
      url: 'https://www.yuketang.cn/api/v3/lesson/presentation/fetch?presentation_id=deck',
      statusCode: 200,
      body: JSON.stringify({
        data: {
          id: 'deck',
          slides: [
            {
              id: 'slide',
              problem: { problemId: '13', problemType: 1, options: ['A'] },
            },
          ],
        },
      }),
    });
    observations.length = 0;
    const input = {
      url: 'https://www.yuketang.cn/api/v3/lesson/problem/retry',
      method: 'POST',
      statusCode: 200,
      requestBody: JSON.stringify({
        problems: [{ problemId: '13', result: ['A'] }],
      }),
    };
    await collector.observeHttp({
      ...input,
      body: JSON.stringify({ code: 0, data: { success: [] } }),
    });
    expect(observations).toHaveLength(0);
    await collector.observeHttp({
      ...input,
      body: JSON.stringify({ code: 0, data: { success: ['13'] } }),
    });
    expect(observations).toContainEqual({
      type: 'message',
      message: { op: 'problemanswered', problemId: '13', answer: ['A'] },
    });
  });
});
