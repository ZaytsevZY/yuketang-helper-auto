import { BrowserEnvironment, type AiModelInfo } from '@ykt/contracts';
import { BrowserLessonCollector, YuketangActiveClient } from '@ykt/routing';
import { describe, expect, it, vi } from 'vitest';
import type {
  AiProviderPlugin,
  AiProviderCompletionRequest,
} from './llm/provider.js';
import { createBackendRuntime } from './runtime.js';

async function setup(
  failOcr = false,
  ocrText = '图中题目：哪个选项正确？\nA. 原图第一项\nB. 原图第二项',
  autoQuestionOcr = true,
  textOnlyProfile = false,
  split?: { prompt: string },
) {
  const calls: AiProviderCompletionRequest[] = [];
  const provider: AiProviderPlugin = {
    id: 'ocr-fixture',
    discoverModels: async () =>
      ['text-model', 'vision-model', 'ocr-model'].map(
        (id) =>
          ({
            id,
            name: id,
            ownedBy: 'test',
            created: null,
            inputModalities: id !== 'text-model' ? ['text', 'image'] : ['text'],
            outputModalities: ['text'],
            supportedParameters: [],
            contextWindow: null,
            outputLimit: null,
          }) as AiModelInfo,
      ),
    complete: async (request) => {
      calls.push(request);
      if (
        textOnlyProfile &&
        request.model === 'text-model' &&
        JSON.stringify(request.messages).includes('image_url')
      ) {
        throw new Error('Model only accepts text');
      }
      if (request.model === 'ocr-model') {
        if (failOcr) throw new Error('OCR endpoint unavailable');
        return ocrText;
      }
      return JSON.stringify({
        answer: ['B'],
        explanation: '测试说明',
        confidence: 0.8,
        failureReason: null,
      });
    },
  };
  const collector = new BrowserLessonCollector();
  const prepareOcrImage = vi.fn(async () => 'data:image/png;base64,aW1hZ2U=');
  const runtime = createBackendRuntime({
    aiProviders: [provider],
    prepareOcrImage,
    activeClient: new YuketangActiveClient({
      browserCollector: collector,
      credentials: {
        load: async () => ({
          cookieHeader: '',
          bearerToken: null,
          userId: 'user',
        }),
      },
      transport: {
        request: async () => ({
          status: 200,
          headers: {},
          body: {
            code: 0,
            data: {
              onLessonClassrooms: [
                { lessonId: 'lesson', presentationId: 'deck', status: 1 },
              ],
            },
          },
        }),
      },
    }),
  });
  await runtime.start();
  await runtime.facade.updateSettings({ autoQuestionOcr });
  const profiles = await runtime.facade.connectAiProfile({
    providerId: provider.id,
    baseUrl: 'https://fixture.example/v1',
    apiKey: 'test-key',
  });
  await runtime.facade.updateAiProfileSelection({
    id: profiles[0]!.id,
    model: 'text-model',
    visionModel: textOnlyProfile ? '' : 'vision-model',
    ocrModel: textOnlyProfile && !split ? '' : 'ocr-model',
    translationModel: 'text-model',
    temperature: null,
  });
  await runtime.facade.refreshLessons(BrowserEnvironment.Pro);
  await runtime.facade.connectLesson(BrowserEnvironment.Pro, 'lesson');
  await collector.observeHttp({
    url: 'https://pro.yuketang.cn/api/v3/lesson/presentation/fetch?presentation_id=deck',
    statusCode: 200,
    body: JSON.stringify({
      data: {
        id: 'deck',
        slides: [
          {
            id: 'slide',
            cover: 'https://private.example/slide.png?token=test',
            problem: {
              problemId: 'problem',
              problemType: 1,
              content: split?.prompt ?? '旧接口题干',
              options: [
                { key: 'B', value: '旧接口B' },
                { key: 'A', value: '旧接口A' },
              ],
            },
          },
          { id: 'non-question', cover: 'https://private.example/ordinary.png' },
        ],
      },
    }),
  });
  return { runtime, calls, prepareOcrImage };
}

it('rejects a problem resolved from the wrong classroom before generation', async () => {
  const { runtime, calls } = await setup(false, undefined, false);
  try {
    await expect(
      runtime.facade.generateAnswerProposal({
        lessonId: 'another',
        problemId: 'problem',
      }),
    ).rejects.toThrow('课堂');
    expect(calls).toHaveLength(0);
  } finally {
    await runtime.stop();
  }
});

describe('OCR classroom to AI prompt workflow', () => {
  it('does not start background recognition without opt-in', async () => {
    const { runtime, calls, prepareOcrImage } = await setup(
      false,
      undefined,
      false,
    );
    expect((await runtime.facade.getProblem('problem')).ocr).toBeUndefined();
    expect(prepareOcrImage).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    await runtime.stop();
  });
  it('accepts whitespace-only OCR labels through question display and answer validation', async () => {
    const { runtime } = await setup(
      false,
      '**单选题　1分 当 x=1/2 时，以下哪个等式成立？  A　两倍的 x 等于 1。  B　两倍的 x 等于 3。**',
    );
    await vi.waitFor(async () =>
      expect((await runtime.facade.getProblem('problem')).ocr?.status).toBe(
        'ready',
      ),
    );
    const view = await runtime.facade.getProblem('problem');
    expect(view.ocr?.optionMappingIssue).toBeUndefined();
    expect(view.ocr?.options).toEqual([
      { key: 'A', text: '两倍的 x 等于 1。' },
      { key: 'B', text: '两倍的 x 等于 3。' },
    ]);
    expect(
      await runtime.facade.validateAnswer({
        problemId: 'problem',
        answer: 'B',
      }),
    ).toMatchObject({ valid: true, normalizedAnswer: ['B'] });
    await runtime.stop();
  });
  it('reports uncertain OCR without rewriting manual answers', async () => {
    const { runtime } = await setup(false, '题干\nA. 第一项\nA. 冲突项');
    await vi.waitFor(async () =>
      expect((await runtime.facade.getProblem('problem')).ocr?.status).toBe(
        'ready',
      ),
    );
    const view = await runtime.facade.getProblem('problem');
    expect(view.ocr).toMatchObject({
      options: [],
      optionMappingIssue: expect.any(String),
    });
    expect(
      await runtime.facade.validateAnswer({
        problemId: 'problem',
        answer: 'A',
      }),
    ).toMatchObject({ valid: true });
    await runtime.stop();
  });
  it('automatically recognizes only question pages on entry and replaces the AI question/options without changing submission data', async () => {
    const { runtime, calls, prepareOcrImage } = await setup();
    await vi.waitFor(async () =>
      expect((await runtime.facade.getProblem('problem')).ocr?.status).toBe(
        'ready',
      ),
    );
    expect(calls.filter((call) => call.model === 'ocr-model')).toHaveLength(1);
    expect((await runtime.facade.getProblem('problem')).ocr).toMatchObject({
      prompt: '图中题目：哪个选项正确？',
      options: [
        { key: 'A', text: '原图第一项' },
        { key: 'B', text: '原图第二项' },
      ],
    });
    expect(prepareOcrImage).toHaveBeenCalledTimes(1);
    const proposal = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      sessionId: 'chat',
      customPrompt: '分析',
    });
    expect(proposal.contextSources).toContain('problem-ocr:problem');
    const prompt = JSON.stringify(
      calls.find((call) => call.model === 'vision-model')!.messages,
    );
    expect(prompt).toContain('图中题目');
    expect(prompt).toContain('A. 原图第一项');
    expect(prompt).not.toContain('旧接口题干');
    expect(prompt).not.toContain('旧接口B');
    expect(prompt).toContain('data:image/png;base64,aW1hZ2U=');
    expect(proposal.contextSources).toContain('problem-slide:slide');
    expect(await runtime.facade.getProblem('problem')).toMatchObject({
      prompt: '旧接口题干',
      options: ['旧接口A', '旧接口B'],
      status: 'locked',
      result: null,
    });
    await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      sessionId: 'chat',
      customPrompt: '再解释一下',
    });
    expect(calls.filter((call) => call.model === 'ocr-model')).toHaveLength(1);
    expect(JSON.stringify(calls.at(-1)!.messages)).toContain('原图第二项');
    expect(calls.at(-1)!.model).toBe('vision-model');
    expect(JSON.stringify(calls.at(-1)!.messages)).toContain(
      'data:image/png;base64,aW1hZ2U=',
    );
    await runtime.stop();
  });

  it('falls back to canonical question text after OCR failure and leaves the lesson collector working', async () => {
    const { runtime, calls } = await setup(true);
    const proposal = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      customPrompt: '分析',
    });
    expect(proposal.status).toBe('ready');
    expect(JSON.stringify(calls.at(-1)!.messages)).toContain(
      'data:image/png;base64,aW1hZ2U=',
    );
    expect(
      JSON.stringify(
        calls.find((call) => call.model === 'vision-model')!.messages,
      ),
    ).toContain('旧接口题干');
    expect((await runtime.facade.getProblem('problem')).ocr?.status).toBe(
      'failed',
    );
    expect(await runtime.facade.listPresentations('lesson')).toHaveLength(1);
    await runtime.stop();
  });

  it('keeps the complete problem slide first even when six other images are selected', async () => {
    const { runtime, calls } = await setup();
    const proposal = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      imageUrls: Array.from(
        { length: 6 },
        (_, index) => `data:image/png;base64,ZXh0cmE${index}`,
      ),
    });
    expect(proposal.status).toBe('ready');
    const messages = calls.at(-1)!.messages as { content: unknown }[];
    const content = messages[1]!.content as {
      type: string;
      image_url?: { url: string };
    }[];
    const images = content.filter((part) => part.type === 'image_url');
    expect(images).toHaveLength(6);
    expect(images[0]!.image_url?.url).toBe('data:image/png;base64,aW1hZ2U=');
    expect(JSON.stringify(content)).toContain('A. 原图第一项');
    await runtime.stop();
  });

  it('does not duplicate the full slide and reports download failure without a text-only API request', async () => {
    const { runtime, calls, prepareOcrImage } = await setup();
    await vi.waitFor(async () =>
      expect((await runtime.facade.getProblem('problem')).ocr?.status).toBe(
        'ready',
      ),
    );
    await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      imageUrls: ['data:image/png;base64,aW1hZ2U='],
    });
    expect(
      JSON.stringify(calls.at(-1)!.messages).match(/image_url/g),
    ).toHaveLength(2);
    const before = calls.length;
    prepareOcrImage.mockRejectedValueOnce(
      new Error('课件图片读取失败：HTTP 403'),
    );
    const failed = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
    });
    expect(failed).toMatchObject({
      status: 'failed',
      failureReason: '课件图片读取失败：HTTP 403',
    });
    expect(calls).toHaveLength(before);
    expect(await runtime.facade.listPresentations('lesson')).toHaveLength(1);
    await runtime.stop();
  });
  it('uses the independent OCR model only on demand and keeps reasoning, follow-up and retry text-only', async () => {
    const { runtime, calls, prepareOcrImage } = await setup(
      false,
      undefined,
      false,
      true,
      { prompt: '题目内容' },
    );
    try {
      expect(prepareOcrImage).not.toHaveBeenCalled();
      const input = { problemId: 'problem', sessionId: 'split' };
      for (const extra of [
        {},
        { customPrompt: '再核对一遍' },
        { retry: true },
      ]) {
        const result = await runtime.facade.generateAnswerProposal({
          ...input,
          ...extra,
        });
        expect(result.status).toBe('ready');
        const messages = JSON.stringify(calls.at(-1)?.messages);
        expect(messages).toContain('图中题目');
        expect(messages).toContain('A. 原图第一项');
        expect(messages).toContain('B. 原图第二项');
        expect(messages).not.toContain('image_url');
      }
      expect(calls.map((c) => c.model)).toEqual([
        'ocr-model',
        'text-model',
        'text-model',
        'text-model',
      ]);
      expect(prepareOcrImage).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(calls[0]?.messages)).toContain('image_url');
    } finally {
      await runtime.stop();
    }
  });

  it.each(['题目内容', '有效题干'])(
    'handles independent OCR failure with %s',
    async (prompt) => {
      const { runtime, calls } = await setup(true, undefined, false, true, {
        prompt,
      });
      try {
        const result = await runtime.facade.generateAnswerProposal({
          problemId: 'problem',
        });
        if (prompt === '题目内容') {
          expect(result).toMatchObject({
            status: 'failed',
            failureReason: expect.stringContaining('OCR'),
          });
          expect(calls.map((c) => c.model)).toEqual(['ocr-model']);
        } else {
          expect(result).toMatchObject({
            status: 'ready',
            warnings: [expect.stringContaining('OCR')],
          });
          expect(JSON.stringify(calls.at(-1)?.messages)).toContain(prompt);
        }
      } finally {
        await runtime.stop();
      }
    },
  );

  it('does not pass explicitly supplied images to the independent text model', async () => {
    const { runtime, calls } = await setup(false, undefined, false, true, {
      prompt: '题目内容',
    });
    try {
      const result = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
        imageUrls: ['data:image/png;base64,aW1hZ2U='],
      });
      expect(result.status).toBe('ready');
      const followUp = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
        sessionId: result.sessionId,
        customPrompt: '继续说明',
      });
      expect(followUp.status).toBe('ready');
      expect(calls.map((c) => c.model)).toEqual([
        'ocr-model',
        'text-model',
        'text-model',
      ]);
      expect(JSON.stringify(calls.at(-1)?.messages)).toContain('原图第一项');
      expect(JSON.stringify(calls.at(-1)?.messages)).not.toContain('image_url');
    } finally {
      await runtime.stop();
    }
  });

  it('distinguishes a model without image support from missing credentials', async () => {
    const { runtime, calls } = await setup(false, undefined, true, true);
    try {
      await vi.waitFor(async () =>
        expect((await runtime.facade.getProblem('problem')).ocr).toMatchObject({
          status: 'unavailable',
          message: expect.stringContaining('支持图片'),
        }),
      );
      expect(calls).toHaveLength(0);
    } finally {
      await runtime.stop();
    }
  });

  it('answers complete text without downloading or sending images for a text-only profile', async () => {
    const { runtime, calls, prepareOcrImage } = await setup(
      false,
      undefined,
      false,
      true,
    );
    try {
      const result = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
      });
      expect(result).toMatchObject({
        status: 'ready',
        model: 'text-model',
        contextSources: ['problem:problem'],
      });
      expect(prepareOcrImage).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1);
      expect(JSON.stringify(calls[0]?.messages)).toContain('旧接口题干');
    } finally {
      await runtime.stop();
    }
  });

  it('keeps image capability metadata for a single multimodal model', async () => {
    const { runtime, calls } = await setup(false, undefined, false);
    try {
      const [profile] = await runtime.facade.listAiProfiles();
      expect(
        profile?.models.find((model) => model.id === 'vision-model')
          ?.inputModalities,
      ).toContain('image');
      await runtime.facade.updateAiProfileSelection({
        id: profile!.id,
        model: 'vision-model',
        visionModel: '',
        ocrModel: 'ocr-model',
        translationModel: '',
        temperature: null,
      });
      const result = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
      });
      expect(result.contextSources).toContain('problem-slide:slide');
      expect(JSON.stringify(calls.at(-1)?.messages)).toContain('image_url');
    } finally {
      await runtime.stop();
    }
  });
});

it.each(['题目内容', '有效题干'])(
  'automatic generation respects disabled OCR with %s',
  async (prompt) => {
    const { runtime, calls, prepareOcrImage } = await setup(
      false,
      undefined,
      false,
      true,
      { prompt },
    );
    try {
      const result = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
        automatic: true,
      });
      expect(prepareOcrImage).not.toHaveBeenCalled();
      expect(calls.map((c) => c.model)).toEqual(
        prompt === '题目内容' ? [] : ['text-model'],
      );
      expect(result.status).toBe(prompt === '题目内容' ? 'failed' : 'ready');
    } finally {
      await runtime.stop();
    }
  },
);
it.each(['题目内容', '有效题干'])(
  'rejects a placeholder-only OCR result with %s',
  async (prompt) => {
    const { runtime, calls } = await setup(
      false,
      '**[无法辨认]**',
      false,
      true,
      { prompt },
    );
    try {
      const result = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
      });
      expect(result.status).toBe(prompt === '题目内容' ? 'failed' : 'ready');
      if (prompt === '题目内容') expect(calls).toHaveLength(1);
      else {
        const sent = JSON.stringify(calls.at(-1)?.messages);
        expect(sent).toContain(prompt);
        expect(sent).toContain('旧接口A');
        expect(sent).not.toContain('[无法辨认]');
      }
    } finally {
      await runtime.stop();
    }
  },
);
it.each([true, false])(
  'retries failed image preparation on a manual request (retry=%s)',
  async (retry) => {
    const { runtime, calls, prepareOcrImage } = await setup(
      false,
      undefined,
      false,
      true,
      { prompt: '题目内容' },
    );
    try {
      prepareOcrImage.mockRejectedValueOnce(new Error('timeout'));
      const first = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
      });
      expect(first.status).toBe('failed');
      const second = await runtime.facade.generateAnswerProposal({
        problemId: 'problem',
        ...(retry ? { sessionId: first.sessionId, retry } : {}),
      });
      expect(second.status).toBe('ready');
      expect(calls.map((c) => c.model)).toEqual(['ocr-model', 'text-model']);
    } finally {
      await runtime.stop();
    }
  },
);
it('drops the previous transcript on retry if the seven-day cache expired and download failed', async () => {
  const { runtime, calls, prepareOcrImage } = await setup(
    false,
    '过期文字',
    false,
    true,
    { prompt: '有效题干' },
  );
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
  try {
    const first = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
    });
    expect(JSON.stringify(calls.at(-1)?.messages)).toContain('过期文字');
    now.mockReturnValue(Date.now() + 7 * 86400000);
    prepareOcrImage.mockRejectedValueOnce(new Error('timeout'));
    const second = await runtime.facade.generateAnswerProposal({
      problemId: 'problem',
      sessionId: first.sessionId,
      retry: true,
    });
    expect(second.status).toBe('ready');
    expect(JSON.stringify(calls.at(-1)?.messages)).toContain('有效题干');
    expect(JSON.stringify(calls.at(-1)?.messages)).not.toContain('过期文字');
  } finally {
    now.mockRestore();
    await runtime.stop();
  }
});
