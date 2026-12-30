import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'third-party-license.mjs')
const TARGET = join(ROOT, 'THIRD_PARTY_LICENSE')

/**
 * 跑一次生成脚本。
 * @param {...string} args - 参数
 * @returns {object} spawnSync 结果
 */
function run(...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })
}

test('THIRD_PARTY_LICENSE 与生成脚本同步', () => {
  const result = run('--check')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /校验通过/)
})

test('许可清单列出内联依赖、参考实现与工具', () => {
  const text = readFileSync(TARGET, 'utf8')
  assert.match(text, /blobatar 2\.7\.0（MIT）/)
  assert.match(text, /dsh-session-tabs 0\.1\.6（MIT）/)
  assert.match(text, /Copyright \(c\) 2026 QIN-SMART/)
  assert.match(text, /Copyright \(c\) 2026 Alain/)
  assert.match(text, /\| esbuild \|/)
  assert.match(text, /\| playwright \|/)
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.ok(pkg.files.includes('THIRD_PARTY_LICENSE'), 'THIRD_PARTY_LICENSE 应当进 npm 包')
})

test('未知参数按失败处理', () => {
  const result = run('--nope')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /未知参数/)
})

/**
 * 在临时目录构造最小仓库夹具，复制被测脚本并写入依赖元数据。
 * @param {{ lockedTool: string, installedTool: string }} opts - 夹具版本配置
 * @returns {{ root: string, script: string, cleanup: () => void }} 夹具句柄
 */
function createFixture(opts) {
  const root = mkdtempSync(join(tmpdir(), 'third-party-license-test-'))
  const scriptsDir = join(root, 'scripts')
  mkdirSync(scriptsDir, { recursive: true })
  const script = join(scriptsDir, 'third-party-license.mjs')
  copyFileSync(SCRIPT, script)

  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'fixture-pkg',
    version: '0.1.0',
    files: ['THIRD_PARTY_LICENSE'],
    devDependencies: {
      'demo-bundled': '^1.0.0',
      'demo-tool': '^1.64.1',
    },
  }, null, 2))

  writeFileSync(join(scriptsDir, 'third-party-sources.json'), JSON.stringify({
    version: 1,
    bundled: { 'demo-bundled': '客户端内联依赖夹具。' },
    references: [],
  }, null, 2))

  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    name: 'fixture-pkg',
    version: '0.1.0',
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture-pkg', version: '0.1.0' },
      'node_modules/demo-bundled': { version: '1.0.0', dev: true },
      'node_modules/demo-tool': { version: opts.lockedTool, dev: true },
    },
  }, null, 2))

  const bundledDir = join(root, 'node_modules/demo-bundled')
  mkdirSync(bundledDir, { recursive: true })
  writeFileSync(join(bundledDir, 'package.json'), JSON.stringify({
    name: 'demo-bundled',
    version: '1.0.0',
    license: 'MIT',
    repository: 'https://github.com/example/demo-bundled',
  }))
  writeFileSync(join(bundledDir, 'LICENSE'), 'MIT License\nCopyright 2026 Example\n')

  const toolDir = join(root, 'node_modules/demo-tool')
  mkdirSync(toolDir, { recursive: true })
  writeFileSync(join(toolDir, 'package.json'), JSON.stringify({
    name: 'demo-tool',
    version: opts.installedTool,
    license: 'Apache-2.0',
    repository: 'https://github.com/example/demo-tool',
  }))

  return {
    root,
    script,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('本地 node_modules dev 依赖漂移时 --check 仍以 lockfile 为准且生成命令提示 npm ci', () => {
  const fx = createFixture({ lockedTool: '1.64.1', installedTool: '1.64.1' })
  try {
    assert.equal(spawnSync(process.execPath, [fx.script], { cwd: fx.root, encoding: 'utf8' }).status, 0)

    writeFileSync(join(fx.root, 'node_modules/demo-tool/package.json'), JSON.stringify({
      name: 'demo-tool',
      version: '1.65.2',
      license: 'Apache-2.0',
      repository: 'https://github.com/example/demo-tool',
    }))

    const checkRes = spawnSync(process.execPath, [fx.script, '--check'], { cwd: fx.root, encoding: 'utf8' })
    assert.equal(checkRes.status, 0, checkRes.stderr)

    const genDrifted = spawnSync(process.execPath, [fx.script], { cwd: fx.root, encoding: 'utf8' })
    assert.equal(genDrifted.status, 1)
    assert.match(genDrifted.stderr, /npm ci/)
    assert.match(genDrifted.stderr, /demo-tool/)
    assert.match(readFileSync(join(fx.root, 'THIRD_PARTY_LICENSE'), 'utf8'), /\| demo-tool \| 1\.64\.1 \|/)
  } finally {
    fx.cleanup()
  }
})

test('lockfile 真正升级而清单未更新时 --check 提示运行 npm run licenses 重新生成', () => {
  const fx = createFixture({ lockedTool: '1.64.1', installedTool: '1.64.1' })
  try {
    assert.equal(spawnSync(process.execPath, [fx.script], { cwd: fx.root, encoding: 'utf8' }).status, 0)

    writeFileSync(join(fx.root, 'package-lock.json'), JSON.stringify({
      name: 'fixture-pkg',
      version: '0.1.0',
      lockfileVersion: 3,
      packages: {
        '': { name: 'fixture-pkg', version: '0.1.0' },
        'node_modules/demo-bundled': { version: '1.0.0', dev: true },
        'node_modules/demo-tool': { version: '1.65.2', dev: true },
      },
    }, null, 2))
    writeFileSync(join(fx.root, 'node_modules/demo-tool/package.json'), JSON.stringify({
      name: 'demo-tool',
      version: '1.65.2',
      license: 'Apache-2.0',
      repository: 'https://github.com/example/demo-tool',
    }))

    const checkRes = spawnSync(process.execPath, [fx.script, '--check'], { cwd: fx.root, encoding: 'utf8' })
    assert.equal(checkRes.status, 1)
    assert.match(checkRes.stderr, /npm run licenses/)

    assert.equal(spawnSync(process.execPath, [fx.script], { cwd: fx.root, encoding: 'utf8' }).status, 0)
    assert.match(readFileSync(join(fx.root, 'THIRD_PARTY_LICENSE'), 'utf8'), /\| demo-tool \| 1\.65\.2 \|/)
  } finally {
    fx.cleanup()
  }
})

test('内联依赖本地漂移导致许可正文变化时 --check 提示 npm ci 而非重生成', () => {
  const fx = createFixture({ lockedTool: '1.64.1', installedTool: '1.64.1' })
  try {
    assert.equal(spawnSync(process.execPath, [fx.script], { cwd: fx.root, encoding: 'utf8' }).status, 0)

    writeFileSync(join(fx.root, 'node_modules/demo-bundled/package.json'), JSON.stringify({
      name: 'demo-bundled',
      version: '1.1.0',
      license: 'MIT',
      repository: 'https://github.com/example/demo-bundled',
    }))
    writeFileSync(join(fx.root, 'node_modules/demo-bundled/LICENSE'), 'MIT License\nCopyright 2027 Drifted\n')

    const checkRes = spawnSync(process.execPath, [fx.script, '--check'], { cwd: fx.root, encoding: 'utf8' })
    assert.equal(checkRes.status, 1)
    assert.match(checkRes.stderr, /npm ci/)
    assert.match(checkRes.stderr, /demo-bundled/)
  } finally {
    fx.cleanup()
  }
})
