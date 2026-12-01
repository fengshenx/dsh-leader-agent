import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  basenameOf,
  buildProjectMenuItems,
  classifyDeletionResult,
  collectExcludedSessionIds,
  createInFlightGuard,
  createWriteQueue,
  currentSessionIdOf,
  defaultProjectName,
  describeDeletionNotice,
  describeProjectRemoval,
  isLeaderCurrent,
  isLeaderRunning,
  isProjectCurrent,
  isProjectOpenable,
  moveProjectBefore,
  openLeaderSession,
  planProjectRename,
  projectDropAnchor,
  projectDropPlan,
  projectSectionLayout,
  sameProjectList,
  selectProjectSessionRows,
  showsProjectActivity,
  isArchiveActiveRefusal,
  validateProjectName,
} from '../src/client/project-panel-logic.js'
import { translator } from './helpers/locale.js'

const t = translator('zh')

// 会话行的选中态没有渲染测试可跑：仓里不引 jsdom，React 组件不硬测。断言只能落在
// 源码接线与元素属性上——这一层断了，界面上的表现就是「点开 worker 却没有任何标记」。
const sectionPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client/project-section.js')
const panelPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client/project-panel.js')
const iconsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client/icons.js')
const tabsPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'src/client/session-tabs.js')

/**
 * 切出 SessionRow 的函数体：项目行也写着同名的 `data-selected` 属性，全局匹配
 * 证明不了会话行自己接了选中态。
 *
 * @param {string} source - project-section.js 全文
 * @returns {string} SessionRow 的源码片段
 */
function sliceSessionRow(source) {
  const startAt = source.indexOf('function SessionRow(props)')
  assert.notEqual(startAt, -1, '找不到 SessionRow 定义')
  const endAt = source.indexOf('\nfunction ', startAt + 1)
  return endAt === -1 ? source.slice(startAt) : source.slice(startAt, endAt)
}

/**
 * 切出 ProjectRow 的函数体：水位是本组件自己持有的状态，重置也只可能在它里面。
 *
 * @param {string} source - project-section.js 全文
 * @returns {string} ProjectRow 的源码片段
 */
function sliceProjectRow(source) {
  const startAt = source.indexOf('function ProjectRow(props)')
  assert.notEqual(startAt, -1, '找不到 ProjectRow 定义')
  const endAt = source.indexOf('\nfunction ', startAt + 1)
  return endAt === -1 ? source.slice(startAt) : source.slice(startAt, endAt)
}

test('目录末段在两种分隔符下都能取到', () => {
  assert.equal(basenameOf('/work/alpha'), 'alpha')
  assert.equal(basenameOf('C:\\work\\alpha'), 'alpha')
  assert.equal(basenameOf('/work/alpha/'), 'alpha')
  assert.equal(basenameOf('/work/alpha///'), 'alpha')
})

test('项目名不能为空也不能过长', () => {
  assert.equal(validateProjectName('alpha', t).ok, true)
  assert.equal(validateProjectName('  ', t).ok, false)
  assert.equal(validateProjectName('x'.repeat(201), t).ok, false)
  assert.equal(validateProjectName('x'.repeat(200), t).ok, true)
})

test('目录名能当项目名时直接可用', () => {
  const check = defaultProjectName('/work/alpha', t)

  assert.equal(check.ok, true)
  assert.equal(check.name, 'alpha')
  assert.equal(check.error, '')
})

test('目录名当不了项目名时给出改名理由', () => {
  const root = defaultProjectName('/', t)
  assert.equal(root.ok, false)
  assert.equal(root.error, '项目名不能为空')

  const tooLong = defaultProjectName(`/work/${'x'.repeat(201)}`, t)
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.error, '项目名过长（上限 200 字）')
})

test('leader 会话没了的项目不能直接打开', () => {
  assert.equal(isProjectOpenable({ leaderSessionId: 'session-1', leaderAlive: true }), true)
  assert.equal(isProjectOpenable({ leaderSessionId: 'session-1', leaderAlive: false }), false)
  assert.equal(isProjectOpenable({ leaderSessionId: '', leaderAlive: true }), false)
  assert.equal(isProjectOpenable({ leaderAlive: true }), false)
})

test('会话存在性未知时按可打开处理', () => {
  assert.equal(isProjectOpenable({ leaderSessionId: 'session-1' }), true)
})

test('项目下的会话列表不含 leader', () => {
  const rows = selectProjectSessionRows({
    sessionIds: ['s-leader', 's-worker'],
    sessionRows: {
      's-leader': { id: 's-leader' },
      's-worker': { id: 's-worker' },
    },
    leaderSessionId: 's-leader',
  })
  assert.deepEqual(rows.map((row) => row.id), ['s-worker'])
})

test('会话列表还没同步到时先略过该会话', () => {
  const rows = selectProjectSessionRows({
    sessionIds: ['s-known', 's-unknown'],
    sessionRows: { 's-known': { id: 's-known' } },
    leaderSessionId: undefined,
  })
  assert.deepEqual(rows.map((row) => row.id), ['s-known'])
})

test('没有会话时列表为空', () => {
  assert.deepEqual(selectProjectSessionRows({ sessionIds: [], sessionRows: {} }), [])
})

test('已归档的会话不再列出——宿主的会话索引按磁盘扫，不过滤就会原地复活', () => {
  const rows = selectProjectSessionRows({
    sessionIds: ['s-live', 's-archived'],
    sessionRows: { 's-live': { id: 's-live' }, 's-archived': { id: 's-archived' } },
    leaderSessionId: undefined,
    archivedSessionIds: new Set(['s-archived']),
  })
  assert.deepEqual(rows.map((row) => row.id), ['s-live'])
})

test('项目行收起时，任一会话行在跑就显示加载器', () => {
  const running = (id) => ({ id, running: true })
  const idle = (id) => ({ id, running: false })
  assert.equal(showsProjectActivity({ expanded: false, rows: [idle('s1'), running('s2')] }), true)
  assert.equal(showsProjectActivity({ expanded: false, rows: [idle('s1')] }), false)
  // 会话刚建、快照里还没有它的行：没有 spinner 可对应，不当成在跑。
  assert.equal(showsProjectActivity({ expanded: false, rows: [] }), false)
  assert.equal(showsProjectActivity({ expanded: false, rows: undefined }), false)
})

test('行首加载圈的合成判定：收起看并集，展开只认 leader', () => {
  const busy = [{ id: 's-worker', running: true }]
  const calm = [{ id: 's-worker', running: false }]
  // 三种「亮」的组合各自一条独占判据：下面的接线用例把三个入参逐一钉在源码上，
  // 这里把三者的判定结果分开断言，任一路径失效都能指出是哪一组。
  assert.equal(
    showsProjectActivity({ expanded: false, rows: busy, leaderRunning: false }),
    true,
    '收起 + worker 在跑：行首代显（会话行被藏起来）',
  )
  assert.equal(
    showsProjectActivity({ expanded: false, rows: calm, leaderRunning: true }),
    true,
    '收起 + leader 在跑：它没有会话行，行首是唯一提示',
  )
  assert.equal(
    showsProjectActivity({ expanded: true, rows: calm, leaderRunning: true }),
    true,
    '展开 + leader 在跑：仍然只有行首能表达',
  )
  assert.equal(
    showsProjectActivity({ expanded: true, rows: busy, leaderRunning: false }),
    false,
    '展开 + worker 在跑：会话行自带 spinner，行首不重复画',
  )
  assert.equal(
    showsProjectActivity({ expanded: false, rows: busy, leaderRunning: true }),
    true,
    '收起 + 两者都在跑',
  )
  assert.equal(
    showsProjectActivity({ expanded: false, rows: calm, leaderRunning: false }),
    false,
    '收起 + 都没跑',
  )
  assert.equal(
    showsProjectActivity({ expanded: true, rows: calm, leaderRunning: false }),
    false,
    '展开 + 都没跑',
  )
})

test('项目行展开后 worker 在跑不点亮行首——会话行自己带 spinner', () => {
  assert.equal(showsProjectActivity({ expanded: true, rows: [{ id: 's1', running: true }] }), false)
  // leader 不在会话行里，展开时它的运行态仍只能落在行首。
  assert.equal(showsProjectActivity({ expanded: true, rows: [], leaderRunning: true }), true)
})

test('目录行的加载器与渲染出来的会话行同源：归档会话与当前 leader 不算', () => {
  const rowsOf = (sessionRows) => selectProjectSessionRows({
    sessionIds: ['s-leader', 's-worker', 's-archived'],
    sessionRows,
    leaderSessionId: 's-leader',
    archivedSessionIds: new Set(['s-archived']),
  })
  const base = {
    's-leader': { id: 's-leader', running: true },
    's-worker': { id: 's-worker', running: false },
    's-archived': { id: 's-archived', running: true },
  }
  // 在跑的是当前 leader（它没有会话行）与被归档的会话：只算会话行那一半时不亮。
  assert.equal(showsProjectActivity({
    expanded: false,
    rows: rowsOf(base),
    leaderRunning: false,
  }), false)
  // 对照：同一批数据里把 worker 换成在跑，加载器点亮——上面那条的 false 是排除
  // 生效，不是判定恒为 false。
  assert.equal(showsProjectActivity({
    expanded: false,
    rows: rowsOf({ ...base, 's-worker': { id: 's-worker', running: true } }),
    leaderRunning: false,
  }), true)
})

test('官方工作区树的排除集含 leader 与全部 worker 会话', () => {
  const projects = [
    { id: 'p1', leaderSessionId: 'session-c1' },
    { id: 'p2', leaderSessionId: '' },
  ]
  const sessionsByProject = new Map([
    ['p1', ['worker-a', 'worker-b']],
    ['p2', []],
  ])
  // worker 是普通根会话，官方树不会自己滤掉，不排除就会同时出现在两棵树里。
  assert.deepEqual(
    [...collectExcludedSessionIds(projects, sessionsByProject)].sort(),
    ['session-c1', 'worker-a', 'worker-b'],
  )
})

test('没有项目或没有 worker 会话时排除集为空', () => {
  assert.equal(collectExcludedSessionIds([], new Map()).size, 0)
  assert.deepEqual(
    [...collectExcludedSessionIds([{ id: 'p1', leaderSessionId: 'c' }], new Map())],
    ['c'],
  )
})

test('项目目录不可用时不排除它的会话：否则两棵树里都找不到', () => {
  const projects = [
    { id: 'p1', leaderSessionId: 'session-c1', directoryUsable: false },
    { id: 'p2', leaderSessionId: 'session-c2', directoryUsable: true },
  ]
  const sessionsByProject = new Map([
    ['p1', ['worker-gone']],
    ['p2', ['worker-ok']],
  ])
  assert.deepEqual(
    [...collectExcludedSessionIds(projects, sessionsByProject)].sort(),
    ['session-c2', 'worker-ok'],
  )
  // 旧版宿主不带这个字段时保持原行为（继续排除），不因缺字段而放开。
  assert.deepEqual(
    [...collectExcludedSessionIds([{ id: 'p3', leaderSessionId: 'session-c3' }], new Map())],
    ['session-c3'],
  )
})

test('当前会话取主区域持有的那条', () => {
  assert.equal(currentSessionIdOf({
    's1': { retainedBy: { sidebar: 1 } },
    's2': { retainedBy: { mainView: 1 } },
  }), 's2')
  assert.equal(currentSessionIdOf({ 's1': { retainedBy: {} } }), undefined)
  assert.equal(currentSessionIdOf(undefined), undefined)
})

test('整行选中态只给 leader 会话', () => {
  const project = { leaderSessionId: 'session-leader' }
  assert.equal(isLeaderCurrent(project, 'session-leader'), true)
  // worker 会话被打开时选中态归它自己那一行，项目行只点亮文件夹。
  assert.equal(isLeaderCurrent(project, 'session-worker'), false)
  assert.equal(isLeaderCurrent(project, 'session-other'), false)
  assert.equal(isLeaderCurrent(project, undefined), false)
  assert.equal(isLeaderCurrent(project, ''), false)
  assert.equal(isLeaderCurrent({}, 'session-leader'), false)
  // 归档 leader 在项目树里没有可点的行，整行不能亮。
  assert.equal(
    isLeaderCurrent(project, 'session-leader', new Set(['session-leader'])),
    false,
  )
})

test('会话行把当前会话接线到 data-selected 与 aria-current', () => {
  const source = readFileSync(sectionPath, 'utf8')
  // 接线：只有 id 等于当前会话的那一行才是选中行。
  assert.match(source, /selected:\s*row\.id\s*===\s*currentSessionId/)
  // 渲染：选中态要落到可观测量上——整行底色看 data-selected，读屏看 aria-current。
  const rowSource = sliceSessionRow(source)
  assert.match(rowSource, /'data-selected':\s*selected\s*\?\s*'true'\s*:\s*undefined/)
  assert.match(rowSource, /'aria-current':\s*selected\s*\?\s*'page'\s*:\s*undefined/)
})

test('leader 在运行时项目行显示运行态', () => {
  const project = { leaderSessionId: 'session-leader' }
  assert.equal(isLeaderRunning(project, { 'session-leader': { running: true } }), true)
  assert.equal(isLeaderRunning(project, { 'session-leader': { running: false } }), false)
  // worker 在跑不算：项目行只反映现任 leader，worker 各自的行上有自己的加载圈。
  assert.equal(isLeaderRunning(project, { 'session-worker': { running: true } }), false)
  // 会话列表还没同步回来、leader 已经没有会话行时按未运行处理。
  assert.equal(isLeaderRunning(project, {}), false)
  assert.equal(isLeaderRunning(project, undefined), false)
  assert.equal(isLeaderRunning({}, { 'session-leader': { running: true } }), false)
  assert.equal(isLeaderRunning({ leaderSessionId: '' }, { '': { running: true } }), false)
  // 归档的 leader 不算：与整行选中态（isLeaderCurrent）同一条口径，宿主的
  // 会话索引里还留着它的记录。
  assert.equal(
    isLeaderRunning(
      project,
      { 'session-leader': { running: true } },
      new Set(['session-leader']),
    ),
    false,
  )
})

test('项目行首走项目图标，默认退回宿主应用格子字形', () => {
  const source = readFileSync(sectionPath, 'utf8').replace(/\r\n/g, '\n')
  const icons = readFileSync(iconsPath, 'utf8')
  const tabs = readFileSync(tabsPath, 'utf8')
  // 渲染：行首交给项目图标（默认是应用格子），展开与否不换字形（状态交给悬停箭头与子行）。
  assert.match(source, /projectIconElement\(project\.icon, \{ size: 16 \}\)/)
  assert.match(source, /import \{ projectIconElement \} from '\.\/project-icon\.js'/)
  // 会话标签栏的 leader 标签用同一个图标：只改项目树会让两处显示不一致。
  assert.match(tabs, /projectIconElement\(view\.project\.icon, \{ size: 14 \}\)/)
  assert.doesNotMatch(source, /productIcon\(expanded \? 'folder-open' : 'folder-close'/)
  // 分区标题不再有前导图标：标签必须是 header 的第一个内容，才能与宿主「工作区」
  // 标题同一起点；收起箭头挪到标签之后、悬停才出现。
  assert.doesNotMatch(source, /productIcon\('folder-open-outline', \{ size: 16 \}\)/)
  assert.match(
    source,
    /className: 'dsh-leader-agent-project-header-label' \}, t\('project\.label'\)\),\s*\n\s*createElement\(\s*\n\s*'span',\s*\n\s*\{ className: 'dsh-leader-agent-project-lead' \},/,
  )
  // 字形表里删掉只被分区标题使用的文件夹字形，行首用的字形在表里。
  assert.match(icons, /'apps-add-outline':/)
  assert.match(source, /\n\.dsh-leader-agent-project-emoji \{/)
  assert.doesNotMatch(icons, /'folder-open-outline':/)
  assert.doesNotMatch(icons, /'folder-close':/)
  assert.doesNotMatch(icons, /'folder-open':/)
})

test('leader 运行态接线到行首加载圈', () => {
  // 按行匹配源码：Windows 检出会把换行转成 CRLF，先归一化。
  const source = readFileSync(sectionPath, 'utf8').replace(/\r\n/g, '\n')
  // 三个入参逐一钉住，不写成松散匹配：只认 leaderRunning 的话，把 rows
  // 改空或把 expanded 写死都还能通过，而渲染当场就退化成「只跟 leader 走」。
  assert.match(
    source,
    /const leadActivity = showsProjectActivity\(\{\n\s*expanded,\n\s*rows: childSessions,\n\s*leaderRunning: isLeaderRunning\(project, sessionRows, archivedSessionIds\),\n\s*\}\)/,
  )
  // 加载圈画在槽位容器内部，且直接是宿主的 `StateDot`（ongoing）：轨道、呼吸弧、
  // 1.5s 周期与多圈同相都由基线 `ui-primitives` 自带。自写圆环在 10px 上会糊成
  // 不圆的缺口，动起来也和宿主不同步。
  assert.match(
    source,
    /'dsh-leader-agent-project-lead-folder' \},\s*leadActivity\s*\n\s*\? createElement\(StateDot, \{ state: 'ongoing' \}\)/,
  )
  // 两套判据合成后不留第二个入口，也不留第二套自写圆环与关键帧。
  assert.doesNotMatch(source, /dsh-leader-agent-project-lead-spinner/)
  assert.doesNotMatch(source, /'data-running'/)
  assert.doesNotMatch(source, /dsh-leader-agent-project-spinner/)
  assert.doesNotMatch(source, /dsh-leader-agent-session-spinner/)
  assert.doesNotMatch(source, /@keyframes dsh-leader-agent-spin/)
  // 会话行两档都与官方会话行同一个组件、同一个默认尺寸（ongoing 14px / done
  // 10px）：运行中加载圈在前，完成未读绿点在后，档位降序照官方 sessionStatuses。
  assert.match(
    source,
    /row\.running\s*\n\s*\? createElement\(StateDot, \{ state: 'ongoing' \}\)\s*\n\s*: row\.completed === true\s*\n\s*\? createElement\(StateDot, \{ state: 'done' \}\)\s*\n\s*: null,/,
  )
  // 组件来自宿主基线模块（`PLATFORM_MODULES` 的 `ui-primitives`），不新引依赖。
  assert.match(
    source,
    /import \{ StateDot \} from '@deepseek-ai\/dsh-client-ui-primitives'/,
  )
  // hover 让位给展开箭头：槽位容器整条隐藏，加载圈跟着一起收起来。
  assert.match(source, /:hover \.dsh-leader-agent-project-lead-folder \{\s*display: none;/)
  // 槽位容器是 flex：图标与加载圈都是 SVG，按行盒基线排时圈的中心比 34px 行
  // 的中心高 1.5px（无头 Chromium 实测，读数见 Agent Note）。
  const folderAt = source.indexOf('\n.dsh-leader-agent-project-lead-folder {')
  assert.notEqual(folderAt, -1, '找不到行首槽位容器的样式规则')
  const folderRule = source.slice(folderAt, source.indexOf('}', folderAt))
  assert.match(folderRule, /display: inline-flex/)
  assert.match(folderRule, /align-items: center/)
})

test('完成未读投影接线到会话行', () => {
  // 按行匹配源码：Windows 检出会把换行转成 CRLF，先归一化。
  const source = readFileSync(panelPath, 'utf8').replace(/\r\n/g, '\n')
  // 投影随订阅同生命周期：实例化必须在订阅 effect 里。订阅又必须只挂一次——
  // getSessions / refreshSessionIndex 是 slot inject 的内联函数，宿主每次重渲染
  // occupant 都换新引用，依赖它们会让订阅重挂、投影清零（跑完的绿点凭空消失）。
  // 钉住三件事：ref 解引用存在、tracker 在 effect 内、依赖数组为空。
  assert.match(
    source,
    /const sessionsRef = useRef\(getSessions\)\s*\n\s*sessionsRef\.current = getSessions/,
  )
  assert.match(
    source,
    /const completion = createSessionCompletionTracker\(\)\s*\n\s*const sync = \(\) => \{\s*\n\s*const sessions = sessionsRef\.current\?\.\(\)\s*\n\s*if \(sessions\?\.list\?\.getSnapshot === undefined\) return\s*\n\s*const snapshot = sessions\.list\.getSnapshot\(\)\s*\n\s*const completed = completion\.update\(snapshot\)/,
  )
  assert.match(source, /\}, \[\]\)\s*\n\s*\/\/ 订阅已归档集合/)
  // 结果填进行数据：会话行渲染只认 row.completed，不另开第二条状态通道。
  assert.match(source, /completed: completed\.has\(id\),/)
})

test('收起项目清掉展开水位：重新展开回到默认一页', () => {
  const source = readFileSync(sectionPath, 'utf8').replace(/\r\n/g, '\n')
  const rowSource = sliceProjectRow(source)
  // 水位是 ProjectRow 的本地状态，折叠视图与「展开其余」共用同一个值：收起时
  // 只在 expanded 变 false 的这次渲染之后清一次，再展开不能把上次展开的条数带回来。
  assert.match(
    rowSource,
    /useEffect\(\(\) => \{\n\s*if \(!expanded\) setWatermark\(0\)\n\s*\}, \[expanded\]\)/,
  )
  assert.match(rowSource, /const folded = foldSessions\(childSessions, watermark, currentSessionId, t\)/)
  assert.match(rowSource, /setWatermark\(\(value\) => nextWatermark\(/)
})

test('当前会话是 leader 或项目下的 worker 时项目行有激活态', () => {
  const project = {
    leaderSessionId: 'session-leader',
    retiredLeaderSessionIds: ['session-retired'],
  }
  const sessions = ['session-worker', 'session-retired']
  assert.equal(isProjectCurrent(project, sessions, 'session-leader'), true)
  assert.equal(isProjectCurrent(project, sessions, 'session-worker'), true)
})

test('退役 leader 与归档会话打开时项目行不亮', () => {
  const project = {
    leaderSessionId: 'session-leader',
    retiredLeaderSessionIds: ['session-retired'],
  }
  // 宿主把退役 leader 与 worker 同列返回；归档会话也仍在会话索引里。
  const sessions = ['session-worker', 'session-retired']
  assert.equal(isProjectCurrent(project, sessions, 'session-retired'), false)
  assert.equal(
    isProjectCurrent(project, sessions, 'session-worker', new Set(['session-worker'])),
    false,
  )
  // 现任 leader 被归档后项目树里没有这一行可点，同样不亮。
  assert.equal(
    isProjectCurrent(project, sessions, 'session-leader', new Set(['session-leader'])),
    false,
  )
})

test('当前会话属于别的项目或主区域为空时项目行不亮', () => {
  const project = { leaderSessionId: 'session-leader' }
  const sessions = ['session-leader', 'session-worker']
  assert.equal(isProjectCurrent(project, sessions, 'session-other'), false)
  assert.equal(isProjectCurrent(project, sessions, undefined), false)
  assert.equal(isProjectCurrent(project, sessions, ''), false)
  // 会话归属还没同步回来：只有 leader 那一条能判定。
  assert.equal(isProjectCurrent(project, undefined, 'session-leader'), true)
  assert.equal(isProjectCurrent(project, undefined, 'session-worker'), false)
})

test('归档失败只在「会话还在跑」时要求确认', () => {
  const active = Object.assign(new Error('会话正在执行'), {
    name: 'WorkspaceArchiveError',
    rpcError: { code: 'workspace/session-active', details: { activity: [] } },
  })
  assert.equal(isArchiveActiveRefusal(active), true)
  // 其余失败不该问「要不要停」：确认了也一样失败。
  const missing = Object.assign(new Error('没有该会话'), {
    name: 'WorkspaceArchiveError',
    rpcError: { code: 'workspace/session-not-found' },
  })
  assert.equal(isArchiveActiveRefusal(missing), false)
  assert.equal(isArchiveActiveRefusal(new Error('通道断了')), false)
  assert.equal(isArchiveActiveRefusal(undefined), false)
})

test('打开 leader 直接导航到会话，不碰工作区', async () => {
  const opened = []
  const result = await openLeaderSession({
    project: { id: 'p-1', leaderSessionId: 'session-1' },
    openSession: (sessionId) => opened.push(sessionId),
    t,
  })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(opened, ['session-1'])
})

test('没有 leader 会话时不导航并报出原因', async () => {
  const opened = []
  const result = await openLeaderSession({
    project: { id: 'p-1', name: 'demo', leaderSessionId: '' },
    openSession: (sessionId) => opened.push(sessionId),
    t,
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /demo/)
  assert.deepEqual(opened, [])
})

test('未知会话按递增间隔重试，成功即停', async () => {
  const opened = []
  const waits = []
  const retries = []
  let remaining = 2
  const result = await openLeaderSession({
    project: { id: 'p-1', leaderSessionId: 'session-1' },
    openSession: (sessionId) => {
      opened.push(sessionId)
      if (remaining > 0) {
        remaining -= 1
        throw new Error(`sessions.retain: unknown session ${sessionId}`)
      }
    },
    t,
    wait: async (ms) => { waits.push(ms) },
    retryDelaysMs: [10, 20, 30],
    onRetry: (attempt, delayMs) => { retries.push([attempt, delayMs]) },
  })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(opened, ['session-1', 'session-1', 'session-1'])
  assert.deepEqual(waits, [10, 20])
  assert.deepEqual(retries, [[1, 10], [2, 20]])
})

test('同一项目连点两次只跑一条打开链', async () => {
  const guard = createInFlightGuard()
  const calls = []
  const waits = []
  const pending = []
  const wait = (ms) => new Promise((resolve) => {
    waits.push(ms)
    pending.push(resolve)
  })
  const run = () => {
    if (!guard.begin('p-1')) return undefined
    return openLeaderSession({
      project: { id: 'p-1', leaderSessionId: 'session-1' },
      openSession: (sessionId) => {
        calls.push(sessionId)
        throw new Error('sessions.retain: unknown session session-1')
      },
      t,
      wait,
      retryDelaysMs: [10, 20, 30],
    }).finally(() => guard.end('p-1'))
  }
  const first = run()
  const second = run()
  assert.equal(second, undefined)
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
    pending.shift()()
  }
  const [firstResult] = await Promise.allSettled([first])
  assert.deepEqual(calls, ['session-1', 'session-1', 'session-1', 'session-1'])
  assert.deepEqual(waits, [10, 20, 30])
  assert.deepEqual([firstResult.status, second === undefined ? 'ignored' : 'started'], ['rejected', 'ignored'])
  assert.equal(guard.has('p-1'), false)
})

test('省略注入时走默认延迟，重试成功', async () => {
  let remaining = 1
  const result = await openLeaderSession({
    project: { id: 'p-1', leaderSessionId: 'session-1' },
    openSession: () => {
      if (remaining > 0) {
        remaining -= 1
        throw new Error('sessions.retain: unknown session session-1')
      }
    },
    t,
    retryDelaysMs: [0],
  })
  assert.deepEqual(result, { ok: true })
})

test('未知会话重试用尽后抛出原错误，错误信息不丢', async () => {
  const error = new Error('sessions.retain: unknown session session-1')
  const waits = []
  const retries = []
  await assert.rejects(
    openLeaderSession({
      project: { id: 'p-1', leaderSessionId: 'session-1' },
      openSession: () => { throw error },
      t,
      wait: async (ms) => { waits.push(ms) },
      retryDelaysMs: [10, 20, 30],
      onRetry: (attempt, delayMs) => { retries.push([attempt, delayMs]) },
    }),
    (thrown) => thrown === error,
  )
  assert.deepEqual(waits, [10, 20, 30])
  assert.deepEqual(retries, [[1, 10], [2, 20], [3, 30]])
})

test('非未知会话错误立即抛出，不重试', async () => {
  const error = new Error('宿主网络错误')
  let waits = 0
  await assert.rejects(
    openLeaderSession({
      project: { id: 'p-1', leaderSessionId: 'session-1' },
      openSession: () => { throw error },
      t,
      wait: async () => { waits += 1 },
      retryDelaysMs: [10, 20, 30],
    }),
    (thrown) => thrown === error,
  )
  assert.equal(waits, 0)
})

test('项目菜单只有一条删除入口，没有工作区也出现', () => {
  const items = buildProjectMenuItems({ id: 'p1' }, menuHandlers(), t)
  const removals = items.filter((item) => item.danger === true)
  assert.equal(removals.length, 1)
  assert.equal(removals[0].id, 'remove')
  assert.equal(removals[0].label, '删除')
  assert.equal(removals[0].icon, 'trash-outline')
  // 移除工作区这个入口已经并进删除，菜单里不再有它
  assert.equal(items.some((item) => item.id === 'remove-workspace'), false)
})

test('项目菜单不再重复「打开 leader 会话」——点项目行就是打开', () => {
  const items = buildProjectMenuItems({ id: 'p1' }, menuHandlers(), t)
  assert.equal(items.some((item) => item.id === 'open'), false)
  assert.deepEqual(items.map((item) => item.id), ['icon', 'rename', 'replace', 'remove'])
})

test('删除说明讲清目录、会话与工作区都保留', () => {
  const text = describeProjectRemoval({ name: 'demo', workspaceId: 'ws-1' }, t)
  assert.match(text, /demo/)
  assert.match(text, /文件夹、会话记录与 dsh 工作区都会保留/)
})

test('删除成功的提示固定一句回执', () => {
  assert.equal(describeDeletionNotice({ name: 'demo' }, { removed: true }, t), '已删除项目「demo」。')
  assert.equal(
    describeDeletionNotice({ name: 'demo' }, { notFound: true, reason: '项目不存在。' }, t),
    '已删除项目「demo」。',
  )
})

test('重复删除按幂等成功收尾，不报成失败', () => {
  assert.equal(classifyDeletionResult({ removed: true }), 'removed')
  // 项目已经不在了：目标达成，弹窗要能关掉、列表要刷新。
  assert.equal(classifyDeletionResult({ removed: false, notFound: true, reason: '项目不存在。' }), 'alreadyGone')
  assert.equal(classifyDeletionResult({ removed: false, reason: '出错了。' }), 'failed')
  assert.equal(classifyDeletionResult(undefined), 'failed')
})

test('「更改图标」只把项目交给调用方，不直接写盘', () => {
  const asked = []
  const items = buildProjectMenuItems({ id: 'p1' }, {
    ...menuHandlers(),
    onChangeIcon: (project) => asked.push(project.id),
  }, t)
  const item = items.find((candidate) => candidate.id === 'icon')
  assert.equal(item.label, '更改图标')
  assert.equal(item.icon, 'sparkle')
  item.onSelect()
  assert.deepEqual(asked, ['p1'])
})

test('菜单里的删除入口只发请求，不直接执行', () => {
  const asked = []
  const items = buildProjectMenuItems({ id: 'p1' }, {
    ...menuHandlers(),
    onRemove: (project) => asked.push(project.id),
  }, t)
  items.find((item) => item.id === 'remove').onSelect()
  assert.deepEqual(asked, ['p1'])
})

test('项目通道未就绪的状态行不受列表折叠影响', () => {
  const collapsed = projectSectionLayout({
    remoteStatus: '项目通道未就绪。通道不可用。',
    listExpanded: false,
    projectCount: 2,
  })
  assert.equal(collapsed.status, '项目通道未就绪。通道不可用。')
  assert.equal(collapsed.showList, false)
  assert.equal(collapsed.showEmpty, false)

  // 通道就绪后这行消失，列表照常显示。
  const ready = projectSectionLayout({ remoteStatus: '', listExpanded: true, projectCount: 2 })
  assert.equal(ready.status, '')
  assert.equal(ready.showList, true)
})

test('通道未就绪时不说「还没有项目」，收起时也不显示空态', () => {
  assert.deepEqual(
    projectSectionLayout({ remoteStatus: '', listExpanded: true, projectCount: 0 }),
    { status: '', showList: false, showEmpty: true },
  )
  // 「还没有项目」属于列表内容，列表收起就跟着收起；状态行不在此列。
  assert.equal(projectSectionLayout({ remoteStatus: '', listExpanded: false, projectCount: 0 }).showEmpty, false)
  // 通道坏着时说「还没有项目」是误导：列表位置放状态行，不放空态。
  assert.equal(
    projectSectionLayout({ remoteStatus: '项目通道未就绪。', listExpanded: true, projectCount: 0 }).showEmpty,
    false,
  )
})

test('重命名校验失败时保留输入框并给就地原因', () => {
  assert.deepEqual(planProjectRename('demo', '', t), { action: 'keep', error: '项目名不能为空' })
  assert.deepEqual(
    planProjectRename('demo', 'x'.repeat(201), t),
    { action: 'keep', error: '项目名过长（上限 200 字）' },
  )
  // 名字没改：直接收起，不打扰宿主。
  assert.deepEqual(planProjectRename('demo', 'demo', t), { action: 'close' })
  assert.deepEqual(planProjectRename('demo', 'renamed', t), { action: 'commit', name: 'renamed' })
})

/**
 * 菜单项只需要处理函数存在，测试里不关心它做了什么。
 * @returns {object} 菜单处理函数
 */
function menuHandlers() {
  const noop = () => {}
  return {
    onRename: noop,
    onChangeIcon: noop,
    onReplace: noop,
    onRemove: noop,
  }
}

test('拖到目标行上半插到它之前，下半插到它之后', () => {
  const ids = ['a', 'b', 'c']
  // 把 c 拖到 a 之前。
  assert.equal(projectDropAnchor(ids, 'c', 'a', 'before'), 'a')
  // 把 a 拖到 b 之后：锚点是 b 的下一项 c。
  assert.equal(projectDropAnchor(ids, 'a', 'b', 'after'), 'c')
  // 落到最后一行下半就是末尾。
  assert.equal(projectDropAnchor(ids, 'a', 'c', 'after'), '')
})

test('顺序不会变的落点返回 null，不发远程调用', () => {
  const ids = ['a', 'b', 'c']
  // a 本来就在 b 之前。
  assert.equal(projectDropAnchor(ids, 'a', 'b', 'before'), null)
  // c 本来就在 b 之后。
  assert.equal(projectDropAnchor(ids, 'c', 'b', 'after'), null)
  // 落在自己身上：上半插到自己之前、下半插到自己之后，都没动。
  assert.equal(projectDropAnchor(ids, 'b', 'b', 'before'), null)
  assert.equal(projectDropAnchor(ids, 'b', 'b', 'after'), null)
  // 最后一行落在自己下半同样是末尾原地。
  assert.equal(projectDropAnchor(ids, 'c', 'c', 'after'), null)
})

test('落点认不出来时不动顺序', () => {
  const ids = ['a', 'b']
  assert.equal(projectDropAnchor(ids, 'missing', 'a', 'before'), null)
  assert.equal(projectDropAnchor(ids, 'a', 'missing', 'before'), null)
  assert.equal(projectDropAnchor(undefined, 'a', 'b', 'before'), null)
})

test('拖到源行本身不画插入线', () => {
  const ids = ['a', 'b', 'c']
  // 拖起来之后指针会从行上划过：这时线亮着而松手什么都不发生，看着像上次的落点没清。
  assert.deepEqual(projectDropPlan(ids, 'b', 'b', 'before'), { anchor: null, indicator: null })
  assert.deepEqual(projectDropPlan(ids, 'b', 'b', 'after'), { anchor: null, indicator: null })
  // 拖出列表：既不画线也不发请求。
  assert.deepEqual(projectDropPlan(ids, 'a', 'missing', 'after'), { anchor: null, indicator: null })
})

test('落点在别的行上时线照画，顺序本来就对则只省掉请求', () => {
  const ids = ['a', 'b', 'c']
  assert.deepEqual(
    projectDropPlan(ids, 'c', 'a', 'before'),
    { anchor: 'a', indicator: { id: 'a', half: 'before' } },
  )
  // a 本来就在 b 之前：落点是真的，只是不用发远程调用。
  assert.deepEqual(
    projectDropPlan(ids, 'a', 'b', 'before'),
    { anchor: null, indicator: { id: 'b', half: 'before' } },
  )
})

test('线画在落点那一侧的缝里：上半在块顶、下半在块底', () => {
  const ids = ['a', 'b', 'c']
  // 下半区的线在目标块的 after 边，锚点是它的下一项——线所在缝与插入点同一处。
  assert.deepEqual(
    projectDropPlan(ids, 'a', 'b', 'after'),
    { anchor: 'c', indicator: { id: 'b', half: 'after' } },
  )
  assert.deepEqual(
    projectDropPlan(ids, 'c', 'a', 'after'),
    { anchor: 'b', indicator: { id: 'a', half: 'after' } },
  )
  // 末行下半是末尾：锚点为空串，线仍画在末块的 after 边。
  assert.deepEqual(
    projectDropPlan(ids, 'a', 'c', 'after'),
    { anchor: '', indicator: { id: 'c', half: 'after' } },
  )
})

test('连续拖拽串行写入：后一笔等前一笔收尾，只有最后一笔刷新界面', async () => {
  const queue = createWriteQueue()
  const log = []
  const latestFlags = []
  let settled = null
  const write = (name) => async (isLatest) => {
    log.push(`start:${name}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
    latestFlags.push([name, isLatest()])
    if (isLatest()) settled = name
    log.push(`end:${name}`)
  }
  await Promise.all([queue.push(write('a')), queue.push(write('b'))])

  // 串行：第一笔必须等第二笔排进来之后才跑，两笔不会同时在途。
  assert.deepEqual(log, ['start:a', 'end:a', 'start:b', 'end:b'])
  // 第一笔已经过期：它的收尾刷新会把界面退到中间态，界面只认最后一笔。
  assert.deepEqual(latestFlags, [['a', false], ['b', true]])
  assert.equal(settled, 'b')
})

test('一笔写入失败不堵住后面的写入', async () => {
  const queue = createWriteQueue()
  const ran = []
  const failing = queue.push(async () => {
    throw new Error('写失败')
  })
  const after = queue.push(async (isLatest) => {
    ran.push(['after', isLatest()])
  })

  await assert.rejects(failing, /写失败/)
  await after
  assert.deepEqual(ran, [['after', true]])
})

test('本地乐观重排与服务端 move 同语义', () => {
  const projects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  assert.deepEqual(
    moveProjectBefore(projects, 'c', 'a').map((project) => project.id),
    ['c', 'a', 'b'],
  )
  assert.deepEqual(
    moveProjectBefore(projects, 'a', '').map((project) => project.id),
    ['b', 'c', 'a'],
  )
  // 锚点不存在时落到末尾；被拖项不在列表里时原样返回。
  assert.deepEqual(
    moveProjectBefore(projects, 'b', 'missing').map((project) => project.id),
    ['a', 'c', 'b'],
  )
  assert.deepEqual(
    moveProjectBefore(projects, 'missing', 'a').map((project) => project.id),
    ['a', 'b', 'c'],
  )
  // 不改动入参。
  assert.deepEqual(projects.map((project) => project.id), ['a', 'b', 'c'])
})

test('项目列表等价判定只看渲染字段与顺序', () => {
  const base = [
    { id: 'a', name: '甲', directory: '/w/a', directoryUsable: true, leaderSessionId: 's1', leaderAlive: true },
    { id: 'b', name: '乙', directory: '/w/b', directoryUsable: true, leaderSessionId: 's2', leaderAlive: true },
  ]

  // 新读到的同值列表（换引用）算等价：轮询每 5 秒读一次，不等价就会一直重渲染。
  assert.equal(sameProjectList(base, base.map((project) => ({ ...project }))), true)
  // 目录被删掉：必须算变，否则会话继续被排除。
  assert.equal(sameProjectList(base, [base[0], { ...base[1], directoryUsable: false }]), false)
  // 顺序变化算变：拖拽排序靠它落地。
  assert.equal(sameProjectList(base, [base[1], base[0]]), false)
  assert.equal(sameProjectList(base, base.slice(0, 1)), false)
  assert.equal(sameProjectList(base, [{ ...base[0], leaderAlive: false }, base[1]]), false)
  assert.equal(sameProjectList(base, [{ ...base[0], name: '丙' }, base[1]]), false)
  // 图标也是渲染字段：改了必须刷，否则行首停在旧图标上。
  assert.equal(
    sameProjectList(base, [{ ...base[0], icon: { kind: 'emoji', value: '🚀' } }, base[1]]),
    false,
  )
  assert.equal(
    sameProjectList(
      [{ ...base[0], icon: { kind: 'emoji', value: '🚀' } }, base[1]],
      [{ ...base[0], icon: { kind: 'emoji', value: '🚀' } }, base[1]],
    ),
    true,
  )
})
