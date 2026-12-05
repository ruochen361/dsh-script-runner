import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { Catalog } from '../lib/catalog.mjs'

const PS1 = `param(
  [Parameter(Mandatory=$true)][string]$Name,
  [int]$Count = 2,
  [switch]$Verbose
)
Write-Output $Name
`

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sr-catalog-'))
  const file = path.join(root, 'hello.ps1')
  await writeFile(file, PS1)
  const registryFile = path.join(root, 'registry.json')
  const catalog = new Catalog({ file: registryFile, now: () => '2026-01-01T00:00:00.000Z', home: root })
  return { root, file, registryFile, catalog }
}

test('写入: script_add 推断参数、自动 id、版本 +1', async () => {
  const { root, file, registryFile, catalog } = await setup()
  const result = await catalog.addFromAgent({ name: 'Hello World', path: file })
  assert.equal(result.script.id, 'hello-world')
  assert.equal(result.revision, 1)
  assert.equal(result.script.source, 'agent')
  assert.deepEqual(result.script.params.map((param) => param.name), ['Name', 'Count', 'Verbose'])
  assert.ok(result.script.file.size > 0)

  const disk = JSON.parse(await readFile(registryFile, 'utf8'))
  assert.equal(disk.revision, 1)
  assert.equal(disk.scripts.length, 1)
  await rm(root, { recursive: true, force: true })
})

test('写入: revision 冲突返 stale_registry，归档与恢复', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1') })
  const revision = added.revision

  await assert.rejects(
    () => catalog.save({ revision: revision - 1, script: { id: added.script.id, name: 'stale' } }),
    (error) => error.code === 'stale_registry' && error.status === 409,
  )

  const archived = await catalog.archive({ revision, id: added.script.id })
  assert.equal(archived.script.visibility, 'archived')
  assert.equal(archived.script.archived, true)
  assert.equal(archived.revision, revision + 1)

  const restored = await catalog.restore({ revision: archived.revision, id: added.script.id })
  assert.equal(restored.script.visibility, 'normal')
  assert.equal(restored.script.archived, false)
  assert.equal(restored.script.archivedAt, null)
  await rm(root, { recursive: true, force: true })
})

test('写入: 页面保存可改名改参数，推断标记被确认', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1') })
  const params = added.script.params.map((param) => ({ ...param, inferred: false }))
  const saved = await catalog.save({
    revision: added.revision,
    script: { ...added.script, name: '改名后', description: '说明', params },
  })
  assert.equal(saved.script.name, '改名后')
  assert.equal(saved.script.description, '说明')
  assert.equal(saved.script.params[0].inferred, false)
  assert.equal(saved.revision, added.revision + 1)
  await rm(root, { recursive: true, force: true })
})

test('写入: 页面保存不能改命令/环境，也不能新建脚本', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1') })
  const original = { command: added.script.command, env: added.script.env }
  const saved = await catalog.save({
    revision: added.revision,
    script: {
      ...added.script,
      name: '改名',
      command: [process.execPath, '-e', 'console.log("hacked")'],
      env: { HACKED: '1' },
      visibility: 'agent-only',
    },
  })
  assert.equal(saved.script.name, '改名')
  assert.deepEqual(saved.script.command, original.command)
  assert.deepEqual(saved.script.env, original.env)
  assert.equal(saved.script.visibility, 'normal')
  await assert.rejects(
    () => catalog.save({ revision: saved.revision, script: { id: 'not-there', name: 'x' } }),
    (error) => error.code === 'unknown_script' && error.status === 404,
  )
  await rm(root, { recursive: true, force: true })
})

test('写入: 页面保存不会让归档脚本复活', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1') })
  const archived = await catalog.archive({ revision: added.revision, id: added.script.id })
  const saved = await catalog.save({
    revision: archived.revision,
    script: { id: added.script.id, visibility: 'normal', name: '改名' },
  })
  assert.equal(saved.script.visibility, 'archived')
  assert.equal(saved.script.archived, true)
  assert.equal(saved.script.archivedAt, archived.script.archivedAt)
  await rm(root, { recursive: true, force: true })
})

test('写入: 改 path 保留 agent-only 与 archived 状态', async () => {
  const { root, catalog } = await setup()
  const other = path.join(root, 'other.ps1')
  await writeFile(other, 'param([string]$Target = "x")\nWrite-Output $Target\n')
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1'), visibility: 'agent-only' })
  assert.equal(added.script.visibility, 'agent-only')

  const updated = await catalog.update({ id: added.script.id, patch: { path: other } })
  assert.equal(updated.script.visibility, 'agent-only')
  assert.equal(updated.script.archived, false)

  const archived = await catalog.archive({ revision: updated.revision, id: added.script.id })
  const again = await catalog.update({ id: added.script.id, patch: { path: other } })
  assert.equal(again.script.visibility, 'archived')
  assert.equal(again.script.archived, true)
  assert.equal(again.script.archivedAt, archived.script.archivedAt)
  await rm(root, { recursive: true, force: true })
})

test('写入: 显式 id 撞车返 id_taken，未知 id 更新返 404', async () => {
  const { root, catalog } = await setup()
  await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1'), id: 'fixed' })
  await assert.rejects(
    () => catalog.addFromAgent({ name: 'Again', path: path.join(root, 'hello.ps1'), id: 'fixed' }),
    (error) => error.code === 'id_taken' && error.status === 409,
  )
  await assert.rejects(
    () => catalog.update({ id: 'missing', patch: { name: 'x' } }),
    (error) => error.code === 'unknown_script' && error.status === 404,
  )
  await rm(root, { recursive: true, force: true })
})

test('写入: 宿主解析不到裸命令时改写为 PATH 上的绝对路径', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sr-catalog-'))
  const bin = path.join(root, 'bin')
  await mkdir(bin, { recursive: true })
  const fake = process.platform === 'win32' ? path.join(bin, 'faketool.exe') : path.join(bin, 'faketool')
  await writeFile(fake, '')
  const oldPath = process.env.PATH
  process.env.PATH = `${bin}${path.delimiter}${oldPath ?? ''}`
  try {
    const catalog = new Catalog({
      file: path.join(root, 'registry.json'),
      home: root,
      resolveExecutable: async (command) => {
        if (command === 'faketool') throw new Error('not found')
        return command
      },
    })
    const added = await catalog.addFromAgent({ name: 'Tool', argv: ['faketool', '--go'], cwd: root })
    assert.equal(added.script.command[0].toLowerCase(), fake.toLowerCase())
    assert.ok(added.warnings.some((item) => item.includes('已改写为绝对路径')))
  } finally {
    process.env.PATH = oldPath
  }
  await rm(root, { recursive: true, force: true })
})

test('写入: script_update 只给 argv 时不会被原 path 覆盖', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Interp', path: path.join(root, 'hello.ps1') })
  const updated = await catalog.update({ id: added.script.id, patch: { argv: ['node', '-e', 'console.log(1)'] } })
  assert.deepEqual(updated.script.command, ['node', '-e', 'console.log(1)'])
  assert.equal(updated.script.name, 'Interp')
  assert.equal(updated.script.file?.path, path.join(root, 'hello.ps1'))
  assert.deepEqual(updated.script.params.map((param) => param.name), ['Name', 'Count', 'Verbose'])
  await rm(root, { recursive: true, force: true })
})

test('写入: script_update 换 path 会重建命令并重新推断', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Hello', path: path.join(root, 'hello.ps1') })
  const other = path.join(root, 'other.ps1')
  await writeFile(other, 'param([string]$Target = "x")\nWrite-Output $Target\n')
  const updated = await catalog.update({ id: added.script.id, patch: { path: other } })
  assert.equal(updated.script.command.at(-1), other)
  assert.deepEqual(updated.script.params.map((param) => param.name), ['Target'])
  assert.equal(updated.script.name, 'Hello')
  await rm(root, { recursive: true, force: true })
})

test('写入: 相对 path 按 cwd 解析，不是 cwd 的父目录', async () => {
  const { root, catalog } = await setup()
  const added = await catalog.addFromAgent({ name: 'Rel', path: 'hello.ps1', cwd: root })
  assert.equal(added.script.command.at(-1), path.join(root, 'hello.ps1'))
  assert.ok(added.warnings.some((item) => item.includes('已解析为绝对路径')))
  assert.ok(!added.warnings.some((item) => item.includes('file 必须是')))
  await rm(root, { recursive: true, force: true })
})

test('写入: 不支持的扩展名与坏字段被拒', async () => {
  const { root, catalog } = await setup()
  await assert.rejects(
    () => catalog.addFromAgent({ name: 'Ruby', path: path.join(root, 'x.rb') }),
    (error) => error.status === 400,
  )
  await assert.rejects(() => catalog.addFromAgent({ name: '', path: path.join(root, 'hello.ps1') }), (error) => error.status === 400)
  assert.equal(await catalog.mutate(null, async () => ({ changed: false })).then((result) => result.changed), false)
  await rm(root, { recursive: true, force: true })
})
