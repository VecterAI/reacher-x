import { hasDiscoveryEntityCoverage } from "./discoveryQueryPlanningCore";
import type { JevAnswer, JevRequest } from "./jevClient";
import { normalizeMemoryText } from "./memoryHelpers";
import type { WorkspaceTargetingSpec } from "./targetingSpecCore";
import { getWorkspaceUseCase } from "../../shared/lib/workspaceUseCases";

export const FAST_QUERY_POOL_LIMIT_PER_GROUP = 8;
export const FAST_QUERY_FINAL_LIMIT_PER_GROUP = 5;

const MAX_TWITTER_QUERY_CHARS = 220;
const MAX_LINKEDIN_QUERY_CHARS = 120;

export type FastQueryStage = "strict" | "balanced" | "broad";
export type FastTwitterSearchMode = "exact" | "raw";
export type FastQueryGroupKey =
  | "twitterQueries"
  | "linkedinPostQueries"
  | "linkedinPeopleQueries";
export type FastQuerySurface =
  | "twitter_post"
  | "linkedin_post"
  | "linkedin_people";

export type FastSocialQueryCandidate = {
  query: string;
  stage: FastQueryStage;
  criterionIds: string[];
  sourceKeyword?: string;
  searchMode?: FastTwitterSearchMode;
};

export type FastSocialQueryPool = {
  twitterQueries: FastSocialQueryCandidate[];
  linkedinPostQueries: FastSocialQueryCandidate[];
  linkedinPeopleQueries: FastSocialQueryCandidate[];
  reasoning: string;
};

export type FastQueryQuestionTarget = {
  groupKey: FastQueryGroupKey;
  index: number;
};

export type JevQueryScoreDecision = {
  query: string;
  stage: FastQueryStage;
  searchMode?: FastTwitterSearchMode;
  score: number | null;
  confidence: number | null;
  isStandaloneEntity: boolean;
  kept: boolean;
  protectedEntity: boolean;
  appendedAnchor: boolean;
};

export type JevQuerySelectionResult = {
  selected: FastSocialQueryPool;
  decisions: Record<FastQueryGroupKey, JevQueryScoreDecision[]>;
  fallbackUsed: boolean;
  questionsCount: number;
};

/**
 * Env flag parser for flagged 1-shot fast query generation + Jev filtering.
 * Defaults to false; accepts only trimmed lowercase "true" or "1".
 */
export function isFastSocialQueryGenEnabled(raw?: string): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1";
}

function getMeaningfulEntities(spec?: WorkspaceTargetingSpec): string[] {
  const seen = new Set<string>();
  const entities: string[] = [];
  for (const raw of spec?.searchHints.entities ?? []) {
    const cleaned = raw.replace(/\s+/g, " ").trim();
    const key = normalizeMemoryText(cleaned);
    if (!cleaned || !key || seen.has(key)) continue;
    seen.add(key);
    entities.push(cleaned);
  }
  return entities;
}

function stripWrappingQuotes(value: string): string {
  return value.replace(/^["“”']+|["“”']+$/g, "").trim();
}

function isStandaloneEntityQuery(
  query: string,
  normalizedEntities: ReadonlySet<string>
): boolean {
  if (normalizedEntities.size === 0) return false;
  const normalized = stripWrappingQuotes(normalizeMemoryText(query));
  return normalizedEntities.has(normalized);
}

/**
 * Builds the single combined system + user prompt that goes directly from
 * synthetic posts, business context, targetingSpec, and operational memory
 * to a wider candidate pool (default 8 per active group).
 *
 * Incorporates three production lessons from live X + LinkedIn testing:
 * 1. Distinct phrasing across Twitter and LinkedIn posts (no mirroring).
 * 2. searchMode="raw" for multi-word intent/pain phrases on Twitter.
 * 3. Clean standalone named-entity anchor on active post surfaces (no -exclusions).
 */
export function buildFastOneShotSocialQueryPrompt(args: {
  useCaseKey?: unknown;
  syntheticPosts: readonly string[];
  businessContext?: string;
  targetingSpec?: WorkspaceTargetingSpec;
  memoryContextBlock?: string;
  includeTwitter: boolean;
  includeLinkedInPosts: boolean;
  includeLinkedInPeople: boolean;
  maxPerGroup?: number;
}): { system: string; prompt: string } {
  const useCase = getWorkspaceUseCase(args.useCaseKey);
  const maxPerGroup = args.maxPerGroup ?? FAST_QUERY_POOL_LIMIT_PER_GROUP;
  const entities = getMeaningfulEntities(args.targetingSpec);
  const activeSurfaces = [
    args.includeTwitter ? "Twitter/X" : null,
    args.includeLinkedInPosts ? "LinkedIn posts" : null,
    args.includeLinkedInPeople ? "LinkedIn people" : null,
  ].filter((item): item is string => Boolean(item));
  const surfaceLabel =
    activeSurfaces.length > 0
      ? activeSurfaces.join(", ")
      : "requested platforms";

  const system = `You are an expert at social media language and targeted discovery for ${useCase.displayName}.

Your task is to analyze synthetic posts (realistic examples of what target ${useCase.entityPlural.toLowerCase()} write), the business context, and the authoritative targeting specification, and directly generate a candidate pool of platform-specific discovery queries (up to ${maxPerGroup} per active group).

The workspace description and targeting specification define useful prospects. This preset is only vocabulary context: ${useCase.promptContext.searchIntent}. Never impose its buying-intent assumptions when the user simply wants people who can use a product.

**CRITICAL: CHARACTER LIMITS**
- Twitter queries must be at most ${MAX_TWITTER_QUERY_CHARS} characters.
- LinkedIn post and people queries must be at most ${MAX_LINKEDIN_QUERY_CHARS} characters.
- Prefer the shortest query that retains the intended evidence signal.

**THREE CRITICAL RETRIEVAL RULES**
1. **No cross-surface mirroring:** Do NOT copy or mirror the same query list across Twitter and LinkedIn posts. Write Twitter queries in concise, conversational X phrasing (how real users tweet about a task, tool, or problem) and LinkedIn post queries in professional/topical phrasing (how practitioners write LinkedIn posts). That way a single weak phrase never stalls both platforms.
2. **Avoid exact quotes on multi-word intent phrases:** On Twitter, default multi-word intent, pain, activity, and outcome phrases to \`searchMode: "raw"\` so small wording differences do not return 0 results. Reserve \`searchMode: "exact"\` strictly for short established named entities or recognizable job titles that appear verbatim. Never wrap \`exact\` queries in quotation marks; the backend adds them.
3. **Clean dynamic named-entity anchor:** When \`searchHints.entities\` is non-empty, include at least one clean standalone entity query (the entity name alone, with NO appended \`-exclusion\` operators, NO extra verbs, and NO job title attached) in EACH active post-search group. Retrieval anchors are for recall; exclusions are enforced during qualification and should not break the standalone anchor.

**GROUPS**
1. twitterQueries
- Up to ${maxPerGroup} short, recognizable activity, entity, or intent queries.
- Never manufacture polished first-person sentences and search for them verbatim.
- For \`raw\` mode, avoid stacking multiple mandatory clauses or long AND chains. At most one Twitter query may combine Boolean OR alternatives.
- Never include \`lang:\`, \`near:\`, or \`within:\` operators in query text; the provider adapter owns those structured filters.

2. linkedinPostQueries
- Up to ${maxPerGroup} short professional or topical phrases (problem, stack, role, workflow, tooling, or OSS signals).
- Return an empty array if LinkedIn post discovery is disabled for this workspace.

3. linkedinPeopleQueries
- Up to ${maxPerGroup} short real role/title or specialty phrases (no locations, no languages, and no invented titles containing the user's product name).
- Return an empty array if LinkedIn people discovery is disabled for this workspace.

**COVERAGE & METADATA**
- Generate a tiered mix of \`strict\`, \`balanced\`, and \`broad\` queries covering distinct requested audiences and actual use cases (not variants of the first synthetic post only).
- Set \`criterionIds\` to only real criterion IDs from the targeting specification (max 6 per query).
- Set \`sourceKeyword\` to a concise 2-4 word concept representing the query's seed theme so downstream tracking stays aligned.
- Avoid duplicates within or across groups (except when a clean standalone entity anchor is needed on both active post-search surfaces).

The original audience request in business context is the source of truth. Use-case presets must not change who the user is trying to find.
The qualification lens for this workspace is: ${useCase.promptContext.qualificationLens}`;

  const entityInstruction =
    entities.length > 0
      ? `Supplied named entities for standalone post-search anchors (choose a relevant one without appending exclusions or verbs): ${JSON.stringify(entities)}.`
      : "No named entities were supplied in searchHints.entities; focus on the core category, activities, and roles.";

  const prompt = `Generate platform-specific discovery queries directly for ${surfaceLabel} (up to ${maxPerGroup} candidates per active group).

**Synthetic Posts (realistic examples of what prospects would write):**
${args.syntheticPosts.map((post, i) => `${i + 1}. "${post}"`).join("\n")}
${args.businessContext ? `\n**Business context:**\n${args.businessContext}` : ""}
${args.targetingSpec ? `\n**Authoritative targeting specification:**\n${JSON.stringify(args.targetingSpec, null, 2)}` : ""}
${args.memoryContextBlock ?? ""}

**Active surface gating:**
- Twitter/X (\`twitterQueries\`): ${args.includeTwitter ? `ACTIVE, generate up to ${maxPerGroup} conversational X queries.` : "DISABLED by workspace platform scope, return []."}
- LinkedIn posts (\`linkedinPostQueries\`): ${args.includeLinkedInPosts ? `ACTIVE, generate up to ${maxPerGroup} professional/topical LinkedIn post queries (distinct from Twitter queries).` : args.includeLinkedInPeople ? "DISABLED, return [] because this targeting specification requires a non-English profileLanguage that LinkedIn post search cannot filter." : "DISABLED by workspace platform scope or targeting specification, return []."}
- LinkedIn people (\`linkedinPeopleQueries\`): ${args.includeLinkedInPeople ? `ACTIVE, generate up to ${maxPerGroup} short role/title phrases.` : args.includeLinkedInPosts ? "DISABLED, return [] because this targeting specification contains a required activity-only criterion that people search results cannot prove." : "DISABLED by workspace platform scope or targeting specification, return []."}

${entityInstruction}
Do NOT include \`lang:\`, \`near:\`, or \`within:\` operators. Keep Twitter queries <= ${MAX_TWITTER_QUERY_CHARS} chars and LinkedIn queries <= ${MAX_LINKEDIN_QUERY_CHARS} chars. Return net-new queries when operational memory indicates existing themes are saturated.`;

  return { system, prompt };
}

/**
 * Builds one parallel OpenRouter /api/v1/decisions request that scores every
 * candidate query across active surfaces against the workspace objective and
 * targetingSpec (single shared state payload, no repeated context tokens).
 */
export function buildJevQueryFilterRequest(args: {
  workspaceName?: string;
  useCaseKey?: unknown;
  syntheticPosts: readonly string[];
  businessContext?: string;
  targetingSpec?: WorkspaceTargetingSpec;
  pool: FastSocialQueryPool;
  includeTwitter: boolean;
  includeLinkedInPosts: boolean;
  includeLinkedInPeople: boolean;
}): {
  request: JevRequest;
  questionCount: number;
  candidatesByQuestionId: Record<string, FastQueryQuestionTarget>;
} {
  const groups: Array<{
    groupKey: FastQueryGroupKey;
    surface: FastQuerySurface;
    active: boolean;
    items: FastSocialQueryCandidate[];
  }> = [
    {
      groupKey: "twitterQueries",
      surface: "twitter_post",
      active: args.includeTwitter,
      items: args.pool.twitterQueries,
    },
    {
      groupKey: "linkedinPostQueries",
      surface: "linkedin_post",
      active: args.includeLinkedInPosts,
      items: args.pool.linkedinPostQueries,
    },
    {
      groupKey: "linkedinPeopleQueries",
      surface: "linkedin_people",
      active: args.includeLinkedInPeople,
      items: args.pool.linkedinPeopleQueries,
    },
  ];

  const questions: JevRequest["questions"] = {};
  const candidatesByQuestionId: Record<string, FastQueryQuestionTarget> = {};
  let questionCount = 0;

  for (const group of groups) {
    if (!group.active) continue;
    group.items.forEach((item, index) => {
      const qid = `${group.surface}_${index}`;
      questionCount += 1;
      candidatesByQuestionId[qid] = { groupKey: group.groupKey, index };

      const surfaceGuidance =
        group.surface === "twitter_post"
          ? "Twitter/X post search query (2-5 conversational words people actually post; raw mode preferred for multi-word intent phrases; clean standalone entity anchors are high value for recall)"
          : group.surface === "linkedin_post"
            ? "LinkedIn post search query (short professional/topical phrase people actually write in posts; clean standalone entity anchors are high value for recall)"
            : "LinkedIn people search query (short real job title, role, or specialty without location/language stuffing or product names)";

      questions[qid] = {
        type: "score",
        instructions: `Rate candidate ${surfaceGuidance}: ${JSON.stringify(item.query)} (stage=${item.stage}, mode=${item.searchMode ?? "n/a"}, criterionIds=${JSON.stringify(item.criterionIds)}) for discovering prospects matching the workspace objective. Evaluate precision, low noise, targeting fit, and real-world searchability.`,
        criteria: [
          "Poor: irrelevant, noisy, violates exclusions, fabricated title, unnatural sentence, or leaked operator",
          "Weak: overly generic or high-noise, weak link to required criteria or likely 0-result exact quote",
          "Acceptable: reasonable signal and phrasing, moderate precision or some overlap",
          "Good: clear targeting fit, natural phrasing, low noise, useful evidence signal",
          "Excellent: sharp, realistic, high-signal query (or crisp standalone anchor for a supplied entity/core category)",
        ],
      };
    });
  }

  return {
    request: {
      state: {
        workspaceName: args.workspaceName ?? "",
        useCaseKey:
          typeof args.useCaseKey === "string" ? args.useCaseKey : undefined,
        objective: args.businessContext ?? "",
        targetingSpec: args.targetingSpec ?? null,
        syntheticPostsSample: args.syntheticPosts.slice(0, 6),
      },
      questions,
    },
    questionCount,
    candidatesByQuestionId,
  };
}

/**
 * Ranks each active group using Jev score answers, keeps the top `finalLimit`
 * (default 5) unique queries per group, and deterministically preserves one
 * clean standalone named-entity query from `targetingSpec.searchHints.entities`
 * on active post-search surfaces (no hardcoded terms, no repair LLM call).
 *
 * When `answers` is absent or empty, falls back gracefully to the original
 * pool order while still preserving entity coverage.
 */
export function selectTopQueriesWithJevScores(args: {
  pool: FastSocialQueryPool;
  answers?: Record<string, JevAnswer>;
  candidatesByQuestionId: Record<string, FastQueryQuestionTarget>;
  targetingSpec?: WorkspaceTargetingSpec;
  includeTwitter: boolean;
  includeLinkedInPosts: boolean;
  includeLinkedInPeople: boolean;
  finalLimit?: number;
}): JevQuerySelectionResult {
  const finalLimit = args.finalLimit ?? FAST_QUERY_FINAL_LIMIT_PER_GROUP;
  const entities = getMeaningfulEntities(args.targetingSpec);
  const normalizedEntitySet = new Set(entities.map(normalizeMemoryText));
  const answers = args.answers ?? {};
  const hasAnyScoreAnswer = Object.values(answers).some(
    (answer) => answer?.type === "score"
  );
  const fallbackUsed = !hasAnyScoreAnswer;

  const scoreByTarget = new Map<
    string,
    { score: number | null; confidence: number | null }
  >();
  for (const [qid, target] of Object.entries(args.candidatesByQuestionId)) {
    const answer = answers[qid];
    if (answer && answer.type === "score") {
      scoreByTarget.set(`${target.groupKey}:${target.index}`, {
        score: answer.score,
        confidence:
          typeof answer.confidence === "number" ? answer.confidence : null,
      });
    }
  }

  const selectGroup = (
    groupKey: FastQueryGroupKey,
    items: FastSocialQueryCandidate[],
    active: boolean,
    isPostSurface: boolean
  ): {
    kept: FastSocialQueryCandidate[];
    decisions: JevQueryScoreDecision[];
  } => {
    if (!active) {
      return { kept: [], decisions: [] };
    }

    const annotated = items.map((item, index) => {
      const scored = scoreByTarget.get(`${groupKey}:${index}`);
      return {
        item,
        index,
        score: scored?.score ?? null,
        confidence: scored?.confidence ?? null,
        isStandaloneEntity: isStandaloneEntityQuery(
          item.query,
          normalizedEntitySet
        ),
      };
    });

    const ranked = [...annotated].sort((left, right) => {
      if (left.score !== null && right.score !== null) {
        if (right.score !== left.score) return right.score - left.score;
      } else if (left.score !== null) {
        return -1;
      } else if (right.score !== null) {
        return 1;
      }
      return left.index - right.index;
    });

    const seen = new Set<string>();
    const deduped = ranked.filter((entry) => {
      const key = normalizeMemoryText(entry.item.query);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    let keptEntries = deduped.slice(0, finalLimit);
    let protectedIndex: number | null = null;
    let appendedAnchorItem: FastSocialQueryCandidate | null = null;

    if (
      isPostSurface &&
      entities.length > 0 &&
      !hasDiscoveryEntityCoverage(
        keptEntries.map((entry) => entry.item.query),
        entities
      )
    ) {
      const poolEntityCandidate = deduped.find(
        (entry) => entry.isStandaloneEntity
      );
      if (poolEntityCandidate) {
        if (keptEntries.length >= finalLimit) {
          keptEntries = keptEntries.slice(0, Math.max(0, finalLimit - 1));
        }
        keptEntries.push(poolEntityCandidate);
        protectedIndex = poolEntityCandidate.index;
      } else {
        const anchorEntity = entities[0];
        const maxChars =
          groupKey === "twitterQueries"
            ? MAX_TWITTER_QUERY_CHARS
            : MAX_LINKEDIN_QUERY_CHARS;
        const anchorQuery =
          anchorEntity.length <= maxChars
            ? anchorEntity
            : anchorEntity.slice(0, maxChars).trim();
        appendedAnchorItem = {
          query: anchorQuery,
          stage: "broad",
          criterionIds: [],
          sourceKeyword: anchorQuery,
          ...(groupKey === "twitterQueries"
            ? { searchMode: "raw" as const }
            : {}),
        };
        if (keptEntries.length >= finalLimit) {
          keptEntries = keptEntries.slice(0, Math.max(0, finalLimit - 1));
        }
      }
    }

    const keptIndices = new Set(keptEntries.map((entry) => entry.index));
    const kept = [
      ...keptEntries.map((entry) => entry.item),
      ...(appendedAnchorItem ? [appendedAnchorItem] : []),
    ];

    const decisions: JevQueryScoreDecision[] = annotated.map((entry) => ({
      query: entry.item.query,
      stage: entry.item.stage,
      ...(entry.item.searchMode ? { searchMode: entry.item.searchMode } : {}),
      score: entry.score,
      confidence: entry.confidence,
      isStandaloneEntity: entry.isStandaloneEntity,
      kept: keptIndices.has(entry.index),
      protectedEntity: protectedIndex === entry.index,
      appendedAnchor: false,
    }));

    if (appendedAnchorItem) {
      decisions.push({
        query: appendedAnchorItem.query,
        stage: appendedAnchorItem.stage,
        ...(appendedAnchorItem.searchMode
          ? { searchMode: appendedAnchorItem.searchMode }
          : {}),
        score: null,
        confidence: null,
        isStandaloneEntity: true,
        kept: true,
        protectedEntity: true,
        appendedAnchor: true,
      });
    }

    return { kept, decisions };
  };

  const tw = selectGroup(
    "twitterQueries",
    args.pool.twitterQueries,
    args.includeTwitter,
    true
  );
  const lp = selectGroup(
    "linkedinPostQueries",
    args.pool.linkedinPostQueries,
    args.includeLinkedInPosts,
    true
  );
  const pe = selectGroup(
    "linkedinPeopleQueries",
    args.pool.linkedinPeopleQueries,
    args.includeLinkedInPeople,
    false
  );

  return {
    selected: {
      twitterQueries: tw.kept,
      linkedinPostQueries: lp.kept,
      linkedinPeopleQueries: pe.kept,
      reasoning: args.pool.reasoning,
    },
    decisions: {
      twitterQueries: tw.decisions,
      linkedinPostQueries: lp.decisions,
      linkedinPeopleQueries: pe.decisions,
    },
    fallbackUsed,
    questionsCount: Object.keys(args.candidatesByQuestionId).length,
  };
}

/**
 * Derives unique seed keywords from a selected query pool so
 * `saveKeywordsInternal` receives the same keyword tracking shape as the
 * legacy two-step flow.
 */
export function deriveSeedKeywordsFromQueryPool(
  pool: FastSocialQueryPool,
  limit = 15
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const push = (raw: string | undefined) => {
    const cleaned = raw?.replace(/\s+/g, " ").trim() ?? "";
    const key = normalizeMemoryText(cleaned);
    if (!cleaned || !key || seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  const allItems = [
    ...pool.twitterQueries,
    ...pool.linkedinPostQueries,
    ...pool.linkedinPeopleQueries,
  ];
  for (const item of allItems) {
    if (result.length >= limit) break;
    push(item.sourceKeyword || item.query);
  }
  return result;
}
