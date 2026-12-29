import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createLauncher } from '../host/launcher.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const mac = { skip: process.platform !== 'darwin' }
const app = join(root, 'app/build/MiniSkydive.app')
const read = file => readFileSync(file, 'utf8')

// Model a DSH package operation, including a failure *after* pnpm changed files.
const fakeCLI = `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log(process.env.VERSION || '0.3.0-rc.4')
  process.exit(0)
}
if (args.slice(0, 3).join(' ') !== 'plugin --profile web') process.exit(2)
process.chdir(process.env.DSH_HOME + '/profiles/web')
fs.appendFileSync('operations', args[3] + '\\n')
const p = JSON.parse(fs.readFileSync('package.json'))
const name = 'dsh-skydive'
const dest = 'node_modules/' + name
if (args[3] === 'add') {
  require('node:child_process').execFileSync('/usr/bin/tar', ['-xzf', args[4].slice(5)])
  fs.renameSync('package', dest)
  p.dependencies[name] = args[4]
  p.dsh.profile.bundles.push(name)
} else if (args[3] === 'remove' && args[4] === name) {
  if (args.slice(5).some(arg => !arg.startsWith('--config.'))) process.exit(5)
  delete p.dependencies[name]
  p.dsh.profile.bundles = p.dsh.profile.bundles.filter(id => id !== name)
  fs.rmSync(dest, { recursive: true })
} else process.exit(3)
if (process.env.CONCURRENT) p.dependencies.other = '2.0.0'
if (process.env.PENDING) {
  fs.mkdirSync('.plugin-manager', { recursive: true })
  fs.writeFileSync('.plugin-manager/run.json', '{}')
}
fs.writeFileSync('package.json', JSON.stringify(p))
fs.writeFileSync('pnpm-lock.yaml', 'changed')
if (process.env.FAIL) process.exit(4)
`

function fixture(t, installed = true) {
  const home = mkdtempSync(join(tmpdir(), 'skydive test-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = join(home, 'test cli.cjs')
  const profile = join(home, 'profiles/web')
  const path = name => join(profile, name)
  const env = { HOME: home, DSH_HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin' }
  writeFileSync(bin, fakeCLI, { mode: 0o700 })
  mkdirSync(path('node_modules/other'), { recursive: true })
  writeFileSync(path('node_modules/other/user-data'), 'keep')
  writeFileSync(path('cordis.patch.yml'), '# user settings')
  writeFileSync(path('pnpm-lock.yaml'), 'before')
  const dependencies = { other: '1.0.0' }
  const bundles = ['@deepseek-ai/dsh-web-app', 'other']
  if (installed) {
    dependencies['dsh-skydive'] = 'file:old.tgz'
    bundles.push('dsh-skydive')
    mkdirSync(path('node_modules/dsh-skydive'))
  }
  writeFileSync(path('package.json'), JSON.stringify({ dependencies, dsh: { profile: { bundles } } }))
  function run(action, extra = {}) {
    const args = ['--dsh-bin', bin]
    if (action === 'install') args.push('--app', app)
    const result = spawnSync(join(root, action + '_dsh.sh'), args, {
      cwd: home, env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000,
    })
    assert.ifError(result.error)
    assert.equal(read(path('cordis.patch.yml')), '# user settings')
    assert.equal(read(path('node_modules/other/user-data')), 'keep')
    return result
  }
  return { path, run }
}

test('wrong CLI version or profile stops before any package changes', mac, t => {
  const { path, run } = fixture(t)
  const version = run('install', { VERSION: '0.2.2-alpha.2' })
  assert.notEqual(version.status, 0)
  assert.match(version.stderr, /Expected DSH/)
  writeFileSync(path('package.json'), '{"dsh":{"profile":{"bundles":["custom"]}}}')
  const profile = run('install')
  assert.notEqual(profile.status, 0)
  assert.match(profile.stderr, /Web profile/)
  assert.equal(existsSync(path('operations')), false)
  assert.equal(read(path('pnpm-lock.yaml')), 'before')
})

test('uninstall is idempotent and keeps unrelated bundles', mac, t => {
  const { path, run } = fixture(t)
  for (let pass = 0; pass < 2; pass++) {
    const result = run('uninstall')
    assert.equal(result.status, 0, result.stderr)
  }
  assert.equal(read(path('operations')), 'remove\n')
  assert.deepEqual(JSON.parse(read(path('package.json'))).dsh.profile.bundles, ['@deepseek-ai/dsh-web-app', 'other'])
})

test('a failed package operation restores the prior manifest, lockfile and modules', mac, t => {
  const { path, run } = fixture(t)
  const original = read(path('package.json'))
  assert.notEqual(run('uninstall', { FAIL: '1' }).status, 0)
  assert.equal(read(path('operations')), 'remove\n')
  assert.equal(read(path('package.json')), original)
  assert.equal(read(path('pnpm-lock.yaml')), 'before')
  assert.equal(existsSync(path('node_modules/dsh-skydive')), true)
  assert.equal(existsSync(path('package.json.lock')), false)
})

test('concurrent changes to other plugins are preserved for manual recovery', mac, t => {
  const { path, run } = fixture(t)
  const result = run('uninstall', { FAIL: '1', CONCURRENT: '1' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Manual recovery/)
  assert.equal(JSON.parse(read(path('package.json'))).dependencies.other, '2.0.0')
  assert.ok(readdirSync(path('.')).some(file => file.startsWith('.skydive-backup-')))
})

test('rollback cannot move files while a DSH package process may be writing', mac, t => {
  const { path, run } = fixture(t)
  const result = run('uninstall', { FAIL: '1', PENDING: '1' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /operation still active/)
  assert.equal(read(path('pnpm-lock.yaml')), 'changed')
  assert.equal(existsSync(path('package.json.lock')), false)
  const snapshot = readdirSync(path('.')).find(file => file.startsWith('.skydive-backup-'))
  assert.equal(read(path(snapshot + '/pnpm-lock.yaml')), 'before')
})

test('install twice packs only the plugin and pins the chosen local app without launching it', mac, async t => {
  const status = await createLauncher({ target: () => realpathSync(app) }).status()
  if (!status.available) return t.skip('Requires a usable local macOS build')
  const { path, run } = fixture(t, false)
  for (let pass = 0; pass < 2; pass++) {
    const result = run('install')
    assert.equal(result.status, 0, result.stderr)
  }
  assert.equal(read(path('operations')), 'add\n')
  const plugin = path('node_modules/dsh-skydive')
  assert.equal(JSON.parse(read(join(plugin, 'target.json'))).appPath, realpathSync(app))
  assert.deepEqual(readdirSync(plugin).sort(), ['client', 'cordis.patch.yml', 'host', 'package.json', 'target.json'])

  // pnpm can record a file: spec relative to the profile directory.
  const manifest = JSON.parse(read(path('package.json')))
  const archive = manifest.dependencies['dsh-skydive'].slice(5)
  manifest.dependencies['dsh-skydive'] = 'file:' + relative(path('.'), archive)
  writeFileSync(path('package.json'), JSON.stringify(manifest))
  assert.equal(run('install').status, 0)
  assert.equal(read(path('operations')), 'add\n')

  manifest.dsh.profile.bundles.pop()
  writeFileSync(path('package.json'), JSON.stringify(manifest))
  assert.equal(run('install').status, 0)
  assert.equal(read(path('operations')), 'add\nremove\nadd\n')
  assert.deepEqual(JSON.parse(read(path('package.json'))).dsh.profile.bundles,
    ['@deepseek-ai/dsh-web-app', 'other', 'dsh-skydive'])
})
