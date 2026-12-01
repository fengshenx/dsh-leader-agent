/**
 * 项目图标自定义：入口、浮层交互与落盘。
 *
 * 断言覆盖三条路径：emoji → 内置字形 → 恢复默认。每一步读项目行首的实际结构
 * （emoji 文本 / 内置字形的 path 数）与 `projects.json` 的 `icon` 字段；改完内置
 * 字形后刷新页面，证明图标来自宿主返回的项目记录，不是浏览器里的临时状态。
 *
 * 夹具与 project-workspace 同款：项目注册表只在宿主启动时读回内存，所以先起
 * 一轮拿宿主建出的会话，停机写 `projects.json`，再起第二轮。
 */

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { readSessionLogs } from './session-logs.mjs'
import { WORKTREE, startInstanceIn } from './instance.mjs'
import { startMockProvider } from './mock-llm.mjs'
import { scenarioTimeout, stopScenario, waitFor, waitForLocator, watchProblems } from './harness.mjs'

const PROJECT_ID = 'e2e-project-icon'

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
      name: 'icon',
      directory: session.cwd,
      leaderSessionId: session.id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }],
  }, null, 2)}\n`)
}

/**
 * 读项目记录里的 icon 字段。
 * @param {string} home - 实例数据根
 * @returns {unknown} 记录里的 icon；字段不存在时 undefined
 */
function storedIcon(home) {
  const store = JSON.parse(readFileSync(join(home, 'dsh-leader-agent', 'projects.json'), 'utf8'))
  return store.projects.find((project) => project.id === PROJECT_ID)?.icon
}

/**
 * 打开某行的「更多」菜单并点「更改图标」。
 * @param {import('playwright').Page} page - 页面
 * @param {import('playwright').Locator} row - 项目行
 * @returns {Promise<void>} 完成
 */
async function openIconPicker(page, row) {
  await row.hover()
  await row.locator('button[title="更多"]').click()
  await page.locator('.dsh-leader-agent-project-menu-item').filter({ hasText: '更改图标' }).click()
  await waitForLocator(page.locator('.dsh-leader-agent-icon-picker'), {
    description: '图标选择浮层打开',
    timeoutMs: 10_000,
  })
}

test('项目图标可改成 emoji、内置字形，并可恢复默认', { timeout: scenarioTimeout() }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-leader-agent-e2e-icon-'))
  const mock = await startMockProvider({})
  const problems = []
  let browser = null
  let instance = null

  t.after(() => stopScenario({ browser, instance, mock, root }))

  // 第一段：让宿主建出它的空会话，拿到 id 与 cwd。
  const first = await startInstanceIn({ root, baseUrl: mock.url })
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

  // 第二段：同一个数据根，项目注册表在启动时读回内存。
  const second = await startInstanceIn({ root, baseUrl: mock.url })
  instance = second
  // 关掉动画：截图要拍到浮层稳定态，而不是入场动画的第一帧。
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  watchProblems(page, problems)
  await page.goto(second.url, { waitUntil: 'domcontentloaded' })

  let row = page.locator('.dsh-leader-agent-project-row').first()
  await waitForLocator(row, { description: '项目行出现在左栏', timeoutMs: 20_000 })
  assert.equal(
    await row.locator('.dsh-leader-agent-project-lead-folder svg path').count(),
    4,
    '前置：默认图标是应用格子（4 条 path）',
  )

  // 第一步：改成 emoji。行首换成文本节点，落盘记录写 emoji。
  await openIconPicker(page, row)
  const artifacts = join(WORKTREE, '.dev', 'e2e-artifacts', `project-icon-${process.pid}`)
  mkdirSync(artifacts, { recursive: true })
  await page.screenshot({ path: join(artifacts, 'picker-icons.png') })
  console.log(`[e2e] 图标浮层截图 ${join(artifacts, 'picker-icons.png')}`)
  // 非法输入不能落盘：切到 Emoji 页输入一段文字，保存按钮应禁用，记录保持原样。
  const picker = page.locator('.dsh-leader-agent-icon-picker')
  const iconPickerBox = await picker.boundingBox()
  const iconTiles = page.locator('.dsh-leader-agent-icon-picker-tile')
  const iconFirst = await iconTiles.nth(0).boundingBox()
  const iconTwelfth = await iconTiles.nth(11).boundingBox()
  await page.locator('[data-icon-tab="emoji"]').click()
  const emojiTiles = page.locator('.dsh-leader-agent-icon-picker-emoji')
  assert.equal(await emojiTiles.count(), 60, 'Emoji 快捷项应为 12 列 5 行')
  const emojiFirst = await emojiTiles.nth(0).boundingBox()
  const emojiTwelfth = await emojiTiles.nth(11).boundingBox()
  const emojiThirteenth = await emojiTiles.nth(12).boundingBox()
  assert.ok(Math.abs(emojiFirst.y - emojiTwelfth.y) < 0.5, 'Emoji 前 12 个应在同一行')
  assert.ok(emojiThirteenth.y > emojiFirst.y, 'Emoji 第 13 个应换到下一行')
  assert.ok(Math.abs(iconFirst.x - emojiFirst.x) < 0.5, 'Emoji 首列应与图标库左边缘对齐')
  assert.ok(
    Math.abs((iconTwelfth.x + iconTwelfth.width) - (emojiTwelfth.x + emojiTwelfth.width)) < 0.5,
    'Emoji 第 12 列应与图标库右边缘对齐',
  )
  const emojiPickerBox = await picker.boundingBox()
  assert.ok(Math.abs(iconPickerBox.height - emojiPickerBox.height) < 0.5, '切换图标 / Emoji 后浮层高度应不变')
  const emojiInput = page.locator('.dsh-leader-agent-icon-picker-input')
  assert.equal(await emojiInput.inputValue(), '', 'Emoji 输入框初始为空')
  await emojiInput.fill('AB')
  const pickerError = page.locator('.dsh-leader-agent-icon-picker-error')
  await waitForLocator(pickerError, { description: '非法 emoji 的就地提示', timeoutMs: 10_000 })
  assert.match(await pickerError.textContent(), /一个 emoji/)
  assert.equal(await page.locator('.dsh-leader-agent-icon-picker-save').isDisabled(), true, '非法输入时保存按钮应禁用')
  assert.equal(storedIcon(second.home), undefined, '非法输入不应写盘')
  await page.locator('.dsh-leader-agent-icon-picker-emoji[data-icon-emoji="🚀"]').click()
  assert.equal(await emojiInput.inputValue(), '', '选择快捷 emoji 不应回填输入框')
  assert.equal(await pickerError.count(), 0, '重新选择后错误提示应消失')
  await page.screenshot({ path: join(artifacts, 'picker-emoji.png') })
  console.log(`[e2e] 图标浮层 emoji 截图 ${join(artifacts, 'picker-emoji.png')}`)
  await page.locator('.dsh-leader-agent-icon-picker-save').click()
  await waitForLocator(page.locator('.dsh-leader-agent-icon-picker'), {
    description: '保存后图标浮层关闭',
    state: 'detached',
    timeoutMs: 10_000,
  })
  await waitForLocator(row.locator('.dsh-leader-agent-project-emoji'), {
    description: '项目行首换成 emoji',
    timeoutMs: 10_000,
  })
  assert.equal(await row.locator('.dsh-leader-agent-project-emoji').textContent(), '🚀')
  assert.equal(
    await row.locator('.dsh-leader-agent-project-lead-folder svg').count(),
    0,
    'emoji 图标不应同时留着内置字形',
  )
  await waitFor({
    description: 'emoji 落盘到项目记录',
    check: () => {
      const icon = storedIcon(second.home)
      return icon?.kind === 'emoji' && icon.value === '🚀'
    },
  })
  await page.screenshot({ path: join(artifacts, 'row-emoji.png') })
  console.log(`[e2e] 项目行 emoji 截图 ${join(artifacts, 'row-emoji.png')}`)

  // 第二步：改成内置字形（数据库图标是 5 条 path，能与默认的 4 条区分开）。
  // 当前记录是 emoji，浮层默认停在 Emoji 页；先切回图标库。
  await openIconPicker(page, row)
  assert.equal(
    await page.locator('.dsh-leader-agent-icon-picker-input').inputValue(),
    '',
    '重新打开时也不把当前 emoji 回填到输入框',
  )
  await page.locator('[data-icon-tab="icon"]').click()
  await page.locator('.dsh-leader-agent-icon-picker-tile[data-icon-glyph="database-outline"]').click()
  await page.locator('.dsh-leader-agent-icon-picker-save').click()
  await waitForLocator(page.locator('.dsh-leader-agent-icon-picker'), {
    description: '保存内置字形后浮层关闭',
    state: 'detached',
    timeoutMs: 10_000,
  })
  await waitForLocator(row.locator('.dsh-leader-agent-project-lead-folder svg'), {
    description: '项目行首换回内置字形',
    timeoutMs: 10_000,
  })
  assert.equal(
    await row.locator('.dsh-leader-agent-project-lead-folder svg path').count(),
    5,
    '数据库字形应有 5 条 path',
  )
  assert.equal(await row.locator('.dsh-leader-agent-project-emoji').count(), 0)
  await waitFor({
    description: '内置字形落盘到项目记录',
    check: () => {
      const icon = storedIcon(second.home)
      return icon?.kind === 'glyph' && icon.value === 'database-outline'
    },
  })

  // 刷新页面：图标来自宿主返回的项目记录，而不是上一次渲染留下的本地状态。
  await page.reload({ waitUntil: 'domcontentloaded' })
  row = page.locator('.dsh-leader-agent-project-row').first()
  await waitForLocator(row, { description: '刷新后项目行重新出现', timeoutMs: 20_000 })
  await waitForLocator(row.locator('.dsh-leader-agent-project-lead-folder svg'), {
    description: '刷新后行首仍是内置字形',
    timeoutMs: 10_000,
  })
  assert.equal(
    await row.locator('.dsh-leader-agent-project-lead-folder svg path').count(),
    5,
    '刷新后仍应显示落盘的内置字形',
  )

  // 第三步：恢复默认。记录里不留 icon 字段，行首回到应用格子。
  await openIconPicker(page, row)
  await page.locator('.dsh-leader-agent-icon-picker-tile[data-icon-glyph="apps-add-outline"]').click()
  await page.locator('.dsh-leader-agent-icon-picker-save').click()
  await waitForLocator(page.locator('.dsh-leader-agent-icon-picker'), {
    description: '恢复默认后浮层关闭',
    state: 'detached',
    timeoutMs: 10_000,
  })
  await waitFor({
    description: '恢复默认后记录里不再有 icon 字段',
    check: () => storedIcon(second.home) === undefined,
  })
  assert.equal(
    await row.locator('.dsh-leader-agent-project-lead-folder svg path').count(),
    4,
    '恢复默认后行首回到应用格子（4 条 path）',
  )
  assert.deepEqual(problems, [], '页内不应有未处理的异常或 console 错误')
})
