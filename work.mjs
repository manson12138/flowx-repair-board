import { requireBoard, note, archived, record } from './board.mjs'

const priorities = ['normal', 'urgent', 'low']
const workingStages = ['pending', 'attention', 'repair']

// 计划只附着在已有缺陷上。通过卡片修订号串行提交整份清单，避免两个窗口合并出错误的勾选结果。
export function savePlan(card, issue, input) {
  requireBoard(!card.pending && !archived(card, issue), '请先核实结果或恢复卡片')
  requireBoard(workingStages.includes(card.stage), '送验后已冻结修复计划，请先退回修复')
  const priority = input.priority
  requireBoard(priorities.includes(priority), '请选择优先级')
  requireBoard(Array.isArray(input.tags) && input.tags.length <= 8, '每张卡最多 8 个标签')
  const tags = [...new Set(input.tags.map(tag => note(tag, 22)).filter(Boolean))]
  requireBoard(Array.isArray(input.steps) && input.steps.length <= 30, '每张卡最多 30 个检查项')
  const steps = input.steps.map(item => {
    const text = note(item?.text, 180)
    requireBoard(text && typeof item.done === 'boolean', '检查项需要说明和完成状态')
    return { text, done: item.done }
  })
  requireBoard(new Set(steps.map(item => item.text)).size === steps.length, '请合并重复的检查项')
  const plan = { priority, tags, steps, pinned: input.pinned === true, memo: note(input.memo) }
  card.plan = plan
  record(card, 'plan', card.stage, { plan })
}

// 本地接手和真实 Agent 会话相互独立，移动卡片不启动任务、不更改远端。
export function take(card, issue, input) {
  requireBoard(workingStages.includes(card.stage) && !card.pending && !archived(card, issue), '当前卡片无法调整修复进度')
  const start = input.move === 'take'
  requireBoard(start ? card.stage !== 'repair' : card.stage === 'repair', '修复进度已变化，请刷新')
  record(card, input.move, start ? 'repair' : 'pending', { memo: note(input.memo), remote: issue.status || '' })
}
