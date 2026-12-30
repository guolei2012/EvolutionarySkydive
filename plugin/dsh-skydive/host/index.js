import { createLauncher } from './launcher.js'

export const name = 'dsh-skydive'
export const inject = ['webServer', 'connection']

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

function allowed(ctx, req, peer) {
  const server = ctx.webServer
  const headers = req.headers
  if (peer?.principal?.kind !== 'owner' || ctx.connection.allowsRemoteAuthorities !== false ||
      !loopback.has(server.host) || !loopback.has(req.socket.remoteAddress)) return false
  if (Object.keys(headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-'))) return false
  if (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin') return false

  // Bind requests to the actual listener, including its port. Browsers may omit
  // Origin on GET, but must supply it on the state-changing POST.
  const host = headers.host
  return ['localhost', '127.0.0.1', '[::1]'].some(address => {
    const origin = new URL(`${server.protocol}//${address}:${server.port}`)
    return host === origin.host && (headers.origin === origin.origin ||
      (req.method === 'GET' && headers.origin === undefined))
  })
}

async function emptyObject(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > 256) {
      req.resume()
      return false
    }
    chunks.push(chunk)
  }
  return /^[ \r\n\t]*\{[ \r\n\t]*\}[ \r\n\t]*$/.test(Buffer.concat(chunks).toString('utf8'))
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

export function registerRoutes(ctx, launcher, localMac) {
  for (const [method, path] of [['GET', '/api/skydive/status'], ['POST', '/api/skydive/open']]) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path,
      async handler(req, res, peer) {
        if (!localMac || !allowed(ctx, req, peer)) {
          return send(res, 403, { code: 'forbidden', message: '仅限已授权的本机 DSH 用户使用。' })
        }
        if (req.method !== method) {
          res.setHeader('Allow', method)
          return send(res, 405, { code: 'method-not-allowed', message: '请求方法不正确。' })
        }
        if (method === 'GET') return send(res, 200, await launcher.status())
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return send(res, 415, { code: 'invalid-type', message: '仅接受 JSON 请求。' })
        }
        if (req.url !== path || !await emptyObject(req).catch(() => false)) {
          return send(res, 400, { code: 'invalid-request', message: '启动请求不接受参数。' })
        }
        const { status, body } = await launcher.open()
        send(res, status, body)
      },
    }), `skydive: ${method} ${path}`)
  }
}

export function apply(ctx) {
  const localMac = process.platform === 'darwin' && !process.env.SSH_CONNECTION && !process.env.SSH_TTY
  registerRoutes(ctx, createLauncher(), localMac)
}
