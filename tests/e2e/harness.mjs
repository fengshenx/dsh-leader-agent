/**
 * e2e 场景的组合夹具：mock provider + 隔离实例 + chromium。
 *
 * 三条硬约束（都来自宿主 web 车道的实测结论，删掉任何一条都会让套件认证坏 wire）：
 * - **pageerror / console.error 即失败**：页内异常被重连与历史重同步自愈时，
 *   场景会绿着通过，实际断了一条通路。宿主自己记成 error 的预期取消按文案放行，
 *   见 {@link EXPECTED_SESSION_RELEASE}。
 * - **按状态同步，不用 sleep**：等就绪、等落盘文件、等某个具体状态；不用「连续
 *   多少毫秒没变化」这类墙钟窗口。
 * - **不设整场景重试**：失败就是失败，重跑场景只会把竞态藏起来；只有交互本身
 *   允许「点到目标状态」（如 {@link openProject}），重试的每一步都必须先确认前置状态。
 *
 * @module dsh-leader-agent/tests/e2e/harness
 */

import { mkdirSync, rmSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { WORKTREE, startInstance } from './instance.mjs'
import { startMockProvider } from './mock-llm.mjs'

/** 失败读数的上限：页面主线程卡死时，读数不能把 20 秒的失败放大成 `node:test` 的 180 秒。 */
const READ_BUDGET_MS = 2_000

/** 关闭浏览器的上限：正常关闭不到 1 秒，等满说明浏览器进程没干净退出。 */
const CLOSE_BUDGET_MS = 10_000

/**
 * 宿主自己记成 `console.error` 的预期取消。
 *
 * `ui-sidebar-right/src/client/session-view.ts` 在构造时订阅 `reference.ready`，失败就打
 * `Sidebar Session opening failed:`；而 `release()` 必然让 readiness 以 `is released` reject。
 * 视图在 ready 之前被销毁（快速切换会话）因此必然打出这条——它是取消，不是故障。
 * 宿主自己的 e2e 也只把特定文案的 warning 与 pageerror 当失败，没有把任意 console.error 当失败。
 *
 * 形状对齐宿主的模板 `Session reference "${id}" is released`（`packages/api/session-controller/src/client/sessions/service.ts:201`、`:223`）：
 * 前缀锚定、引用 id 只认 `[^"]*`、结尾只认换行或文末。写成 `.*is released` 会把
 * 聚合错误、`buffer is released`、`retry after timeout, session is released` 一起放行。
 * 尾部不加 `$`：真实 text 首行之后跟着栈，锚到文末会让带栈的那条失配。
 * 宿主改措辞时这里会失配、e2e 偶发红回来——先看这条，不要为了变绿把整条放宽。
 */
const EXPECTED_SESSION_RELEASE = /^Sidebar Session opening failed: (?:Error: )?Session reference "[^"]*" is released(?:\n|$)/

/**
 * 把未捕获异常落成带栈的失败读数。
 *
 * 只记 message 时，`sessions.retain: unknown session` 这类错误看不到调用方，无法判断
 * 是插件同步调用、标签卸载后的迟到调用，还是宿主内部释放竞态。name 也带上：
 * Playwright 的 pageerror 不保证 message 自带类型名。
 *
 * @param {Error} error - 页面未捕获异常
 * @returns {string} 失败读数
 */
export function formatPageError(error) {
  const name = typeof error?.name === 'string' && error.name !== '' ? error.name : 'Error'
  const message = typeof error?.message === 'string' ? error.message : String(error)
  const stack = typeof error?.stack === 'string' && error.stack !== '' ? error.stack : '(no stack)'
  return `pageerror: ${message}\nname: ${name}\nstack: ${stack}`
}

/**
 * 收集页内不该出现的异常：未捕获异常与 console.error。
 *
 * 已知的预期取消按文案放行（见 {@link EXPECTED_SESSION_RELEASE}），其余一律失败——
 * 放大到「所有 console.error 都放行」会漏掉插件自己的错误。
 *
 * 场景可以传 `expectedConsoleErrors` 放行自己制造的已知错误；只放行这些精确
 * 模式，其它 console.error 仍判失败。页面异常（pageerror）永远不放行。
 *
 * @param {import('playwright').Page} page - 页面
 * @param {string[]} [problems] - 归集的数组，默认新建
 * @param {{ expectedConsoleErrors?: RegExp[] }} [options] - 场景自己制造的已知 console.error
 * @returns {string[]} 随页面生命周期增长的异常列表，场景末尾断言为空
 */
export function watchProblems(page, problems = [], { expectedConsoleErrors = [] } = {}) {
  page.on('pageerror', (error) => problems.push(formatPageError(error)))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (EXPECTED_SESSION_RELEASE.test(text)) return
    if (expectedConsoleErrors.some((pattern) => pattern.test(text))) return
    problems.push(`console.error: ${text}`)
  })
  return problems
}

let warnedScale = false
let cachedScale

/** 自动倍率封顶：load 失控时不能让一次失败等上几分钟，失败读数比等待更重要。 */
const AUTO_SCALE_CAP = 4

/**
 * 解析预算倍率：显式覆盖优先，否则 `min(4, max(1, load / cores))`。
 *
 * 纯函数，load / cores / 覆盖值都可注入；单测不依赖真实机器负载。
 * 非法覆盖值按自动倍率处理，由 {@link processBudgetScale} 告警一次。
 *
 * @param {object} [options] - 选项
 * @param {number} [options.load] - 1 分钟 load，默认读取当前值
 * @param {number} [options.cores] - 核数，默认读取当前值
 * @param {string} [options.override] - `E2E_BUDGET_SCALE` 的原始值
 * @returns {number} 倍率
 */
export function resolveBudgetScale({
  load = loadavg()[0],
  cores = cpus().length,
  override = process.env.E2E_BUDGET_SCALE,
} = {}) {
  if (override !== undefined && override !== '') {
    const scale = Number(override)
    if (Number.isFinite(scale) && scale > 0) return scale
  }
  if (!Number.isFinite(load) || !Number.isFinite(cores) || cores <= 0) return 1
  return Math.min(AUTO_SCALE_CAP, Math.max(1, load / cores))
}

/**
 * 本进程的预算倍率：只解析一次，`scenarioTimeout()` 与所有等待共用，
 * 避免场景注册时与运行后取到不同倍率。测试可用 {@link resolveBudgetScale} 注入。
 *
 * @returns {number} 倍率
 */
export function processBudgetScale() {
  if (cachedScale !== undefined) return cachedScale
  const load = loadavg()[0]
  const cores = cpus().length
  cachedScale = resolveBudgetScale({ load, cores })
  const raw = process.env.E2E_BUDGET_SCALE
  const overridden = raw !== undefined && raw !== '' && Number.isFinite(Number(raw)) && Number(raw) > 0
  if (raw !== undefined && raw !== '' && !overridden) {
    if (!warnedScale) {
      warnedScale = true
      console.warn(`[e2e] E2E_BUDGET_SCALE=${raw} 不是正数，按自动倍率处理`)
    }
  } else if (!overridden) {
    console.log(`[e2e] 预算倍率自动 ${cachedScale.toFixed(2)}（load ${load.toFixed(2)} / ${cores} 核，封顶 ${AUTO_SCALE_CAP}）`)
  }
  return cachedScale
}

/**
 * 测试级上限：内部每个等待都乘同一个进程倍率，测试级不乘会让慢机先撞它，
 * 把带读数的「等待失败」换成一句「测试超时」——正是 #104 想避免的形态。
 *
 * @param {number} [baseMs] - 本机满额时的上限，默认 90 秒
 * @param {number} [scale] - 倍率，默认本进程解析值；测试可显式注入
 * @returns {number} 实际使用的上限
 */
export function scenarioTimeout(baseMs = 90_000, scale = processBudgetScale()) {
  return Math.round(baseMs * scale)
}

/**
 * 逐条跑清理并把失败收集成一条 `e2e 清理失败`。
 *
 * 互不短路：前一环挂了，后面的资源仍要收掉。只抛第一条会留下更多残留。
 *
 * @param {Array<[string, () => Promise<unknown>]>} steps - 标签与动作
 * @returns {Promise<void>} 全部步骤跑完
 */
async function runCleanup(steps) {
  const failures = []
  for (const [label, action] of steps) {
    try {
      await action()
    } catch (error) {
      failures.push(`${label}: ${error.message}`)
    }
  }
  if (failures.length > 0) throw new Error(`e2e 清理失败：\n${failures.join('\n')}`)
}

/**
 * 收掉一个场景自己管的三样资源，并删数据根。
 *
 * 场景内中途换一轮用 `instance.stop({ keepRoot: true })`（直接 await、不吞错）；
 * 收尾统一走这里，让清理失败在两条路径上都进「e2e 清理失败」——只在一条链上记、
 * 另一条链上吞，同一条 Fail Loud 就变成看运气落在哪条链上。
 *
 * @param {object} resources - 资源
 * @param {import('playwright').Browser | null} [resources.browser] - 浏览器
 * @param {{ stop: () => Promise<void> } | null} [resources.instance] - 实例
 * @param {{ stop: () => Promise<void> } | null} [resources.mock] - mock provider
 * @param {string | null} [resources.root] - 数据根
 * @returns {Promise<void>} 清理完成
 */
export async function stopScenario({ browser = null, instance = null, mock = null, root = null } = {}) {
  try {
    await runCleanup([
      ['关闭浏览器', () => closeBrowser(browser)],
      ['停止实例', () => instance?.stop()],
      ['停止 mock', () => mock?.stop()],
    ])
  } finally {
    // 实例 stop 失败时它自己照样会删根，这里再兜一层：临时根不能留给下一个用例。
    if (root !== null) rmSync(root, { recursive: true, force: true })
  }
}

/**
 * 给一个读数加时间上限。
 *
 * `page.evaluate` 没有 timeout 参数（Playwright 的签名只有 `exposeFunctions`），页面
 * 主线程卡死时它会一直挂着：失败于是从 20 秒放大到 `node:test` 的 180 秒上限，原始
 * 读数反而一起丢掉。
 *
 * @param {Promise<unknown>} reading - 读数，必须自带 catch（race 落败后仍可能 reject）
 * @param {number} timeoutMs - 上限
 * @param {object} fallback - 超时后返回的退化读数
 * @returns {Promise<unknown>} 读数或退化读数
 */
async function withDeadline(reading, timeoutMs, fallback) {
  let timer
  try {
    return await Promise.race([
      reading,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 关浏览器，最多等 `timeoutMs`。
 *
 * Playwright 的 `close()` 在浏览器进程没干净退出时既不 resolve 也不 reject，
 * `await browser.close().catch(...)` 只处理拒绝——未 settle 的 promise 会让清理阶段
 * 永久挂住。实测症状是全量偶发卡几分钟、测试进程 0% CPU、没有任何报错输出。
 *
 * @param {import('playwright').Browser | null} browser - 浏览器句柄
 * @param {number} [timeoutMs] - 上限，默认 10 秒
 * @returns {Promise<boolean>} 是否在预算内关闭
 */
export async function closeBrowser(browser, timeoutMs = CLOSE_BUDGET_MS) {
  if (browser === null || browser === undefined) return true
  // 拒绝原样传出去：浏览器非正常关闭（页面崩、连接断）正是最需要看见的一类，
  // 吞成成功会让清理链上少一条线索。超时那支另有告警，见下。
  const closed = browser.close().then(() => true)
  let timer
  try {
    const inBudget = await Promise.race([
      closed,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
      }),
    ])
    // 超时不抛：清理阶段抛错会盖住真正的失败原因，但这仍然是需要看见的异常。
    if (!inBudget) console.warn(`[e2e] 关闭浏览器超过 ${timeoutMs}ms，继续清理`)
    return inBudget
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 起一个可直接断言的场景。
 *
 * @param {object} [options] - 选项
 * @param {Record<string, object[]>} [options.scripts] - mock 脚本，见 `mock-script.mjs`
 * @param {string} [options.locale] - 浏览器语言，默认 `zh-CN`（断言中文文案的场景）
 * @param {string} [options.name] - 场景名，截图目录用它；默认 `scenario`
 * @param {Record<string, string>} [options.env] - 额外的实例环境变量
 * @returns {Promise<object>} 场景句柄：页面、实例、mock、问题列表、截图与幂等停止函数
 */
export async function launchE2E({ scripts = {}, locale = 'zh-CN', name = 'scenario', env = {} } = {}) {
  const mock = await startMockProvider({ scripts })
  let instance = null
  let browser = null
  let context = null
  let page = null
  try {
    instance = await startInstance({ baseUrl: mock.url, env })
    browser = await chromium.launch()
    context = await browser.newContext({ locale, viewport: { width: 1440, height: 900 } })
    page = await context.newPage()
  } catch (error) {
    // 起不来时把已拿到的资源收掉，否则端口与临时根会留给下一个用例背锅。
    // 清理自身的错误不能盖住真正的失败原因，这里逐条吞掉。
    await closeBrowser(browser).catch(() => {})
    await instance?.stop().catch(() => {})
    await mock.stop().catch(() => {})
    throw error
  }

  /** 失败时随断言一起打印：只看断言文本会漏掉页内真正的报错。 */
  const problems = watchProblems(page)

  // 截图落在工作树的 .dev/（已 gitignore）：给人看的证据，不入库、不替代断言。
  // 带上 pid：同机并发两次 e2e 时同名场景不互相覆盖，读数才对得上图。
  const artifactsDir = join(WORKTREE, '.dev', 'e2e-artifacts', `${name}-${process.pid}`)

  /**
   * 存一张当前页面截图，路径打到 stdout 供人或 agent 直接打开。
   *
   * @param {string} label - 文件名（不含扩展名），描述这一步要证明什么
   * @returns {Promise<string>} 截图路径
   */
  const screenshot = async (label) => {
    mkdirSync(artifactsDir, { recursive: true })
    const file = join(artifactsDir, `${label}.png`)
    await page.screenshot({ path: file })
    console.log(`[e2e] 截图 ${file}`)
    return file
  }

  let stopped = false
  return {
    page,
    context,
    instance,
    mock,
    problems,
    screenshot,
    /** 打开实例首页；token 在 query 上，宿主换 cookie 后会重定向到干净地址。 */
    async open() {
      await page.goto(instance.url, { waitUntil: 'domcontentloaded' })
      return page
    },
    async stop() {
      if (stopped) return
      stopped = true
      await runCleanup([
        // 关浏览器前先留最后一帧：断言失败时这张图往往就是唯一能看的东西。
        ['保存结尾截图', () => screenshot('final')],
        // 顺序固定：先关浏览器（它连着实例），再停实例，最后停 mock。
        ['关闭浏览器', () => closeBrowser(browser)],
        ['停止实例', () => instance.stop()],
        ['停止 mock', () => mock.stop()],
      ])
    },
  }
}

/**
 * 轮询直到取值为真，超时则带上最后一次的观察结果报错。
 *
 * 不用固定 sleep：机器快慢决定成功与否的断言不是证据。
 *
 * @param {object} options - 选项
 * @param {() => Promise<unknown>} options.check - 每次轮询的取值函数，返回真值即结束
 * @param {string} options.description - 报错时说明在等什么
 * @param {number} [options.timeoutMs] - 预算，默认 15 秒；`E2E_BUDGET_SCALE` 可整体放大
 * @param {number} [options.intervalMs] - 轮询间隔，默认 100 毫秒
 * @returns {Promise<unknown>} 第一次为真的取值
 */
export async function waitFor({ check, description, timeoutMs = 15_000, intervalMs = 100 }) {
  const budgetMs = Math.round(timeoutMs * processBudgetScale())
  const deadline = Date.now() + budgetMs
  let last
  while (Date.now() < deadline) {
    last = await check()
    if (last) return last
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`等待超时（${budgetMs}ms）：${description}；最后一次观察：${JSON.stringify(last)}`)
}

/**
 * 页面读数：区分「数据没到」与「渲染错了」。
 *
 * 只读宿主左栏的通用结构与插件的容器/行，不读文案——读数是失败时的附加证据，
 * 不参与断言。
 *
 * @param {import('playwright').Page} page - 页面
 * @param {object} [options] - 选项
 * @param {number} [options.timeoutMs] - 读数上限，默认 2 秒
 * @returns {Promise<object>} 会话行、工作区行、输入框与插件元素的当前计数
 */
export async function describePage(page, { timeoutMs = READ_BUDGET_MS } = {}) {
  const reading = page
    .evaluate(() => ({
      url: location.href,
      rowKeys: [...document.querySelectorAll('[data-row-key]')].map((node) => node.getAttribute('data-row-key')),
      composer: document.querySelector('div[role="textbox"][contenteditable="true"]') !== null,
      leaderAgent: {
        sections: document.querySelectorAll('.dsh-leader-agent-project-section').length,
        projectRows: document.querySelectorAll('.dsh-leader-agent-project-row').length,
        guideCards: document.querySelectorAll('.dsh-leader-agent-guide-card').length,
        excluded: document.querySelectorAll('.dsh-leader-agent-excluded-session').length,
      },
    }))
    // 页面已经关掉时读不到 DOM：读数只是附加证据，不能盖住真正的失败原因。
    .catch((error) => ({ unavailable: error.message }))
  return withDeadline(reading, timeoutMs, { unavailable: `页面 ${timeoutMs}ms 内无响应` })
}

/**
 * 目标元素的读数：计数之外再补可见性与尺寸。
 *
 * 只数 count 时分不开「不在 DOM」「在 DOM 但 `display:none`」「在 DOM 但零尺寸」——
 * 这三种在 `waitFor({ state: 'visible' })` 里是同一句超时。
 *
 * @param {import('playwright').Locator} locator - 目标元素
 * @param {number} timeoutMs - 读数上限
 * @returns {Promise<object>} 计数、可见性、边界盒与关键计算样式
 */
async function describeTarget(locator, timeoutMs) {
  const reading = (async () => {
    const count = await locator.count()
    if (count === 0) return { count, inDom: false }
    const target = locator.first()
    const [visible, box, style] = await Promise.all([
      target.isVisible(),
      target.boundingBox(),
      target.evaluate((node) => {
        const computed = getComputedStyle(node)
        const rect = node.getBoundingClientRect()
        return {
          checkVisibility: node.checkVisibility({ checkVisibilityCSS: true }),
          display: computed.display,
          visibility: computed.visibility,
          opacity: computed.opacity,
          rect: [Math.round(rect.width), Math.round(rect.height)],
        }
      }),
    ])
    return { count, visible, box, ...style }
  })().catch((error) => ({ error: error.message }))
  return withDeadline(reading, timeoutMs, { error: `目标元素 ${timeoutMs}ms 内无响应` })
}

/**
 * 等元素进入目标状态，失败时把目标与页面读数一起报出来。
 *
 * 预算按「这一步正常情况下要多久」给：实测单个场景 3–8 秒，元素通常 1–2 秒内
 * 到位。写成 60 秒只会让失败多干等一分钟，还把「机器慢」与「等错了元素」混成
 * 同一个症状。
 *
 * @param {import('playwright').Locator} locator - 目标元素
 * @param {object} options - 选项
 * @param {string} options.description - 报错时说明在等什么
 * @param {'attached'|'visible'|'detached'|'hidden'} [options.state] - 等待的状态，默认 `visible`
 * @param {number} [options.timeoutMs] - 预算，默认 15 秒；`E2E_BUDGET_SCALE` 可整体放大
 * @returns {Promise<void>} 元素进入目标状态
 */
export async function waitForLocator(locator, { description, state = 'visible', timeoutMs = 15_000 }) {
  const budgetMs = Math.round(timeoutMs * processBudgetScale())
  try {
    await locator.waitFor({ state, timeout: budgetMs })
  } catch (error) {
    const [target, snapshot] = await Promise.all([
      describeTarget(locator, READ_BUDGET_MS),
      describePage(locator.page()),
    ])
    // 页面/浏览器已关掉与「元素没出现」是两回事：前者要去看清理与崩溃，后者才查选择器。
    const headline =
      error.name === 'TimeoutError' ? `等待超时（${budgetMs}ms）` : `等待失败：${error.message.split('\n')[0]}`
    throw new Error(
      `${headline}：${description}；locator ${locator}；目标读数 ${JSON.stringify(target)}；页面读数 ${JSON.stringify(snapshot)}`,
      { cause: error },
    )
  }
}

/**
 * 打开项目 leader：先等项目行出现且 `data-dead` 为空，再点到 `data-selected` 成立。
 *
 * 只重试 click 会把「行还没就绪」误归因成「重渲染吃掉点击」；这里每一轮都先确认
 * 就绪，未就绪时连点都不点。行在重渲染中被替换时 locator 会重新解析，失败读数
 * 带 `dead` / `selected` / `aria-current`，能分清「没就绪」与「没选中」。
 *
 * @param {import('playwright').Page} page - 页面
 * @param {object} [options] - 选项
 * @param {import('playwright').Locator} [options.row] - 已定位的项目行，默认取左栏第一行
 * @param {string} [options.description] - 报错时说明在等哪个项目
 * @param {number} [options.timeoutMs] - 就绪与选中的总预算，默认 20 秒
 * @returns {Promise<import('playwright').Locator>} 已选中的项目行
 */
export async function openProject(page, { row, description = '项目行', timeoutMs = 20_000 } = {}) {
  const projectRow = row ?? page.locator('.dsh-leader-agent-project-row').first()
  await waitForLocator(projectRow, { description: `${description}出现在左栏`, timeoutMs })
  const readState = () => projectRow.evaluate((node) => ({
    dead: node.getAttribute('data-dead'),
    selected: node.getAttribute('data-selected'),
    current: node.getAttribute('aria-current'),
  })).catch((error) => ({ error: error.message }))
  try {
    await waitFor({
      description: `${description}就绪并进入选中态`,
      check: async () => {
        const state = await readState()
        if (state.error !== undefined) return false
        if (state.selected === 'true') return true
        // 未就绪时点只会弹「leader 已被删除」，等下一轮；不要用「重试 click」代替就绪判断。
        if (state.dead !== null) return false
        await projectRow.click({ timeout: 1000 }).catch(() => {})
        return false
      },
      timeoutMs,
    })
  } catch (error) {
    const state = await readState()
    throw new Error(`${error.message}；项目行读数 ${JSON.stringify(state)}`, { cause: error })
  }
  return projectRow
}
