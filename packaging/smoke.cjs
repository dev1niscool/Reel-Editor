// Launch a real installed copy in a fresh profile. No model download or provider login.
const { _electron } = require('@playwright/test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

async function openSample(page) {
  // Exercise the same project import and local media protocol as a first-time user.
  const project = await page.evaluate(async () => {
    const { slug } = await window.reel.projects.demo()
    return window.reel.projects.get(slug)
  })
  assert.equal(project.status, 'ready')
  assert.ok(project.words.length > 0 && project.keptIds.length > 0)
  assert.equal(project.versions.length, 1)
  for (const src of [project.sourceVideo, project.versions[0].video]) {
    assert.match(src, /^reel-media:\/\//)
    const duration = await page.evaluate(url => new Promise((resolve, reject) => {
      const video = document.createElement('video')
      const timer = setTimeout(() => reject(new Error('Timed out loading the sample video')), 30000)
      video.onloadeddata = () => {
        clearTimeout(timer)
        resolve(video.duration)
        video.removeAttribute('src')
        video.load()
      }
      video.onerror = () => {
        clearTimeout(timer)
        reject(new Error(video.error?.message || 'Cannot play the sample video'))
      }
      video.preload = 'auto'
      video.src = url
    }), src)
    assert.ok(Number.isFinite(duration) && duration > 0)
  }
  console.log('Sample project opened with transcript, original video and edited preview.')
}

async function main() {
  const exe = path.resolve(process.argv[2])
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'Reel Editor test '))
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(REELEDITOR_|REELENGINE_|PYTHON|ELECTRON_)/i.test(key)))
  Object.assign(env, {
    REELEDITOR_USER_DATA: path.join(scratch, 'profile'),
    REELEDITOR_ROOT: path.join(scratch, 'Reel Editor'),
    REELEDITOR_MODELS_DIR: path.join(scratch, 'models'),
    HF_HUB_OFFLINE: '1',
    ORT_DISABLE_TELEMETRY: '1',
    HF_HUB_DISABLE_TELEMETRY: '1'
  })
  fs.mkdirSync(env.REELEDITOR_USER_DATA)
  let app
  try {
    app = await _electron.launch({ executablePath: exe, cwd: scratch, args: [], env, timeout: 90000 })
    const page = await app.firstWindow({ timeout: 90000 })
    await page.waitForFunction(() => window.reel && document.body.innerText.trim().length > 0, null, { timeout: 90000 })
    const info = await page.evaluate(() => window.reel.app.info())
    const actual = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, root: process.resourcesPath }))
    assert.equal(actual.packaged, true)
    assert.equal(info.version, require('../app/package.json').version)
    assert.equal(info.ai, 'package', 'The installed application must load @reeleditor/ai')
    assert.equal(info.test, false)
    assert.equal(info.dev, false)
    assert.equal(info.engine.mode, 'real')
    const resources = actual.root
    const py = path.join(resources, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
    assert.equal(info.engine.python, py)
    assert.equal(info.engine.dir, path.join(resources, 'engine'))
    // The site only contributes this sample and a font license. Reject extra files,
    // including any scripts or HTML copied by an overly broad asset glob.
    const sample = ['demo.mp4', 'demo.srt', 'demo-words.json', 'music/afterglow.mp3',
      'CREDITS.md', 'music/night-drive.mp3', 'music/paper-planes.mp3']
    const sampleDir = path.join(resources, 'sample')
    const actualSample = fs.readdirSync(sampleDir, { recursive: true })
      .filter(name => !fs.lstatSync(path.join(sampleDir, name)).isDirectory())
      .map(name => name.split(path.sep).join('/'))
    assert.deepEqual(actualSample.sort(), sample.sort())
    assert.equal(fs.existsSync(path.join(resources, 'site')), false)
    for (const name of [...sample.map(file => 'sample/' + file),
      'demo-edit/project.json', 'demo-edit/timeline.json', 'demo-edit/cover.png',
      'demo-edit/export.mp4', 'demo-edit/export.srt', 'demo-edit/export.vtt',
      'fonts/OFL-DM-Sans.txt', 'licenses/LICENSE', 'licenses/THIRD_PARTY.md', 'licenses/runtime-manifest.json',
      'licenses/media-tools.json', 'licenses/texts/media-tools.txt',
      'licenses/texts/npm-licenses.txt', 'licenses/texts/lucide-feather.txt', 'ffmpeg/LICENSE.txt',
      'engine/reelengine/models/LICENSE-YuNet-MIT.txt', 'engine/reelengine/youtube_music.py']) {
      assert.ok(fs.statSync(path.join(resources, name)).size > 0, `Missing ${name}`)
    }
    for (const name of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
      const directory = process.platform === 'darwin' ? resources : path.dirname(exe)
      assert.ok(fs.statSync(path.join(directory, name)).size > 0, `Missing ${name}`)
    }
    assert.equal(fs.existsSync(path.join(resources, 'test-animation')), false)
    assert.equal(fs.existsSync(path.join(resources, 'engine', '.venv')), false)
    const components = await page.evaluate(() => window.reel.app.components())
    const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'licenses/media-tools.json'), 'utf8'))
    for (const [name, spec] of Object.entries(manifest)) {
      const item = components.find(component => component.name.toLowerCase() === name)
      assert.ok(item && fs.existsSync(item.destination), `Missing component ${name}`)
      assert.equal(item.version, spec.version)
      assert.equal(item.source, spec.source)
    }
    assert.equal(fs.realpathSync.native(info.root), fs.realpathSync.native(env.REELEDITOR_ROOT))
    await openSample(page)
    const check = fs.readFileSync(path.join(__dirname, 'smoke_runtime.py'), 'utf8')
    execFileSync(py, ['-s', '-E', '-B', '-X', 'utf8', '-c', check, resources, scratch], {
      cwd: info.engine.dir, env, stdio: 'inherit', timeout: 180000
    })
    assert.equal(fs.existsSync(env.REELEDITOR_MODELS_DIR) && fs.readdirSync(env.REELEDITOR_MODELS_DIR).length > 0, false)
    console.log(`Installed Reel Editor ${info.version} passed on ${process.platform}/${process.arch}`)
  } finally {
    if (app) await app.close()
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
