import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SpawnOptions } from 'node:child_process';
import { codexModels, codexPrivacyArgs } from '../src/providers/cli';

// Start a real isolated child on each platform, substituting only the CLI binary.
// Any attempt to check an account or contact a model fails the test.
const fixture = vi.hoisted(() => ({ script: '' }));
vi.mock('node:child_process', async (original) => {
  const child = await original<typeof import('node:child_process')>();
  return {
    ...child,
    spawn(bin: string, args: string[], options: SpawnOptions) {
      if (bin !== process.execPath) throw Error('unexpected executable');
      return child.spawn(bin, [fixture.script, ...args], options);
    },
  };
});

let root: string;
const models = (list: unknown[]) => fs.writeFileSync(path.join(root, 'result'), JSON.stringify({ models: list }));
function calls(): { args: string[]; home: string; isolated: boolean; input: string; clean: boolean }[] {
  const log = path.join(root, 'calls');
  return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [];
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'reel-model-list-tést '));
  fixture.script = path.join(root, 'fixture.cjs');
  fs.writeFileSync(fixture.script, `
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2);
    const home = process.env.CODEX_HOME;
    const input = fs.readFileSync(0, 'utf8');
    const isolated = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].every(k => process.env[k] === home)
      && fs.realpathSync(home) === fs.realpathSync(process.cwd())
      && !fs.existsSync(path.join(home, 'account-marker'));
    const clean = !['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_MODEL', 'NODE_OPTIONS'].some(key => process.env[key]);
    fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify({args, home, input, isolated, clean})+'\\n');
    if (args.slice(0, 3).join(' ') !== 'debug models --bundled') process.exit(2);
    fs.writeFileSync(path.join(home, 'scratch'), 'discard me');
    console.log(fs.readFileSync(path.join(__dirname, 'result'), 'utf8'));
  `);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it('lists visible models by priority, ignores malformed or hidden entries and returns plain labels only', async () => {
  models([
    { slug: 'last', visibility: 'list' },
    { slug: 'secret', visibility: 'hide', priority: 0 },
    { slug: 'model-2', visibility: 'list', priority: 4, display_name: ' Model 2 ' },
    { slug: 'editor_default', visibility: 'list', priority: 1, display_name: 'Editor', base_instructions: 'Discard this' },
    { slug: '--option', visibility: 'list', priority: 2 },
    { slug: 'model-2', visibility: 'list', priority: 5, display_name: 'Duplicate' },
    { slug: 'extra.1', visibility: 'list', priority: 4, display_name: '<b>other</b>' },
    { slug: 'missing-visibility', priority: 2 },
    null, { visibility: 'list' },
  ]);
  await expect(codexModels(process.execPath, root)).resolves.toEqual([
    { id: 'editor_default', label: 'Editor' },
    { id: 'model-2', label: 'Model 2' },
    { id: 'extra.1', label: 'extra.1' },
    { id: 'last', label: 'last' },
  ]);
});

it('runs only the offline diagnostic with privacy flags and a separate disposable home', async () => {
  const home = path.join(root, 'codex');
  fs.mkdirSync(home, { mode: 0o700 });
  fs.writeFileSync(path.join(home, 'account-marker'), 'leave unchanged');
  vi.stubEnv('CODEX_HOME', home);
  vi.stubEnv('OPENAI_API_KEY', 'test-marker');
  vi.stubEnv('CODEX_API_KEY', 'test-marker');
  vi.stubEnv('CODEX_MODEL', 'test-marker');
  models([{ slug: 'hidden', visibility: 'hide' }]);
  await expect(codexModels(process.execPath, root)).resolves.toEqual([]);
  expect(calls()).toEqual([{
    args: ['debug', 'models', '--bundled', ...codexPrivacyArgs()], input: '', home: expect.any(String), isolated: true, clean: true,
  }]);
  expect(fs.existsSync(calls()[0].home)).toBe(false);
  expect(fs.readdirSync(home)).toEqual(['account-marker']);
});

it('fails locally on invalid metadata without leaking its content or retaining temporary files', async () => {
  fs.writeFileSync(path.join(root, 'result'), 'unexpected private output');
  await expect(codexModels(process.execPath, root)).rejects.toMatchObject({
    code: 'codex_version', message: expect.not.stringContaining('private output'),
  });
  expect(calls()).toHaveLength(1);
  expect(fs.existsSync(calls()[0].home)).toBe(false);
});

it('refuses an unqualified executable or non-isolated home before launching anything', async () => {
  await expect(codexModels('codex', root)).rejects.toMatchObject({ code: 'codex_isolation' });
  fs.mkdirSync(path.join(root, 'codex'));
  fs.writeFileSync(path.join(root, 'codex', 'AGENTS.md'), 'unrelated settings');
  await expect(codexModels(process.execPath, root)).rejects.toMatchObject({ code: 'codex_isolation' });
  expect(calls()).toEqual([]);
});
