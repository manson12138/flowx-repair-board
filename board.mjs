import { createHash } from 'node:crypto'

export class BoardError extends Error {}

export function explain(error, fallback) {
  return error instanceof BoardError ? error.message : fallback
}

export function requireBoard(condition, message) {
  if (!condition) throw new BoardError(message)
}

export function note(value, limit = 2000) {
  requireBoard(typeof value === 'string' && value.trim().length <= limit, '请检查输入内容和长度')
  return value.trim()
}

export function ticketId(value) {
  requireBoard(typeof value === 'string' && /^\d{1,32}$/.test(value), '请选择有效的 TAPD 编号')
  return value
}

export function emptyCard() {
  return { stage: 'pending', revision: 0, history: [] }
}

// 验收结论只对应当时看到的缺陷版本。处理人或状态变更后必须重新确认。
export function versionOf(issue) {
  // 描述可能包含附件或长文本，只在快照中保留摘要。目录摘要不能代替在线详情。
  return createHash('sha256').update(JSON.stringify([
    issue.id, issue.statusKey, issue.assignee, issue.updated, issue.title, issue.description,
  ])).digest('hex')
}

export function snapshot(issue) {
  return {
    version: versionOf(issue), descriptionHash: descriptionHash(issue), status: issue.status || '', statusKey: issue.statusKey || '',
    assignee: issue.assignee || '', updated: issue.updated || '', title: issue.title || '',
  }
}

export function differences(issue, previous) {
  if (!previous?.version) return ['缺少完整验收快照，请重新送验']
  const labels = { statusKey: '状态', assignee: '处理人', title: '标题', updated: '更新时间' }
  const changes = []
  for (const [key, label] of Object.entries(labels)) {
    if (previous[key] !== (issue[key] || '')) {
      changes.push(label + '：' + (previous[key] || '空') + ' → ' + (issue[key] || '空'))
    }
  }
  if (previous.descriptionHash !== descriptionHash(issue)) changes.push('缺陷描述已修改')
  return changes
}

function descriptionHash(issue) {
  return createHash('sha256').update(String(issue.description ?? '')).digest('hex')
}

export function matchesIssue(issue, previous) {
  return previous?.version === versionOf(issue)
}

const finalNames = /^(?:已)?(?:关闭|拒绝|驳回|终止|完成|取消|作废|结束|废弃|归档|不予处理|不修复|重复|无需修复|验证通过|验证完成|已验证|closed|done|rejected|cancelled|canceled|end|verified|invalid|duplicate)$/i
const handoffNames = /^(?:已提测|待提测|待测试|待验证|待验收|提交测试|提交验证|测试中|提测|送测|已送测|待测|测试待验证|ready for (?:qa|testing)|in testing|testing|submitted for testing)$/i

export function terminal(issue) {
  return [issue.statusKey, issue.status].some(value => finalNames.test(String(value || '').trim()))
}

// 只展示连接器实际提供的单步目标。未知名称和终态一律留给 TAPD 人工处理。
export function allowedTarget(target) {
  return !!target?.id && handoffNames.test(target.to) && !terminal({ statusKey: target.id, status: target.to })
}

export function archived(card, issue) {
  if (card.pending) return false
  if (terminal(issue)) return true
  return !!card.archived && card.archived === issue.statusKey
}

export function record(card, action, stage, fields = {}) {
  card.history.push({ at: Date.now(), action, from: card.stage, stage, ...fields })
  card.stage = stage
  card.revision++
}

// 除提测外，移卡只影响本机。退回与复测失败都保留原验收记录。
export function move(card, input, issue) {
  const memo = note(input.memo)
  const commit = note(input.commit, 160)
  requireBoard(!card.pending, '请先核实上次提测结果')
  switch (input.move) {
    case 'archive':
      requireBoard(!card.archived && !terminal(issue) && issue.statusKey, '请核对当前归档状态')
      card.archived = issue.statusKey
      record(card, 'archive', card.stage, { memo, remote: issue.status })
      return
    case 'restore':
      requireBoard(card.archived && !terminal(issue), '终态缺陷请先在 TAPD 重新打开')
      delete card.archived
      record(card, 'restore', card.stage, { memo, remote: issue.status })
      return
    case 'resend':
    case 'send':
      // 重新送验只建立新基线，旧的通过结论不可直接沿用。
      requireBoard((input.move === 'resend' ? ['verification', 'verified'] : ['pending', 'attention', 'repair']).includes(card.stage), '当前阶段无法送验')
      requireBoard(memo, '请填写修复说明和验证步骤')
      requireBoard(!terminal(issue) && !archived(card, issue), '请先重新打开缺陷或恢复卡片')
      delete card.archived
      delete card.verified
      requireBoard(!card.plan?.steps.some(step => !step.done), '请先完成修复计划里的检查项')
      card.commit = commit
      card.delivery = snapshot(issue)
      record(card, input.move, 'verification', { memo, commit, remote: issue.status, checklist: card.plan?.steps.map(step => step.text) || [] })
      break
    case 'verify':
      requireBoard(card.stage === 'verification', '请先送验')
      requireBoard(memo, '请填写本次验证结果')
      requireBoard(!archived(card, issue) && matchesIssue(issue, card.delivery), '工单已变更，请退回后重新送验')
      card.verified = snapshot(issue)
      record(card, 'verify', 'verified', { memo, remote: issue.status })
      break
    case 'undo':
      requireBoard(card.stage === 'verified', '只能撤销本地验收')
      delete card.verified
      record(card, 'undo', 'verification', { memo })
      break
    case 'reject':
      requireBoard(['verification', 'verified', 'submitted'].includes(card.stage), '当前阶段无法退回')
      requireBoard(memo, '请填写退回原因')
      delete card.verified
      // 退回后下一轮必须重新核对原检查项，历史里的送验快照仍保留。
      if (card.plan) card.plan.steps = card.plan.steps.map(step => ({ ...step, done: false }))
      if (card.lesson) {
        card.lesson.enabled = false
        if (input.testFailed === true) card.lesson.testFailed = true
      }
      record(card, 'reject', 'attention', { memo, version: versionOf(issue),
        ...(input.testFailed === true && { testFailed: true, lessonRefs: card.delivery?.lessonRefs }) })
      break
    default:
      throw new BoardError('未知的看板操作')
  }
}

export function checkReady(card, issue, target) {
  requireBoard(card.stage === 'verified' && !card.pending, '请先验收或核实上次提测')
  requireBoard(allowedTarget(target) && !archived(card, issue), '已归档或目标不属于提测状态')
  requireBoard(matchesIssue(issue, card.verified), '状态、处理人或内容已变更，请重新验收')
  requireBoard(issue.statusKey && issue.statusKey !== target.id, '请核对当前状态')
  requireBoard(!issue.warnings?.length, '暂时无法读取 TAPD 流转规则')
  const options = issue.transitions.filter(item => item.id === target.id || item.to === target.id)
  requireBoard(options.length === 1 && options[0].id === target.id && options[0].to === target.to,
    '目标已变更或无法直接到达，请在 TAPD 核对工作流')
}

// 按项目配置的名称匹配，只允许一步到达。目标标识和显示名一起绑定到预览。
export function planTarget(card, issue, name, key = '') {
  requireBoard(!issue.warnings?.length, '暂时无法读取 TAPD 流转规则')
  const matches = issue.transitions.filter(item => item.to === name && item.id && (!key || item.id === key))
  requireBoard(matches.length === 1, matches.length ? '存在同名目标，请在项目设置中选择目标编号' :
    '当前状态无法直接提测，请在 TAPD 核对中间步骤、权限和必填字段')
  const target = matches[0]
  checkReady(card, issue, target)
  return { id: target.id, to: target.to }
}
