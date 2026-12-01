import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { formatPageError, watchProblems } from './e2e/harness.mjs'

/** 造一个只发 console / pageerror 事件的假页面。 */
function fakePage() {
  return new EventEmitter()
}

/**
 * 宿主在「视图 ready 之前被 release」时打出的那条 error。
 *
 * 原文来自 `ui-sidebar-right/src/client/session-view.ts` 的 `console.error('Sidebar Session opening failed:', error)`。
 */
const SESSION_RELEASED = 'Sidebar Session opening failed: Error: Session reference "session-1" is released\n    at ClientSessionReference.binding'

test('未捕获异常与普通 console.error 仍然是失败', () => {
  const page = fakePage()
  const problems = watchProblems(page)
  page.emit('pageerror', new Error('boom'))
  page.emit('console', { type: () => 'error', text: () => '真实故障：订阅断了' })
  assert.equal(problems.length, 2)
  assert.match(problems[0], /^pageerror: boom\nname: Error\nstack: Error: boom/)
  assert.equal(problems[1], 'console.error: 真实故障：订阅断了')
  assert.match(formatPageError({ name: '', message: 'x' }), /^pageerror: x\nname: Error\nstack: \(no stack\)$/)
})

test('宿主的 session 引用释放是预期取消，按文案放行', () => {
  const page = fakePage()
  const problems = watchProblems(page)
  page.emit('console', { type: () => 'error', text: () => SESSION_RELEASED })
  assert.deepEqual(problems, [])
})

test('放行只认这一条：同一前缀但不同原因的 error 仍然报', () => {
  const page = fakePage()
  const problems = watchProblems(page)
  page.emit('console', { type: () => 'error', text: () => 'Sidebar Session opening failed: Error: network down' })
  assert.deepEqual(problems, ['console.error: Sidebar Session opening failed: Error: network down'])
})

test('同前缀 + 真实错误里夹着 `is released` 仍然报', () => {
  // 三条都实测过被旧正则 `.*is released` 误放行：聚合错误、内存释放、超时重试。
  const leaked = [
    'Sidebar Session opening failed: AggregateError: [Session reference "s" is released, TimeoutError: channel stuck]',
    'Sidebar Session opening failed: Error: buffer is released while reading',
    'Sidebar Session opening failed: RetryError: retry after timeout, session is released',
  ]
  for (const text of leaked) {
    const page = fakePage()
    const problems = watchProblems(page)
    page.emit('console', { type: () => 'error', text: () => text })
    assert.deepEqual(problems, [`console.error: ${text}`])
  }
})

test('归集数组可复用：多个页面写同一个 problems', () => {
  const problems = []
  const first = fakePage()
  const second = fakePage()
  watchProblems(first, problems)
  watchProblems(second, problems)
  first.emit('pageerror', new Error('a'))
  second.emit('pageerror', new Error('b'))
  assert.equal(problems.length, 2)
  assert.match(problems[0], /^pageerror: a\n/)
  assert.match(problems[1], /^pageerror: b\n/)
})

test('expected 只放行命中的 console.error，不误伤另一条', () => {
  const page = fakePage()
  const problems = []
  watchProblems(page, problems, { expectedConsoleErrors: [/^known: /] })
  page.emit('console', { type: () => 'error', text: () => 'known: 预期错误' })
  page.emit('console', { type: () => 'error', text: () => 'other: 不应放行' })
  assert.deepEqual(problems, ['console.error: other: 不应放行'])
})

test('没有 expected 时 console.error 照常进 problems', () => {
  const page = fakePage()
  const problems = []
  watchProblems(page, problems)
  page.emit('console', { type: () => 'error', text: () => 'known: 预期错误' })
  page.emit('console', { type: () => 'error', text: () => 'other: 不应放行' })
  assert.deepEqual(problems, [
    'console.error: known: 预期错误',
    'console.error: other: 不应放行',
  ])
})

test('pageerror 即使有 expected 也永不判绿', () => {
  const page = fakePage()
  const problems = []
  watchProblems(page, problems, { expectedConsoleErrors: [/^known: /] })
  page.emit('pageerror', new Error('boom'))
  assert.equal(problems.length, 1)
  assert.match(problems[0], /^pageerror: boom/)
})
