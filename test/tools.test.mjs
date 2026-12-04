import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), 'sr-tools-'))
  process.env.DSH_HOME = home
  const scriptFile = path.join(home, 'daily.ps1')
  await writeFile(
    scriptFile,
    'param([Parameter(Mandatory=$true)][string]$Name, [int]$Count = 1, [switch]$Verbose)\nWrite-Output $Name\n',
  )
  const tools = new Map()
  const routes = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get() {
      return undefined
    },
    effect() {},
    inject(deps, callback) {
      const services = {
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        tools: {
          register(definition) {
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        },
      }
      const picked = {}
      for (const dep of deps) picked[dep] = services[dep]
      callback(picked)
    },
  }
  const { apply } = await import('../index.js')
  apply(ctx)
  return { home, scriptFile, tools, routes }
}

test('工具: script_add 入库并推断参数', async () => {
  const { home, scriptFile, tools } = await setup()
  const add = tools.get('script_add')
  assert.ok(add)
  const result = await add.execute({ name: 'Daily', path: scriptFile, description: '每天跑一次' }, {})
  assert.equal(result.id, 'daily')
  assert.equal(result.revision, 1)
  assert.equal(result.script.params.length, 3)
  assert.equal(result.script.source, 'agent')
  assert.ok(result.warnings.length >= 0)

  const disk = JSON.parse(await readFile(path.join(home, 'dsh-script-runner', 'registry.json'), 'utf8'))
  assert.equal(disk.revision, 1)
  assert.equal(disk.scripts[0].id, 'daily')
  await rm(home, { recursive: true, force: true })
})

test('工具: script_update 改名与清空参数', async () => {
  const { home, scriptFile, tools } = await setup()
  await tools.get('script_add').execute({ name: 'Daily', path: scriptFile }, {})
  const updated = await tools.get('script_update').execute({ id: 'daily', name: '新的名字', params: [] }, {})
  assert.equal(updated.script.name, '新的名字')
  assert.deepEqual(updated.script.params, [])
  assert.equal(updated.revision, 2)
  await rm(home, { recursive: true, force: true })
})

test('工具: 显式 id 撞车与未知 id 报错', async () => {
  const { home, scriptFile, tools } = await setup()
  await tools.get('script_add').execute({ name: 'Daily', path: scriptFile, id: 'fixed' }, {})
  await assert.rejects(() => tools.get('script_add').execute({ name: 'Again', path: scriptFile, id: 'fixed' }, {}), /id 已存在/)
  await assert.rejects(() => tools.get('script_update').execute({ id: 'missing', name: 'x' }, {}), /未知脚本/)
  await rm(home, { recursive: true, force: true })
})
