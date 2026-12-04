import test from 'node:test'
import assert from 'node:assert/strict'
import {
  allocateId,
  commandForPath,
  inferArgparseParams,
  inferClickParams,
  inferGetoptsParams,
  inferParamsFromText,
  inferPowerShellParams,
  slugify,
} from '../lib/infer.mjs'

test('参数推断: PowerShell param 块', () => {
  const text = `
param(
  [Parameter(Mandatory=$true)][string]$Name,
  [int]$Count = 3,
  [switch]$Verbose,
  [ValidateSet("fast","slow")][string]$Mode = "fast"
)
Write-Output $Name
`
  const params = inferPowerShellParams(text)
  assert.deepEqual(
    params.map((param) => [param.name, param.type, param.flag, param.required ?? false, param.default]),
    [
      ['Name', 'string', '-Name', true, undefined],
      ['Count', 'number', '-Count', false, 3],
      ['Verbose', 'switch', '-Verbose', false, undefined],
      ['Mode', 'enum', '-Mode', false, 'fast'],
    ],
  )
  assert.equal(params[0].inferred, true)
})

test('参数推断: Python argparse 选项、位置与开关', () => {
  const text = `
import argparse
p = argparse.ArgumentParser()
p.add_argument('--date', required=True, help='which day')
p.add_argument('--count', type=int, default=2)
p.add_argument('--mode', choices=['a','b'], default='a')
p.add_argument('--dry-run', action='store_true')
p.add_argument('target')
`
  const params = inferArgparseParams(text)
  assert.equal(params.length, 5)
  assert.deepEqual(params.map((param) => param.name), ['date', 'count', 'mode', 'dry_run', 'target'])
  assert.equal(params[0].required, true)
  assert.equal(params[0].description, 'which day')
  assert.equal(params[1].type, 'number')
  assert.deepEqual(params[2].values, ['a', 'b'])
  assert.equal(params[3].type, 'switch')
  assert.equal(params[4].position, 0)
})

test('参数推断: click 装饰器', () => {
  const text = `
import click
@click.command()
@click.option('--count', '-c', default=1, type=int, help='how many')
@click.option('--force', is_flag=True)
@click.argument('name')
def main(count, force, name): pass
`
  const params = inferClickParams(text)
  assert.deepEqual(params.map((param) => [param.name, param.type, param.flag ?? null]), [
    ['count', 'number', '--count'],
    ['force', 'switch', '--force'],
    ['name', 'string', null],
  ])
})

test('参数推断: getopts 的冒号表示带值', () => {
  const params = inferGetoptsParams('while getopts "ab:c" opt; do case $opt in a) ;; esac; done')
  assert.deepEqual(params.map((param) => [param.name, param.required ?? false]), [
    ['a', false],
    ['b', true],
    ['c', false],
  ])
})

test('参数推断: 不支持的扩展名不猜参数', () => {
  assert.deepEqual(inferParamsFromText('whatever', '.rb'), { params: [], inferred: false, reason: '不支持推断 .rb 脚本的参数' })
  assert.deepEqual(inferParamsFromText('console.log(1)', '.ps1'), { params: [], inferred: false })
})

test('解释器映射', () => {
  assert.deepEqual(commandForPath('C:\\a\\x.ps1'), ['pwsh', '-NoProfile', '-NonInteractive', '-File', 'C:\\a\\x.ps1'])
  assert.deepEqual(commandForPath('/a/x.py'), ['python', '/a/x.py'])
  assert.deepEqual(commandForPath('/a/x.cmd'), ['cmd', '/c', '/a/x.cmd'])
  assert.equal(commandForPath('/a/x.rb'), null)
})

test('id 生成: 中文走 hash，撞车加序号', () => {
  assert.equal(slugify('每日 备份!'), '')
  assert.equal(allocateId('每日备份', new Set(), () => 'abcd1234'), 's-abcd1234')
  assert.equal(allocateId('hello', new Set(['hello']), () => 'x'), 'hello-2')
  assert.equal(allocateId('x', new Set(), () => 'x'), 'x0')
})
