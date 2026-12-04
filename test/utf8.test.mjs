import test from 'node:test'
import assert from 'node:assert/strict'
import { createLogDecoder, isAscii, utf8Status } from '../lib/utf8.mjs'

function decoderFor(encoding = 'auto') {
  const chunks = []
  const decoder = createLogDecoder(encoding, (buffer) => chunks.push(buffer))
  return { decoder, text: () => Buffer.concat(chunks).toString('utf8') }
}

test('utf8: ASCII 判定与立即落盘', () => {
  assert.equal(isAscii(Buffer.from('plain ascii')), true)
  assert.equal(isAscii(Buffer.from([0x61, 0x80])), false)
  const { decoder, text } = decoderFor()
  decoder.write(Buffer.from('hello '))
  assert.equal(text(), 'hello ')
  decoder.write(Buffer.from('world'))
  decoder.end()
  assert.equal(text(), 'hello world')
})

test('utf8: 严格判定区分完整/截断/非法', () => {
  assert.equal(utf8Status(Buffer.from([0xe4, 0xb8, 0xad])), 'valid')
  assert.equal(utf8Status(Buffer.from([0xe4, 0xb8])), 'incomplete')
  assert.equal(utf8Status(Buffer.from([0xd6, 0xd0])), 'invalid')
})

test('utf8: 多字节字符跨 chunk 拼接', () => {
  const bytes = Buffer.from('中文测试', 'utf8')
  const { decoder, text } = decoderFor()
  for (let index = 0; index < bytes.length; index += 1) decoder.write(bytes.subarray(index, index + 1))
  decoder.end()
  assert.equal(text(), '中文测试')
})

test('utf8: auto 在 GBK 字节上回退 gbk', () => {
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4])
  const { decoder, text } = decoderFor()
  decoder.write(gbk)
  decoder.end()
  assert.equal(text(), '中文')
})

test('utf8: ASCII 之后出现 GBK 中文，前半段不重复', () => {
  const { decoder, text } = decoderFor()
  decoder.write(Buffer.from('abc'))
  decoder.write(Buffer.from([0xd6, 0xd0]))
  decoder.write(Buffer.from([0xce, 0xc4]))
  decoder.end()
  assert.equal(text(), 'abc中文')
})

test('utf8: 显式 gbk 跨 chunk', () => {
  const { decoder, text } = decoderFor('gbk')
  decoder.write(Buffer.from([0xd6]))
  decoder.write(Buffer.from([0xd0, 0xce, 0xc4]))
  decoder.end()
  assert.equal(text(), '中文')
})

test('utf8: format=auto 下 ASCII 与 UTF-8 混合', () => {
  const { decoder, text } = decoderFor()
  decoder.write(Buffer.from('start '))
  const bytes = Buffer.from('中文', 'utf8')
  for (let index = 0; index < bytes.length; index += 1) decoder.write(bytes.subarray(index, index + 1))
  decoder.end()
  assert.equal(text(), 'start 中文')
})
