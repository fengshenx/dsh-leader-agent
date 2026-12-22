import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createCardStore } from '../src/host/cards/store.js'
import { createDispatcher } from '../src/host/dispatch.js'
import { createNotificationStore } from '../src/host/notification-store.js'
import { CARD_ACTION_SOURCE_KIND } from '../src/shared/card-actions.js'
import { cleanupTempDirs, makeTempDir } from './helpers/temp-dir.js'

after(cleanupTempDirs)

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return await predicate()
}

async function makeFixture({ limit = 1, withGetCard = true, getCard, withLeaderOfProject = true } = {}) {
  const home = await makeTempDir('dsh-leader-agent-card-action-dispatch-')
  let now = 1000
  const cardStore = createCardStore({ home, clock: () => now })
  const baseStore = createNotificationStore({ home })
  const captured = []
  const store = {
    ...baseStore,
    async enqueue(notification) {
      captured.push(JSON.parse(JSON.stringify(notification)))
      return baseStore.enqueue(notification)
    },
  }
  const delivered = []
  const logs = []
  const calls = { getCard: 0 }
  const agents = new Map()
  const leaders = new Map()
  function addAgent(id) {
    const agent = {
      id,
      status: 'idle',
      followup(message) {
        delivered.push({ id, message })
      },
    }
    agents.set(id, agent)
    return agent
  }
  const parent = addAgent('leader-1')
  let resolveAgentImpl = async (id) => agents.has(id) ? { agent: agents.get(id) } : { error: 'not found' }
  let dispatcher

  function buildDispatcher() {
    const options = {
      ctx: {
        on() {
          return () => {}
        },
        get(key) {
          if (key !== 'sessionController') return undefined
          return {
            async resolveAgent(id) {
              return resolveAgentImpl(id)
            },
          }
        },
      },
      store,
      workers: {},
      workerSessions: {
        spawn() {},
        send() {},
      },
      leaderIndex: {
        async awaitIndex() {
          return true
        },
        isLeaderSession: () => true,
      },
      getAutoResumeLimit: () => limit,
      now: () => now,
      logger: (line) => logs.push(line),
    }
    if (withLeaderOfProject) options.leaderOfProject = (projectId) => leaders.get(projectId)
    if (withGetCard) {
      options.resolveProject = async () => undefined
      options.getCard = getCard ?? (async (id) => {
        calls.getCard += 1
        return cardStore.get(id)
      })
    }
    return createDispatcher(options)
  }

  dispatcher = buildDispatcher()
  return {
    home,
    cardStore,
    baseStore,
    store,
    captured,
    delivered,
    logs,
    calls,
    parent,
    agents,
    leaders,
    addAgent,
    setResolveAgent(fn) {
      resolveAgentImpl = fn
    },
    get dispatcher() {
      return dispatcher
    },
    restart() {
      dispatcher.dispose()
      dispatcher = buildDispatcher()
      return dispatcher
    },
    setNow(value) {
      now = value
    },
  }
}

function ordinaryNotice(id, text) {
  return {
    id: 'note-' + id,
    parentSessionId: 'leader-1',
    name: '实现派工',
    childId: 'child-' + id,
    text,
    createdAt: 1,
    attempts: 0,
  }
}

test('正常批准：项目决定通知带 projectId、唯一 id 与 decidedAt，投给当前 leader 并清空 pending', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  const card = await f.cardStore.create({ title: '合并分支', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '请批准合并' })
  f.setNow(1234)
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  const result = await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
  })
  assert.equal(result, 'delivered')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-1')
  const message = f.delivered[0].message
  assert.match(message.content[0].text, /用户已批准对卡片 #1「合并分支」执行合并/)
  assert.match(message.content[0].text, /update_card_action：id="/)
  assert.equal(message.source.kind, CARD_ACTION_SOURCE_KIND)
  assert.equal(message.source.form, 'notice')
  assert.equal(message.source.summary, '用户批准了卡片 #1「合并分支」的合并申请')
  assert.deepEqual(message.source.cardAction, {
    cardId: card.id,
    cardNumber: card.number,
    action: 'merge',
    decision: 'approve',
  })
  assert.equal(f.captured.length, 1)
  const notification = f.captured[0]
  assert.ok(notification.id.startsWith('card-action-' + card.id + '-merge-approve-1234-'))
  const decisionId = notification.id.slice(('card-action-' + card.id + '-merge-approve-1234-').length)
  assert.match(decisionId, UUID_V4_PATTERN)
  assert.equal(notification.decisionId, decisionId)
  assert.equal(notification.decisionId, approved.merge.decisionId)
  assert.equal(notification.notice, 'card-action')
  assert.equal(notification.projectId, 'p1')
  assert.equal(notification.parentSessionId, 'leader-1')
  assert.equal(notification.decidedAt, 1234)
  assert.equal(notification.createdAt, 1234)
  assert.equal(notification.attempts, 0)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('正常拒绝：项目路由投递拒绝通知并带机器可读决定，不把拒绝写成完成', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  const card = await f.cardStore.create({ title: '清理分支', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理旧分支' })
  f.setNow(1300)
  const rejected = await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'reject' })
  const result = await f.dispatcher.notifyCardAction({
    card: rejected,
    action: 'cleanup',
    decision: 'reject',
  })
  assert.equal(result, 'delivered')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-1')
  const message = f.delivered[0].message
  assert.match(message.content[0].text, /用户拒绝对卡片 #1「清理分支」执行清理/)
  assert.match(message.content[0].text, /不要执行清理/)
  assert.equal(message.source.kind, CARD_ACTION_SOURCE_KIND)
  assert.equal(message.source.summary, '用户拒绝了卡片 #1「清理分支」的清理申请')
  assert.deepEqual(message.source.cardAction, {
    cardId: card.id,
    cardNumber: card.number,
    action: 'cleanup',
    decision: 'reject',
  })
  assert.equal(f.captured[0].decidedAt, 1300)
  assert.equal(f.captured[0].projectId, 'p1')
  assert.match(f.captured[0].decisionId, UUID_V4_PATTERN)
  assert.equal(f.captured[0].decisionId, rejected.cleanup.decisionId)
  assert.equal(f.captured[0].id, 'card-action-' + card.id + '-cleanup-reject-1300-' + f.captured[0].decisionId)
  assert.deepEqual(await f.baseStore.listPending(), [])
  assert.equal((await f.cardStore.get(card.id)).cleanup.status, 'rejected')
})

test('无 projectId 的旧调用仍按 parentSessionId 投递，用户决定在额度耗尽时也送达且不耗自动续行额度', async (t) => {
  const f = await makeFixture({ limit: 2 })
  t.after(() => f.dispatcher.dispose())
  await f.baseStore.enqueue(ordinaryNotice('n1', '普通回报一'))
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 1)
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].message.source.kind !== CARD_ACTION_SOURCE_KIND, true)

  const card = await f.cardStore.create({ title: '额度与用户决定' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  f.setNow(1400)
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'delivered')
  assert.equal('projectId' in f.captured[0], false)
  assert.equal(f.captured[0].parentSessionId, 'leader-1')
  assert.equal(f.delivered.length, 2)
  assert.equal(f.delivered[1].message.source.kind, CARD_ACTION_SOURCE_KIND)

  await f.baseStore.enqueue(ordinaryNotice('n2', '普通回报二'))
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 1)
  assert.equal(f.delivered.length, 3)
  assert.equal(f.delivered[2].message.content[0].text, '普通回报二')

  f.setNow(1500)
  const rejected = await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' })
  const rejectedCard = await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'reject' })
  assert.equal(rejected.cleanup.status, 'requested')
  assert.equal(await f.dispatcher.notifyCardAction({
    card: rejectedCard,
    action: 'cleanup',
    decision: 'reject',
    parentSessionId: 'leader-1',
  }), 'delivered')
  assert.equal(f.delivered.length, 4)

  await f.baseStore.enqueue(ordinaryNotice('n3', '普通回报三'))
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 0)
  assert.equal(f.delivered.length, 4)
  const pending = await f.baseStore.listPending()
  assert.deepEqual(pending.map((item) => item.id), ['note-n3'])
  assert.match(pending[0].lastError, /连续自动续行已达上限 2/)
})

test('已批准的旧通知在卡片完成后被判过期，不投递并清空 pending', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '已完成后的旧批准' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  f.setNow(1234)
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  f.agents.delete('leader-1')
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'retryable')
  assert.equal(f.delivered.length, 0)
  assert.equal((await f.baseStore.listPending()).length, 1)

  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'complete', summary: '已合并完成' })
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 1)
  assert.equal(f.delivered.length, 0)
  assert.deepEqual(await f.baseStore.listPending(), [])
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 0)
})

test('拒绝后重新申请并再次批准，旧拒绝通知被判过期且不投递', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '拒绝后重来' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '第一次申请' })
  f.setNow(2000)
  const rejected = await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'reject' })
  f.agents.delete('leader-1')
  assert.equal(await f.dispatcher.notifyCardAction({
    card: rejected,
    action: 'cleanup',
    decision: 'reject',
    parentSessionId: 'leader-1',
  }), 'retryable')
  assert.equal((await f.baseStore.listPending()).length, 1)

  f.setNow(2100)
  await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '第二次申请' })
  const reapproved = await f.cardStore.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'approve' })
  assert.equal(reapproved.cleanup.status, 'approved')
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 1)
  assert.equal(f.delivered.length, 0)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('执行失败后重新申请并再次批准，旧批准因决定标识不同而被丢弃', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '再次批准' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第一次申请' })
  f.setNow(3000)
  const firstApproved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  f.agents.delete('leader-1')
  assert.equal(await f.dispatcher.notifyCardAction({
    card: firstApproved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'retryable')
  assert.equal(f.captured[0].decidedAt, 3000)
  assert.match(firstApproved.merge.decisionId, UUID_V4_PATTERN)
  assert.equal(f.captured[0].decisionId, firstApproved.merge.decisionId)

  f.setNow(3100)
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'fail', summary: '第一次执行失败' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第二次申请' })
  f.setNow(3200)
  const secondApproved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(secondApproved.merge.status, 'approved')
  assert.equal(secondApproved.merge.decidedAt, 3200)
  assert.match(secondApproved.merge.decisionId, UUID_V4_PATTERN)
  assert.notEqual(secondApproved.merge.decisionId, firstApproved.merge.decisionId)
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 1)
  assert.equal(f.delivered.length, 0)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('读卡失败时保守照常投递用户决定，不吞掉已落盘通知', async (t) => {
  const f = await makeFixture({
    getCard: async () => {
      throw new Error('卡片库读取失败')
    },
  })
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '读卡故障' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'delivered')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].message.source.kind, CARD_ACTION_SOURCE_KIND)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('没有 getCard 回调时不能复核，仍照常投递', async (t) => {
  const f = await makeFixture({ withGetCard: false })
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '无复核回调' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'delivered')
  assert.equal(f.delivered.length, 1)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('通知入队失败返回 retryable 并记录日志，不向 leader 投递', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '入队失败' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  f.store.enqueue = async () => {
    throw new Error('磁盘已满')
  }
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'retryable')
  assert.equal(f.delivered.length, 0)
  assert.deepEqual(await f.baseStore.listPending(), [])
  assert.ok(f.logs.some((line) => line.includes('dsh-leader-agent: 投递卡片 #1 的merge决定失败：磁盘已满')))
})

test('项目暂无 leader：通知留在 pending，任命后由重试定时器补投给新 leader', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '等待任命', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  f.setNow(4000)
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.delivered.length, 0)
  const pending = await f.baseStore.listPending()
  assert.equal(pending.length, 1)
  assert.equal(pending[0].projectId, 'p1')
  assert.equal(pending[0].parentSessionId, '')
  assert.match(pending[0].lastError, /项目当前没有 leader/)

  f.addAgent('leader-2')
  f.leaders.set('p1', 'leader-2')
  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(f.delivered[0].id, 'leader-2')
  assert.equal(f.delivered[0].message.source.cardAction.cardId, card.id)
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('项目 leader 正忙：通知留在 pending 且不投递，空闲后由定时器补投', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  f.parent.status = 'busy'
  const card = await f.cardStore.create({ title: '忙时等待', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.delivered.length, 0)
  const pending = await f.baseStore.listPending()
  assert.equal(pending.length, 1)
  assert.match(pending[0].lastError, /当前 leader 正忙，等待空闲后投递/)

  f.parent.status = 'idle'
  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(f.delivered[0].id, 'leader-1')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('解析 leader 期间换人：旧 leader 收不到决定，通知改投新 leader', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  f.addAgent('leader-2')
  const card = await f.cardStore.create({ title: '解析期间换人', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  f.setResolveAgent(async (id) => {
    if (id === 'leader-1') f.leaders.set('p1', 'leader-2')
    return f.agents.has(id) ? { agent: f.agents.get(id) } : { error: 'not found' }
  })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'delivered')
  assert.equal(f.captured[0].parentSessionId, 'leader-1')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-2')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('followup 抛错时通知留在 pending，恢复后由重试定时器投递', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  const card = await f.cardStore.create({ title: '投递抛错', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  const originalFollowup = f.parent.followup
  let attempts = 0
  f.parent.followup = (message) => {
    attempts += 1
    if (attempts === 1) throw new Error('会话不可写')
    originalFollowup(message)
  }
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.delivered.length, 0)
  const pending = await f.baseStore.listPending()
  assert.equal(pending.length, 1)
  assert.match(pending[0].lastError, /投递失败：会话不可写/)

  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(attempts, 2)
  assert.equal(f.delivered[0].id, 'leader-1')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('投递读取队列抛错时 notify 仍保留 pending，下一次定时重试成功投递', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  f.leaders.set('p1', 'leader-1')
  const card = await f.cardStore.create({ title: '读队列抛错', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  const originalListPending = f.store.listPending.bind(f.store)
  let failures = 1
  f.store.listPending = async () => {
    if (failures > 0) {
      failures -= 1
      throw new Error('队列暂不可读')
    }
    return originalListPending()
  }
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.delivered.length, 0)
  assert.equal((await f.baseStore.listPending()).length, 1)
  assert.ok(f.logs.some((line) => line.includes('dsh-leader-agent: 投递卡片 #1 的merge决定失败：队列暂不可读')))

  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(f.delivered[0].id, 'leader-1')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('同毫秒重复批准的两条通知 id 不同，pending 不吞掉第二条', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '同毫秒再次批准', projectId: 'p1' })
  f.setNow(5000)
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第一次申请' })
  const first = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: first, action: 'merge', decision: 'approve' }), 'retryable')
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'fail', summary: '第一次执行失败' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第二次申请' })
  const second = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(first.merge.decidedAt, 5000)
  assert.equal(second.merge.decidedAt, first.merge.decidedAt)
  assert.match(first.merge.decisionId, UUID_V4_PATTERN)
  assert.match(second.merge.decisionId, UUID_V4_PATTERN)
  assert.notEqual(second.merge.decisionId, first.merge.decisionId)
  assert.equal(await f.dispatcher.notifyCardAction({ card: second, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.captured.length, 2)
  const prefix = 'card-action-' + card.id + '-merge-approve-5000-'
  assert.ok(f.captured[0].id.startsWith(prefix))
  assert.ok(f.captured[1].id.startsWith(prefix))
  assert.notEqual(f.captured[0].id, f.captured[1].id)
  assert.equal(f.captured[0].id, prefix + first.merge.decisionId)
  assert.equal(f.captured[1].id, prefix + second.merge.decisionId)
  assert.equal(f.captured[0].decisionId, first.merge.decisionId)
  assert.equal(f.captured[1].decisionId, second.merge.decisionId)
  const pending = await f.baseStore.listPending()
  assert.equal(pending.length, 2)
  assert.notEqual(pending[0].id, pending[1].id)
})

test('重启后 redeliverPending 看到项目决定会重启定时器，任命 leader 后补投', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '重启补投一', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  f.restart()
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 0)
  f.addAgent('leader-2')
  f.leaders.set('p1', 'leader-2')
  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(f.delivered[0].id, 'leader-2')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('重启后 redeliverPendingFor 看到项目决定会重启定时器，任命 leader 后补投', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '重启补投二', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  f.restart()
  assert.equal(await f.dispatcher.redeliverPendingFor('leader-2'), 0)
  f.addAgent('leader-2')
  f.leaders.set('p1', 'leader-2')
  assert.equal(await waitFor(() => f.delivered.length === 1), true)
  assert.equal(f.delivered[0].id, 'leader-2')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('未提供 leaderOfProject 时，带 projectId 的决定退回入队时的 parentSessionId', async (t) => {
  const f = await makeFixture({ withLeaderOfProject: false })
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '缺少项目路由回调', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({
    card: approved,
    action: 'merge',
    decision: 'approve',
    parentSessionId: 'leader-1',
  }), 'delivered')
  assert.equal(f.captured[0].projectId, 'p1')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-1')
})

test('定时重试读盘期间新入队的项目决定会重新武装定时器并补投新决定', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const busy = f.addAgent('leader-busy')
  busy.status = 'busy'
  const first = await f.cardStore.create({ title: '读盘期间等待一', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: first.id, action: 'merge', transition: 'request' })
  f.setNow(6000)
  const firstApproved = await f.cardStore.transitionCardAction({ id: first.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: firstApproved, action: 'merge', decision: 'approve' }), 'retryable')

  let snapshotStarted = false
  let releaseSnapshot = () => {}
  const snapshotReleased = new Promise((resolve) => {
    releaseSnapshot = resolve
  })
  t.after(() => releaseSnapshot())
  const originalListPending = f.store.listPending.bind(f.store)
  let stalled = true
  f.store.listPending = async () => {
    if (!stalled) return originalListPending()
    stalled = false
    snapshotStarted = true
    await snapshotReleased
    return []
  }
  assert.equal(await waitFor(() => snapshotStarted, 1500), true)

  f.leaders.set('p2', 'leader-busy')
  const second = await f.cardStore.create({ title: '读盘期间等待二', projectId: 'p2' })
  await f.cardStore.transitionCardAction({ id: second.id, action: 'merge', transition: 'request' })
  const secondApproved = await f.cardStore.transitionCardAction({ id: second.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: secondApproved, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(f.delivered.length, 0)

  releaseSnapshot()
  await new Promise((resolve) => setTimeout(resolve, 50))
  busy.status = 'idle'
  assert.equal(await waitFor(() => f.delivered.length === 1, 2500), true)
  assert.equal(f.delivered[0].id, 'leader-busy')
  assert.equal(f.delivered[0].message.source.cardAction.cardId, second.id)
  assert.deepEqual((await f.baseStore.listPending()).map((item) => item.cardId), [first.id])
  assert.deepEqual(f.logs, [])
})

test('同毫秒重新批准后旧批准通知因 decisionId 不同被消费，只投递新决定', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '同毫秒决定标识', projectId: 'p1' })
  f.setNow(5000)
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第一次申请' })
  const first = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: first, action: 'merge', decision: 'approve' }), 'retryable')
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'fail', summary: '第一次执行失败' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '第二次申请' })
  const second = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: second, action: 'merge', decision: 'approve' }), 'retryable')
  assert.equal(first.merge.decidedAt, second.merge.decidedAt)
  assert.notEqual(first.merge.decisionId, second.merge.decisionId)
  assert.equal(f.captured[0].decisionId, first.merge.decisionId)
  assert.equal(f.captured[1].decisionId, second.merge.decisionId)

  f.leaders.set('p1', 'leader-1')
  assert.equal(await f.dispatcher.redeliverPending(f.parent), 2)
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-1')
  assert.equal(f.delivered[0].message.source.cardAction.decision, 'approve')
  assert.deepEqual(await f.baseStore.listPending(), [])
})

test('旧通知没有 decisionId 时仍按 status 与 decidedAt 判断有效并投递', async (t) => {
  const f = await makeFixture()
  t.after(() => f.dispatcher.dispose())
  const card = await f.cardStore.create({ title: '旧决定通知', projectId: 'p1' })
  await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  f.setNow(7000)
  const approved = await f.cardStore.transitionCardAction({ id: card.id, action: 'merge', transition: 'approve' })
  assert.equal(await f.dispatcher.notifyCardAction({ card: approved, action: 'merge', decision: 'approve' }), 'retryable')
  const original = (await f.baseStore.listPending())[0]
  const legacy = { ...original, id: 'card-action-legacy-' + card.id }
  delete legacy.decisionId
  await f.baseStore.markDelivered(original.id)
  await f.baseStore.enqueue(legacy)
  f.restart()
  const legacyLeader = f.addAgent('leader-legacy')
  f.leaders.set('p1', 'leader-legacy')

  assert.equal(await f.dispatcher.redeliverPending(legacyLeader), 1)
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0].id, 'leader-legacy')
  assert.equal(f.delivered[0].message.source.cardAction.decision, 'approve')
  assert.deepEqual(await f.baseStore.listPending(), [])
})
