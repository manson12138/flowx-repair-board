import { randomUUID } from 'node:crypto'
import { lessonScope } from './client.modules/lessons.js'
import { requireBoard, note, versionOf, archived, move, matchesIssue } from './board.mjs'

// 代码意见和验收分开保存。新一轮送验或退回不能继承之前的认可。
export function reviewState(card) {
  const last = card.reviews?.at(-1)
  if (last && !card.history.slice(last.offset).some(event => ['send', 'resend', 'reject'].includes(event.action))) return last
}

function commitId(value) {
  const id = note(value ?? '', 64)
  requireBoard(!id || /^[a-f\d]{7,40}$|^[a-f\d]{64}$/i.test(id), '请填写本单的 Git 提交编号')
  return id
}

// 手工录入也需排除同项目中已登记的相同提交或短哈希冲突。
export function checkCommitOwner(storage, prefix, id, event) {
  if (!['candidate', 'complete', 'approve'].includes(event.kind) || !event.commit) return
  const commit = event.commit.toLowerCase()
  if (!/^[a-f\d]{7,64}$/.test(commit)) return
  for (const [key, other] of storage.entries(prefix)) {
    if (key === prefix + id) continue
    const refs = [other.commit, ...(other.reviews || []).flatMap(entry => [entry.commit, entry.branchCommit, entry.integrated])]
    for (const ref of refs) {
      if (typeof ref !== 'string' || !/^[a-f\d]{7,64}$/i.test(ref)) continue
      const existing = ref.toLowerCase()
      requireBoard(!existing.startsWith(commit) && !commit.startsWith(existing), '该提交与另一张工单的记录重合，请核对完整提交或关联重复工单')
    }
  }
}

// 不信任客户端传来的旧阶段或提交。候选由审阅人对照宿主工作区确认，不能推断已合并。
export function decide(card, issue, input, reported = false) {
  const version = versionOf(issue)
  requireBoard(input.version === version && !card.pending && !archived(card, issue), '工单已变更或待核实，请刷新后处理')
  requireBoard(['pending', 'attention', 'repair', 'verification'].includes(card.stage), '请先撤销验收或在详情中退回')
  const prior = reviewState(card)
  const kind = input.kind
  const memo = note(input.memo ?? '')
  const stage = card.stage
  const event = { kind, version, memo, at: Date.now(), updated: issue.updated || '', status: issue.statusKey || '' }
  switch (kind) {
    case 'handoff':
      requireBoard(reported && memo, '请通过工作流登记人工处理原因')
      event.evidence = note(input.evidence)
      break
    case 'candidate':
      requireBoard(stage !== 'verification' && prior?.kind !== 'takeover', '请先处理已有送验或接管')
      event.commit = commitId(input.commit)
      event.base = commitId(input.base)
      event.evidence = note(input.evidence ?? '')
      requireBoard(event.commit && memo && event.evidence && (reported || input.checked === true), '请核对提交、修改说明及验证范围')
      break
    case 'approve':
    case 'revoke': {
      const undo = kind === 'revoke'
      requireBoard(undo ? prior?.kind === 'approve' : !['takeover', 'approve', 'complete'].includes(prior?.kind), '审阅状态已变化')
      const candidate = ['candidate', 'revoke', 'approve'].includes(prior?.kind) ? prior : undefined
      const commit = candidate?.commit || (stage === 'verification' ? card.commit : '')
      requireBoard(commit && commit === input.commit, '没有匹配的候选提交')
      if (!undo) {
        requireBoard(candidate ? candidate.version === version : matchesIssue(issue, card.delivery), '工单内容有变，请重新登记或送验')
        requireBoard(input.checked === true, '请先核对代码')
      }
      Object.assign(event, { commit, base: candidate?.base, version: candidate?.version || version,
        lessonRefs: candidate?.lessonRefs,
        ref: candidate?.ref, local: candidate?.local, evidence: candidate?.evidence, summary: candidate?.summary || candidate?.memo, slow: !undo && input.slow === true })
      break
    }
    case 'return':
    case 'takeover':
      requireBoard(prior?.kind !== 'takeover' && input.checked === true, '请先核实关联任务已停止')
      requireBoard(kind !== 'return' || memo, '请填写退回原因')
      if (kind === 'takeover' && card.hold?.version === version) event.interruptedBatch = card.hold.batch
      event.commit = prior?.commit || card.commit || ''
      if (card.lesson) card.lesson.enabled = false
      if (stage === 'verification') move(card, { move: 'reject', memo: memo || '人工接管', commit: '' }, issue)
      break
    case 'complete':
      requireBoard(prior?.kind === 'takeover', '请先接管当前工单')
      requireBoard(['已解决', '无需修改', '服务端处理', '预期变化'].includes(input.outcome), '请选择处理结果')
      event.outcome = input.outcome
      event.commit = commitId(input.commit)
      requireBoard(memo || event.commit, '请关联提交或说明结果')
      // 仅整理人工明确写下的短结论，保留已有经验。推测动机和混合提交不能自动变成规则。
      if (!card.lesson && event.outcome === '已解决' && memo && memo.length <= 400 &&
          prior.version === version && (prior.interruptedBatch || card.reviews.some(row => row.version === version &&
            ['candidate', 'handoff', 'return'].includes(row.kind)))) {
        const tags = card.plan?.tags || []
        card.lesson = { tag: tags.length === 1 ? tags[0] : '', text: memo, at: event.at, enabled: false, draft: true }
      }
      break
    default:
      requireBoard(false, '未知审阅操作')
  }
  event.offset = card.history.length
  card.reviews ??= []
  card.reviews.push(event)
  card.revision++
  card.sourceTitle = issue.title
}

// 仅明确确认的项目经验可参与匹配。无标签时的短语匹配须单独填写。
export function editLesson(card, input) {
  requireBoard(card.reviews?.length, '缺少复盘来源')
  if (input.remove === true) delete card.lesson
  else {
    const tag = note(input.tag, 40)
    const text = note(input.text, 400)
    const compared = input.compared === true
    requireBoard((tag || compared) && text, '请填写适用标签和经验')
    const at = Date.now()
    const scope = lessonScope(input, at)
    requireBoard(scope, '标题短语请留空或填写 2 至 40 字，并核对有效期')
    card.lesson = { tag, text, version: randomUUID(), enabled: !compared && input.enabled === true, at, ...scope,
      ...(compared && { draft: true, compared: true }) }
  }
  card.revision++
}
