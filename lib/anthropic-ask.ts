import Anthropic from '@anthropic-ai/sdk';
import { BudgetBlockedError, InteractionBudget, assertLedgerReady, budgetSnapshot, classifyAnthropicFailure, reserveAnthropicCall, settleAnthropicCall } from './anthropic-budget';
import { GSC_AI_TOOLS, GscToolSession, SEMRUSH_AI_TOOL, ToolInputError, constrainToolInput, DataSourceError, cutoffDate, primaryToolCalls, semrushPeriodGap, NO_COMPARISON, type BreakdownDeckData, type KeywordDeckData, type MonthRow, type PageDeckData, type Range, type ResultRow, type SearchPerformanceDeckData, type SemrushDeckData, type ToolOutcome, type WeekRow } from './gsc-ai-tools';
import { loadContext, saveContext } from './ai-context-store';
import { formatEvidence, renderNarrative, type Evidence, type NarrativeIssues, type RenderedNarrative } from './ai-evidence';
import { businessPeriod, comparisonPolicy, describePeriod, formatRange, withDefaultComparison } from './reporting-periods';
import { periodLabel, trendFacts } from './trend-facts';
import { describeDataset, type DatasetCell, saveDataset, type DatasetColumn, type DatasetDescriptor, type StoredDataset } from './ai-dataset-store';
import { describeFilters, interpretQuestion, type AskIssue, type QueryIntent } from './query-intent';
import { DEFAULT_CLIENT_ID, loadClientConfig } from './client-config';
import { ServerBusyError } from './request-gate';
import { DatasetTooLargeError } from './ai-dataset-store';
import type { DeckSpec } from './deck-spec';
import type { AnswerContext, MetricTotal, ResolvedDeck, ResolvedSlide, ShareRow, TableColumn } from './report-types';

const DEFAULT_MODEL = 'claude-haiku-5-5';
const FALLBACK_MESSAGE = 'AI service is temporarily unavailable. Please contact the administrator.';
const CREDIT_MESSAGE = 'AI service is temporarily unavailable because the Claude account has insufficient credit. Please contact the administrator.';
const system = `You are LeadWalnut AI, an SEO analytics assistant for marketing teams. You interpret data that code has already retrieved and checked.
Sources: Google Search Console (GSC) gives finalized clicks, impressions, CTR and average position. Semrush (stored snapshot) gives third-party estimates (estimated traffic, keyword counts, positions, search volume). Never add, subtract or equate Semrush estimates with GSC figures: present them side by side and call Semrush values estimates. No other source is connected; never imply sessions, conversions or revenue are available. GSC reports clicks, not sessions.
The question was interpreted by code (period, comparison, filters, brand classification, sort order and number of records) and the data for it is included with the question. Filtering, sorting and top-N selection were applied by code to every retrieved row, and the user sees exactly those records in a table. Never re-rank, re-filter or reclassify rows, and never call a tool for data that is already included. Call a tool only for data the question needs that is missing: gsc_search_performance = property totals and trends; gsc_keyword_rankings = keywords; gsc_page_performance = landing pages; gsc_breakdown = device, country or search appearance; semrush_snapshot = stored Semrush estimates.
Citation rules (mandatory): never type a metric value. Write every figure as a citation token {{metric:cite}} using the cite keys in the data, e.g. {{clicks:total}}, {{impressions:q1}}, {{clicks_change_pct:total}}. Code fills in the value, unit and direction, so a change needs a verb before it: "clicks were {{clicks_change_pct:total}}". Name a period only when it is the period of the cited key; partial weeks or months must be called partial. Never calculate differences, percentages or averages; if a figure has no cite key, describe the direction in words without a number. Property totals come only from gsc_search_performance; never present sums of keyword or page rows as site totals. Average position: lower is better.
Trend wording: describe trends only with the cited trend_facts patterns, ranges and changes. Never use characterisations such as steady, stable, flat, sharp, significant, dramatic, gradual, slight or modest.
Causes: the data does not show why performance changed. Present any external explanation only as "Possible explanation (not verified): …".
Rankings: claims such as highest, lowest, best, worst, most or least must come from a list's own sort order or its rankings_within_list; never rank rows by reading the table yourself.
Format: plain text for a non-technical marketing audience. No JSON, no tables (the tables are shown separately), no tool names, cite keys, request counts or technical jargon. Do not repeat every figure in the table.
1. Start with a direct answer to the question in one to three complete sentences, without a label such as "Direct answer:".
2. Unless the answer type says otherwise, add a line "Key findings:" followed by two to four bullet points.
3. Only when useful for action, add a line "Recommendations:" followed by one to three bullet points.`;

/** Answer-type guidance sent with the question (the layout of the response depends on it). */
const ANSWER_GUIDE: Record<string, string> = {
  metric: 'Answer type: a single figure. Answer in one or two sentences with the requested figure. No key findings or recommendations.',
  summary: 'Answer type: performance summary. A short summary, then key findings.',
  ranking: 'Answer type: ranked list. The ranked records are shown to the user as a table; summarize what stands out (leaders, notable patterns) without listing every record.',
  comparison: 'Answer type: comparison. State the most important changes between the periods, then key findings.',
  history: 'Answer type: period-by-period history. Describe the pattern across the periods using the cited trend facts.',
  breakdown: 'Answer type: breakdown. State which segments lead and how the shares are split.',
  distribution: 'Answer type: ranking distribution. Describe how the keywords are spread across position bands.',
  report: 'Answer type: executive summary. Start with a two to three sentence executive summary, then key findings grouped by source, then recommendations. Keep sources separate.',
};

type ClaudeRequest = { owner: string; prompt: string; timeline?: { start?: string; end?: string; grain?: string }; conversation?: { role: 'user' | 'assistant'; content: string }[]; contextId?: string; clientId?: string };
type AnthropicClientLike = {
  messages: {
    create(body: Anthropic.MessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }): PromiseLike<Anthropic.Message>;
    countTokens(body: Anthropic.MessageCountTokensParams, options?: { signal?: AbortSignal }): PromiseLike<{ input_tokens: number }>;
  };
};
/** `alwaysAskClaude` lets tests exercise the Claude path with any question. */
export type AskDependencies = { client?: AnthropicClientLike; now?: () => number; alwaysAskClaude?: boolean };

export type ClaudeTelemetry = {
  model: string; rounds: number; paidCalls: number; inputTokens: number; outputTokens: number; costUsd: number; durationMs: number;
  countedInputTokens: number[]; toolCalls: { name: string; input: Record<string, unknown>; ok: boolean; error?: string; gscRequests: number; cacheHits: number; recordsRetrieved: number; recordsSentToClaude: number; summaryChars: number; prefetched?: boolean; duplicate?: boolean }[];
  gscRequests: number; gscCacheHits: number; recordsRetrieved: number; recordsSentToClaude: number; ungroundedNumbers: string[];
  citations: number; narrativeIssues: NarrativeIssues; rawNarrative: string; comparison: { policy: string; requested: boolean; kind: string | null } | null;
  budget: { interactionLimitUsd: number; remainingUsd: number; spentUsd: number; uncertainUsd: number; capUsd: number };
  context: { reusedFrom: string | null; answeredFromContext: boolean; period: string };
  shortenedForTokenLimit: number; outputCutOff: boolean;
  intent: { answerKind: string; description: string; period: string; sources: string[]; filters: string[]; limit: number | null; sort: string } | null;
  toolInputAdjustments: string[];
  /** Whether Claude wrote the answer, was not needed, or could not be used (the calculated data is shown either way). */
  ai: 'used' | 'not_needed' | AiGap;
};
/** Why written insights are missing from an answer whose data is complete. */
export type AiGap = 'not_configured' | 'budget' | 'input_limit' | 'credit' | 'failed';

const AI_GAP_NOTICE: Record<AiGap, string> = {
  not_configured: 'Written AI insights are switched off. The figures below are complete.',
  budget: 'Written AI insights are paused by the AI budget limits. The figures below are complete.',
  input_limit: 'Written AI insights are not available for this much data at once. The figures below are complete.',
  credit: 'Written AI insights are temporarily unavailable. The figures below are complete.',
  failed: 'Written AI insights could not be prepared this time. The figures below are complete.',
};

/** Words that ask for interpretation, which is what Claude is for. */
const ASKS_FOR_ANALYSIS = /\b(why|explain\w*|analy[sz]\w*|insights?|interpret\w*|recommend\w*|suggest\w*|advi[cs]e|should|improv\w*|opportunit\w*|summar\w*|reasons?|caus\w*|because|strateg\w*|stands? out|notable|patterns?|takeaways?|findings?|mean(?:s|ing)?|driv(?:e|en|ers?|ing)|report|review|assess\w*|evaluat\w*|tell me about|focus|prioriti[sz]\w*|next steps?|action\w*|how (?:can|could|do|did|is|are|has|have|well))\b/;
const ASKS_FOR_DATA = /\b(data|table|list|numbers|figures|stats|statistics|csv|export|download)\b/;
/**
 * Retrieval, ranking and filtering are calculated exactly by code, so a question that asks only for that
 * is answered without a paid request. Anything that asks for interpretation goes to Claude.
 */
export function needsClaude(prompt: string, intent: QueryIntent): boolean {
  const text = prompt.toLowerCase();
  if (intent.sources.selected.length > 1 || intent.answerKind === 'report') return true;
  if (intent.answerKind === 'metric') return /\b(why|explain\w*|reasons?|caus\w*|recommend\w*|improv\w*|should)\b/.test(text);
  if (ASKS_FOR_ANALYSIS.test(text)) return true;
  if (intent.answerKind === 'comparison') return !((intent.entity === 'keywords' || intent.entity === 'pages') && intent.sort.metric === 'click_change');
  if (intent.answerKind === 'summary') return !ASKS_FOR_DATA.test(text);
  return false;
}
export type ClaudeAnswer = { deck: ResolvedDeck; text: string; datasets: DatasetDescriptor[]; telemetry: ClaudeTelemetry; contextId: string };

export class OversizedInputError extends Error { constructor(readonly tokens: number, readonly limit: number) { super(FALLBACK_MESSAGE); this.name = 'OversizedInputError'; } }

const positiveInt = (value: string | undefined, fallback: number) => { const number = Math.floor(Number(value)); return Number.isFinite(number) && number > 0 ? number : fallback; };
const EMPTY_ISSUES: NarrativeIssues = { unknownCitations: [], uncitedNumbers: [], periodConflicts: [], metricMismatches: [], speculation: [], unsupportedWording: [], falseRankings: [] };

function emptyTelemetry(model: string, interaction: InteractionBudget): ClaudeTelemetry {
  return { model, rounds: 0, paidCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, durationMs: 0, countedInputTokens: [], toolCalls: [], gscRequests: 0, gscCacheHits: 0, recordsRetrieved: 0, recordsSentToClaude: 0, ungroundedNumbers: [], citations: 0, rawNarrative: '', narrativeIssues: { ...EMPTY_ISSUES }, comparison: null, budget: { interactionLimitUsd: interaction.maxUsd, remainingUsd: 0, spentUsd: 0, uncertainUsd: 0, capUsd: 0 }, context: { reusedFrom: null, answeredFromContext: false, period: '' }, shortenedForTokenLimit: 0, outputCutOff: false, intent: null, toolInputAdjustments: [], ai: 'not_needed' };
}

/** The interpretation in business language, sent with the question so Claude answers exactly what was asked. */
function interpretationLines(intent: QueryIntent) {
  const client = loadClientConfig(intent.client.id);
  const lines = [
    `Request: ${intent.description}`,
    `Client: ${intent.client.name}`,
    `Data sources: ${intent.sources.selected.map(id => client.sources[id]?.label ?? id).join(' and ')}`,
    `Reporting period: ${intent.period.label}, ${intent.period.range.start} to ${intent.period.range.end} (${intent.period.reason})${intent.period.partial ? '; only part of this period has finalized data' : ''}`,
    `Comparison: ${intent.comparison.requested ? intent.comparison.reason : 'none requested'}`,
  ];
  const filters = describeFilters(intent.filters);
  if (filters.length) lines.push(`Filters: ${filters.join('; ')}`);
  if (intent.sources.unavailable.length) lines.push(`Not connected (say so briefly; do not guess their figures): ${intent.sources.unavailable.map(item => item.label).join(', ')}`);
  for (const gap of intent.sources.periodGaps) lines.push(`Not available for this period (say so briefly; never use another period's figures): ${gap}`);
  for (const note of intent.sources.notes) lines.push(`Note: ${note}`);
  return lines;
}

export async function answerWithClaude(input: ClaudeRequest, deps: AskDependencies = {}): Promise<ClaudeAnswer> {
  // Nothing is sent to Claude without this; data-only answers never leave the server.
  const aiConfigured = process.env.AI_PRIMARY_PROVIDER === 'anthropic' && process.env.AI_CLIENT_DATA_AUTHORIZED === 'true' && process.env.AI_FALLBACK_ENABLED !== 'true' && Boolean(deps.client || process.env.ANTHROPIC_API_KEY);
  const now = deps.now ?? Date.now;
  const started = now();
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const maxInput = positiveInt(process.env.ANTHROPIC_MAX_INPUT_TOKENS, 8000);
  const maxOutput = positiveInt(process.env.ANTHROPIC_MAX_OUTPUT_TOKENS, 1500);
  const maxRounds = positiveInt(process.env.ANTHROPIC_MAX_TOOL_ROUNDS, 3);
  const timeoutMs = positiveInt(process.env.ANTHROPIC_REQUEST_TIMEOUT_MS, 60000);
  const clientId = input.clientId ?? DEFAULT_CLIENT_ID;
  // maxRetries: 0 — failed paid requests must never be retried automatically.
  const connect = (): AnthropicClientLike => deps.client ?? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: timeoutMs });
  const interaction = new InteractionBudget();
  // Follow-ups reuse the data and interpretation of the previous answer (same owner only).
  const prior = input.contextId ? loadContext(input.contextId, input.owner) : null;

  // 1. Interpret the question by code: client, sources, period, comparison, filters, sort, count, layout.
  const intent = interpretQuestion(input.prompt, { finalizedThrough: cutoffDate(), prior: prior ? { range: prior.range, intent: prior.intent ?? null } : null, clientId });
  // A period selected outside the question (dashboard or API callers) replaces the default period.
  if (intent.period.basis === 'default' && input.timeline?.start && input.timeline?.end) {
    const range = { start: input.timeline.start, end: input.timeline.end };
    intent.period = { range, label: describePeriod(range), basis: 'default', reason: 'selected reporting period', partial: false };
    if (intent.comparison.kind !== 'custom') { const policy = comparisonPolicy(input.prompt, range); intent.comparison = policy.requested || intent.sort.metric === 'click_change' ? withDefaultComparison(policy, range) : policy; }
  }
  const grain = input.timeline?.grain === 'Daily' ? 'day' : input.timeline?.grain === 'Weekly' ? 'week' : intent.granularity ?? 'month';
  const telemetry = emptyTelemetry(model, interaction);
  telemetry.comparison = { policy: intent.comparison.reason, requested: intent.comparison.requested, kind: intent.comparison.kind };
  telemetry.context = { reusedFrom: prior?.id ?? null, answeredFromContext: false, period: `${intent.period.label} (${intent.period.reason})` };
  telemetry.intent = { answerKind: intent.answerKind, description: intent.description, period: intent.period.label, sources: intent.sources.selected, filters: describeFilters(intent.filters), limit: intent.limit, sort: `${intent.sort.metric} ${intent.sort.direction}` };

  // 2. Questions that need no AI: unconnected sources and material ambiguity (no paid request).
  if (intent.answerKind === 'unavailable' || intent.clarification) return directAnswer(input, intent, telemetry, prior?.id ?? '', started, now);

  // A stored Semrush snapshot answers only for its own month; without one, the gap is stated, not filled.
  if (intent.sources.selected.includes('semrush')) {
    const gap = await semrushPeriodGap(intent.period.range, intent.sources.semrushSnapshot);
    if (gap && intent.sources.selected.length === 1) return directAnswer(input, { ...intent, clarification: gap, issue: { kind: 'period_unavailable', suggestions: ['Show the latest Semrush keyword rankings', 'Show the top 10 keywords by clicks for last month'] } }, telemetry, prior?.id ?? '', started, now);
    if (gap) { intent.sources = { ...intent.sources, selected: intent.sources.selected.filter(id => id !== 'semrush'), periodGaps: [gap], notes: [] }; telemetry.intent.sources = intent.sources.selected; }
    else if (intent.comparison.requested) intent.sources.periodGaps.push('Semrush estimates are shown for one snapshot only, without a comparison.');
  }

  // 3. Retrieve the primary data deterministically, before Claude is involved.
  const session = new GscToolSession(intent.period.range, input.owner, { policy: intent.comparison, clientId });
  if (prior) session.preloadEvidence(prior.evidence);
  const calls = primaryToolCalls(intent);
  // A follow-up about the same overview (e.g. "how did November compare with the peak month?") is answered
  // from the data already retrieved: monthly and weekly figures cover sub-period comparisons.
  const genericFollowUp = intent.period.basis === 'conversation' && intent.comparison.kind === null;
  const withoutComparison = JSON.stringify(calls.map(call => call.name === 'gsc_search_performance' ? { name: call.name, input: { ...call.input, comparison: undefined, comparison_start: undefined, comparison_end: undefined } } : call));
  const primaryKey = genericFollowUp ? withoutComparison : JSON.stringify(calls);
  const reuse = Boolean(prior && prior.outcomes.length && prior.primaryKey === primaryKey);
  if (!reuse) {
    for (const call of calls) {
      try {
        const outcome = await session.execute(call.name, call.input);
        telemetry.toolCalls.push({ name: call.name, input: outcome.input, ok: true, gscRequests: outcome.gscRequests, cacheHits: outcome.cacheHits, recordsRetrieved: outcome.recordsRetrieved, recordsSentToClaude: outcome.recordsSentToClaude, summaryChars: JSON.stringify(outcome.summary).length, prefetched: true });
      } catch (error) {
        if (error instanceof ToolInputError) return directAnswer(input, { ...intent, clarification: periodMessage(intent.period.range, error.message), issue: { kind: 'period_unavailable', suggestions: ['Show the top 10 keywords by clicks for last month', 'Show search performance for the last 12 months'] } }, telemetry, prior?.id ?? '', started, now);
        if (error instanceof ServerBusyError || error instanceof DatasetTooLargeError) throw error;
        throw new DataSourceError(error instanceof Error ? error.message : 'unknown error');
      }
    }
  }

  // 4. Questions answered completely by the calculated data need no paid request.
  if (!deps.alwaysAskClaude && !needsClaude(input.prompt, intent)) return finish('', false);
  if (!aiConfigured) return withoutClaude('not_configured');
  // Without a working spend record nothing is sent to the AI provider.
  try { await assertLedgerReady(); } catch (error) { return withoutClaude(gapFor(error), error); }
  telemetry.ai = 'used';
  try { return await askClaude(connect()); } catch (error) {
    if (error instanceof ServerBusyError || error instanceof DatasetTooLargeError) throw error;
    return withoutClaude(gapFor(error), error);
  }

  /** The calculated answer, with a short notice in place of the written insights. A failed request is never repeated. */
  function withoutClaude(gap: AiGap, error?: unknown) {
    if (error) console.warn(`[claude] answered without written insights (${gap}):`, error instanceof BudgetBlockedError ? error.reason : error instanceof OversizedInputError ? `${error.tokens} tokens exceed ${error.limit}` : error instanceof Error ? error.message : 'unknown error');
    telemetry.ai = gap;
    return finish('', false);
  }

  async function askClaude(client: AnthropicClientLike): Promise<ClaudeAnswer> {
  // Only what a follow-up needs: the last two exchanges, in brief. The data itself is never repeated from history.
  const conversation = (input.conversation ?? []).slice(-4).filter(item => item.content?.trim()).map(item => ({ role: item.role, content: brief(item.content, item.role === 'user' ? 300 : 400) }));
  // Copies, so shortening them to fit the input limit never changes the stored context.
  const retrieved = (reuse ? prior!.summaries : session.outcomes.map(outcome => ({ tool: outcome.tool, summary: outcome.summary }))).map(item => JSON.parse(JSON.stringify(item)) as { tool: string; summary: Record<string, unknown> });
  // The previous answer's data is included only when the question continues it.
  const earlier = !reuse && prior && intent.period.basis === 'conversation' ? prior.summaries.map(item => JSON.parse(JSON.stringify(item)) as { tool: string; summary: Record<string, unknown> }) : [];
  const firstMessage = () => [
    `Question: ${input.prompt}`,
    '',
    'How code interpreted the question (follow it):',
    ...interpretationLines(intent).map(line => `- ${line}`),
    `- ${ANSWER_GUIDE[intent.answerKind] ?? ANSWER_GUIDE.summary}`,
    '',
    `${reuse ? 'Data retrieved earlier in this conversation answers this question (its cite keys remain valid)' : 'Data retrieved by code for this question'}:`,
    JSON.stringify(retrieved),
    ...(earlier.length ? ['', 'Data from the previous answer in this conversation (cite keys remain valid):', JSON.stringify(earlier)] : []),
    '',
    'Answer from this data. Call a tool only if the question needs data that is not included.',
  ].join('\n');
  const messages: Anthropic.MessageParam[] = [...conversation, { role: 'user', content: firstMessage() }];
  let firstIndex = messages.length - 1;
  const tools = [...(intent.sources.selected.includes('gsc') || !intent.sources.selected.includes('semrush') ? GSC_AI_TOOLS : []), ...(intent.sources.selected.includes('semrush') ? [SEMRUSH_AI_TOOL] : [])] as unknown as Anthropic.Tool[];
  // Tool results added in the latest round, which may be shortened to fit the input limit.
  let pending: { block: Anthropic.ToolResultBlockParam; summary: Record<string, unknown> }[] = [];

  for (let round = 0; round < maxRounds; round += 1) {
    const finalRound = round === maxRounds - 1;
    // On the last permitted round, tools stay defined (so earlier tool blocks remain valid) but Claude must answer.
    // Thinking off: code does every calculation and Claude only interprets cited facts, so the whole output
    // budget goes to the answer (Haiku 5.5 otherwise thinks by default and hidden thinking counts against max_tokens).
    const request: Anthropic.MessageCreateParamsNonStreaming = { model, max_tokens: maxOutput, system, messages, tools, tool_choice: finalRound ? { type: 'none' } : { type: 'auto' }, thinking: { type: 'disabled' } } as Anthropic.MessageCreateParamsNonStreaming;
    const { max_tokens: _maxTokens, ...countable } = request;
    // Free endpoint: counts system prompt, tool definitions, conversation and tool results.
    let counted = (await client.messages.countTokens(countable as Anthropic.MessageCountTokensParams)).input_tokens;
    // Too large: the least relevant input goes first — earlier exchanges, then the previous answer's data.
    if (Number.isFinite(counted) && counted > maxInput && round === 0 && (firstIndex > 0 || earlier.length)) {
      if (firstIndex > 0) { messages.splice(0, firstIndex); firstIndex = 0; } else earlier.splice(0);
      messages[firstIndex] = { role: 'user', content: firstMessage() };
      counted = (await client.messages.countTokens(countable as Anthropic.MessageCountTokensParams)).input_tokens;
      if (counted > maxInput && earlier.length) {
        earlier.splice(0);
        messages[firstIndex] = { role: 'user', content: firstMessage() };
        counted = (await client.messages.countTokens(countable as Anthropic.MessageCountTokensParams)).input_tokens;
      }
    }
    // Still too large: shorten the longest lists Claude reads (never the datasets shown to the user) and count again
    // (counting is free). Fail only if it cannot fit.
    while (Number.isFinite(counted) && counted > maxInput && shortenSummaries([...pending.map(item => item.summary), ...retrieved.map(item => item.summary), ...earlier.map(item => item.summary)])) {
      for (const item of pending) item.block.content = JSON.stringify(item.summary);
      messages[firstIndex] = { role: 'user', content: firstMessage() };
      telemetry.shortenedForTokenLimit += 1;
      counted = (await client.messages.countTokens(countable as Anthropic.MessageCountTokensParams)).input_tokens;
    }
    telemetry.countedInputTokens.push(counted);
    if (!Number.isFinite(counted) || counted > maxInput) {
      // Diagnostics only: which tools produced the input (no metric values).
      console.warn('[claude] oversized input', JSON.stringify({ counted, maxInput, round, toolCalls: telemetry.toolCalls.map(call => ({ name: call.name, input: call.input, summaryChars: call.summaryChars })) }));
      throw new OversizedInputError(counted, maxInput);
    }
    const reservation = await reserveAnthropicCall(interaction, model, counted, maxOutput);
    telemetry.rounds += 1;
    let response: Anthropic.Message;
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
      try { response = await client.messages.create(request, { signal: controller.signal }); } finally { clearTimeout(timer); }
    } catch (error) {
      await settleSafely(interaction, reservation, classifyAnthropicFailure(error));
      throw error;
    }
    await settleSafely(interaction, reservation, { kind: 'success', usage: response.usage });

    const toolUses = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
    const text = response.content.filter((block): block is Anthropic.TextBlock => block.type === 'text').map(block => block.text).join('\n').trim();
    if ((response.stop_reason as string) === 'refusal') throw new Error('Claude declined this request.');
    if (!toolUses.length || response.stop_reason !== 'tool_use') {
      if (response.stop_reason === 'max_tokens' && !text) throw new Error('Claude response exceeded the output limit.');
      if (response.stop_reason === 'max_tokens') { telemetry.outputCutOff = true; return finish(text, true); }
      return finish(text, false);
    }
    messages.push({ role: 'assistant', content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    pending = [];
    for (const call of toolUses) {
      // Claude's tool input is constrained to the interpreted question (count, sort, filters, period).
      const { input: constrained, adjusted } = constrainToolInput(call.name, call.input, intent);
      telemetry.toolInputAdjustments.push(...adjusted);
      try {
        const outcome = await session.execute(call.name, constrained);
        if (outcome.duplicate) {
          telemetry.toolCalls.push({ name: call.name, input: outcome.input, ok: true, gscRequests: 0, cacheHits: 1, recordsRetrieved: 0, recordsSentToClaude: 0, summaryChars: 0, duplicate: true });
          results.push({ type: 'tool_result', tool_use_id: call.id, content: 'This data was already retrieved for this question and is included above; answer from it.' });
          continue;
        }
        const content = JSON.stringify(outcome.summary);
        telemetry.toolCalls.push({ name: call.name, input: outcome.input, ok: true, gscRequests: outcome.gscRequests, cacheHits: outcome.cacheHits, recordsRetrieved: outcome.recordsRetrieved, recordsSentToClaude: outcome.recordsSentToClaude, summaryChars: content.length });
        const block: Anthropic.ToolResultBlockParam = { type: 'tool_result', tool_use_id: call.id, content };
        results.push(block); pending.push({ block, summary: outcome.summary });
      } catch (error) {
        // Validation errors are returned to Claude; data-source failures stop the interaction.
        if (!(error instanceof ToolInputError)) throw error;
        telemetry.toolCalls.push({ name: call.name, input: constrained, ok: false, error: error.message, gscRequests: 0, cacheHits: 0, recordsRetrieved: 0, recordsSentToClaude: 0, summaryChars: 0 });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: `Invalid tool input: ${error.message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error(FALLBACK_MESSAGE);
  }

  async function finish(text: string, cutOff: boolean): Promise<ClaudeAnswer> {
    const answeredFromContext = reuse && !session.outcomes.length;
    const outcomes = reuse ? [...prior!.outcomes, ...session.outcomes] : session.outcomes;
    const search = [...outcomes].reverse().find(outcome => outcome.tool === 'gsc_search_performance');
    const rendered = renderNarrative(text, session.evidence, (search ?? outcomes[0]).range, { allowedNumbers: input.prompt.match(/(?<![\d.,])\d+(?![\d.,%])/g) ?? [] });
    const ungrounded = [...new Set([...rendered.issues.uncitedNumbers, ...rendered.issues.unknownCitations])];
    const snapshot = await budgetSnapshot().catch(() => ({ remainingUsd: 0, spentUsd: 0, uncertainUsd: 0, capUsd: 0 }));
    Object.assign(telemetry, {
      paidCalls: interaction.paidCalls, inputTokens: interaction.inputTokens, outputTokens: interaction.outputTokens, costUsd: interaction.actualUsd, durationMs: now() - started,
      gscRequests: session.log.requests, gscCacheHits: session.log.cacheHits, recordsRetrieved: session.log.rowsRetrieved,
      recordsSentToClaude: session.outcomes.reduce((sum, outcome) => sum + outcome.recordsSentToClaude, 0), ungroundedNumbers: ungrounded,
      context: { ...telemetry.context, answeredFromContext },
      citations: rendered.citations.length, narrativeIssues: rendered.issues, rawNarrative: text,
      budget: { interactionLimitUsd: interaction.maxUsd, remainingUsd: snapshot.remainingUsd, spentUsd: snapshot.spentUsd, uncertainUsd: snapshot.uncertainUsd, capUsd: snapshot.capUsd },
    });
    const deck = buildDeck(outcomes, rendered, input.prompt, grain, [], { reused: answeredFromContext, shortened: telemetry.ai === 'used' && telemetry.shortenedForTokenLimit > 0, intent, cutOff, ai: telemetry.ai });
    const datasets = [...saveShownTables(deck, input.owner, session.log.requests), ...orderedDatasets(outcomes)].map(dataset => describeDataset(dataset));
    const contextId = saveContext({ owner: input.owner, prompt: input.prompt, range: intent.period.range, outcomes, evidence: session.evidence.all(), summaries: reuse ? prior!.summaries : session.outcomes.map(outcome => ({ tool: outcome.tool, summary: outcome.summary })), intent, primaryKey, deck });
    return { deck, text: deck.answer ?? rendered.text, datasets, telemetry, contextId };
  }
}

const brief = (text: string, max: number) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`; };

function gapFor(error: unknown): AiGap {
  if (error instanceof BudgetBlockedError) return 'budget';
  if (error instanceof OversizedInputError) return 'input_limit';
  return isAnthropicCreditError(error) ? 'credit' : 'failed';
}

/** A period the data source cannot serve, in plain words. */
function periodMessage(range: Range, reason: string) {
  const cutoff = cutoffDate();
  if (/16 months/.test(reason) || range.start < cutoff) return `Google Search Console keeps about 16 months of data, so ${formatRange(range)} can't be shown in full. Please choose a more recent or shorter period.`;
  return `Search Console data is available through ${formatRange({ start: cutoff, end: cutoff })}, so ${formatRange(range)} can't be shown yet.`;
}

/**
 * A paid answer is still shown when its cost cannot be recorded: the reservation stays counted in full,
 * and the next paid request is blocked until the ledger works again.
 */
async function settleSafely(...args: Parameters<typeof settleAnthropicCall>) {
  try { await settleAnthropicCall(...args); } catch (error) { console.error('[claude] cost could not be recorded; the reservation is kept:', error instanceof BudgetBlockedError ? error.reason : 'ledger error'); }
}

/**
 * Every table shown with the answer has a CSV with the same rows: tables built from totals, periods or
 * page movements are stored here, and the default download becomes exactly the tables on screen.
 */
function saveShownTables(deck: ResolvedDeck, owner: string, gscRequests: number): StoredDataset[] {
  const saved: StoredDataset[] = [];
  const shown: string[] = [];
  for (const index of deck.layout?.primary ?? []) {
    const slide = deck.slides[index];
    if (slide?.type !== 'data_table') continue;
    if (!slide.datasetId) {
      const { columns, rows } = slide.exportTable ?? slide;
      const dataset = saveDataset({ owner, kind: 'shown_table', role: 'result', title: slide.title, range: { start: deck.range.from, end: deck.range.to }, columns: columns as DatasetColumn[], rows, coverage: { rows: rows.length, gscRequests, truncated: false, note: slide.note ?? '' } });
      slide.datasetId = dataset.id; saved.push(dataset);
    }
    shown.push(slide.datasetId);
  }
  if (shown.length && deck.datasets) deck.datasets = { ...deck.datasets, result: shown };
  return saved;
}

/** Result datasets first (exactly what was asked), then supporting, then complete datasets; each once. */
function orderedDatasets(outcomes: readonly ToolOutcome[]): StoredDataset[] {
  const all = new Map<string, StoredDataset>();
  for (const outcome of outcomes) for (const dataset of outcome.datasets) all.set(dataset.id, dataset);
  const rank = (dataset: StoredDataset) => dataset.role === 'result' ? 0 : dataset.role === 'full' ? 2 : 1;
  return [...all.values()].sort((a, b) => rank(a) - rank(b));
}

export const ISSUE_TITLE: Record<AskIssue['kind'], string> = { ambiguous: 'A little more detail', unsupported: 'Outside this data', invalid_period: 'Check the dates', period_unavailable: 'Period not available', source_unavailable: 'Source not connected' };

/** Answers that need no AI request: a source that is not connected, or a question that needs clarifying. */
function directAnswer(input: ClaudeRequest, intent: QueryIntent, telemetry: ClaudeTelemetry, contextId: string, started: number, now: () => number): ClaudeAnswer {
  const client = loadClientConfig(intent.client.id);
  const connected = Object.entries(client.sources).filter(([, source]) => source.status !== 'not_connected').map(([, source]) => source.label);
  const answer = intent.clarification ?? [
    `${intent.sources.unavailable.map(item => item.label).join(' and ') || 'The requested source'} ${intent.sources.unavailable.length > 1 ? 'are' : 'is'} not connected for ${client.name}, so this question can't be answered from that source.`,
    `Available data: ${connected.join(' and ')}.`,
  ].join(' ');
  telemetry.durationMs = now() - started;
  const range = intent.period.range;
  const deck: ResolvedDeck = {
    title: deckTitle(input.prompt), subtitle: intent.clarification ? ISSUE_TITLE[intent.issue?.kind ?? 'ambiguous'] : ISSUE_TITLE.source_unavailable, range: { from: range.start, to: range.end }, comparisonRange: null, rangeLabel: intent.period.label, granularity: 'month', compare: 'none', slides: [], sections: [],
    spec: { title: deckTitle(input.prompt), range: { from: range.start, to: range.end }, granularity: 'month', compare: 'none', slides: [] } as unknown as DeckSpec,
    dataStatus: { sources: [], sampleMetrics: [] }, answerKind: intent.clarification ? 'clarification' : 'unavailable', answer, findings: [], recommendations: [],
    context: answerContext(intent, null), details: [], layout: { primary: [], sections: [] }, datasets: { result: [], full: [] },
    issue: intent.issue ?? { kind: 'ambiguous', suggestions: [] },
  };
  return { deck, text: answer, datasets: [], telemetry, contextId };
}

function answerContext(intent: QueryIntent | null, outcomes: readonly ToolOutcome[] | null, range?: Range, comparisonLabel?: string | null): AnswerContext {
  const client = loadClientConfig(intent?.client.id ?? DEFAULT_CLIENT_ID);
  const used = outcomes ? [...new Set(outcomes.map(outcome => outcome.tool === 'semrush_snapshot' ? 'semrush' : 'gsc'))] : intent?.sources.selected ?? [];
  const period = range ?? intent?.period.range ?? { start: '', end: '' };
  return {
    client: client.name,
    sources: used.map(id => id === 'semrush' ? 'Semrush (estimates)' : client.sources[id]?.label ?? 'Google Search Console'),
    period: period.start ? businessPeriod(period) : '', periodDates: period.start ? formatRange(period) : '',
    comparison: comparisonLabel ?? null, filters: intent ? describeFilters(intent.filters) : [], description: intent?.description ?? '',
  };
}

// ---------------------------------------------------------------- grounding

/**
 * Legacy check: figures in a narrative that cannot be matched (within display
 * rounding) to a number in the tool results. Small bare integers and years are
 * not checked. Citation rendering (renderNarrative) is the primary check now.
 */
export function findUngroundedNumbers(text: string, values: readonly number[]): string[] {
  const pattern = /(?<![\w.\-/])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(\s?%|\s?[kKmM](?![a-zA-Z]))?/g;
  const absolute = values.map(Math.abs);
  const unmatched: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const [raw, whole, decimals = '', suffixRaw = ''] = match;
    const suffix = suffixRaw.trim().toLowerCase();
    const after = text.slice((match.index ?? 0) + raw.length, (match.index ?? 0) + raw.length + 1);
    if (after === '-' || /\d{4}-\d{2}/.test(text.slice(match.index ?? 0, (match.index ?? 0) + 7))) continue; // part of a date
    const base = Number(`${whole.replace(/,/g, '')}${decimals ? `.${decimals}` : ''}`);
    const multiplier = suffix === 'k' ? 1_000 : suffix === 'm' ? 1_000_000 : 1;
    const value = base * multiplier;
    const significant = Boolean(decimals) || whole.includes(',') || suffix !== '' || base >= 100;
    if (!significant || (!decimals && !suffix && !whole.includes(',') && base >= 1990 && base <= 2100)) continue;
    const halfUnit = (decimals ? 0.5 * 10 ** -decimals.length : 0.5) * multiplier;
    const tolerance = Math.max(halfUnit, Math.abs(value) * 0.005) + 1e-9;
    if (!absolute.some(candidate => Math.abs(candidate - value) <= tolerance)) unmatched.push(raw.trim());
  }
  return [...new Set(unmatched)];
}

// ---------------------------------------------------------------- deck

const GSC_KEYS = ['gsc_clicks', 'gsc_impressions', 'gsc_ctr', 'gsc_position'];
function totalsFor(data: SearchPerformanceDeckData): MetricTotal[] {
  const pairs: [string, number, number | null][] = [
    ['gsc_clicks', data.totals.clicks, data.previousTotals?.clicks ?? null],
    ['gsc_impressions', data.totals.impressions, data.previousTotals?.impressions ?? null],
    ['gsc_ctr', data.totals.ctr * 100, data.previousTotals ? data.previousTotals.ctr * 100 : null],
    ['gsc_position', data.totals.position, data.previousTotals?.position ?? null],
  ];
  return pairs.map(([key, current, previous]) => ({ key, current, previous, pctChange: previous ? ((current - previous) / previous) * 100 : null, perPeriod: current, goalProgress: null }));
}

/** Shortens a prompt for use as a title at a word boundary, with an ellipsis. */
export function deckTitle(prompt: string, max = 120) {
  const text = prompt.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).replace(/[\s,;:.-]+$/, '')}…`;
}

const n0 = (value: number) => Math.round(value).toLocaleString('en-US');
/** Plain-language change from previous to current: "5.9% lower", "0.05 pp higher", "0.06 positions worse". */
export function changeWords(unit: 'count' | 'percent' | 'position', current: number, previous: number) {
  const evidence = (value: number, kind: 'percent_change' | 'percentage_points' | 'position_change') => formatEvidence({ value, unit: kind } as Evidence);
  if (unit === 'position') return evidence(current - previous, 'position_change');
  if (unit === 'percent') return evidence(current - previous, 'percentage_points');
  return previous ? evidence(((current - previous) / previous) * 100, 'percent_change') : 'not comparable (previous value is 0)';
}
const weekLabel = (week: WeekRow) => formatRange({ start: week.first, end: week.last }).replace(/, \d{4}$/, '');
const METRIC_WORD: Record<string, string> = { clicks: 'clicks', impressions: 'impressions', ctr: 'CTR', position: 'average position', click_change: 'click change', position_change: 'position change' };
const monthName = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatMetric = (metric: string, row: ResultRow) => metric === 'ctr' ? `${row.ctr.toFixed(2)}%` : metric === 'position' ? (row.position === null ? '—' : row.position.toFixed(2)) : metric === 'click_change' ? n0(row.clickChange ?? 0) : n0(metric === 'impressions' ? row.impressions : row.clicks);

/**
 * Key figures generated by code from the tool results, never by the model, each
 * with its period (and comparison period) stated explicitly. Shown in the report details.
 */
export function verifiedFigures(outcomes: readonly ToolOutcome[]): string | null {
  const lines: string[] = [];
  const search = [...outcomes].reverse().find(outcome => outcome.deckData?.kind === 'search_performance');
  if (search) lines.push(...searchFigures(search));
  for (const outcome of outcomes) {
    const data = outcome.deckData;
    if (data?.kind === 'keyword_rankings') {
      lines.push(`Keywords, ${describePeriod(outcome.range)}: ${n0(data.observed)} observed queries${data.matching !== data.observed ? `, ${n0(data.matching)} matching the request` : ''}.${data.distributionIncluded ? ` Average position ${data.buckets.map(bucket => `${bucket.bucket}: ${n0(bucket.count)}`).join(' · ')} · exact position 1: ${n0(data.exactPositionOne)}.` : ''}`);
      if (data.top.length) lines.push(`Top keywords by ${METRIC_WORD[data.sortBy] ?? data.sortBy}: ${data.top.slice(0, 5).map(row => `"${row.label}" ${formatMetric(data.sortBy, row)}`).join('; ')}.`);
    } else if (data?.kind === 'breakdown') {
      const name = data.dimension === 'searchAppearance' ? 'search appearance' : data.dimension;
      const shown = data.rows.slice(0, data.dimension === 'device' ? data.rows.length : 5);
      lines.push(`Clicks by ${name}, ${describePeriod(outcome.range)}${data.rows.length > shown.length ? ` (top ${shown.length} of ${data.rows.length})` : ''}: ${shown.map(row => `${row.label} ${n0(row.clicks)} (${row.clickShare.toFixed(2)}% of clicks)`).join(' · ')}. Shares are of the returned ${name} rows.`);
    } else if (data?.kind === 'page_performance') {
      if (data.top.length) lines.push(`Pages, ${describePeriod(outcome.range)}, by ${METRIC_WORD[data.sortBy] ?? data.sortBy}: ${data.top.slice(0, 3).map(row => `${row.label} ${formatMetric(data.sortBy, row)}`).join('; ')}.`);
      if (outcome.comparison && data.comparison) { const gain = data.gainers[0]; const loss = data.losers[0]; lines.push(`Pages vs the ${outcome.comparison.label}: ${n0(data.gainingPages)} gained clicks, ${n0(data.losingPages)} lost clicks.${gain ? ` Largest gain: ${gain.page} (+${n0(gain.change)}).` : ''}${loss ? ` Largest loss: ${loss.page} (${n0(loss.change)}).` : ''}`); }
    } else if (data?.kind === 'semrush_snapshot') {
      lines.push(`Semrush estimates (${data.period ? monthName(data.period) : `snapshot of ${data.retrievedAt.slice(0, 10)}`}): ${data.aggregate.map(item => `${item.label} ${item.value === null ? '—' : n0(item.value)}`).join(' · ')}.`);
    }
  }
  return lines.length ? lines.join('\n') : null;
}

function searchFigures(search: ToolOutcome): string[] {
  const data = search.deckData as SearchPerformanceDeckData;
  const t = data.totals;
  const lines = [`${describePeriod(search.range)}: ${n0(t.clicks)} clicks · ${n0(t.impressions)} impressions · CTR ${(t.ctr * 100).toFixed(2)}% · average position ${t.position.toFixed(2)} (lower is better).`];
  if (data.previousTotals && data.comparison) {
    const p = data.previousTotals;
    lines.push(`Compared with the ${data.comparison.label}: clicks ${n0(p.clicks)} (now ${changeWords('count', t.clicks, p.clicks)}), impressions ${n0(p.impressions)} (now ${changeWords('count', t.impressions, p.impressions)}), CTR ${(p.ctr * 100).toFixed(2)}% (now ${changeWords('percent', t.ctr * 100, p.ctr * 100)}), average position ${p.position.toFixed(2)} (now ${changeWords('position', t.position, p.position)}).`);
  }
  const months = data.monthly ?? [];
  if (months.length > 1) {
    const label = (month: MonthRow) => periodLabel(month, 'month');
    lines.push(`Monthly clicks: ${months.map(month => `${label(month)}${month.complete ? '' : ` [partial: ${month.days} of ${month.daysInMonth} days]`} ${n0(month.clicks)}`).join('; ')}.`);
    const facts = trendFacts(months, data.trend, 'month');
    if (facts) {
      const byMetric = Object.fromEntries(facts.metrics.map(item => [item.metric, item]));
      const span = (metric: 'clicks' | 'impressions' | 'ctr' | 'position', format: (row: WeekRow) => string) => `${format(byMetric[metric].lowest)} (${periodLabel(byMetric[metric].lowest, 'month')}) to ${format(byMetric[metric].highest)} (${periodLabel(byMetric[metric].highest, 'month')})`;
      lines.push(`Full-month ranges: clicks ${span('clicks', row => n0(row.clicks))}; impressions ${span('impressions', row => n0(row.impressions))}; CTR ${span('ctr', row => `${(row.ctr * 100).toFixed(2)}%`)}; average position ${span('position', row => row.position.toFixed(2))}.`);
      const strip = (pattern: string) => pattern.replace(/ between full months \(.*\)$/, '');
      lines.push(`Month over month (${facts.span.label}): clicks ${strip(byMetric.clicks.pattern)}; impressions ${strip(byMetric.impressions.pattern)}; CTR ${strip(byMetric.ctr.pattern)}; average position ${strip(byMetric.position.pattern)}.`);
    }
    if (months.length > 3) return lines;
  }
  if (data.weekly.length) {
    lines.push(`Weekly clicks (Monday–Sunday weeks): ${data.weekly.map(week => `${weekLabel(week)}${week.complete ? '' : ` [partial: ${week.days} of 7 days]`} ${n0(week.clicks)}`).join('; ')}.`);
    const facts = trendFacts(data.weekly, data.trend);
    if (facts) {
      const byMetric = Object.fromEntries(facts.metrics.map(item => [item.metric, item]));
      const range = (metric: 'clicks' | 'impressions' | 'ctr' | 'position', format: (week: WeekRow) => string) => `${format(byMetric[metric].lowest)} (${weekLabel(byMetric[metric].lowest)}) to ${format(byMetric[metric].highest)} (${weekLabel(byMetric[metric].highest)})`;
      lines.push(`Full-week ranges: clicks ${range('clicks', week => n0(week.clicks))}; impressions ${range('impressions', week => n0(week.impressions))}; CTR ${range('ctr', week => `${(week.ctr * 100).toFixed(2)}%`)}; average position ${range('position', week => week.position.toFixed(2))}.`);
      lines.push(`Week over week (${facts.span.label}): clicks ${byMetric.clicks.pattern.replace(/ between full weeks \(.*\)$/, '')}; impressions ${byMetric.impressions.pattern.replace(/ between full weeks \(.*\)$/, '')}; CTR ${byMetric.ctr.pattern.replace(/ between full weeks \(.*\)$/, '')}; average position ${byMetric.position.pattern.replace(/ between full weeks \(.*\)$/, '')}.`);
      if (facts.weekdayWeekend) lines.push(`Daily clicks ${facts.weekdayWeekend.text}; average ${n0(facts.weekdayWeekend.weekdayAvg)} per weekday vs ${n0(facts.weekdayWeekend.weekendAvg)} per weekend day.`);
    }
  }
  return lines;
}

// ---------------------------------------------------------------- narrative presentation

export type PresentedNarrative = { answer: string; findings: string[]; recommendations: string[]; omitted: number; qualified: number };
const HEADING = /^\s*(?:#{1,4}\s*)?(?:\*\*|__)?\s*(key findings|findings|key observations|observations|insights|analysis|recommendations|recommended actions|next steps|executive summary|summary|direct answer|answer)\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
/** An inline label before the answer ("Direct answer: …"). */
const ANSWER_LABEL = /^(?:\*\*)?(?:direct answer|answer|executive summary|summary)(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i;
const INLINE_UNVERIFIED = /\[unverified(?: figure)?\]/;
const MARKER = /^(?:\[⚠ unverified[^\]]*\]|\*\(Unverified hypothesis[^)]*\)\*|\*\(Unsupported wording[^)]*\)\*)/;

/**
 * Turns the audited narrative into a clean business answer. Every check still runs
 * (renderNarrative); here a statement that failed it is omitted rather than shown
 * with an audit marker, and an unhedged cause is presented as a possible explanation.
 */
export function presentNarrative(text: string): PresentedNarrative {
  const out: PresentedNarrative = { answer: '', findings: [], recommendations: [], omitted: 0, qualified: 0 };
  const answer: string[] = [];
  let target: 'answer' | 'findings' | 'recommendations' = 'answer';
  const clean = (line: string) => {
    const pieces = line.split(/\s+(?=\[⚠ unverified|\*\(Unverified hypothesis|\*\(Unsupported wording)|(?<=[.!?]["”]?)\s+(?=[A-Z*(\[“"])/);
    const kept: (string | null)[] = [];
    for (const piece of pieces) {
      const marker = piece.match(MARKER);
      if (marker) {
        const last = kept.length - 1;
        if (last >= 0 && kept[last] !== null) {
          if (/Unverified hypothesis/.test(marker[0])) { kept[last] = `Possible explanation (not confirmed by the data): ${kept[last]!.replace(/^./, c => c.toLowerCase())}`; out.qualified += 1; }
          else { kept[last] = null; out.omitted += 1; }
        }
        const rest = piece.slice(marker[0].length).trim();
        if (rest) kept.push(INLINE_UNVERIFIED.test(rest) ? (out.omitted += 1, null) : rest);
        continue;
      }
      if (INLINE_UNVERIFIED.test(piece)) { kept.push(null); out.omitted += 1; continue; }
      kept.push(piece);
    }
    return kept.filter((piece): piece is string => Boolean(piece && piece.trim())).join(' ').trim();
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = raw.match(HEADING);
    if (heading) { const word = heading[1].toLowerCase(); target = /recommend|next steps/.test(word) ? 'recommendations' : /summary|answer/.test(word) ? 'answer' : 'findings'; continue; }
    const bullet = raw.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    const line = clean((bullet ? bullet[1] : raw).trim().replace(ANSWER_LABEL, '').replace(/^[a-z]/, c => c.toUpperCase()));
    if (!line) { if (!bullet && target === 'answer' && answer.length && answer[answer.length - 1] !== '') answer.push(''); continue; }
    if (target === 'answer' && !bullet) answer.push(line);
    else if (target === 'answer') out.findings.push(line);
    // An explanation written after the recommendations is a finding, not an action.
    else if (!bullet && /^possible explanation/i.test(line)) out.findings.push(line);
    else out[target].push(line);
  }
  out.answer = answer.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!out.answer && out.findings.length) out.answer = out.findings.shift()!;
  return out;
}

// ---------------------------------------------------------------- deck

export type NarrativeInput = string | RenderedNarrative;
type DeckOptions = { reused?: boolean; shortened?: boolean; intent?: QueryIntent | null; cutOff?: boolean; ai?: ClaudeTelemetry['ai'] };
type Group = 'primary' | 'kpis' | 'charts' | 'supporting';
const SORT_COLUMN: Record<string, string> = { clicks: 'clicks', impressions: 'impressions', ctr: 'ctr_pct', position: 'avg_position', click_change: 'click_change', position_change: 'position_change' };

function inferKind(outcomes: readonly ToolOutcome[]): string {
  const kinds = new Set(outcomes.map(outcome => outcome.deckData?.kind));
  if (kinds.has('semrush_snapshot') && kinds.size > 1) return 'report';
  const search = outcomes.find(outcome => outcome.deckData?.kind === 'search_performance')?.deckData as SearchPerformanceDeckData | undefined;
  if (kinds.has('keyword_rankings') || kinds.has('page_performance') || kinds.has('semrush_snapshot')) return 'ranking';
  if (kinds.has('breakdown')) return 'breakdown';
  if (search?.previousTotals) return 'comparison';
  if ((search?.monthly.length ?? 0) > 2) return 'history';
  return 'summary';
}

function resultTable(dataset: StoredDataset, sortBy: string | null, note?: string): Extract<ResolvedSlide, { type: 'data_table' }> & { section: 'traffic'; sectionLabel: string; sectionIndex: string } {
  const highlight = sortBy ? SORT_COLUMN[sortBy] : null;
  const columns: TableColumn[] = dataset.columns.filter(column => !column.exportOnly).map(column => ({ ...column, ...(column.key === highlight ? { highlight: true } : {}) }));
  return { section: 'traffic', sectionLabel: 'Traffic', sectionIndex: '03', type: 'data_table', title: dataset.title, columns, rows: dataset.rows.slice(0, 100), totalRows: dataset.rows.length, datasetId: dataset.id, note: note ?? dataset.coverage.note };
}

export function buildDeck(outcomes: readonly ToolOutcome[], narrative: NarrativeInput, prompt: string, grain: 'day' | 'week' | 'month', ungrounded: string[] = [], options: DeckOptions = {}): ResolvedDeck {
  const intent = options.intent ?? null;
  const search = [...outcomes].reverse().find(outcome => outcome.deckData?.kind === 'search_performance');
  const primaryOutcome = search ?? outcomes[0];
  const range = intent?.period.range ?? primaryOutcome.range;
  const searchData = search?.deckData as SearchPerformanceDeckData | undefined;
  const comparison = searchData?.previousTotals ? searchData.comparison : (outcomes.find(outcome => outcome.comparison)?.comparison ?? null);
  const compare = comparison ? (comparison.kind === 'previous_year' ? 'prev_year' : 'prev_period') : 'none';
  const rendered = typeof narrative === 'string' ? { text: narrative, issues: { ...EMPTY_ISSUES, uncitedNumbers: ungrounded }, citations: [] } : narrative;
  const presented = presentNarrative(rendered.text);
  const kind = intent?.answerKind ?? inferKind(outcomes);
  const section = { section: 'traffic' as const, sectionLabel: 'Traffic', sectionIndex: '03' };
  const slides: ResolvedSlide[] = [];
  const groups: Record<Group, number[]> = { primary: [], kpis: [], charts: [], supporting: [] };
  const add = (group: Group, slide: ResolvedSlide) => { slides.push(slide); groups[group].push(slides.length - 1); };
  const spec: DeckSpec = { title: deckTitle(prompt), subtitle: intent?.description ?? '', range: { from: range.start, to: range.end }, granularity: searchData ? 'day' : grain, compare, slides: [{ type: 'insights', title: 'Analysis', metrics: GSC_KEYS }] };
  const notices: string[] = [];

  for (const outcome of outcomes) {
    const data = outcome.deckData;
    const result = outcome.datasets.find(dataset => dataset.role === 'result');
    if (data?.kind === 'search_performance') {
      const totals = totalsFor(data);
      const months = data.monthly ?? [];
      const showKpis = kind === 'metric' || kind === 'history' || kind === 'report' || ((kind === 'ranking' || kind === 'breakdown' || kind === 'distribution') && outcome === search);
      if (kind === 'summary' || kind === 'comparison' || kind === 'report') {
        // The requested table: property totals (with the comparison period when asked).
        const prev = data.previousTotals;
        const columns: TableColumn[] = [{ key: 'metric', label: 'Metric', type: 'text', width: 'label' }, { key: 'current', label: describePeriod(outcome.range), type: 'text', align: 'right' }, ...(prev && data.comparison ? [{ key: 'previous', label: describePeriod(data.comparison.range), type: 'text' as const, align: 'right' as const }, { key: 'change', label: 'Change', type: 'text' as const, align: 'right' as const }] : [])];
        const metricRows: [string, number, number | null, 'count' | 'percent' | 'position', (v: number) => string][] = [
          ['Clicks', data.totals.clicks, prev?.clicks ?? null, 'count', n0], ['Impressions', data.totals.impressions, prev?.impressions ?? null, 'count', n0],
          ['CTR', data.totals.ctr * 100, prev ? prev.ctr * 100 : null, 'percent', v => `${v.toFixed(2)}%`], ['Average position', data.totals.position, prev?.position ?? null, 'position', v => v.toFixed(2)],
        ];
        // The download keeps exact numbers; CTR is in percent and its change in percentage points.
        const exportTable = { columns: [{ key: 'metric', label: 'Metric', type: 'text' as const }, { key: 'current', label: describePeriod(outcome.range), type: 'number' as const }, ...(prev && data.comparison ? [{ key: 'previous', label: describePeriod(data.comparison.range), type: 'number' as const }, { key: 'change', label: 'Change', type: 'number' as const }, { key: 'change_pct', label: 'Change %', type: 'number' as const }] : [])], rows: metricRows.map(([label, current, previous, unit]) => ({ metric: unit === 'percent' ? `${label} (%)` : label, current, ...(previous !== null && prev ? { previous, change: current - previous, change_pct: previous ? ((current - previous) / previous) * 100 : null } : {}) })) };
        add('primary', { ...section, type: 'data_table', title: kind === 'comparison' && prev ? 'Period comparison' : 'Search performance', subtitle: kind === 'report' ? 'Google Search Console' : undefined, columns, exportTable, totalRows: 4, rows: metricRows.map(([label, current, previous, unit, format]) => ({ metric: label, current: format(current), ...(previous !== null && prev ? { previous: format(previous), change: changeWords(unit, current, previous) } : {}) })), note: 'Property-level totals. Average position: lower is better.' });
      }
      if (kind === 'history') {
        const useMonths = months.length > 1 && grain !== 'day' && grain !== 'week';
        const periods = useMonths ? months.map(month => ({ label: `${periodLabel(month, 'month')}${month.complete ? '' : ` (partial: ${month.days} of ${month.daysInMonth} days)`}`, row: month })) : grain === 'day' ? data.trend.map(day => ({ label: formatRange({ start: day.date, end: day.date }), row: day })) : data.weekly.map(week => ({ label: `${weekLabel(week)}${week.complete ? '' : ` (partial: ${week.days} of 7 days)`}`, row: week }));
        add('primary', { ...section, type: 'data_table', title: useMonths ? 'Monthly performance' : grain === 'day' ? 'Daily performance' : 'Weekly performance', columns: [{ key: 'period', label: useMonths ? 'Month' : grain === 'day' ? 'Day' : 'Week', type: 'text', width: 'label' }, { key: 'clicks', label: 'Clicks', type: 'integer' }, { key: 'impressions', label: 'Impressions', type: 'integer' }, { key: 'ctr_pct', label: 'CTR', type: 'percent' }, { key: 'avg_position', label: 'Avg position', type: 'position' }], totalRows: periods.length, rows: periods.map(item => ({ period: item.label, clicks: item.row.clicks, impressions: item.row.impressions, ctr_pct: item.row.ctr * 100, avg_position: item.row.position })), note: periods.some(item => /partial/.test(item.label)) ? 'Partial periods cover fewer days and are not directly comparable with full periods.' : undefined });
      }
      if (showKpis) { add('kpis', { ...section, type: 'kpi_tiles', title: 'Key Metrics', subtitle: `${describePeriod(outcome.range)}${data.comparison && data.previousTotals ? ` vs ${data.comparison.label}` : ''}.`, totals }); spec.slides.push({ type: 'kpi_tiles', title: 'Key Metrics', metrics: GSC_KEYS }); }
      // One trend chart at the most useful grain (no duplicate trend charts).
      const monthly = months.length > 2 || (months.length > 1 && grain === 'month' && kind === 'history');
      const series = monthly
        ? months.map(month => ({ period: `${month.month}-01`, label: `${periodLabel(month, 'month')}${month.complete ? '' : '*'}`, detail: `${formatRange({ start: month.first, end: month.last })}${month.complete ? ' (full month)' : ` (partial month: ${month.days} of ${month.daysInMonth} days)`}`, partial: month.complete ? 0 : 1, gsc_clicks: month.clicks, gsc_impressions: month.impressions, gsc_ctr: month.ctr * 100, gsc_position: month.position }))
        : grain === 'week' && data.weekly.length > 1 ? data.weekly.map(week => ({ period: week.weekStart, label: `${weekLabel(week)}${week.complete ? '' : '*'}`, detail: `${formatRange({ start: week.first, end: week.last })}${week.complete ? ' (full week)' : ` (partial week: ${week.days} of 7 days)`}`, partial: week.complete ? 0 : 1, gsc_clicks: week.clicks, gsc_impressions: week.impressions, gsc_ctr: week.ctr * 100, gsc_position: week.position }))
          : data.trend.map(row => ({ period: row.date, gsc_clicks: row.clicks, gsc_impressions: row.impressions, gsc_ctr: row.ctr * 100, gsc_position: row.position }));
      const partials = series.filter(point => 'partial' in point && point.partial === 1).length;
      if (series.length > 1) { add('charts', { ...section, type: 'trend_chart', title: monthly ? 'Monthly trend' : grain === 'week' && data.weekly.length > 1 ? 'Weekly trend' : 'Daily trend', subtitle: `Each metric has its own axis.${partials ? ' Partial periods are marked with hollow markers and cover fewer days.' : ''}`, chart: 'line', indexed: false, metrics: GSC_KEYS, series }); spec.slides.push({ type: 'trend_chart', title: 'Trend', metrics: GSC_KEYS, chart: 'line', indexed: false }); }
      if (data.previousTotals && data.comparison) { add('charts', { ...section, type: 'compare_bars', title: 'Period comparison', subtitle: `${describePeriod(outcome.range)} vs ${data.comparison.label}.`, totals }); spec.slides.push({ type: 'compare_bars', title: 'Period comparison', metrics: GSC_KEYS }); }
    } else if (data?.kind === 'keyword_rankings' || data?.kind === 'page_performance') {
      const keywords = data.kind === 'keyword_rankings';
      if (keywords && kind === 'distribution') {
        add('primary', { ...section, type: 'data_table', title: 'Keywords by average position', columns: [{ key: 'band', label: 'Average position', type: 'text', width: 'label' }, { key: 'keywords', label: 'Keywords', type: 'integer' }, { key: 'share', label: 'Share', type: 'percent' }], totalRows: data.buckets.length, rows: data.buckets.map(bucket => ({ band: bucket.bucket, keywords: bucket.count, share: data.matching ? (bucket.count / data.matching) * 100 : 0 })), note: `${n0(data.matching)} keywords${data.filters.length ? ` matching: ${data.filters.join('; ')}` : ''}; ${n0(data.exactPositionOne)} at exact position 1. Anonymized queries are not included.` });
      } else if (!keywords && intent?.bothDirections && data.comparison && outcome.comparison) {
        // Gainers and losers both asked for: two tables of the requested size, ranked by absolute click change.
        const n = intent.limit ?? 10;
        const columns: TableColumn[] = [{ key: 'rank', label: '#', type: 'integer', width: 'narrow' }, { key: 'page', label: 'Page', type: 'text', width: 'wide' }, { key: 'first', label: describePeriod(outcome.comparison.range).replace(/ \(.*\)$/, ''), type: 'integer' }, { key: 'last', label: describePeriod(outcome.range).replace(/ \(.*\)$/, ''), type: 'integer' }, { key: 'change', label: 'Click change', type: 'integer', highlight: true }, { key: 'changePct', label: 'Change %', type: 'percent' }];
        const table = (title: string, rows: PageDeckData['gainers'], total: number): ResolvedSlide => ({ ...section, type: 'data_table', title, columns, rows: rows.slice(0, n).map((row, index) => ({ rank: index + 1, ...row })), totalRows: Math.min(rows.length, n), note: `${Math.min(rows.length, n)} of ${total.toLocaleString('en-US')} pages, ranked by absolute click change vs ${outcome.comparison!.label}.` });
        add('primary', table(`Top ${n} pages gaining clicks`, data.gainers, data.gainingPages));
        add('primary', table(`Top ${n} pages losing clicks`, data.losers, data.losingPages));
      } else if (result) add(kind === 'report' && !keywords ? 'supporting' : 'primary', resultTable(result, data.sortBy));
      if (keywords && data.distributionIncluded && kind !== 'distribution') add('charts', { ...section, type: 'share_chart', title: 'Keywords by average position', subtitle: `${n0(data.matching)} matching keywords, ${describePeriod(outcome.range)}.`, chart: 'bar', valueLabel: 'Keywords', unit: 'count', rows: data.buckets.map(bucket => ({ label: `Positions ${bucket.bucket}`, value: bucket.count, share: data.matching ? (bucket.count / data.matching) * 100 : 0 })) });
      if (keywords && kind === 'distribution') add('charts', { ...section, type: 'share_chart', title: 'Keywords by average position', subtitle: describePeriod(outcome.range), chart: 'bar', valueLabel: 'Keywords', unit: 'count', rows: data.buckets.map(bucket => ({ label: `Positions ${bucket.bucket}`, value: bucket.count, share: data.matching ? (bucket.count / data.matching) * 100 : 0 })) });
      // The chart shows exactly the records in the table, by the requested metric.
      const chartable = ['clicks', 'impressions', 'ctr', 'click_change'].includes(data.sortBy) && data.top.length > 1 && data.top.length <= 25 && kind !== 'distribution' && !(intent?.bothDirections && !keywords);
      if (chartable && result) {
        const value = (row: ResultRow) => data.sortBy === 'impressions' ? row.impressions : data.sortBy === 'ctr' ? row.ctr : data.sortBy === 'click_change' ? Math.abs(row.clickChange ?? 0) : row.clicks;
        add('charts', { ...section, type: 'share_chart', title: result.title, subtitle: `${describePeriod(outcome.range)}. Same records as the table.`, chart: 'bar', valueLabel: data.sortBy === 'click_change' ? (data.direction === 'asc' ? 'Clicks lost' : 'Clicks gained') : (METRIC_WORD[data.sortBy] ?? data.sortBy).replace(/^./, c => c.toUpperCase()), unit: data.sortBy === 'ctr' ? 'percent' : 'count', rows: data.top.map(row => ({ label: row.label, value: value(row) })) });
      }
      if (outcome.truncated) notices.push(`Search Console returned more ${keywords ? 'keywords' : 'pages'} than the retrieval limit, so the ranking covers the retrieved rows only.`);
    } else if (data?.kind === 'breakdown') {
      if (result) add('primary', resultTable(result, 'clicks'));
      const shown = data.rows.slice(0, data.limit ?? 20);
      const parts = (metric: 'clicks' | 'impressions'): ShareRow[] => data.rows.map(row => ({ label: row.label, value: row[metric], share: metric === 'clicks' ? row.clickShare : row.impressionShare }));
      if (data.dimension === 'device' && data.rows.length <= 6) add('charts', { ...section, type: 'share_chart', title: 'Click share by device', subtitle: describePeriod(outcome.range), chart: 'donut', valueLabel: 'Clicks', unit: 'count', rows: parts('clicks') });
      else if (shown.length > 1) add('charts', { ...section, type: 'share_chart', title: result?.title ?? 'Clicks', subtitle: `${describePeriod(outcome.range)}. Same rows as the table.`, chart: 'bar', valueLabel: 'Clicks', unit: 'count', rows: shown.map(row => ({ label: row.label, value: row.clicks, share: row.clickShare })) });
    } else if (data?.kind === 'semrush_snapshot') {
      const aggregate: ResolvedSlide = { ...section, type: 'data_table', title: 'Semrush estimates', subtitle: data.period ? `Stored snapshot for ${monthName(data.period)}` : `Stored snapshot retrieved ${data.retrievedAt.slice(0, 10)}`, columns: [{ key: 'metric', label: 'Metric', type: 'text', width: 'label' }, { key: 'value', label: 'Estimate', type: 'number' }], totalRows: data.aggregate.length, rows: data.aggregate.map(item => ({ metric: item.label.replace(/ \(Semrush\)| \(Semrush estimate\)/, ''), value: item.value })), note: 'Third-party estimates from Semrush; not comparable with Search Console clicks.' };
      const sample = outcome.datasets[0];
      const keywordsAsked = (outcome.input as { report?: string }).report === 'keywords';
      if (keywordsAsked && sample) { add('primary', resultTable(sample, null)); add('supporting', aggregate); }
      else { add('primary', aggregate); if (sample?.rows.length) add('supporting', resultTable(sample, null)); }
      if (data.coverage !== 'complete') notices.push('Semrush figures are estimates from a stored snapshot with limited coverage.');
    }
  }

  // Answer text: Claude's interpretation with failed statements omitted; a deterministic sentence if nothing remains.
  const answer = presented.answer || fallbackAnswer(kind, outcomes, intent);
  if (options.cutOff) notices.push('The written analysis was cut short; the tables contain the complete results.');
  const details = reportDetails(outcomes, intent, presented, options, range, comparison?.label ?? null);
  if (options.ai && options.ai !== 'used' && options.ai !== 'not_needed') notices.unshift(AI_GAP_NOTICE[options.ai]);
  if (intent?.period.partial) notices.unshift(`${intent.period.requested ? formatRange(intent.period.requested) : intent.period.label} is not fully available yet; figures cover ${formatRange(range)}, the days with final Search Console data.`);
  if (intent?.sources.unavailable.length) notices.push(`${intent.sources.unavailable.map(item => item.label).join(' and ')} ${intent.sources.unavailable.length > 1 ? 'are' : 'is'} not connected, so ${intent.sources.unavailable.length > 1 ? 'they are' : 'it is'} not included.`);
  if (intent) notices.push(...intent.sources.periodGaps);
  notices.push(...outcomes.map(outcome => outcome.comparisonNote ?? '').filter(note => note.startsWith(NO_COMPARISON)));
  const fullIds = outcomes.flatMap(outcome => outcome.datasets.filter(dataset => dataset.role === 'full').map(dataset => dataset.id));
  const resultIds = outcomes.flatMap(outcome => outcome.datasets.filter(dataset => dataset.role === 'result').map(dataset => dataset.id));
  const sources = [...new Set(outcomes.map(outcome => outcome.tool === 'semrush_snapshot' ? 'semrush' : 'gsc'))];
  return {
    title: deckTitle(prompt), subtitle: intent?.description ?? undefined, range: { from: range.start, to: range.end },
    comparisonRange: comparison ? { from: comparison.range.start, to: comparison.range.end } : null,
    ...(comparison ? { comparisonLabel: comparison.label } : {}),
    rangeLabel: describePeriod(range), granularity: spec.granularity, compare, slides,
    sections: [{ key: 'traffic', index: '03', label: 'Traffic', slides: slides.map((_, index) => index) }], spec,
    ...(notices.length ? { notice: [...new Set(notices)].join(' ') } : {}),
    dataStatus: { sources: sources.map(source => ({ source, lastSync: new Date().toISOString() })), sampleMetrics: [] },
    liveReport: { tools: outcomes.map(outcome => ({ tool: outcome.tool, range: outcome.range, comparison: outcome.comparison ? { kind: outcome.comparison.kind, label: outcome.comparison.label, ...outcome.comparison.range } : null, datasets: outcome.datasets.map(dataset => dataset.id) })) },
    ...(intent?.assumption ? { assumption: intent.assumption } : {}),
    answerKind: kind, answer, findings: presented.findings, recommendations: kind === 'metric' ? [] : presented.recommendations,
    context: answerContext(intent, outcomes, range, comparison?.label ?? null), details,
    layout: { primary: groups.primary, sections: [{ key: 'kpis' as const, title: 'Key Metrics', slides: groups.kpis }, { key: 'charts' as const, title: 'Performance Overview', slides: groups.charts }, { key: 'supporting' as const, title: 'Detailed Performance', slides: groups.supporting }].filter(item => item.slides.length) },
    datasets: { result: resultIds, full: fullIds },
  };
}

function fallbackAnswer(kind: string, outcomes: readonly ToolOutcome[], intent: QueryIntent | null): string {
  const search = outcomes.find(outcome => outcome.deckData?.kind === 'search_performance');
  const ranked = outcomes.find(outcome => outcome.deckData?.kind === 'keyword_rankings' || outcome.deckData?.kind === 'page_performance');
  if (ranked && (kind === 'ranking' || kind === 'comparison') && ranked.deckData && 'top' in ranked.deckData && ranked.deckData.top.length) {
    const data = ranked.deckData as KeywordDeckData | PageDeckData;
    return `${intent?.description ?? 'Results'} for ${businessPeriod(ranked.range)}: “${data.top[0].label}” ranks first with ${formatMetric(data.sortBy, data.top[0])} ${data.sortBy === 'position' ? '(average position)' : METRIC_WORD[data.sortBy] ?? ''}.`.replace(/\s+\./, '.');
  }
  if (search && kind === 'metric' && intent?.metrics.length === 1) {
    const { totals: t, previousTotals: p } = search.deckData as SearchPerformanceDeckData; const [metric] = intent.metrics;
    const change = p ? ` That is ${metric === 'ctr' ? changeWords('percent', t.ctr * 100, p.ctr * 100) : changeWords(metric === 'position' ? 'position' : 'count', t[metric], p[metric])} than in ${businessPeriod(search.comparison!.range)}.`.replace(/unchanged( \([^)]*\))? than in/, 'unchanged$1 from') : '';
    const value = metric === 'ctr' ? `a CTR of ${(t.ctr * 100).toFixed(2)}%` : metric === 'position' ? `an average position of ${t.position.toFixed(2)}` : `${n0(t[metric])} ${metric}`;
    return `${loadClientConfig(intent.client.id).name} recorded ${value} in Google Search in ${businessPeriod(search.range)}.${change}`;
  }
  if (search && kind === 'history') {
    const data = search.deckData as SearchPerformanceDeckData; const months = (data.monthly ?? []).filter(month => month.complete);
    if (months.length > 1) { const sorted = [...months].sort((a, b) => b.clicks - a.clicks); const top = sorted[0]; const low = sorted[sorted.length - 1]; return `Monthly clicks were highest in ${periodLabel(top, 'month')} (${n0(top.clicks)}) and lowest in ${periodLabel(low, 'month')} (${n0(low.clicks)}).`; }
  }
  if (search) { const t = (search.deckData as SearchPerformanceDeckData).totals; return `In ${businessPeriod(search.range)}, Google Search Console recorded ${n0(t.clicks)} clicks and ${n0(t.impressions)} impressions (CTR ${(t.ctr * 100).toFixed(2)}%, average position ${t.position.toFixed(2)}).`; }
  const breakdown = outcomes.find(outcome => outcome.deckData?.kind === 'breakdown')?.deckData as BreakdownDeckData | undefined;
  const spread = outcomes.find(outcome => outcome.deckData?.kind === 'keyword_rankings');
  if (spread && kind === 'distribution') { const data = spread.deckData as KeywordDeckData; const top = [...data.buckets].sort((a, b) => b.count - a.count)[0]; if (top && data.matching) return `${n0(data.matching)} keywords appeared in search results in ${businessPeriod(spread.range)}. The largest group, ${n0(top.count)} (${((top.count / data.matching) * 100).toFixed(1)}%), has an average position of ${top.bucket}.`; }
  if (ranked && ranked.deckData && 'top' in ranked.deckData && !ranked.deckData.top.length) return `No ${ranked.deckData.kind === 'keyword_rankings' ? 'keywords' : 'pages'} matched this request in ${businessPeriod(ranked.range)}.`;
  if (breakdown?.rows.length) return `${breakdown.rows[0].label} leads with ${n0(breakdown.rows[0].clicks)} clicks (${breakdown.rows[0].clickShare.toFixed(1)}% of clicks).`;
  const semrush = outcomes.find(outcome => outcome.deckData?.kind === 'semrush_snapshot')?.deckData as SemrushDeckData | undefined;
  if (semrush) return 'Here are the stored Semrush estimates. Semrush values are third-party estimates and are not comparable with Search Console clicks.';
  return 'Here are the results for your question.';
}

function reportDetails(outcomes: readonly ToolOutcome[], intent: QueryIntent | null, presented: PresentedNarrative, options: DeckOptions, range: Range, comparisonLabel: string | null): { label: string; value: string }[] {
  const details: { label: string; value: string }[] = [];
  const client = loadClientConfig(intent?.client.id ?? DEFAULT_CLIENT_ID);
  if (intent?.description) details.push({ label: 'Request', value: intent.description });
  const sources = [...new Set(outcomes.map(outcome => outcome.tool === 'semrush_snapshot' ? 'Semrush stored snapshot (third-party estimates)' : 'Google Search Console (finalized data)'))];
  details.push({ label: 'Data source', value: sources.join('; ') });
  const label = businessPeriod(range);
  details.push({ label: 'Reporting period', value: `${label}${label === formatRange(range) ? '' : ` (${formatRange(range)})`}${intent ? ` · ${intent.period.reason.replace(/^./, c => c.toUpperCase())}` : ''}` });
  if (comparisonLabel) details.push({ label: 'Comparison period', value: comparisonLabel });
  const comparisonNotes = [...new Set(outcomes.map(outcome => outcome.comparisonNote).filter(Boolean) as string[])];
  if (comparisonNotes.length) details.push({ label: 'Comparison', value: comparisonNotes.join(' ') });
  const filters = intent ? describeFilters(intent.filters) : [];
  if (filters.length) details.push({ label: 'Filters', value: filters.join('; ') });
  for (const outcome of outcomes) {
    const data = outcome.deckData;
    if (data?.kind === 'keyword_rankings') {
      if (data.criteria) details.push({ label: 'Selection criteria', value: `${data.criteria} Ranked by impressions, highest first.` });
      if (data.brand) {
        const verb = data.brand.filter === 'non_branded' ? 'excluded' : 'included';
        const examples = (items: string[]) => (items.length ? ` Most searched: ${items.join(', ')}.` : '');
        details.push({ label: 'Brand classification', value: `Keywords are classified with ${client.name}'s brand list. Matches to configured terms and matches to the inferred pattern are counted separately below. The list is not exhaustive and can be updated at any time.` });
        details.push({ label: 'Configured brand matches', value: `${n0(data.brand.configured)} keywords ${verb}: they contain a listed brand or product name, alias or misspelling.${examples(data.brand.configuredExamples)}` });
        details.push({ label: 'Inferred brand matches', value: `${n0(data.brand.inferred)} keywords ${verb}: not on the list, but likely branded (${data.brand.inferredRule || 'no inferred rule configured'}).${examples(data.brand.inferredExamples)}` });
      }
      details.push({ label: 'Coverage', value: `${n0(data.observed)} keywords retrieved from Search Console${data.matching !== data.observed ? `; ${n0(data.matching)} matched the request` : ''}. Filtering and ranking were applied to all retrieved keywords. Anonymized queries are not reported by Google.${outcome.truncated ? ' Retrieval reached the configured row limit.' : ''}` });
    } else if (data?.kind === 'page_performance') details.push(...(data.criteria ? [{ label: 'Selection criteria', value: `${data.criteria} Ranked by impressions, highest first.` }] : []), { label: 'Coverage', value: `${n0(data.observed)} pages retrieved; ${n0(data.matching)} matched the request.${outcome.truncated ? ' Retrieval reached the configured row limit.' : ''}` });
    else if (data?.kind === 'breakdown') details.push({ label: 'Coverage', value: `${n0(data.rows.length)} ${data.dimension === 'country' ? 'countries' : data.dimension === 'device' ? 'device types' : 'search appearance types'} returned. Shares are of the returned rows.` });
    else if (data?.kind === 'semrush_snapshot') details.push({ label: 'Semrush snapshot', value: `${data.snapshotType === 'historical' ? 'Historical' : 'Current'} snapshot${data.period ? ` for ${monthName(data.period)}` : ''}, retrieved ${data.retrievedAt.slice(0, 10)}; ${data.coverage} coverage. Keyword list is a limited sample. No live Semrush request was made.${data.notes.length ? ` ${data.notes.join(' ')}` : ''}` });
  }
  const verified = verifiedFigures(outcomes);
  if (verified) details.push({ label: 'Reference figures', value: verified });
  if (presented.omitted) details.push({ label: 'Omitted statements', value: `${presented.omitted} statement${presented.omitted === 1 ? ' was' : 's were'} left out because ${presented.omitted === 1 ? 'it' : 'they'} could not be verified against the retrieved data.` });
  if (presented.qualified) details.push({ label: 'Possible explanations', value: 'Explanations of causes are marked as possible explanations; Search Console data does not show why performance changed.' });
  if (options.reused) details.push({ label: 'Data reuse', value: 'Answered from the data retrieved for the previous question.' });
  if (options.shortened) details.push({ label: 'Analysis scope', value: 'Long lists were summarized for the written analysis; the tables and downloads contain the complete results.' });
  details.push({ label: 'Prepared', value: new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC' });
  return details;
}

export function isAnthropicCreditError(error: unknown) {
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number((error as { status?: unknown }).status) : 0;
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return status === 402 || /insufficient credit|insufficient funds|billing|payment required|credit balance|spend limit/.test(message);
}

export { FALLBACK_MESSAGE, CREDIT_MESSAGE, DEFAULT_MODEL, BudgetBlockedError };

// ---------------------------------------------------------------- input limit

const SHORTENABLE = new Set(['rows', 'top_gainers', 'top_losers', 'biggest_position_gains', 'biggest_position_declines']);
const MIN_LIST = 5;
/**
 * Halves the longest lists in tool summaries (top keywords, pages, breakdown and
 * trend rows) so a request fits the input-token limit. Each shortened list keeps
 * an explicit "showing N of M" so nothing is silently dropped; the datasets shown
 * to the user are untouched. Returns false when nothing can be shortened further.
 */
export function shortenSummaries(summaries: Record<string, unknown>[]): boolean {
  type Found = { owner: Record<string, unknown>; key: string; list: unknown[] };
  const found: Found[] = [];
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const record = value as Record<string, unknown>;
    for (const [key, child] of Object.entries(record)) {
      if (SHORTENABLE.has(key) && Array.isArray(child) && child.length > MIN_LIST) found.push({ owner: record, key, list: child });
      else walk(child);
    }
  };
  summaries.forEach(walk);
  if (!found.length) return false;
  const longest = Math.max(...found.map(item => item.list.length));
  for (const item of found.filter(entry => entry.list.length * 2 > longest)) {
    const kept = Math.max(MIN_LIST, Math.ceil(item.list.length / 2));
    const showing = item.key === 'rows' ? 'showing' : `${item.key}_showing`;
    const previous = typeof item.owner[showing] === 'string' ? String(item.owner[showing]) : '';
    const total = previous.match(/of ([\d,]+)/)?.[1] ?? String(item.list.length);
    item.owner[item.key] = item.list.slice(0, kept);
    item.owner[showing] = `${kept} of ${total}`;
  }
  for (const summary of summaries) summary.input_limit_note = 'Some lists were shortened to fit the per-request input limit; "showing" gives the rows included. The complete data is in the tables shown to the user; do not imply the shortened list is complete.';
  return true;
}
