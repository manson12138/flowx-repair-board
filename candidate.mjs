import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BoardError, requireBoard, ticketId } from './board.mjs'
import { repositoryRoot } from './comparison.mjs'

const execute = promisify(execFile)
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

const sourcePath = /^(?:[\w-]+\/)*src\/[\w-]+\/(?:java|kotlin|res)\/(?:[\w-]+\/)*[\w.-]+\.(?:kt|java|xml)$/

// 只接收既有 Android 源文件的原文替换。所有位置相对同一基线解析，拒绝歧义、重叠和跨文件指令。
export function sourceEdits(edits) {
  requireBoard(Array.isArray(edits) && edits.length > 0 && edits.length <= 24, '候选修改数量不符，请人工核对')
  const files = new Map()
  for (const edit of edits) {
    const { path, before, after } = edit ?? {}
    requireBoard(typeof path === 'string' && path.length <= 500 &&
      sourcePath.test(path) &&
      typeof before === 'string' && before.trim() && typeof after === 'string' && before !== after &&
      !/[\x00\r]/.test(before + after) && !/RB_DIAG_/i.test(after), '仅支持已跟踪的 Android 源码精确替换，请核对路径或临时日志')
    if (!files.has(path)) files.set(path, [])
    files.get(path).push({ before, after })
  }
  return files
}

export function replaceSource(text, edits) {
  const changes = edits.map(({ before, after }) => {
    const start = text.indexOf(before)
    requireBoard(start >= 0 && start === text.lastIndexOf(before), '原文缺失或不唯一，未生成候选')
    return { start, end: start + before.length, after }
  }).sort((a, b) => b.start - a.start)
  let limit = text.length
  for (const { start, end, after } of changes) {
    requireBoard(end <= limit, '候选修改范围重叠')
    text = text.slice(0, start) + after + text.slice(end)
    limit = start
  }
  requireBoard(text.trim() && !text.includes('\0') && !/RB_DIAG_/i.test(text), '不能清空文件或替换二进制内容')
  return text
}

// 索引独立于用户的暂存区。提交对象先不挂引用，只有最后一次工单复核通过才发布到独立命名空间。
export async function prepareCandidate(ctx, scope, id, batch, reply, signal) {
  const files = sourceEdits(reply.edits)
  const root = () => repositoryRoot(ctx, scope.local, scope.project, id)
  const cwd = root()
  const base = reply.base
  requireBoard(typeof base === 'string' && oid.test(base) && /^[a-f0-9-]{36}$/.test(batch), '缺少候选基线或批次')
  const ref = 'refs/repair-board/' + ticketId(scope.project) + '/' + ticketId(id) + '/' + batch
  return withTemporaryIndex(cwd, signal, async git => {
    async function checkBase() {
      requireBoard(root() === cwd && (await git(['rev-parse', 'HEAD'])).trim() === base, '仓库或基线已变化，请重新核对')
    }
    await checkBase()
    requireBoard((await git(['rev-parse', '--show-prefix'])).trim() === '', '请绑定仓库根目录')
    await git(['read-tree', base])
    for (const [path, changes] of files) {
      const entry = await git(['ls-tree', base, '--', path])
      const blob = /^100644 blob ([a-f0-9]+)\t/.exec(entry)?.[1]
      requireBoard(blob && oid.test(blob), '只能修改基线中的普通源码文件')
      const original = await git(['cat-file', 'blob', blob])
      const content = replaceSource(original, changes)
      const hash = (await git(['hash-object', '-w', '--stdin'], content)).trim()
      requireBoard(oid.test(hash) && hash !== blob, '候选未产生有效变化')
      if (reply.verification) requireBoard(reply.hashes?.[path] === hash, '复测文件与候选内容不一致')
      await git(['update-index', '--cacheinfo', '100644', hash, path])
    }
    if (reply.verification) requireBoard(Object.keys(reply.hashes).length === files.size, '复测涉及其他文件')
    await git(['diff', '--cached', '--check', base, '--'])
    const tree = (await git(['write-tree'])).trim()
    requireBoard(oid.test(tree), '候选目录不完整')
    const commit = (await git(['commit-tree', tree, '-p', base, '-m', 'fix: TAPD #' + id + ' (' + batch.slice(0, 8) + ')'])).trim()
    requireBoard(oid.test(commit), '候选提交未生成')
    return { commit, base, ref, async publish(check) {
      await checkBase()
      check()
      // 原子创建，不覆盖已有引用。提交期间不因中断而丢失成功回执。
      await git(['update-ref', '--stdin'], ['start', 'verify HEAD ' + base,
        'create ' + ref + ' ' + commit, 'prepare', 'commit', ''].join('\n'), true)
    } }
  })
}

// 候选和批量集成都使用一次性索引。清理完成后仅允许通过引用事务发布结果。
async function withTemporaryIndex(cwd, signal, work) {
  const dir = await mkdtemp(join(tmpdir(), 'repair-index-'))
  async function git(args, input, publish = false) {
    signal.throwIfAborted()
    try {
      const task = execute('git', ['--no-pager', '--no-replace-objects', '--literal-pathspecs', ...args], {
        cwd, signal: publish ? undefined : signal, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'buffer',
        env: { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
          ...(!publish && { GIT_INDEX_FILE: join(dir, 'index') }),
          GIT_AUTHOR_NAME: 'Repair Board', GIT_COMMITTER_NAME: 'Repair Board',
          GIT_AUTHOR_EMAIL: 'repair@example.invalid', GIT_COMMITTER_EMAIL: 'repair@example.invalid' },
      })
      const written = new Promise((resolve, reject) => {
        task.child.stdin.once('error', reject)
        task.child.stdin.end(input, resolve)
      })
      const [{ stdout }] = await Promise.all([task, written])
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout)
    } catch {
      signal.throwIfAborted()
      throw new BoardError('本地 Git 操作未完成，请核对仓库、文件、候选引用及集成分支')
    }
  }
  try {
    return await work(git)
  } finally {
    try { await rm(dir, { recursive: true }) }
    catch { throw new BoardError('临时索引清理失败，已停止发布，请核实临时目录') }
  }
}

// 仅组合共同基线下互不重叠的修改。比较原始对象和模式，避免上下文匹配将改动套用到错误位置。
export async function prepareIntegration(ctx, scope, rows, signal, preview = false) {
  const { local, project } = scope
  const root = () => repositoryRoot(ctx, local, project, rows[0].id)
  const cwd = root()
  const base = rows[0].base
  requireBoard(oid.test(base) && rows.every(row => row.base === base && oid.test(row.commit) &&
    row.ref.startsWith('refs/repair-board/' + ticketId(project) + '/' + ticketId(row.id) + '/') &&
    /^[a-f0-9-]{36}$/.test(row.ref.split('/').at(-1)) && row.ref.split('/').length === 5),
  '请只选择同一基线的本地候选')
  const branch = 'repair-board/' + project + '/' + rows[0].commit.slice(0, 12)
  return withTemporaryIndex(cwd, signal, async git => {
    requireBoard((await git(['rev-parse', '--show-prefix'])).trim() === '' &&
      (await git(['rev-parse', 'HEAD'])).trim() === base, '当前分支基线与所选候选不同，请先核对')
    const changes = (before, after) => git(['diff-tree', '-r', '--raw', '--no-abbrev', '--no-renames',
      '--ignore-submodules=none', '--no-commit-id', '-z', before, after, '--'])
    const files = new Map()
    const inspected = []
    // 预览只读取对象，按路径收集全部关联工单。正式集成重新生成清单，不信任页面上次的检查。
    for (const { id, ref, commit } of rows) {
      requireBoard((await git(['rev-list', '--parents', '-n', '1', commit, '--'])).trim() === commit + ' ' + base &&
        (await git(['rev-parse', '--verify', ref])).trim() === commit, '候选引用或父提交已变化，请重新审阅')
      const delta = await changes(base, commit)
      const edits = []
      const parts = delta.split('\0')
      requireBoard(parts.pop() === '' && parts.length >= 2 && parts.length <= 48 && parts.length % 2 === 0, '候选文件清单异常')
      for (let i = 0; i < parts.length; i += 2) {
        const blob = /^:100644 100644 [a-f0-9]+ ([a-f0-9]+) M$/.exec(parts[i])?.[1]
        const path = parts[i + 1]
        requireBoard(blob && oid.test(blob) && sourcePath.test(path), '仅能集成已审阅的普通源码修改')
        if (!files.has(path)) files.set(path, [])
        files.get(path).push(id)
        edits.push({ path, blob })
      }
      inspected.push({ id, ref, commit, edits, delta })
    }
    const conflicts = [...files].filter(([, ids]) => ids.length > 1).map(([path, ids]) => ({ path, ids }))
    if (preview) {
      requireBoard(root() === cwd, '本地项目绑定已变更')
      const shared = new Set(conflicts.flatMap(item => item.ids))
      return { conflicts, independent: rows.map(row => row.id).filter(id => !shared.has(id)) }
    }
    requireBoard(!conflicts.length, '所选工单修改了同一文件，请先检查重叠范围')
    const entries = []
    const transaction = ['start', 'verify HEAD ' + base]
    await git(['read-tree', base])
    let tip = base
    for (const { id, ref, commit, edits, delta } of inspected) {
      for (const { path, blob } of edits) await git(['update-index', '--cacheinfo', '100644', blob, path])
      const tree = (await git(['write-tree'])).trim()
      requireBoard(oid.test(tree), '集成目录不完整')
      const integrated = tip === base ? commit :
        (await git(['commit-tree', tree, '-p', tip, '-m', 'fix: TAPD #' + id + ' (' + commit.slice(0, 12) + ')'])).trim()
      requireBoard(oid.test(integrated) && await changes(tip, integrated) === delta, '集成结果与候选内容不一致')
      transaction.push('verify ' + ref + ' ' + commit, 'create refs/repair-board-integrations/' + commit + ' ' + integrated)
      entries.push({ id, commit, integrated })
      tip = integrated
    }
    // 一次事务同时核对基线、候选和去重引用。窗口重复操作或进程中断均不能覆盖已有分支。
    transaction.push('create refs/heads/' + branch + ' ' + tip, 'prepare', 'commit', '')
    return { branch, entries, async publish(check) {
      requireBoard(root() === cwd, '本地项目绑定已变更')
      check()
      await git(['update-ref', '--stdin'], transaction.join('\n'), true)
    } }
  })
}
