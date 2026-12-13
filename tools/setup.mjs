#!/usr/bin/env node
// Source checkout only. Keep this entry point usable before npm ci.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const engine = join(root, 'engine')
const electron = join(root, 'node_modules', 'electron')
const read = file => readFileSync(file, 'utf8').trim()
const json = file => JSON.parse(read(file))
const pythonVersion = '3.11.18'
const help = `Reel Editor source setup
  node tools/setup.mjs [--plan | --check] [--with-music] [--python PATH]

  --plan         Show downloads, prerequisites and destinations without changes.
  --check        Verify an existing setup offline. Does not install or rebuild.
  --with-music   Include the optional YouTube import tools (Deno and yt-dlp).
  --python PATH  Select CPython 3.11 when creating engine/.venv.
  --help         Show these options.

Normal setup replaces workspace node_modules, updates engine/.venv and builds
the app. Close running dev servers first. See docs/development.md for details.`

export function parseOptions(args) {
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--check') options.check = true
    else if (arg === '--plan') options.plan = true
    else if (arg === '--with-music') options.music = true
    else if (arg === '--python' && args[i + 1] && !args[i + 1].startsWith('-')) options.python = args[++i]
    else throw Error('Invalid or incomplete option ' + arg + '. See --help.')
  }
  if (options.check && (options.plan || options.python)) throw Error('--check cannot be combined with --plan or --python.')
  return options
}

export function target(platform = process.platform, arch = process.arch) {
  const native = { 'win32-x64': 'win-x64', 'darwin-arm64': 'mac-arm64', 'linux-x64': 'linux-x64' }
  const name = native[platform + '-' + arch]
  if (!name) throw Error('Use native Node 24 on Windows x64, macOS 15+ arm64 or Linux x64 (glibc).')
  return name
}

export function pythonPath(dir, platform = process.platform) {
  return join(dir, '.venv', platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
}

export function checkNpmLock(lock, expected) {
  if (lock.lockfileVersion !== 3) throw Error('Expected an npm v3 lockfile.')
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (['', 'app', 'ai'].includes(path)) continue
    if (pkg.link && ['app', 'ai'].includes(pkg.resolved) && path === 'node_modules/@reeleditor/' + pkg.resolved) continue
    if (pkg.link || !pkg.resolved?.startsWith('https://registry.npmjs.org/') ||
        !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(pkg.integrity)) {
      throw Error('Expected a registry.npmjs.org tarball and SHA-512 pin for ' + path)
    }
  }
  if (!/^\d+\.\d+\.\d+$/.test(expected) || lock.packages['node_modules/electron']?.version !== expected) {
    throw Error('Pin the same Electron version in app/package.json and package-lock.json.')
  }
  return expected
}

export function checkWorkspacePackages(lock, readVersion) {
  for (const project of ['', 'app', 'ai']) {
    const manifest = lock.packages[project]
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const base = 'node_modules/' + name
      const nested = project + '/' + base
      const path = lock.packages[nested] ? nested : base
      const spec = lock.packages[path]
      const pinned = spec?.link ? lock.packages[spec.resolved] : spec
      if (!pinned?.version || readVersion(path) !== pinned.version) {
        throw Error('Missing or mismatched ' + name + '. Rerun setup.')
      }
    }
  }
}

export function electronEnv(env) {
  // The installer accepts env overrides for its platform, URL, local checksums and output path.
  const override = /^(?:(?:npm_(?:package_)?config_)?electron_|npm_config_(?:arch|platform)$|force_no_cache$)/i
  return Object.fromEntries(Object.entries(env).filter(([key]) => !override.test(key)))
}

export function checkMediaTools(ffmpeg, ffprobe, filters, encoders) {
  for (const [name, text] of Object.entries({ ffmpeg, ffprobe })) {
    const version = text.match(/^\w+ version n?(\d+)\.(\d+)/i)
    if (!version || +version[1] < 6 || (+version[1] === 6 && +version[2] < 1)) {
      throw Error('Use ' + name + ' 6.1 or newer. Found ' + text.split('\n')[0])
    }
  }
  for (const [kind, listing, required] of [
    ['filters', filters, ['subtitles', 'loudnorm']], ['encoders', encoders, ['libx264', 'aac']]
  ]) {
    const names = new Set(listing.split('\n').map(line => line.trim().split(/\s+/)[1]))
    const missing = required.filter(name => !names.has(name))
    if (missing.length) throw Error('Missing FFmpeg ' + kind + ' (' + missing.join(', ') + '). See docs/development.md.')
  }
}

function run(program, args, { env = process.env, capture = false, optional = false } = {}) {
  const result = spawnSync(program, args, {
    cwd: root, shell: false, env, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit'
  })
  if (result.status === 0) return result.stdout?.trim() ?? ''
  if (optional) return null
  if (result.error?.code === 'ENOENT') throw Error('Missing ' + program + '. See docs/development.md for prerequisites.')
  throw Error(program + ' failed. ' + (result.error?.message ?? result.stderr?.trim() ?? 'See the output above.'))
}

function npm(args) {
  // Invoke npm through Node on Windows so npm.cmd never needs a shell.
  const cli = join(dirname(process.execPath), process.platform === 'win32' ? '.' : '../lib', 'node_modules/npm/bin/npm-cli.js')
  if (existsSync(cli)) run(process.execPath, [cli, ...args])
  else run('npm', args)
}

function mediaTools() {
  const ffmpeg = process.env.REELENGINE_FFMPEG || 'ffmpeg'
  const ffprobe = process.env.REELENGINE_FFPROBE || 'ffprobe'
  const list = (name, option) => run(name, ['-hide_banner', option], { capture: true })
  checkMediaTools(list(ffmpeg, '-version'), list(ffprobe, '-version'), list(ffmpeg, '-filters'), list(ffmpeg, '-encoders'))
  console.log('✓ Native FFmpeg and ffprobe support H.264, AAC, subtitles and loudness normalization.')
}

function python311(requested) {
  const machines = process.arch === 'arm64' ? ['arm64', 'aarch64'] : ['x86_64', 'amd64']
  const probe = ['-I', '-B', '-X', 'utf8', '-c', `import platform, sys
assert sys.implementation.name == 'cpython' and sys.version_info[:2] == (3, 11)
assert sys.maxsize > 2**32 and platform.machine().lower() in sys.argv[1:]
print(sys.executable)`, ...machines]
  const find = (name, args = []) => run(name, [...args, ...probe], { capture: true, optional: true })
  if (requested) {
    const exe = find(requested)
    if (!exe) throw Error('--python must point to a native 64-bit CPython 3.11 executable.')
    return exe
  }
  // The Windows launcher can offer to install missing interpreters. Only ask
  // for 3.11 when the launcher advertises an existing installation.
  const launcher = process.platform === 'win32' && run('py', ['-0p'], { capture: true, optional: true })
  const local = find('python3.11') || (launcher && /\b3\.11\b/.test(launcher) && find('py', ['-3.11'])) ||
    find('python3') || find('python')
  if (local) return local
  const search = ['python', 'find', '--no-config', '--no-project', '--no-python-downloads', '3.11']
  const found = run('uv', search, { capture: true, optional: true })
  if (found && find(found)) return found
  if (!run('uv', ['--version'], { capture: true, optional: true })) {
    throw Error('Install CPython 3.11 with venv support or uv. See docs/development.md.')
  }
  // Keep a downloaded interpreter in this checkout, off PATH and out of the registry.
  const env = { ...process.env, UV_PYTHON_INSTALL_DIR: join(root, 'packaging/cache/dev-python') }
  for (const key of ['UV_PYTHON_INSTALL_MIRROR', 'UV_PYTHON_DOWNLOADS_JSON_URL', 'UV_INSECURE_HOST']) delete env[key]
  console.log('Installing uv-managed CPython ' + pythonVersion + ' in packaging/cache/dev-python.')
  run('uv', ['python', 'install', '--no-config', '--no-bin', '--no-registry', pythonVersion], { env })
  return run('uv', [...search.slice(0, -1), '--managed-python', pythonVersion], { capture: true, env })
}

function configurePython(options) {
  const py = pythonPath(engine)
  const venv = join(engine, '.venv')
  const dir = lstatSync(venv, { throwIfNoEntry: false })
  if (!dir && !options.check) {
    const base = python311(options.python)
    console.log('Creating engine/.venv with ' + base)
    run(base, ['-I', '-m', 'venv', venv])
  } else if (!dir?.isDirectory() || !existsSync(join(venv, 'pyvenv.cfg')) || !existsSync(py)) {
    throw Error('Missing or invalid engine/.venv. Move a broken environment aside and rerun setup.')
  }
  const args = ['-I', '-B', '-X', 'utf8', 'tools/setup_python.py']
  if (options.check) args.push('--check')
  if (options.music) args.push('--with-music')
  run(py, args)
}

function configureElectron(lock, version, check) {
  if (!check) npm(['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--include=dev', '--include=optional',
    '--registry=https://registry.npmjs.org/'])
  checkWorkspacePackages(lock, path => {
    const manifest = join(root, path, 'package.json')
    return existsSync(manifest) && json(manifest).version
  })
  const archive = 'electron-v' + version + '-' + process.platform + '-' + process.arch + '.zip'
  if (!/^[a-f0-9]{64}$/.test(json(join(electron, 'checksums.json'))[archive])) {
    throw Error('Missing the pinned Electron archive checksum. Run setup again.')
  }
  if (!check) run(process.execPath, [join(root, 'packaging/install-electron.cjs')], { env: electronEnv(process.env) })
  const binary = { linux: 'electron', win32: 'electron.exe', darwin: 'Electron.app/Contents/MacOS/Electron' }[process.platform]
  if (read(join(electron, 'dist/version')).replace(/^v/, '') !== version ||
      read(join(electron, 'path.txt')) !== binary || !statSync(join(electron, 'dist', binary)).isFile()) {
    throw Error('Missing or mismatched Electron. Run setup again.')
  }
  console.log('✓ Electron ' + version + ' (' + process.platform + '-' + process.arch + ').')
}

function main(options) {
  if (options.help) return console.log(help)
  const lock = json(join(root, 'package-lock.json'))
  const version = checkNpmLock(lock, json(join(root, 'app/package.json')).devDependencies.electron)
  if (!options.check) {
    console.log(`Reel Editor setup in ${root}
  • Check Node 24+, FFmpeg and ffprobe 6.1+ from PATH or REELENGINE_FFMPEG / REELENGINE_FFPROBE.
  • Use CPython 3.11 or uv (if needed, uv downloads CPython ${pythonVersion} from GitHub into packaging/cache/dev-python).
  • Install hash-pinned wheels from PyPI and link the engine source in engine/.venv.
  • npm ci --ignore-scripts from registry.npmjs.org replaces workspace node_modules.
  • Install Electron ${version} from GitHub using the locked module's SHA-256 checksums.
  • Build ai/dist and app/out with npm run build.`)
    if (options.music) console.log('  • --media-tools-only fetches Deno and yt-dlp from GitHub and PyPI into packaging/cache, then installs the wheels in engine/.venv.')
    if (options.plan) return
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('Use Node.js 24 LTS with npm.')
  target()
  mediaTools()
  configurePython(options)
  configureElectron(lock, version, options.check)
  if (!options.check) npm(['run', 'build'])
  for (const file of ['ai/dist/index.js', 'app/out/main/index.js', 'app/out/renderer/index.html']) {
    if (!existsSync(join(root, file))) throw Error('Missing ' + file + '. Run npm run build.')
  }
  console.log('✓ Source setup ready. Run npm run dev to open Reel Editor.')
}

// import.meta.main first shipped in Node 24.2.
const entry = process.argv[1]
if (import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === import.meta.filename)) {
  try { main(parseOptions(process.argv.slice(2))) }
  catch (error) {
    console.error('Setup failed. ' + error.message)
    process.exitCode = 1
  }
}
