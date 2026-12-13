import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  checkMediaTools, checkNpmLock, checkWorkspacePackages, electronEnv, parseOptions, pythonPath, target
} from './setup.mjs'

const repo = resolve(import.meta.dirname, '..')
const launch = (...args) => spawnSync(process.execPath, [join(repo, 'tools/setup.mjs'), ...args], {
  cwd: tmpdir(), encoding: 'utf8'
})
const json = file => JSON.parse(readFileSync(join(repo, file), 'utf8'))

function cleanCheckout(t) {
  const dir = mkdtempSync(join(tmpdir(), 'Reel Editor setup '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const copy = join(dir, 'checkout')
  for (const file of ['tools/setup.mjs', 'package-lock.json', 'app/package.json']) {
    cpSync(join(repo, file), join(copy, file))
  }
  return copy
}

test('help and planning work before dependencies are installed, from another directory', () => {
  const help = launch('--help')
  assert.equal(help.status, 0, help.stderr)
  for (const flag of ['--plan', '--check', '--with-music', '--python']) assert.ok(help.stdout.includes(flag))
  const plan = launch('--plan')
  assert.equal(plan.status, 0, plan.stderr)
  assert.match(plan.stdout, /npm ci --ignore-scripts/)
  assert.match(plan.stdout, /engine\/\.venv/)
  assert.doesNotMatch(plan.stdout, /media-tools-only/)
  assert.match(launch('--plan', '--with-music').stdout, /media-tools-only/)
})

test('setup actually runs when the checkout path is a symlink', t => {
  const copy = cleanCheckout(t)
  const alias = copy + '-alias'
  symlinkSync(copy, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const plan = spawnSync(process.execPath, [join(alias, 'tools/setup.mjs'), '--plan'], { encoding: 'utf8' })
  assert.equal(plan.status, 0, plan.stderr)
  assert.match(plan.stdout, /npm ci --ignore-scripts/)
})

test('invalid options never fall through to an install', () => {
  for (const args of [['--python'], ['--python', '--check'], ['--pythno'], ['--plan', '--check'], ['--check', '--python', 'py']]) {
    assert.throws(() => parseOptions(args))
  }
  assert.equal(parseOptions(['--python', 'C:/Program Files/python.exe']).python, 'C:/Program Files/python.exe')
  assert.equal(launch('--with-msuic').status, 1)
})

test('offline check on a clean checkout leaves no venv, node_modules or cache', t => {
  const copy = cleanCheckout(t)
  const result = spawnSync(process.execPath, [join(copy, 'tools/setup.mjs'), '--check'], {
    cwd: copy, env: { ...process.env, PATH: '' }, encoding: 'utf8'
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /ffmpeg|missing|setup/i)
  for (const file of ['node_modules', 'engine/.venv', 'packaging/cache']) assert.equal(existsSync(join(copy, file)), false)
})

test('host paths use the same native targets as the packaging manifest', () => {
  const manifest = json('packaging/media-tools.json')
  for (const [platform, arch, name] of [['linux', 'x64', 'linux-x64'], ['win32', 'x64', 'win-x64'], ['darwin', 'arm64', 'mac-arm64']]) {
    assert.equal(target(platform, arch), name)
    assert.ok(manifest.deno.platforms[name])
    assert.equal(pythonPath('engine', platform), join('engine', '.venv', platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'))
  }
  assert.throws(() => target('darwin', 'x64'), /arm64/i)
  assert.throws(() => target('win32', 'ia32'))
})

test('reject unpinned dependencies, extra links, mirrors and mismatched Electron versions', () => {
  const app = json('app/package.json')
  const lock = json('package-lock.json')
  const expected = app.devDependencies.electron
  assert.equal(checkNpmLock(lock, expected), expected)
  assert.throws(() => checkNpmLock(lock, '^' + expected))
  const entry = lock.packages['node_modules/electron']
  for (const change of [
    { integrity: 'sha512-abcd' }, { version: '0.0.1' },
    { resolved: 'https://registry.npmjs.org.example.invalid/electron.tgz' },
    { link: true, resolved: '../outside' }
  ]) {
    lock.packages['node_modules/electron'] = { ...entry, ...change }
    assert.throws(() => checkNpmLock(lock, expected))
  }
  lock.packages['node_modules/electron'] = entry
  lock.packages['node_modules/other'] = { ...entry, integrity: undefined }
  assert.throws(() => checkNpmLock(lock, expected))
})

test('offline check verifies direct dependencies at their locked workspace locations', () => {
  const lock = json('package-lock.json')
  const version = path => {
    const pkg = lock.packages[path]
    return pkg.link ? lock.packages[pkg.resolved].version : pkg.version
  }
  checkWorkspacePackages(lock, version)
  assert.throws(() => checkWorkspacePackages(lock, path => path.endsWith('/vite') ? null : version(path)), /vite/)
  assert.throws(() => checkWorkspacePackages(lock, path => path.endsWith('/ai') ? '0.0.0' : version(path)), /ai/)
})

test('Python locks separate optional imports and reject altered source requirements', t => {
  const dir = mkdtempSync(join(tmpdir(), 'Reel Editor wheels '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = 'requirements-dev.hashed.txt'
  const original = readFileSync(join(repo, 'tools', file), 'utf8')
  const check = content => {
    writeFileSync(join(dir, file), content)
    const code = `import sys
sys.path.insert(0, sys.argv[1])
import setup_python as setup
setup.TOOLS = setup.Path(sys.argv[2])
base, optional = setup.read_locks()
assert any(line.startswith('av==') for line in base)
assert not any(line.startswith('yt-dlp') for line in base)
assert len(optional) == 2 and all(line.startswith('yt-dlp') for line in optional)`
    return spawnSync(process.platform === 'win32' ? 'python' : 'python3',
      ['-I', '-B', '-c', code, join(repo, 'tools'), dir], { encoding: 'utf8' })
  }
  const valid = check(original)
  if (valid.error?.code === 'ENOENT') return t.skip('Requires Python on PATH')
  assert.equal(valid.status, 0, valid.stderr)
  for (const change of [
    original.replace(/^av==[\d.]+/m, 'av==0.1'),
    original.replace('--hash=sha256:', '--hash=sha256:bogus'),
    original + '\n--extra-index-url https://example.invalid/\n',
    original + '\n' + original
  ]) assert.notEqual(check(change).status, 0)
})

test('Python source path is relative, repeatable and private to the venv', t => {
  const dir = mkdtempSync(join(tmpdir(), 'Zoë setup '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const code = `import sys, site
sys.path.insert(0, sys.argv[1])
import setup_python as setup
setup.ENGINE = setup.Path(sys.argv[2]).resolve() / 'engine'
setup.VENV = setup.ENGINE / '.venv'
packages = setup.VENV / 'lib' / 'site-packages'
packages.mkdir(parents=True)
setup.sysconfig.get_path = lambda _: str(packages)
setup.link_source()
setup.link_source()
link = packages / 'reeleditor_source.pth'
assert setup.Path(link.read_text().strip()).parts == ('..', '..', '..')
sys.path = [p for p in sys.path if p != str(setup.ENGINE)]
site.addsitedir(str(packages))
assert str(setup.ENGINE) in sys.path
setup.sysconfig.get_path = lambda _: str(setup.ENGINE)
try:
    setup.link_source()
except SystemExit:
    assert not (setup.ENGINE / link.name).exists()
else:
    raise AssertionError('Wrote outside the private environment')`
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', '-c', code, join(repo, 'tools'), dir], { encoding: 'utf8' })
  if (result.error?.code === 'ENOENT') return t.skip('Requires Python on PATH')
  assert.equal(result.status, 0, result.stderr)
})

test('Electron installer always uses the official native archive and local checksums', () => {
  const original = {
    PATH: 'keep', ELECTRON_USE_REMOTE_CHECKSUMS: '1', npm_config_electron_use_remote_checksums: '1',
    ELECTRON_INSTALL_PLATFORM: 'darwin', ELECTRON_MIRROR: 'invalid', npm_package_config_electron_customDir: 'other',
    npm_config_platform: 'win32', npm_config_arch: 'arm', ELECTRON_OVERRIDE_DIST_PATH: '/outside',
    NPM_CONFIG_ELECTRON_CUSTOM_VERSION: 'other', ELECTRON_RUN_AS_NODE: '1'
  }
  assert.deepEqual(electronEnv(original), { PATH: 'keep' })
  assert.equal(original.ELECTRON_USE_REMOTE_CHECKSUMS, '1')
})

test('setup passes proxy configuration and explicit opt-outs through to the installer', () => {
  for (const key of ['HTTPS_PROXY', 'https_proxy']) {
    const proxy = { [key]: 'http://proxy.example.invalid', NO_PROXY: 'localhost' }
    assert.deepEqual(electronEnv({ ...proxy, ELECTRON_MIRROR: 'other' }), proxy)
    const optOut = { ...proxy, NODE_USE_ENV_PROXY: '0' }
    assert.deepEqual(electronEnv(optOut), optOut)
  }
})

test('accept native FFmpeg release naming and reject missing export support', () => {
  const ffmpeg = 'ffmpeg version 6.1.1-3ubuntu5'
  const probe = 'ffprobe version n7.1.6-ffmpeg'
  const filters = ' ... subtitles V->V\n ... loudnorm A->A'
  const encoders = ' V....D libx264 H264\n A..... aac Advanced'
  checkMediaTools(ffmpeg, probe, filters, encoders)
  for (const [index, substitute, message] of [
    [0, 'ffmpeg version 6.0', /6\.1/],
    [1, 'ffprobe version 5.1', /ffprobe/],
    [2, filters.replace('subtitles', 'notsubtitles'), /subtitles/],
    [3, encoders.replace('libx264', 'libx264rgb'), /libx264/]
  ]) {
    const args = [ffmpeg, probe, filters, encoders]
    args[index] = substitute
    assert.throws(() => checkMediaTools(...args), message)
  }
})
