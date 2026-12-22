import type {
  ArtifactReference,
  EntityType,
  LearningCondition,
} from "../../core/types";

// Standalone mirror of QualificationCoreParams in convex/lib/qualificationCore.ts.
// Telemetry and routing belong to execution; `now` is required so the replay
// sees the same "today" as the original run.
export type FrozenQualificationInput = Readonly<{
  platform: "twitter" | "linkedin";
  evidencePosts: Array<Record<string, unknown>>;
  externalArticles?: Array<{
    sourcePostId: string;
    url: string;
    author?: string;
    text: string;
  }>;
  discoveryQueries: string[];
  totalKeywords: number;
  profileData: Record<string, unknown>;
  profileEvidence?: { url: string; authorId: string; text: string };
  targetingSpec: Record<string, unknown>;
  icpDescription?: string;
  syntheticTargetingExamples?: string;
  icpPainPoints?: string[];
  useCaseKey?: string;
  relevantMemories?: string[];
  workspaceMemoryPolicy?: string;
  complianceInstructions?: string[];
  similarQualifiedCases?: string[];
  similarDisqualifiedCases?: string[];
  now: number;
}>;

export type ReplayQualificationResult = Readonly<{
  qualified: boolean;
  score: number;
  reasoning: string;
}>;

export type ReplayCase = Readonly<{
  caseId: string;
  taskId: string;
  referenceDate: string;
  entityType: EntityType;
  // The judges' verified-match verdict for this candidate.
  expectedMatch: boolean;
  // ReacherX's own decision in the original run.
  originalDecision: Readonly<{ qualified: boolean; score: number | null }>;
  input: FrozenQualificationInput;
  // The policy built from operator instructions only, for the learning-off replay.
  operatorOnlyMemoryPolicy?: string;
}>;

export type ReplayOutcome = Readonly<
  {
    caseId: string;
    // The model recorded for the calls of this case's replay batch.
    modelObserved: string;
    latencyMs: number;
  } & (
    | {
        status: "ok";
        result: ReplayQualificationResult;
      }
    | { status: "error"; error: string }
  )
>;

/** Implemented by convex/benchmarkReplay.ts over private dev file storage, never live re-fetching. */
export interface QualificationReplay {
  evaluate(args: {
    frozenDataset: ArtifactReference;
    model: string;
    learning: LearningCondition;
  }): Promise<readonly ReplayOutcome[]>;
}
