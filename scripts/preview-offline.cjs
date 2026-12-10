/** Local-only preview of the Android Web UI with synthetic bridge responses. */
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const assets = path.join(root, 'android/app/src/main/assets/web')
const fixture = fs.readFileSync(path.join(__dirname, 'fixture/android-web-smoke-preload.cjs'), 'utf8')
const args = process.argv.slice(2)
const supported = ['--manual-update-preview', '--tv-preview']
if (args.some((arg) => !supported.includes(arg)) || new Set(args).size !== args.length) {
  throw new Error('Usage: npm run preview:offline -- [--manual-update-preview] [--tv-preview]')
}
const previewArgs = args.includes('--manual-update-preview') ? ['--manual-update-preview'] : ['--update-preview']
const television = args.includes('--tv-preview')
  ? `Object.defineProperty(navigator, 'userAgent', { configurable: true, value: navigator.userAgent + ' LibreTVTV/1.0' });`
  : ''
const script = `(() => { ${television} const process = { argv: ${JSON.stringify(previewArgs)} }; ${fixture}\n })();`
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname
  if (pathname === '/__offline_fixture.js') {
    response.writeHead(200, { 'Content-Type': types['.js'], 'Cache-Control': 'no-store' })
    response.end(script)
    return
  }
  const file = path.resolve(assets, `.${decodeURIComponent(pathname === '/' ? '/index.html' : pathname)}`)
  if (!file.startsWith(`${assets}${path.sep}`)) { response.writeHead(403); response.end(); return }
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) throw new Error('Not a file')
    let data = fs.readFileSync(file)
    if (path.extname(file) === '.html') data = Buffer.from(data.toString().replace('<head>', '<head><script src="/__offline_fixture.js"></script>'))
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    response.end(data)
  } catch { response.writeHead(404); response.end('Not found') }
})
server.listen(0, '127.0.0.1', () => console.log(`Offline UI preview: http://127.0.0.1:${server.address().port}`))
process.on('SIGTERM', () => server.close())
process.on('SIGINT', () => server.close())
