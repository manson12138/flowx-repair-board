import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname } from 'node:path'
import { promisify } from 'node:util'
import { repeatedFailure } from './client.modules/activity.js'
import { repositoryRoot } from './comparison.mjs'
import { requireBoard } from './board.mjs'

const execute = promisify(execFile)

// 只访问当前宿主环回端口，不接受来自工单或客户端的服务地址。任务详情和工具输出不持久化。
async function agentData(ctx, path, signal, body) {
  const address = ctx.server?.address?.()
  requireBoard(['127.0.0.1','localhost','::1'].includes(address?.host) && Number.isInteger(address.port), '未找到本机任务服务')
  const host = address.host === '::1' ? '[::1]' : '127.0.0.1'
  const response = await fetch('http://' + host + ':' + address.port + '/api/agent/' + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), redirect: 'error',
    headers: { 'x-flowx-agent': '1', 'content-type': 'application/json' },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  })
  requireBoard(response.ok, '宿主任务读取失败')
  return response.json()
}

function belongs(task, prepared, issue) {
  return task?.runId === prepared.run && task.taskKey === prepared.taskKey && task.project === prepared.local &&
    task.worktree === true && !task.followup && !task.undoOf && task.turn && task.chat &&
    task.issue?.app === 'tapd' && task.issue.site === '' && task.issue.kind === 'bug' &&
    task.issue.project === issue.project && task.issue.id === issue.id
}

// 仅观察本次调用的活跃轮次。审批、排队、人工补充、工具进展或任务身份不明确都不能触发自动中断。
export async function failureSample(ctx, prepared, issue, signal) {
  const tasks = await agentData(ctx, 'tasks/issue', signal, issue)
  const active = tasks.filter(task => ['queued','running'].includes(task.status))
  const task = active[0]
  if (active.length !== 1 || !belongs(task, prepared, issue) || task.status !== 'running' || task.waiting || task.workspace?.applying ||
      task.workspace?.candidate || task.workspace?.proposed || task.workspace?.merged || task.turn === prepared.turn || !/^[\w-]+$/.test(task.chat)) return
  const data = await agentData(ctx, 'chats/' + task.chat, signal)
  const turn = data.turns.at(-1)
  if (data.requests?.length !== 0 || turn?.id !== task.turn || turn.chat !== task.chat || !repeatedFailure(turn)) return
  const last = turn.items.at(-1)
  if (last?.type !== 'activity' || last.status !== 'failed') return
  // 保留连续失败段的起点。即使两次采样间又失败多次也能发现循环，成功、人工补充或换命令会重置。
  const ids = new Set()
  let first = last
  for (let i = turn.items.length - 1; i >= 0; i--) {
    const item = turn.items[i]
    if (item.type !== 'activity') break
    if (!item.id || item.status !== 'failed' || item.text !== last.text || item.detail !== last.detail ||
        item.exitCode !== last.exitCode) break
    first = item
    if (ids.has(item.id)) return
    ids.add(item.id)
  }
  if (ids.size < 3) return
  const key = createHash('sha256').update(JSON.stringify([task.chat, task.turn, first.id, last.text, last.detail, last.exitCode])).digest('hex')
  return { key, count: ids.size, last: last.id }
}

// 静止的旧错误不能证明仍在重试。复核时必须看到同段新增的独立失败。每次调用独立观察，迟到的轮询无法取消续聊或影响下一张单。
export function watchFailures(ctx, prepared, issue, signal, report, interval = 5000) {
  const lifetime = new AbortController()
  const reading = AbortSignal.any([signal, lifetime.signal])
  let timer, previous, state
  async function poll() {
    let sample, next
    try {
      sample = await failureSample(ctx, prepared, issue, reading)
      const retry = sample && previous?.key === sample.key && previous.count < sample.count && previous.last !== sample.last
      next = !sample ? 'watching' : retry ? 'repeated' : 'suspected'
    } catch { next = 'unavailable' }
    if (reading.aborted) return
    previous = sample
    if (state !== next) {
      state = next
      try { report(next) } catch { return }
    }
    if (!reading.aborted) timer = setTimeout(poll, interval)
  }
  timer = setTimeout(poll, interval)
  return () => { lifetime.abort(); clearTimeout(timer) }
}

async function missing(path) {
  try { await lstat(path); return false }
  catch (error) { if (error.code === 'ENOENT') return true; throw error }
}

// 只处理宿主登记的独立临时目录。核对真实仓库、分离基线和所有未跟踪内容，拒绝强制清除任何差异。
export async function cleanupWorkspaces(ctx, prepared, issue, current, signal = AbortSignal.timeout(30000)) {
  const { local, calls, run, taskKey } = prepared
  requireBoard(run && taskKey === ['repair', issue.project, issue.id, prepared.batch].join(':') && calls > 0 && !prepared.proposed && !prepared.emulator, '候选、设备或执行记录待人工核实')
  const root = () => repositoryRoot(ctx, local, issue.project, issue.id)
  const cwd = root()
  async function git(dir, ...args) {
    const { stdout } = await execute('git', ['--no-optional-locks', '--no-replace-objects', '-c', 'core.hooksPath=/dev/null',
      '-c', 'core.fsmonitor=false', ...args], { cwd: dir, signal, timeout: 8000, maxBuffer: 512 * 1024,
      env: { PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })
    return stdout.trimEnd()
  }
  async function receipts() {
    current()
    const tasks = await agentData(ctx, 'tasks/issue', signal, issue)
    const rows = tasks.filter(task => belongs(task, prepared, issue))
    requireBoard(tasks.every(task => ['completed','failed','cancelled','interrupted'].includes(task.status) &&
      !task.waiting && !task.workspace?.applying) && rows.length === calls && new Set(rows.map(row => row.turn)).size === calls &&
      (!prepared.turn || rows.some(row => row.turn === prepared.turn)) && rows.every(row =>
        row.workspace?.path && !row.workspace.candidate && !row.workspace.proposed && !row.workspace.merged && !row.workspace.before),
    '缺少完整终态回执，或存在提交和合并线索')
    return rows.map(row => [row.turn, row.workspace])
  }
  const records = await receipts()
  const parent = await realpath(tmpdir())
  const repo = await realpath(await git(cwd, 'rev-parse','--path-format=absolute','--git-common-dir'))
  const registered = async path => (await git(cwd,'worktree','list','--porcelain','-z')).split('\0').includes('worktree ' + path)
  // 先对整组只读核实。只要任意一轮有残留，就不先拆掉其他轮次的现场。
  async function inspect({ path, base, repo: source, cleaned }) {
    requireBoard(source === repo && dirname(path) === parent && /^flowx-agent-[a-zA-Z0-9]{6}$/.test(basename(path)) &&
      path !== cwd && !cwd.startsWith(path + '/') && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base), '工作区来源未确认')
    if (await missing(path)) {
      requireBoard(!await registered(path), '工作区目录已消失但登记仍存在')
      return false
    }
    requireBoard(!cleaned && await realpath(path) === path && await registered(path) &&
      await git(path,'rev-parse','--show-toplevel') === path &&
      await realpath(await git(path,'rev-parse','--path-format=absolute','--git-common-dir')) === repo &&
      await git(path,'rev-parse','--abbrev-ref','HEAD') === 'HEAD' && await git(path,'rev-parse','HEAD') === base,
    '工作区归属或基线已变化')
    const status = await git(path,'status','--porcelain','--untracked-files=all','--ignored','--ignore-submodules=none')
    current()
    requireBoard(!status && root() === cwd, '工作区有残留或项目已变更，请人工核对')
    return true
  }
  const pending = []
  for (const [, ws] of records) if (await inspect(ws)) pending.push(ws)
  let removed = 0
  for (const ws of pending) {
    requireBoard(JSON.stringify(await receipts()) === JSON.stringify(records), '任务回执有变')
    if (!await inspect(ws)) continue
    await git(cwd,'worktree','remove','--',ws.path)
    removed++
  }
  for (const [, { path }] of records) {
    requireBoard(await missing(path) && !await registered(path), '目录或工作区登记仍存在')
  }
  current()
  return { verified: true, count: records.length, removed, message: '已核实 ' + records.length + ' 个工作区的目录和 Git 登记均已移除，本次清理 ' + removed + ' 个。' }
}
