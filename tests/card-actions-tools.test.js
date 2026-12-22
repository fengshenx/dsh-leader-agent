import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createCardStore } from '../src/host/cards/store.js'
import { createUpdateCardActionTool } from '../src/host/tools/cards.js'
import { cleanupTempDirs, makeTempDir } from './helpers/temp-dir.js'

after(cleanupTempDirs)

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function makeTool(options = {}) {
  const home = await makeTempDir('dsh-leader-agent-card-action-tool-')
  let now = 100
  const store = createCardStore({ home, clock: () => now })
  const tool = createUpdateCardActionTool({ store, ...options })
  return {
    store,
    tool,
    setNow(value) {
      now = value
    },
  }
}

const leader = { agent: { id: 'leader-1' } }

test('update_card_action 只暴露 request/complete/fail，schema 与渲染覆盖五种落盘状态', async () => {
  const { tool } = await makeTool({ canWrite: () => true })
  assert.equal(tool.name, 'update_card_action')
  assert.deepEqual(tool.parameters.required, ['id', 'action', 'transition'])
  assert.deepEqual(tool.parameters.properties.action.enum, ['merge', 'cleanup'])
  assert.deepEqual(tool.parameters.properties.transition.enum, ['request', 'complete', 'fail'])
  const cardSchema = tool.output.schema.properties.card
  assert.deepEqual(cardSchema.properties.merge.properties.status.enum, [
    'requested',
    'approved',
    'rejected',
    'completed',
    'failed',
  ])
  assert.deepEqual(cardSchema.properties.cleanup.required, ['status'])
  assert.deepEqual(tool.output.schema.required, ['card'])

  const noSummary = tool.output.render(
    { action: 'merge' },
    { card: { number: 2, title: '合并分支', merge: { status: 'approved' } } },
  )
  assert.deepEqual(noSummary, [{ type: 'text', text: '卡片 #2「合并分支」的合并：用户已批准，等待 leader 执行并回填。' }])
  const withSummary = tool.output.render(
    { action: 'cleanup' },
    { card: { number: 2, title: '清理分支', cleanup: { status: 'failed', summary: '工作区不干净' } } },
  )
  assert.deepEqual(withSummary, [{ type: 'text', text: '卡片 #2「清理分支」的清理：执行失败。\n说明：工作区不干净' }])
})

test('leader 经工具申请合并，用户批准后由 leader 回填实际完成结果', async () => {
  const seen = []
  const { store, tool, setNow } = await makeTool({
    canWrite: async (id) => {
      seen.push(id)
      return id === 'leader-1'
    },
    isWorkerSession: () => false,
  })
  const card = await store.create({ title: '发布分支' })
  setNow(10)
  const requested = await tool.execute(
    { id: '  ' + card.id + '  ', action: 'merge', transition: 'request', summary: '  请批准合并  ' },
    leader,
  )
  assert.deepEqual(requested.card.merge, { status: 'requested', requestedAt: 10, summary: '请批准合并' })
  setNow(20)
  const approved = await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.match(approved.merge.decisionId, UUID_V4_PATTERN)
  setNow(30)
  const completed = await tool.execute(
    { id: card.id, action: 'merge', transition: 'complete', summary: '  已合并，验证通过  ' },
    leader,
  )
  assert.deepEqual(completed.card.merge, {
    status: 'completed',
    requestedAt: 10,
    decidedAt: 20,
    decisionId: approved.merge.decisionId,
    resolvedAt: 30,
    summary: '已合并，验证通过',
  })
  assert.equal(completed.card.merge.decisionId, approved.merge.decisionId)
  assert.deepEqual(seen, ['leader-1', 'leader-1'])
  const rendered = tool.output.render({ action: 'merge' }, completed)
  assert.equal(rendered[0].text, '卡片 #1「发布分支」的合并：已完成。\n说明：已合并，验证通过')
})

test('leader 可申请清理并把失败原因回填为 failed', async () => {
  const { store, tool, setNow } = await makeTool({ canWrite: () => true, isWorkerSession: () => false })
  const card = await store.create({ title: '清理临时分支' })
  setNow(11)
  await tool.execute({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理已合并分支' }, leader)
  setNow(22)
  const approved = await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  assert.match(approved.cleanup.decisionId, UUID_V4_PATTERN)
  setNow(33)
  const failed = await tool.execute(
    { id: card.id, action: 'cleanup', transition: 'fail', summary: '  仍有未提交文件  ' },
    leader,
  )
  assert.deepEqual(failed.card.cleanup, {
    status: 'failed',
    requestedAt: 11,
    decidedAt: 22,
    decisionId: approved.cleanup.decisionId,
    resolvedAt: 33,
    summary: '仍有未提交文件',
  })
  assert.equal(failed.card.cleanup.decisionId, approved.cleanup.decisionId)
  assert.match(tool.output.render({ action: 'cleanup' }, failed)[0].text, /执行失败。\n说明：仍有未提交文件$/)
})

test('worker 即使能写卡也不能申请或回填合并清理', async () => {
  const { store, tool } = await makeTool({
    canWrite: () => true,
    isWorkerSession: (id) => id === 'worker-1',
  })
  const card = await store.create({ title: 'worker 的越权申请' })
  await assert.rejects(
    () => tool.execute({ id: card.id, action: 'cleanup', transition: 'request' }, { agent: { id: 'worker-1' } }),
    /update_card_action: 只有 leader 能申请或回填合并与清理；worker 请在回报里说明需要执行的操作/,
  )
  const current = await store.get(card.id)
  assert.equal(current.cleanup, undefined)
  assert.equal(current.revision, 0)
})

test('工具执行复用普通写卡身份闸，普通会话被拒绝且不落盘', async () => {
  const seen = []
  const { store, tool } = await makeTool({
    canWrite: async (id) => {
      seen.push(id)
      return id === 'leader-1'
    },
    isWorkerSession: () => false,
  })
  const card = await store.create({ title: '普通会话' })
  await assert.rejects(
    () => tool.execute({ id: card.id, action: 'merge', transition: 'request' }, { agent: { id: 'ordinary-1' } }),
    /卡片工具: 只有 leader 与 worker 能写卡/,
  )
  assert.deepEqual(seen, ['ordinary-1'])
  assert.equal((await store.get(card.id)).merge, undefined)
})

test('未注入角色判定时工具仍按普通申请流程工作', async () => {
  const { store, tool } = await makeTool({})
  const card = await store.create({ title: '可选依赖' })
  const requested = await tool.execute({ id: card.id, action: 'merge', transition: 'request' }, leader)
  assert.equal(requested.card.merge.status, 'requested')
})

test('工具输入校验沿用 update_card_action 前缀，拒绝时不改卡片', async () => {
  const { store, tool } = await makeTool({
    canWrite: () => true,
    isWorkerSession: () => false,
    resolveProject: async () => ({ id: 'p1' }),
  })
  const card = await store.create({ title: '参数校验' })
  const cases = [
    [{ action: 'merge', transition: 'request' }, /update_card_action: id 不能为空/],
    [{ id: '   ', action: 'merge', transition: 'request' }, /update_card_action: id 不能为空/],
    [{ id: card.id, action: 'archive', transition: 'request' }, /update_card_action: action 只能是 merge \/ cleanup/],
    [{ id: card.id, action: 'merge', transition: 'approve' }, /update_card_action: transition 只能是 request \/ complete \/ fail/],
    [{ id: card.id, action: 'merge', transition: 'request', summary: 42 }, /update_card_action: summary 必须是字符串/],
    [{ id: 'missing', action: 'merge', transition: 'request' }, /卡片不存在：missing/],
  ]
  for (const [input, expected] of cases) {
    await assert.rejects(() => tool.execute(input, leader), expected)
  }
  const current = await store.get(card.id)
  assert.equal(current.merge, undefined)
  assert.equal(current.revision, 0)
})

test('leader 不能用工具自行批准或拒绝，待决申请保持不变', async () => {
  const { store, tool } = await makeTool({ canWrite: () => true, isWorkerSession: () => false })
  const card = await store.create({ title: '批准权' })
  await tool.execute({ id: card.id, action: 'merge', transition: 'request' }, leader)
  for (const transition of ['approve', 'reject']) {
    await assert.rejects(
      () => tool.execute({ id: card.id, action: 'merge', transition }, leader),
      /批准与拒绝由用户在看板上决定/,
    )
  }
  await assert.rejects(
    () => tool.execute({ id: card.id, action: 'merge', transition: 'complete', summary: '提前完成' }, leader),
    /尚未获得用户批准，不能回填完成/,
  )
  const current = await store.get(card.id)
  assert.equal(current.merge.status, 'requested')
  assert.equal(current.revision, 1)
})

test('带项目归属的卡不能跨项目申请，当前项目与未绑定卡按归属放行', async () => {
  const calls = []
  const { store, tool } = await makeTool({
    canWrite: () => true,
    isWorkerSession: () => false,
    resolveProject: async (id) => {
      calls.push(id)
      return { id: 'p1' }
    },
  })
  const foreign = await store.create({ title: '别的项目', projectId: 'p2' })
  await assert.rejects(
    () => tool.execute({ id: foreign.id, action: 'merge', transition: 'request' }, leader),
    /update_card_action: 卡片 .* 属于另一个项目，不能跨项目申请或回填操作/,
  )
  assert.equal((await store.get(foreign.id)).merge, undefined)
  const own = await store.create({ title: '本项目', projectId: 'p1' })
  const ownResult = await tool.execute({ id: own.id, action: 'cleanup', transition: 'request' }, leader)
  assert.equal(ownResult.card.cleanup.status, 'requested')
  const unbound = await store.create({ title: '未绑定项目' })
  const unboundResult = await tool.execute({ id: unbound.id, action: 'merge', transition: 'request' }, leader)
  assert.equal(unboundResult.card.merge.status, 'requested')
  assert.equal(calls.length, 3)
  assert.ok(calls.every((id) => id === 'leader-1'))
})
