#!/usr/bin/env node
// reeleditor-ai CLI (dev). Commands:
//   pick-takes  --provider codex-cli|replay --model M --in transcript.json --out cut.json [--record f.json]
//   first-edit  --project DIR [--provider P] [--model M] [--engine-cwd DIR] [--root DIR] [--record f.json] [--draft-only]
//   apply-note  --project DIR --note "..." [--provider P] [...]
//   write-script --idea "..." [--provider P] [...]
import * as fs from 'node:fs';
import { AgentEvent, ModelProvider } from './types';
import { CodexCliProvider } from './providers/cli';
import * as path from 'node:path';
import { ReplayProvider, RecordingProvider } from './providers/replay';
import { pickTakes } from './editor';
import { PythonEngineHost } from './engineHost';
import { createAI } from './index';
import { writeFileAtomic } from './project';
import { devSettingsDir as defaultSettingsDir } from './safety';

function parseArgs(argv: string[]): { cmd: string; flags: Record<string, string | true> } {
  const [cmd, ...rest] = argv;
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; }
  }
  return { cmd: cmd ?? 'help', flags };
}

function makeProvider(flags: Record<string, string | true>, task: string): ModelProvider | null {
  const id = String(flags.provider ?? 'none');
  const model = typeof flags.model === 'string' ? flags.model : undefined;
  let p: ModelProvider;
  switch (id) {
    case 'none': return null;
    case 'codex-cli': {
      const bin = flags['codex-bin'];
      if (typeof bin !== 'string' || !path.isAbsolute(bin)) throw new Error('Pass --codex-bin with an absolute path to the verified Codex executable.');
      const settingsDir = typeof flags.settings === 'string' ? flags.settings : defaultSettingsDir();
      p = new CodexCliProvider({ model, bin, settingsDir });
      break;
    }
    case 'replay': {
      if (typeof flags.fixture !== 'string') throw new Error('--fixture FILE is required for --provider replay');
      p = new ReplayProvider(flags.fixture);
      break;
    }
    default: throw new Error(`unknown provider ${id}`);
  }
  return typeof flags.record === 'string' ? new RecordingProvider(p, flags.record, task) : p;
}

const log = (e: AgentEvent) => {
  if (e.type === 'status') process.stderr.write(`[status] ${e.message}${e.pct !== undefined ? ` (${e.pct}%)` : ''}\n`);
  else if (e.type === 'tool') process.stderr.write(`[tool] ${e.name}: ${e.summary}\n`);
  else if (e.type === 'reply') process.stderr.write(`[reply] ${e.text}\n`);
  else process.stderr.write(`[render] v${e.version}${e.draft ? ' draft' : ''}\n`);
};

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (cmd === 'pick-takes') {
    if (typeof flags.in !== 'string' || typeof flags.out !== 'string') throw new Error('--in and --out are required');
    const input = JSON.parse(fs.readFileSync(flags.in, 'utf8').replace(/^﻿/, ''));
    const provider = makeProvider(flags, 'pickTakes');
    if (!provider) throw new Error('pick-takes requires --provider codex-cli or --provider replay. For local cuts use first-edit.');
    const t0 = Date.now();
    const r = await pickTakes(input, provider);
    const out = { keep: r.keep, notes: r.notes, provider: provider.id, model: provider.model ?? null, attempts: r.attempts, ms: Date.now() - t0 };
    await writeFileAtomic(flags.out, JSON.stringify(out, null, 2) + '\n');
    process.stdout.write(JSON.stringify({ ok: true, ranges: r.keep.length, ms: out.ms, out: flags.out }) + '\n');
    return;
  }
  if (cmd === 'first-edit' || cmd === 'apply-note' || cmd === 'write-script') {
    if (cmd !== 'write-script' && typeof flags.project !== 'string') throw new Error('--project DIR is required');
    const provider = makeProvider(flags, cmd);
    const host = new PythonEngineHost({
      cwd: typeof flags['engine-cwd'] === 'string' ? flags['engine-cwd'] : process.env.REELENGINE_CWD,
      python: typeof flags.python === 'string' ? flags.python : undefined,
      root: typeof flags.root === 'string' ? flags.root : undefined,
      log: flags.verbose ? (l) => process.stderr.write(`[engine] ${l}\n`) : undefined,
    });
    const settingsDir = typeof flags.settings === 'string' ? flags.settings : defaultSettingsDir();
    const ai = createAI({ host, settingsDir, dev: true, providerOverride: provider, finalRender: !flags['draft-only'] });
    let result: unknown;
    if (cmd === 'first-edit') result = await ai.firstEdit(String(flags.project), log);
    else if (cmd === 'apply-note') result = await ai.applyNote(String(flags.project), String(flags.note ?? ''), log);
    else result = await ai.writeScript(String(flags.idea ?? ''), log);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }
  process.stdout.write(`reeleditor-ai <command>
  Providers: none (local default), codex-cli (uses your ChatGPT plan, requires --codex-bin ABSOLUTE_PATH and a private sign-in under --settings DIR/codex), replay (requires --fixture).
  pick-takes   --provider codex-cli|replay [--model M] --in transcript.json --out cut.json [--record session.json]
  first-edit   --project DIR [--provider P] [--model M] [--engine-cwd DIR] [--root DIR] [--record session.json] [--draft-only]
  apply-note   --project DIR --note TEXT [--provider P] [...]
  write-script --idea TEXT [--provider P] [...]
`);
}

main().catch((e) => {
  process.stderr.write(`error: ${e?.userMessage ? `${e.userMessage} ` : ''}${e?.message ?? e}\n`);
  process.exit(1);
});
