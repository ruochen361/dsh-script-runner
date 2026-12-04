import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { scanWorkspace } from '../lib/import.mjs'

async function tree() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sr-import-'))
  await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(path.join(root, 'venv'), { recursive: true })
  await mkdir(path.join(root, '.git'), { recursive: true })
  await mkdir(path.join(root, 'scripts', 'deep', 'deeper'), { recursive: true })
  await writeFile(path.join(root, 'root.py'), 'print(1)')
  await writeFile(path.join(root, 'notes.txt'), 'skip')
  await writeFile(path.join(root, 'scripts', 'run.sh'), '#!/bin/bash\n')
  await writeFile(path.join(root, 'scripts', 'deep', 'mid.ps1'), 'param()')
  await writeFile(path.join(root, 'scripts', 'deep', 'deeper', 'too.py'), 'print(2)')
  await writeFile(path.join(root, 'node_modules', 'pkg', 'bad.py'), 'print(3)')
  await writeFile(path.join(root, 'venv', 'bad.py'), 'print(4)')
  await writeFile(path.join(root, '.git', 'bad.py'), 'print(5)')
  return root
}

test('扫描: 跳过 node_modules/.git/venv，遵守深度', async () => {
  const root = await tree()
  const result = await scanWorkspace({ dir: root, depth: 2 })
  const names = result.candidates.map((candidate) => path.relative(root, candidate.path)).sort()
  assert.deepEqual(names, ['root.py', 'scripts\\deep\\mid.ps1', 'scripts\\run.sh'])
  assert.equal(result.truncated, false)
  await rm(root, { recursive: true, force: true })
})

test('扫描: maxCandidates 截断', async () => {
  const root = await tree()
  const result = await scanWorkspace({ dir: root, depth: 3, maxCandidates: 1 })
  assert.equal(result.candidates.length, 1)
  assert.equal(result.truncated, true)
  await rm(root, { recursive: true, force: true })
})

test('扫描: 坏目录报 400', async () => {
  await assert.rejects(() => scanWorkspace({ dir: path.join(os.tmpdir(), 'sr-not-exist-xyz') }), (error) => error.status === 400 && error.code === 'bad_cwd')
  await assert.rejects(() => scanWorkspace({}), (error) => error.status === 400)
})
