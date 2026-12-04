import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RegistryStore, normalizeRegistry, normalizeScript } from '../lib/registry.mjs'

const good = {
  id: 'run-tests',
  name: '跑测试',
  command: ['node', '--test'],
  cwd: process.cwd(),
  params: [{ name: 'filter', type: 'string', flag: '--test-name-pattern' }],
  env: { NODE_OPTIONS: '--no-warnings' },
  timeoutMs: 10,
}

test('registry: 正常项归一化与夹取', () => {
  const { script, problems } = normalizeScript(good)
  assert.equal(script.id, 'run-tests')
  assert.equal(script.timeoutMs, 1000)
  assert.equal(script.encoding, 'auto')
  assert.equal(script.visibility, 'normal')
  assert.deepEqual(script.tags, [])
  assert.equal(problems.length, 1)
})

test('registry: 坏项只影响自己', () => {
  const result = normalizeRegistry({
    version: 1,
    revision: 7,
    scripts: [
      good,
      { id: 'Bad Id', command: ['x'], cwd: process.cwd() },
      { id: 'no-command', cwd: process.cwd() },
      { id: 'relative-cwd', command: ['x'], cwd: './tmp' },
      { ...good },
      { ...good, id: 'archived-one', visibility: 'archived' },
    ],
  })
  assert.equal(result.fatal, false)
  assert.deepEqual(result.scripts.map((item) => item.id), ['run-tests', 'archived-one'])
  assert.equal(result.scripts[1].archived, true)
  assert.ok(result.problems.some((item) => /id 重复/.test(item.message)))
  assert.ok(result.problems.some((item) => /cwd 必须是绝对路径/.test(item.message)))
})

test('registry: 版本不认识时整份不加载', () => {
  const result = normalizeRegistry({ version: 99, scripts: [good] })
  assert.equal(result.fatal, true)
  assert.deepEqual(result.scripts, [])
})

test('registry: 参数声明错误被记录并跳过', () => {
  const { script, problems } = normalizeScript({
    ...good,
    params: [
      { name: 'ok', type: 'number' },
      { name: 'bad name', type: 'string' },
      { name: 'mode', type: 'enum', values: [] },
      { name: 'mode2', type: 'enum', values: ['a', 'b'], default: 'c' },
    ],
  })
  assert.deepEqual(script.params.map((param) => param.name), ['ok', 'mode2'])
  assert.ok(problems.some((item) => /参数名非法/.test(item.message)))
  assert.ok(problems.some((item) => /缺少 values/.test(item.message)))
  assert.ok(problems.some((item) => /默认值不在 values 中/.test(item.message)))
})

test('registry: 文件缺失/损坏都有可读 problem', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sr-registry-'))
  const store = new RegistryStore({ file: path.join(dir, 'registry.json') })
  const missing = await store.load()
  assert.equal(missing.scripts.length, 0)
  assert.match(missing.problems[0].message, /不存在/)

  const file = path.join(dir, 'registry.json')
  await writeFile(file, '{ broken', 'utf8')
  const broken = await store.load({ force: true })
  assert.equal(broken.fatal, true)
  assert.match(broken.problems[0].message, /解析失败/)
})
