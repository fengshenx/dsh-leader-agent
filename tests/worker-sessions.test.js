/**
 * worker 会话的生命周期：建、投、销毁。
 *
 * 这一层是「worker 常驻」的落点——根会话由本模块持有的 AgentHandle 决定生死，
 * 归档或插件卸载时才 dispose。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkerSessions } from '../src/host/worker-sessions.js'

/**
 * 造一个假的宿主上下文：记录建/恢复/投递/销毁。
 *
 * @param {{ missingAgents?: boolean, missingModel?: boolean, missingPresets?: boolean, brokenPresets?: boolean, missingProjections?: boolean, brokenProjections?: boolean, createError?: Error, steerError?: Error, renameError?: Error, permissions?: { sandbox?: Record<string, string>, approval?: Record<string, string> } }} [options] - 夹具选项
 * @returns {object} 上下文与记录
 */
function createFixture({ missingAgents = false, missingModel = false, missingPresets = false, brokenPresets = false, missingProjections = false, brokenProjections = false, legacyAgent = false, bareAgent = false, getterOptions = false, createError, steerError, renameError, permissions } = {}) {
  const created = []
  const resumed = []
  /** 宿主的活 agent 表：`agents.get()` 读它，dispose 后移除 */
  const hostAgents = new Map()
  /** 追加到会话上的 knob 事件（权限继承） */
  const appended = []
  /** 会话上已落盘的权限覆盖：`{ [sessionId]: { sandbox?, approval? } }` */
  const overrides = {}
  /** 每次冷恢复传给 `agents.resume` 的完整 options */
  const resumeOptions = []
  const titles = []
  /** 被挂上 agent preset 的作用域，按调用顺序 */
  const mounts = []
  /** 每次 mount 用的 preset id */
  const mountIds = []
  /** 传给 `agents.create` 的会话 id，含没建成的那些 */
  const requested = []
  let sequence = 0

  /**
   * 给假 agent 装上模型入口。
   *
   * 默认照 0.2.2+ 的 `agent.model`（`current` / `select`）；`legacyAgent` 只留 rc.2
   * 的 live `options`，用来验退回路径。
   *
   * @param {object} entry - 夹具里的会话条目，记录选择调用
   * @param {object} agent - 假 agent
   * @param {object} [agentOptions] - 建会话时给的模型选择
   * @returns {object} 同一个 agent
   */
  function attachModel(entry, agent, agentOptions = {}) {
    entry.agent = agent
    entry.selections = []
    entry.selection = { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low', ...agentOptions }
    // 既没有 model.select() 也没有 options 的宿主：切模型必须报错，不能假装成功。
    if (bareAgent) return agent
    // 回落部署默认时 options 是只有 getter 的对象：逐字段赋值会抛 TypeError。
    agent.options = getterOptions
      ? Object.fromEntries(Object.entries(entry.selection).map(([key, value]) => [key, { get: () => value, enumerable: true }]))
      : { ...entry.selection }
    if (getterOptions) {
      for (const [key, descriptor] of Object.entries(agent.options)) {
        Object.defineProperty(agent.options, key, descriptor)
      }
    }
    if (legacyAgent) return agent
    agent.model = {
      current: () => entry.selection,
      select(selection) {
        entry.selections.push({ ...selection })
        entry.selection = { ...selection }
      },
    }
    return agent
  }

  const agents = {
    async create(options) {
      requested.push(options.sessionId)
      if (createError !== undefined) throw createError
      sequence += 1
      const sessionId = options.sessionId ?? `worker-${sequence}`
      const entry = { options, sessionId, messages: [], methods: [], disposed: false }
      created.push(entry)
      const agent = {
        id: sessionId,
        session: {
          id: sessionId,
          header: { id: sessionId },
          append(type, data) {
            appended.push({ id: sessionId, type, data })
            // 覆盖事件落盘后该会话的有效权限就变了：回读实际值的路径靠这份状态。
            overrides[sessionId] ??= {}
            if (type === 'sandbox/mode') overrides[sessionId].sandbox = data.mode
            if (type === 'approval/policy') overrides[sessionId].approval = data.policy
          },
        },
        steer(message) {
          if (steerError !== undefined) throw steerError
          entry.methods.push('steer')
          entry.messages.push(message)
        },
        followup() {
          entry.methods.push('followup')
        },
      }
      attachModel(entry, agent, options.agentOptions)
      hostAgents.set(sessionId, agent)
      return {
        agent,
        async dispose() {
          entry.disposed = true
          if (hostAgents.get(sessionId) === agent) hostAgents.delete(sessionId)
        },
      }
    },
    async resume(options) {
      resumed.push(options.resumeSessionId)
      resumeOptions.push(options)
      const entry = { options, sessionId: options.resumeSessionId, messages: [], methods: [], disposed: false }
      created.push(entry)
      const agent = {
        id: entry.sessionId,
        session: {
          id: entry.sessionId,
          header: { id: entry.sessionId },
          append(type, data) {
            appended.push({ id: entry.sessionId, type, data })
          },
        },
        steer(message) {
          entry.methods.push('steer')
          entry.messages.push(message)
        },
        followup() {
          entry.methods.push('followup')
        },
      }
      attachModel(entry, agent, options.agentOptions)
      hostAgents.set(entry.sessionId, agent)
      return {
        agent,
        async dispose() {
          entry.disposed = true
          if (hostAgents.get(entry.sessionId) === agent) hostAgents.delete(entry.sessionId)
        },
      }
    },
    get(sessionId) {
      return hostAgents.get(sessionId)
    },
  }

  const ctx = {
    get(key) {
      if (key === 'agents') return missingAgents ? undefined : agents
      if (key === 'agentDefaultModel' && !missingModel) {
        return { currentSelection: () => ({ provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' }) }
      }
      // 续聊换模型的预检假件：只认一个「解析不了」的模型，其余原样通过。
      if (key === 'llm') {
        return {
          async resolveCallConfig(selection) {
            if (selection.model === 'missing') throw new Error('unknown model')
            return selection
          },
        }
      }
      if (key === 'sessionTitle') {
        return {
          rename(session, title) {
            if (renameError !== undefined) throw renameError
            titles.push({ sessionId: session.id, title })
          },
        }
      }
      if (key === 'agentPresets' && brokenPresets) {
        return { resolve: async () => ({ id: 'standard' }) }
      }
      if (key === 'agentPresets' && !missingPresets) {
        // 方法面照 rc.2：registry 只有 resolve / mount，没有 presetForSession()。
        return {
          async resolve(id) { return { id: id ?? 'standard' } },
          async mount(agentCtx, id) {
            mounts.push(agentCtx)
            mountIds.push(id)
          },
        }
      }
      // 冷恢复的 preset 从会话投影读（rc.2 的 registry 也走这条路）。投影值与
      // 默认 id 故意不同，否则用例区分不出「读了投影」和「用了默认」。
      // 权限服务照 rc.2 的方法面：sandboxPolicy 只有 resolve / overrideOf，
      // approval 只有 overrideOf 与 config.policy。默认不提供（大多数用例与权限无关）。
      if (key === 'sandboxPolicy' && permissions !== undefined) {
        return {
          resolve: ({ session }) => ({ mode: overrides[session.id]?.sandbox ?? permissions.sandbox?.[session.id] ?? 'workspace-write' }),
          overrideOf: (session) => overrides[session.id]?.sandbox ?? permissions.sandbox?.[session.id] ?? 'workspace-write',
        }
      }
      if (key === 'approval' && permissions !== undefined) {
        return {
          config: { policy: 'ask' },
          overrideOf: (session) => overrides[session.id]?.approval ?? permissions.approval?.[session.id] ?? 'ask',
        }
      }
      if (key === 'sessionProjections' && brokenProjections) return {}
      if (key === 'sessionProjections' && !missingProjections) {
        return {
          stateOf: (session, name) => (name === 'agentPreset' ? 'custom' : null),
        }
      }
      return undefined
    },
  }

  /**
   * 模拟宿主自己打开的会话：只在宿主活表里，不在插件的 `live` 表里。
   *
   * GUI 打开或启动时恢复过的会话就是这个形态——写句柄跟着宿主的 agent 常驻。
   *
   * @param {string} sessionId - 会话 id
   * @param {{ title?: string }} [options] - 会话头标题
   * @returns {object} 记录投递的条目
   */
  function openHostSession(sessionId, { title } = {}) {
    const entry = { sessionId, messages: [], methods: [] }
    const agent = {
      id: sessionId,
      session: {
        id: sessionId,
        header: { id: sessionId, ...(title === undefined ? {} : { title }) },
        append(type, data) {
          appended.push({ id: sessionId, type, data })
        },
      },
      steer(message) {
        entry.methods.push('steer')
        entry.messages.push(message)
      },
      followup() {
        entry.methods.push('followup')
      },
    }
    attachModel(entry, agent)
    hostAgents.set(sessionId, agent)
    return entry
  }

  /**
   * 模拟宿主销毁会话：只从宿主活表里摘掉，插件看不到 dispose 回调。
   *
   * @param {string} sessionId - 会话 id
   * @returns {void}
   */
  function disposeHost(sessionId) {
    hostAgents.delete(sessionId)
  }

  return { ctx, created, resumed, resumeOptions, titles, requested, mounts, mountIds, appended, hostAgents, openHostSession, disposeHost }
}

/**
 * 让冷恢复抛出指定错误，其余上下文照常。
 *
 * @param {object} fixture - 夹具
 * @param {unknown} error - `agents.resume()` 要抛的错误
 * @returns {object} 上下文
 */
function withResumeError(fixture, error) {
  return {
    ...fixture.ctx,
    get(key) {
      const value = fixture.ctx.get(key)
      if (key !== 'agents') return value
      return {
        ...value,
        async resume() { throw error },
      }
    },
  }
}

test('建会话时用带前缀的会话 id，且不投递任务——开工等 leader 的消息', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { sessionId } = await sessions.spawn({
    cwd: '/repo',
    name: 'research-sources',
    signal: new AbortController().signal,
  })

  assert.match(sessionId, /^worker-/)
  const entry = fixture.created[0]
  assert.equal(entry.options.sessionId, sessionId)
  // 工作目录决定会话归属哪个项目，必须传给宿主而不是事后改。
  assert.equal(entry.options.meta.cwd, '/repo')
  // 建会话不产生模型调用：任务正文由 leader 的 `message_worker` 投递。
  assert.equal(entry.messages.length, 0)
})

test('投递走 steer（next-step 边界），不排 next-turn', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { sessionId } = await sessions.spawn({ signal: new AbortController().signal })
  await sessions.send({
    sessionId,
    text: '改方向：先补回归用例',
    parentSessionId: 'leader-1',
    signal: new AbortController().signal,
  })

  // 宿主的 `followup` 排 next-turn：worker 忙时消息要等本轮结束，纠偏指令
  // 白等一整轮。投递必须走 `steer`，下一步就进模型上下文。
  const entry = fixture.created[0]
  assert.deepEqual(entry.methods, ['steer'])
  assert.equal(entry.messages[0].content[0].text, '改方向：先补回归用例')

  // 冷恢复路径同样走 steer：恢复出来的 agent 是空闲的，steer 会直接开一轮。
  await sessions.send({
    sessionId: 'worker-cold',
    text: '接着做',
    parentSessionId: 'leader-1',
    signal: new AbortController().signal,
  })
  const cold = fixture.created.find((item) => item.sessionId === 'worker-cold')
  assert.deepEqual(cold.methods, ['steer'])
})

test('建会话时继承 leader 的权限，而不是宿主的默认 preset', async () => {
  const fixture = createFixture({
    permissions: {
      sandbox: { 'leader-1': 'danger-full-access' },
      approval: { 'leader-1': 'never' },
    },
  })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { sessionId, permission } = await sessions.spawn({
    cwd: '/repo',
    permissionFrom: { id: 'leader-1' },
    signal: new AbortController().signal,
  })

  // 宿主的 permissionPresets 在 `session/created` 上给新会话 pin 的是用户默认 preset
  // （夹具默认 workspace-write + ask）；leader 的覆盖必须在首轮之前落到 worker 上。
  assert.deepEqual(fixture.appended, [
    { id: sessionId, type: 'sandbox/mode', data: { mode: 'danger-full-access', source: 'delegation' } },
    { id: sessionId, type: 'approval/policy', data: { policy: 'never', source: 'delegation' } },
  ])
  // 派工结果带着继承到的权限：leader 要知道这个 worker 以什么权限在跑。
  assert.equal(permission.sandbox, 'danger-full-access')
  assert.equal(permission.approval, 'never')
  assert.deepEqual(permission.skipped, [])
})

test('没有权限来源时不碰 worker 会话的权限事件', async () => {
  const fixture = createFixture({ permissions: {} })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({ signal: new AbortController().signal })

  assert.deepEqual(fixture.appended, [])
})

test('建会话时把显示名钉成会话标题', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { sessionId } = await sessions.spawn({
    name: 'research-sources',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 不钉住标题时宿主会拿首条 user 消息自动起名，侧栏看到的是任务正文。
  assert.deepEqual(fixture.titles, [{ sessionId, title: 'research-sources' }])
})

test('deferPresentation 时建会话不改名，present 才补标题', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { sessionId } = await sessions.spawn({
    name: 'research-sources',
    deferPresentation: true,
    signal: new AbortController().signal,
  })
  // 改名会追加 session/title 事件、让零 turn 会话在磁盘上 materialize；派工要等
  // 绑卡成功才做，否则绑定失败回滚时磁盘上会留下一条空会话。
  assert.deepEqual(fixture.titles, [])

  sessions.present(sessionId, { name: 'research-sources' })
  assert.deepEqual(fixture.titles, [{ sessionId, title: 'research-sources' }])
})

test('建会话时带上默认模型选择，否则系统提示里的 {{model}} 变量没值', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  const options = fixture.created[0].options.agentOptions
  assert.equal(options.provider, 'mock')
  assert.equal(options.model, 'mock-echo')
  assert.equal(options.reasoningEffort, 'low')
})

test('没有默认模型服务时不塞空的 agentOptions', async () => {
  const fixture = createFixture({ missingModel: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal('agentOptions' in fixture.created[0].options, false)
})

test('建会话时挂默认 agent preset：不挂就没有 bash / read', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 宿主把内建工具挂在 preset 组合里，只有 sessionController 会替调用方挂；
  // 走 agents.create 的会话必须自己给 setup。
  const setup = fixture.created[0].options.setup
  assert.equal(typeof setup, 'function')
  const agentCtx = { scope: 'worker' }
  await setup(agentCtx)
  assert.deepEqual(fixture.mounts, [agentCtx])
  assert.deepEqual(fixture.mountIds, ['standard'])
})

test('建会话把 preset id 写进 meta.agentPreset，投影才读得到', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 官方 sessionController 建会话时就写这个字段，resume 与 UI 都从投影读回。
  assert.equal(fixture.created[0].options.meta.agentPreset, 'standard')
})

test('agentPresets 存在但缺 mount() 时当场报错，不静默建一个没有工具的会话', async () => {
  const fixture = createFixture({ brokenPresets: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await assert.rejects(
    () => sessions.spawn({
      name: 'w',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    /缺少 mount\(\)/,
  )
  assert.deepEqual(fixture.requested, [])
})

test('组合里没有 agentPresets 服务时记一行日志再退化', async () => {
  const fixture = createFixture({ missingPresets: true })
  const lines = []
  const sessions = createWorkerSessions({ ctx: fixture.ctx, logger: (line) => lines.push(line) })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 退化是允许的（headless / sdk），但必须留痕：否则 worker 没有 bash / read
  // 又是一次无声故障。
  assert.equal(lines.length, 1)
  assert.match(lines[0], /没有 agentPresets 服务/)
})

test('组合里没有 agent preset 服务时不传 setup', async () => {
  const fixture = createFixture({ missingPresets: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal('setup' in fixture.created[0].options, false)
})

test('冷恢复前先登记 worker 身份：agent/created 在 resume 内部就发出了', async () => {
  const fixture = createFixture()
  // resume 的回调里读身份判定：resume 内部会发 agent/created，晚一步登记就会
  // 把 worker 裁成普通会话，它随之丢掉卡片写入。
  const observed = []
  let sessions
  const ctx = {
    ...fixture.ctx,
    get: (key) => {
      const value = fixture.ctx.get(key)
      if (key !== 'agents') return value
      return {
        ...value,
        resume: async (options) => {
          observed.push(sessions.isWorkerSession(options.resumeSessionId))
          return value.resume(options)
        },
      }
    },
  }
  sessions = createWorkerSessions({ ctx })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.deepEqual(observed, [true])
})

test('冷恢复失败只回滚这次新登记的身份，不抹掉已收编的 worker', async () => {
  const fixture = createFixture()
  const agents = fixture.ctx.get('agents')
  let sessions
  const ctx = {
    ...fixture.ctx,
    get: (key) => {
      if (key !== 'agents') return fixture.ctx.get(key)
      return {
        ...agents,
        resume: async () => {
          throw new Error('恢复失败')
        },
      }
    },
  }
  sessions = createWorkerSessions({ ctx })

  // 已收编的 worker：恢复失败后身份照旧——会话 id 不复用，抹掉只会让它下次被
  // 判成普通会话、丢掉卡片写入。
  sessions.adopt('worker-known')
  await assert.rejects(
    () => sessions.send({
      sessionId: 'worker-known',
      text: '继续',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    /恢复失败/,
  )
  assert.equal(sessions.isWorkerSession('worker-known'), true)

  // 没登记过的 id 走同一个 send：失败后不能留下身份。
  await assert.rejects(
    () => sessions.send({
      sessionId: 'worker-unknown',
      text: '继续',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    /恢复失败/,
  )
  assert.equal(sessions.isWorkerSession('worker-unknown'), false)
})

test('冷恢复也挂 agent preset：新作用域不会自己带着 preset 回来', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 断言落在恢复路径上：create 分支同样带 setup，读 created[0] 会让用例
  // 在「send 回归成新建会话」时仍然绿。
  assert.deepEqual(fixture.resumed, ['worker-1'])
  const setup = fixture.resumeOptions[0].setup
  assert.equal(typeof setup, 'function')
  const agentCtx = { scope: 'resumed' }
  await setup(agentCtx, { session: { id: 'worker-1' } })
  assert.deepEqual(fixture.mounts, [agentCtx])
  // 读的是会话投影里记的 preset（'custom'），不是默认的 'standard'
  assert.deepEqual(fixture.mountIds, ['custom'])
})

test('冷恢复缺投影服务时记一行日志，再用默认 preset', async () => {
  const fixture = createFixture({ missingProjections: true })
  const lines = []
  const sessions = createWorkerSessions({ ctx: fixture.ctx, logger: (line) => lines.push(line) })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  const setup = fixture.resumeOptions[0].setup
  await setup({ scope: 'resumed' }, { session: { id: 'worker-1' } })

  // 缺投影服务时只能用默认 preset，但「用户换过的 preset 丢了」必须留痕
  assert.deepEqual(fixture.mountIds, [undefined])
  assert.match(lines.at(-1), /没有 sessionProjections 服务/)
})

test('投影服务缺 stateOf() 时抛错，不静默用默认', async () => {
  const fixture = createFixture({ brokenProjections: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  const setup = fixture.resumeOptions[0].setup

  await assert.rejects(
    () => setup({ scope: 'resumed' }, { session: { id: 'worker-1' } }),
    /缺少 stateOf\(\)/,
  )
})

test('没有 cwd 时不给宿主塞空的 cwd 键', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal('cwd' in fixture.created[0].options.meta, false)
})

test('派出的会话立刻算 worker，供同步的工具面裁剪判定', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  assert.equal(sessions.isWorkerSession('worker-1'), false)

  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  assert.equal(sessions.isWorkerSession(sessionId), true)
})

test('登记表收编的历史会话也算 worker', () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  // 进程启动时按落盘登记表灌入：这些会话不在内存里，工具面也要当 worker 裁剪。
  sessions.adopt('session-from-last-run')
  assert.equal(sessions.isWorkerSession('session-from-last-run'), true)
  assert.equal(sessions.get('session-from-last-run'), undefined)
})

test('活着时续聊直接投到当前会话，不算冷恢复', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  const { form } = await sessions.send({
    sessionId,
    text: '续聊',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(form, 'live')
  assert.deepEqual(fixture.resumed, [])
  assert.equal(fixture.created.length, 1)
  assert.equal(fixture.created[0].messages.at(-1).content[0].text, '续聊')
})

test('不在内存时续聊走冷恢复，并重新算作 worker', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { form } = await sessions.send({
    sessionId: 'worker-from-last-run',
    text: '接着做',
    name: '新名字',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(form, 'resumed')
  assert.deepEqual(fixture.resumed, ['worker-from-last-run'])
  assert.equal(sessions.isWorkerSession('worker-from-last-run'), true)
  assert.equal(fixture.titles.at(-1).title, '新名字')
})

test('插件活表未命中但宿主里有活 agent 时直接投递，不冷恢复也不接管生命周期', async () => {
  const fixture = createFixture()
  // GUI 打开或启动时恢复过的 worker：写句柄跟着宿主的 agent 常驻，插件 live 表里没有。
  const host = fixture.openHostSession('worker-gui', { title: '旧工' })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { form } = await sessions.send({
    sessionId: 'worker-gui',
    text: '接着做',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(form, 'live')
  assert.deepEqual(fixture.resumed, [])
  assert.deepEqual(host.methods, ['steer'])
  assert.equal(host.messages[0].content[0].text, '接着做')
  // 署名仍取宿主会话头里的标题，不因为不在 live 表就退回裸 id。
  assert.equal(host.messages[0].source.name, '旧工')
  // 不登记进 live：dispose 是宿主的所有权，插件卸载不能收掉一个人打开着的会话。
  assert.equal(sessions.get('worker-gui'), undefined)
  assert.equal(await sessions.dispose('worker-gui'), false)
})

test('宿主里也没有活 agent 时才走冷恢复', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  const { form } = await sessions.send({
    sessionId: 'worker-cold',
    text: '接着做',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(form, 'resumed')
  assert.deepEqual(fixture.resumed, ['worker-cold'])
})

test('冷恢复撞上宿主的 SessionAlreadyOwnedError 时翻成人话并保留 cause', async () => {
  const fixture = createFixture()
  // 照宿主 rc.2 的构造：`name` 是类名，`sessionId` 是被占用的会话；message 用宿主原文。
  const occupied = Object.assign(
    new Error('session "worker-busy" is already owned by an active write handle'),
    { name: 'SessionAlreadyOwnedError', sessionId: 'worker-busy' },
  )
  const sessions = createWorkerSessions({ ctx: withResumeError(fixture, occupied) })

  const error = await sessions.send({
    sessionId: 'worker-busy',
    text: '接着做',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  }).catch((reason) => reason)

  assert.ok(error instanceof Error)
  assert.match(error.message, /^message_worker:/)
  assert.match(error.message, /会话 worker-busy/)
  assert.match(error.message, /正被另一个会话窗口占用/)
  assert.match(error.message, /关闭/)
  // 使用者可读：不暴露「冷恢复」这类内部术语。
  assert.doesNotMatch(error.message, /冷恢复/)
  // 原始错误完整保留，排障时还能看到宿主的类型与文案。
  assert.equal(error.cause, occupied)
  assert.equal(error.cause.message, occupied.message)
})

test('错误翻译只认错误类型，不误伤文案相同的其他错误', async () => {
  const other = Object.assign(
    new Error('session "worker-x" is already owned by an active write handle'),
    { name: 'SomeOtherError' },
  )
  const passThrough = await createWorkerSessions({ ctx: withResumeError(createFixture(), other) }).send({
    sessionId: 'worker-x',
    text: '接着做',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  }).catch((reason) => reason)
  assert.equal(passThrough, other)
})

test('续聊不带名字时不改标题，消息署名取会话头里的标题', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  await sessions.send({
    sessionId,
    text: '续聊',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  // 只有建会话那一次改名。
  assert.equal(fixture.titles.length, 1)
})

test('销毁调宿主 dispose，并从活表与 worker 集合里移除', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(await sessions.dispose(sessionId), true)
  assert.equal(fixture.created[0].disposed, true)
  assert.equal(sessions.get(sessionId), undefined)
  assert.equal(sessions.isWorkerSession(sessionId), false)
  // 再删一次没有可销毁的会话，但也不该报错（归档与注销项目都会走到）。
  assert.equal(await sessions.dispose(sessionId), false)
})

test('销毁时记录来源与 in-flight，并在宿主 dispose 前回报', async () => {
  const fixture = createFixture()
  const lines = []
  const reports = []
  let first
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    logger: (line) => lines.push(line),
    isInFlight: (sessionId) => sessionId === first,
    onDispose: (sessionId, source) => {
      // 回报必须发生在宿主 dispose 之前，否则 leader 收到的只是一条死会话。
      assert.equal(fixture.created.find((entry) => entry.sessionId === sessionId)?.disposed, false)
      reports.push([sessionId, source])
    },
  })
  first = (await sessions.spawn({
    name: 'a',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })).sessionId
  const { sessionId: second } = await sessions.spawn({
    name: 'b',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(await sessions.dispose(first, 'detach'), true)
  assert.deepEqual(reports, [[first, 'detach']])
  assert.match(lines[0], new RegExp(`worker ${first}.*来源：detach.*in-flight=true`))

  await sessions.disposeAll('unload')
  assert.match(lines.at(-1), new RegExp(`worker ${second}.*来源：unload.*in-flight=false`))
  assert.equal(fixture.created[1].disposed, true)
})

test('销毁回报失败仍继续销毁并记日志', async () => {
  const fixture = createFixture()
  const lines = []
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    logger: (line) => lines.push(line),
    isInFlight: () => true,
    onDispose: () => { throw new Error('leader offline') },
  })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal(await sessions.dispose(sessionId, 'host'), true)
  assert.equal(fixture.created[0].disposed, true)
  assert.match(lines.at(-1), /销毁回报失败.*leader offline/)
})

test('销毁全部只收在内存的会话', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId: first } = await sessions.spawn({
    name: 'a',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  const { sessionId: second } = await sessions.spawn({
    name: 'b',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  sessions.adopt('never-in-memory')

  await sessions.disposeAll()

  assert.deepEqual(fixture.created.map((item) => item.disposed), [true, true])
  assert.equal(sessions.isWorkerSession(first), false)
  assert.equal(sessions.isWorkerSession(second), false)
  // 只在登记表里的历史会话不该被这次卸载抹掉身份。
  assert.equal(sessions.isWorkerSession('never-in-memory'), true)
})

test('缺 agents 服务时报错说清是哪个缺口', async () => {
  const fixture = createFixture({ missingAgents: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await assert.rejects(
    () => sessions.spawn({
      name: 'w',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    (error) => {
      assert.match(error.message, /agents/)
      return true
    },
  )
  await assert.rejects(
    () => sessions.send({
      sessionId: 'worker-x',
      text: 'y',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    (error) => {
      assert.match(error.message, /agents/)
      return true
    },
  )
})

test('会话标题改名被拒时只记日志，worker 照样建成', async () => {
  const fixture = createFixture({ renameError: new Error('TITLE_LOCKED') })
  const warnings = []
  const sessions = createWorkerSessions({ ctx: fixture.ctx, logger: (message) => warnings.push(message) })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.ok(sessionId)
  assert.ok(warnings.some((message) => message.includes('标题改名被拒') && message.includes('TITLE_LOCKED')))
  await sessions.dispose(sessionId)
})

test('宿主销毁失败只记日志，不改判成没销毁', async () => {
  const fixture = createFixture()
  const warnings = []
  const sessions = createWorkerSessions({ ctx: fixture.ctx, logger: (message) => warnings.push(message) })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })
  // 会话已经在宿主那边出问题：句柄的 dispose 抛错。
  sessions.get(sessionId).dispose = async () => {
    throw new Error('ALREADY_GONE')
  }

  assert.equal(await sessions.dispose(sessionId), false)
  assert.ok(warnings.some((message) => message.includes('ALREADY_GONE')))
  // 内存里已经没有它了，工具面判定也要跟着失效。
  assert.equal(sessions.isWorkerSession(sessionId), false)
})

test('建会话失败时不留 worker 身份', async () => {
  const fixture = createFixture({ createError: new Error('NO_CAPACITY') })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await assert.rejects(
    () => sessions.spawn({
      name: 'w',
      parentSessionId: 'c',
      signal: new AbortController().signal,
    }),
    /NO_CAPACITY/,
  )

  // 身份先于 create 登记（`agent/created` 在 create 内部就发出），失败必须回滚，
  // 否则这个 id 会被永远判成 worker。
  assert.equal(fixture.requested.length, 1)
  assert.equal(sessions.isWorkerSession(fixture.requested[0]), false)
})

test('宿主要求忘掉已销毁的会话时只摘记录，不再调 dispose', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  sessions.forget(sessionId)

  // 宿主已经销毁过了，这里再 dispose 一次是多余动作；但活表必须摘掉，否则后续
  // 续聊会投给死会话、回执还报成功。
  assert.equal(fixture.created[0].disposed, false)
  assert.equal(sessions.get(sessionId), undefined)
  assert.equal(sessions.isWorkerSession(sessionId), true)
})

test('同一会话并发续聊只冷恢复一次，不泄漏第二个 agent', async () => {
  const fixture = createFixture()
  let resumeCalls = 0
  const ctx = {
    ...fixture.ctx,
    get: (key) => {
      const value = fixture.ctx.get(key)
      if (key !== 'agents') return value
      return {
        ...value,
        async resume(options) {
          resumeCalls += 1
          // 让两条 send 真正并发：第一次恢复悬着时第二条已经进来。
          await new Promise((resolve) => { setTimeout(resolve, 10) })
          return value.resume(options)
        },
      }
    },
  }
  const sessions = createWorkerSessions({ ctx })
  const signal = new AbortController().signal
  const results = await Promise.all([
    sessions.send({ sessionId: 'worker-1', text: '一', parentSessionId: 'c', signal }),
    sessions.send({ sessionId: 'worker-1', text: '二', parentSessionId: 'c', signal }),
  ])

  assert.equal(resumeCalls, 1)
  assert.deepEqual(results.map((result) => result.form), ['resumed', 'resumed'])
  // 两次恢复会建出两个作用域，被 live 覆盖的那个没人 dispose——这里只能有一个。
  const resumedEntries = fixture.created.filter((entry) => entry.options.resumeSessionId === 'worker-1')
  assert.equal(resumedEntries.length, 1)
  // 两条消息都投到了同一个 handle
  assert.equal(resumedEntries[0].messages.length, 2)
  assert.equal(sessions.isWorkerSession('worker-1'), true)
})

test('并发冷恢复失败时两条调用都拿到同一个错误，身份只回滚一次', async () => {
  const fixture = createFixture()
  let resumeCalls = 0
  const ctx = {
    ...fixture.ctx,
    get: (key) => {
      const value = fixture.ctx.get(key)
      if (key !== 'agents') return value
      return {
        ...value,
        async resume() {
          resumeCalls += 1
          await new Promise((resolve) => { setTimeout(resolve, 10) })
          throw new Error('恢复失败')
        },
      }
    },
  }
  const sessions = createWorkerSessions({ ctx })
  const signal = new AbortController().signal
  const outcomes = await Promise.allSettled([
    sessions.send({ sessionId: 'worker-unknown', text: '一', parentSessionId: 'c', signal }),
    sessions.send({ sessionId: 'worker-unknown', text: '二', parentSessionId: 'c', signal }),
  ])

  assert.equal(resumeCalls, 1)
  for (const outcome of outcomes) {
    assert.equal(outcome.status, 'rejected')
    assert.match(outcome.reason.message, /恢复失败/)
  }
  // 失败后不留身份：下一次还能重新恢复
  assert.equal(sessions.isWorkerSession('worker-unknown'), false)
})

test('冷恢复完成后清掉在飞记录：forget 之后再 send 会重新恢复', async () => {
  const fixture = createFixture()
  let resumeCalls = 0
  const ctx = {
    ...fixture.ctx,
    get: (key) => {
      const value = fixture.ctx.get(key)
      if (key !== 'agents') return value
      return {
        ...value,
        async resume(options) {
          resumeCalls += 1
          await new Promise((resolve) => { setTimeout(resolve, 10) })
          return value.resume(options)
        },
      }
    },
  }
  const sessions = createWorkerSessions({ ctx })
  const signal = new AbortController().signal
  await Promise.all([
    sessions.send({ sessionId: 'worker-1', text: '一', parentSessionId: 'c', signal }),
    sessions.send({ sessionId: 'worker-1', text: '二', parentSessionId: 'c', signal }),
  ])
  assert.equal(resumeCalls, 1)

  // 宿主销毁会话后 forget：活表清空。在飞记录要是在完成后没清，下一次 send 会
  // 命中那个已完成的旧 promise，拿到旧 handle——恢复根本不会再发生。
  fixture.disposeHost('worker-1')
  sessions.forget('worker-1')
  await new Promise((resolve) => { setTimeout(resolve, 0) })
  await sessions.send({ sessionId: 'worker-1', text: '三', parentSessionId: 'c', signal })
  assert.equal(resumeCalls, 2)
})

test('spawn 带 selection 时按它建会话，不再用部署默认模型', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })

  await sessions.spawn({
    name: 'w',
    selection: { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' },
    signal: new AbortController().signal,
  })

  assert.deepEqual(fixture.created[0].options.agentOptions, {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  })
})

test('冷恢复按 resolveSessionSelection 读回派工时的模型选择', async () => {
  const fixture = createFixture()
  const asked = []
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    resolveSessionSelection: async (sessionId) => {
      asked.push(sessionId)
      return { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }
    },
  })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.deepEqual(asked, ['worker-1'])
  assert.deepEqual(fixture.resumeOptions[0].agentOptions, {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoningEffort: 'high',
  })
})

test('冷恢复解析不出模型时不塞空的 agentOptions', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    resolveSessionSelection: async () => undefined,
  })

  await sessions.send({
    sessionId: 'worker-1',
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
  })

  assert.equal('agentOptions' in fixture.resumeOptions[0], false)
})

test('0.2.2+ 宿主用 agent.model.select() 切模型，并返回新选择', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({ name: 'w', parentSessionId: 'c', signal: new AbortController().signal })
  const worker = fixture.created[0]

  const { form, selection } = await sessions.send({
    sessionId,
    text: '换强模型再来一轮',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    model: 'deepseek/deepseek-reasoner',
    effort: 'max',
  })

  assert.equal(form, 'live')
  assert.deepEqual(selection, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'max' })
  assert.deepEqual(worker.selections, [{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'max' }])
  // 投递仍是同一次动作：消息已经进了这个 worker 的收件箱。
  assert.equal(worker.messages.at(-1).content[0].text, '换强模型再来一轮')
})

test('rc.2 退回改 live options 并补一条 model/selection 事件', async () => {
  const fixture = createFixture({ legacyAgent: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    selection: { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' },
  })
  const worker = fixture.created[0]

  const { selection } = await sessions.send({
    sessionId,
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    model: 'mock-strong',
  })

  assert.deepEqual(selection, { provider: 'mock', model: 'mock-strong' })
  // 换模型没给 effort：新模型默认，旧 effort 不跨模型套用。
  assert.deepEqual(worker.agent.options, { provider: 'mock', model: 'mock-strong' })
  assert.deepEqual(
    fixture.appended.find((event) => event.type === 'model/selection').data,
    { provider: 'mock', model: 'mock-strong' },
  )
})

test('只换 effort：套在当前模型上；不变则仍是当前 route', async () => {
  const fixture = createFixture({ legacyAgent: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    selection: { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' },
  })
  const worker = fixture.created[0]

  const { selection } = await sessions.send({
    sessionId,
    text: '再想深一点',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    effort: 'high',
  })

  assert.deepEqual(selection, { provider: 'mock', model: 'mock-echo', reasoningEffort: 'high' })
  assert.deepEqual(worker.agent.options, { provider: 'mock', model: 'mock-echo', reasoningEffort: 'high' })
})

test('冷恢复后再切模型：新选择装在恢复出来的 agent 上', async () => {
  const fixture = createFixture()
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    resolveSessionSelection: async () => ({ provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' }),
  })

  const { form, selection } = await sessions.send({
    sessionId: 'worker-cold',
    text: '接着做',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    model: 'mock-strong',
    effort: 'high',
  })

  const worker = fixture.created.at(-1)
  assert.equal(form, 'resumed')
  assert.deepEqual(selection, { provider: 'mock', model: 'mock-strong', reasoningEffort: 'high' })
  assert.deepEqual(worker.selections, [{ provider: 'mock', model: 'mock-strong', reasoningEffort: 'high' }])
  assert.equal(worker.messages.at(-1).content[0].text, '接着做')
})

test('投递失败时 rc.2 的 options 与 model/selection 退回切换前', async () => {
  const fixture = createFixture({
    legacyAgent: true,
    steerError: new Error('steer failed'),
  })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    selection: { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' },
  })
  const worker = fixture.created[0]

  await assert.rejects(
    () => sessions.send({
      sessionId,
      text: '换了模型但没投出去',
      parentSessionId: 'c',
      signal: new AbortController().signal,
      model: 'mock-strong',
      effort: 'high',
    }),
    /steer failed/,
  )

  assert.deepEqual(worker.agent.options, {
    provider: 'mock',
    model: 'mock-echo',
    reasoningEffort: 'low',
  })
  const selections = fixture.appended.filter((event) => event.type === 'model/selection')
  assert.deepEqual(selections.at(-1)?.data, {
    provider: 'mock',
    model: 'mock-echo',
    reasoningEffort: 'low',
  })
  assert.equal(worker.messages.length, 0)
})

test('投递失败且模型回滚也失败时保留原错误并记日志', async () => {
  const lines = []
  const fixture = createFixture({ steerError: new Error('steer failed') })
  const sessions = createWorkerSessions({
    ctx: fixture.ctx,
    logger: (line) => lines.push(line),
  })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    selection: { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' },
  })
  const worker = fixture.created[0]
  const select = worker.agent.model.select
  let calls = 0
  worker.agent.model.select = (selection) => {
    calls += 1
    if (calls === 2) throw new Error('restore failed')
    select(selection)
  }

  await assert.rejects(
    () => sessions.send({
      sessionId,
      text: '换了模型但没投出去',
      parentSessionId: 'c',
      signal: new AbortController().signal,
      model: 'mock-strong',
    }),
    /steer failed/,
  )

  assert.equal(calls, 2)
  assert.match(lines.at(-1), /模型回滚失败/)
  assert.match(lines.at(-1), /restore failed/)
})

test('没有可回滚的旧 route 时，换模型在应用前拒绝', async () => {
  const fixture = createFixture({ steerError: new Error('steer failed') })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({
    name: 'w',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    selection: { provider: 'mock', model: 'mock-echo', reasoningEffort: 'low' },
  })
  const worker = fixture.created[0]
  // 模拟切换前既没有 model.current() 也没有 options：回滚没有目标。
  worker.selection = undefined
  delete worker.agent.options

  await assert.rejects(
    () => sessions.send({
      sessionId,
      text: '没有旧 route 也要换',
      parentSessionId: 'c',
      signal: new AbortController().signal,
      model: 'mock/mock-strong',
    }),
    /没有可回滚的当前模型选择，无法换模型；请重新派工（`spawn_worker`）并在派工时指定 model，或在宿主会话里手动设置模型/,
  )

  assert.equal(worker.selections.length, 0)
  assert.equal(worker.selection, undefined)
  assert.equal(worker.messages.length, 0)
  assert.equal(fixture.appended.some((event) => event.type === 'model/selection'), false)
})

test('宿主 agent 没有 model.select() 也没有 options 时切模型报错', async () => {
  const fixture = createFixture({ bareAgent: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({ name: 'w', parentSessionId: 'c', signal: new AbortController().signal })

  await assert.rejects(
    () => sessions.send({
      sessionId,
      text: '继续',
      parentSessionId: 'c',
      signal: new AbortController().signal,
      model: 'mock/mock-strong',
    }),
    /缺少 model\.select\(\) 与 options/,
  )
})

test('rc.2 的 options 只有 getter 时也能切模型：整体换对象而不是逐字段赋值', async () => {
  const fixture = createFixture({ legacyAgent: true, getterOptions: true })
  const sessions = createWorkerSessions({ ctx: fixture.ctx })
  const { sessionId } = await sessions.spawn({ name: 'w', parentSessionId: 'c', signal: new AbortController().signal })
  const worker = fixture.created[0]

  const { selection } = await sessions.send({
    sessionId,
    text: '继续',
    parentSessionId: 'c',
    signal: new AbortController().signal,
    model: 'mock-strong',
    effort: 'max',
  })

  assert.deepEqual(selection, { provider: 'mock', model: 'mock-strong', reasoningEffort: 'max' })
  assert.deepEqual({ ...worker.agent.options }, {
    provider: 'mock',
    model: 'mock-strong',
    reasoningEffort: 'max',
  })
})
