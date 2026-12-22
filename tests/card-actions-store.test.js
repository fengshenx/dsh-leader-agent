import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createCardStore } from '../src/host/cards/store.js'
import {
  CARD_ACTION_DECISIONS,
  CARD_ACTION_LABELS,
  CARD_ACTION_SOURCE_KIND,
  CARD_ACTION_STATUSES,
  CARD_ACTION_STATUS_LABELS,
  CARD_ACTION_TYPES,
  cardActionNotification,
  cardActionRecord,
  cardActionSource,
} from '../src/shared/card-actions.js'
import { cleanupTempDirs, makeTempDir } from './helpers/temp-dir.js'

after(cleanupTempDirs)

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function freshStore() {
  const home = await makeTempDir('dsh-leader-agent-card-actions-')
  let now = 100
  const store = createCardStore({ home, clock: () => now })
  return {
    home,
    store,
    setNow(value) {
      now = value
    },
  }
}

test('共享常量覆盖两种动作、五种状态与两种用户决定', () => {
  assert.deepEqual([...CARD_ACTION_TYPES], ['merge', 'cleanup'])
  assert.deepEqual([...CARD_ACTION_STATUSES], ['requested', 'approved', 'rejected', 'completed', 'failed'])
  assert.deepEqual([...CARD_ACTION_DECISIONS], ['approve', 'reject'])
  assert.deepEqual({ ...CARD_ACTION_LABELS }, { merge: '合并', cleanup: '清理' })
  assert.deepEqual(Object.keys(CARD_ACTION_STATUS_LABELS), [...CARD_ACTION_STATUSES])
})

test('cardActionRecord 只返回形状可识别的受支持记录', () => {
  assert.equal(cardActionRecord(undefined, 'merge'), undefined)
  assert.equal(cardActionRecord({ merge: { status: 'requested' } }, 'unknown'), undefined)
  for (const invalid of [null, [], 'requested', {}, { status: 'pending' }]) {
    assert.equal(cardActionRecord({ merge: invalid }, 'merge'), undefined)
  }
  const merge = { status: 'approved', decidedAt: 2 }
  const cleanup = { status: 'failed', resolvedAt: 3 }
  assert.equal(cardActionRecord({ merge, cleanup }, 'merge'), merge)
  assert.equal(cardActionRecord({ merge, cleanup }, 'cleanup'), cleanup)
})

test('批准通知要求 leader 实际执行并回填，拒绝通知明确禁止执行', () => {
  const card = { id: 'card-1', number: 12, title: '实现登录态续期' }
  const approved = cardActionNotification(card, 'merge', 'approve')
  assert.equal(approved.summary, '用户批准了卡片 #12「实现登录态续期」的合并申请')
  assert.match(approved.text, /【卡片操作：用户批准】/)
  assert.match(approved.text, /请现在执行实际的合并操作；插件不会代为执行。/)
  assert.ok(approved.text.includes('update_card_action：id="card-1"，action="merge"，transition="complete"'))
  assert.match(approved.text, /transition 设为 "fail"/)
  assert.match(approved.text, /用户批准不等于已完成/)

  const rejected = cardActionNotification(card, 'cleanup', 'reject')
  assert.equal(rejected.summary, '用户拒绝了卡片 #12「实现登录态续期」的清理申请')
  assert.equal(
    rejected.text,
    '【卡片操作：用户拒绝】用户拒绝对卡片 #12「实现登录态续期」执行清理。不要执行清理，也不要把这张卡回填为清理完成。',
  )
  assert.doesNotMatch(rejected.text, /update_card_action/)
})

test('决定 source 带可回看的机器事实，摘要压到宿主上限', () => {
  const source = cardActionSource('card-1', 7, 'cleanup', 'approve', '用户批准了清理申请')
  assert.deepEqual(source, {
    kind: CARD_ACTION_SOURCE_KIND,
    form: 'notice',
    summary: '用户批准了清理申请',
    cardAction: { cardId: 'card-1', cardNumber: 7, action: 'cleanup', decision: 'approve' },
  })
  const long = cardActionSource('card-1', 7, 'merge', 'reject', '长'.repeat(200)).summary
  assert.equal(long.length, 120)
  assert.equal(long.endsWith('…'), true)
})

test('申请只写 requested 与申请说明，不把申请当批准或完成，并同步到挂卡索引', async () => {
  const { home, store, setNow } = await freshStore()
  setNow(101)
  const card = await store.create({
    title: '合并前检查',
    slots: { dev: { sessionId: 'worker-1' } },
  })
  setNow(202)
  const requested = await store.transitionCardAction({
    id: card.id,
    action: 'merge',
    transition: 'request',
    summary: '  合并前先跑测试  ',
  })
  assert.equal(requested.revision, 1)
  assert.equal(requested.updatedAt, 202)
  assert.deepEqual(requested.merge, { status: 'requested', requestedAt: 202, summary: '合并前先跑测试' })
  assert.equal(requested.cleanup, undefined)
  assert.equal(requested.status, 'active')
  assert.equal(requested.doneAt, undefined)

  const reloaded = createCardStore({ home })
  const stored = await reloaded.get(card.id)
  assert.deepEqual(stored.merge, requested.merge)
  await reloaded.loadIndexes()
  const binding = reloaded.cardIndex.get('worker-1')[0]
  assert.deepEqual(binding.merge, requested.merge)
  assert.notEqual(binding.merge, stored.merge)
  assert.equal(binding.cleanup, undefined)
})

test('用户批准记录 decidedAt 与唯一 decisionId 并保留申请说明，完成保留同一决定标识并记录结果', async () => {
  const { store, setNow } = await freshStore()
  setNow(201)
  const card = await store.create({ title: '合并发布分支' })
  setNow(202)
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '先合并 PR #8' })
  setNow(303)
  const approved = await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.match(approved.merge.decisionId, UUID_V4_PATTERN)
  assert.deepEqual(approved.merge, {
    status: 'approved',
    requestedAt: 202,
    decidedAt: 303,
    decisionId: approved.merge.decisionId,
    summary: '先合并 PR #8',
  })
  assert.equal(approved.merge.resolvedAt, undefined)

  setNow(404)
  const completed = await store.transitionCardAction({
    id: card.id,
    action: 'merge',
    transition: 'complete',
    summary: '  已合并 PR #8；328 项测试通过  ',
  })
  assert.deepEqual(completed.merge, {
    status: 'completed',
    requestedAt: 202,
    decidedAt: 303,
    decisionId: approved.merge.decisionId,
    resolvedAt: 404,
    summary: '已合并 PR #8；328 项测试通过',
  })
  assert.equal(completed.merge.decisionId, approved.merge.decisionId)
  assert.equal(completed.revision, 3)
  assert.equal(completed.updatedAt, 404)
})

test('清理失败记录原因且不冒充完成，失败后可重新申请并完成', async () => {
  const { store, setNow } = await freshStore()
  setNow(10)
  const card = await store.create({ title: '清理旧分支' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理旧分支' })
  setNow(20)
  const approved = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  assert.match(approved.cleanup.decisionId, UUID_V4_PATTERN)
  setNow(30)
  const failed = await store.transitionCardAction({
    id: card.id,
    action: 'cleanup',
    transition: 'fail',
    summary: '  工作区仍有未提交文件，未清理  ',
  })
  assert.deepEqual(failed.cleanup, {
    status: 'failed',
    requestedAt: 10,
    decidedAt: 20,
    decisionId: approved.cleanup.decisionId,
    resolvedAt: 30,
    summary: '工作区仍有未提交文件，未清理',
  })
  assert.equal(failed.cleanup.decisionId, approved.cleanup.decisionId)
  assert.equal(failed.cleanup.completedAt, undefined)

  setNow(40)
  const retried = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' })
  assert.deepEqual(retried.cleanup, { status: 'requested', requestedAt: 40 })
  setNow(50)
  const reapproved = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  assert.match(reapproved.cleanup.decisionId, UUID_V4_PATTERN)
  assert.notEqual(reapproved.cleanup.decisionId, approved.cleanup.decisionId)
  setNow(60)
  const completed = await store.transitionCardAction({
    id: card.id,
    action: 'cleanup',
    transition: 'complete',
    summary: '已清理三个已合并的 worktree',
  })
  assert.deepEqual(completed.cleanup, {
    status: 'completed',
    requestedAt: 40,
    decidedAt: 50,
    decisionId: reapproved.cleanup.decisionId,
    resolvedAt: 60,
    summary: '已清理三个已合并的 worktree',
  })
  assert.equal(completed.cleanup.decisionId, reapproved.cleanup.decisionId)
  assert.equal(completed.cleanup.status, 'completed')
  assert.equal(completed.cleanup.resolvedAt, 60)
  assert.equal(completed.revision, 6)
})

test('用户拒绝保留申请说明，被拒后不能回填完成但可重新申请', async () => {
  const { store, setNow } = await freshStore()
  setNow(10)
  const card = await store.create({ title: '清理临时目录' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理旧分支' })
  setNow(20)
  const rejected = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'reject' })
  assert.match(rejected.cleanup.decisionId, UUID_V4_PATTERN)
  assert.deepEqual(rejected.cleanup, {
    status: 'rejected',
    requestedAt: 10,
    decidedAt: 20,
    decisionId: rejected.cleanup.decisionId,
    summary: '清理旧分支',
  })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'complete', summary: '已完成' }),
    /尚未获得用户批准，不能回填完成/,
  )
  setNow(30)
  const retried = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '再次申请' })
  assert.deepEqual(retried.cleanup, { status: 'requested', requestedAt: 30, summary: '再次申请' })
})

test('重复申请与顺序错误的流转被拒绝，不产生旁路状态', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '状态机' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' }),
    /当前没有等待用户决定的申请/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'complete', summary: '完成' }),
    /尚未获得用户批准，不能回填完成/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'fail', summary: '失败' }),
    /尚未获得用户批准，不能回填失败/,
  )
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' }),
    /申请已在等待用户批准，不要重复申请/,
  )
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' }),
    /已获用户批准，等待 leader 执行并回填，不要重复申请/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'reject' }),
    /当前没有等待用户决定的申请/,
  )
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'complete', summary: '已完成' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' }),
    /已完成，不能再次申请/,
  )
})

test('动作参数与卡片 id 先校验，id 两侧空白被裁掉', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '参数校验' })
  await assert.rejects(
    () => store.transitionCardAction({ id: '   ', action: 'merge', transition: 'request' }),
    /卡片操作：id 不能为空/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'archive', transition: 'request' }),
    /卡片操作：action 只能是 merge \/ cleanup/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'requested' }),
    /卡片操作：transition 只能是 request \/ approve \/ reject \/ complete \/ fail/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: 'missing', action: 'merge', transition: 'request' }),
    /卡片不存在：missing/,
  )
  const requested = await store.transitionCardAction({
    id: '  ' + card.id + '  ',
    action: 'merge',
    transition: 'request',
  })
  assert.equal(requested.id, card.id)
  assert.equal(requested.merge.status, 'requested')
})

test('回填 summary 必填并按码点限长，申请时空白说明视为未填写', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '摘要校验' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: 42 }),
    /卡片操作：summary 必须是字符串/,
  )
  const noNote = await store.transitionCardAction({
    id: card.id,
    action: 'cleanup',
    transition: 'request',
    summary: '   ',
  })
  assert.equal(noNote.cleanup.summary, undefined)
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'complete' }),
    /回填完成或失败时必须提供 summary/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'complete', summary: '   ' }),
    /回填完成或失败时 summary 不能为空/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'complete', summary: 42 }),
    /卡片操作：summary 必须是字符串/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'complete', summary: '😀'.repeat(2001) }),
    /卡片操作：summary 最长 2000 个字符/,
  )
  const completed = await store.transitionCardAction({
    id: card.id,
    action: 'cleanup',
    transition: 'complete',
    summary: '😀'.repeat(2000),
  })
  assert.equal([...completed.cleanup.summary].length, 2000)
})

test('归档是终态，不能再批准、拒绝或申请动作', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '归档后的动作' })
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  await store.update({ id: card.id, status: 'archived' })
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' }),
    /卡片 #1 已归档，归档是终态，不能再变更合并状态/,
  )
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' }),
    /不能再变更清理状态/,
  )
  assert.equal((await store.get(card.id)).merge.status, 'requested')
})

test('已批准卡归档后仍可回填完成或失败，归档不取消已授权动作', async () => {
  const { store, setNow } = await freshStore()
  setNow(10)
  const merged = await store.create({ title: '归档后完成合并' })
  await store.transitionCardAction({ id: merged.id, action: 'merge', transition: 'request', summary: '合并分支' })
  setNow(20)
  const approvedMerge = await store.transitionCardAction({ id: merged.id, action: 'merge', transition: 'approve' })
  await store.update({ id: merged.id, status: 'archived' })
  setNow(30)
  const completed = await store.transitionCardAction({
    id: merged.id,
    action: 'merge',
    transition: 'complete',
    summary: '已合并 PR #8',
  })
  assert.equal(completed.status, 'archived')
  assert.equal(completed.merge.status, 'completed')
  assert.equal(completed.merge.decisionId, approvedMerge.merge.decisionId)
  assert.equal(completed.merge.decidedAt, 20)
  assert.equal(completed.merge.resolvedAt, 30)
  assert.equal(completed.merge.summary, '已合并 PR #8')
  assert.equal(completed.revision, 4)

  const cleaned = await store.create({ title: '归档后回填清理失败' })
  await store.transitionCardAction({ id: cleaned.id, action: 'cleanup', transition: 'request' })
  const approvedCleanup = await store.transitionCardAction({ id: cleaned.id, action: 'cleanup', transition: 'approve' })
  await store.update({ id: cleaned.id, status: 'archived' })
  const failed = await store.transitionCardAction({
    id: cleaned.id,
    action: 'cleanup',
    transition: 'fail',
    summary: 'worktree 仍有未提交文件',
  })
  assert.equal(failed.status, 'archived')
  assert.equal(failed.cleanup.status, 'failed')
  assert.equal(failed.cleanup.decisionId, approvedCleanup.cleanup.decisionId)
  assert.equal(failed.cleanup.summary, 'worktree 仍有未提交文件')
})

test('已拒绝卡归档后仍不能重新申请、批准或拒绝', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '归档后的拒绝记录' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'reject' })
  await store.update({ id: card.id, status: 'archived' })
  for (const transition of ['request', 'approve', 'reject']) {
    await assert.rejects(
      () => store.transitionCardAction({ id: card.id, action: 'cleanup', transition }),
      /已归档.*不能再变更清理状态/,
      transition,
    )
  }
  const stored = await store.get(card.id)
  assert.equal(stored.cleanup.status, 'rejected')
  assert.equal(stored.revision, 3)
})

test('普通 update_card 不接受动作字段，不能伪造批准', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '普通更新边界' })
  const updated = await store.update({
    id: card.id,
    title: '只改标题',
    merge: { status: 'approved' },
    cleanup: { status: 'completed' },
  })
  assert.equal(updated.title, '只改标题')
  assert.equal(updated.merge, undefined)
  assert.equal(updated.cleanup, undefined)
  assert.equal(updated.revision, 1)
  await assert.rejects(
    () => store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' }),
    /当前没有等待用户决定的申请/,
  )
})

test('merge 与 cleanup 各自推进，不互相覆盖', async () => {
  const { store, setNow } = await freshStore()
  setNow(1)
  const card = await store.create({ title: '两项独立' })
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '合并' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理' })
  setNow(2)
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  let current = await store.get(card.id)
  assert.equal(current.merge.status, 'approved')
  assert.equal(current.cleanup.status, 'requested')
  setNow(3)
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'complete', summary: '合并完成' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  current = await store.get(card.id)
  assert.equal(current.merge.status, 'completed')
  assert.equal(current.cleanup.status, 'approved')
  setNow(4)
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'fail', summary: '清理失败' })
  current = await store.get(card.id)
  assert.equal(current.merge.status, 'completed')
  assert.equal(current.merge.summary, '合并完成')
  assert.equal(current.cleanup.status, 'failed')
  assert.equal(current.cleanup.summary, '清理失败')
  assert.equal(current.revision, 6)
})

test('并发重复申请由串行写队列挡住，只落盘一次', async () => {
  const { store } = await freshStore()
  const card = await store.create({ title: '并发申请' })
  const results = await Promise.allSettled([
    store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' }),
    store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' }),
  ])
  assert.deepEqual(results.map((item) => item.status).sort(), ['fulfilled', 'rejected'])
  const rejected = results.find((item) => item.status === 'rejected')
  assert.match(rejected.reason.message, /不要重复申请/)
  const current = await store.get(card.id)
  assert.equal(current.revision, 1)
  assert.equal(current.merge.status, 'requested')
})
