// Package only the two plugin entries, their manifest and the verified local target.
// The source checkout never contains installation-specific configuration.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { createLauncher } from '../host/launcher.js'

const plugin = fileURLToPath(new URL('../', import.meta.url))
const repo = resolve(plugin, '../..')
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'))
const { name, version, engines } = readJSON(join(plugin, 'package.json'))
const files = ['package.json', 'cordis.patch.yml', 'host/index.js', 'host/launcher.js', 'client/index.js']
const web = '@deepseek-ai/dsh-web-app'

function output(file, args, cwd) {
  return execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

// A source checkout and the npm CLI can share a profile but run different versions.
function runningSource() {
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-iTCP:3080', '-sTCP:LISTEN',
    '-u', String(process.getuid()), '-Fp'], { encoding: 'utf8' })
  const pid = result.stdout?.match(/^p(\d+)$/m)?.[1]
  if (!pid) return
  const command = output('/bin/ps', ['-ww', '-p', pid, '-o', 'command='])
  if (!/(?:^|[ /])apps\/cli\/src\/bin\.ts (?:--profile )?web(?: |$)/.test(command)) return
  return output('/usr/sbin/lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'])
    .split('\n').find(line => line.startsWith('n/'))?.slice(1)
}

function cliFor(options) {
  const root = options['dsh-root'] || (!options['dsh-bin'] && runningSource())
  const cwd = root ? realpathSync(root) : process.cwd()
  const bin = root ? process.execPath : options['dsh-bin'] || 'dsh'
  const prefix = root ? ['--import', 'tsx/esm', 'apps/cli/src/bin.ts'] : []
  if (root && !existsSync(join(cwd, 'apps/cli/src/bin.ts'))) throw Error('Expected a DSH source tree at ' + cwd)
  let current
  try {
    current = output(bin, [...prefix, '--version'], cwd)
  } catch {
    throw Error('Cannot run DSH. Specify --dsh-root DIR or --dsh-bin PATH for the Web installation.')
  }
  console.log('DSH Web:', current, root ? cwd : bin)
  if (!/^0\.3\.(?:0(?:-rc\.(?:[4-9]|\d{2,}))?|[1-9]\d*(?:-[\w.-]+)?)$/.test(current)) {
    throw Error('Expected DSH ' + engines.dsh + '. Use --dsh-root for the active DSH source checkout.')
  }
  return args => execFileSync(bin, [...prefix, 'plugin', '--profile', 'web', ...args], {
    cwd, stdio: 'inherit',
  })
}

async function application(custom) {
  const app = custom || join(repo, 'app/build/MiniSkydive.app')
  if (!custom) {
    const brain = join(homedir(), 'Library/Application Support/Skydive-Agent/brain.json')
    if (existsSync(brain)) {
      const record = readJSON(brain)
      if (existsSync(record.python) && existsSync(join(record.root, 'config.toml')) &&
          realpathSync(record.root) !== repo) {
        throw Error('Another checkout owns the MiniSkydive backend. Resolve this conflict before installing.')
      }
    }
    if (!existsSync(app) || !existsSync(join(repo, '.venv/bin/python'))) {
      // The source build resolves its backend relative to the app. Do not
      // replace a global installation record when building for DSH.
      execFileSync('/bin/bash', [join(repo, 'install.sh')], {
        cwd: repo, stdio: 'inherit', env: { ...process.env, SKYDIVE_SKIP_BRAIN_JSON: '1' },
      })
    }
  }
  const path = realpathSync(app)
  const state = await createLauncher({ target: () => path }).status()
  if (!state.available) throw Error('Check the MiniSkydive.app signature and close any other installed copy.')
  return path
}

function pack(home, appPath) {
  const dir = join(home, 'plugin-packages')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stage = mkdtempSync(join(dir, '.skydive-'))
  try {
    const pkg = join(stage, 'package')
    const digest = createHash('sha256')
    for (const file of [...files, 'target.json']) {
      const bytes = file === 'target.json' ? JSON.stringify({ appPath }) : readFileSync(join(plugin, file))
      digest.update(file).update(bytes)
      mkdirSync(dirname(join(pkg, file)), { recursive: true })
      writeFileSync(join(pkg, file), bytes)
    }
    const archive = join(dir, name + '-' + version + '-' + digest.digest('hex').slice(0, 16) + '.tgz')
    if (!existsSync(archive)) {
      execFileSync('/usr/bin/tar', ['-czf', 'plugin.tgz', 'package'], {
        cwd: stage, env: { COPYFILE_DISABLE: '1', PATH: '/usr/bin:/bin' },
      })
      renameSync(join(stage, 'plugin.tgz'), archive)
    }
    return archive
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function matches(profile, appPath) {
  const installed = join(profile, 'node_modules', name)
  try {
    return readJSON(join(installed, 'target.json')).appPath === appPath &&
      files.every(file => readFileSync(join(installed, file)).equals(readFileSync(join(plugin, file))))
  } catch {
    return false
  }
}

function otherSettings(manifest) {
  const copy = structuredClone(manifest)
  copy.dependencies ??= {}
  delete copy.dependencies[name]
  const profile = copy.dsh.profile
  profile.bundles = profile.bundles.filter(item => item !== name)
  return copy
}

function sameArchive(profile, spec, archive) {
  if (!spec?.startsWith('file:')) return false
  const path = spec.slice(5)
  return resolve(profile, path.startsWith('~/') ? join(homedir(), path.slice(2)) : path) === archive
}

// DSH serializes pnpm with its own lock. Some failed pnpm runs can still
// leave changed files. Keep a private snapshot until post-install checks pass.
function update(profile, before, operation) {
  const lock = join(profile, 'package.json.lock')
  if (existsSync(lock)) throw Error('DSH is changing this profile. Retry after it finishes.')
  const snapshot = mkdtempSync(join(profile, '.skydive-backup-'))
  const managed = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'node_modules']
  let keep = false
  try {
    for (const file of managed) {
      const path = join(profile, file)
      if (existsSync(path)) cpSync(path, join(snapshot, file), { recursive: true, verbatimSymlinks: true })
    }
    if (!isDeepStrictEqual(before, readJSON(join(profile, 'package.json')))) throw Error('Profile changed. Retry.')
    try {
      operation()
    } catch (error) {
      keep = true
      try {
        writeFileSync(lock, String(process.pid) + '\n', { flag: 'wx', mode: 0o600 })
        try {
          if (existsSync(join(profile, '.plugin-manager/run.json'))) throw Error('DSH package operation still active')
          const current = readJSON(join(profile, 'package.json'))
          if (!isDeepStrictEqual(otherSettings(current), otherSettings(before))) throw Error('Other settings changed')
          for (const file of managed) {
            const path = join(profile, file)
            const saved = join(snapshot, file)
            if (existsSync(path)) renameSync(path, join(snapshot, 'failed-' + file))
            if (existsSync(saved)) renameSync(saved, path)
          }
        } finally {
          rmSync(lock, { force: true })
        }
      } catch (rollback) {
        throw Error(error.message + '\nManual recovery needed: ' + rollback.message + '. Backup: ' + snapshot)
      }
      keep = false
      throw Error(error.message + '\nRestored the previous DSH Web installation.')
    }
  } finally {
    if (!keep) rmSync(snapshot, { recursive: true, force: true })
  }
}

async function main() {
  const [action, ...args] = process.argv.slice(2)
  const { values } = parseArgs({ args, options: {
    'dsh-root': { type: 'string' }, 'dsh-bin': { type: 'string' },
    app: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  } })
  if (values.help) {
    console.log('Usage: ./' + action + '_dsh.sh [--dsh-root DIR | --dsh-bin PATH]' +
      (action === 'install' ? ' [--app PATH/TO/MiniSkydive.app]' : '') + '\nUses DSH_HOME (default ~/.dsh) and the web profile.')
    return
  }
  if (process.platform !== 'darwin' || !['install', 'uninstall'].includes(action)) throw Error('Requires macOS.')
  if (values['dsh-root'] && values['dsh-bin']) throw Error('Choose either --dsh-root or --dsh-bin.')
  const home = resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'))
  process.env.DSH_HOME = home
  const profile = join(home, 'profiles/web')
  const manifest = join(profile, 'package.json')
  if (!existsSync(manifest)) throw Error('Start DSH Web once or set DSH_HOME. Missing ' + manifest)
  const before = readJSON(manifest)
  if (!before.dsh?.profile?.bundles?.includes(web)) throw Error('Expected a DSH Web profile at ' + profile)
  const install = action === 'install'
  const registrations = before.dsh.profile.bundles.filter(item => item === name).length
  const spec = before.dependencies?.[name]
  if (!install && !registrations && !spec) {
    console.log('Skydive is already uninstalled.')
    return
  }
  const cli = cliFor(values)
  const appPath = install ? await application(values.app) : undefined
  const archive = install ? pack(home, appPath) : undefined
  if (install && registrations === 1 && sameArchive(profile, spec, archive) && matches(profile, appPath)) {
    console.log('Skydive is already installed and enabled.')
    return
  }
  update(profile, before, () => {
    // pnpm remove only accepts these settings via --config.*.
    // DSH auto-enables newly added dependencies only. Repair a missing or
    // duplicate bundle selection as part of the same rollback transaction.
    if (!install || (spec && registrations !== 1)) {
      cli(['remove', name, '--config.ignore-scripts=true', '--config.prefer-offline=true'])
    }
    if (install) cli(['add', 'file:' + archive, '--ignore-scripts', '--prefer-offline'])
    const after = readJSON(manifest)
    if (!isDeepStrictEqual(otherSettings(before), otherSettings(after))) throw Error('Unexpected DSH profile changes.')
    const selected = after.dsh.profile.bundles.filter(item => item === name).length
    if (install ? selected !== 1 || !matches(profile, appPath) : selected || after.dependencies?.[name]) {
      throw Error('Could not verify Skydive in the web profile.')
    }
  })
  console.log('Skydive ' + (install ? 'installed' : 'removed') + '. Restart DSH Web, then refresh the page.')
}

main().catch(error => {
  console.error('Skydive: ' + error.message)
  process.exitCode = 1
})
