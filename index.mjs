import { delivery } from './delivery.mjs'
import { savePlan, take } from './work.mjs'
import { createJournal } from './batches.mjs'
import { createHash, randomUUID } from 'node:crypto'
import {
  BoardError, requireBoard, ticketId, note, emptyCard, record, move, explain,
  differences, allowedTarget, archived, terminal, versionOf,
} from './board.mjs'

export const inject = ['server', 'apps', 'projects:tapd', 'tapd']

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
  const storage = ctx.storage
  const settingsFor = prefix => storage.get('settings/' + prefix) ?? { repository: '', target: '已提测' }
  const previews = new Map()
  const busy = new Set()
  const running = new Set()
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
      const card = load(ticketId(ref?.id))
      requireBoard(card.revision === ref.revision, '卡片已更新，请刷新看板')
      return card
    }
    function save(issue, card) {
      current()
      storage.set(prefix + issue, card)
    }
    async function online(issue) {
      current()
      const detail = await ctx.tapd.get(target(issue), signal)
      current()
      requireBoard(detail.id === issue && detail.project === project && detail.kind === 'bug', '请核对项目和缺陷编号')
      return detail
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
      for (const [key, card] of storage.entries(prefix)) {
        const issue = key.slice(prefix.length)
        const item = items.get(issue) ?? { id: issue, title: card.sourceTitle || '', ...card.delivery, missing: true }
        const latest = card.history.at(-1)
        items.set(issue, { ...item, stage: card.stage, revision: card.revision,
          commit: card.commit, last: latest, pending: card.pending, archived: card.archived,
          plan: card.plan, entered: card.history.findLast(event => event.from !== event.stage)?.at || latest?.at,
          sourceTitle: card.sourceTitle,
          rejection: card.history.findLast(event => event.action === 'reject')?.memo,
          release: card.history.findLast(event => event.release)?.release })
      }
      for (const item of items.values()) {
        item.archived = archived(item, item)
        item.terminal = terminal(item)
      }
      const warnings = [...page.warnings, warning].filter(Boolean)
      return { items: [...items.values()], syncedAt: page.syncedAt, warnings, syncing: page.syncing, settings: settings() }
    }

    const { preview, submit, finish } = delivery({
      tapd: ctx.tapd, projects, grant, signal, input, current, target, online, settings, sameTarget,
      prefix, scope, busy, previews, journal, load, readCard, save,
    })

    const ref = input.card
    switch (input.action) {
      case 'board': return board()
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
        const repository = note(input.repository, 120)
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
        storage.set('settings/' + prefix, { ...config, repository, assignee: ownerFilter })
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
        return { issue: actual, card, version: versionOf(actual), handoff, archived: archived(card, actual),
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
      case 'dispatch': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(!card.pending && !archived(card, actual) && ['pending', 'repair', 'attention'].includes(card.stage),
          '工单已进入其他阶段，请重新选择')
        requireBoard(input.title === actual.title && input.updated === actual.updated, '远端工单已变化，请同步后重新确认')
        return { ready: true }
      }
      case 'plan': {
        const issue = ticketId(ref?.id)
        const actual = await projects.detail(target(issue))
        const card = readCard(ref)
        requireBoard(input.version === versionOf(actual), '远端缺陷已更新，请重新核对计划')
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
        if (input.move === 'take' || input.move === 'defer') take(card, actual, input)
        else move(card, input, actual)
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
