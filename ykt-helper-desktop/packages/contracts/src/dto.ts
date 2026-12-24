export interface RuntimeStatus {
  state: 'stopped' | 'running';
  version: string;
  capabilities: readonly string[];
}

export interface Lesson {
  id: string;
  title: string;
  status: 'upcoming' | 'active' | 'ended';
}

export const ProblemType = {
  SingleChoice: 'single-choice',
  MultipleChoice: 'multiple-choice',
  Poll: 'poll',
  FillBlank: 'fill-blank',
  Subjective: 'subjective',
  Unknown: 'unknown',
} as const;

export type ProblemType = (typeof ProblemType)[keyof typeof ProblemType];

export interface SubjectiveAnswer {
  content: string;
  pics: readonly string[];
}

export type AnswerValue = readonly string[] | SubjectiveAnswer;

export interface Problem {
  id: string;
  lessonId: string;
  presentationId: string;
  slideId: string;
  type: ProblemType;
  prompt: string;
  options: readonly string[];
  optionMappingIssue?: string;
  blanks: readonly string[];
  result: AnswerValue | null;
}

export interface Slide {
  id: string;
  index: number;
  title: string;
  imageUrl: string | null;
  problem: Problem | null;
}

export interface Presentation {
  /** One-based, only present while the teacher is showing a known page. */
  teacherPage?: number;
  id: string;
  lessonId: string;
  title: string;
  width: number | null;
  height: number | null;
  slides: readonly Slide[];
}

export interface ProblemContext extends Problem {
  ocr?: ProblemOcr;
  status: 'locked' | 'available' | 'answered' | 'expired';
  unlockedAt: number | null;
  deadlineAt: number | null;
}

export interface ProblemOcr {
  status: 'queued' | 'running' | 'ready' | 'failed' | 'unavailable';
  text: string;
  message: string;
  prompt?: string;
  options?: readonly { key: string; text: string }[];
  optionMappingIssue?: string;
}

export interface AnswerInput {
  problemId: string;
  answer: string | AnswerValue;
  forceRetry?: boolean;
  idempotencyKey?: string;
  proposalId?: string;
  confirmedBy?: 'user' | 'agent';
  allowOcrMappingMismatch?: boolean;
}

export interface AnswerProposalOutcome {
  proposalId: string;
  confirmedBy: 'user' | 'agent';
  proposedAnswer: AnswerValue | null;
  submittedAnswer: AnswerValue;
  changed: boolean;
  submittedAt: string;
}

export interface ValidationResult {
  valid: boolean;
  issues: readonly string[];
  normalizedAnswer: AnswerValue | null;
}

export interface SubmissionResult {
  problemId: string;
  status: 'submitted' | 'rejected';
  route: 'answer' | 'retry';
  submittedAt: string;
  proposalOutcome?: AnswerProposalOutcome;
}
