#!/usr/bin/env node
/** Offline preview of the existing desktop build. No build, Electron, proxy, or user DB. */
import { createServer } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const rendererPath = path.resolve(path.dirname(scriptPath), '../out/renderer')
const fixturePath = path.resolve(path.dirname(scriptPath), 'renderer-smoke-fixture.js')
const fixtureRoute = '/__renderer-smoke__/fixture.js'

// Keep the bundled renderer's self-hosted script policy, but disallow outbound resources.
const csp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "worker-src 'none'"
].join('; ')

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t'
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

function reply(request, response, status, body, type = 'text/plain; charset=utf-8') {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
  response.writeHead(status, {
    'Content-Type': type,
    'Content-Length': bytes.length,
    'Content-Security-Policy': csp,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    ...(status === 405 ? { Allow: 'GET, HEAD' } : {})
  })
  response.end(request.method === 'HEAD' ? undefined : bytes)
}

// Exported so request handling can be checked without opening a listening socket.
export async function createRendererSmokeServer() {
  const root = await realpath(rendererPath)
  await stat(path.join(root, 'index.html'))
  await stat(fixturePath)

  return createServer((request, response) => {
    void (async () => {
      // Also reject foreign Host headers: this preview is only for the printed loopback URL.
      if (request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
        reply(request, response, 403, 'Use the printed 127.0.0.1 preview URL.\n')
        return
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        reply(request, response, 405, 'Offline preview accepts GET and HEAD only.\n')
        return
      }

      let pathname
      try {
        // Inspect the raw path before WHATWG URL normalization can erase dot segments.
        pathname = decodeURIComponent((request.url ?? '').split('?')[0])
      } catch {
        reply(request, response, 400, 'Malformed URL.\n')
        return
      }
      if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\0:?#]/.test(pathname) ||
          pathname.split('/').some((part) => part === '.' || part === '..')) {
        reply(request, response, 403, 'Static path is outside the preview.\n')
        return
      }
      if (pathname === fixtureRoute) {
        reply(request, response, 200, await readFile(fixturePath), mime['.js'])
        return
      }
      if (pathname.startsWith('/__renderer-smoke__/')) {
        reply(request, response, 503, 'OFFLINE SAMPLE: media, proxies, and provider requests are unavailable.\n')
        return
      }

      const candidate = path.resolve(root, pathname === '/' ? 'index.html' : pathname.slice(1))
      if (!inside(root, candidate)) {
        reply(request, response, 403, 'Static path is outside the preview.\n')
        return
      }
      // Reject symlinks/junctions that escape out/renderer as well as lexical traversal.
      const file = await realpath(candidate)
      if (!inside(root, file)) {
        reply(request, response, 403, 'Static path is outside the preview.\n')
        return
      }
      if (!(await stat(file)).isFile()) {
        reply(request, response, 404, 'No directory listings in the offline preview.\n')
        return
      }
      let body = await readFile(file)
      if (candidate === path.join(root, 'index.html')) {
        const html = body.toString('utf8')
        if (!/<script\b/i.test(html)) throw new Error('Built renderer HTML has no app entry script')
        // A blocking external script runs before the existing module entry; no inline code/eval.
        body = html.replace(/<script\b/i,
          `<script src="${fixtureRoute}" data-renderer-smoke="offline-in-memory"></script>\n    <script`)
      }
      reply(request, response, 200, body, mime[path.extname(file).toLowerCase()] ?? 'application/octet-stream')
    })().catch((error) => {
      const missing = ['ENOENT', 'ENOTDIR', 'EINVAL'].includes(error.code)
      reply(request, response, missing ? 404 : 500,
        missing ? 'File not found in the built renderer.\n' : 'Offline preview could not read the requested asset.\n')
      if (!missing) console.error('[renderer-smoke]', error.message)
    })
  })
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen({ host: '127.0.0.1', port, exclusive: true })
  })
}

async function main() {
  const server = await createRendererSmokeServer()
  try {
    await listen(server, 4178)
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
    console.log('[renderer-smoke] Port 4178 is occupied; choosing a free loopback port.')
    await listen(server, 0)
  }
  console.log([
    `[renderer-smoke] http://127.0.0.1:${server.address().port}/`,
    `[renderer-smoke] Serving actual assets from ${rendererPath}`,
    '[renderer-smoke] OFFLINE SAMPLE: state is per-document memory; reload resets it.',
    '[renderer-smoke] No native actions, user DB, external network, playback, or downloads.'
  ].join('\n'))
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    console.error('[renderer-smoke]', error.message)
    process.exitCode = 1
  })
}
