import { randomUUID } from 'node:crypto'
import { requireBoard } from './board.mjs'

// 只生成固定频率的五段表达式，时段以当地整点为界，结束小时不接新单。
export function intakeSchedule(input) {
  if (!input) return
  const { timezone, interval, start, end, minute } = input
  requireBoard(typeof timezone === 'string' && timezone.length <= 80 && timezone.trim(), '请填写时区')
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }) }
  catch { requireBoard(false, '请使用有效时区，例如 Asia/Shanghai') }
  requireBoard([0, 5, 10, 15, 30, 60].includes(interval) &&
    Number.isInteger(start) && start >= 0 && start <= 23 && Number.isInteger(end) && end > start && end <= 24 &&
    Number.isInteger(minute) && minute >= 0 && minute < 60, '请核对定时频率与接单时段')
  const hours = end === start + 1 ? String(start) : start + '-' + (end - 1)
  const cron = interval ? (interval === 60 ? '0' : '*/' + interval) + ' ' + hours + ' * * *' :
    minute + ' ' + start + ' * * *'
  return { timezone, interval, start, end, minute, cron }
}

export function intakeOpen(schedule, now = Date.now()) {
  if (!schedule) return true
  const hour = Number(new Intl.DateTimeFormat('en-GB', {
    timeZone: schedule.timezone, hour: '2-digit', hourCycle: 'h23',
  }).format(now))
  return hour >= schedule.start && hour < schedule.end
}

// 专用画布只允许看板更新自己保存的版本。手动选择的工作流和外部编辑过的画布不覆盖。
export function saveTimer(ctx, project, previous, schedule) {
  const definitions = ctx.definitions
  requireBoard(ctx.get?.('schedule') && definitions?.saveGraph && definitions.setTriggersEnabled, '当前 Flowx 定时服务不可用')
  const record = previous && definitions.get(previous.id)
  const reuse = record && record.revision === previous.revision
  const id = reuse ? previous.id : 'workflow-' + randomUUID()
  const saved = definitions.saveGraph({
    id, title: reuse ? record.title : '看板定时修复 · ' + project,
    nodes: [
      { id: 'manual', type: 'trigger.manual', config: {}, position: { x: 80, y: 80 } },
      { id: 'timer', type: 'trigger.schedule', config: { cron: schedule.cron, timezone: schedule.timezone }, position: { x: 80, y: 280 } },
      { id: 'repair', type: 'repair.run', config: { project }, position: { x: 440, y: 180 } },
    ],
    edges: ['manual', 'timer'].map(from => ({ id: from + '-start', from, to: 'repair' })),
  }, { disableTriggers: true })
  return { id: saved.id, revision: saved.revision }
}

export function timerMatches(ctx, timer) {
  return Boolean(timer?.revision && ctx.definitions.get(timer.id)?.revision === timer.revision)
}
