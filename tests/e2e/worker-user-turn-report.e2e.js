/**
 * 用户直接给 worker 发的临时消息：这一轮结束后，所属 leader 要收到带用户原话与
 * worker 产物的回报。
 *
 * 两段式：第一段在真实宿主里造出 leader 与 worker 会话并登记归属；第二段重启后
 * 从项目树打开 worker，直接给 worker 发一条临时消息，断言 leader 会话落盘了完整
 * 回报，并能继续回复。模型全程指向本地 mock。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { readSessionLogs } from './session-logs.mjs'
import { WORKTREE, startInstanceIn } from './instance.mjs'
import { startMockProvider } from './mock-llm.mjs'
import { scenarioTimeout, stopScenario, waitFor, waitForLocator, watchProblems } from './harness.mjs'

const MARKER_LEADER = 'MOCK-E2E-USER-TURN-LEADER'
const MARKER_WORKER = 'MOCK-E2E-USER-TURN-WORKER'
const WORKER_NAME = 'user-turn-worker'
const REPLY_LEADER = 'leader 已就绪'
const REPLY_WORKER_FIRST = 'worker 第一轮已就绪'
const USER_MESSAGE = '临时要求：把交付说明写成三行。'
const WORKER_RESULT = '临时产物：第一行核对完毕；第二行记录结果；第三行等待签收。'
const LEADER_ACK_REPORT = '已收到临时任务回报'

/** 从会话日志首行取出会话头。 */
function sessionHeader(text) {
  const line = text.split('\n').find((item) => item !== '')
  if (line === undefined) return null
  try {
    const event = JSON.parse(line)
    if (event.type === 'session' && typeof event.id === 'string' && typeof event.cwd === 'string') {
      return { id: event.id, cwd: event.cwd }
    }
  } catch { /* 半写的日志行不参与判定 */ }
  return null
}

/** 宿主启动时落盘的第一个会话。 */
function firstSession(home) {
  for (const text of readSessionLogs(home)) {
    const header = sessionHeader(text)
    if (header !== null) return header
  }
  return null
}

/** 正文包含指定文本的会话。 */
function sessionContaining(home, needle) {
  for (const text of readSessionLogs(home)) {
    if (text.includes(needle)) return sessionHeader(text)
  }
  return null
}

/** 指定会话的日志文本；读不到返回 null。 */
function sessionLog(home, id) {
  for (const text of readSessionLogs(home)) {
    if (sessionHeader(text)?.id === id) return text
  }
  return null
}

/** 一条 user/message 事件里的纯文本部分。 */
function messageText(event) {
  return (event.data?.content ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

/**
 * leader 会话里真正投递的用户消息事件：同一份回报在 agent/inbox/spliced 中也有
 * 副本，只认 user/message，才能把「一次投递」与收件箱的中间记录分开。
 */
function reportMessages(home, leaderId) {
  const text = sessionLog(home, leaderId)
  if (text === null) return []
  const messages = []
  for (const line of text.split('\n')) {
    if (!line.includes('用户直接给 worker')) continue
    try {
      const event = JSON.parse(line)
      if (event.type !== 'user/message' || event.data?.role !== 'user') continue
      const body = messageText(event)
      if (body.includes(USER_MESSAGE) && body.includes(WORKER_RESULT)) messages.push(body)
    } catch { /* 半写的日志行不参与判定 */ }
  }
  return messages
}

/** 首次打开宿主会弹「预览版说明」，不关掉会挡住输入框。 */
async function dismissWelcome(page) {
  const button = page.getByRole('dialog').getByRole('button', { name: '继续' })
  try { await button.click({ timeout: 4000 }) } catch { /* 没弹窗就继续 */ }
}

/** 把会话登记成项目：同目录的其余会话即项目树里的 worker 行。 */
function seedProject(home, leader) {
  mkdirSync(join(home, 'dsh-leader-agent'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader-agent', 'projects.json'), `${JSON.stringify({
    version: 1,
    projects: [{
      id: 'e2e-user-turn-project',
      name: 'user-turn',
      directory: leader.cwd,
      leaderSessionId: leader.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  }, null, 2)}\n`)
}

/** 把 worker 登记到所属 leader；第二段由这条记录找回通知收件人。 */
function seedWorkerRegistry(home, leader, worker) {
  mkdirSync(join(home, 'dsh-leader-agent'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader-agent', 'workers.json'), `${JSON.stringify({
    version: 1,
    workers: [{
      childId: worker.id,
      parentSessionId: leader.id,
      name: WORKER_NAME,
      registeredAt: Date.now(),
    }],
  }, null, 2)}\n`)
}

/** 读页面上当前被选中的会话行 id。 */
async function currentSessionId(page) {
  return page.evaluate(() => {
    const row = document.querySelector('[data-row-key^="session:"][aria-selected="true"]')
    return row?.getAttribute('data-row-key')?.slice('session:'.length) ?? null
  })
}

test('worker 会话里用户直接发的临时消息会回报 leader，并带用户原话与 worker 产物', { timeout: scenarioTimeout(180_000) }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-leader-agent-e2e-user-turn-'))
  const mock = await startMockProvider({
    scripts: {
      [MARKER_LEADER]: [{ text: REPLY_LEADER }],
      // 第一轮 worker、用户直接发消息的第二轮、leader 收到回报后的续跑。
      [MARKER_WORKER]: [{ text: REPLY_WORKER_FIRST }, { text: WORKER_RESULT }, { text: LEADER_ACK_REPORT }],
    },
    // leader 首轮输入不带标记，避免它的历史与回报里的 worker 标记同请求混在一起；
    // 之后无标记的请求沿用最后一个命中标记，正好是 worker 的第三段回报续跑。
    fallbackScript: MARKER_LEADER,
  })
  const problems = []
  let browser = null
  let instance = null

  t.after(() => stopScenario({ browser, instance, mock, root }))

  // 第一段：真实浏览器里建 leader 与 worker，并让两者各跑完一轮。
  const first = await startInstanceIn({ root, baseUrl: mock.url })
  instance = first
  browser = await chromium.launch()
  const bootstrapContext = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
  const bootstrap = await bootstrapContext.newPage()
  watchProblems(bootstrap, problems)
  await bootstrap.goto(first.url, { waitUntil: 'domcontentloaded' })
  const composer = bootstrap.locator('div[role="textbox"][contenteditable="true"]').first()
  await waitForLocator(composer, { description: '第一段输入框', timeoutMs: 20_000 })
  await dismissWelcome(bootstrap)
  const leader = await waitFor({
    description: '宿主启动后落盘一个默认会话',
    check: () => firstSession(first.home),
    timeoutMs: 10_000,
  })
  await composer.click()
  await composer.fill('先确认 leader 已就绪。')
  await composer.press('Enter')
  await waitForLocator(bootstrap.getByText(REPLY_LEADER).first(), { description: 'leader 首轮回复上屏' })

  const workspaceRow = bootstrap.locator('[data-row-key^="workspace:"]').filter({ hasText: '默认工作区' }).first()
  await waitForLocator(workspaceRow, { description: '默认工作区行', timeoutMs: 20_000 })
  await workspaceRow.hover()
  await workspaceRow.locator('button[aria-label*="新建会话"]').first().click({ force: true })
  await waitFor({
    description: '新建会话成为当前会话',
    check: async () => {
      const current = await currentSessionId(bootstrap)
      return typeof current === 'string' && current !== leader.id
    },
  })
  await composer.click()
  await composer.fill(`${MARKER_WORKER} 先准备一份交付说明。`)
  await composer.press('Enter')
  await waitForLocator(bootstrap.getByText(REPLY_WORKER_FIRST).first(), { description: 'worker 首轮回复上屏' })
  const workerId = await currentSessionId(bootstrap)
  assert.equal(typeof workerId, 'string', '应当能读到 worker 会话 id')
  await bootstrapContext.close()
  await first.stop({ keepRoot: true })
  instance = null

  const worker = sessionContaining(first.home, REPLY_WORKER_FIRST)
  assert.notEqual(worker, null, 'worker 会话日志应已落盘')
  assert.equal(worker.id, workerId, '日志里的会话应与页面上选中的会话一致')
  assert.equal(worker.cwd, leader.cwd, '工作区新建会话应与 leader 同目录，才能登记为它的 worker')
  seedProject(first.home, leader)
  seedWorkerRegistry(first.home, leader, worker)

  // 第二段：重启后从项目树打开 worker，用户直接发一条不带场景标记的临时消息。
  const second = await startInstanceIn({ root, baseUrl: mock.url })
  instance = second
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  watchProblems(page, problems)
  await page.goto(second.url, { waitUntil: 'domcontentloaded' })
  const secondComposer = page.locator('div[role="textbox"][contenteditable="true"]').first()
  await waitForLocator(secondComposer, { description: '第二段输入框', timeoutMs: 20_000 })
  await dismissWelcome(page)

  const projectRow = page.locator('.dsh-leader-agent-project-row').first()
  await waitForLocator(projectRow, { description: '项目行', timeoutMs: 20_000 })
  await projectRow.locator('button[aria-label="展开会话"]').click()
  const workerRow = page.locator(`.dsh-leader-agent-session-row[data-session-id="${worker.id}"]`)
  await waitForLocator(workerRow, { description: '项目树里的 worker 会话行' })
  await workerRow.click()
  const workerComposer = page.locator('div[role="textbox"][contenteditable="true"]').first()
  await waitForLocator(workerComposer, { description: 'worker 会话的输入框' })
  await waitForLocator(page.getByText(REPLY_WORKER_FIRST).first(), { description: 'worker 会话历史里的首轮回复' })

  await workerComposer.click()
  await workerComposer.fill(USER_MESSAGE)
  await workerComposer.press('Enter')
  await waitForLocator(page.getByText(WORKER_RESULT).first(), { description: 'worker 对用户临时消息的产物上屏' })

  const artifacts = join(WORKTREE, '.dev', 'e2e-artifacts', `worker-user-turn-report-${process.pid}`)
  mkdirSync(artifacts, { recursive: true })
  const workerShot = join(artifacts, 'worker-result.png')
  await page.screenshot({ path: workerShot })
  console.log(`[e2e] 截图 ${workerShot}`)

  await waitFor({
    description: 'leader 会话日志写入带用户原话与 worker 产物的回报',
    check: () => reportMessages(second.home, leader.id).length > 0,
    timeoutMs: 30_000,
  })

  // 切到 leader：回报应作为 leader 会话里的用户消息可见，且 leader 能继续回复。
  await projectRow.click()
  await waitFor({
    description: '项目行进入选中态（已切到 leader）',
    check: async () => (await projectRow.getAttribute('data-selected')) === 'true',
  })
  await waitForLocator(page.getByText(USER_MESSAGE).first(), { description: 'leader 会话里回报带的用户原话' })
  await waitForLocator(page.getByText(WORKER_RESULT).first(), { description: 'leader 会话里回报带的 worker 产物' })
  await waitForLocator(page.getByText(LEADER_ACK_REPORT).first(), { description: 'leader 收到回报后的回复上屏' })

  const leaderShot = join(artifacts, 'leader-report.png')
  await page.screenshot({ path: leaderShot })
  console.log(`[e2e] 截图 ${leaderShot}`)
  const reports = reportMessages(second.home, leader.id)
  assert.equal(reports.length, 1, '同一轮临时消息只应向 leader 投递一条 user/message 回报')
  const report = reports[0]
  assert.match(report, /用户直接给 worker「user-turn-worker」发了一轮消息，该轮已结束。/,
    '回报应标明这是用户直接发给 worker 的一轮')
  assert.ok(report.includes('用户消息：') && report.includes(USER_MESSAGE), '回报应包含用户原话')
  assert.ok(report.includes('产物摘要：') && report.includes(WORKER_RESULT), '回报应包含 worker 产物')
  assert.deepEqual(mock.remaining(), { [MARKER_LEADER]: 0, [MARKER_WORKER]: 0 },
    'leader 首轮、worker 两轮与 leader 收到回报后的续跑都应恰好消费一次脚本')
  const scenarioRequests = mock.requests.filter((request) => request.kind === 'scenario')
  assert.equal(scenarioRequests.length, 4,
    'mock 应只收到 leader 首轮、worker 首轮、用户临时消息轮、leader 收到回报续跑各一次')

  assert.deepEqual(problems, [], '页内不应有未处理的异常或 console 错误')
})
