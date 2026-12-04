import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WORKER_NAME_MAX_CHARS, normalizeWorkerName } from '../src/host/worker-name.js'

test('normalizeWorkerName：trim、折叠内部空白并保留单行', () => {
  assert.equal(normalizeWorkerName('  dev   login  '), 'dev login')
  assert.equal(normalizeWorkerName('dev\u00a0login'), 'dev login')
  assert.equal(normalizeWorkerName('dev\u3000login'), 'dev login')
  assert.equal(normalizeWorkerName('dev-login'), 'dev-login')
  assert.equal(normalizeWorkerName('dev\tlogin'), 'dev login')
  assert.equal(normalizeWorkerName('a'.repeat(WORKER_NAME_MAX_CHARS)), 'a'.repeat(WORKER_NAME_MAX_CHARS))
})

test('normalizeWorkerName：拒绝控制字符、空名字与超长名字', () => {
  for (const name of [
    'a\nb', 'a\rb', 'a\u2028b', 'a\u2029b', 'a\u0085b',
    'a\n', 'a\r', 'a\u2028', 'a\u2029', '\na', 'a\x0b', 'a\f',
  ]) {
    assert.throws(() => normalizeWorkerName(name), /控制字符/, JSON.stringify(name))
  }
  for (const name of ['   ', '\u3000', '']) {
    assert.throws(() => normalizeWorkerName(name), /不能为空/)
  }
  assert.throws(() => normalizeWorkerName('x'.repeat(1000)), /40 字形簇/)
  assert.throws(() => normalizeWorkerName(7), /必须是字符串/)
})
