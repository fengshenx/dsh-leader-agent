import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createListWorkersTool, renderWorkerList } from '../src/host/tools/list-workers.js'
import { createBundleTools } from '../src/host/index.js'

const EXEC = { agent: { id: 'leader-1' } }

/**
 * 造一个名册条目。
 *
 * @param {object} [overrides] - 覆盖字段
 * @returns {object} 条目
 */
function worker(overrides = {}) {
  return {
    sessionId: 'worker-1',
    name: 'dev',
    model: 'deepseek/deepseek-chat',
    modelSource: 'spawn',
    running: false,
    cards: [],
    tags: [],
    lastUsedAt: 1_700_000_000_000,
    lastActiveAt: 1_700_000_000_000,
    cold: false,
    ...overrides,
  }
}

function renderText(roster, options) {
  return renderWorkerList(roster, options).text
}

test('renderWorkerList：没有 worker 时说明这是空名册', () => {
  assert.equal(
    renderText({ workers: [], archivedKnown: true }),
    '本项目目前没有可用的 worker（未归档）。用 spawn_worker 派第一个工，或确认它们是否已经被归档。',
  )
})

test('renderWorkerList：紧凑单行给出模型、状态、活跃、标签与挂卡', () => {
  const text = renderText({
    workers: [
      worker({
        name: 'dev-login',
        effort: 'high',
        running: true,
        runningSince: 1_700_000_010_000,
        lastActiveAt: 1_700_000_020_000,
        tags: ['auth', 'card#42:dev 实现登录页'],
        cards: [{ number: 42, title: '实现登录页', slot: 'dev', cardId: 'card-1' }],
      }),
    ],
    archivedKnown: true,
  })
  assert.match(text, /共 1 个（未归档，最近活跃在前）/)
  assert.match(text, /worker「dev-login」 会话 worker-1/)
  assert.match(text, /模型 deepseek\/deepseek-chat（effort high）/)
  assert.match(text, /状态 在跑（自 2023-11-14T22:13:30\.000Z 起）/)
  assert.match(text, /活跃 2023-11-14T22:13:40\.000Z/)
  // 两个标签都在预算内：最新在前，不藏能力标签。
  assert.match(text, /标签 card#42:dev 实现登录页、auth/)
  assert.match(text, /挂卡 #42 实现登录页（dev）/)
  assert.ok(text.split('\n').filter((line) => line.startsWith('- worker「')).length === 1)
})

test('renderWorkerList：多标签时显示全部，不只最近一条 card 标签', () => {
  const text = renderText({
    workers: [worker({ tags: ['card#42:dev 实现登录页', 'auth'] })],
    archivedKnown: true,
  })
  assert.match(text, /标签 auth、card#42:dev 实现登录页/)
})

test('renderWorkerList：includeRetired 时表头写含退休记录，行内标已退休', () => {
  const text = renderText({ workers: [worker({ retiredAt: 1_700_000_000_000 })], archivedKnown: true, includeRetired: true })
  assert.match(text, /含退休记录/)
  assert.match(text, /状态 .*（已退休）/)
  assert.doesNotMatch(text, /未归档/)
})

test('renderWorkerList：每行默认显示全部标签', () => {
  const text = renderText({
    workers: [worker({ tags: ['auth', 'video', 'card#42:dev 实现登录页'] })],
    archivedKnown: true,
  })
  assert.match(text, /标签 card#42:dev 实现登录页、video、auth/)
  assert.doesNotMatch(text, /\+2/)
})

test('renderWorkerList：冷 worker 标（冷），模型未记录明说', () => {
  const text = renderText({
    workers: [worker({ model: undefined, modelSource: undefined, cold: true })],
    archivedKnown: true,
  })
  assert.match(text, /模型：（未记录）/)
  assert.match(text, /状态 空闲（冷）/)
})

test('renderWorkerList：读不到归档集合并列仍给提示', () => {
  const text = renderText({ workers: [worker()], archivedKnown: false })
  assert.match(text, /当前组合读不到归档集合，列表可能包含已归档会话/)
  assert.doesNotMatch(
    renderText({ workers: [], archivedKnown: false }),
    /归档集合/,
  )
})

test('renderWorkerList：超限时整块丢 worker，尾部提示不被切掉', () => {
  const stress = (index) => worker({
    sessionId: `worker-${index}`,
    name: 'x'.repeat(3000),
    tags: ['card#42:dev 实现登录页'],
    cards: Array.from({ length: 10 }, (_, cardIndex) => ({
      number: index * 100 + cardIndex,
      title: 'y'.repeat(200),
      slot: 'dev',
      cardId: `card-${index}-${cardIndex}`,
    })),
  })
  const workers = Array.from({ length: 50 }, (_, index) => stress(index))
  const cursorCalls = []
  const rendered = renderWorkerList({
    workers,
    total: 120,
    archivedKnown: false,
    nextCursor: 'page-limit',
    cursorFor: (count) => {
      cursorCalls.push(count)
      return `cursor-${count}`
    },
  })
  const text = rendered.text
  const kept = text.split('\n').filter((line) => line.startsWith('- worker「')).length
  assert.equal(rendered.shown, kept, 'shown 必须回传实际渲染条数')
  assert.equal(cursorCalls.at(-1), kept, '截断后的游标必须按实际渲染条数回退')
  assert.equal(rendered.nextCursor, `cursor-${kept}`)
  assert.ok(text.length <= 12_000, `输出应受整表上限约束，实际 ${text.length}`)
  assert.ok(kept > 0 && kept < workers.length, `应整块丢到部分 worker，实际保留 ${kept}`)
  assert.match(text, new RegExp(`还有 ${120 - kept} 个未列出；用 nextCursor 继续`))
  assert.match(text, /已截断，原长 \d+ 码元/)
})

test('renderWorkerList：超过 total 时提示 more，并区分 nextCursor/tag', () => {
  const withoutCursor = renderText({ workers: [worker()], total: 2, archivedKnown: true })
  assert.match(withoutCursor, /还有 1 个未列出；用 tag 过滤/)
  const withCursor = renderText({ workers: [worker()], total: 2, archivedKnown: true, nextCursor: 'abc' })
  assert.match(withCursor, /还有 1 个未列出；用 nextCursor 继续：`abc`/)
})

test('renderWorkerList：50 行 × 6 个长标签触发 12k 截断，shown 与 cursor 一致', () => {
  const workers = Array.from({ length: 50 }, (_, index) => worker({
    sessionId: `worker-${String(index).padStart(2, '0')}`,
    name: `工-${index}`,
    tags: Array.from({ length: 6 }, (_, tagIndex) => `tag-${index}-${tagIndex}-${'x'.repeat(26)}`),
  }))
  const cursorCalls = []
  const rendered = renderWorkerList({
    workers,
    total: 50,
    archivedKnown: true,
    cursorFor: (shown) => {
      cursorCalls.push(shown)
      return `cursor-${shown}`
    },
  })
  const kept = rendered.text.split('\n').filter((line) => line.startsWith('- worker「')).length
  assert.ok(rendered.text.length <= 12_000)
  assert.equal(rendered.shown, 37)
  assert.equal(rendered.shown, kept)
  assert.equal(rendered.nextCursor, 'cursor-37')
  assert.equal(cursorCalls.at(-1), 37)
  assert.equal(cursorCalls.at(-1), rendered.shown)
})

test('renderWorkerList：sort=registered 时表头写按登记顺序', () => {
  const text = renderText({ workers: [worker()], archivedKnown: true, sort: 'registered' })
  assert.match(text, /按登记顺序/)
})

test('工具把全部查询参数交给派工器，默认 limit 20、sort recent', async () => {
  const calls = []
  const tool = createListWorkersTool({
    dispatcher: {
      async listWorkers(input) {
        calls.push(input)
        return { workers: [worker()], total: 1, archivedKnown: true }
      },
    },
  })
  assert.equal(tool.isConcurrencySafe(), true)
  await tool.execute({}, EXEC)
  await tool.execute({
    limit: 5,
    tag: 'video',
    tagPrefix: 'card#42:',
    sessionId: 'worker-1',
    sort: 'registered',
    cursor: 'abc',
    includeRetired: true,
  }, EXEC)
  assert.deepEqual(calls[0], { parent: EXEC.agent, limit: 20, sort: 'recent' })
  assert.deepEqual(calls[1], {
    parent: EXEC.agent,
    limit: 5,
    tag: 'video',
    tagPrefix: 'card#42:',
    sessionId: 'worker-1',
    cursor: 'abc',
    includeRetired: true,
    sort: 'registered',
  })
})

test('工具描述保留「在跑」口径：人下钻轮次不算在跑', () => {
  const tool = createListWorkersTool({ dispatcher: {} })
  assert.match(tool.description, /「在跑」只统计你派出的轮次/)
  assert.match(tool.description, /人下钻聊的那一轮不算/)
})

test('工具校验 limit、sort 与字符串参数', async () => {
  const tool = createListWorkersTool({
    dispatcher: {
      async listWorkers() {
        return { workers: [], total: 0, archivedKnown: true }
      },
    },
  })
  await assert.rejects(() => tool.execute({ limit: 0 }, EXEC), /limit 必须是 1–50 的整数/)
  await assert.rejects(() => tool.execute({ limit: 51 }, EXEC), /limit 必须是 1–50 的整数/)
  await assert.rejects(() => tool.execute({ limit: 1.5 }, EXEC), /limit 必须是 1–50 的整数/)
  await assert.rejects(() => tool.execute({ sort: 'oldest' }, EXEC), /sort 必须是 recent 或 registered/)
  await assert.rejects(() => tool.execute({ tag: 1 }, EXEC), /tag 必须是字符串/)
  await assert.rejects(() => tool.execute({ tagPrefix: 1 }, EXEC), /tagPrefix 必须是字符串/)
  await assert.rejects(() => tool.execute({ sessionId: 1 }, EXEC), /sessionId 必须是字符串/)
  await assert.rejects(() => tool.execute({ cursor: 1 }, EXEC), /cursor 必须是字符串/)
})

test('缺少调用方 agent 时直接报错，不静默返回空名册', async () => {
  const tool = createListWorkersTool({ dispatcher: { listWorkers: async () => ({ workers: [], archivedKnown: true }) } })
  await assert.rejects(() => tool.execute({}, {}), /需要调用方 agent/)
})

test('render 把名册文本原样交给界面', () => {
  const tool = createListWorkersTool({ dispatcher: {} })
  assert.deepEqual(tool.output.render({}, '名册文本'), [{ type: 'text', text: '名册文本' }])
})

test('createBundleTools 注册 list_workers 并透传派工器', async () => {
  const tool = createBundleTools({
    dispatcher: {
      async listWorkers() {
        return { workers: [], archivedKnown: true }
      },
    },
  }).find((candidate) => candidate.name === 'list_workers')
  assert.notEqual(tool, undefined)
  assert.match(await tool.execute({}, EXEC), /没有可用的 worker/)
})

test('renderWorkerList：不显示模型来源，也不显示最后使用', () => {
  const text = renderText({
    workers: [worker({ modelSource: 'leader', lastUsedAt: 1_700_000_000_000, lastActiveAt: 1_700_000_020_000 })],
    archivedKnown: true,
  })
  assert.doesNotMatch(text, /来自/)
  assert.doesNotMatch(text, /最后使用/)
})

test('renderWorkerList：标签多达 200 字符也整行显示，不再按 160 截断', () => {
  const tags = [
    'a'.repeat(30),
    'b'.repeat(30),
    'c'.repeat(30),
    'd'.repeat(30),
    'e'.repeat(30),
    'card#42:dev 实现登录页',
  ]
  const text = renderText({ workers: [worker({ tags })], archivedKnown: true })
  assert.match(text, /a{30}/)
  assert.match(text, /card#42:dev 实现登录页/)
  assert.doesNotMatch(text, /\+\d/)
})
