import { mediaNotice } from './media.mjs'
import { lessonFeedback, incidentKind, incidentAdvice } from './client.modules/lessons.js'
import { repositoryReader, compareRegistered, compareLesson } from './comparison.mjs'
import { prepareIntegration } from './candidate.mjs'
import { automation, finishManaged, recoverCandidate, registerRunner } from './automation.mjs'
import { repairBrief, registerPreparation, projectLessons, sameTicket } from './strategy.mjs'
import { reviewState, decide, editLesson, checkCommitOwner } from './review.mjs'
import { delivery } from './delivery.mjs'
import { savePlan, take } from './work.mjs'
import { createJournal } from './batches.mjs'
import { createHash, randomUUID } from 'node:crypto'
import {
  BoardError, requireBoard, ticketId, note, emptyCard, record, move, explain,
  differences, allowedTarget, archived, terminal, versionOf,
} from './board.mjs'

export const inject = ['nodes', 'server', 'apps', 'projects:tapd', 'tapd']

// 扫码重新登录时沿用同一账户的验收记录。令牌连接缺少稳定的用户编号，按授权分区。
function partition(grant) {
  const identity = grant.method === 'qr' ? grant.fields.user || grant.sessionId : grant.accessToken
  requireBoard(identity, '请在 Apps 重新连接 TAPD')
  return createHash('sha256').update(grant.method + ':' + identity).digest('hex')
}

// 看板只管理本地入口，工单仍走 TAPD 的现有授权。用户从 Apps 断开后不主动重连。
export function apply(ctx) {
  const connector = {
    id: 'repair-board', name: '修复看板', category: '开发工具', view: 'repair-board',
    description: '查看已有 TAPD 缺陷，跟进修复、验收和提测。',
    icon: new URL('./icon.svg', import.meta.url),
    async local() { /* 本地看板独立于 TAPD 的登录状态。 */ },
  }
  ctx.apps.register(connector)
  ctx.on('flowx/host-ready', () => {
    if (ctx.apps.hasBinding(connector.id)) {
      // 本地状态探测失败时可以从 Apps 的全部应用手动连接。
      void ctx.apps.checkLocal(connector, connector.local).catch(() => {})
    }
  })

  const projects = ctx.get('projects:tapd')
  const runner = automation(ctx, projects, partition)
  ctx.on('flowx/host-ready', () => { void runner.resumeCleanup().catch(() => {}) })
  if (ctx.nodes) {
    registerPreparation(ctx, projects, partition)
    registerRunner(ctx, runner)
  }
  const storage = ctx.storage
  const settingsFor = prefix => storage.get('settings/' + prefix) ?? { target: '已提测' }
  const previews = new Map()
  const busy = new Set()
  const running = new Set()
  const publishing = new Set()
  const analyzing = new Set()
  let session

  // 客户端只持有本次连接的随机编号。换绑后旧窗口的操作应当失效。
  async function open(input, signal) {
    const grant = await ctx.apps.connection('tapd')
    function current() {
      signal.throwIfAborted()
      requireBoard(grant && ctx.apps.isCurrent('tapd', grant), '请在 Apps 连接 TAPD 后刷新看板')
    }
    current()
    if (!session || !ctx.apps.isCurrent('tapd', session.grant)) {
      previews.clear()
      session = { grant, id: randomUUID(), owner: partition(grant) }
    }
    const { id, owner } = session
    if (input.action === 'projects') {
      const items = await projects.projects()
      current()
      return { items, session: id, writable: grant.method !== 'oauth' }
    }
    requireBoard(input.session === id, '连接已变更，请重新加载看板')
    const project = ticketId(input.project)
    const prefix = owner + '/' + project + '/'
    const scope = id + '/' + project
    const target = issue => ({ project, kind: 'bug', issue })
    const load = issue => storage.get(prefix + issue) ?? emptyCard()
    const journal = createJournal(storage, prefix, load, running)
    const settings = () => settingsFor(prefix)
    const sameTarget = (name, key) => settings().target === name && (settings().targetId || '') === key

    // 所有异步读结束后再检查版本，防止其他窗口覆盖退回或验收操作。
    function readCard(ref) {
      current()
      const issue = ticketId(ref?.id)
      requireBoard(!publishing.has(prefix + issue), '正在创建集成分支，请稍后刷新')
      const card = load(issue)
      requireBoard(card.revision === ref.revision, '卡片已更新，请刷新看板')
      return card
    }
    function save(issue, card) {
      current()
      storage.set(prefix + issue, card)
      runner.notify(prefix)
    }
    async function online(issue) {
      current()
      const detail = await ctx.tapd.get(target(issue), signal)
      current()
      requireBoard(detail.id === issue && detail.project === project && detail.kind === 'bug', '请核对项目和缺陷编号')
      return detail
    }

    // 每次收尾单独留痕，不把解除预留误记为修复成功。只复用用户明确勾选的脱敏说明。
    function rememberHandling(card, prepared, result) {
      if (!prepared?.run) return
      const memo = note(input.handling ?? '', 400)
      const reuse = input.reuse === true
      requireBoard(!reuse || (memo && prepared.local), '请填写可复用的处置说明并核实项目')
      card.history.push({ at: Date.now(), from: card.stage, stage: card.stage, action: 'handling',
        kind: incidentKind(prepared), batch: prepared.batch, local: prepared.local, result, memo, reuse })
    }

    async function board() {
      let warning = ''
      if (input.sync === true) {
        try {
          await projects.sync({ project, full: input.full === true }, signal)
        } catch {
          current()
          // 同步失败仍需确认当前项目可访问，才允许载入缓存和本机历史。
          await projects.project('', project)
          current()
          warning = '同步失败，下面是本机目录，提测前请重新同步'
        }
      } else await projects.project('', project)
      const items = new Map()
      let page
      let offset = 0
      do {
        page = await projects.catalog({ project, kind: 'bug', limit: 500, offset })
        current()
        for (const item of page.items) items.set(item.id, item)
        offset += page.items.length
      } while (page.items.length && offset < page.total)

      // 目录暂时缺失的已处理卡片仍保留历史，写入前始终读取在线详情。
      const cards = new Map([...storage.entries(prefix)].map(([key, card]) => [key.slice(prefix.length), card]))
      const feedback = lessonFeedback(cards)
      const guidance = []
      for (const [id, card] of cards) {
        for (const entry of card.history) {
          if (entry.action === 'handling' && entry.reuse) guidance.push({ ...entry, id })
        }
      }
      for (const [issue, card] of cards) {
        const item = items.get(issue) ?? { id: issue, title: card.sourceTitle || '', ...card.delivery, missing: true }
        const latest = card.history.at(-1)
        const rejection = card.history.findLast(event => event.action === 'reject')
        const attempts = card.reviews?.filter(event => event.run && Number.isFinite(event.elapsedSeconds)) || []
        items.set(issue, { ...item, stage: card.stage, revision: card.revision,
          preparation: card.preparation && { ...card.preparation, executing: runner.executing(prefix + issue) }, review: reviewState(card), reviewCount: card.reviews?.length, lesson: card.lesson,
          result: card.reviews?.findLast(row => row.kind === 'complete'),
          report: card.reviews?.findLast(row => row.batch),
          lastReview: card.reviews?.at(-1),
          approval: card.reviews?.findLast(row => row.kind === 'approve'),
          candidate: card.reviews?.findLast(row => row.kind === 'candidate'),
          integration: card.reviews?.findLast(row => row.branch),
          deliveryMemo: card.history.findLast(row => ['send', 'resend'].includes(row.action))?.memo,
          verificationMemo: card.verified ? card.history.findLast(row => row.action === 'verify')?.memo : undefined,
          commit: card.commit, last: latest, pending: card.pending, archived: card.archived,
          handling: card.history.findLast(event => event.action === 'handling'),
          advice: incidentAdvice(guidance, card.preparation || card.hold?.recovery),
          hold: card.hold, plan: card.plan, entered: card.history.findLast(event => event.from !== event.stage)?.at || latest?.at,
          sourceTitle: card.sourceTitle,
          rejection: rejection?.memo, rejectedVersion: rejection?.version, testFailed: rejection?.testFailed,
          lessonFeedback: feedback.get(issue),
          priorAttempts: attempts.length > 1 ? { count: attempts.length,
            seconds: attempts.reduce((sum, event) => sum + event.elapsedSeconds, 0) } : undefined,
          release: card.history.findLast(event => event.release)?.release })
      }
      for (const item of items.values()) {
        item.archived = archived(item, item)
        item.terminal = terminal(item)
      }
      const warnings = [...page.warnings, warning].filter(Boolean)
      return { items: [...items.values()], syncedAt: page.syncedAt, warnings, syncing: page.syncing, settings: settings(),
        automation: { ...runner.summary(prefix), mediaNotice: mediaNotice(grant) } }
    }

    const { preview, submit, finish } = delivery({
      tapd: ctx.tapd, projects, grant, signal, input, current, target, online, settings, sameTarget,
      prefix, scope, busy, previews, journal, load, readCard, save,
    })

    const ref = input.card
    switch (input.action) {
      case 'board': return board()
      case 'progress': return { sequence: runner.sequence(prefix) }
      case 'recoverCandidate': {
        const issue = ticketId(ref?.id)
        const key = prefix + issue
        const before = readCard(ref)
        const prepared = before.preparation || before.hold?.recovery
        const local = runner.config(prefix).local
        requireBoard(input.checked === true && prepared?.proposed && prepared.batch === input.batch &&
          prepared.local === local && !runner.executing(key), '请核实原批次、关联任务与仓库')
        await repositoryReader(ctx, local, project, issue, signal).candidate(prepared)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(sameTicket(actual, project, issue) && !runner.executing(key) && runner.config(prefix).local === local,
          '项目或任务状态有变，请刷新后核实')
        recoverCandidate(card, actual, prepared)
        rememberHandling(card, prepared, '已找回候选')
        checkCommitOwner(storage, prefix, issue, card.reviews.at(-1))
        save(issue, card)
        runner.releaseDevice(key, prepared)
        return { saved: true }
      }
      case 'recoverIntegration': {
        const issue = ticketId(ref?.id)
        await projects.project('', project)
        const card = readCard(ref)
        const event = reviewState(card)
        const local = runner.config(prefix).local
        requireBoard(event?.kind === 'approve' && event.ref && !event.branch && !card.preparation && event.local === local,
          '请核对当前审阅状态和仓库')
        const result = await repositoryReader(ctx, local, project, issue, signal).integration(event)
        readCard(ref)
        requireBoard(local === runner.config(prefix).local, '仓库绑定已变更')
        checkCommitOwner(storage, prefix, issue, { kind: 'approve', commit: result.branchCommit })
        Object.assign(event, result, { recovered: Date.now() })
        card.revision++
        save(issue, card)
        return result
      }
      case 'previewIntegration':
      case 'integrate': {
        const refs = input.cards
        const previewOnly = input.action === 'previewIntegration'
        requireBoard((previewOnly || input.checked === true) && Array.isArray(refs) && refs.length > 0 && refs.length <= 8 &&
          new Set(refs.map(row => ticketId(row?.id))).size === refs.length, '请确认本次集成范围，最多 8 张且不能重复')
        const local = runner.config(prefix).local
        await projects.project('', project)
        const cards = refs.map(readCard)
        const rows = cards.map((card, index) => {
          const event = reviewState(card)
          const { id, commit } = refs[index]
          requireBoard(!card.hold && !card.pending && !card.preparation && ['pending', 'repair', 'attention'].includes(card.stage) &&
            event?.kind === 'approve' && event.local === local && event.ref && event.commit === commit &&
            !card.reviews.some(row => row.branch && row.commit === commit), '请只选当前仓库已认可且尚未集成的本地候选')
          return { id, ...event }
        })
        const staged = await prepareIntegration(ctx, { local, project }, rows, signal, previewOnly)
        if (previewOnly) {
          refs.forEach(readCard)
          requireBoard(local === runner.config(prefix).local, '绑定项目已更新')
          return staged
        }
        for (const [i, row] of rows.entries()) {
          const actual = await projects.detail(target(row.id))
          current()
          requireBoard(sameTicket(actual, project, row.id) && versionOf(actual) === row.version &&
            !archived(readCard(refs[i]), actual),
          '所选工单已变化，请重新同步和审阅')
        }
        // 发布瞬间锁定这些卡片。Git 已提交事务后即使页面断开也应写完本地回执，不修改验收阶段。
        let locked = false
        try {
          await staged.publish(() => {
            refs.forEach(readCard)
            requireBoard(local === runner.config(prefix).local, '绑定项目已更新')
            for (const entry of staged.entries) checkCommitOwner(storage, prefix, entry.id, { kind: 'approve', commit: entry.integrated })
            for (const row of rows) publishing.add(prefix + row.id)
            locked = true
          })
          for (const [i, entry] of staged.entries.entries()) {
            const card = cards[i]
            Object.assign(reviewState(card), { branch: staged.branch, branchCommit: entry.integrated, published: Date.now() })
            card.revision++
            storage.set(prefix + entry.id, card)
          }
          return { branch: staged.branch, entries: staged.entries }
        } finally {
          if (locked) {
            for (const row of rows) publishing.delete(prefix + row.id)
            runner.notify(prefix)
          }
        }
      }
      case 'preflight':
        await projects.project('', project)
        current()
        return runner.preflight(prefix, project, input.revision, current, signal)
      case 'automation': {
        await projects.project('', project)
        current()
        return runner.control(prefix, project, input, current)
      }
      case 'cleanup': {
        const prepared = readCard(ref).preparation
        requireBoard(input.checked === true && prepared?.batch === input.batch && prepared?.run &&
          prepared.phase !== 'receipt' && !runner.executing(prefix + ref.id), '请核实任务状态')
        await runner.reconcile(prefix, project, ref.id, prepared, current)
        return { saved: true }
      }
      case 'stop': {
        const card = readCard(ref)
        requireBoard(input.checked === true && card.preparation?.run, '请确认停止范围')
        runner.stop(prefix + ref.id, input.batch)
        return { requested: true }
      }
      case 'candidateDiff': {
        const issue = ticketId(ref?.id)
        await projects.project('', project)
        const event = readCard(ref).reviews?.findLast(row => row.kind === 'candidate')
        requireBoard(event?.ref && event.local === runner.config(prefix).local, '没有匹配的本地候选')
        const reader = repositoryReader(ctx, event.local, project, issue, signal)
        requireBoard(await reader.parent(event.commit) === event.base, '候选基线不匹配')
        const diff = await reader.diff(event.base, event.commit)
        readCard(ref)
        requireBoard(event.local === runner.config(prefix).local, '仓库绑定已变更')
        return { diff }
      }
      case 'compareLesson': {
        const issue = ticketId(ref?.id)
        const key = prefix + issue
        await projects.project('', project)
        const card = readCard(ref)
        requireBoard(!analyzing.has(key), '本单正在复盘，请勿重复发起')
        analyzing.add(key)
        try {
          const reply = await compareLesson(ctx, card, input, AbortSignal.any([signal, AbortSignal.timeout(180000)]))
          readCard(ref)
          return reply
        } finally {
          analyzing.delete(key)
        }
      }
      case 'comparison': {
        const issue = ticketId(ref?.id)
        await projects.project('', project)
        const card = readCard(ref)
        const local = runner.config(prefix).local
        const result = await compareRegistered(repositoryReader(ctx, local, project, issue, signal), card)
        readCard(ref)
        requireBoard(runner.config(prefix).local === local, '绑定项目已更新')
        return result
      }
      case 'receipt': {
        const issue = ticketId(ref?.id)
        const prepared = readCard(ref).preparation
        requireBoard(input.kind === 'candidate' && prepared?.phase === 'receipt' && prepared.turn === input.turn &&
          prepared.batch === input.batch && input.checked === true, '请核实当前回执')
        const reader = repositoryReader(ctx, prepared.local, project, issue, signal)
        requireBoard(await reader.parent(input.commit) === input.base, '合并提交与基线不一致')
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(sameTicket(actual, project, issue) && !runner.executing(prefix + issue), '请核实工单和宿主任务')
        finishManaged(card, actual, input)
        checkCommitOwner(storage, prefix, issue, card.reviews.at(-1))
        save(issue, card)
        return { saved: true }
      }
      case 'batches':
      case 'batch': {
        await projects.project('', project)
        current()
        return input.action === 'batches' ? { items: journal.list() } : journal.read(input.token)
      }
      case 'targets': {
        const issue = await online(ticketId(input.issue))
        requireBoard(!issue.warnings?.length, '无法读取工作流，请重试')
        return { choices: issue.transitions.filter(allowedTarget), status: issue.status }
      }
      case 'settings': {
        await projects.project('', project)
        current()
        const ownerFilter = note(input.assignee ?? '', 160)
        const config = settings()
        if (input.destination) {
          const issue = await online(ticketId(input.issue))
          const match = issue.transitions.filter(item => item.id === input.destination && allowedTarget(item))
          requireBoard(!issue.warnings?.length && match.length === 1, '请重新选择有效提测目标')
          requireBoard(input.label === match[0].to, '名称已变更，请重新读取可达目标')
          config.target = match[0].to
          config.targetId = match[0].id
        }
        requireBoard(input.target === undefined, '请从实际可达状态选择提测目标')
        current()
        const allowPreparation = input.allowPreparation === true
        requireBoard(!allowPreparation || (ownerFilter && ownerFilter !== '@unassigned'), '请指定具体处理人后再启用工作流预留')
        const previous = settings()
        requireBoard(input.settingsRevision === (previous.revision ?? 0), '项目设置已更新，请重新读取')
        const changed = input.local !== (runner.config(prefix).local || '')
        runner.setLocal(prefix, project, input)
        if (!changed && previous.assignee !== ownerFilter) runner.pause(prefix)
        storage.set('settings/' + prefix, {
          target: config.target, ...(config.targetId && { targetId: config.targetId }),
          revision: input.settingsRevision + 1, assignee: ownerFilter, allowPreparation,
        })
        runner.notify(prefix)
        for (const [key, batch] of previews) if (batch.scope === scope) previews.delete(key)
        return { saved: true }
      }
      case 'preview': return preview()
      case 'submit': return submit()
      case 'detail': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        current()
        const card = load(issue)
        const previous = card.stage === 'verified' ? card.verified : card.delivery
        const config = settings()
        const handoff = card.stage === 'verified' && !card.pending && !archived(card, actual) &&
          actual.status === config.target && (!config.targetId || config.targetId === actual.statusKey) &&
          allowedTarget({ id: actual.statusKey, to: actual.status })
        return { issue: actual, card, mediaNotice: mediaNotice(grant), version: versionOf(actual), handoff, archived: archived(card, actual),
          terminal: terminal(actual), changes: ['verification', 'verified'].includes(card.stage) ? differences(actual, previous) : [] }
      }
      case 'manual': {
        // 需要多步或补字段时，只接收用户已在 TAPD 完成的操作，并绑定当前详情。
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        const config = settings()
        requireBoard(input.version === versionOf(actual) && card.stage === 'verified' && !card.pending,
          '工单或验收记录已变更，请重新核对')
        requireBoard(!archived(card, actual) && actual.statusKey && actual.status === config.target &&
          (!config.targetId || actual.statusKey === config.targetId) &&
          allowedTarget({ id: actual.statusKey, to: actual.status }), '请先在 TAPD 完成流转并核对目标')
        const release = note(input.release, 120)
        const memo = note(input.memo)
        requireBoard(input.checked === true && memo && release, '请核对 TAPD 记录，填写实际版本和核实依据')
        const destination = { id: actual.statusKey, to: actual.status }
        record(card, 'manual', 'submitted', { release, memo, destination, remote: actual.status })
        save(issue, card)
        return { saved: true }
      }
      case 'disableHandling': {
        const card = readCard(ref)
        requireBoard(!card.preparation && !card.pending && input.checked === true, '请等待处理中任务结束')
        const entry = card.history.find(row => row.action === 'handling' && row.batch === input.batch &&
          row.at === input.at && row.reuse)
        requireBoard(entry, '处置记录已变更')
        entry.reuse = false
        // 仅同步原本有效的恢复版本，不能让已有的过期回执重新生效。
        if (card.hold?.recovery && card.hold.recovery.revision === card.revision) card.hold.recovery.revision++
        card.revision++
        save(ref.id, card)
        return { saved: true }
      }
      case 'release': {
        await projects.project('', project)
        const card = readCard(ref)
        requireBoard(card.preparation && card.preparation.batch === input.batch && input.checked === true, '请核对预留批次和执行状态')
        requireBoard(!runner.executing(prefix + ref.id), '请等待任务结束')
        if (card.preparation.run) {
          rememberHandling(card, card.preparation, '已核实并解除预留')
          // 过期或远端已关闭的单据也要能解除锁，禁止下一批自动重发。
          card.hold = { batch: input.batch, version: card.preparation.version, at: Date.now(), run: card.preparation.run,
            elapsedSeconds: card.preparation.elapsedSeconds, timings: card.preparation.timings, calls: card.preparation.calls,
            ...(card.preparation.proposed && { recovery: { ...card.preparation, revision: card.revision + 1 } }),
            media: card.preparation.media, visualCalls: card.preparation.visualCalls, cleanup: card.preparation.cleanup, monitor: card.preparation.monitor,
            proposed: card.preparation.proposed, marker: card.preparation.marker,
            reason: card.preparation.reason || '人工解除执行预留，请核实宿主历史' }
        }
        // 分发回执可能丢失。先保留在修复中，只有用户主动放回待处理才允许夜间重新接单。
        if (card.preparation.dispatch && card.stage === 'pending') {
          record(card, 'take', 'repair', { memo: '已解除手动分发预留，请核对会话结果' })
        }
        runner.releaseDevice(prefix + ref.id, card.preparation)
        delete card.preparation
        card.revision++
        save(ref.id, card)
        return { saved: true }
      }
      case 'brief': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        const examples = projectLessons(storage, prefix)
        requireBoard(sameTicket(actual, project, issue), '请核对项目与工单')
        requireBoard(actual.title === input.title && actual.updated === input.updated, '工单已变化，请先刷新再准备材料')
        return { text: repairBrief(actual, card, examples, true) }
      }
      case 'decision':
      case 'lesson': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(!card.preparation, '请先核实工作流执行状态并解除预留')
        if (input.action === 'lesson') editLesson(card, input)
        else {
          decide(card, actual, input)
          delete card.hold
          checkCommitOwner(storage, prefix, issue, card.reviews.at(-1))
        }
        save(issue, card)
        return { saved: true, revision: card.revision }
      }
      case 'dispatch': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(!card.pending && !archived(card, actual) && ['pending', 'repair', 'attention'].includes(card.stage),
          '工单已进入其他阶段，请重新选择')
        requireBoard(!card.hold && !card.preparation && !['approve', 'takeover', 'complete', 'candidate', 'revoke'].includes(reviewState(card)?.kind),
          '本单已接管或已有处理结果，请先核实审阅状态')
        requireBoard(input.title === actual.title && input.updated === actual.updated, '远端工单已变化，请同步后重新确认')
        // 旧版入口与工作流共用工单预留。宿主入队和本地存储不能原子提交，回执不明时保留预留。
        if (input.claim === true) {
          requireBoard(sameTicket(actual, project, issue), '请核对项目和工单')
          card.sourceTitle = actual.title
          card.revision++
          card.preparation = { dispatch: true, revision: card.revision, batch: randomUUID(),
            version: versionOf(actual), at: Date.now() }
          save(issue, card)
          return { ready: true, batch: card.preparation.batch }
        }
        return { ready: true }
      }
      case 'plan': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(input.version === versionOf(actual), '远端缺陷已更新，请重新核对计划')
        requireBoard(!card.preparation, '请先核实工作流执行状态并解除预留')
        savePlan(card, actual, input)
        card.sourceTitle = actual.title
        save(issue, card)
        return { saved: true, revision: card.revision }
      }
      case 'move': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(input.version === versionOf(actual), '工单已变更，请重新打开详情核对')
        requireBoard(!card.preparation && !card.hold, '请先核实工作流执行状态并完成接管')
        if (input.move === 'take' || input.move === 'defer') take(card, actual, input)
        else {
          const decision = reviewState(card)
          const sending = ['send', 'resend'].includes(input.move)
          if (sending || input.move === 'verify') {
            const hash = input.move === 'verify' ? card.commit : note(input.commit, 160)
            const linked = hash && card.reviews?.findLast(row => row.ref &&
              [row.commit, row.integrated, row.branchCommit].some(value => value?.startsWith(hash.toLowerCase())))
            requireBoard(!linked || decision?.ref === linked.ref || decision?.kind === 'complete',
              '请先重新审阅候选或登记人工处理结果')
          }
          if (input.move === 'send' && decision?.kind === 'complete') {
            requireBoard(decision.outcome === '已解决', '当前人工结果无需送验，请先核实处理结论')
          }
          if ((['send', 'verify'].includes(input.move) || (input.move === 'resend' && decision?.ref)) && decision && decision.kind !== 'return') {
            requireBoard(['approve', 'complete'].includes(decision.kind), '请先完成代码审阅或人工处理')
            requireBoard(decision.version === versionOf(actual), '工单有变，请重新审阅')
            // 本地候选可能尚未进入目标分支。允许逐个拣选后登记等价提交，拒绝夹带无关修改。
            if (decision.ref) {
              requireBoard(decision.local === runner.config(prefix).local, '请核对候选仓库')
              const reader = repositoryReader(ctx, decision.local, project, issue, signal)
              const integrated = input.move === 'verify' ? card.commit : note(input.commit, 160)
              const parent = await reader.parent(integrated)
              await reader.included(integrated)
              if (integrated !== decision.commit) {
                const expected = await reader.diff(decision.base, decision.commit)
                requireBoard(expected && expected === await reader.diff(parent, integrated), '集成差异已变化，请重新审阅')
              }
              const refreshed = await projects.detail(target(issue))
              readCard(ref)
              requireBoard(sameTicket(refreshed, project, issue) && versionOf(refreshed) === input.version, '工单有变，请刷新')
              requireBoard(decision.local === runner.config(prefix).local, '仓库绑定已变化')
              checkCommitOwner(storage, prefix, issue, { kind: 'approve', commit: integrated })
              decision.integrated = integrated
            } else if (input.move === 'verify') requireBoard(!decision.commit || decision.commit === card.commit, '送验提交已变更')
            else if (decision.commit) requireBoard(note(input.commit, 160) === decision.commit, '关联提交已变更，请先重新审阅')
          }
          move(card, input, actual)
          // 相同送验版本保留代码意见，重新送验仍要求重新审阅。
          if ((input.move === 'send' || (input.move === 'resend' && decision?.ref)) && ['approve', 'complete'].includes(decision?.kind)) decision.offset = card.history.length
          // 只把已经核对过的认可版本关联到送验快照。手工补交或换提交不能沿用旧候选的经验。
          if (sending && decision?.kind === 'approve' && decision.version === input.version && decision.lessonRefs?.length &&
              [decision.commit, decision.integrated].includes(card.commit)) {
            card.delivery.lessonRefs = decision.lessonRefs
          }
        }
        card.sourceTitle = actual.title
        save(issue, card)
        return { saved: true }
      }
      case 'reconcile': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(card.pending && !busy.has(prefix + issue), '请等待提测结束后刷新卡片')
        requireBoard(input.version === versionOf(actual), '远端工单已变更，请重新回读核对')
        const { release, destination, batch } = card.pending
        const memo = note(input.memo)
        requireBoard(input.checked === true && memo, '请核实 TAPD 流转人、时间和版本，填写核对依据')
        // 到达相同状态无法证明流转属于本批。必须显式核实版本，也可以登记为其他批次。
        if (input.outcome === 'mine') {
          requireBoard(actual.statusKey === destination.id && input.release === release,
            '请核对目标状态并再次输入上次版本号')
          finish(card, actual, memo)
        } else {
          const external = input.outcome === 'external' && actual.statusKey === destination.id
          requireBoard(external || (input.outcome === 'reset' && actual.statusKey !== destination.id),
            '请根据远端状态选择核对结论')
          delete card.pending
          delete card.verified
          record(card, external ? 'external' : 'reset', external ? 'submitted' : 'attention',
            { memo, remote: actual.status, release, destination, batch: batch || '' })
        }
        save(issue, card)
        return { stage: card.stage }
      }
      default: throw new BoardError('未知操作')
    }
  }

  ctx.server.route('POST', '/api/repair-board/:action', async req => {
    ctx.apps.checkRequest(req)
    req.response.setHeader('cache-control', 'no-store')
    try {
      return await open({ ...req.body, action: req.params.action }, req.signal)
    } catch (error) {
      return { reconnect: !!(error instanceof BoardError && /连接已|重新连接 TAPD|连接 TAPD 后/.test(error.message)), problem: explain(error, '操作未完成，请检查 Apps 中的 TAPD 连接、项目权限和网络，再刷新看板') }
    }
  })
}
