// electron-builder afterPack hook: pre-compile Python bytecode inside the packed app, before signing.
// Runs the PACKED interpreter, so it only works when building on the target OS (which is always true:
// Windows build on Windows, macOS build on macOS, Linux build on Linux).
// On Windows with RS_WIN_SIGN=1 it then signs every bundled PE file that has no signature yet (sign-win-resources.ps1),
// before electron-builder signs the app .exe, the uninstaller and the installer itself.
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

// The same choice electron-builder makes for its own signing step (app-builder-lib out/vm/vm.js): pwsh.exe when it is
// on PATH, otherwise Windows PowerShell. The TrustedSigning module has to be installed for that shell.
function powershellExe() {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, 'pwsh.exe'))) return 'pwsh.exe'
  }
  return 'powershell.exe'
}

function signWindowsResources(appOutDir) {
  // ONE Invoke-TrustedSigning call for the ~160 unsigned .exe/.dll/.pyd/.node files under resources\ and Electron's own
  // DLLs, skipping files Microsoft, the PSF, NVIDIA or Intel already signed. Not `win.signExts`: electron-builder would
  // sign each extraResources file separately while copying it (one PowerShell + signtool process per file, before this
  // hook runs) and would re-sign the already-signed ones (app-builder-lib out/winPackager.js, createTransformerForExtraFiles).
  const script = path.join(__dirname, 'sign-win-resources.ps1')
  console.log(`[after-pack] signing unsigned PE files under ${appOutDir}`)
  execFileSync(powershellExe(), ['-NoProfile', '-NonInteractive', '-File', script, '-Root', appOutDir], { stdio: 'inherit' })
}

exports.default = async function afterPack(context) {
  await compileBytecode(context)
  if (context.electronPlatformName === 'win32' && process.env.RS_WIN_SIGN === '1') signWindowsResources(context.appOutDir)
}

async function compileBytecode(context) {
  const isMac = context.electronPlatformName === 'darwin'
  const isWin = context.electronPlatformName === 'win32'
  const resources = isMac
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources')
  const py = path.join(resources, 'python', isWin ? 'python.exe' : 'bin/python3')
  if (!fs.existsSync(py)) {
    throw new Error(`No bundled Python at ${py}`)
  }
  // Using the checksum-verified electron/dist directory bypasses builder's
  // usual cleanup. On macOS only Electron.app is copied from this directory.
  fs.rmSync(path.join(resources, 'default_app.asar'), { force: true })
  if (isMac) {
    const dist = path.join(__dirname, '../node_modules/electron/dist')
    fs.copyFileSync(path.join(dist, 'LICENSE'), path.join(resources, 'LICENSE.electron.txt'))
    fs.copyFileSync(path.join(dist, 'LICENSES.chromium.html'), path.join(resources, 'LICENSES.chromium.html'))
  }
  if (context.electronPlatformName !== process.platform) throw new Error('Build on the target OS')
  for (const dir of ['python', 'engine']) {
    const target = path.join(resources, dir)
    // Checked hash pycs stay valid after installation changes file timestamps.
    // Relative paths keep the builder's working directory out of tracebacks.
    console.log(`[after-pack] compileall ${dir}`)
    execFileSync(py, ['-I', '-B', '-m', 'compileall', '-q', '--invalidation-mode', 'checked-hash',
      '-s', resources, target], { stdio: 'inherit' })
  }
}
