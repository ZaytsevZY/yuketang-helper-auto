import {
  ProblemType,
  type ProblemContext,
  type Presentation,
} from '@ykt/contracts';
import { MemoryAppDataStore } from '@ykt/storage';
import { describe, expect, it, vi } from 'vitest';
import { ProblemOcrService, type OcrRecipe } from './problem-ocr-service.js';

function fixture() {
  let recipe: OcrRecipe | null = {
    profileId: 'profile',
    model: 'ocr',
    identity: 'profile:ocr',
  };
  const problem: ProblemContext = {
    id: 'p',
    lessonId: 'lesson',
    presentationId: 'deck',
    slideId: 'slide',
    type: ProblemType.SingleChoice,
    prompt: 'raw',
    options: ['raw A', 'raw B'],
    blanks: [],
    result: null,
    status: 'locked',
    unlockedAt: null,
    deadlineAt: null,
  };
  const presentation: Presentation = {
    id: 'deck',
    lessonId: 'lesson',
    title: 'deck',
    width: null,
    height: null,
    slides: [
      {
        id: 'slide',
        index: 0,
        title: '',
        imageUrl: 'https://example.com/slide.png?token=first&e=1',
        problem,
      },
    ],
  };
  const storage = new MemoryAppDataStore();
  const recognize = vi.fn(async () => ({
    text: '图片题干\nA. 图片A\nB. 图片B',
    profileId: recipe!.profileId,
    model: recipe!.model,
  }));
  const deps = {
    storage,
    recipe: async () => recipe,
    image: () => presentation.slides[0]!.imageUrl,
    recognize,
  };
  const service = new ProblemOcrService(deps);
  return {
    problem,
    presentation,
    storage,
    recognize,
    service,
    deps,
    setRecipe: (value: OcrRecipe | null) => {
      recipe = value;
    },
  };
}

describe('automatic problem OCR', () => {
  it('does not enqueue for a different active OCR profile or model', async () => {
    const f = fixture();
    for (const expected of [
      { profileId: 'other', model: 'ocr' },
      { profileId: 'profile', model: 'other' },
    ]) {
      expect(await f.service.text(f.problem, expected)).toBeNull();
    }
    expect(f.recognize).not.toHaveBeenCalled();
    f.service.stop();
  });

  it('ignores a late OCR result after the same slide is bound to a new model', async () => {
    const f = fixture();
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof f.recognize>>>();
    f.recognize.mockReturnValueOnce(pending.promise);
    const first = f.service.text(f.problem);
    await vi.waitFor(() => expect(f.recognize).toHaveBeenCalledOnce());
    f.setRecipe({
      profileId: 'profile',
      model: 'second',
      identity: 'profile:second',
    });
    expect(await f.service.text(f.problem)).toContain('图片题干');
    pending.resolve({ profileId: 'profile', model: 'ocr', text: 'stale' });
    expect(await first).toBeNull();
    f.service.stop();
  });

  it('deduplicates repeated collection and analysis and reuses persistent cache across signed URL renewal and restart', async () => {
    const f = fixture();
    await f.service.enqueuePresentation(f.presentation);
    await Promise.all([
      f.service.enqueuePresentation(f.presentation),
      f.service.text(f.problem),
      f.service.text(f.problem),
    ]);
    expect(f.recognize).toHaveBeenCalledTimes(1);
    expect(f.service.peek(f.problem)).toMatchObject({
      status: 'ready',
      text: expect.stringContaining('A. 图片A'),
    });
    f.service.stop();
    f.presentation.slides = [
      {
        ...f.presentation.slides[0]!,
        imageUrl: 'https://example.com/slide.png?token=renewed&e=2',
      },
    ];
    const second = new ProblemOcrService(f.deps);
    expect(await second.text(f.problem)).toContain('图片题干');
    expect(f.recognize).toHaveBeenCalledTimes(1);
    second.stop();
  });

  it('expires fresh and restored tasks at the same deadline and deduplicates refreshes', async () => {
    const f = fixture();
    const second = new ProblemOcrService(f.deps);
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      await f.service.text(f.problem);
      now.mockReturnValue(start + 6 * 86400_000);
      await second.text(f.problem);
      expect(f.recognize).toHaveBeenCalledTimes(1);
      now.mockReturnValue(start + 7 * 86400_000);
      expect(f.service.peek(f.problem)).toBeUndefined();
      await Promise.all([second.text(f.problem), second.text(f.problem)]);
      expect(f.recognize).toHaveBeenCalledTimes(2);
      expect(second.peek(f.problem)?.status).toBe('ready');
    } finally {
      now.mockRestore();
      f.service.stop();
      second.stop();
    }
  });

  it('does not call the endpoint before a profile is configured, and rescans after configuration', async () => {
    const f = fixture();
    f.setRecipe(null);
    await f.service.enqueuePresentation(f.presentation);
    expect(f.service.peek(f.problem)?.status).toBe('unavailable');
    expect(await f.service.text(f.problem)).toBeNull();
    expect(f.recognize).not.toHaveBeenCalled();
    f.setRecipe({
      profileId: 'profile',
      model: 'ocr',
      identity: 'profile:ocr',
    });
    expect(await f.service.text(f.problem)).toContain('图片题干');
    f.service.stop();
  });

  it('does not cache failures as text or loop retry; a deliberate lesson re-entry retries them', async () => {
    const f = fixture();
    f.recognize.mockRejectedValueOnce(new Error('network timeout'));
    expect(await f.service.text(f.problem)).toBeNull();
    await f.service.enqueuePresentation(f.presentation);
    expect(await f.service.text(f.problem)).toBeNull();
    expect(f.recognize).toHaveBeenCalledTimes(1);
    await f.service.enqueuePresentation(f.presentation, true);
    expect(await f.service.text(f.problem)).toContain('图片题干');
    expect(f.recognize).toHaveBeenCalledTimes(2);
    f.service.stop();
  });

  it('invalidates stale OCR on image or model changes and does not mutate canonical options', async () => {
    const f = fixture();
    await f.service.text(f.problem);
    f.presentation.slides = [
      {
        ...f.presentation.slides[0]!,
        imageUrl: 'https://example.com/changed.png',
      },
    ];
    expect(f.service.peek(f.problem)).toBeUndefined();
    await f.service.text(f.problem);
    f.setRecipe({
      profileId: 'profile',
      model: 'ocr-v2',
      identity: 'profile:ocr-v2',
    });
    await f.service.text(f.problem);
    expect(f.recognize).toHaveBeenCalledTimes(3);
    expect(f.problem.options).toEqual(['raw A', 'raw B']);
    f.service.stop();
  });

  it('respects opt-out while an image is loading', async () => {
    const f = fixture();
    let enabled = true;
    const service = new ProblemOcrService({
      ...f.deps,
      autoEnabled: async () => enabled,
      prepareImage: async (url) => {
        enabled = false;
        return url;
      },
    });
    await service.enqueuePresentation(f.presentation);
    await vi.waitFor(() =>
      expect(service.peek(f.problem)?.status).toBe('unavailable'),
    );
    expect(f.deps.recognize).not.toHaveBeenCalled();
    service.stop();
    f.service.stop();
  });

  it('limits simultaneous OCR and prioritizes the analyzed problem over waiting background pages', async () => {
    const f = fixture();
    const tasks: {
      url: string;
      resolve: (result: {
        text: string;
        profileId: string;
        model: string;
      }) => void;
    }[] = [];
    const service = new ProblemOcrService({
      ...f.deps,
      image: (problem) => `https://example.com/${problem.id}.png`,
      recognize: vi.fn(
        (url: string) =>
          new Promise((resolve) => {
            tasks.push({ url, resolve });
          }),
      ),
    });
    const problems = Array.from({ length: 5 }, (_, i) => ({
      ...f.problem,
      id: `p${i}`,
      slideId: `s${i}`,
    }));
    await service.enqueuePresentation({
      ...f.presentation,
      slides: problems.map((problem, index) => ({
        id: problem.slideId,
        index,
        title: '',
        imageUrl: `https://example.com/${problem.id}.png`,
        problem,
      })),
    });
    await vi.waitFor(() => expect(tasks).toHaveLength(2));
    const selected = service.text(problems[4]!);
    await Promise.resolve();
    await Promise.resolve();
    tasks[0]!.resolve({ text: 'first', profileId: 'profile', model: 'ocr' });
    await vi.waitFor(() => expect(tasks).toHaveLength(3));
    expect(tasks[2]!.url).toContain('p4');
    tasks[2]!.resolve({ text: 'priority', profileId: 'profile', model: 'ocr' });
    expect(await selected).toBe('priority');
    service.stop();
    f.service.stop();
  });
});
