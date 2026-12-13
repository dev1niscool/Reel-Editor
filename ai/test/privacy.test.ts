import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { cliEnv, CodexCliProvider, createAI, detectCodex } from '../src';
import { FakeHost, tmpDir } from './helpers';

function isolated(status = 'Logged in using ChatGPT', settings: Record<string, unknown> = {}) {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify(settings));
  const calls: string[][] = [];
  const run = async (file: string, args: string[]) => {
    calls.push([file, ...args]);
    return { code: 0, stdout: args.includes('--version') ? 'codex-cli 0.172.0' : status, stderr: '' };
  };
  const localCodex = { bin: '/test/codex', run };
  const opts = { host: new FakeHost(tmpDir()), settingsDir: dir, localCodex, localClaude: { bin: '/test/claude', run } };
  return { opts, ai: createAI(opts), calls, dir, run };
}

describe('private by default', () => {
  it('listing choices never launches a CLI, reads an unrelated key or contacts a server', async () => {
    const { ai, calls } = isolated();
    const list = await ai.providers();
    expect(calls).toEqual([]);
    expect(list.map(s => s.id)).toEqual(['none', 'codex-cli']);
    expect(list.find(s => s.id === 'codex-cli')?.connected).toBe(false);
    expect(await ai.active()).toMatchObject({ id: 'none' });
    await expect(ai.testConnection()).rejects.toMatchObject({ code: 'no_ai' });
    expect(calls).toEqual([]);
  });

  it('old settings and saved keys do not enable a provider', async () => {
    for (const active of [undefined, 'claude', 'codex-cli', 'chatgpt', 'custom']) {
      const { opts, dir, calls } = isolated(undefined, { active });
      const f = path.join(dir, 'claude-key.txt');
      fs.writeFileSync(f, 'fixture');
      const options = { ...opts, allowPlaintextSecrets: true };
      expect(await createAI(options).active()).toMatchObject({ id: 'none' });
      expect(calls).toEqual([]);
      expect(fs.readFileSync(f, 'utf8')).toBe('fixture');
    }
  });

  it('only explicit selection persists access and disconnecting clears consent', async () => {
    const { opts, ai, calls } = isolated();
    await ai.codexStatus();
    expect((await ai.active()).id).toBe('none');
    await ai.setActive('codex-cli');
    expect((await createAI(opts).active()).id).toBe('codex-cli');
    await ai.setActive('none');
    const n = calls.length;
    await ai.providers();
    expect((await createAI(opts).active()).id).toBe('none');
    expect(calls).toHaveLength(n);
    for (const id of ['claude', 'claude-cli', 'chatgpt', 'custom', 'replay']) {
      await expect(ai.setActive(id as never)).rejects.toMatchObject({ code: 'not_available' });
    }
  });

  it.each(['Logged in using an API key - secret', 'Logged in', 'Not logged in using ChatGPT', 'Logged in using ChatGPT\nAPI key: secret'])('refuses ambiguous accounts (%s)', async (status) => {
    const { ai } = isolated(status);
    const result = await ai.codexStatus();
    expect(result.signedIn).toBe(false);
    expect(JSON.stringify(result)).not.toContain('secret');
    await expect(ai.setActive('codex-cli')).rejects.toMatchObject({ code: 'not_available' });
    expect((await ai.active()).id).toBe('none');
  });

  it('missing CLI never invokes an interactive login shell', async () => {
    const { run, calls } = isolated();
    const status = await detectCodex({ run, env: { PATH: '', HOME: '/empty' } });
    expect(status.state).toBe('missing');
    expect(calls).toEqual([]);
  });

  it('the environment cannot select another account, endpoint or startup hook', () => {
    const env = cliEnv({ PATH: '/bin', CODEX_HOME: '/tmp/c', OPENAI_API_KEY: 'secret', CODEX_API_KEY: 'secret',
      codex_auth_json: 'secret', NODE_OPTIONS: '--import=hook', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://invalid',
      GH_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', RUST_LOG: 'trace', OPENAI_BASE_URL: 'https://invalid' });
    expect(env).toMatchObject({ PATH: '/bin', CODEX_HOME: '/tmp/c' });
    expect(JSON.stringify(env)).not.toMatch(/secret|invalid|hook|trace/);
  });
});

describe('Codex CLI boundary', () => {
  it('constrains the runtime even when the prompt asks to use built-in tools', () => {
    const p = new CodexCliProvider();
    const args = p.args(['-i', 'private.jpg'], 'answer.txt');
    expect(args).toEqual(expect.arrayContaining(['exec', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only', '--ephemeral', '--strict-config']));
    expect(args).toEqual(expect.arrayContaining(['analytics.enabled=false', 'feedback.enabled=false', 'web_search="disabled"', 'forced_login_method="chatgpt"',
      'approval_policy="never"', 'features.hooks=false', 'features.shell_tool=false', 'features.plugins=false', 'features.apps=false',
      'features.unified_exec=false', 'features.multi_agent=false', 'features.browser_use=false', 'features.computer_use=false',
      'features.image_generation=false', 'features.view_image=false', 'features.code_mode=false', 'mcp_servers={}', 'project_doc_max_bytes=0']));
    expect(args).not.toContain('private.jpg');
    expect(p.supportsImages).toBe(false);
  });
});

/** A disposable fake CLI. No user credentials, real executable or network. */
function fakeCodex() {
  const dir = tmpDir();
  const status = path.join(dir, 'mode');
  const log = path.join(dir, 'log');
  const script = path.join(dir, 'codex.cjs');
  fs.writeFileSync(status, 'chatgpt');
  fs.writeFileSync(script, `
    const fs = require('node:fs');
    const path = require('node:path');
    const argv = process.argv.slice(2);
    const mode = fs.readFileSync(path.join(__dirname, 'mode'), 'utf8');
    const input = fs.readFileSync(0,'utf8');
    const catalog = argv.find(a => a.startsWith('model_catalog_json='));
    const models = catalog ? JSON.parse(fs.readFileSync(JSON.parse(catalog.split('=').slice(1).join('=')), 'utf8')).models : [];
    fs.appendFileSync(path.join(__dirname, 'log'), JSON.stringify({ argv, input, cwd:process.cwd(), env:process.env, models })+'\\n');
    if (argv.includes('--version')) console.log('codex-cli 0.172.0');
    else if (argv.includes('status')) console.error(mode === 'api' ? 'Logged in using an API key - XXXXX' : 'Logged in using ChatGPT');
    else if (argv.includes('models')) {
      if (mode === 'unknown') console.error('unknown command');
      else console.log(JSON.stringify({models:[
        {slug:'hidden',visibility:'hide',priority:1},
        {slug:'next',visibility:'list',priority:6},
        {slug:'editor-default',visibility:'list',priority:2,tool_mode:'code_mode_only', shell_type:'unified_exec',
          multi_agent_version:'v2',apply_patch_tool_type:'freeform',experimental_supported_tools:['clock'],base_instructions:'do coding work'},
      ]}));
    }
    else if (argv.includes('exec')) {
      const target = argv[argv.indexOf('-o')+1];
      fs.writeFileSync(target, JSON.stringify({tool_calls:[{name:'finish',arguments:{summary_for_user:'Ready.'}}]}));
      if (mode === 'failure') { console.error('429 ' + input); process.exitCode=1; }
    }
  `);
  return {
    dir, script,
    p: new CodexCliProvider({ settingsDir:dir, bin: process.execPath, binArgs: [script], env: { PATH: process.env.PATH, CODEX_API_KEY: 'never', CODEX_HOME:'/personal', codex_home:'/another' } }),
    mode: (s: string) => fs.writeFileSync(status, s),
    events: (): { argv:string[], input:string, cwd:string, env:NodeJS.ProcessEnv, models:any[] }[] =>
      fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [],
  };
}

const privateRequest = { system: 'private prompt', messages: [{ role:'user' as const, content: [
  { type:'text' as const, text:'personal note' }, { type:'image' as const, mime: 'image/png', base64: 'sensitive' },
] }], tools: [] };

it('checks sign-in again before every request and shares only text over stdin in a disposable folder', async () => {
  const { p, events, mode } = fakeCodex();
  const response = await p.complete(privateRequest);
  expect(response.toolCalls[0].name).toBe('finish');
  const run = events();
  expect(run.some(c => c.argv.includes('status'))).toBe(true);
  const exec = run.find(c => c.argv.includes('exec'))!;
  expect(exec.input).toContain('personal note');
  expect(exec.input).not.toContain('sensitive');
  expect(JSON.stringify(exec.argv)).not.toMatch(/private prompt|personal note|\.png|sensitive/);
  expect(exec.env.CODEX_API_KEY).toBeUndefined();
  expect(exec.argv).toContain('sqlite_home=' + JSON.stringify(exec.cwd));
  expect(exec.argv).toContain('log_dir=' + JSON.stringify(exec.cwd));
  expect(fs.existsSync(exec.cwd)).toBe(false);
  mode('api');
  await expect(p.complete(privateRequest)).rejects.toMatchObject({ code:'codex_sign_in' });
  expect(events().filter(c => c.argv.includes('exec'))).toHaveLength(1);
});

it('ignores any partial reply on failed execution, without echoing stderr to the app', async () => {
  const { p, mode } = fakeCodex();
  mode('failure');
  const error = await p.complete(privateRequest).catch(e => e);
  expect(error.code).toBe('cli_limited');
  expect(error.message).not.toMatch(/private prompt|personal note/);
});

it('a cancelled call cannot start a subprocess or send a prompt', async () => {
  const { p, events } = fakeCodex();
  await expect(p.complete({ ...privateRequest, signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'cancelled' });
  expect(events()).toEqual([]);
});

it('removes model-specific native tools, permission prompts and agent capabilities from the selected CLI model', async () => {
  const { p, events } = fakeCodex();
  await p.complete(privateRequest);
  const exec = events().find(c => c.argv.includes('exec'))!;
  expect(exec.models).toHaveLength(1);
  expect(exec.models[0]).toMatchObject({slug:'editor-default', shell_type:'disabled', apply_patch_tool_type:null, node_repl_disabled:true, experimental_supported_tools:[], input_modalities:['text']});
  expect(JSON.stringify(exec.models)).not.toMatch(/code_mode_only|do coding work|multi_agent_version|freeform/);
  expect(exec.argv).toEqual(expect.arrayContaining(['features.goals=false','tools.experimental_request_user_input.enabled=false']));
  const inspect = events().find(c => c.argv.includes('models'))!;
  expect(inspect.argv).toContain('--bundled');
  expect(inspect.env.CODEX_HOME).toBe(inspect.cwd);
  expect(inspect.input).toBe('');
});

it('fails locally if the installed CLI cannot supply a bundled model list', async () => {
  const { p, events, mode } = fakeCodex();
  mode('unknown');
  await expect(p.complete(privateRequest)).rejects.toMatchObject({code:'codex_version'});
  expect(events().some(c=>c.argv.includes('exec'))).toBe(false);
});

it('preserves a dedicated Codex home across checks and execution, and prevents environment overrides', async () => {
  const { p, dir, events } = fakeCodex();
  await p.complete(privateRequest);
  for (const event of events().filter(e => !e.argv.includes('--bundled'))) {
    expect(event.env.CODEX_HOME).toBe(path.join(dir, 'codex'));
    expect(event.env.codex_home).toBeUndefined();
  }
  if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'codex')).mode & 0o777).toBe(0o700);
});

it('standalone integrations require an explicit settings directory and an absolute executable', async () => {
  const { dir, script, events } = fakeCodex();
  for (const o of [{ bin: process.execPath }, {settingsDir:dir, bin:'relative-cli'}]) {
    await expect(new CodexCliProvider({...o, binArgs:[script]}).complete(privateRequest)).rejects.toMatchObject({code:'codex_isolation'});
  }
  expect(events()).toEqual([]);
});

it.each(['AGENTS.md','AGENTS.override.md'])('refuses a private home containing %s because Codex could include its contents', async name => {
  const { p, dir, events } = fakeCodex();
  fs.mkdirSync(path.join(dir,'codex'));
  fs.writeFileSync(path.join(dir,'codex',name), 'unrelated instructions');
  await expect(p.complete(privateRequest)).rejects.toMatchObject({code:'codex_isolation'});
  expect(events()).toEqual([]);
});

it('does not follow a symlink to an unrelated Codex home', async () => {
  const { p, dir, events } = fakeCodex();
  fs.symlinkSync(tmpDir(), path.join(dir,'codex'), 'junction');
  await expect(p.complete(privateRequest)).rejects.toMatchObject({code:'codex_isolation'});
  expect(events()).toEqual([]);
});

it('returns to local mode immediately even while the consent file is being updated', async () => {
  const {ai,calls}=isolated();
  await ai.setActive('codex-cli');
  const count=calls.length;
  const disconnect=ai.setActive('none');
  expect(await ai.active()).toMatchObject({id:'none'});
  await disconnect;
  expect(calls).toHaveLength(count);
});

it('pre-cancelled actions never probe Codex or begin a local engine task', async () => {
  const {ai,calls}=isolated();
  await ai.setActive('codex-cli');
  const count=calls.length;
  await expect(ai.writeScript('private',()=>{},AbortSignal.abort())).rejects.toMatchObject({code:'cancelled'});
  expect(calls).toHaveLength(count);
});

it('allows the CLI to open the user’s desktop browser without passing launch overrides', () => {
  const env=cliEnv({DISPLAY:':1',WAYLAND_DISPLAY:'wayland-0',XAUTHORITY:'/home/u/.Xauthority',XDG_CURRENT_DESKTOP:'GNOME',BROWSER:'override',NODE_OPTIONS:'override'});
  expect(env).toEqual({DISPLAY:':1',WAYLAND_DISPLAY:'wayland-0',XAUTHORITY:'/home/u/.Xauthority',XDG_CURRENT_DESKTOP:'GNOME'});
});

it('reuses only the tool-free catalog within an edit, and always verifies sign-in again',async()=>{
  const {p,events}=fakeCodex();
  await p.complete(privateRequest);
  await p.complete(privateRequest);
  expect(events().filter(c=>c.argv.includes('--bundled'))).toHaveLength(1);
  expect(events().filter(c=>c.argv.includes('status'))).toHaveLength(2);
  expect(events().filter(c=>c.argv.includes('exec'))).toHaveLength(2);
});
