/**
 * 看板合并与清理：leader 申请、用户确认或拒绝、通知当前 leader、真实工具回填。
 *
 * 种子只写项目和卡片；申请、决定、通知与回填都走真实宿主、浏览器与 mock 模型。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { readSessionLogs } from './session-logs.mjs'
import { WORKTREE, startInstanceIn } from './instance.mjs'
import { startMockProvider } from './mock-llm.mjs'
import {
  openProject,
  scenarioTimeout,
  stopScenario,
  waitFor,
  waitForLocator,
  watchProblems,
} from './harness.mjs'

const PROJECT_ID = 'e2e-card-actions-project'
const CARD = '.dsh-leader-agent-board-card'
const DETAIL = '.dsh-leader-agent-card-detail'
const DIALOG_TITLE = '.dsh-leader-agent-modal-title'
const DIALOG_DESCRIPTION = '.dsh-leader-agent-modal-description'
const DIALOG_FOOTER = '.dsh-leader-agent-modal-footer'

/** 从数据根里取宿主启动时建的第一个会话。 */
function firstSession(home) {
  for (const text of readSessionLogs(home)) {
    const line = text.split('\n').find((item) => item !== '')
    if (line === undefined) continue
    try {
      const event = JSON.parse(line)
      if (event.type === 'session' && typeof event.id === 'string' && typeof event.cwd === 'string') {
        return { id: event.id, cwd: event.cwd }
      }
    } catch { continue }
  }
  return null
}

/** 把该会话登记成项目。 */
function seedProject(home, session) {
  mkdirSync(join(home, 'dsh-leader-agent'), { recursive: true })
  writeFileSync(join(home, 'dsh-leader-agent', 'projects.json'), `${JSON.stringify({
    version: 1,
    projects: [{
      id: PROJECT_ID,
      name: 'card-actions',
      directory: session.cwd,
      leaderSessionId: session.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  }, null, 2)}\n`)
}

/** 种一张进行中的卡，由场景里的 leader 决定申请哪种操作；可带初始槽位绑定。 */
function seedCard(home, session, id, title, slots = {}) {
  const now = Date.now()
  writeFileSync(join(home, 'dsh-leader-agent', 'cards.json'), `${JSON.stringify({
    version: 1,
    counter: 1,
    cards: [{
      id,
      number: 1,
      revision: 1,
      title,
      spec: '这张卡用于合并与清理决定场景。',
      status: 'active',
      projectId: PROJECT_ID,
      slots,
      createdAt: now - 1000,
      updatedAt: now - 1000,
    }],
  }, null, 2)}\n`)
}

/** 读卡片库，取某张卡当前的落盘事实。 */
function storedCard(home, id) {
  const raw = JSON.parse(readFileSync(join(home, 'dsh-leader-agent', 'cards.json'), 'utf8'))
  return raw.cards.find((card) => card.id === id)
}

/** 准备两段实例、种子项目与卡片，返回第二段可操作的页面。 */
async function setup(t, { id, title, scripts, marker, slots }) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-leader-agent-e2e-card-actions-'))
  mkdirSync(join(WORKTREE, '.dev', 'e2e-artifacts'), { recursive: true })
  const mock = await startMockProvider({ scripts })
  const problems = []
  let browser = null
  let instance = null
  t.after(() => stopScenario({ browser, instance, mock, root }))

  const first = await startInstanceIn({ root, baseUrl: mock.url })
  instance = first
  browser = await chromium.launch()
  const bootstrap = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
  const bootstrapPage = await bootstrap.newPage()
  watchProblems(bootstrapPage, problems)
  await bootstrapPage.goto(first.url, { waitUntil: 'domcontentloaded' })
  await waitForLocator(bootstrapPage.locator('div[role="textbox"][contenteditable="true"]').first(), {
    description: '第一段实例的输入框可编辑',
    timeoutMs: 20_000,
  })
  const session = await waitFor({
    description: '宿主启动后落盘一个空会话',
    check: () => firstSession(first.home),
    timeoutMs: 5_000,
  })
  await bootstrap.close()
  await first.stop({ keepRoot: true })

  seedProject(first.home, session)
  seedCard(first.home, session, id, title, typeof slots === 'function' ? slots(session) : slots)

  const second = await startInstanceIn({ root, baseUrl: mock.url })
  instance = second
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  watchProblems(page, problems)
  await page.goto(second.url, { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('button', { name: '继续', exact: true })
  try { await welcome.first().click({ timeout: 4000 }) } catch { /* 没弹窗就继续 */ }

  await openProject(page, { description: '合并与清理场景的项目行', timeoutMs: 20_000 })
  const composer = page.locator('div[role="textbox"][contenteditable="true"]').first()
  await waitForLocator(composer, { description: '项目 leader 的输入框', timeoutMs: 20_000 })
  await composer.click()
  await composer.pressSequentially(marker, { delay: 10 })
  await composer.press('Enter')
  return { page, mock, problems, home: second.home, session, id, marker }
}

/** 展开右栏并打开当前项目的交付看板。 */
async function openBoard(page, sessionId) {
  await waitForLocator(page.locator('[data-sidebar-right-expand="true"]').first(), {
    description: '右栏的展开按钮',
    timeoutMs: 15_000,
  })
  await page.locator('[data-sidebar-right-expand="true"]').first().click({ force: true })
  await waitFor({
    description: '右栏绑定到 leader 会话',
    check: async () => {
      const rightbar = page.locator('[data-sidebar-right-session]').first()
      return (await rightbar.getAttribute('data-sidebar-right-session').catch(() => null)) === sessionId
    },
    timeoutMs: 15_000,
  })
  const guideEntry = page.locator(
    '.dsh-leader-agent-guide-entry[data-sidebar-right-guide-entry="dsh-leader-agent-board"]',
  )
  await waitForLocator(guideEntry, { description: '右栏 guide 页的看板入口', timeoutMs: 15_000 })
  await guideEntry.click()
}

/** 等待卡片详情打开，返回详情定位器。 */
async function waitDetail(page) {
  const detail = page.locator(DETAIL)
  await waitForLocator(detail, { description: '卡片详情打开', timeoutMs: 10_000 })
  return detail
}

/** 等待确认框出现，返回标题与说明文本。 */
async function waitDialog(page) {
  const title = page.locator(DIALOG_TITLE)
  await waitForLocator(title, { description: '合并或清理的确认框打开', timeoutMs: 10_000 })
  return { title: await title.textContent(), description: await page.locator(DIALOG_DESCRIPTION).textContent() }
}

test('批准合并：取消无副作用，批准只落决定，当前 leader 收到通知并真实回填完成', { timeout: scenarioTimeout() }, async (t) => {
  const id = 'e2e-card-merge'
  const title = '合并发布分支'
  const marker = 'MOCK-CARD-MERGE-APPROVE'
  const s = await setup(t, {
    id, title, marker,
    scripts: {
      [marker]: [
        { tool: { name: 'update_card_action', input: { id, action: 'merge', transition: 'request', summary: '将发布分支合并到 main。' } } },
        { text: '合并申请已提交，等待你批准。' },
        { delayMs: 6000, tool: { name: 'update_card_action', input: { id, action: 'merge', transition: 'complete', summary: '已合并到 main，相关单测通过。' } } },
        { text: '合并已完成并回填。' },
      ],
    },
  })
  const { page, mock, home, session } = s
  await waitForLocator(page.getByText('合并申请已提交，等待你批准。').first(), { description: 'leader 申请后回复用户' })
  await waitFor({
    description: '卡片库落盘合并申请',
    check: () => storedCard(home, id).merge?.status === 'requested',
  })
  assert.equal(storedCard(home, id).merge.summary, '将发布分支合并到 main。')

  await openBoard(page, session.id)
  const target = page.locator(CARD).filter({ hasText: title }).first()
  await waitForLocator(target, { description: '待决定的卡片出现在看板里' })
  const mark = target.locator('[data-card-action-mark="merge"][data-card-action-mark-status="requested"]')
  await waitForLocator(mark, { description: '卡面出现合并待确认标记' })
  assert.equal(await mark.textContent(), '合并待确认')
  assert.equal(await mark.evaluate((node) => node.tagName), 'SPAN')
  const idleCleanup = target.locator('[data-card-action-mark="cleanup"]')
  assert.equal(await idleCleanup.getAttribute('data-card-action-mark-status'), 'none', '未申请的清理仍常显')
  assert.equal(await idleCleanup.textContent(), '清理')
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-requested.png'), animations: 'disabled' })

  await target.click()
  let detail = await waitDetail(page)
  const mergeRow = detail.locator('[data-card-action="merge"]')
  const cleanupRow = detail.locator('[data-card-action="cleanup"]')
  assert.equal(await mergeRow.getAttribute('data-card-action-status'), 'requested')
  assert.match(await mergeRow.textContent(), /等待你确认/)
  assert.match(await mergeRow.textContent(), /将发布分支合并到 main。/)
  assert.equal(await cleanupRow.getAttribute('data-card-action-status'), 'none')
  assert.equal(await mergeRow.locator('[data-card-action-decision="approve"]').textContent(), '批准合并')
  assert.equal(await mergeRow.locator('[data-card-action-decision="reject"]').textContent(), '拒绝合并')

  await mergeRow.locator('[data-card-action-decision="approve"]').click()
  let dialog = await waitDialog(page)
  assert.equal(dialog.title, '批准合并')
  assert.match(dialog.description, /发布分支合并|合并发布分支/)
  assert.match(dialog.description, /实际合并完成后/)
  assert.equal(await page.locator(DETAIL).count(), 0, '确认框打开时详情应收起')
  assert.equal(storedCard(home, id).merge.status, 'requested', '仅打开确认框不应落盘决定')
  await page.locator(DIALOG_FOOTER).getByRole('button', { name: '取消', exact: true }).click()
  detail = await waitDetail(page)
  assert.equal(await detail.locator('[data-card-action="merge"]').getAttribute('data-card-action-status'), 'requested')
  assert.equal(await detail.locator('[data-card-action-decision="approve"]').count(), 1, '取消后仍可再次批准')
  assert.equal(storedCard(home, id).merge.status, 'requested', '取消不应改变落盘状态')

  await detail.locator('[data-card-action-decision="approve"]').click()
  dialog = await waitDialog(page)
  assert.equal(dialog.title, '批准合并')
  await page.locator(DIALOG_FOOTER).getByRole('button', { name: '批准合并', exact: true }).click()
  detail = await waitDetail(page)
  const approvedRow = detail.locator('[data-card-action="merge"]')
  await waitFor({
    description: '详情显示已批准等待执行',
    check: async () => (await approvedRow.getAttribute('data-card-action-status')) === 'approved',
    timeoutMs: 5_000,
  })
  assert.equal(storedCard(home, id).merge.status, 'approved')
  assert.equal(await target.locator('[data-card-action-mark="merge"][data-card-action-mark-status="requested"]').count(), 0, '批准后待确认标记消失')
  assert.equal(await target.locator('[data-card-action-mark="merge"][data-card-action-mark-status="completed"]').count(), 0, '批准后尚未回填时不能显示已完成')
  const approvedMark = target.locator('[data-card-action-mark="merge"][data-card-action-mark-status="approved"]')
  await waitForLocator(approvedMark, { description: '卡面显示合并已批准等待执行' })
  assert.equal(await approvedMark.textContent(), '合并 · 已批准，等待执行')
  assert.equal(await target.locator('[data-card-action-mark="cleanup"]').getAttribute('data-card-action-mark-status'), 'none')
  assert.match(await approvedRow.textContent(), /已批准，等待执行/)
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-approved.png'), animations: 'disabled' })

  await waitFor({
    description: '当前 leader 收到批准通知并调用工具回填 completed',
    check: () => storedCard(home, id).merge?.status === 'completed',
    timeoutMs: 25_000,
  })
  const completedMark = target.locator('[data-card-action-mark="merge"][data-card-action-mark-status="completed"]')
  await waitForLocator(completedMark, { description: '卡面出现已合并标记', timeoutMs: 15_000 })
  assert.equal(await completedMark.textContent(), '已合并')
  assert.equal(await target.locator('[data-card-action-mark="merge"]').count(), 1, '完成状态替代等待与批准，不叠加历史标记')
  assert.equal(await target.locator('[data-card-action-mark="cleanup"]').getAttribute('data-card-action-mark-status'), 'none')
  await waitFor({
    description: '详情显示真实回填的合并完成状态',
    check: async () => (await approvedRow.getAttribute('data-card-action-status')) === 'completed',
    timeoutMs: 15_000,
  })
  const completedText = await approvedRow.textContent()
  assert.match(completedText, /已合并/)
  assert.match(completedText, /已合并到 main，相关单测通过。/)
  const record = storedCard(home, id).merge
  assert.equal(record.summary, '已合并到 main，相关单测通过。')
  assert.equal(typeof record.resolvedAt, 'number')
  assert.equal(storedCard(home, id).cleanup, undefined)
  await waitForLocator(page.getByText('合并已完成并回填。').first(), { description: 'leader 回填后向用户报告完成' })
  const scenarioRequests = mock.requests.filter((request) => request.kind === 'scenario')
  assert.equal(scenarioRequests.length, 4, '两轮申请请求加批准通知后的工具与收尾请求')
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-completed.png'), animations: 'disabled' })
  assert.deepEqual(s.problems, [], '页内不应有未处理的异常或 console 错误')
})

test('拒绝清理：卡面转为已拒绝且未申请的合并仍显示，当前 leader 收到拒绝且不执行、不回填完成', { timeout: scenarioTimeout() }, async (t) => {
  const id = 'e2e-card-cleanup'
  const title = '清理临时构建目录'
  const marker = 'MOCK-CARD-CLEANUP-REJECT'
  const s = await setup(t, {
    id, title, marker,
    scripts: {
      [marker]: [
        { tool: { name: 'update_card_action', input: { id, action: 'cleanup', transition: 'request', summary: '清理临时构建目录 tmp/build。' } } },
        { text: '清理申请已提交，等待你批准。' },
        { text: '收到拒绝，不执行清理。' },
      ],
    },
  })
  const { page, mock, home, session } = s
  await waitForLocator(page.getByText('清理申请已提交，等待你批准。').first(), { description: 'leader 申请清理后回复用户' })
  await waitFor({
    description: '卡片库落盘清理申请',
    check: () => storedCard(home, id).cleanup?.status === 'requested',
  })

  await openBoard(page, session.id)
  const target = page.locator(CARD).filter({ hasText: title }).first()
  await waitForLocator(target, { description: '待拒绝清理的卡片出现在看板里' })
  const requestedMark = target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="requested"]')
  await waitForLocator(requestedMark, { description: '卡面出现清理待确认标记' })
  assert.equal(await requestedMark.textContent(), '清理待确认')
  const idleMerge = target.locator('[data-card-action-mark="merge"]')
  assert.equal(await idleMerge.getAttribute('data-card-action-mark-status'), 'none')
  assert.equal(await idleMerge.textContent(), '合并')
  await target.click()
  const detail = await waitDetail(page)
  const cleanupRow = detail.locator('[data-card-action="cleanup"]')
  assert.equal(await cleanupRow.getAttribute('data-card-action-status'), 'requested')
  assert.match(await cleanupRow.textContent(), /清理临时构建目录 tmp\/build。/)
  assert.equal(await detail.locator('[data-card-action="merge"]').getAttribute('data-card-action-status'), 'none')

  await cleanupRow.locator('[data-card-action-decision="reject"]').click()
  const dialog = await waitDialog(page)
  assert.equal(dialog.title, '拒绝清理')
  assert.match(dialog.description, /不会执行清理/)
  await page.locator(DIALOG_FOOTER).getByRole('button', { name: '拒绝清理', exact: true }).click()
  await waitDetail(page)
  await waitFor({
    description: '详情显示用户已拒绝清理',
    check: async () => (await detail.locator('[data-card-action="cleanup"]').getAttribute('data-card-action-status')) === 'rejected',
    timeoutMs: 10_000,
  })
  assert.match(await cleanupRow.textContent(), /已拒绝/)
  assert.equal(storedCard(home, id).cleanup.status, 'rejected')
  assert.equal(storedCard(home, id).cleanup.resolvedAt, undefined)
  assert.equal(await target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="requested"]').count(), 0, '拒绝后卡面不再显示待确认')
  assert.equal(await target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="completed"]').count(), 0, '拒绝后卡面不能显示已完成')
  const rejectedMark = target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="rejected"]')
  await waitForLocator(rejectedMark, { description: '卡面显示清理已拒绝' })
  assert.equal(await rejectedMark.textContent(), '清理 · 已拒绝')
  assert.equal(await idleMerge.getAttribute('data-card-action-mark-status'), 'none', '拒绝清理后未申请的合并入口仍在')
  assert.equal(await idleMerge.textContent(), '合并')
  assert.equal(await target.locator('[data-card-action-mark]').count(), 2, '活动卡始终各有一个合并与清理状态')

  await waitForLocator(page.getByText('收到拒绝，不执行清理。').first(), {
    description: '当前 leader 收到拒绝通知并回复不执行',
    timeoutMs: 20_000,
  })
  const scenarioRequests = mock.requests.filter((request) => request.kind === 'scenario')
  assert.equal(scenarioRequests.length, 3, '申请的工具轮与文本轮之后，只多出拒绝通知的一轮')
  assert.equal(storedCard(home, id).cleanup.status, 'rejected', 'leader 收到拒绝后不能自行回填完成')
  assert.equal(storedCard(home, id).cleanup.resolvedAt, undefined)
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-rejected.png'), animations: 'disabled' })
  assert.deepEqual(s.problems, [], '页内不应有未处理的异常或 console 错误')
})

test('批准清理：先显示已批准等待执行，当前 leader 回填后才显示已清理与最终摘要', { timeout: scenarioTimeout() }, async (t) => {
  const id = 'e2e-card-cleanup-complete'
  const title = '清理发布产物'
  const marker = 'MOCK-CARD-CLEANUP-APPROVE'
  const s = await setup(t, {
    id, title, marker,
    scripts: {
      [marker]: [
        { tool: { name: 'update_card_action', input: { id, action: 'cleanup', transition: 'request', summary: '清理临时构建目录 tmp/build。' } } },
        { text: '清理申请已提交，等待你批准。' },
        { delayMs: 6000, tool: { name: 'update_card_action', input: { id, action: 'cleanup', transition: 'complete', summary: '已清理 tmp/build，工作区保持干净。' } } },
        { text: '清理已完成并回填。' },
      ],
    },
  })
  const { page, mock, home, session } = s
  await waitForLocator(page.getByText('清理申请已提交，等待你批准。').first(), { description: 'leader 申请清理后回复用户' })
  await waitFor({
    description: '卡片库落盘清理申请',
    check: () => storedCard(home, id).cleanup?.status === 'requested',
  })
  assert.equal(storedCard(home, id).cleanup.summary, '清理临时构建目录 tmp/build。')

  await openBoard(page, session.id)
  const target = page.locator(CARD).filter({ hasText: title }).first()
  await waitForLocator(target, { description: '待决定的清理卡片出现在看板里' })
  const requestedMark = target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="requested"]')
  await waitForLocator(requestedMark, { description: '卡面出现清理待确认标记' })
  assert.equal(await requestedMark.textContent(), '清理待确认')
  const idleMerge = target.locator('[data-card-action-mark="merge"]')
  assert.equal(await idleMerge.getAttribute('data-card-action-mark-status'), 'none')
  assert.equal(await idleMerge.textContent(), '合并')
  await target.click()
  let detail = await waitDetail(page)
  const cleanupRow = detail.locator('[data-card-action="cleanup"]')
  assert.equal(await cleanupRow.getAttribute('data-card-action-status'), 'requested')
  assert.match(await cleanupRow.textContent(), /等待你确认/)
  assert.match(await cleanupRow.textContent(), /清理临时构建目录 tmp\/build。/)
  assert.equal(await detail.locator('[data-card-action="merge"]').getAttribute('data-card-action-status'), 'none')
  assert.equal(await cleanupRow.locator('[data-card-action-decision="approve"]').textContent(), '批准清理')
  assert.equal(await cleanupRow.locator('[data-card-action-decision="reject"]').textContent(), '拒绝清理')

  await cleanupRow.locator('[data-card-action-decision="approve"]').click()
  const dialog = await waitDialog(page)
  assert.equal(dialog.title, '批准清理')
  assert.match(dialog.description, /清理发布产物/)
  assert.match(dialog.description, /实际清理完成后/)
  assert.match(dialog.description, /已清理/)
  assert.equal(await page.locator(DETAIL).count(), 0, '确认框打开时详情应收起')
  assert.equal(storedCard(home, id).cleanup.status, 'requested', '仅打开确认框不应落盘决定')
  await page.locator(DIALOG_FOOTER).getByRole('button', { name: '批准清理', exact: true }).click()
  detail = await waitDetail(page)
  const approvedRow = detail.locator('[data-card-action="cleanup"]')
  await waitFor({
    description: '详情显示清理已批准等待执行',
    check: async () => (await approvedRow.getAttribute('data-card-action-status')) === 'approved',
    timeoutMs: 5_000,
  })
  assert.equal(storedCard(home, id).cleanup.status, 'approved')
  assert.match(await approvedRow.textContent(), /已批准，等待执行/)
  assert.equal(await target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="requested"]').count(), 0, '批准后清理待确认标记消失')
  assert.equal(await target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="completed"]').count(), 0, '批准后尚未回填时不能显示已清理')
  const approvedMark = target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="approved"]')
  await waitForLocator(approvedMark, { description: '卡面显示清理已批准等待执行' })
  assert.equal(await approvedMark.textContent(), '清理 · 已批准，等待执行')
  assert.equal(await idleMerge.getAttribute('data-card-action-mark-status'), 'none', '批准清理不影响未申请的合并入口')
  assert.equal(await idleMerge.textContent(), '合并')
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-cleanup-approved.png'), animations: 'disabled' })

  await waitFor({
    description: '当前 leader 收到清理批准通知并调用工具回填 completed',
    check: () => storedCard(home, id).cleanup?.status === 'completed',
    timeoutMs: 25_000,
  })
  const completedMark = target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="completed"]')
  await waitForLocator(completedMark, { description: '卡面出现已清理标记', timeoutMs: 15_000 })
  assert.equal(await completedMark.textContent(), '已清理')
  assert.equal(await target.locator('[data-card-action-mark="cleanup"][data-card-action-mark-status="requested"]').count(), 0)
  assert.equal(await target.locator('[data-card-action-mark="cleanup"]').count(), 1, '完成状态替代等待与批准，不叠加历史标记')
  assert.equal(await idleMerge.getAttribute('data-card-action-mark-status'), 'none')
  await waitFor({
    description: '详情显示真实回填的清理完成状态',
    check: async () => (await approvedRow.getAttribute('data-card-action-status')) === 'completed',
    timeoutMs: 15_000,
  })
  const completedText = await approvedRow.textContent()
  assert.match(completedText, /已清理/)
  assert.match(completedText, /已清理 tmp\/build，工作区保持干净。/)
  const record = storedCard(home, id).cleanup
  assert.equal(record.summary, '已清理 tmp/build，工作区保持干净。')
  assert.equal(typeof record.resolvedAt, 'number')
  assert.equal(storedCard(home, id).merge, undefined)
  await waitForLocator(page.getByText('清理已完成并回填。').first(), { description: 'leader 回填后向用户报告清理完成' })
  const scenarioRequests = mock.requests.filter((request) => request.kind === 'scenario')
  assert.equal(scenarioRequests.length, 4, '两轮申请请求加批准通知后的工具与收尾请求')
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-cleanup-completed.png'), animations: 'disabled' })
  assert.deepEqual(s.problems, [], '页内不应有未处理的异常或 console 错误')
})

test('活动卡只派工开发且未申请动作：底部常显可点击的开发、未派工审核占位、合并与清理', { timeout: scenarioTimeout() }, async (t) => {
  const id = 'e2e-card-slot-strip'
  const title = '核查 AutoCAD 权限设置功能'
  const marker = 'MOCK-CARD-SLOT-STRIP'
  const s = await setup(t, {
    id, title, marker,
    slots: ({ id: sessionId }) => ({ dev: { sessionId } }),
    scripts: { [marker]: [{ text: '卡面入口检查完成。' }] },
  })
  const { page, mock, home, session } = s
  await waitForLocator(page.getByText('卡面入口检查完成。').first(), { description: 'leader 完成卡面入口检查并回复用户' })
  await openBoard(page, session.id)
  const target = page.locator(CARD).filter({ hasText: title }).first()
  await waitForLocator(target, { description: '只绑定开发的进行中卡片出现在看板里' })

  const footer = target.locator('.dsh-leader-agent-board-card-slots')
  await waitForLocator(footer, { description: '活动卡底部槽位与动作状态行' })
  const dev = footer.locator('.dsh-leader-agent-board-slot').filter({ hasText: '开发' })
  await waitForLocator(dev, { description: '卡片底部显示已绑定的可点击开发槽位' })
  assert.equal(await dev.evaluate((node) => node.tagName), 'BUTTON')
  assert.equal(await dev.textContent(), '开发')

  const review = footer.locator('[data-board-slot-unassigned="review"]')
  await waitForLocator(review, { description: '未声明的审核以只读占位补在底部' })
  assert.equal(await footer.locator(':scope > [data-board-slot-unassigned="review"]').count(), 1)
  assert.equal(await review.evaluate((node) => node.tagName), 'SPAN')
  assert.equal(await review.getAttribute('role'), null)
  assert.equal(await review.textContent(), '审核')
  assert.equal(await review.getAttribute('title'), '审核：未派工')
  assert.equal(await review.locator('button').count(), 0, '未绑定的审核占位不可点击')

  const marks = footer.locator(':scope > .dsh-leader-agent-board-card-action-marks')
  await waitForLocator(marks, { description: '合并与清理状态与槽位同处底部动作行' })
  assert.equal(await footer.locator(':scope > .dsh-leader-agent-board-card-action-marks').count(), 1)
  assert.equal(await marks.locator('[data-card-action-mark]').count(), 2)
  const merge = marks.locator('[data-card-action-mark="merge"]')
  await waitForLocator(merge, { description: '未申请的合并入口仍显示' })
  assert.equal(await merge.getAttribute('data-card-action-mark-status'), 'none')
  assert.equal(await merge.textContent(), '合并')
  assert.equal(await merge.evaluate((node) => node.tagName), 'SPAN')
  const cleanup = marks.locator('[data-card-action-mark="cleanup"]')
  await waitForLocator(cleanup, { description: '未申请的清理入口仍显示' })
  assert.equal(await cleanup.getAttribute('data-card-action-mark-status'), 'none')
  assert.equal(await cleanup.textContent(), '清理')
  assert.equal(await cleanup.evaluate((node) => node.tagName), 'SPAN')
  assert.equal(await marks.locator('[data-card-action-mark]:not([data-card-action-mark-status="none"])').count(), 0)
  assert.equal(storedCard(home, id).merge, undefined, '卡面渲染不写回申请或决定')
  assert.equal(storedCard(home, id).cleanup, undefined)
  assert.equal(mock.requests.filter((request) => request.kind === 'scenario').length, 1, '仅用于确认卡面入口的场景没有触发额外动作请求')
  await page.screenshot({ path: join(WORKTREE, '.dev', 'e2e-artifacts', 'card-actions-unrequested.png'), animations: 'disabled' })
  assert.deepEqual(s.problems, [], '页内不应有未处理的异常或 console 错误')
})
