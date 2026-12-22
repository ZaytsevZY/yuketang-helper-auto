import {
  ErrorCode,
  YuketangError,
  type AnswerInput,
  type ProblemContext,
  type ProblemOcr,
  type ValidationResult,
} from '@ykt/contracts';

import type { LessonRepository } from '../repositories/lesson-repository.js';
import { AnswerService } from './answer-service.js';
import { systemClock, type Clock } from '../workflows/lesson-state-machine.js';

export class ProblemService {
  constructor(
    private readonly repository: LessonRepository,
    private readonly clock: Clock = systemClock,
    private readonly answers = new AnswerService(),
    private readonly getOcr?: (
      problem: ProblemContext,
    ) => ProblemOcr | undefined,
  ) {}

  getProblem(problemId: string): ProblemContext {
    const match = this.repository.findProblem(problemId);
    const problem = match?.session.getProblemContext(
      problemId,
      this.clock.now(),
    );
    if (!problem) {
      throw new YuketangError({
        code: ErrorCode.NotFound,
        message: `Problem ${problemId} was not found.`,
      });
    }
    const ocr = this.getOcr?.(problem);
    return ocr ? { ...problem, ocr } : problem;
  }

  validateAnswer(input: AnswerInput): ValidationResult {
    return this.answers.validate(
      this.getProblem(input.problemId),
      input.answer,
      input.allowOcrMappingMismatch === true,
      input.confirmedBy,
    );
  }

  validateAnswerFormat(input: AnswerInput): ValidationResult {
    return this.answers.validateFormat(
      this.getProblem(input.problemId),
      input.answer,
      input.allowOcrMappingMismatch === true,
    );
  }

  listProblems(lessonId: string): readonly ProblemContext[] {
    const session = this.repository.getSession(lessonId);
    if (!session) return [];
    const now = this.clock.now();
    return [...session.problems.keys()].flatMap((id) => {
      const problem = session.getProblemContext(id, now);
      return problem ? [problem] : [];
    });
  }
}
