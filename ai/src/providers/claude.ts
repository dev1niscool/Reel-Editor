// Direct developer-key access to Anthropic's Messages API. No SDK discovery,
// server tools, credential fallback, custom hosts, telemetry or automatic retries.
import { fillNulls, validate } from '../schema';
import { toolByName, toolSchemas } from '../tools';
import { AIError, type CompletionRequest, type CompletionResponse, type ModelProvider, type ToolCall } from '../types';

// Anthropic's dateless IDs from 4.6 onward are pinned model snapshots.
// Only use snapshots supporting thinking disabled and tool_choice any.
// https://platform.claude.com/docs/en/build-with-claude/thinking#response-prefill-and-forced-tool-use
export const CLAUDE_MODEL = 'claude-haiku-5-5';
export const CLAUDE_MODELS: readonly { id: string; label: string }[] = Object.freeze([
  Object.freeze({ id: CLAUDE_MODEL, label: 'Claude Haiku 5.5' }),
  Object.freeze({ id: 'claude-sonnet-5', label: 'Claude Sonnet 5' }),
  Object.freeze({ id: 'claude-opus-5', label: 'Claude Opus 5' }),
]);
const MODEL_URL = 'https://api.anthropic.com/v1/models/';
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const VERSION = '2026-10-21';
const MAX_REQUEST = 192 * 1024;
const MAX_RESPONSE = 512 * 1024;
const MAX_CALLS = 24;

export function isClaudeKey(value: unknown): value is string {
  return typeof value === 'string' && /^sk-ant-api[0-9]{2}-[A-Za-z0-9_-]{20,480}$/.test(value);
}

const badKey = () => new AIError('claude_bad_key', 'Check your Anthropic developer API key. Use a key scoped to one workspace.');
const badReply = () => new AIError('claude_response', 'Claude returned an unexpected response. I stopped this request.');
const badInput = () => new AIError('claude_input', 'I could not send that request as a text-only edit. Try a simpler note.');
const tooLarge = () => new AIError('claude_context', 'That request is too long for a single Claude edit. Try a shorter video or a smaller change.');

function selectedModel(id: string = CLAUDE_MODEL): string {
  const model = CLAUDE_MODELS.find(m => m.id === id);
  if (!model) throw new AIError('claude_model', 'Select an available Claude model in Settings.');
  return model.id;
}

function checkSignal(signal: AbortSignal, timeout?: AbortSignal) {
  if (signal.aborted) throw new AIError('cancelled', 'Stopped.');
  if (timeout?.aborted) throw new AIError('claude_timeout', 'Claude took too long to answer. I stopped without retrying.');
}

// Error bodies can echo credentials, transcript excerpts or links. Never log,
// return or forward them. AIError defaults to retryable=false, including 429/5xx.
function httpError(status: number): AIError {
  if (status === 401) return badKey();
  if (status === 402) return new AIError('claude_billing', 'Please check billing in the Claude Console.');
  if (status === 403) return new AIError('claude_forbidden', 'Your Anthropic workspace does not allow that request. Check the key and model permissions.');
  if (status === 404) return new AIError('claude_model', 'The selected Claude model is unavailable for this workspace.');
  if (status === 413) return tooLarge();
  if (status === 429) return new AIError('claude_limited', 'The Claude API reached a rate or spending limit. Check your Anthropic workspace limits.');
  if (status >= 500) return new AIError('claude_unavailable', 'The Claude API is temporarily unavailable. I stopped without retrying.');
  return new AIError('claude_error', 'Claude did not accept this request. Check your workspace key and API balance.');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const bytes: Buffer[] = [];
    let size = 0;
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(bytes, size).toString('utf8'));
      size += value.byteLength;
      if (size > MAX_RESPONSE) { cancel(); return null; }
      bytes.push(Buffer.from(value));
    }
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/** Only these two fixed requests can carry the key. No credentials in the URL or body. */
async function send(apiKey: string, consent: AbortSignal, request: typeof fetch, model: string, body?: string) {
  checkSignal(consent);
  if (!isClaudeKey(apiKey)) throw badKey();
  const verify = body === undefined;
  const url = verify ? MODEL_URL + selectedModel(model) : MESSAGES_URL;
  const timeout = AbortSignal.timeout(verify ? 20_000 : 120_000);
  const signal = AbortSignal.any([consent, timeout]);
  let response: Response;
  try {
    const init = {
      method: verify ? 'GET' : 'POST', signal, redirect: 'error', credentials: 'omit',
      referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'x-api-key': apiKey, 'anthropic-version': VERSION, 'content-type': 'application/json' },
      ...(verify ? {} : { body }),
    } as const;
    response = await request(url, init);
  } catch {
    checkSignal(consent, timeout);
    throw new AIError('claude_network', 'I could not reach the Claude API. I stopped without retrying.');
  }

  if (signal.aborted || response.redirected || (response.url && response.url !== url)
      || response.status !== 200 || Number(response.headers.get('content-length')) > MAX_RESPONSE
      || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    void response.body?.cancel().catch(() => {});
    checkSignal(consent, timeout);
    throw response.status >= 400 ? httpError(response.status) : badReply();
  }
  const data = await readJson(response, signal).catch(() => null);
  checkSignal(consent, timeout);
  if (!record(data)) throw badReply();
  let contents: string;
  try { contents = JSON.stringify(data); } catch { throw badReply(); }
  if (contents.includes(apiKey)) throw badReply();
  return data;
}

/** Model metadata only. This checks access without generating text or sending a project. */
export async function verifyClaudeKey(apiKey: string, signal: AbortSignal, request: typeof fetch = fetch, modelId?: string): Promise<void> {
  const id = selectedModel(modelId);
  const model = await send(apiKey, signal, request, id);
  if (model.type !== 'model' || model.id !== id || (model.lifecycle != null && model.lifecycle !== 'active')) {
    throw new AIError('claude_model', 'The selected Claude model is unavailable for this workspace.');
  }
}

function encode(req: CompletionRequest, apiKey: string, model: string) {
  // Take the ad hoc subset from the active task, but the actual definitions only
  // from Reel Editor. A caller cannot register an Anthropic-hosted tool or MCP server.
  const requested = req.jsonOnly ? [] : req.tools.map(tool => tool.name);
  const schemas = toolSchemas(requested);
  if (schemas.length !== requested.length) throw badInput();
  const tools = schemas.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  const messages: { role: 'user' | 'assistant'; content: object[] }[] = [];
  for (const message of req.messages) {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const blocks: object[] = [];
    if (message.role === 'user') {
      for (const part of message.content) {
        if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) blocks.push({ type: 'text', text: part.text });
      }
    } else if (message.role === 'assistant') {
      if (message.text.trim()) blocks.push({ type: 'text', text: message.text });
      for (const call of message.toolCalls) {
        if (!requested.includes(call.name)) throw badInput();
        blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
      }
    } else {
      for (const result of message.results) {
        if (typeof result.content !== 'string' || !requested.includes(result.name)) throw badInput();
        blocks.push({ type: 'tool_result', tool_use_id: result.callId, content: result.content, is_error: !!result.isError });
      }
    }
    if (!blocks.length) throw badInput();
    const previous = messages.at(-1);
    if (previous?.role === role) previous.content.push(...blocks);
    else messages.push({ role, content: blocks });
  }
  if (messages[0]?.role !== 'user' || messages.at(-1)?.role !== 'user') throw badInput();
  const instruction = req.jsonOnly ? 'Reply with one JSON object only. No prose or Markdown.'
    : 'Use only the supplied editor actions. Group independent calls. Call finish alone when done.';
  let body: string;
  try {
    body = JSON.stringify({
      model, max_tokens: 8192, service_tier: 'standard_only', thinking: { type: 'disabled' },
      system: req.system + '\n\n' + instruction, messages,
      ...(tools.length ? { tools, tool_choice: { type: 'any' } } : {}),
    });
  } catch { throw badInput(); }
  if (Buffer.byteLength(body) > MAX_REQUEST) throw tooLarge();
  if (body.includes(apiKey)) throw badInput();
  return { body, requested };
}

function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function decode(data: Record<string, unknown>, model: string, requested: string[], jsonOnly: boolean): CompletionResponse {
  if (data.type !== 'message' || data.role !== 'assistant' || data.model !== model || !Array.isArray(data.content)) throw badReply();
  if (data.stop_reason === 'max_tokens' || data.stop_reason === 'model_context_window_exceeded') {
    throw new AIError('claude_truncated', 'Claude ran out of room. No partial instructions were applied. Try a smaller change.');
  }
  if (data.stop_reason === 'refusal') throw new AIError('claude_refusal', 'Claude declined this request. You can continue editing locally.');
  if (data.stop_reason !== (requested.length ? 'tool_use' : 'end_turn')) throw badReply();
  const toolCalls: ToolCall[] = [];
  const parts: string[] = [];
  for (const block of data.content) {
    if (!record(block)) throw badReply();
    if (block.type === 'text' && typeof block.text === 'string') { parts.push(block.text); continue; }
    if (block.type !== 'tool_use' || typeof block.name !== 'string' || !requested.includes(block.name)
        || typeof block.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(block.id) || !record(block.input)
        || toolCalls.some(c => c.id === block.id) || toolCalls.length >= MAX_CALLS) throw badReply();
    // Validate the whole response before the agent applies its first change.
    // A malformed action must not trigger another paid turn to repair its shape.
    const schema = toolByName(block.name)?.parameters;
    if (!schema || validate(schema, fillNulls(schema, block.input)).length) throw badReply();
    toolCalls.push({ id: block.id, name: block.name, args: block.input });
  }
  const text = parts.join('').trim();
  if (requested.length ? !toolCalls.length : !text) throw badReply();
  if (jsonOnly) {
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw badReply(); }
    if (!record(value)) throw badReply();
  }
  const usage = record(data.usage) ? data.usage : {};
  return { text, toolCalls, usage: {
    input: tokens(usage.input_tokens), output: tokens(usage.output_tokens),
    cacheRead: tokens(usage.cache_read_input_tokens), cacheWrite: tokens(usage.cache_creation_input_tokens),
  } };
}

export class ClaudeProvider implements ModelProvider {
  readonly id = 'claude-api' as const;
  readonly #model: string;
  get model(): string { return this.#model; }
  readonly supportsImages = false;
  readonly #key: string;
  readonly #consent: AbortSignal;
  readonly #request: typeof fetch;

  constructor({ apiKey, consent, request = fetch, model }: { apiKey: string; consent: AbortSignal; request?: typeof fetch; model?: string }) {
    if (!isClaudeKey(apiKey)) throw badKey();
    this.#model = selectedModel(model);
    this.#key = apiKey;
    this.#consent = consent;
    this.#request = request;
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const signal = req.signal ? AbortSignal.any([this.#consent, req.signal]) : this.#consent;
    checkSignal(signal);
    const { body, requested } = encode(req, this.#key, this.#model);
    const data = await send(this.#key, signal, this.#request, this.#model, body);
    checkSignal(signal);
    return decode(data, this.#model, requested, !!req.jsonOnly);
  }
}
