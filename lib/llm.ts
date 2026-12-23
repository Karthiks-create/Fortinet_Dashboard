import Anthropic from '@anthropic-ai/sdk';

/**
 * The two model calls the app makes, behind one interface so the provider is
 * a config choice:
 *   - callTool: force one structured tool call (the DeckSpec)
 *   - callText: plain text (the Key Insights JSON)
 *
 * Provider routing is controlled by AI_PRIMARY_PROVIDER and AI_FALLBACK_PROVIDER.
 */
export type Provider = 'gemini' | 'groq' | 'anthropic';

export function provider(): Provider {
  const explicit = (process.env.AI_PRIMARY_PROVIDER ?? '').toLowerCase();
  if (explicit === 'gemini' || explicit === 'groq' || explicit === 'anthropic') return explicit;
  return process.env.GEMINI_API_KEY ? 'gemini' : process.env.GROQ_API_KEY ? 'groq' : 'anthropic';
}

function fallbackProvider(): Provider | null {
  if (process.env.AI_FALLBACK_ENABLED !== 'true') return null;
  const configured = (process.env.AI_FALLBACK_PROVIDER ?? '').toLowerCase();
  return configured === 'gemini' || configured === 'groq' || configured === 'anthropic' ? configured : null;
}

function shouldFallback(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return /429|408|timed out|timeout|quota|busy|did not return|did not answer|temporarily|503|502|500/.test(message)
    && !/safety|blocked|refus/.test(message);
}

interface ToolCall {
  system: string;
  user: string;
  name: string;
  description: string;
  schema: Record<string, unknown>;
  maxTokens: number;
}

export async function callTool(req: ToolCall): Promise<unknown> {
  const primary = provider();
  try { return await callToolProvider(primary, req); }
  catch (error) {
    const fallback = fallbackProvider();
    if (!fallback || fallback === primary || !shouldFallback(error)) throw error;
    console.warn(`[llm] ${primary} failed; using ${fallback} fallback`);
    return callToolProvider(fallback, req);
  }
}

export async function callText(req: { system: string; user: string; maxTokens: number }): Promise<string> {
  const primary = provider();
  try { return await callTextProvider(primary, req); }
  catch (error) {
    const fallback = fallbackProvider();
    if (!fallback || fallback === primary || !shouldFallback(error)) throw error;
    console.warn(`[llm] ${primary} failed; using ${fallback} fallback`);
    return callTextProvider(fallback, req);
  }
}

function callToolProvider(selected: Provider, req: ToolCall): Promise<unknown> {
  if (selected === 'gemini') return geminiTool(req);
  if (selected === 'groq') return groqTool(req);
  return anthropicTool(req);
}

function callTextProvider(selected: Provider, req: { system: string; user: string; maxTokens: number }): Promise<string> {
  if (selected === 'gemini') return geminiText(req);
  if (selected === 'groq') return groqText(req);
  return anthropicText(req);
}

// ---------------------------------------------------------------- Anthropic

function anthropic(): Anthropic {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('No AI key set. Add GEMINI_API_KEY or ANTHROPIC_API_KEY to .env.');
  return new Anthropic({ apiKey });
}

const ANTHROPIC_MODEL = () => process.env.ANTHROPIC_MODEL ?? 'claude-opus-5-5';

async function anthropicTool(req: ToolCall): Promise<unknown> {
  const response = await anthropic().messages.create({
    model: ANTHROPIC_MODEL(),
    max_tokens: req.maxTokens,
    system: req.system,
    tools: [{ name: req.name, description: req.description, input_schema: req.schema as any }],
    tool_choice: { type: 'tool', name: req.name },
    messages: [{ role: 'user', content: req.user }],
  });
  const toolUse = response.content.find((b) => b.type === 'tool_use');
  if (!toolUse || toolUse.type !== 'tool_use') throw new Error('The model did not return a deck specification.');
  return toolUse.input;
}

async function anthropicText(req: { system: string; user: string; maxTokens: number }): Promise<string> {
  const response = await anthropic().messages.create({
    model: ANTHROPIC_MODEL(),
    max_tokens: req.maxTokens,
    system: req.system,
    messages: [{ role: 'user', content: req.user }],
  });
  const text = response.content.find((b) => b.type === 'text');
  return text && text.type === 'text' ? text.text : '';
}

// ---------------------------------------------------------------- Gemini

/**
 * Models to try in order. Free-tier models often answer 503 "high demand";
 * moving to the next model beats making the user retry.
 */
const GEMINI_MODELS = () =>
  [
    process.env.GEMINI_MODEL ?? 'gemini-3.5-flash',
    ...(process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3-flash-preview,gemini-3.5-flash-lite').split(','),
  ]
    .map((m) => m.trim())
    .filter((m, i, all) => m && all.indexOf(m) === i);

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args: unknown };
}

/**
 * Keys: GEMINI_API_KEY, then optional backups GEMINI_API_KEY_2 … _5. A key
 * that hits its quota (429) or is rejected (401/403) cools down for
 * GEMINI_KEY_COOLDOWN seconds (default 900) and the next key is used at once.
 * Same scheme as the investment project's llm_advisor.py.
 */
function geminiKeys(): string[] {
  return ['', '_2', '_3', '_4', '_5']
    .map((suffix) => process.env[`GEMINI_API_KEY${suffix}`]?.trim())
    .filter((k): k is string => !!k);
}

const cooling = new Map<string, number>(); // key -> usable again at (ms)

function coolDown(key: string) {
  const secs = Number(process.env.GEMINI_KEY_COOLDOWN ?? 900);
  cooling.set(key, Date.now() + secs * 1000);
}

/** Whole call, every retry and fallback included, must fit a 60s serverless limit. */
const BUDGET_MS = 50_000;
const REQUEST_TIMEOUT_MS = 25_000;

async function gemini(body: Record<string, unknown>): Promise<GeminiPart[]> {
  const keys = geminiKeys();
  if (keys.length === 0) throw new Error('GEMINI_API_KEY is not set.');
  const deadline = Date.now() + BUDGET_MS;
  let lastError = '';

  for (const model of GEMINI_MODELS()) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    // Exponential backoff on 503 "high demand": 1s, 2s, 4s, then the next model.
    for (let attempt = 0; attempt < 4; attempt++) {
      const key = keys.find((k) => (cooling.get(k) ?? 0) <= Date.now());
      if (!key) throw new Error('Every Gemini key is over its free-tier quota. Try again in ~15 minutes, or add GEMINI_API_KEY_2.');
      const remaining = deadline - Date.now();
      if (remaining < 3000) throw new Error(`Gemini did not answer in time. Last: ${lastError || 'timeout'}`);

      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          // Key in a header, never the URL, so it stays out of logs and errors.
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS, remaining)),
        });
      } catch {
        lastError = `${model}: request timed out`;
        break; // a model this slow is unlikely to recover in time: try the next
      }
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        candidates?: { content?: { parts?: GeminiPart[] } }[];
      };
      if (res.ok) return json.candidates?.[0]?.content?.parts ?? [];

      lastError = `${model}: ${(json.error?.message ?? `HTTP ${res.status}`).slice(0, 200)}`;
      if (res.status === 429 || res.status === 401 || res.status === 403) {
        coolDown(key); // quota or bad key: switch key immediately, no wait
        attempt--; // a key switch is not a retry of this model
        if (keys.every((k) => (cooling.get(k) ?? 0) > Date.now())) {
          throw new Error(
            res.status === 429
              ? 'Gemini free-tier quota reached on every key. Try again in ~15 minutes, or add GEMINI_API_KEY_2.'
              : `Gemini rejected the key: ${lastError}`
          );
        }
        continue;
      }
      if (res.status === 503 || res.status === 500) {
        if (attempt < 3) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      if (res.status === 404) break; // model not on this key: next model
      throw new Error(`Gemini ${lastError}`);
    }
  }
  throw new Error(`Gemini is busy on every configured model, try again in a minute. Last: ${lastError}`);
}

async function geminiTool(req: ToolCall): Promise<unknown> {
  const parts = await gemini({
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: req.user }] }],
    tools: [
      { functionDeclarations: [{ name: req.name, description: req.description, parametersJsonSchema: req.schema }] },
    ],
    toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [req.name] } },
    generationConfig: { maxOutputTokens: Math.max(req.maxTokens, 4096), temperature: 0.2 },
  });
  const call = parts.find((p) => p.functionCall?.name === req.name)?.functionCall;
  if (!call) throw new Error('The model did not return a deck specification.');
  return call.args;
}

async function geminiText(req: { system: string; user: string; maxTokens: number }): Promise<string> {
  const parts = await gemini({
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: 'user', parts: [{ text: req.user }] }],
    generationConfig: { maxOutputTokens: Math.max(req.maxTokens, 4096), temperature: 0.3 },
  });
  return parts.map((p) => p.text ?? '').join('');
}

// ---------------------------------------------------------------- Groq (OpenAI-compatible API)

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL = () => process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';

async function groqRequest(body: Record<string, unknown>): Promise<any> {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) throw new Error('GROQ_API_KEY is not set.');
  const response = await fetch(GROQ_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: GROQ_MODEL(), ...body }),
    signal: AbortSignal.timeout(Number(process.env.AI_REQUEST_TIMEOUT_MS ?? 25000)),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Groq ${response.status}: ${String(json?.error?.message ?? 'request failed').slice(0, 180)}`);
  return json;
}

async function groqTool(req: ToolCall): Promise<unknown> {
  const json = await groqRequest({
    temperature: 0.2,
    max_tokens: req.maxTokens,
    messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
    tools: [{ type: 'function', function: { name: req.name, description: req.description, parameters: req.schema } }],
    tool_choice: { type: 'function', function: { name: req.name } },
  });
  const call = json.choices?.[0]?.message?.tool_calls?.find((item: any) => item.function?.name === req.name);
  if (!call?.function?.arguments) throw new Error('Groq did not return a deck specification.');
  try { return JSON.parse(call.function.arguments); } catch { throw new Error('Groq returned invalid structured output.'); }
}

async function groqText(req: { system: string; user: string; maxTokens: number }): Promise<string> {
  const json = await groqRequest({
    temperature: 0.3,
    max_tokens: req.maxTokens,
    messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
  });
  return String(json.choices?.[0]?.message?.content ?? '');
}
