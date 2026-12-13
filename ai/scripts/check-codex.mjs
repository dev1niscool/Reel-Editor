// Opt-in release compatibility check. The real CLI gets a fresh HOME, no account
// and a single HTTP endpoint bound to 127.0.0.1. No sign-in or API calls.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import editor from '../dist/index.js';

const [mode, bin, port, ...args] = process.argv.slice(2);
const marker = 'REEL_EDITOR_FAKE_PRIVATE_CANARY';
const answer = { tool_calls: [{ name: 'set_gap_cap', arguments: { seconds: 0.15 } }] };

if (mode === '--fixture') {
  // Stand in for login status. Never invoke the real login command. Preserve
  // the production args for model selection, sandboxing and native tool policy.
  assert.equal(process.env.HOME, process.env.USERPROFILE);
  assert.ok(isAbsolute(bin) && /^\d{1,5}$/.test(port));
  if (args[0] === 'login' && args[1] === 'status') {
    console.log('Logged in using ChatGPT');
    process.exit(0);
  }
  if (args[0] === 'exec') {
    const provider = args.indexOf('model_provider="openai"');
    assert.ok(provider > 0 && args[provider - 1] === '-c');
    assert.equal(args.filter(a => a.startsWith('model_provider=')).length, 1);
    args.splice(provider, 1, 'model_provider="loopback"',
      '-c', 'model_providers.loopback.requires_openai_auth=false',
      '-c', 'model_providers.loopback.name="Reel Editor local fixture"',
      '-c', `model_providers.loopback.base_url="http://127.0.0.1:${port}/v1"`,
      '-c', 'model_providers.loopback.wire_api="responses"',
      '-c', 'model_providers.loopback.request_max_retries=0');
    const login = args.indexOf('forced_login_method="chatgpt"');
    assert.ok(login > 0 && args[login - 1] === '-c');
    args.splice(login - 1, 2); // this endpoint has no credentials
  } else assert.deepEqual(args.slice(0, 3), ['debug', 'models', '--bundled']);
  const child = spawnSync(bin, args, { stdio: 'inherit', timeout: 30_000, shell: false });
  process.exit(child.status ?? 1);
}

if (mode !== '--loopback-only' || !bin || !isAbsolute(bin) || port) {
  throw new Error('Pass --loopback-only and an absolute path to a verified official Codex executable.');
}
const dir = await mkdtemp(join(tmpdir(), 'reel-editor-cli-check-'));
const requests = [];
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const part of req) chunks.push(part);
  requests.push({ url: req.url, text: Buffer.concat(chunks).toString('utf8'), auth: !!req.headers.authorization });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { id: 'resp_test', object: 'response' } },
    { type: 'response.output_item.done', output_index: 0,
      item: { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: JSON.stringify(answer), annotations: [] }] } },
    { type: 'response.completed', response: { id: 'resp_test', status: 'completed' } },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await writeFile(join(dir, 'AGENTS.md'), marker);
  await writeFile(join(dir, 'config.toml'), `developer_instructions = "${marker}"\n`);
  const env = { HOME: dir, USERPROFILE: dir, CODEX_HOME: dir, PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR, TEMP: dir, TMP: dir, TMPDIR: dir };
  const provider = new editor.CodexCliProvider({
    settingsDir: dir, bin: process.execPath, env, timeoutMs: 35_000,
    binArgs: [fileURLToPath(import.meta.url), '--fixture', bin, String(server.address().port)],
  });
  const result = await provider.complete({
    system: 'Reply with the requested editor action.',
    messages: [{ role: 'user', content: [
      { type: 'text', text: 'Fixture note about pauses' },
      { type: 'image', mime: 'image/png', base64: marker },
    ] }],
    tools: editor.toolSchemas(['set_gap_cap', 'finish']),
  });
  assert.equal(requests.length, 1);
  const { url, text, auth } = requests[0];
  assert.equal(url, '/v1/responses');
  assert.equal(auth, false);
  assert.ok(text.includes('Fixture note about pauses') && !text.includes(marker));
  const data = JSON.parse(text);
  assert.equal(data.store, false);
  assert.ok(data.input.every(item => item.type === 'message' && item.content.every(c => c.type === 'input_text')));
  assert.deepEqual(data.tools ?? [], []);
  const meta = JSON.parse(data.client_metadata['x-codex-turn-metadata']);
  assert.equal(meta.analytics_enabled, false);
  assert.equal(result.toolCalls[0]?.name, 'set_gap_cap');
  assert.equal(result.toolCalls[0]?.args.seconds, 0.15);
  const leftovers = (await readdir(join(dir, 'codex'))).filter(f => /sqlite|history|sessions|^logs?$/i.test(f));
  assert.deepEqual(leftovers, [], 'CLI left session databases in the sign-in folder');
  console.log('Passed a single loopback text request with no native tools, credentials, session databases or analytics.');
} finally {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
