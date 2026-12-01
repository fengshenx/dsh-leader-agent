/**
 * 左栏项目区块。
 *
 * 宿主侧的项目注册表是唯一真源，浏览器侧只做呈现与操作：列项目、加项目、打开
 * 项目的 leader 会话、改名、换新 leader、删除项目。
 *
 * **加项目**：选目录 → 直接建好。宿主在选中的目录里建一个 leader 会话并与项目
 * 绑定，项目名默认取目录名（要改随时用行上的「重命名」）。建完就在列表里，不多
 * 一步确认——注册流程要用户再点一次才生效，凭空多一道手续。
 *
 * **打开项目**：点项目名就打开它的 leader 会话——项目的切换就是会话的切换，会话
 * 的工作目录在创建时定死。
 *
 * **项目树**：点项目行展开或收起该项目的 worker 会话。归属由宿主判定——浏览器侧
 * 没有文件系统，做不了路径归一；worker 身份看会话头的 `origin`。
 *
 * **与官方工作区树并行**：项目的 worker 与 leader 会话不在官方工作区树里重复出现。
 * 官方没有「按项目排除会话」的扩展点，这层排除走渲染层（见
 * `workspace-exclusion.js`）。项目目录的工作区行照常显示：用户在项目目录里手动
 * 开的会话不属于项目，藏掉工作区会让它们无处可寻。
 *
 * **位置**：宽侧栏里区块插在「自动化任务」面板行之下、工作区列表之上。左栏正文
 * 区只有 `sidebar.workspaces` 一个槽且已被官方工作区浏览占用，slot 机制没有装饰
 * 或包装能力，第三方无法在它旁边插入并列区块——所以这里按宿主左栏的结构，在
 * 面板列表之后安一个容器，用 portal 把内容渲染进去；0.2.2 起面板列表与工作区
 * 同处一个滚动网格，落点改到工作区容器顶部（见 `placementSpot`）。锚点找不到
 * 时内容退回底部槽，不至于消失。
 *
 * 窄侧栏（56px 导轨）放不下列表，改为一个入口按钮 + 浮层。
 *
 * @module dsh-leader-agent/client/project-panel
 */

import { createElement, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ProjectSection } from './project-section.js'
import { productIcon } from './icons.js'
import {
  classifyDeletionResult,
  collectExcludedSessionIds,
  createInFlightGuard,
  createWriteQueue,
  currentSessionIdOf,
  defaultProjectName,
  describeDeletionNotice,
  describeProjectRemoval,
  isArchiveActiveRefusal,
  isProjectOpenable,
  moveProjectBefore,
  openLeaderSession,
  sameProjectList,
  validateProjectName,
} from './project-panel-logic.js'
import { isProjectRemoteReady, onProjectRemoteReady, projectRemoteErrorText } from './project-remote.js'
import { normalizeProjectIcon } from '../shared/project-icons.js'
import { notifyProjectsChanged } from './project-changes.js'
import { createSessionCompletionTracker } from './session-completion.js'
import { showToast } from './toast.js'
import {
  createWorkspaceExclusion,
  excludedSessionCountsByWorkspace,
  ungroupedExcludedCount,
  shouldHideUngroupedHeader,
} from './workspace-exclusion.js'
import { ConfirmDialog } from './confirm-dialog.js'
import { ProjectIconPicker } from './project-icon-picker.js'
import { DirectoryBrowseDialog } from './directory-browse.js'
import { resolveDirectoryPick } from './directory-browse-logic.js'

/**
 * 项目列表的重读间隔。
 *
 * 只有「目录被别人删掉」这一个事实需要靠轮询发现：它不产生会话事件、也不产生焦点
 * 事件，其余变更（增删改项目、换 leader、归档）都有明确的调用点。间隔取 5 秒——
 * 慢到不至于变成一次后台空转，快到用户删完目录切回来就能看见会话回到树里。
 */
const PROJECT_REFRESH_INTERVAL_MS = 5000

/**
 * 项目区块。
 * @param {object} props - slot 注入的运行时属性
 * @param {boolean} props.wide - 侧栏是否宽（false 为 56px 导轨）
 * @param {(method: string, args: unknown[]) => Promise<unknown>} props.callRemote - 调用宿主远程方法
 * @param {() => object | undefined} props.getUiWorkspace - 取导航服务
 * @param {() => object | undefined} props.getSessions - 取会话服务
 * @param {() => object | undefined} props.getWorkspaces - 取工作区服务（归档会话走它）
 * @param {() => object | undefined} props.getLayout - 取布局服务（面板页是否接管主区域）
 * @param {(listener: () => void) => (() => void)} [props.onWorkspacesReady] - 订阅工作区服务就绪
 * @param {(key: string, params?: Record<string, unknown>) => string} props.t - 当前语言的翻译函数
 * @returns {object} React 元素
 */
export function ProjectPanel(props) {
  const {
    wide, callRemote, getUiWorkspace, getSessions, getWorkspaces, getLayout, onWorkspacesReady, t,
  } = props
  const [projects, setProjects] = useState([])
  const [busy, setBusy] = useState(false)
  const [floating, setFloating] = useState(false)
  /** 项目 id 到该项目的会话 id 列表。 */
  const [sessionsByProject, setSessionsByProject] = useState(() => new Map())
  /** 会话 id 到会话行（标题、运行状态、来源）。 */
  const [sessionRows, setSessionRows] = useState({})
  /** 展开了子会话列表的项目 id。 */
  const [expandedProjects, setExpandedProjects] = useState(() => new Set())
  /** 整个项目列表是否展开（区块标题可折叠）。 */
  const [listExpanded, setListExpanded] = useState(true)
  /** 待确认删除的项目；null 表示没有待确认的删除。 */
  const [pendingDelete, setPendingDelete] = useState(null)
  /** 正在改图标的项目；null 表示选择浮层没开。 */
  const [iconProject, setIconProject] = useState(null)
  /**
   * 应用内目录浏览的预取结果；null 表示弹层没开。
   *
   * 只在 native 选择器被拒、而 browse 原语可用时出现——见 `startAdd`。
   */
  const [browse, setBrowse] = useState(null)
  const [deleteError, setDeleteError] = useState('')
  /**
   * 待确认「停止并归档」的会话；null 表示没有。
   *
   * 只在宿主以 `workspace/session-active` 拒绝时出现：会话还在跑，归档会打断它，
   * 这件事得用户点头。
   */
  const [pendingArchive, setPendingArchive] = useState(null)
  const [archiveError, setArchiveError] = useState('')
  /** 已归档的会话 id：宿主快照是真源，左栏只按它把行藏起来。 */
  const [archivedSessionIds, setArchivedSessionIds] = useState(() => new Set())
  /** 主区域的当前会话 id；宿主按它点亮会话行与工作区分组。 */
  const [currentSessionId, setCurrentSessionId] = useState(undefined)
  /** 主区域接管的面板页 id；null 表示对话视图。 */
  const [activePanelId, setActivePanelId] = useState(null)
  /** 工作区视图（`{ workspaceId, sessionIds }`）；用来算官方树里各组的排除数。 */
  const [workspaceItems, setWorkspaceItems] = useState([])
  /**
   * 等待用户改名的待建项目；null 表示没有。
   *
   * 只在目录名当不了项目名时出现（根目录取不出名字、目录名超过上限）：这时直接
   * 提交必然失败，而失败的出口是没有的——项目没建成，列表里就没有那一行，行上
   * 的「重命名」也不存在。给一个能改名的输入框，比让用户去终端重来强。
   */
  const [naming, setNaming] = useState(null)
  /** 拖拽排序的写入队列：连续拖动时一笔一笔地发，见 `reorderProject`。 */
  const [reorderQueue] = useState(() => createWriteQueue())
  /** 上一次读到的项目列表，用来判断轮询结果是否真的变了。 */
  const projectsRef = useRef([])

  const refresh = useCallback(async () => {
    // 通道还没挂好时不发请求：报错只会写一条看不懂的「通道不可用」，
    // 通道就绪后会自动补刷。
    if (!isProjectRemoteReady()) return
    try {
      const value = await callRemote('list', [])
      const next = Array.isArray(value) ? value : []
      const changed = !sameProjectList(projectsRef.current, next)
      projectsRef.current = next
      if (!changed) return
      setProjects(next)
      // 项目有变就广播：右栏「看板」入口按项目与会话身份画，注销项目或换 leader
      // 之后不通知，那里会留下一枚点开说「不属于任何项目」的胶囊。增删改的每个
      // 入口都在成功之后调本函数，广播放这里就不会漏。
      notifyProjectsChanged()
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.read'))
    }
  }, [callRemote, t])

  /**
   * 重读项目下的会话归属。
   *
   * 归属判据在宿主侧——浏览器没有文件系统，做不了路径归一，这里只取结果。
   * @returns {Promise<void>} 完成
   */
  const refreshSessionIndex = useCallback(async () => {
    if (!isProjectRemoteReady()) return
    try {
      const value = await callRemote('sessionsByProject', [])
      const grouped = new Map()
      for (const entry of Array.isArray(value) ? value : []) {
        if (typeof entry?.projectId !== 'string') continue
        grouped.set(entry.projectId, Array.isArray(entry.sessionIds) ? entry.sessionIds : [])
      }
      setSessionsByProject(grouped)
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.sessions'))
    }
  }, [callRemote, t])

  useEffect(() => {
    void refresh()
    void refreshSessionIndex()
    // 窗口重新获得焦点时刷新：项目也可能在另一个窗口里被增删。
    const onFocus = () => { void refresh(); void refreshSessionIndex() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh, refreshSessionIndex])

  // 通道挂好后补刷一次：挂载前那一次必然失败。挂载失败也要重渲染，错误原因
  // 才出现在界面上。
  const [, setChannelTick] = useState(0)
  useEffect(() => onProjectRemoteReady(() => {
    setChannelTick((tick) => tick + 1)
    void refresh()
    void refreshSessionIndex()
  }), [refresh, refreshSessionIndex])

  // `getSessions` 与 `refreshSessionIndex` 都是 slot inject 的内联函数：宿主任何
  // 一次重渲染 occupant 都会换新引用，把它们放进订阅 effect 的依赖等于让订阅
  // 周期性重挂——完成未读投影随之清零（跑完的绿点凭空消失），归属防抖计时器也
  // 被反复重置。经 ref 解引用：订阅只在挂载时建立一次，取值永远走最新一份。
  const sessionsRef = useRef(getSessions)
  sessionsRef.current = getSessions
  const openingProjects = useRef(createInFlightGuard())
  const refreshIndexRef = useRef(refreshSessionIndex)
  refreshIndexRef.current = refreshSessionIndex

  // 定期重读项目列表：目录可能在别处被删掉（文件管理器、终端），而这件事既不产生
  // 会话事件也不产生焦点事件。目录失效后要停止把该项目的会话从官方树里排除，否则
  // 那些会话在项目行与官方树里同时打不开。页面不可见时不问，切回可见立刻补一次。
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const timer = setInterval(tick, PROJECT_REFRESH_INTERVAL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [refresh])

  // 订阅会话列表：标题与运行状态随会话变化，归属也会因新会话而变。
  useEffect(() => {
    let pending = null
    let unsubscribe = null
    /** 上一次同步时的当前会话；切换它要跳过防抖，见下。 */
    let lastCurrent
    let primed = false
    // 完成未读是进程本地投影，与订阅同生命周期：订阅重挂（组件卸载）即重新
    // 开始跟踪，不把上一轮里看到的运行态当成这一轮的跳变。
    const completion = createSessionCompletionTracker()
    const sync = () => {
      const sessions = sessionsRef.current?.()
      if (sessions?.list?.getSnapshot === undefined) return
      const snapshot = sessions.list.getSnapshot()
      const completed = completion.update(snapshot)
      const rows = {}
      for (const [id, row] of Object.entries(snapshot.byId ?? {})) {
        rows[id] = {
          id,
          title: row.title,
          displayTitle: row.displayTitle,
          running: row.running,
          origin: row.origin,
          blank: row.blank,
          completed: completed.has(id),
        }
      }
      setSessionRows(rows)
      const nextCurrent = currentSessionIdOf(snapshot.byId)
      setCurrentSessionId(nextCurrent)
      // 打开刚派工的 worker 时，归属表里可能还没有它：等防抖意味着先渲染一帧
      // 「哪个项目都不亮」，项目行要晚一秒才亮。切会话这一次值一次远程调用。
      const switched = primed && nextCurrent !== undefined && nextCurrent !== lastCurrent
      primed = true
      lastCurrent = nextCurrent
      if (switched) {
        if (pending !== null) {
          clearTimeout(pending)
          pending = null
        }
        void refreshIndexRef.current()
        return
      }
      // 归属重算要过宿主，合并到一次延迟刷新里，避免每条事件都打一次远程调用。
      if (pending !== null) clearTimeout(pending)
      pending = setTimeout(() => { pending = null; void refreshIndexRef.current() }, 1000)
    }
    sync()
    // 挂载早于会话服务就绪时订阅不上；没有针对它的就绪信号（项目通道的
    // onProjectRemoteReady 是另一条线），轮询到挂上为止，10 秒仍拿不到就大声报错。
    let retryTimer = null
    const attach = () => {
      const sessions = sessionsRef.current?.()
      if (sessions?.list?.subscribe === undefined) return false
      sync()
      unsubscribe = sessions.list.subscribe(sync)
      return true
    }
    if (!attach()) {
      const deadline = Date.now() + 10_000
      retryTimer = setInterval(() => {
        if (!attach() && Date.now() < deadline) return
        clearInterval(retryTimer)
        retryTimer = null
        if (unsubscribe === null) {
          console.error('dsh-leader-agent: 10 秒内没有等到会话列表服务，项目区块将没有运行态与会话行')
        }
      }, 500)
    }
    return () => {
      unsubscribe?.()
      if (retryTimer !== null) clearInterval(retryTimer)
      if (pending !== null) clearTimeout(pending)
    }
    // 依赖恒空：getSessions / refreshSessionIndex 经上方 ref 解引用，订阅只在
    // 挂载时建立一次——宿主重渲染 occupant 换新引用不再重挂本 effect。
  }, [])

  // 订阅已归档集合：宿主的工作区快照是真源。归档是宿主的既有能力，别处（官方
  // 工作区树）归档的会话在这里也要一起消失，所以不靠本地记账。
  //
  // 工作区服务可能晚于本插件就绪，首帧取不到不代表以后取不到：挂不上订阅时等
  // 一次就绪通知再挂，否则归档后行不消失且毫无提示。
  useEffect(() => {
    let unsubscribe = null
    const attach = () => {
      // 服务已就绪时同步挂上，随后就绪通知还会来一次——这一条守卫就是为它。
      if (unsubscribe !== null) return
      const list = getWorkspaces?.()?.list
      if (list?.getSnapshot === undefined || list.subscribe === undefined) return
      const sync = () => {
        const snapshot = list.getSnapshot()
        setArchivedSessionIds(new Set(Array.isArray(snapshot?.archivedSessionIds)
          ? snapshot.archivedSessionIds
          : []))
        setWorkspaceItems(Array.isArray(snapshot?.items) ? snapshot.items : [])
      }
      sync()
      unsubscribe = list.subscribe(sync)
    }
    attach()
    const off = onWorkspacesReady?.(attach)
    return () => {
      off?.()
      unsubscribe?.()
    }
  }, [getWorkspaces, onWorkspacesReady])

  // 宿主的会话树在面板页打开时把「当前会话」视作空（`WorkspaceBrowser` 的
  // `panelActive` 分支）：主区域在看插件页或自动化任务，左栏就不该亮着任何一行。
  // 项目区块早先只认会话快照里的主视图会话，点「插件」之后主区域已经换了内容，
  // 项目行与它的会话行却还铺着选中底色。
  useEffect(() => {
    const info = getLayout?.()?.panelInfo
    if (info === undefined || typeof info.subscribe !== 'function' || typeof info.getSnapshot !== 'function') {
      return undefined
    }
    const sync = () => setActivePanelId(info.getSnapshot().activePanelId ?? null)
    sync()
    return info.subscribe(sync)
  }, [getLayout])

  // 面板页接管主区域时没有「当前会话」：行的选中态、行首文件夹的点亮与折叠水位
  // 都要按这个口径算，与宿主会话树一致。
  const panelActive = activePanelId !== null
  const selectionSessionId = panelActive ? undefined : currentSessionId

  // 窄导轨的浮层是固定定位的，面板页打开后它仍盖在主区域上、入口图标也还亮着：
  // 导航已经走了，收起来才算把这次交互结束掉。依赖面板页 id 而不是 boolean——
  // 在「插件」页手动打开浮层再切到「自动化任务」，boolean 没有翻转，浮层会继续
  // 盖在新面板页上。
  useEffect(() => {
    if (activePanelId !== null) setFloating(false)
  }, [activePanelId])

  const excludedSessionIds = useMemo(
    () => collectExcludedSessionIds(projects, sessionsByProject),
    [projects, sessionsByProject],
  )

  // 官方树的「展开其余 N 个会话」按数据层算 N，被藏掉的项目会话也算在里面。
  // 按分组统计排除集大小交给渲染层改正文案，见 workspace-exclusion.js。
  // 项目会话不归属工作区，因此还要算「未分组」那一组（组 key 是空串）。
  const excludedCountsByGroup = useMemo(() => {
    const counts = excludedSessionCountsByWorkspace({
      workspaceItems,
      excluded: excludedSessionIds,
      archivedSessionIds,
    })
    const ungrouped = ungroupedExcludedCount({
      sessionRows,
      workspaceItems,
      excluded: excludedSessionIds,
      archivedSessionIds,
      currentSessionId: selectionSessionId,
    })
    if (ungrouped > 0) counts.set('', ungrouped)
    return counts
  }, [workspaceItems, excludedSessionIds, archivedSessionIds, sessionRows, selectionSessionId])

  // 组头要不要藏只按会话快照判：判据只问「剩下的会话是不是全在排除集里」，与宿主
  // 怎么排版无关。早先按 DOM 判空，押在「组头所在容器里能查到自己的行」上——折叠、
  // 渲染时机一变就可能落空，而落空等于把整个「未分组」藏掉。
  const hideUngrouped = useMemo(() => shouldHideUngroupedHeader({
    sessionRows,
    workspaceItems,
    excluded: excludedSessionIds,
    archivedSessionIds,
  }), [sessionRows, workspaceItems, excludedSessionIds, archivedSessionIds])

  // 项目的 leader 与 worker 会话都不在官方工作区树里重复出现：它们由项目区块呈现。
  // worker 是普通根会话（不是 subagent），官方树不会自己滤掉，只能按会话 id 排除。
  // 用户在项目目录里手动开的会话不属于项目，留在官方树里；组里全被排除时，
  // 空出来的「未分组」组头也一起藏掉。
  useEffect(() => {
    const exclusion = createWorkspaceExclusion()
    exclusion.update({
      sessionIds: excludedSessionIds,
      excludedByGroup: excludedCountsByGroup,
      hideUngrouped,
    })
    return () => exclusion.dispose()
  }, [excludedSessionIds, excludedCountsByGroup, hideUngrouped])

  /**
   * 采用一个已选好的目录：默认名可用就直接建，否则先让用户改名。
   *
   * native 选择器与应用内浏览共用这一段——两条入口选完目录后的行为必须一致，
   * 否则 browse 宿主上建出来的项目名/回执会和别的宿主不一样。
   *
   * @param {string | null} directory - 绝对目录路径；取消时为 null
   * @returns {Promise<void>} 完成
   */
  const adoptDirectory = useCallback(async (directory) => {
    if (typeof directory !== 'string' || directory === '') return
    const check = defaultProjectName(directory, t)
    if (!check.ok) {
      // 目录名当不了项目名，直接提交只会换回一条没有出口的报错——让用户在这里改。
      setNaming({ directory, name: check.name, error: check.error })
      return
    }
    await callRemote('create', [directory, check.name])
    await refresh()
    // 新项目行就是唯一回执，列表收着就等于没有回执——建完必须展开给它看。
    setListExpanded(true)
  }, [callRemote, refresh, t])

  const startAdd = useCallback(async () => {
    if (busy) return
    // 重新点「加项目」就是放弃上一个待建项：上一次可能停在改名框上，留着它会让
    // 这次建完项目后还挂着一个指向别的目录的输入块。
    setNaming(null)
    const uiWorkspace = getUiWorkspace?.()
    if (uiWorkspace === undefined) {
      showToast(t('project.error.directoryPicker'))
      return
    }
    setBusy(true)
    try {
      const outcome = await resolveDirectoryPick(uiWorkspace)
      if (outcome.kind === 'cancelled') return
      if (outcome.kind === 'browse') {
        setBrowse({ listing: outcome.listing })
        return
      }
      if (outcome.kind === 'error') throw outcome.error
      await adoptDirectory(outcome.directory)
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.create'))
    } finally {
      setBusy(false)
    }
  }, [adoptDirectory, busy, getUiWorkspace, t])

  /**
   * 应用内浏览选定目录后的建项目入口。
   *
   * 弹层先关再建：用户已经做完选择，让弹层挂在「正在建」上只会挡着，看不到
   * 列表里新出现的项目行。
   *
   * @param {string} directory - 选中的绝对路径
   * @returns {Promise<void>} 完成
   */
  const adoptFromBrowse = useCallback(async (directory) => {
    setBrowse(null)
    if (busy) return
    setBusy(true)
    try {
      await adoptDirectory(directory)
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.create'))
    } finally {
      setBusy(false)
    }
  }, [adoptDirectory, busy, t])

  /**
   * 提交改名后的建项目请求。
   * @returns {Promise<void>} 完成
   */
  const confirmNaming = useCallback(async () => {
    if (busy || naming === null) return
    const check = validateProjectName(naming.name, t)
    if (!check.ok) {
      setNaming({ ...naming, error: check.error })
      return
    }
    setBusy(true)
    setNaming({ ...naming, error: '' })
    try {
      await callRemote('create', [naming.directory, naming.name.trim()])
      setNaming(null)
      await refresh()
      setListExpanded(true)
    } catch (error) {
      setNaming({ ...naming, error: projectRemoteErrorText(error, t, 'project.error.create') })
    } finally {
      setBusy(false)
    }
  }, [busy, callRemote, naming, refresh, t])

  const cancelNaming = useCallback(() => {
    setNaming(null)
  }, [])

  const onNamingChange = useCallback((value) => {
    setNaming((current) => (current === null ? null : { ...current, name: value, error: '' }))
  }, [])

  const openProject = useCallback(async (project) => {
    if (!isProjectOpenable(project)) {
      showToast(t('project.leaderDeleted', { name: project.name }))
      return
    }
    const uiWorkspace = getUiWorkspace?.()
    if (uiWorkspace === undefined) {
      showToast(t('project.error.navigation'))
      return
    }
    if (!openingProjects.current.begin(project.id)) return
    try {
      // 项目不碰 dsh 工作区：点项目行只是打开那条会话，不给它分组、也不改用户的工作区。
      const result = await openLeaderSession({
        project,
        openSession: (sessionId) => uiWorkspace.openSession(sessionId),
        t,
        onRetry: () => showToast(t('project.leaderLoading', { name: project.name })),
      })
      if (result.ok !== true) showToast(result.message)
    } catch (error) {
      // 重试用尽或非 unknown 的宿主错误：用户要看见失败原因，不能点完没反应；
      // console.error 同时让 e2e 的 watchProblems 保持 fail-loud。
      const message = t('project.leaderOpenFailed', {
        name: project.name,
        message: error instanceof Error ? error.message : String(error),
      })
      console.error(message, error)
      showToast(message)
    } finally {
      openingProjects.current.end(project.id)
    }
  }, [getUiWorkspace, t])

  const renameProject = useCallback(async (project, name) => {
    if (busy) return
    // 行内提交已经用 planProjectRename 校验过，正常走不到这里；守住绕过行内的
    // 调用方。校验是「输入能改好」的问题，行内会就地显示原因，这里只做兜底。
    const check = validateProjectName(name, t)
    if (!check.ok) {
      showToast(check.error)
      return
    }
    setBusy(true)
    try {
      await callRemote('rename', [project.id, name])
      await refresh()
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.rename'))
    } finally {
      setBusy(false)
    }
  }, [busy, callRemote, refresh, t])

  /**
   * 拖拽落地后调整项目顺序。
   *
   * 先按落点本地重排再发请求：远程往返几十毫秒，行停在原处再跳过去会看成「没
   * 拖动」。失败时用宿主快照兜回来——那才是真源，界面不该停在一个没存下的顺序上。
   *
   * 连续拖动走串行队列：两笔并发时服务端收到的先后不等于用户操作的先后，两次
   * `projects/list` 的响应也可能倒序到达。只有最后一笔做收尾刷新——早先那笔刷新
   * 回来会先把界面退到中间态，再被最后一笔的刷新跳回去。
   *
   * @param {string} projectId - 被拖动的项目 id
   * @param {string} beforeId - 落点项目 id；空串表示末尾
   * @returns {Promise<void>} 完成
   */
  const reorderProject = useCallback((projectId, beforeId) => {
    setProjects((current) => moveProjectBefore(current, projectId, beforeId))
    return reorderQueue.push(async (isLatest) => {
      try {
        await callRemote('reorder', [projectId, beforeId])
      } catch (error) {
        showToast(projectRemoteErrorText(error, t, 'project.error.reorder'))
      }
      // 成功时把宿主算出的顺序（leader 状态等派生字段也一并刷新）拉回来；失败时
      // 用同一份快照把本地乐观重排撤销掉。
      if (isLatest()) await refresh()
    })
  }, [callRemote, refresh, reorderQueue, t])

  /**
   * 换新 leader：建一个新会话并改绑，然后把它打开。
   *
   * 打开是这件事的唯一回执：新 leader 会话不在项目树下单独出行（项目行就是它的
   * 入口），官方工作区树里它又属于排除集——不导航过去，用户只能看到官方树里
   * 新会话「闪一下就没」，不知道它去了哪。
   *
   * 新 id 先写回本地摘要再导航：官方树里刚出现的会话行要立刻进排除集，等
   * `refresh` 回来才藏的话，那一拍就是用户看见的闪烁。
   *
   * @param {object} project - 项目
   * @returns {Promise<void>} 完成
   */
  const replaceLeader = useCallback(async (project) => {
    if (busy) return
    setBusy(true)
    try {
      const updated = await callRemote('replaceLeader', [project.id])
      const leaderSessionId = typeof updated?.leaderSessionId === 'string' ? updated.leaderSessionId : ''
      if (leaderSessionId !== '') {
        setProjects((current) => current.map((item) => (
          item.id === project.id ? { ...item, ...updated } : item
        )))
        const uiWorkspace = getUiWorkspace?.()
        if (uiWorkspace !== undefined) uiWorkspace.openSession(leaderSessionId)
      }
      await refresh()
    } catch (error) {
      showToast(projectRemoteErrorText(error, t, 'project.error.replaceLeader'))
    } finally {
      setBusy(false)
    }
  }, [busy, callRemote, getUiWorkspace, refresh, t])

  /**
   * 保存项目图标。
   *
   * 先写本地再用 `refresh` 把派生字段拉回来：图标是纯展示字段，远程成功后立刻
   * 换行首图标，不让用户等下一次轮询；刷新失败时界面也不会停在旧图标上。
   *
   * @param {'glyph' | 'emoji' | 'default'} kind - 图标类型
   * @param {string} value - 字形名或 emoji；`default` 时忽略
   * @returns {Promise<void>} 完成；失败时抛出给浮层显示
   */
  const saveProjectIcon = useCallback(async (kind, value) => {
    const project = iconProject
    if (project === null) return
    const parsed = normalizeProjectIcon(kind, value)
    // 浮层提交前已校验；绕过浮层的调用方直接报错，不做静默兜底。
    if (!parsed.ok) throw new Error(`invalid project icon: ${parsed.reason}`)
    await callRemote('setIcon', [project.id, kind, value])
    setProjects((current) => current.map((item) => (
      item.id === project.id ? { ...item, icon: parsed.icon } : item
    )))
    await refresh()
  }, [callRemote, iconProject, refresh])

  const requestDelete = useCallback((project) => {
    setDeleteError('')
    setPendingDelete(project)
  }, [])

  const cancelDelete = useCallback(() => {
    setDeleteError('')
    setPendingDelete(null)
  }, [])

  const confirmDelete = useCallback(async () => {
    if (busy || pendingDelete === null) return
    const project = pendingDelete
    setBusy(true)
    try {
      const result = await callRemote('deleteProject', [project.id])
      const outcome = classifyDeletionResult(result)
      if (outcome === 'failed') {
        setDeleteError(result?.reason ?? t('project.error.deleteReason'))
        await refresh()
        return
      }
      setPendingDelete(null)
      // 项目已经不在了（别人先删了、或重复确认）：目标已达成，按幂等成功收尾。
      // 成功不留提示——项目行消失本身就是回执，只有工作区摘除失败才报。
      showToast(describeDeletionNotice(project, result, t))
      await refresh()
    } catch (error) {
      setDeleteError(projectRemoteErrorText(error, t, 'project.error.delete'))
    } finally {
      setBusy(false)
    }
  }, [busy, callRemote, pendingDelete, refresh, t])

  /**
   * 归档一个会话，并摘掉它留在卡片与派工登记表上的痕迹。
   *
   * 顺序是先归档后摘卡：归档被宿主拒绝（会话还在跑）时不该先动卡片——那会让
   * 「会话仍在列表里，卡上槽位却没了」这种半截状态出现。
   *
   * @param {string} sessionId - 会话 id
   * @param {object} [options] - 选项
   * @param {boolean} [options.stopActivity] - 停止正在执行的任务再归档
   * @returns {Promise<void>} 完成
   */
  const archiveSession = useCallback(async (sessionId, { stopActivity = false } = {}) => {
    const workspaces = getWorkspaces?.()
    if (workspaces?.archiveSession === undefined) {
      showToast(t('project.error.workspaces'))
      return
    }
    setBusy(true)
    try {
      await workspaces.archiveSession(sessionId, stopActivity ? { stopActivity: true } : undefined)
      // 摘卡失败不该说成「归档失败」：归档已经生效，会话已从列表消失。
      try {
        await callRemote('detachSession', [sessionId])
      } catch (error) {
        showToast(projectRemoteErrorText(error, t, 'project.error.archivePartial'))
      }
      setPendingArchive(null)
      await refreshSessionIndex()
    } catch (error) {
      if (!stopActivity && isArchiveActiveRefusal(error)) {
        setArchiveError('')
        setPendingArchive({ sessionId })
        return
      }
      if (stopActivity) {
        setArchiveError(projectRemoteErrorText(error, t, 'project.error.stopArchive'))
        return
      }
      showToast(projectRemoteErrorText(error, t, 'project.error.archive'))
    } finally {
      setBusy(false)
    }
  }, [callRemote, getWorkspaces, refreshSessionIndex, t])

  const confirmArchive = useCallback(async () => {
    if (busy || pendingArchive === null) return
    await archiveSession(pendingArchive.sessionId, { stopActivity: true })
  }, [archiveSession, busy, pendingArchive])

  const cancelArchive = useCallback(() => {
    setArchiveError('')
    setPendingArchive(null)
  }, [])

  const body = createElement(ProjectSection, {
    t,
    projects,
    busy,
    // 通道状态是持续状态，不是一次性消息：放在列表位置，而不是弹一条会自己
    // 消失的提示。就绪后这里变空，列表照常出现。
    remoteStatus: isProjectRemoteReady() ? '' : t('project.remoteNotReady'),
    onAdd: () => { void startAdd() },
    naming,
    onConfirmNaming: () => { void confirmNaming() },
    onCancelNaming: cancelNaming,
    onNamingChange,
    onOpen: openProject,
    onRename: (project, name) => { void renameProject(project, name) },
    onChangeIcon: (project) => setIconProject(project),
    onReplace: (project) => { void replaceLeader(project) },
    onRemove: requestDelete,
    onReorder: (projectId, beforeId) => { void reorderProject(projectId, beforeId) },
    sessionsByProject,
    sessionRows,
    expandedProjects,
    listExpanded,
    onToggleList: () => setListExpanded((value) => !value),
    onToggleExpand: (projectId) => setExpandedProjects((current) => {
      const next = new Set(current)
      if (next.has(projectId)) next.delete(projectId)
      else next.add(projectId)
      return next
    }),
    onOpenSession: (sessionId) => {
      const uiWorkspace = getUiWorkspace?.()
      if (uiWorkspace === undefined) {
        showToast(t('project.error.navigation'))
        return
      }
      uiWorkspace.openSession(sessionId)
    },
    onArchiveSession: (sessionId) => { void archiveSession(sessionId) },
    archivedSessionIds,
    currentSessionId: selectionSessionId,
  })

  // 弹窗自己 portal 到 body，但必须挂在不会被浮层收起卸载的位置：窄栏下浮层
  // 收起时它的子树整个卸载，放在浮层里会让确认框跟着消失。
  const dialog = createElement(ConfirmDialog, {
    open: pendingDelete !== null,
    title: t('project.remove.title'),
    description: pendingDelete === null ? '' : describeProjectRemoval(pendingDelete, t),
    confirmLabel: t('common.delete'),
    cancelLabel: t('common.cancel'),
    danger: true,
    busy,
    error: deleteError,
    onConfirm: () => { void confirmDelete() },
    onCancel: cancelDelete,
  })

  const archiveDialog = createElement(ConfirmDialog, {
    open: pendingArchive !== null,
    title: t('project.archive.title'),
    description: t('project.archive.description'),
    confirmLabel: t('project.archive.confirm'),
    cancelLabel: t('common.cancel'),
    danger: true,
    busy,
    error: archiveError,
    onConfirm: () => { void confirmArchive() },
    onCancel: cancelArchive,
  })

  // 条件挂载：关闭时整个卸掉，下次打开从头取列表；也让浮层外壳的关闭回焦
  // 在卸载清理里正常执行。
  const browseDialog = browse === null
    ? null
    : createElement(DirectoryBrowseDialog, {
      open: true,
      t,
      workspace: getUiWorkspace?.(),
      initialListing: browse.listing,
      busy,
      onOpen: (directory) => { void adoptFromBrowse(directory) },
      onClose: () => setBrowse(null),
    })

  // 图标选择浮层只挂当前项目；关闭即卸载，下一次打开从项目最新图标重新开始。
  const iconDialog = iconProject === null
    ? null
    : createElement(ProjectIconPicker, {
      project: iconProject,
      onSave: saveProjectIcon,
      onClose: () => setIconProject(null),
      t,
    })

  if (!wide) {
    // 窄导轨放不下列表：图标入口 + 浮层。图标取工作区同款，工作区在导轨里也是
    // 一列图标。
    return createElement(
      'div',
      { style: { position: 'relative' } },
      createElement(
        'button',
        {
          type: 'button',
          title: t('project.label'),
          'aria-label': t('project.label'),
          'aria-expanded': floating ? 'true' : 'false',
          onClick: () => setFloating((value) => !value),
          style: {
            width: '100%',
            padding: '4px 0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: floating ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
            background: floating ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
            border: 'none',
            borderRadius: 'var(--dsw-radius-sm)',
            cursor: 'pointer',
          },
        },
        productIcon('workspace-tree-outline'),
      ),
      floating
        ? createElement(
            'div',
            {
              style: {
                position: 'fixed',
                left: '60px',
                bottom: '56px',
                width: '240px',
                maxHeight: '60vh',
                overflowY: 'auto',
                padding: '8px',
                background: 'var(--dsw-specific-sidebar-fill)',
                border: '1px solid var(--dsw-alias-border-l4)',
                borderRadius: 'var(--dsw-radius-lg)',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
                zIndex: 40,
              },
            },
            body,
          )
        : null,
      dialog,
      archiveDialog,
      browseDialog,
      iconDialog,
    )
  }

  return createElement(
    Fragment,
    null,
    createElement(SidebarPlacement, null, body),
    dialog,
    archiveDialog,
    browseDialog,
    iconDialog,
  )
}

/**
 * 找左栏根容器：向上找到第一个子树里有面板列表 `nav` 的祖先。
 *
 * 插槽 occupant 在宿主树里的层数随宿主版本变，固定层数会失配。判据不能要求
 * `nav` 是直接子元素：0.2.2 起宿主把面板列表与工作区一起包进滚动网格，`nav`
 * 下沉了一层，按老判据会一路走到 `null`，区块只能退回栏底。
 *
 * 安全性来自锚点的位置，不是「`nav` 只在左栏出现」——会话、设置、聊天、输入
 * 触发器等面也渲染 `<nav>`。锚点在 `sidebar.footer.action` 里，从 footer 向上
 * 到左栏根之间没有别的 `nav`，所以第一个命中 `nav` 的祖先必然是左栏根。
 *
 * @param {Element} anchor - 锚点元素
 * @returns {Element | null} 左栏根容器
 */
function findSidebarRoot(anchor) {
  let node = anchor.parentElement
  while (node !== null) {
    if (node.querySelector('nav') !== null) return node
    node = node.parentElement
  }
  return null
}

/**
 * 算出容器插在哪：面板列表之后、工作区列表之前。
 *
 * 两个版本的宿主结构不同，落点也不同：
 *
 * - 0.2.1：`nav` 是左栏根的直接子元素，下一个兄弟就是工作区容器。直接插在二者
 *   之间。
 * - 0.2.2 起：`nav` 与工作区同处一个滚动网格，`grid-template-rows` 固定为
 *   「上留白 / 面板列表 / 2px 分隔 / 工作区」，网格第 1 行第 1 列是 4px × 8px
 *   的空单元格（2px 分隔那行由 `::after` 占着）。在 `nav` 后面插新元素会被
 *   自动摆进那一格，区块被压成 4px 宽的竖条，所以改为插进工作区容器的顶部——
 *   视觉顺序仍是「面板列表 → 项目 → 工作区」，且跟随宿主一起滚动。
 *
 * `0.2.2` 分支把 `nav` 的下一个兄弟直接当成工作区容器，没有独立校验它确实是
 * 工作区；宿主将来在两者之间再插元素时，容器会跟着插进那个元素里。e2e 兜底的
 * 是「没退回 footer、宽度正常、在 `nav` 之后」，不是「任何结构下都插对」。
 *
 * 找不到可用落点时返回 null，内容退回原位渲染。
 *
 * @param {Element} root - 左栏根容器
 * @param {Element} nav - 面板列表
 * @returns {{ parent: Element, before: Element | null } | null} 落点
 */
function placementSpot(root, nav) {
  if (nav.parentElement === root) {
    return { parent: root, before: nav.nextElementSibling }
  }
  const region = nav.nextElementSibling
  if (region === null) return null
  return { parent: region, before: region.firstElementChild }
}

/**
 * 把区块安到左栏的面板列表之下、工作区列表之上。
 *
 * 宿主左栏的正文区只有一个 `sidebar.workspaces` 槽（已被官方工作区浏览占用），
 * 第三方插件没有并列区块的注册位，只能在宿主 DOM 里找落点（见
 * {@link placementSpot}）。宿主改版导致找不到锚点时，内容退回原处渲染，功能
 * 不受影响。
 *
 * @param {object} props - 组件属性
 * @param {object} props.children - 区块内容
 * @returns {object} React 元素
 */
function SidebarPlacement(props) {
  const anchorRef = useRef(null)
  const [container, setContainer] = useState(null)

  useEffect(() => {
    const anchor = anchorRef.current
    if (anchor === null) return undefined
    const root = findSidebarRoot(anchor)
    if (root === null) return undefined
    const nav = root.querySelector('nav')
    if (nav === null) return undefined
    const spot = placementSpot(root, nav)
    if (spot === null) return undefined
    const host = document.createElement('div')
    host.setAttribute('data-dsh-leader-agent-projects', '')
    host.style.flex = 'none'
    spot.parent.insertBefore(host, spot.before)
    setContainer(host)
    return () => {
      host.remove()
      setContainer(null)
    }
  }, [])

  return createElement(
    'div',
    // 锚点自身不参与布局：内容移到宿主容器后，锚点只剩一个定位点；宿主结构变了
    // 导致没移成时，内容就落回这个锚点里，仍然可见。
    { ref: anchorRef, style: { display: 'contents' } },
    container === null ? props.children : createPortal(props.children, container),
  )
}
