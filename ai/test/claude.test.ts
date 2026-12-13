import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_MODEL, CLAUDE_MODELS, ClaudeProvider, isClaudeKey, verifyClaudeKey } from '../src/providers/claude';
import { AIError, type CompletionRequest } from '../src/types';
import { toolSchemas } from '../src/tools';
import { createAI, loadProject } from '../src';
import { FakeHost, makeProject, tmpDir } from './helpers';

// All requests are intercepted. No account, network or API usage is needed.
const key = 'sk-ant-api03-' + 'synthetic-test-fixture'.repeat(3);
const endpoint = 'https://api.anthropic.com/v1';
const metadata = { type: 'model', id: 'claude-haiku-5-5', lifecycle: 'active' };
const user = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Make a tighter cut' }] };
const task = (): CompletionRequest => ({ system: 'Use the editor', messages: [user], tools: toolSchemas(['set_gap_cap', 'finish']) });
const jsonTask = (): CompletionRequest => ({ ...task(), jsonOnly: true, tools: [] });
const call = { type: 'tool_use', id: 'toolu_cut', name: 'set_gap_cap', input: { seconds: .13 } };
function reply(content: unknown[] = [call], reason = 'tool_use') {
  return { type: 'message', role: 'assistant', model: CLAUDE_MODEL, content, stop_reason: reason, usage: { input_tokens: 100, output_tokens: 23 } };
}
function setup(answer: () => Response | Promise<Response> = () => Response.json(reply())) {
  const request = vi.fn<typeof fetch>(async () => answer());
  const controller = new AbortController();
  const provider = new ClaudeProvider({ apiKey: key, consent: controller.signal, request });
  return { request, controller, provider, check: () => verifyClaudeKey(key, controller.signal, request) };
}
afterEach(() => { vi.unstubAllEnvs(); });

describe('Claude API connection', () => {
  it('verifies access to the pinned model with one metadata-only GET and never falls back to an environment credential', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'unrelated');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://untrusted.invalid');
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'nothing: unrelated');
    const { check, request, provider } = setup(() => Response.json(metadata));
    expect(CLAUDE_MODEL).toBe('claude-haiku-5-5');
    expect(provider).toMatchObject({ id: 'claude-api', model: CLAUDE_MODEL, supportsImages: false });
    expect(JSON.stringify(provider)).not.toContain(key);
    expect(request).not.toHaveBeenCalled();
    await check();
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(endpoint + '/models/' + CLAUDE_MODEL);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    expect(init?.body).toBeUndefined();
    expect(Object.fromEntries(new Headers(init?.headers).entries())).toEqual({
      'anthropic-version': '2026-10-21', 'content-type': 'application/json', 'x-api-key': key,
    });
  });

  it.each(['', 'not-a-key', 'sk-ant-oat01-never-a-developer-key', 'sk-ant-admin01-administration-only', key + '\nInjected: text'])(
    'refuses non-developer credentials before making any request', async invalid => {
      const { controller, request } = setup();
      await expect(verifyClaudeKey(invalid, controller.signal, request)).rejects.toMatchObject({ code: 'claude_bad_key' });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([{ ...metadata, id: 'different' }, { ...metadata, type: 'error' }, { ...metadata, lifecycle: 'retired' }])(
    'does not trust a different or unavailable model', async response => {
      const { check } = setup(() => Response.json(response));
      await expect(check()).rejects.toMatchObject({ code: 'claude_model' });
    },
  );
});

describe('Claude text-only requests', () => {
  it('sends only supplied text and approved custom action schemas, with a usage count and no raw response', async () => {
    const { request, provider } = setup();
    const req = task();
    req.messages = [
      { role: 'user', content: [...user.content, { type: 'image', mime: 'image/png', base64: 'NEVER', path: '/private/frame.png' }] },
      { role: 'assistant', text: '', raw: 'NEVER', toolCalls: [{ id: call.id, name: call.name, args: call.input, raw: 'NEVER' }] },
      { role: 'tool', results: [{ callId: call.id, name: call.name, content: 'ok', images: [{ type: 'image', mime: 'image/png', base64: 'NEVER' }] }] },
      { role: 'user', content: [{ type: 'text', text: 'Finish now' }] },
    ];
    Object.assign(req.tools[0], { type: 'web_search_20250305', input_examples: ['NEVER'] });
    const result = await provider.complete(req);
    expect(result.toolCalls).toEqual([{ id: call.id, name: 'set_gap_cap', args: { seconds: .13 } }]);
    expect(result.usage).toMatchObject({ input: 100, output: 23 });
    expect(result.raw).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(endpoint + '/messages');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    expect(new Headers(init?.headers).get('x-api-key')).toBe(key);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: CLAUDE_MODEL, service_tier: 'standard_only', thinking: { type: 'disabled' }, tool_choice: { type: 'any' } });
    expect(body.max_tokens).toBeLessThanOrEqual(8192);
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['set_gap_cap', 'finish']);
    expect(body.tools[0].input_schema.type).toBe('object');
    expect(body.messages).toEqual([
      { role: 'user', content: user.content },
      { role: 'assistant', content: [call] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: call.id, content: 'ok', is_error: false }, { type: 'text', text: 'Finish now' }] },
    ]);
    expect(init?.body).not.toContain(key);
    expect(init?.body).not.toMatch(/NEVER|private|web_search_20250305|metadata|mcp_servers|cache_control/);
  });

  it('requests one JSON object for a writing task and omits every tool', async () => {
    const text = '{"hook":"Ocean at dawn","script":"Let’s go."}';
    const { provider, request } = setup(() => Response.json(reply([{ type: 'text', text }], 'end_turn')));
    const result = await provider.complete({ ...task(), jsonOnly: true });
    expect(result).toMatchObject({ text, toolCalls: [] });
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(body.system).toMatch(/JSON object/);
  });

  it('blocks unknown tools, empty image-only tasks, credential echoes and oversized context before sending anything', async () => {
    const { provider, request } = setup();
    const inputs: CompletionRequest[] = [
      { ...task(), tools: [{ name: 'bash', description: 'not allowed', parameters: {} }] },
      { ...task(), messages: [{ role: 'user', content: [{ type: 'image', mime: 'image/png', base64: 'never' }] }] },
      { ...task(), system: key },
      { ...task(), system: 'a'.repeat(1024 * 1024) },
    ];
    for (const input of inputs) await expect(provider.complete(input)).rejects.toBeInstanceOf(AIError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('Claude model choice', () => {
  it('publishes only active, pinned IDs that support forced client actions', () => {
    expect(CLAUDE_MODELS).toEqual([
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { id: 'claude-opus-5', label: 'Claude Opus 5' },
    ]);
    expect(CLAUDE_MODEL).toBe(CLAUDE_MODELS[0].id);
    expect(isClaudeKey(key)).toBe(true);
    expect(isClaudeKey(null)).toBe(false);
    expect(isClaudeKey(key + '\n')).toBe(false);
  });

  it.each(['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5'])('uses the same %s snapshot for metadata, generation and response checks', async model => {
    const consent = new AbortController().signal;
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...metadata, id: model }))
      .mockResolvedValueOnce(Response.json({ ...reply(), model }))
      .mockResolvedValueOnce(Response.json({ ...reply(), model: 'unrequested' }));
    await verifyClaudeKey(key, consent, request, model);
    const provider = new ClaudeProvider({ apiKey: key, consent, request, model });
    expect(provider.model).toBe(model);
    expect((await provider.complete(task())).toolCalls[0].name).toBe('set_gap_cap');
    expect(request.mock.calls[0][0]).toBe(endpoint + '/models/' + model);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).model).toBe(model);
    await expect(provider.complete(task())).rejects.toMatchObject({ code: 'claude_response' });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it.each(['', 'claude', 'claude-sonnet-5?x=1', 'https://untrusted.invalid/', '../messages'])('rejects unlisted model names before either type of request', async model => {
    const { request, controller } = setup();
    const consent = controller.signal;
    await expect(verifyClaudeKey(key, consent, request, model)).rejects.toMatchObject({ code: 'claude_model' });
    expect(() => new ClaudeProvider({ apiKey: key, consent, request, model })).toThrow(AIError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('no automatic retries or untrusted results', () => {
  it.each([301, 307, 400, 401, 402, 403, 404, 413, 429, 500, 529])('handles HTTP %d once without revealing the response', async status => {
    const { provider, request } = setup(() => Response.json({ message: 'sensitive project data ' + key },
      { status, headers: { location: 'https://untrusted.invalid/' } }));
    const error = await provider.complete(task()).catch(e => e);
    expect(error).toBeInstanceOf(AIError);
    expect(error.retryable).toBe(false);
    expect(error.stack + JSON.stringify(error)).not.toMatch(/sensitive project|sk-ant-|untrusted/);
    expect(request).toHaveBeenCalledOnce();
  });

  it('stops after a connection failure and discards even secret-bearing diagnostic messages', async () => {
    const { provider, request } = setup(() => { throw new Error(key); });
    const failure = await provider.complete(task()).catch(e => e);
    expect(failure).toMatchObject({ code: 'claude_network', retryable: false });
    expect(failure.message).not.toContain(key);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    reply([call], 'max_tokens'),
    reply([call], 'pause_turn'),
    reply([call], 'refusal'),
    reply([{ ...call, type: 'server_tool_use' }]),
    reply([{ ...call, name: 'set_mirror' }]),
    reply([{ ...call, input: [] }]),
    reply([{ ...call, input: { seconds: 300 } }]),
    reply([call, { ...call, id: 'toolu_other', input: { seconds: .15, unknown: 'field' } }]),
    reply([call, call]),
    reply([{ type: 'text', text: key }, call]),
    reply([]),
    reply([{ type: 'text', text: 'Try again' }], 'end_turn'),
  ])('rejects incomplete, out-of-scope and ambiguous action responses', async data => {
    const { request, provider } = setup(() => Response.json(data));
    await expect(provider.complete(task())).rejects.toMatchObject({ retryable: false });
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['no JSON', '[]', '{} {}', '{"hook":"partial', 'null'])('stops invalid JSON-only replies without regenerating them', async text => {
    const { provider, request } = setup(() => Response.json(reply([{ type: 'text', text }], 'end_turn')));
    await expect(provider.complete(jsonTask())).rejects.toMatchObject({ code: 'claude_response', retryable: false });
    expect(request).toHaveBeenCalledOnce();
  });

  it('cancels an oversized stream without waiting for all of it or trusting Content-Length', async () => {
    const cancel = vi.fn();
    const { provider } = setup(() => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); }, cancel,
    }), { headers: { 'content-type': 'application/json', 'content-length': '15' } }));
    await expect(provider.complete(task())).rejects.toMatchObject({ code: 'claude_response' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('makes no request after cancellation or revoked consent', async () => {
    const { provider, controller, request, check } = setup();
    await expect(provider.complete({ ...task(), signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'cancelled' });
    controller.abort();
    await expect(check()).rejects.toMatchObject({ code: 'cancelled' });
    await expect(provider.complete(task())).rejects.toMatchObject({ code: 'cancelled' });
    expect(request).not.toHaveBeenCalled();
  });

  it('stops an in-flight read on disconnect and discards the partial response', async () => {
    const cancel = vi.fn();
    const { controller, provider, request } = setup(() => new Response(new ReadableStream({ cancel }),
      { headers: { 'content-type': 'application/json' } }));
    const pending = provider.complete(task());
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('the editor and the paid adapter', () => {
  async function editFixture() {
    const { root, dir } = await makeProject();
    const host = new FakeHost(root);
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(reply()));
    const ai = createAI({ host, settingsDir: tmpDir(), claudeKey: async () => key, claudeRequest: request });
    await ai.setActive('claude-api');
    return { ai, dir, host, request };
  }

  it('keeps known instructions local and executes a multi-turn edit through the approved project actions', async () => {
    const { ai, dir, host, request } = await editFixture();
    await ai.applyNote(dir, 'Make the captions yellow', () => {});
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(Response.json(reply([{
      type: 'tool_use', id: 'toolu_finish', name: 'finish', input: { summary_for_user: 'I shortened the long pauses.' },
    }])));
    const result = await ai.applyNote(dir, 'Give this clip a brisk documentary rhythm', () => {});
    expect(result.changed).toEqual(['cut']);
    expect(request).toHaveBeenCalledTimes(2);
    const next = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(next.messages[1]).toEqual({ role: 'assistant', content: [call] });
    expect(next.messages[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: call.id, is_error: false });
    expect(next.tools.some((tool: {name: string}) => ['set_mirror', 'plan_visuals'].includes(tool.name))).toBe(false);
    expect((await loadProject(dir)).cut.gapCap).toBe(.13);
    expect(host.calls.filter(c => c.command === 'render')).toHaveLength(2);
  });

  it('restores the cut and disables the provider when a later billed turn fails, without replaying the edit', async () => {
    const { ai, dir, host, request } = await editFixture();
    const before = await loadProject(dir);
    request.mockResolvedValueOnce(new Response(null, { status: 529 }));
    await expect(ai.applyNote(dir, 'Give this clip a brisk documentary rhythm', () => {}))
      .rejects.toMatchObject({ code: 'claude_unavailable', retryable: false });
    expect(await loadProject(dir)).toEqual(before);
    expect((await ai.active()).id).toBe('none');
    expect(request).toHaveBeenCalledTimes(2);
    expect(host.calls).toHaveLength(0);
  });
});
