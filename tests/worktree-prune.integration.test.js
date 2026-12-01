import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const PRUNE = fileURLToPath(new URL('../scripts/worktree-prune.mjs', import.meta.url))
const WIN32 = { skip: process.platform !== 'win32' }

const HOLDER_READY_TIMEOUT_MS = 10_000
const OUTPUT_SNIPPET_LIMIT = 400

/**
 * 等 cwd holder 报 ready；超时/早退要带已收到的输出，避免只剩测试级超时。
 *
 * @param {import('node:child_process').ChildProcess} holder - 已 spawn 的子进程
 * @param {number} [timeoutMs] - 等待上限
 * @returns {Promise<void>} ready 时兑现
 */
function waitForHolderReady(holder, timeoutMs = HOLDER_READY_TIMEOUT_MS) {
  let stdout = ''
  let stderr = ''
  let settled = false
  const snippet = (text) => JSON.stringify(text.slice(-OUTPUT_SNIPPET_LIMIT))
  return new Promise((resolve, reject) => {
    let timer
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const fail = (reason) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`${reason}；stdout=${snippet(stdout)} stderr=${snippet(stderr)}`))
    }
    holder.stdout.on('data', (chunk) => {
      stdout += chunk
      if (stdout.includes('ready')) finish()
    })
    holder.stderr.on('data', (chunk) => { stderr += chunk })
    timer = setTimeout(() => fail(`等待 cwd holder ready 超时（${timeoutMs}ms）`), timeoutMs)
    holder.once('error', (error) => fail(`cwd holder 启动失败：${error.message}`))
    holder.once('close', (code, signal) => fail(`cwd holder 在 ready 前退出（code=${code}, signal=${signal}）`))
  })
}

test('cwd holder ready 超时的错误带输出片段', async () => {
  const holder = new EventEmitter()
  holder.stdout = new EventEmitter()
  holder.stderr = new EventEmitter()
  const pending = waitForHolderReady(holder, 0)
  holder.stdout.emit('data', Buffer.from('部分输出'))
  holder.stderr.emit('data', Buffer.from('启动失败'))
  await assert.rejects(pending, (error) => {
    assert.match(error.message, /等待 cwd holder ready 超时（0ms）/)
    assert.match(error.message, /stdout="部分输出"/)
    assert.match(error.message, /stderr="启动失败"/)
    return true
  })
})

/**
 * 在夹具仓库里跑 git。显式关掉换行转换：本机全局 `core.autocrlf=true` 会让
 * `git add` 对 LF 文件告警，噪声混进父进程 stderr，污染 `npm run check` 输出。
 *
 * stderr 一律捕获：`git worktree add` 成功时会打印 `Preparing worktree`，失败时
 * 它的 stderr 才是诊断材料；交给 execFileSync 抛错即可。
 *
 * @param {string} repo - 仓库目录
 * @param {string[]} args - git 子命令与参数
 * @returns {string} stdout
 */
function git(repo, args) {
  try {
    return execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
    throw new Error(`git ${args.join(' ')} 失败${stderr === '' ? '' : `：\n${stderr}`}`, { cause: error })
  }
}

/**
 * 造一个临时仓库：main 上一条已合并的分支 worktree，根部与 `.dev` 里各有一个
 * 指向共享 node_modules 的 junction。
 *
 * @param {import('node:test').TestContext} t - 用例上下文，负责清理临时目录
 * @returns {{ repo: string, shared: string, worktree: string, stash: string }} 路径
 */
function makeFixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'dsh-worktree-prune-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  const shared = join(base, 'shared', 'node_modules')
  const worktree = join(repo, '.worktrees', 'wt-int')
  const stash = join(repo, '.worktrees', '.dev-stash-wt-int')
  mkdirSync(join(shared, 'esbuild'), { recursive: true })
  writeFileSync(join(shared, 'esbuild', 'marker.txt'), 'marker')
  mkdirSync(repo, { recursive: true })
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.dev/\n.worktrees/\n')
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  mkdirSync(join(repo, '.worktrees'), { recursive: true })
  git(repo, ['worktree', 'add', worktree, '-b', 'feature/int'])
  symlinkSync(shared, join(worktree, 'node_modules'), 'junction')
  mkdirSync(join(worktree, '.dev', 'home', 'profiles', 'web', 'node_modules'), { recursive: true })
  writeFileSync(join(worktree, '.dev', 'home', 'session.json'), '{}')
  symlinkSync(shared, join(worktree, '.dev', 'home', 'profiles', 'web', 'node_modules', 'esbuild'), 'junction')
  return { repo, shared, worktree, stash }
}

/**
 * @param {string} repo - 临时仓库
 * @returns {import('node:child_process').SpawnSyncReturns<string>} prune 结果
 */
function runPrune(repo, extraArgs = []) {
  return spawnSync(process.execPath, [PRUNE, 'wt-int', '--apply', ...extraArgs], { cwd: repo, encoding: 'utf8' })
}

test('win32 上 prune --apply 先拆 junction，共享依赖不被跟穿', WIN32, (t) => {
  const { repo, shared, worktree } = makeFixture(t)
  const result = runPrune(repo)
  assert.equal(result.status, 0, `prune 失败:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /\[已删\] wt-int/)
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被 git 跟穿删除')
  assert.equal(existsSync(worktree), false, 'worktree 目录没有删掉')
  assert.deepEqual(
    readdirSync(join(repo, '.worktrees')).filter((name) => name.startsWith('.dev-stash-')),
    [],
    '.dev 暂存目录没有清掉',
  )
})

test('远端分支已被自动删除时 prune 视为达成', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-worktree-prune-remote-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  const worktree = join(repo, '.worktrees', 'wt-int')
  const remote = join(base, 'remote.git')
  mkdirSync(join(repo, '.worktrees'), { recursive: true })
  mkdirSync(remote, { recursive: true })
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])
  git(repo, ['worktree', 'add', worktree, '-b', 'feature/int'])
  git(remote, ['init', '--bare', '-q'])
  git(repo, ['remote', 'add', 'origin', remote])
  git(repo, ['push', '-q', 'origin', 'main'])

  const result = runPrune(repo, ['--delete-remote'])
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.status, 0, `prune 失败:\n${output}`)
  assert.match(result.stdout, /\[远端已无\] feature\/int/)
  assert.doesNotMatch(result.stdout, /\[远端未删\]/)
  assert.doesNotMatch(result.stderr, /远端分支还在/)
  assert.match(result.stdout, /\[已删\] wt-int/)
  assert.equal(existsSync(worktree), false, 'worktree 目录没有删掉')

  // 非「远端引用已不存在」的删除失败仍要报错，不能一起吞掉。
  git(repo, ['worktree', 'add', '-q', worktree, '-b', 'feature/int'])
  const failed = runPrune(repo, ['--delete-remote', '--remote', 'missing'])
  const failedOutput = `${failed.stdout}\n${failed.stderr}`
  assert.equal(failed.status, 1, `prune 应以非零退出:\n${failedOutput}`)
  assert.match(failedOutput, /\[失败\] 删除远端 feature\/int/)
  assert.match(failedOutput, /远端分支可能还在/)
  assert.doesNotMatch(failedOutput, /\[远端已无\]/)
})

test('win32 上活 PID + 旧 startedAt 的锁不会被回收', WIN32, (t) => {
  const { repo, shared, worktree } = makeFixture(t)
  const lock = join(repo, '.worktrees', '.prune.lock')
  // 活着的持有者即使跑了超过 TTL，也不能被另一个 prune 抢锁
  writeFileSync(lock, JSON.stringify({
    pid: process.pid,
    token: 'test-holder',
    startedAt: Date.now() - 60 * 60 * 1000,
  }))
  const result = runPrune(repo)
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.status, 1, `持锁时没有退出:\n${output}`)
  assert.match(output, /另一个 prune 正在运行/)
  assert.equal(existsSync(worktree), true, '持锁时仍然动了 worktree')
  assert.equal(readlinkSync(join(worktree, 'node_modules')), shared, '持锁时拆了链接')
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '持锁时删了共享依赖')
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'test-holder', '锁被回收了')
})

test('win32 上回收 stale 锁后继续', WIN32, (t) => {
  const { repo, shared, worktree } = makeFixture(t)
  const lock = join(repo, '.worktrees', '.prune.lock')
  writeFileSync(lock, JSON.stringify({ pid: 999999, token: 'stale', startedAt: Date.now() - 60 * 60 * 1000 }))
  const result = runPrune(repo)
  assert.equal(result.status, 0, `回收 stale 锁失败:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /\[已删\] wt-int/)
  assert.equal(existsSync(worktree), false, 'worktree 没有删掉')
  assert.equal(existsSync(lock), false, 'stale 锁没有清掉')
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被跟穿删除')
})

test('win32 上 prune --apply 接管手动留下的 .dev 暂存', WIN32, (t) => {
  const { repo, shared, worktree, stash } = makeFixture(t)
  renameSync(join(worktree, '.dev'), stash)
  const result = runPrune(repo)
  assert.equal(result.status, 0, `prune 失败:\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /\[已删\] wt-int/)
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被 git 跟穿删除')
  assert.equal(existsSync(worktree), false, 'worktree 目录没有删掉')
  assert.equal(existsSync(stash), false, '.dev 暂存没有清掉')
})

test('win32 上 remove 失败时按原 target 恢复链接', WIN32, (t) => {
  const { repo, shared, worktree } = makeFixture(t)
  git(repo, ['worktree', 'lock', worktree])
  const result = runPrune(repo)
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.status, 0, `prune 异常退出:\n${output}`)
  assert.match(output, /git worktree remove 失败/)
  assert.match(output, /node_modules 链接已恢复/)
  assert.equal(existsSync(worktree), true, '失败的 worktree 没有被保留')
  assert.equal(readlinkSync(join(worktree, 'node_modules')), shared, '链接 target 被改写')
  assert.equal(existsSync(join(worktree, '.dev', 'home', 'session.json')), true, '.dev 没有挪回')
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被跟穿删除')
  assert.equal(existsSync(join(repo, '.worktrees', '.dev-stash-wt-int')), false, '暂存没有清掉')
  assert.equal(existsSync(join(repo, '.worktrees', '.prune.lock')), false, 'prune 锁没有释放')
})

test('win32 上 remove 失败且 git 已注销时提示目录与分支', WIN32, async (t) => {
  const { repo, shared, worktree } = makeFixture(t)
  // 让一个进程把 worktree 作为 cwd：Windows 删不掉仍被当作 cwd 的目录，git 会
  // 先注销登记、再在删目录时失败，稳定复现 S2 分支。
  // 子进程先报 ready，确认它已经把 worktree 固定成 cwd；不用固定 500ms 猜。
  const holder = spawn(process.execPath, [
    '-e',
    "process.stdout.write('ready'); setTimeout(() => {}, 60000)",
  ], {
    cwd: worktree,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    await waitForHolderReady(holder)
    const result = runPrune(repo)
    const output = `${result.stdout}\n${result.stderr}`
    assert.equal(result.status, 0, `prune 异常退出:\n${output}`)
    assert.match(output, /\[失败\] wt-int/)
    assert.match(output, /git 已注销该 worktree/)
    assert.match(output, /重跑 prune 不会处理/)
    assert.match(output, /手工删除目录/)
    assert.match(output, /分支 feature\/int 仍在/)
    assert.match(output, /git branch -D feature\/int/)
    assert.equal(existsSync(worktree), true, 'worktree 目录应当保留')
    assert.equal(existsSync(join(worktree, '.dev', 'home', 'session.json')), true, '.dev 没有挪回')
    assert.equal(existsSync(join(worktree, 'node_modules')), false, '注销后不应恢复链接')
    assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被跟穿删除')
    assert.match(
      git(repo, ['branch', '--list', 'feature/int']),
      /feature\/int/,
      '注销后分支应当保留',
    )
  } finally {
    holder.kill()
    if (holder.exitCode === null && holder.signalCode === null) {
      await new Promise((resolve) => holder.once('close', resolve))
    }
  }
})

test('win32 上 .dev 与暂存同时存在时拒绝且两边都在', WIN32, (t) => {
  const { repo, shared, worktree, stash } = makeFixture(t)
  mkdirSync(join(stash, 'home'), { recursive: true })
  writeFileSync(join(stash, 'home', 'stash.json'), '{}')
  const result = runPrune(repo)
  const output = `${result.stdout}\n${result.stderr}`
  assert.equal(result.status, 0, `prune 异常退出:\n${output}`)
  assert.match(output, /\[失败\] wt-int/)
  assert.match(output, /同时存在/)
  assert.equal(existsSync(join(worktree, '.dev', 'home', 'session.json')), true, '.dev 被删了')
  assert.equal(existsSync(join(stash, 'home', 'stash.json')), true, '暂存被删了')
  assert.equal(lstatSync(join(worktree, 'node_modules')).isSymbolicLink(), true, 'worktree 的链接被拆了')
  assert.equal(existsSync(join(shared, 'esbuild', 'marker.txt')), true, '共享依赖被跟穿删除')
})
