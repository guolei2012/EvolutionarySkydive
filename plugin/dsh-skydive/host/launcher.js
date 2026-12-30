import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const executable = 'Contents/MacOS/MiniSkydive'

// Do not pass DSH's credentials or project environment to the native app.
async function run(file, args) {
  const { stdout } = await exec(file, args, {
    env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    cwd: '/',
    timeout: 5000,
  })
  return stdout
}

async function installedTarget() {
  const file = new URL('../target.json', import.meta.url)
  return JSON.parse(await readFile(file, 'utf8')).appPath
}

// Only the installer selects a bundle. Never resolve an app by display name
// or accept a target, command, or arguments from a browser request.
export function createLauncher({ target = installedTarget, resolve = realpath, execute = run } = {}) {
  async function inspect() {
    const app = await target()
    if (!isAbsolute(app) || basename(app) !== 'MiniSkydive.app' || await resolve(app) !== app) {
      throw new Error('Invalid application path')
    }
    const binary = join(app, executable)
    if (await resolve(binary) !== binary) throw new Error('Invalid application executable')
    const plist = await execute('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')])
    const info = JSON.parse(plist)
    if (info.CFBundleIdentifier !== 'ai.miniskydive.app' || info.CFBundleExecutable !== 'MiniSkydive') {
      throw new Error('Unexpected application identity')
    }
    await execute('/usr/bin/codesign', ['--verify', '--strict', app])

    // An open backend port alone does not identify the macOS app or its copy.
    const processes = await execute('/bin/ps', ['-U', String(process.getuid()), '-ww', '-o', 'comm='])
    const copies = processes.split('\n').filter(path => path.endsWith('/' + executable))
    const running = copies.some(path => path.normalize() === binary.normalize())
    return { app, running, conflict: !running && copies.length > 0 }
  }

  async function launch() {
    const state = await inspect().catch(() => null)
    if (!state) {
      return { status: 404, body: { code: 'unavailable', message: '未找到有效的 MiniSkydive，请重新运行安装脚本。' } }
    }
    if (state.conflict) {
      return { status: 409, body: { code: 'other-copy', message: '另一个 MiniSkydive 副本正在运行，请先退出该副本。' } }
    }
    try {
      // A normal reopen restores the floating panel without interrupting work.
      await execute('/usr/bin/open', [state.app])
      return { status: 202, body: { accepted: true } }
    } catch {
      return { status: 502, body: { code: 'launch-failed', message: 'macOS 无法打开 MiniSkydive，请检查应用后重试。' } }
    }
  }

  let pending
  return {
    async status() {
      try {
        const { running, conflict } = await inspect()
        return { available: !conflict, running }
      } catch {
        return { available: false, running: false }
      }
    },
    open() {
      // Multiple browser tabs share this one in-flight Launch Services request.
      pending ??= launch().finally(() => { pending = undefined })
      return pending
    },
  }
}
