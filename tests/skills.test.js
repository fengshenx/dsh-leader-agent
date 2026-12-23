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

test('初始化骨架默认只含 dev 与 review 两个槽位', async () => {
  const text = await readFile(join(skillsRoot, 'init-leader-agent', 'references', 'SLOTS.md'), 'utf8')
  assert.match(text, /^slots:\n  dev:/m)
  assert.match(text, /^## review$/m)
  assert.doesNotMatch(text, /^## discuss$/m)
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

test('工作记录模板覆盖开发到清理并只收文字', async () => {
  const template = await readInitFile('references/worklog.md')
  for (const heading of ['任务与验收', '分支与工作区', '开发', '审核', '合并', '清理']) {
    assert.match(template, new RegExp('^## ' + heading + '$', 'm'))
  }
  for (const field of ['验收标准', '基线', '改动摘要', '验证命令与读数', '阻断项', '返工与复审', '合并提交', 'worktree 移除结果', '分支删除结果', 'worklog 保留']) {
    assert.ok(template.includes(field), '模板缺字段：' + field)
  }
  assert.equal((template.match(/^- 授权：/gm) ?? []).length, 2, '合并与清理各需一条授权记录')
  assert.match(template, /由 leader 独占维护/)
  assert.match(template, /每阶段完成即更新/)
  assert.match(template, /保留历次审核轮次/)
  assert.match(template, /不贴大段原始日志/)
  const skill = await readInitFile('SKILL.md')
  for (const forbidden of ['截图', '二进制', '压缩包', '构建产物', '依赖', '源码副本', 'worktree 副本', '大段原始日志']) {
    assert.ok(skill.includes(forbidden), 'SKILL 应禁止保存：' + forbidden)
  }
})

test('worklogs 只由 leader 维护，简报给绝对路径与基线', async () => {
  const [skill, leader, conventions] = await Promise.all([
    readInitFile('SKILL.md'),
    readInitFile('references/LEADER.md'),
    readInitFile('references/conventions.md'),
  ])
  assert.match(skill, /worklogs\/[^\n]*只由 leader 写入/)
  assert.match(skill, /worker 与 reviewer 不写 worklog/)
  assert.match(skill, /绝对 worktree 路径、绝对 worklog 路径、分支与基线/)
  assert.match(leader, /worklogs\/[^\n]*由 leader 独占维护/)
  assert.match(leader, /绝对 worktree 路径、绝对 worklog 路径、分支与基线/)
  assert.match(conventions, /worklogs\/[^\n]*由 leader 独占写入/)
  assert.match(conventions, /worker 与 reviewer 不写 worklog/)
})

test('worktree 清理要求四步完成与授权，阻塞时保留并留 worklog', async () => {
  const [skill, leader, conventions] = await Promise.all([
    readInitFile('SKILL.md'),
    readInitFile('references/LEADER.md'),
    readInitFile('references/conventions.md'),
  ])
  assert.match(skill, /只有开发、审核、合并、清理全部完成且授权齐备/)
  assert.match(skill, /合并获批不等于清理获批/)
  assert.match(skill, /未完成、未合并或被阻塞[^\n]*保留 worktree 与分支/)
  assert.match(skill, /不得因磁盘压力、卡标 done 或开始新任务而提前删除/)
  assert.match(skill, /清理完成后[^\n]*继续保留/)
  assert.match(leader, /开发、审核、合并、清理四步全部完成并取得所需授权/)
  assert.match(leader, /未完成、未合并或被阻塞时保留两者并记录原因/)
  assert.match(leader, /不因磁盘压力、卡标 done 或新任务提前删/)
  assert.match(leader, /清理后保留 worklog/)
  assert.match(conventions, /只有开发、审核、合并、清理四步全部完成且所需授权齐备/)
  assert.match(conventions, /未完成、未合并或被阻塞的任务保留 worktree 与分支并记录原因/)
  assert.match(conventions, /卡标 done、磁盘压力不是提前删除的依据/)
  assert.match(conventions, /清理后 worklog 继续保留/)
})

test('dev 与 review 的目录边界写入 SLOTS 与约定', async () => {
  const [slots, conventions, skill] = await Promise.all([
    readInitFile('references/SLOTS.md'),
    readInitFile('references/conventions.md'),
    readInitFile('SKILL.md'),
  ])
  assert.match(slots, /开工先确认当前目录/)
  assert.match(slots, /git rev-parse --show-toplevel/)
  assert.match(slots, /git branch --show-current/)
  assert.match(slots, /只在分配给自己的/)
  assert.match(slots, /不碰项目根主 checkout、别人的 worktree/)
  assert.match(slots, /只读核验[^\n]*不改代码、不提交/)
  assert.match(slots, /隔离目录/)
  assert.equal((slots.match(/不写[^\n]*worklogs\//g) ?? []).length, 2, 'dev 与 review 都不得写 worklog')
  assert.match(conventions, /dev 唯一可读写、构建与提交的目录/)
  assert.match(conventions, /开工先确认当前目录、git toplevel 与当前分支和简报一致/)
  assert.match(conventions, /reviewer 只读核验，不修代码、不提交/)
  assert.match(conventions, /leader 给的隔离目录/)
  assert.match(skill, /dev 只在自己的 worktree 内读写、构建与提交/)
  assert.match(skill, /review 只读核验，不修代码/)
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
