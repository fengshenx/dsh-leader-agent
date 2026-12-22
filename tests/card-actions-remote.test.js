import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createCardStore } from '../src/host/cards/store.js'
import { createProjectRemote } from '../src/host/projects/remote.js'
import { cleanupTempDirs, makeTempDir } from './helpers/temp-dir.js'

after(cleanupTempDirs)

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

async function makeRemote({ get = async () => undefined, notify, logger } = {}) {
  const home = await makeTempDir('dsh-leader-agent-card-action-remote-')
  let now = 100
  const store = createCardStore({ home, clock: () => now })
  const provided = new Map()
  const options = {
    service: { get },
    cards: store,
    workers: { remove() {} },
    ctx: {
      provide(key, value) {
        provided.set(key, value)
        return () => provided.delete(key)
      },
    },
    logger,
  }
  if (notify !== undefined) options.notifyCardAction = notify
  const remote = createProjectRemote(options)
  return {
    store,
    remote,
    provided,
    setNow(value) {
      now = value
    },
  }
}

test('看板批准合并先落盘，再交项目路由通知；remote 不预先解析 leader', async () => {
  const notifications = []
  const { store, remote, setNow } = await makeRemote({
    notify: async (input) => {
      notifications.push(input)
    },
  })
  const card = await store.create({ title: '合并请求', projectId: 'p1' })
  setNow(10)
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request', summary: '请批准合并' })
  setNow(20)
  const decided = await remote.decideCardAction(card.id, 'merge', 'approve')
  assert.match(decided.merge.decisionId, UUID_V4_PATTERN)
  assert.deepEqual(decided.merge, {
    status: 'approved',
    requestedAt: 10,
    decidedAt: 20,
    decisionId: decided.merge.decisionId,
    summary: '请批准合并',
  })
  assert.equal(decided.merge.resolvedAt, undefined)
  assert.equal(decided.merge.completedAt, undefined)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].card, decided)
  assert.equal(notifications[0].action, 'merge')
  assert.equal(notifications[0].decision, 'approve')
  assert.deepEqual(Object.keys(notifications[0]).sort(), ['action', 'card', 'decision'])
  assert.equal(notifications[0].parentSessionId, undefined)
  assert.equal(notifications[0].card.projectId, 'p1')
  const stored = await store.get(card.id)
  assert.equal(stored.merge.status, 'approved')
  assert.equal(stored.merge.decisionId, decided.merge.decisionId)
  assert.equal(stored.revision, 2)
})

test('看板拒绝清理落盘为 rejected 并交项目路由通知，重复决定不会覆盖', async () => {
  const notifications = []
  const { store, remote } = await makeRemote({
    notify: async (input) => {
      notifications.push(input)
    },
  })
  const card = await store.create({ title: '清理请求', projectId: 'p1' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request', summary: '清理旧分支' })
  const decided = await remote.decideCardAction(card.id, 'cleanup', 'reject')
  assert.equal(decided.cleanup.status, 'rejected')
  assert.match(decided.cleanup.decisionId, UUID_V4_PATTERN)
  assert.equal(decided.cleanup.summary, '清理旧分支')
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].decision, 'reject')
  assert.equal(notifications[0].action, 'cleanup')
  assert.equal(notifications[0].parentSessionId, undefined)
  assert.equal(notifications[0].card.projectId, 'p1')
  await assert.rejects(
    () => remote.decideCardAction(card.id, 'cleanup', 'approve'),
    /当前没有等待用户决定的申请/,
  )
  assert.equal(notifications.length, 1)
  assert.equal((await store.get(card.id)).cleanup.status, 'rejected')
  assert.equal((await store.get(card.id)).cleanup.decisionId, decided.cleanup.decisionId)
})

test('看板 RPC 校验 id、动作与用户决定取值，非法请求不写卡', async () => {
  const { store, remote } = await makeRemote()
  const card = await store.create({ title: '参数校验' })
  await assert.rejects(() => remote.decideCardAction('', 'merge', 'approve'), /decideCardAction: id 不能为空/)
  await assert.rejects(
    () => remote.decideCardAction(card.id, 'archive', 'approve'),
    /decideCardAction: action 只能是 merge \/ cleanup/,
  )
  await assert.rejects(
    () => remote.decideCardAction(card.id, 'merge', 'complete'),
    /decideCardAction: decision 只能是 approve \/ reject/,
  )
  const current = await store.get(card.id)
  assert.equal(current.merge, undefined)
  assert.equal(current.revision, 0)
})

test('项目服务不可用不影响决定落盘，remote 不读取项目', async () => {
  let getCalls = 0
  const logs = []
  const notifications = []
  const { store, remote } = await makeRemote({
    get: async () => {
      getCalls += 1
      throw new Error('项目服务暂不可用')
    },
    notify: async (input) => {
      notifications.push(input)
    },
    logger: (line) => logs.push(line),
  })
  const card = await store.create({ title: '项目服务故障', projectId: 'p1' })
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const decided = await remote.decideCardAction(card.id, 'merge', 'approve')
  assert.equal(decided.merge.status, 'approved')
  assert.equal((await store.get(card.id)).merge.status, 'approved')
  assert.equal(getCalls, 0)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].card.projectId, 'p1')
  assert.deepEqual(logs, [])
})

test('没有通知回调时决定直接落盘，不查询项目', async () => {
  let getCalls = 0
  const { store, remote } = await makeRemote({
    get: async () => {
      getCalls += 1
      throw new Error('不该查询项目')
    },
  })
  const card = await store.create({ title: '无通知装配', projectId: 'p1' })
  await store.transitionCardAction({ id: card.id, action: 'merge', transition: 'request' })
  const decided = await remote.decideCardAction(card.id, 'merge', 'approve')
  assert.equal(decided.merge.status, 'approved')
  assert.equal((await store.get(card.id)).merge.status, 'approved')
  assert.equal(getCalls, 0)
})

test('项目不存在或暂无 leader 时仍交通知通道，决定不丢并等待补投', async () => {
  const notifications = []
  const { store, remote } = await makeRemote({
    get: async () => {
      throw new Error('remote 不该查询项目')
    },
    notify: async (input) => {
      notifications.push(input)
    },
  })
  const missing = await store.create({ title: '项目已不存在', projectId: 'p1' })
  await store.transitionCardAction({ id: missing.id, action: 'merge', transition: 'request' })
  const approved = await remote.decideCardAction(missing.id, 'merge', 'approve')
  assert.equal(approved.merge.status, 'approved')

  const leaderless = await store.create({ title: '没有 leader', projectId: 'p2' })
  await store.transitionCardAction({ id: leaderless.id, action: 'cleanup', transition: 'request' })
  const rejected = await remote.decideCardAction(leaderless.id, 'cleanup', 'reject')
  assert.equal(rejected.cleanup.status, 'rejected')
  assert.equal(notifications.length, 2)
  assert.deepEqual(notifications.map((item) => item.card.projectId), ['p1', 'p2'])
  assert.deepEqual(notifications.map((item) => item.decision), ['approve', 'reject'])
  for (const notification of notifications) assert.equal(notification.parentSessionId, undefined)
})

test('通知回调抛非 Error 值时只记日志，仍返回已落盘的拒绝决定', async () => {
  const logs = []
  const { store, remote } = await makeRemote({
    notify: async () => {
      throw 'leader 不在线'
    },
    logger: (line) => logs.push(line),
  })
  const card = await store.create({ title: '回调故障', projectId: 'p1' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' })
  const decided = await remote.decideCardAction(card.id, 'cleanup', 'reject')
  assert.equal(decided.cleanup.status, 'rejected')
  assert.equal((await store.get(card.id)).cleanup.status, 'rejected')
  assert.deepEqual(logs, ['dsh-leader-agent: 通知项目 p1 的 leader 卡片决定失败：leader 不在线'])
})

test('没有 projectId 的卡片决定只落盘，不调用项目路由通知', async () => {
  const notifications = []
  const { store, remote } = await makeRemote({
    notify: async (input) => {
      notifications.push(input)
    },
  })
  const card = await store.create({ title: '未绑定项目' })
  await store.transitionCardAction({ id: card.id, action: 'cleanup', transition: 'request' })
  const decided = await remote.decideCardAction(card.id, 'cleanup', 'approve')
  assert.equal(decided.cleanup.status, 'approved')
  assert.equal((await store.get(card.id)).cleanup.status, 'approved')
  assert.equal(notifications.length, 0)
})
