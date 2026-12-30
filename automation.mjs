import { intakeSchedule, intakeOpen, saveTimer, timerMatches } from './schedule.mjs'
import { collectMedia, suppliedMedia, mediaToolsAvailable, mediaNotice, analyzeVideos } from './media.mjs'
import { cleanupWorkspaces, watchFailures } from './supervision.mjs'
import { randomUUID } from 'node:crypto'
import { archived, emptyCard, explain, note, requireBoard, ticketId, versionOf } from './board.mjs'
import { eligible, currentLessons, projectLessons, prepareBrief, sameTicket, canSchedule, ticketQueue } from './strategy.mjs'
import { repositoryReader } from './comparison.mjs'
import { prepareCandidate } from './candidate.mjs'
import { decide, reviewState, checkCommitOwner } from './review.mjs'
import { candidateRequest, deviceRequest, deviceEvidence, designRequest, readReply, selections, sourceRequest } from './evidence.mjs'

const defaults = { revision: 0, enabled: false, design: false, limit: 3, concurrency: 1, stopMinutes: 0 }
const manualPrefix = 'repair-board-'
const intakePrefix = 'repair-intake-'

// 列表、保存和实际执行共用同一图约束，排除其他项目、未完成画布和附加步骤。
function repairWorkflow(definition, project) {
  if (!definition?.graph || definition.incompleteReason) return false
  const steps = definition.graph.nodes.filter(node => !['trigger.manual', 'trigger.schedule'].includes(node.type))
  return steps.length === 1 && steps[0].type === 'repair.run' && steps[0].config?.project === project
}

function checkWorkflow(ctx, project, workflow) {
  const record = ctx.definitions?.get(workflow)
  requireBoard(record && repairWorkflow(ctx.definitions.load(record), project),
    '工作流不可用，请在高级设置选择当前项目的修复工作流或自动创建')
}

function workflowOptions(ctx, project) {
  const definitions = ctx.definitions
  return definitions.list().flatMap(({ id, title }) => {
    const record = definitions.get(id)
    if (!record) return []
    const definition = definitions.load(record)
    if (!repairWorkflow(definition, project)) return []
    return [{ id, title: title || id, scheduled: definition.graph.nodes.some(node => node.type === 'trigger.schedule') }]
  })
}

// 授权及范围校验通过后才创建。单宿主同步查找和导入，避免多个窗口重复创建或覆盖已有工作流。
function resolveWorkflow(ctx, project) {
  const existing = workflowOptions(ctx, project).find(item => !item.scheduled)
  if (existing) return existing.id
  try {
    const record = ctx.definitions.importGraph({
      id: 'repair-batch', title: '修复批次 · ' + project,
      graph: {
        nodes: [
          { id: 'manual', type: 'trigger.manual', config: {}, position: { x: 80, y: 120 } },
          { id: 'repair', type: 'repair.run', config: { project }, position: { x: 440, y: 120 } },
        ],
        edges: [{ id: 'start', from: 'manual', to: 'repair' }],
      },
    })
    return record.id
  } catch {
    requireBoard(false, '创建修复工作流失败，请检查 Flowx 工作流目录后重试')
  }
}

function validateSettings(input, owner) {
  const local = note(input.local, 160)
  const workflow = note(input.workflow ?? '', 160)
  const status = note(input.status, 120)
  const titleContains = note(input.titleContains ?? '', 120)
  const { limit, concurrency } = input
  requireBoard(owner && owner !== '@unassigned', '请在项目设置选择具体处理人')
  requireBoard(local, '请选择代码项目')
  requireBoard(status, '请选择远端状态')
  requireBoard(Number.isInteger(limit) && limit >= 1 && limit <= 8 &&
    Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= limit, '请核对数量和并发上限')
  const stopMinutes = input.stopMinutes ?? 0
  requireBoard(Number.isInteger(stopMinutes) && stopMinutes >= 0 && stopMinutes <= 720, '中断保护请填 0 至 720 分钟')
  const candidate = input.candidate === true
  const emulator = note(input.emulator ?? '', 20)
  requireBoard(!emulator || (candidate && input.deviceChecked === true && /^emulator-[1-9]\d{3,4}$/.test(emulator) &&
    Number(emulator.slice(9)) <= 65535), '设备验证需要候选模式、专用模拟器序列号及单独授权')
  const batchMinutes = input.batchMinutes ?? 0
  requireBoard(Number.isInteger(batchMinutes) && batchMinutes >= 0 && batchMinutes <= 720, '批次接单时长请填 0 至 720 分钟')
  const receiptMinutes = input.receiptMinutes ?? 0
  requireBoard(Number.isInteger(receiptMinutes) && receiptMinutes >= 0 && receiptMinutes <= 720, '回执等待时间请填 0 至 720 分钟')
  const videoFrames = input.videoFrames ?? 0
  requireBoard(Number.isInteger(videoFrames) && videoFrames >= 0 && videoFrames <= 10800, '每单视频授权请填 0 至 10800 帧')
  const schedule = intakeSchedule(input.schedule)
  const continuous = input.continuous === true
  return { schedule, continuous, local, workflow, status, titleContains, videoFrames, limit, concurrency, stopMinutes, batchMinutes, candidate, emulator, assignee: owner,
    receiptMinutes, media: input.media === true, cleanup: input.cleanup === true, stopRepeats: input.stopRepeats === true,
    enabled: input.enabled === true, design: input.design === true }
}

function binding(ctx, local, issue) {
  const config = { project: local, provider: 'codex', mode: 'ask', issue, worktree: true, strategy: 'new' }
  const agents = ctx.agents
  requireBoard(agents?.call && !agents.checkWorkflow(config, new Set()), '请核对 Codex 和本地项目的 TAPD 绑定')
  const app = agents.requiredApp(config.provider)
  requireBoard(!app || !ctx.apps.checkBinding(app, config, new Set()), '请核对 Codex 连接')
  return config
}

// 托管任务必须在宿主核对。回执不清时释放为人工任务，避免下个批次重试同一版本。
export function finishManaged(card, issue, input) {
  const prepared = card.preparation
  requireBoard(prepared?.run && prepared.batch === input.batch && input.checked === true &&
    prepared.revision === card.revision && canSchedule(card, prepared.retry === true) &&
    (!reviewState(card) || reviewState(card).version === prepared.version), '请重新核对批次、工作区及任务状态')
  requireBoard(input.kind === 'candidate' && prepared.version === versionOf(issue) && prepared.reply?.result === 'fixed' &&
    prepared.phase === 'receipt' && input.turn === prepared.turn, '任务或工单有变，请先在宿主核实')
  decide(card, issue, { version: prepared.version, kind: 'candidate', commit: input.commit, base: input.base,
    memo: prepared.reply.memo, evidence: prepared.reply.evidence }, true)
  card.reviews.at(-1).local = prepared.local
  saveMetrics(card, prepared)
}

// Git 引用由服务端另行核对。只恢复原调用的证据，不用浏览器提交的说明替换原始报告。
export function recoverCandidate(card, issue, prepared) {
  requireBoard(prepared?.candidate && prepared.run && prepared.proposed && prepared.reply?.result === 'fixed' &&
    ['candidate', 'check'].includes(prepared.phase) && prepared.version === versionOf(issue) &&
    prepared.revision === card.revision && canSchedule(card, prepared.retry === true) &&
    (!reviewState(card) || reviewState(card).version === prepared.version), '工单或原候选有变，无法补记')
  const { commit, base, ref } = prepared.proposed
  decide(card, issue, { kind: 'candidate', version: prepared.version, commit, base,
    memo: prepared.reply.memo, evidence: prepared.reply.evidence }, true)
  Object.assign(card.reviews.at(-1), { ref, verification: prepared.verification, recovered: Date.now() })
  saveMetrics(card, prepared)
  delete card.hold
}

function saveMetrics(card, prepared) {
  const { batch, run, turn, designSeconds, deviceSeconds, elapsedSeconds, timings, calls, local } = prepared
  Object.assign(card.reviews.at(-1), { batch, run, turn, designSeconds, deviceSeconds, elapsedSeconds, timings, calls, local,
    media: prepared.media, visualCalls: prepared.visualCalls, monitor: prepared.monitor, lessonRefs: prepared.lessonRefs })
  delete card.preparation
}

// 并发名额按申请顺序交接。取消只移除自己的等待项，已经拿到的名额由调用方归还。
function capacity(limit) {
  const waiting = new Set()
  let available = limit
  function release() {
    const next = waiting.values().next().value
    if (next) next()
    else available++
  }
  function acquire(signal) {
    signal.throwIfAborted()
    if (available) {
      available--
      return Promise.resolve(release)
    }
    return new Promise((resolve, reject) => {
      function cancel() {
        waiting.delete(resume)
        reject(signal.reason)
      }
      function resume() {
        waiting.delete(resume)
        signal.removeEventListener('abort', cancel)
        resolve(release)
      }
      waiting.add(resume)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  return { acquire, busy: () => available === 0, idle: () => available === limit }
}

// 设计助手不提供可校验的版本号，只合并同批同时进行的相同导出。发起方被取消时其他单独立重取。
async function sharedDesign(batch, key, signal, exportDesign) {
  for (;;) {
    signal.throwIfAborted()
    requireBoard(!batch.failedSelections.has(key), '本批同一选区已导出失败')
    const pending = batch.exporting.get(key)
    if (!pending) {
      const task = exportDesign()
      batch.exporting.set(key, { task, signal })
      try {
        return await task
      } catch (error) {
        if (!signal.aborted) batch.failedSelections.add(key)
        throw error
      } finally {
        batch.exporting.delete(key)
      }
    }
    let cancel
    const stopped = new Promise((_, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
    })
    try {
      return await Promise.race([pending.task, stopped])
    } catch (error) {
      if (!pending.signal.aborted || signal.aborted) throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
}

// 每个项目最多一个活跃批次。工单锁持久化，进程内控制器只用于取消，不据其缺失推断已清理。
export function automation(ctx, projects, partition) {
  const { storage } = ctx
  const batches = new Map()
  const selected = new Map()
  const jobs = new Map()
  const devices = new Map()
  // 中断后保留占用记录，防止重启后另一张工单直接覆盖现场。
  function releaseDevice(key, prepared) {
    if (!prepared.emulator) return
    const slot = 'device/' + prepared.emulator
    const lease = storage.get(slot)
    if (lease?.key === key && lease.batch === prepared.batch) storage.set(slot, null)
  }
  // 页面只轮询当前项目的变更序号，空闲时无需反复同步目录。
  const changes = new Map()
  const sequence = prefix => changes.get(prefix) ?? 0
  const notify = prefix => changes.set(prefix, sequence(prefix) + 1)
  const config = prefix => storage.get('automation/' + prefix) ?? defaults
  function save(prefix, value) {
    const before = config(prefix)
    storage.set('automation/' + prefix, value)
    notify(prefix)
    // 先持久化授权，定时服务故障时也不能继续按旧权限接单。
    if (before.schedule && (!value.schedule || !value.enabled) && timerMatches(ctx, before.timer)) {
      ctx.definitions.setTriggersEnabled(before.timer.id, false)
    }
  }
  const owner = prefix => storage.get('settings/' + prefix)?.assignee
  const active = prefix => batches.has(prefix) || [...selected.values()].some(plan => plan.prefix === prefix)
  const executing = key => jobs.has(key) || cleaning.has(key)

  // 中断记录与当前授权都必须允许清理。只核对预留，不自动重发、解除设备锁或覆盖人工接管。
  const cleaning = new Set()
  async function reconcile(prefix, project, id, prepared, current) {
    const key = prefix + id
    function check() {
      current()
      const latest = storage.get(key)?.preparation
      requireBoard(latest?.batch === prepared.batch && latest.revision === prepared.revision &&
        config(prefix).local === prepared.local && latest.cleanupAllowed && config(prefix).cleanup, '授权或执行记录已变化')
    }
    if (cleaning.has(key)) return
    check()
    cleaning.add(key)
    try {
      const issue = { app: 'tapd', site: '', project, kind: 'bug', id }
      let cleanup
      try {
        cleanup = await cleanupWorkspaces(ctx, prepared, issue, check)
      } catch (error) {
        cleanup = { verified: false, message: explain(error, '无法核实工作区，请在宿主检查后处理') }
      }
      check()
      const latest = storage.get(key)
      Object.assign(latest.preparation, { cleanup, phase: 'check' })
      storage.set(key, latest)
      notify(prefix)
    } finally { cleaning.delete(key) }
  }
  async function resumeCleanup() {
    if (![...storage.entries('automation/')].some(([, settings]) => settings.cleanup)) return
    const grant = await ctx.apps.connection('tapd')
    if (!grant) return
    const start = partition(grant) + '/'
    for (const [key, card] of storage.entries(start)) {
      const [project, id] = key.slice(start.length).split('/')
      const prepared = card.preparation
      if (!prepared?.cleanupAllowed || !prepared.calls || prepared.cleanup?.verified || !prepared.run || prepared.phase === 'receipt' ||
          !/^\d+$/.test(project) || !/^\d+$/.test(id) || executing(key)) continue
      const current = () => requireBoard(ctx.apps.isCurrent('tapd', grant) && !jobs.has(key), '连接或运行状态变化')
      await reconcile(start + project + '/', project, id, prepared, current).catch(() => {})
    }
  }

  // 宿主只按项目绑定校验，数字占位符用于满足事项格式，不查询或创建任何缺陷。
  function checkLocal(project, local) {
    const issue = { app: 'tapd', site: '', project, kind: 'bug', id: '0' }
    requireBoard(local && ctx.agents?.checkWorkflow &&
      !ctx.agents.checkWorkflow({ project: local, issue }, new Set(['provider'])),
      '请在 Agent 中核对代码项目与当前 TAPD 项目的绑定')
  }

  // 两个入口只保存一份项目 ID。更换仓库后保留表单参数，旧授权不能启动新仓库的任务。
  function setLocal(prefix, project, input) {
    const before = config(prefix)
    requireBoard(input.revision === before.revision, '调度设置已更新，请重新读取')
    const local = note(input.local, 160)
    if (local === (before.local || '')) return
    requireBoard(!active(prefix), '请等待当前批次结束后再更换代码项目')
    checkLocal(project, local)
    const next = { ...before, local, enabled: false, revision: before.revision + 1 }
    delete next.assignee
    save(prefix, next)
  }

  function pause(prefix) {
    const before = config(prefix)
    const batch = batches.get(prefix)
    if (batch) {
      batch.paused = true
      batch.reason ||= '已暂停接单，已领取的工单继续处理'
    }
    if (before.workflow) save(prefix, { ...before, enabled: false, revision: before.revision + 1 })
  }

  // 仅读取已同步目录，取第一张可调度工单验证绑定。空队列时不伪造工单或触发同步。
  async function preflight(prefix, project, revision, current, signal) {
    const settings = config(prefix)
    const assignee = owner(prefix)
    const checks = []
    const add = (name, state, detail) => checks.push({ name, state, detail })
    function fresh() {
      current()
      requireBoard(config(prefix).revision === revision && owner(prefix) === assignee, '调度配置已变更，请刷新后再检查')
    }
    fresh()
    const configured = settings.workflow && settings.assignee === assignee && assignee && settings.local
    add('调度范围', configured ? 'pass' : 'block', configured ?
      settings.status + (settings.titleContains ? ' · 标题包含「' + settings.titleContains + '」' : ' · 不限标题') + ' · 每批最多 ' + settings.limit + ' 张' : '请先设置默认处理人、项目和调度范围')
    if (configured) {
      try {
        checkWorkflow(ctx, project, settings.workflow)
        add('工作流', 'pass', '已核对项目与执行节点，未检查触发时间')
      } catch {
        add('工作流', 'block', '请检查工作流是否只包含本项目的修复节点和触发器')
      }
      let sample
      try {
        for await (const id of ticketQueue(projects, storage, prefix, { ...settings, project }, fresh)) {
          sample = id
          break
        }
        add('TAPD 目录', sample ? 'pass' : 'info', sample ? '首张可选工单 #' + sample : '本地目录暂无可自动领取的工单')
      } catch {
        fresh()
        add('TAPD 目录', 'block', '目录读取失败或同步未完成，请先同步后重查')
      }
      if (sample) {
        let bound = false
        try {
          binding(ctx, settings.local, { app: 'tapd', site: '', project, kind: 'bug', id: sample })
          bound = true
          add('Codex', 'pass', '已核对项目绑定与连接配置，未调用模型')
          const head = await repositoryReader(ctx, settings.local, project, sample, signal).baseline()
          add('Git', 'pass', '仓库根目录可读 · 基线 ' + head.slice(0, 10))
        } catch {
          fresh()
          add(bound ? 'Git' : 'Codex 与 Git', 'block', '请核对本地项目绑定、Codex 连接和 Git 仓库根目录')
        }
      } else add('Codex 与 Git', 'info', '缺少可选工单，尚未核对绑定和基线')
    }
    fresh()
    if (settings.design) {
      let available = false
      try {
        const entry = ctx.nodes?.entry('figma.export')
        available = entry?.plugin === 'flowx-app-figma' && !entry.unavailable && typeof entry.definition?.execute === 'function'
      } catch { /* 选区导出是独立的可选能力。 */ }
      add('Figma', available ? 'pass' : 'warn', available ? '已找到导出节点，登录与选区权限在使用时核对' : '导出节点不可用，需设计依据时转人工')
    } else add('Figma', 'info', '未启用设计导出')
    const unresolved = [...storage.entries(prefix)].filter(([key, card]) => card.preparation && !executing(key)).length
    add('未结预留', unresolved ? 'warn' : 'pass', unresolved ?
      unresolved + ' 张未在看板执行，已排除。请在运行队列核对宿主回执' : '未发现需要核对的预留')
    const lease = settings.emulator && storage.get('device/' + settings.emulator)
    add('设备验证', lease ? 'warn' : 'info', !settings.emulator ? '未授权设备验证' :
      lease ? '存在设备占用记录，请在队列核对' : '未发现看板占用，未探测设备在线状态')
    add('自动接单', active(prefix) ? 'warn' : 'info', active(prefix) ? '有批次运行或等待启动' :
      settings.enabled ? '已允许接单，仍需工作流触发' : '当前关闭，预检不会开启')
    if (settings.schedule) {
      const ready = timerMatches(ctx, settings.timer) && ctx.get('schedule') && ctx.definitions.triggersEnabled(settings.workflow)
      add('看板定时', ready ? 'pass' : 'warn', ready ? '定时触发已开启 · ' + settings.schedule.timezone : '定时未启用或画布已变化，请核对调度设置')
    }
    add('等待回执', 'info', settings.receiptMinutes ? '单次调用等待 ' + settings.receiptMinutes + ' 分钟后停止本批接新单' : '未设置等待保护')
    const grant = await ctx.apps.connection('tapd')
    fresh()
    if (mediaNotice(grant)) add('附件登录', 'warn', mediaNotice(grant))
    if (settings.media && !mediaNotice(grant)) {
      const supported = grant?.method === 'token' || (grant?.method === 'oauth' && grant.resourceIds?.includes(project))
      const toolsReady = await mediaToolsAvailable()
      fresh()
      add('本机解码', toolsReady ? 'pass' : 'warn', toolsReady ? '已找到 FFmpeg 和 FFprobe，未运行解码' : '未找到解码工具，无法提供图像')
      add('视频逐帧', settings.videoFrames ? 'info' : 'warn', settings.videoFrames ?
        '每单上限 ' + settings.videoFrames + ' 帧，分批调用视觉模型' : '视频未授权，请在调度设置确认帧数上限')
      add('材料分析', supported ? 'info' : 'warn', supported ? '运行时按附件权限读取，需本机 FFmpeg 和支持图像的模型' : '当前连接不支持开放接口材料读取')
    }
    if (settings.stopRepeats || settings.cleanup) add('后台保护', ctx.server?.address?.() ? 'info' : 'warn',
      [settings.stopRepeats && '重复失败中断', settings.cleanup && '中断后核实空工作区'].filter(Boolean).join(' · ') + '，任务回执在运行时检查')
    return { checks }
  }

  // 使用一次性运行编号绑定勾选范围。丢失内存映射时不能回退为全量执行。
  async function control(prefix, project, input, current) {
    const before = config(prefix)
    const id = input.operation
    requireBoard(input.revision === before.revision, '调度设置已更新，请重新读取')
    if (id === 'workflows') return { items: workflowOptions(ctx, project) }
    if (id === 'pause') {
      pause(prefix)
      return { saved: true }
    }
    requireBoard(!active(prefix) && input.checked === true, '请等待当前批次结束并核对权限范围')
    if (id === 'save') {
      requireBoard(input.owner === owner(prefix), '默认处理人已变化，请刷新')
      const next = validateSettings(input, owner(prefix))
      checkLocal(project, next.local)
      next.timer = before.timer
      if (next.schedule) {
        next.timer = saveTimer(ctx, project, before.timer, next.schedule)
        next.workflow = next.timer.id
      } else if (!next.workflow || next.workflow === before.timer?.id) {
        next.workflow = resolveWorkflow(ctx, project)
      }
      checkWorkflow(ctx, project, next.workflow)
      save(prefix, { ...next, revision: before.revision + 1 })
      if (next.schedule && next.enabled) {
        try { ctx.definitions.setTriggersEnabled(next.workflow, true) }
        catch {
          pause(prefix)
          requireBoard(false, '定时触发未开启，已暂停接单，请重新读取设置')
        }
      }
      return { saved: true }
    }
    if (id === 'intake') {
      requireBoard(before.enabled && (before.schedule || before.continuous) && before.assignee &&
        before.assignee === owner(prefix), '请先保存自动接单范围')
      requireBoard(intakeOpen(before.schedule), '当前不在设置的接单时段')
      checkWorkflow(ctx, project, before.workflow)
      current()
      return launch(before, { prefix })
    }
    requireBoard(id === 'start' && before.assignee && before.assignee === owner(prefix) && before.workflow, '请先更新调度设置')
    checkWorkflow(ctx, project, before.workflow)
    requireBoard(Array.isArray(input.cards) && input.cards.length > 0 && input.cards.length <= before.limit, '请核对本批数量')
    let material
    if (input.upload !== undefined) {
      requireBoard(input.cards.length === 1 && input.shareMedia === true, '本地材料只可授权给一张手选工单')
      material = await suppliedMedia(input.upload)
      if (material.videos.length) requireBoard(material.videos[0].count <= (before.videoFrames || 0),
        '本段视频共 ' + material.videos[0].count + ' 帧，请在调度设置确认足够的逐帧额度')
      current()
      requireBoard(!active(prefix) && before.revision === config(prefix).revision &&
        before.assignee === owner(prefix), '执行范围已变，请重新选择')
      checkWorkflow(ctx, project, before.workflow)
    }
    const cards = new Map(input.cards.map(ref => [ticketId(ref.id), ref]))
    for (const [issue, { revision }] of cards) {
      const card = storage.get(prefix + issue) ?? emptyCard()
      requireBoard(card.revision === revision && !card.hold && !card.preparation && !card.pending && canSchedule(card, true), '所选卡片有变化，请刷新')
    }
    current()
    return launch(before, { cards, material, prefix })
  }

  // 显式启动也保留一次性预留，防止工作流排队期间重复点击或切换授权。
  async function launch(before, selection) {
    const { prefix } = selection
    const runId = (selection.cards ? manualPrefix : intakePrefix) + randomUUID()
    const plan = { ...selection, revision: before.revision, expires: Date.now() + 60000 }
    selected.set(runId, plan)
    notify(prefix)
    const timer = setTimeout(() => { if (selected.delete(runId)) notify(prefix) }, 60000)
    timer.unref?.()
    try {
      await ctx.workflows.start(before.workflow, {}, { runId, trigger: { type: 'manual' } })
      return { runId }
    } catch (error) {
      selected.delete(runId)
      notify(prefix)
      throw error
    }
  }

  async function run({ project }, exec) {
    const grant = await ctx.apps.connection('tapd')
    requireBoard(grant, '请连接 TAPD')
    const prefix = partition(grant) + '/' + project + '/'
    const settings = config(prefix)
    const plan = selected.get(exec.runId)
    if (plan) { selected.delete(exec.runId); notify(plan.prefix) }
    const manual = exec.runId.startsWith(manualPrefix)
    if (manual || exec.runId.startsWith(intakePrefix)) {
      requireBoard(plan?.prefix === prefix && plan.revision === settings.revision && plan.expires >= Date.now(),
        '本次选择已过期，请重新启动')
    }
    requireBoard(manual || settings.enabled, '尚未开放调度或本次选择已过期')
    requireBoard(settings.assignee && settings.workflow && settings.workflow === exec.workflow.definitionId && owner(prefix) === settings.assignee,
      '工作流或负责人已变化，请重新设置')
    checkWorkflow(ctx, project, settings.workflow)
    const automatic = !manual && Boolean(settings.continuous || settings.schedule)
    if (automatic && settings.schedule) {
      requireBoard(timerMatches(ctx, settings.timer), '定时工作流已变化，请重新保存调度设置')
    }
    const scope = { ...settings, project, candidate: automatic ? true : settings.candidate, media: settings.media || Boolean(plan?.material) }
    const batch = { id: randomUUID(), paused: false, failed: true, failedSelections: new Set(), exporting: new Map(),
      deadline: settings.batchMinutes ? Date.now() + 60000 * settings.batchMinutes : undefined }
    const rows = []
    requireBoard(!active(prefix), '本项目已有运行批次')
    const lastKey = 'automation-last/' + prefix
    requireBoard(storage.get(lastKey)?.run !== exec.runId, '请核对已执行的批次，不自动重试')
    storage.set(lastKey, { run: exec.runId, id: batch.id, at: Date.now(), deadline: batch.deadline, rows: [] })
    batches.set(prefix, batch)
    notify(prefix)
    function current() {
      exec.signal.throwIfAborted()
      requireBoard(ctx.apps.isCurrent('tapd', grant), '连接已变更')
    }
    // 先关闭后续触发授权，其他并发工单即使还在等待审批也不会造成下一轮派发。
    function haltIntake(reason) {
      batch.paused = true
      batch.reason ||= reason
      if (!automatic) return
      try {
        if (config(prefix).revision !== settings.revision) return
        batch.fault = true
        pause(prefix)
      } catch {
        // 回执超时也会从定时器进入，不能让宿主写入异常中断其他在途任务。
        batch.reason = '本次已停止接单，未能确认后续调度关闭，请立即核对 Flowx 触发器'
        notify(prefix)
      }
    }
    function accepting() {
      current()
      // 只限制新单，允许已领取的工单收尾。等待名额或读取详情后都重新核对时间。
      if (!batch.paused && batch.deadline && Date.now() >= batch.deadline) {
        batch.paused = true
        batch.reason = '本批接单时间已到'
      }
      if (!manual && !batch.paused && !intakeOpen(settings.schedule)) {
        batch.paused = true
        batch.reason = '已到接单时段结束时间'
      }
      return !batch.paused && config(prefix).revision === settings.revision && owner(prefix) === settings.assignee
    }
    try {
      current()
      if (!accepting()) {
        batch.failed = false
        return { batch: batch.id, paused: true, rows }
      }
      if (!manual) await projects.sync({ project, full: false }, exec.signal)
      current()
      batch.examples = projectLessons(storage, prefix)
      const lanes = capacity(settings.concurrency)
      const tasks = []
      const queue = manual ? plan.cards.keys() : ticketQueue(projects, storage, prefix, scope, current)
      try {
        for await (const id of queue) {
          // 共用一次同步的去重队列，整批收尾后才放行下一批，空队列不轮询。
          if (tasks.length >= settings.limit) {
            if (manual || !settings.continuous) break
            await Promise.all(tasks)
            tasks.length = 0
            const last = storage.get(lastKey)
            storage.set(lastKey, { ...last, rows })
            notify(prefix)
          }
          if (!accepting()) break
          const release = await lanes.acquire(exec.signal)
          let started = false
          try {
            if (!accepting()) break
            const key = prefix + id
            const issue = await projects.detail({ project, kind: 'bug', issue: id })
            const card = storage.get(key) ?? emptyCard()
            if (!accepting()) break
            const ref = plan?.cards?.get(id)
            if (!eligible(card, issue, scope, id, manual) || (manual && (ref?.revision !== card.revision ||
                ref.title !== issue.title || ref.updated !== issue.updated))) {
              if (manual) rows.push({ id, state: 'skipped' })
              continue
            }
            const target = { app: 'tapd', site: '', project, id, kind: 'bug', title: issue.title }
            const agent = binding(ctx, settings.local, target)
            const row = { id, state: 'check' }
            rows.push(row)
            const lane = { release }
            tasks.push(processTicket({ prefix, key, issue, card, row, batch, scope, exec, agent, grant, current, haltIntake, lane, lanes, supplied: plan?.material })
              .catch(() => { batch.paused = true })
              .then(() => {
                if (automatic && row.state === 'check') {
                  haltIntake('#' + id + ' 执行异常，自动接单已暂停，请核对运行队列')
                }
              })
              .finally(() => lane.release?.()))
            started = true
          } finally {
            if (!started) release()
          }
        }
      } finally {
        await Promise.all(tasks)
      }
      current()
      batch.failed = false
      return { batch: batch.id, paused: batch.paused, rows }
    } finally {
      batches.delete(prefix)
      if (automatic && batch.failed) haltIntake('运行中断，已暂停自动接单，请核对工作流与工单')
      notify(prefix)
      const last = storage.get(lastKey)
      if (last?.run === exec.runId) storage.set(lastKey, { ...last, rows, ended: Date.now(), paused: batch.paused, reason: batch.reason, fault: batch.fault, failed: batch.failed })
    }
  }

  // 没有设计缺口时只调用一次。只有在第一轮明确要求选区时才导出并续聊。
  async function processTicket({ prefix, key, issue, card, row, batch, scope, exec, agent, grant, current, haltIntake, lane, lanes, supplied }) {
    const controller = new AbortController()
    const signal = AbortSignal.any([exec.signal, controller.signal])
    const taskKey = ['repair', scope.project, issue.id, batch.id].join(':')
    const start = Date.now()
    const version = versionOf(issue)
    const revision = ++card.revision
    const timings = {}
    let phase = scope.media ? 'media' : 'source', changed = start, calls = 0
    // 只统计调度器可观测的阶段。一次会话包括宿主排队和审批，不将其冒充模型推理时间。
    function measure(next) {
      const now = Date.now()
      timings[phase] = (timings[phase] || 0) + Math.max(0, now - changed)
      changed = now
      if (next) phase = next
      return { elapsedSeconds: Math.max(0, Math.floor((now - start) / 1000)), timings: { ...timings }, calls }
    }
    card.sourceTitle = issue.title
    const examples = currentLessons(storage, prefix, issue, card, batch.examples)
    const brief = prepareBrief(issue, card, examples, false, [], scope.media)
    card.preparation = { batch: batch.id, revision, version, at: start, run: exec.runId, phase, calls, cleanupAllowed: scope.cleanup, lessonRefs: brief.lessonRefs,
      local: scope.local, taskKey, candidate: scope.candidate, retry: Boolean(reviewState(card)) || card.stage === 'attention' }
    storage.set(key, card)
    jobs.set(key, controller)
    notify(prefix)
    // 用户另行设置的运行保护才触发取消，含宿主排队和审批等待。取消绝不意味着回滚成功。
    const timer = scope.stopMinutes ? setTimeout(() => controller.abort('budget'), scope.stopMinutes * 60000) : undefined
    function load() {
      const latest = storage.get(key)
      requireBoard(latest?.preparation?.batch === batch.id && latest.revision === revision, '预留已变更')
      return latest
    }
    function update(fields) {
      const latest = load()
      Object.assign(latest.preparation, fields, measure(fields.phase))
      storage.set(key, latest)
      notify(prefix)
    }
    async function recheck() {
      current()
      signal.throwIfAborted()
      const actual = await projects.detail({ project: scope.project, kind: 'bug', issue: issue.id })
      current()
      signal.throwIfAborted()
      requireBoard(sameTicket(actual, scope.project, issue.id) && versionOf(actual) === version &&
        actual.status === scope.status && !archived(load(), actual), '工单有变，请核对本次工作区')
      return actual
    }
    // 宿主只返回整轮回执，无法区分审批、排队和实际推理。仅暂停本批派单，不中断已有任务。
    // 定时器覆盖看板关闭的情况，返回时再核对一次时长，兼容休眠后回调延迟。
    async function awaitReceipt(name, work) {
      if (!scope.receiptMinutes) return work()
      const delay = scope.receiptMinutes * 60000
      const deadline = Date.now() + delay
      function pauseIntake() {
        if (batch.paused || signal.aborted) return
        haltIntake('#' + issue.id + ' 等待' + name + '回执达到 ' + scope.receiptMinutes + ' 分钟，已停止本批接新单')
        notify(prefix)
      }
      const watch = setTimeout(pauseIntake, delay)
      try {
        return await work()
      } finally {
        clearTimeout(watch)
        if (Date.now() >= deadline) pauseIntake()
      }
    }
    async function call(text, chat, images) {
      current()
      signal.throwIfAborted()
      const origin = { ...exec.workflow, nodeId: exec.nodeId, runId: exec.runId, callIndex: exec.callIndex, attempt: exec.attempt }
      calls++
      // 调用前落盘计数，避免宿主崩溃时漏掉最后一次尚未返回的工作区。
      update({ monitor: scope.stopRepeats ? 'watching' : undefined })
      const stopWatch = scope.stopRepeats && watchFailures(ctx, load().preparation, agent.issue, signal, monitor => {
        current()
        update({ monitor })
        // 设备诊断本身可能要求重复复现，不能因为复现了同一错误就取消复测。
        if (monitor === 'repeated' && phase !== 'device') controller.abort('repeated')
      })
      let result
      try {
        result = await awaitReceipt(phase === 'device' ? '设备会话' : '源码会话', () =>
          ctx.agents.call({ ...agent, text, taskKey, ...(images?.length && { images }),
            ...(chat ? { strategy: 'resume', chat } : {}) }, origin, signal))
      } finally { if (stopWatch) stopWatch() }
      current()
      signal.throwIfAborted()
      requireBoard(result.turn && result.chat && (!chat || chat === result.chat), '请核实会话回执')
      update({ turn: result.turn })
      // 整批共用同一返回格式。连续无法解析时先停领新单，避免后续工单重复消耗。
      try {
        const reply = readReply(result.text, scope.candidate)
        batch.invalidReplies = 0
        return { chat: result.chat, reply }
      } catch (error) {
        batch.invalidReplies = (batch.invalidReplies || 0) + 1
        if (batch.invalidReplies >= 2) {
          batch.paused = true
          batch.reason = '连续两次回复格式异常，请核对模型和工作流'
        }
        throw error
      }
    }
    try {
      const links = scope.design ? selections(issue) : []
      const request = text => scope.candidate ? candidateRequest(text, scope.emulator) : text
      let prompt = brief.text, images
      if (scope.media) {
        const media = supplied ?? await collectMedia(grant, scope.project, issue, signal, current)
        await recheck()
        images = media.images
        let observations = '', summary = media.summary, visualCalls = 0
        update({ media: summary })
        requireBoard(!media.videoMissing, '视频下载或解码不完整，请核实附件或手选本地视频')
        if (media.videos.length) {
          // 视觉会话不绑定仓库，与源码轮次分开计数，清理器无需寻找不存在的工作区。
          const visual = { provider: 'codex', mode: 'ask', strategy: 'new', worktree: false }
          requireBoard(!ctx.agents.checkWorkflow(visual, new Set()), '请核对 Codex 视觉会话配置')
          observations = await analyzeVideos(media.videos, scope.videoFrames, signal, async (text, frames) => {
            current()
            signal.throwIfAborted()
            update({ visualCalls: ++visualCalls })
            const origin = { runId: 'repair-video-' + randomUUID(), nodeId: 'video', workflowTitle: '工单视频逐帧分析', callIndex: 1, attempt: 1 }
            const result = await awaitReceipt('视频分析', () => ctx.agents.call({ ...visual, text, images: frames },
              origin, AbortSignal.any([signal, AbortSignal.timeout(180000)])))
            current()
            return result?.text
          }, (done, total) => {
            summary = media.summary + ' · 已核对逐帧回执 ' + done + '/' + total
            update({ media: summary })
          })
          await recheck()
        }
        prompt = [prompt, media.instruction, observations].filter(Boolean).join('\n')
        update({ phase: 'source', media: summary })
      }
      const first = await call(request(sourceRequest(prompt, links, scope.candidate)), undefined, images)
      let reply = first.reply
      // 仅在本批跳过已失败的同一选区与素材请求，不影响其他选区，也不缓存被主动中断的操作。
      const selection = reply.result === 'design' && Number.isInteger(reply.index) && JSON.stringify([links[reply.index], reply.needsIcons])
      if (selection && batch.failedSelections.has(selection)) {
        reply = { ...reply, result: 'handoff', evidence: '本批同一选区导出未成功，已停止重复请求。' + reply.evidence }
      }
      if (reply.result === 'design') {
        const { index, needsIcons } = reply
        requireBoard(Number.isInteger(index) && links[index] && typeof needsIcons === 'boolean', '缺少可确认的选区，请核实设计依据')
        await recheck()
        update({ phase: 'design' })
        const began = Date.now()
        const message = await awaitReceipt('设计导出', () => sharedDesign(batch, selection, signal, () =>
          designRequest(ctx, { ...exec, signal }, links[index], needsIcons, scope.candidate)))
        await recheck()
        update({ phase: 'resume', designSeconds: Math.floor((Date.now() - began) / 1000) })
        reply = (await call(request(message), first.chat)).reply
        if (reply.result === 'design') reply = { ...reply, result: 'handoff', evidence: '读取后仍缺设计依据，停止重复导出。' + reply.evidence }
      }
      let verification
      if (reply.result === 'device') {
        const { emulator } = scope
        const { intermittent } = reply
        const slot = 'device/' + emulator
        if (!emulator || typeof intermittent !== 'boolean') {
          reply = { ...reply, result: 'handoff', evidence: '未取得专用模拟器或复现条件不完整。' + reply.evidence }
        } else {
          // 只等本进程仍在执行的设备任务。重启或清理未确认时，持久化占用优先，不能抢占。
          const device = devices.get(slot) ?? capacity(1)
          devices.set(slot, device)
          let unlock
          try {
            if (device.busy()) {
              update({ phase: 'deviceWait', waitingFor: emulator })
              lane.release()
              lane.release = undefined
            }
            unlock = await device.acquire(signal)
            if (!lane.release) lane.release = await lanes.acquire(signal)
            await recheck()
            if (storage.get(slot)) {
              reply = { ...reply, result: 'handoff', evidence: '上次设备占用尚未核实，未启动复测。' + reply.evidence }
            } else {
              const marker = 'RB_DIAG_' + randomUUID().replaceAll('-', '').slice(0, 16)
              update({ phase: 'device', emulator, marker })
              storage.set(slot, { key, batch: batch.id })
              const began = Date.now()
              reply = (await call(deviceRequest(emulator, marker, intermittent), first.chat)).reply
              requireBoard(['fixed', 'handoff'].includes(reply.result), '设备验证结束后无法重复申请资源')
              requireBoard(reply.verification?.workspaceClean === true && reply.verification.diagnosticsRemoved === true,
                '设备会话未确认清理，请人工核实后释放')
              if (reply.result === 'fixed') verification = deviceEvidence(reply, intermittent)
              update({ deviceSeconds: Math.floor((Date.now() - began) / 1000), verification })
              releaseDevice(key, load().preparation)
            }
          } finally {
            unlock?.()
            if (device.idle()) devices.delete(slot)
          }
        }
      }
      let actual = await recheck()
      if (reply.result === 'handoff') {
        update({ phase: 'handoff' })
        const latest = load()
        decide(latest, actual, { ...reply, kind: 'handoff', version }, true)
        saveMetrics(latest, latest.preparation)
        storage.set(key, latest)
        row.state = 'handoff'
      } else if (scope.candidate) {
        requireBoard(reply.result === 'fixed' && (verification || !reply.verification), '本轮未授权设备验证')
        const { memo, evidence } = reply
        update({ phase: 'candidate', reply: { result: 'fixed', memo, evidence } })
        const staged = await prepareCandidate(ctx, scope, issue.id, batch.id, reply, signal)
        const { commit, base, ref } = staged
        // 先保存恢复线索。创建引用后如进程中断，只保留核实入口，不能自动重试。
        update({ proposed: { commit, base, ref } })
        actual = await recheck()
        const latest = load()
        decide(latest, actual, { kind: 'candidate', version, commit, base, memo, evidence }, true)
        const event = latest.reviews.at(-1)
        Object.assign(event, { local: scope.local, ref, verification, deviceSeconds: latest.preparation.deviceSeconds })
        await staged.publish(() => {
          current()
          load()
          checkCommitOwner(storage, prefix, issue.id, event)
        })
        current()
        signal.throwIfAborted()
        load()
        Object.assign(latest.preparation, measure())
        saveMetrics(latest, latest.preparation)
        storage.set(key, latest)
        row.state = 'candidate'
      } else {
        // Agent 最终文本没有 Git 凭据。必须到宿主按轮次取回真实合并回执后才登记。
        update({ phase: 'receipt', reply })
        row.state = 'receipt'
      }
    } catch (error) {
      if (!signal.aborted && load().preparation.phase === 'source' && !load().preparation.turn) {
        batch.paused = true
        batch.reason = '首次调用未收到轮次回执，请核实宿主服务'
      }
      update({ phase: 'check', interruption: phase === 'media' ? 'media' :
        signal.reason === 'repeated' ? 'repeat' : signal.reason === 'budget' ? 'budget' : 'receipt', reason: signal.reason === 'repeated' ? '连续三次相同命令失败，复核时仍在重复失败，已请求停止' :
        signal.reason === 'budget' ? '已达到自设运行上限，请核对工作区和审批结果' :
        signal.aborted ? '已请求停止，请核对工作区和合并状态' :
        explain(error, phase === 'media' ? '材料分析未完成，未派发源码修复，请人工核对' : '未取得完整回执，请核对宿主任务、设计连接和工作区') })
      if (scope.cleanup && calls > 0) await reconcile(prefix, scope.project, issue.id, load().preparation, () =>
        requireBoard(ctx.apps.isCurrent('tapd', grant), 'TAPD 连接已变化')).catch(() => {})
    } finally {
      clearTimeout(timer)
      jobs.delete(key)
      notify(prefix)
    }
  }
  function stop(key, batch) {
    const job = jobs.get(key)
    requireBoard(job && storage.get(key)?.preparation?.batch === batch, '任务已变化，请刷新')
    job.abort()
  }
  function summary(prefix) {
    const last = storage.get('automation-last/' + prefix)
    const batch = batches.get(prefix)
    const settings = config(prefix)
    const scheduler = settings.schedule && ctx.get('schedule')
    const scheduled = Boolean(scheduler && settings.enabled && timerMatches(ctx, settings.timer) &&
      ctx.definitions.triggersEnabled(settings.workflow))
    const nextRun = scheduled ? scheduler.nextRuns().get(settings.workflow) : undefined
    return { ...settings, scheduled, nextRun, running: active(prefix), sequence: sequence(prefix),
      last: batch?.paused && batch.id === last?.id ? { ...last, paused: true, reason: batch.reason } : last }
  }
  return { config, setLocal, summary, executing, resumeCleanup, reconcile, preflight, control, run, pause, stop, sequence, notify, releaseDevice }
}

export function registerRunner(ctx, runner) {
  const z = ctx.nodes.z
  ctx.nodes.register({
    name: 'repair.run', title: '修复看板 · 执行修复批次', effect: 'external', requiresApp: 'tapd',
    description: '按看板授权的范围使用 Codex 独立工作区修复，候选模式仅创建本地引用，常规模式由宿主审批合并。',
    help: '填写固定 TAPD 项目编号。请先在看板绑定此工作流并配置处理人及范围。设备验证需在看板单独授权。',
    input: z.object({ project: z.string().regex(/^\d{1,32}$/) }),
    output: z.object({ batch: z.string(), paused: z.boolean(), rows: z.array(z.object({
      id: z.string(), state: z.enum(['check', 'receipt', 'candidate', 'handoff', 'skipped']),
    })) }),
    execute: runner.run,
  })
}
