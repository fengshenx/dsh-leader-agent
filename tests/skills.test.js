import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { SKILLS_DIR } from '../src/host/index.js'
import { createSkillProvider } from '../src/host/skills.js'

const bundleRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const skillsRoot = join(bundleRoot, SKILLS_DIR)

test('发现 bundle 内全部 skill', async () => {
  const provider = createSkillProvider({ skillsRoot, providerName: 'dsh-leader-agent' })
  const candidates = await provider.list()
  const names = candidates.map(candidate => candidate.name).sort()
  assert.deepEqual(names, [
    'doubao-tts', 'e2e-scenarios', 'init-leader-agent', 'leader-mode', 'promo-stills', 'promo-video',
  ])
})

test('候选带可加载的正文与目录资源基址', async () => {
  const provider = createSkillProvider({ skillsRoot, providerName: 'dsh-leader-agent' })
  const candidates = await provider.list()
  const target = candidates.find(candidate => candidate.name === 'leader-mode')
  assert.ok(target, 'leader-mode 应被发现')
  assert.equal(target.source, 'bundled')
  assert.equal(target.provider, 'dsh-leader-agent')
  assert.equal(target.resourceBase.kind, 'directory')

  const definition = await provider.get(target)
  assert.ok(definition)
  assert.match(definition.content, /编排 playbook/)
  assert.doesNotMatch(definition.content, /^\s*---\s*$/m)
})

test('初始化骨架默认只声明 dev 槽位并含自查职责', async () => {
  const text = await readFile(join(skillsRoot, 'init-leader-agent', 'references', 'SLOTS.md'), 'utf8')
  assert.match(text, /^slots:\n  dev:/m)
  assert.doesNotMatch(text, /^  review:/m)
  assert.match(text, /^## dev$/m)
  assert.doesNotMatch(text, /^## (?:review|discuss)$/m)
  assert.match(text, /实现后按审查判据自查/)
  assert.match(text, /对抗探针/)
  assert.match(text, /自行修复/)
  assert.match(text, /独立审核是可选路径/)
})

test('未知候选返回 undefined', async () => {
  const provider = createSkillProvider({ skillsRoot, providerName: 'dsh-leader-agent' })
  const definition = await provider.get({ locator: { directory: '/nonexistent' } })
  assert.equal(definition, undefined)
})

test('候选的 locator 不是目录描述时 get 返回 undefined', async () => {
  const provider = createSkillProvider({ skillsRoot, providerName: 'dsh-leader-agent' })
  assert.equal(await provider.get({ locator: null }), undefined)
  assert.equal(await provider.get({}), undefined)
})

test('目录里没有 SKILL.md 时跳过，不当作 skill', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-leader-agent-skills-'))
  try {
    await mkdir(join(root, 'empty-skill'), { recursive: true })
    const provider = createSkillProvider({ skillsRoot: root, providerName: 'dsh-leader-agent' })
    assert.deepEqual(await provider.list(), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('bundle skill 的相对链接都落在 .agents/skills 内', async () => {
  const provider = createSkillProvider({ skillsRoot, providerName: 'dsh-leader-agent' })
  const candidates = await provider.list()
  assert.ok(candidates.length > 0, '应至少发现一个 bundle skill')
  const { access } = await import('node:fs/promises')
  const links = []
  for (const candidate of candidates) {
    const definition = await provider.get(candidate)
    for (const match of definition.content.matchAll(/\]\(([^)]+)\)/g)) {
      if (!match[1].startsWith('http')) links.push({ candidate, link: match[1] })
    }
  }
  assert.ok(links.length > 0, 'bundle skill 应有相对链接')
  for (const { candidate, link } of links) {
    const resolved = resolve(candidate.resourceBase.path, link.split('#')[0])
    const inside = relative(skillsRoot, resolved)
    // 随包发布的 skill 只能引用包内文件；包里的 docs/ 与 .agents/notes/ 不存在。
    assert.ok(
      !inside.startsWith('..') && !isAbsolute(inside),
      `${candidate.name}: 链接 ${link} 解析到 ${resolved}，越出 ${skillsRoot}`,
    )
    await access(resolved)
  }
})

test('skillsRoot 不可读时返回空候选并告警', async () => {
  const warnings = []
  const provider = createSkillProvider({
    skillsRoot: join(bundleRoot, 'missing-skills'),
    providerName: 'dsh-leader-agent',
    logger: message => warnings.push(message),
  })
  assert.deepEqual(await provider.list(), [])
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /missing-skills/)
})

test('package.json 的 files 覆盖宿主读取的 skillsRoot', async () => {
  const manifest = JSON.parse(await readFile(join(bundleRoot, 'package.json'), 'utf8'))
  assert.ok(Array.isArray(manifest.files), 'package.json 应有 files 白名单')
  const skillsDir = relative(bundleRoot, skillsRoot).split(sep).join('/')
  const files = await listFiles(skillsRoot)
  assert.ok(files.length > 0, `${skillsDir} 下应能找到 skill 文件`)
  for (const file of files) {
    assert.ok(
      filesInclude(`${skillsDir}/${file}`, manifest.files),
      `package.json 的 files 漏了 ${skillsDir}/${file}：装机后该 skill 静默失效`,
    )
  }
})

const initSkillDir = join(skillsRoot, 'init-leader-agent')

async function readInitFile(path) {
  return readFile(join(initSkillDir, path), 'utf8')
}

async function readWorklogNote() {
  return readFile(join(bundleRoot, '.agents', 'notes', 'implemented', 'process', '2026-12-23-init-leader-worklogs.md'), 'utf8')
}

function markdownSection(text, heading) {
  const marker = `## ${heading}\n`
  const start = text.indexOf(marker)
  assert.notEqual(start, -1, `缺少章节：${heading}`)
  const rest = text.slice(start + marker.length)
  const next = rest.search(/^## /m)
  return next === -1 ? rest : rest.slice(0, next)
}

function findLine(text, pattern, label) {
  const line = text.split('\n').find(candidate => pattern.test(candidate))
  assert.ok(line, `${label} 缺少匹配 ${pattern}`)
  return line
}

function assertInOrder(line, stages, label) {
  let last = -1
  for (const [stage, pattern] of stages) {
    const match = pattern.exec(line)
    assert.ok(match, `${label} 缺少阶段：${stage}`)
    assert.ok(match.index > last, `${label} 的阶段顺序错误：${stage}`)
    last = match.index
  }
}

const cleanupStages = [
  ['开发、审核、合并完成', /开发、(?:审核|自查)、合并(?:均)?完成/],
  ['另行取得清理授权', /另行取得清理授权/],
  ['移除 worktree', /移除[^\n]{0,10}worktree/],
  ['删除任务分支', /删除[^\n]{0,10}分支/],
  ['写入 worklog', /(?:写入|记入)[^\n]{0,30}worklog|worklog[^\n]{0,20}(?:写入|记入|记录)/],
]

function assertCleanupOrder(line, label) {
  assertInOrder(line, cleanupStages, label)
}

function assertCleanupSequence(text, label) {
  const line = findLine(text, /另行取得清理授权/, label)
  assertCleanupOrder(line, label)
  assert.match(text, /合并获批不等于清理获批/, `${label} 应说明合并获批不等于清理获批`)
  assert.match(text, /未取得清理授权或清理未完成[^\n]{0,12}保留[^\n]{0,16}worktree 与分支/, `${label} 应说明未获授权或未完成时保留 worktree 与分支`)
  assert.match(text, /worklog[^\n]{0,40}继续保留/, `${label} 应说明清理后继续保留 worklog`)
  assert.doesNotMatch(text, /开发、审核、合并、清理[^\n]{0,60}(?:才|后)[^\n]{0,60}(?:移除|删除)/, `${label} 不得把清理列为清理的前置条件`)
}

test('init-leader-agent 只补缺失工作目录并保留已有内容', async () => {
  const text = await readInitFile('SKILL.md')
  assert.match(text, /只创建缺失的/)
  assert.match(text, /已有目录保留/)
  assert.match(text, /重复执行[^。]*不得清空/)
  assert.match(text, /初始化为空目录/)
  assert.match(text, /非 git 项目[^\n]*git init/)
  assert.match(text, /不自动改[^\n]*\.gitignore/)
  assert.match(text, /不为不存在的任务预建 worktree 或分支/)
})

test('工作记录模板覆盖开发到清理，记录申请审批、被拒重试与失败结果', async () => {
  const template = await readInitFile('references/worklog.md')
  for (const heading of ['任务与验收', '分支与工作区', '开发', '自查', '合并', '清理']) {
    assert.match(template, new RegExp('^## ' + heading + '$', 'm'))
  }
  for (const field of ['验收标准', '基线', '改动摘要', '验证命令与读数', '阻断项', '返工与重跑', '合并提交', 'worktree 移除结果', '分支删除结果', 'worklog 保留']) {
    assert.ok(template.includes(field), '模板缺字段：' + field)
  }
  const sections = [['合并', markdownSection(template, '合并')], ['清理', markdownSection(template, '清理')]]
  for (const [name, part] of sections) {
    assert.match(part, /^- 申请：.*(?:申请人|时间)/m, `${name} 应记录申请与时间`)
    assert.match(part, /^- 审批：.*批准或拒绝.*来源\/时间或记录标识/m, `${name} 应记录批准或拒绝及来源/时间或记录标识`)
    assert.match(part, /^- 拒绝与重试：/m, `${name} 应保留被拒与重试`)
    assert.match(part, /^- 失败与重试：/m, `${name} 应保留失败与重试`)
    assert.match(part, /结果：<成功或失败/, `${name} 应记录成功或失败`)
    assert.match(part, /^- (?:合并后|清理后)残留：/m, `${name} 应记录残留`)
    assert.match(part, /^- 后续动作：/m, `${name} 应记录后续动作`)
  }
  assert.equal((template.match(/^- 申请：/gm) ?? []).length, 2, '合并与清理各需一条申请记录')
  assert.equal((template.match(/^- 审批：/gm) ?? []).length, 2, '合并与清理各需一条审批记录')
  assert.equal((template.match(/^- 拒绝与重试：/gm) ?? []).length, 2, '合并与清理都保留被拒与重试')
  assert.equal((template.match(/^- 失败与重试：/gm) ?? []).length, 2, '合并与清理都保留失败与重试')
  assert.match(template, /由 leader 独占维护/)
  assert.match(template, /每阶段完成即更新/)
  assert.match(template, /保留历次自查轮次/)
  assert.match(template, /不贴大段原始日志/)
  const skill = await readInitFile('SKILL.md')
  for (const forbidden of ['截图', '二进制', '压缩包', '构建产物', '依赖', '源码副本', 'worktree 副本', '大段原始日志']) {
    assert.ok(skill.includes(forbidden), 'SKILL 应禁止保存：' + forbidden)
  }
})

test('worklogs 只由 leader 维护，并记录申请、审批、失败重试与结果', async () => {
  const [skill, leader, conventions, guide, note] = await Promise.all([
    readInitFile('SKILL.md'),
    readInitFile('references/LEADER.md'),
    readInitFile('references/conventions.md'),
    readFile(join(bundleRoot, 'docs', 'getting-started.md'), 'utf8'),
    readWorklogNote(),
  ])
  assert.match(skill, /worklogs\/[^\n]*只由 leader 写入/)
  assert.match(skill, /worker 不写 worklog/)
  assert.match(skill, /绝对 worktree 路径、绝对 worklog 路径、分支与基线/)
  assert.match(leader, /worklogs\/[^\n]*由 leader 独占维护/)
  assert.match(leader, /绝对 worktree 路径、绝对 worklog 路径、分支与基线/)
  assert.match(conventions, /worklogs\/[^\n]*由 leader 独占写入/)
  assert.match(conventions, /worker 不写 worklog/)
  const docs = [['SKILL', skill], ['LEADER', leader], ['conventions', conventions], ['getting-started', guide], ['Agent Note', note]]
  for (const [label, text] of docs) {
    assert.match(text, /合并与清理[^\n]{0,8}分别记(?:录)?申请、审批/, `${label} 应分别记录合并与清理的申请和审批`)
    for (const token of ['批准或拒绝', '来源/时间或记录标识', '被拒与失败重试', '结果（成功或失败）', '残留与后续动作']) {
      assert.ok(text.includes(token), `${label} 缺少记录内容：${token}`)
    }
  }
})

test('worktree 清理按授权顺序执行，完成后标 done 只是工作流规则', async () => {
  const [skill, leader, conventions, guide, note] = await Promise.all([
    readInitFile('SKILL.md'),
    readInitFile('references/LEADER.md'),
    readInitFile('references/conventions.md'),
    readFile(join(bundleRoot, 'docs', 'getting-started.md'), 'utf8'),
    readWorklogNote(),
  ])
  const docs = [['SKILL', skill], ['LEADER', leader], ['conventions', conventions], ['getting-started', guide], ['Agent Note', note]]
  const workflowDone = /流程上先按约定完成清理并写入 worklog，再[^\n]{0,80}标任务完成；这只是工作流规则，不是运行时强制。/
  for (const [label, text] of docs) {
    assertCleanupSequence(text, label)
    assert.match(text, workflowDone, `${label} 应写明清理后标 done 的工作流顺序，并说明不是运行时强制`)
    assert.doesNotMatch(text, /研发卡|回填 completed|merge 与 cleanup|才可标 done/, `${label} 不应承诺研发卡字段或运行时门禁`)
  }
  const step = findLine(guide, /^6\. \*\*收尾\*\*/, '上手指南第 6 步')
  assertCleanupOrder(step, '上手指南第 6 步')
  assert.match(step, /合并获批不等于清理获批/, '上手指南第 6 步应区分合并与清理授权')
  assert.match(step, workflowDone, '上手指南第 6 步应把 update_card 放在清理和 worklog 之后，并说明只是工作流规则')
  assert.match(step, /update_card\(\{ id, status: 'done' \}\)/, '上手指南第 6 步应保留 update_card 调用')
})

test('dev 与可选 review 的目录边界允许只读参考与工具缓存', async () => {
  const [slots, conventions, skill, guide, note] = await Promise.all([
    readInitFile('references/SLOTS.md'),
    readInitFile('references/conventions.md'),
    readInitFile('SKILL.md'),
    readFile(join(bundleRoot, 'docs', 'getting-started.md'), 'utf8'),
    readWorklogNote(),
  ])
  const docs = [['SLOTS', slots], ['conventions', conventions], ['SKILL', skill], ['getting-started', guide], ['Agent Note', note]]
  for (const [label, text] of docs) {
    assert.match(text, /开工先确认当前目录[^\n]{0,30}git rev-parse --show-toplevel[^\n]{0,30}git branch --show-current/, `${label} 应要求核对 cwd、git toplevel 与当前分支`)
    assert.match(text, /任一不符立即停/, `${label} 应要求不一致立即停报`)
    assert.match(text, /任务源码改动、生成物与提交只落在[^\n]{0,20}worktree/, `${label} 应把任务产物限制在自己的 worktree`)
    assert.match(text, /只读项目根已有文档或记录作参考/, `${label} 应允许只读项目根的文档或记录`)
    assert.match(text, /不得改动(?:项目根)?主 checkout、他人的 worktree 或分支/, `${label} 应禁止改动主 checkout 与他人工作区`)
    assert.match(text, /工具自动维护的临时目录与用户级缓存不属于任务产物/, `${label} 应区分工具缓存与任务产物`)
    assert.match(text, /leader[^\n]{0,120}例外/i, `${label} 应写明 leader 的目录边界例外`)
    assert.doesNotMatch(text, /唯一可读写|只在[^\n]{0,30}内读写|不得读写项目根主 checkout|不碰项目根主 checkout/, `${label} 不应一刀切禁止读取与工具缓存`)
  }
  assert.match(slots, /独立审核是可选路径/)
  assert.equal((slots.match(/不写[^\n]*worklogs\//g) ?? []).length, 1, '默认只声明 dev，模板只保留一条不写 worklog 的约束')
  for (const [label, text] of [['conventions', conventions], ['SKILL', skill], ['getting-started', guide], ['Agent Note', note]]) {
    assert.match(text, /review(?:er)? 只读核验，不修代码、不提交/i, `${label} 应保持 review 只读`)
    assert.match(text, /(?:不写|不得写)[^\n]{0,10}`?worklogs\/`?/, `${label} 应禁止 worker 与 reviewer 写 worklog`)
    assert.match(text, /隔离目录/, `${label} 应限定可选独立审核写盘验证的位置`)
  }
})

test('开工先建 worktree 并读取实际基线，再创建 worklog', async () => {
  const [skill, leader, conventions, guide, note] = await Promise.all([
    readInitFile('SKILL.md'),
    readInitFile('references/LEADER.md'),
    readInitFile('references/conventions.md'),
    readFile(join(bundleRoot, 'docs', 'getting-started.md'), 'utf8'),
    readWorklogNote(),
  ])
  const docs = [['SKILL', skill], ['LEADER', leader], ['conventions', conventions], ['getting-started', guide], ['Agent Note', note]]
  for (const [label, text] of docs) {
    const line = findLine(text, /先[^\n]{0,8}建[^\n]{0,70}任务分支/, label)
    assertInOrder(line, [
      ['先建 worktree 与任务分支', /先[^\n]{0,8}建[^\n]{0,70}任务分支/],
      ['读取实际基线', /(?:读取|记录)[^\n]{0,10}实际基线/],
      ['创建 worklog', /(?:再|然后|最后)[^\n]{0,50}(?:创建|起稿)[^\n]{0,20}worklogs?/],
    ], label)
  }
  const template = await readInitFile('references/worklog.md')
  assert.match(template, /基线：.*实际读取/, 'worklog 基线字段应注明从已建 worktree 实际读取')
  assert.doesNotMatch(skill, /先建[^\n]{0,30}worklogs\/[^\n]{0,40}再建[^\n]{0,30}worktree/, 'SKILL 不应要求先建 worklog 再建 worktree')
})

test('init-leader-agent 的相对链接指向工作记录模板', async () => {
  const skill = await readInitFile('SKILL.md')
  const links = [...skill.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1].split('#')[0])
  const link = links.find(candidate => candidate.endsWith('references/worklog.md'))
  assert.ok(link, 'SKILL.md 应链接到 references/worklog.md')
  const resolved = resolve(initSkillDir, link)
  assert.equal(relative(initSkillDir, resolved).split(sep).join('/'), 'references/worklog.md')
  assert.match(await readFile(resolved, 'utf8'), /^# <任务标题>$/m)
  const guide = await readFile(join(bundleRoot, 'docs', 'getting-started.md'), 'utf8')
  const guideLink = [...guide.matchAll(/\]\(([^)]+)\)/g)].map(match => match[1].split('#')[0]).find(candidate => candidate.endsWith('references/worklog.md'))
  assert.ok(guideLink, '上手指南应链接到工作记录模板')
  assert.equal(resolve(bundleRoot, 'docs', guideLink), resolved)
})

/**
 * 递归列出目录下的文件，返回相对目录的 POSIX 路径。
 * @param {string} directory - 目录绝对路径
 * @param {string} [prefix] - 已累积的相对路径
 * @returns {Promise<string[]>} 相对文件路径
 */
async function listFiles(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) files.push(...await listFiles(join(directory, entry.name), path))
    else files.push(path)
  }
  return files
}

/**
 * npm `files` 的收录语义（npm-packlist 常用子集的复刻）：`**` 跨目录、`*` 只在段内、
 * 整段目录名递归收录其下全部文件、`!` 前缀排除。不模拟 npm 的默认忽略清单——
 * `.agents` 不在其中（实测 `npm pack --dry-run` 含全部 skill 文件），这里守的是
 * `files` 自身是否覆盖 `skillsRoot`。
 * @param {string} path - 相对包根的 POSIX 路径
 * @param {string[]} patterns - `package.json` 的 `files`
 * @returns {boolean} 是否会被打进 tarball
 */
function filesInclude(path, patterns) {
  let included = false
  for (const raw of patterns) {
    const negated = raw.startsWith('!')
    const pattern = (negated ? raw.slice(1) : raw).replace(/^\.\//, '').replace(/\/+$/, '')
    if (matchesPath(path, pattern)) included = !negated
  }
  return included
}

/**
 * 判断文件路径是否命中单个 glob。
 * @param {string} path - 相对包根的 POSIX 路径
 * @param {string} pattern - glob 或目录名
 * @returns {boolean} 是否命中
 */
function matchesPath(path, pattern) {
  if (!/[*?]/.test(pattern)) return path === pattern || path.startsWith(`${pattern}/`)
  const pathSegments = path.split('/')
  const patternSegments = pattern.split('/')
  const matchesAt = (index, patternIndex) => {
    if (patternIndex === patternSegments.length) return index === pathSegments.length
    if (patternSegments[patternIndex] === '**') {
      for (let skip = index; skip <= pathSegments.length; skip += 1) {
        if (matchesAt(skip, patternIndex + 1)) return true
      }
      return false
    }
    if (index === pathSegments.length) return false
    if (!matchesSegment(patternSegments[patternIndex], pathSegments[index])) return false
    return matchesAt(index + 1, patternIndex + 1)
  }
  return matchesAt(0, 0)
}

/**
 * 判断单个路径段是否命中 glob 段（`*` / `?` 不跨 `/`）。
 * @param {string} pattern - glob 段
 * @param {string} segment - 路径段
 * @returns {boolean} 是否命中
 */
function matchesSegment(pattern, segment) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
  return new RegExp(`^${escaped}$`).test(segment)
}
