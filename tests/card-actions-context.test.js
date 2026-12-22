import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { renderCardContext } from '../src/host/cards/card-context.js'
import { createCardStore } from '../src/host/cards/store.js'
import { cleanupTempDirs, makeTempDir } from './helpers/temp-dir.js'

after(cleanupTempDirs)

function binding(extra = {}) {
  return {
    cardId: 'card-1',
    number: 7,
    title: '上下文卡片',
    revision: 1,
    slot: 'dev',
    status: 'active',
    spec: '',
    links: [],
    ...extra,
  }
}

test('真实落盘后的动作状态进入 worker 的卡片上下文，并保留结果说明', async () => {
  const home = await makeTempDir('dsh-leader-agent-card-action-context-')
  let now = 10
  const store = createCardStore({ home, clock: () => now })
  const card = await store.create({
    title: '带动作的卡',
    slots: { dev: { sessionId: 'worker-1' } },
  })
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '先跑回归' })
  now = 20
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  now = 30
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'complete', summary: '已合并 PR #8' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理旧分支' })
  const text = renderCardContext({ sessionId: 'worker-1', cardIndex: store.cardIndex })
  assert.match(text, /^合并：已完成：已合并 PR #8$/m)
  assert.match(text, /^清理：等待用户批准：清理旧分支$/m)
  assert.ok(text.indexOf('合并：') < text.indexOf('清理：'))
  assert.doesNotMatch(text, /归档是终态/)
})

test('卡片上下文按固定顺序呈现五种动作状态', () => {
  const expected = new Map([
    ['requested', '合并：等待用户批准'],
    ['approved', '合并：用户已批准，等待 leader 执行并回填'],
    ['rejected', '合并：用户已拒绝'],
    ['completed', '合并：已完成'],
    ['failed', '合并：执行失败'],
  ])
  for (const [status, line] of expected) {
    const text = renderCardContext({
      sessionId: 'worker-1',
      cardIndex: new Map([['worker-1', [binding({ merge: { status } })]]]),
    })
    assert.ok(text.includes('\n' + line + '\n'), status + ' 缺少状态行：' + line)
  }
})

test('没有说明的动作不渲染冒号，非法动作记录被忽略', () => {
  const text = renderCardContext({
    sessionId: 'worker-1',
    cardIndex: new Map([['worker-1', [
      binding({ merge: { status: 'requested' }, cleanup: { status: 'pending', summary: '不应出现' } }),
    ]]]),
  })
  assert.match(text, /^合并：等待用户批准$/m)
  assert.doesNotMatch(text, /^清理：/m)
  assert.doesNotMatch(text, /不应出现/)
})

test('归档卡仍带出动作事实，并保留归档终态提示', () => {
  const text = renderCardContext({
    sessionId: 'worker-1',
    cardIndex: new Map([['worker-1', [
      binding({ status: 'archived', merge: { status: 'approved', summary: '已批准但未回填' } }),
    ]]]),
  })
  assert.match(text, /这张卡已归档，归档是终态/)
  assert.match(text, /^合并：用户已批准，等待 leader 执行并回填：已批准但未回填$/m)
})
