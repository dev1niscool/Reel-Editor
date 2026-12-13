// Serve the exact GitHub Pages path for headless integration tests. Bind loopback only.
import { createReadStream, existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../site/', import.meta.url))
const prefix = '/Reel-Editor/'
const contentTypes = {
  '.css': 'text/css', '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.woff2': 'font/woff2', '.vtt': 'text/vtt', '.srt':'text/plain', '.wasm':'application/wasm',
  '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.webp': 'image/webp',
  '.json': 'application/json', '.png':'image/png', '.jpg':'image/jpeg'
}

export async function withSite(run) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url,'http://localhost')
      const path = resolve(root, decodeURIComponent(url.pathname.slice(prefix.length)) + (url.pathname.endsWith('/') ? 'index.html' : ''))
      if (!['GET','HEAD'].includes(req.method) || !url.pathname.startsWith(prefix) || !path.startsWith(resolve(root)+sep)) throw Error()
      const { size } = await stat(path)
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      const end = range?.[2] ? Math.min(size-1,Number(range[2])) : size-1
      if (end < start) { res.writeHead(416); res.end(); return }
      res.writeHead(range ? 206 : 200,{
        'Content-Type': contentTypes[extname(path)] || 'application/octet-stream',
        'Content-Length': end-start+1, 'Accept-Ranges':'bytes',
        ...(range ? {'Content-Range':'bytes '+start+'-'+end+'/'+size} : {})
      })
      if (req.method === 'HEAD') { res.end(); return }
      const stream = createReadStream(path,{start,end})
      res.on('close', () => stream.destroy())
      stream.on('error', () => res.destroy())
      stream.pipe(res)
    } catch { res.writeHead(404); res.end() }
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  let browser
  try {
    const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
    browser = await chromium.launch({ executablePath, args:['--disable-dev-shm-usage'] })
    await run(browser, 'http://127.0.0.1:' + server.address().port + prefix)
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}
