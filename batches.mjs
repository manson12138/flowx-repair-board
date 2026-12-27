import { requireBoard } from './board.mjs'

// 工单与批次分别落盘。主机在两次保存间中断时，按工单自己的历史恢复结果，禁止自动重放。
export function createJournal(storage, prefix, load, running) {
  const root = 'batches/' + prefix
  const keyFor = id => {
    requireBoard(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id), '请选择有效批次')
    return root + id
  }

  function read(id) {
    const key = keyFor(id)
    const batch = storage.get(key)
    requireBoard(batch, '尚未找到该批次，请刷新看板')
    if (running.has(key)) return batch
    let changed = false
    for (const row of batch.rows) {
      if (!['waiting', 'running', 'unknown'].includes(row.state)) continue
      const event = load(row.id).history.findLast(item => item.batch === id)
      const state = { start: 'unknown', submitted: 'submitted', reset: 'reset', external: 'external', failed: 'failed' }[event?.action]
      if (row.state === state || (row.state === 'unknown' && !event)) continue
      row.state = state || 'interrupted'
      row.status = event?.remote || ''
      row.problem = { unknown: '回执不完整，请人工核对', interrupted: '批次中断，尚未写入',
        failed: '流转失败，请检查权限和必填字段', reset: '已核实未生效', external: '人工核实属于其他批次' }[row.state] || ''
      changed = true
    }
    if (!batch.ended || changed) {
      batch.ended ||= Date.now()
      storage.set(key, batch)
    }
    return batch
  }

  function list() {
    return storage.entries(root).map(([key, batch]) => {
      const current = !batch.ended || batch.rows.some(row => row.state === 'unknown')
        ? read(key.slice(root.length)) : batch
      const { id, release, started, ended, rows } = current
      return { id, release, started, ended: ended || 0, total: rows.length,
        done: rows.filter(item => !['waiting', 'running'].includes(item.state)).length,
        submitted: rows.filter(item => item.state === 'submitted').length,
        unknown: rows.filter(item => item.state === 'unknown').length }
    }).sort((a, b) => b.started - a.started)
  }

  async function execute(id, release, batch, process, current) {
    const key = keyFor(id)
    requireBoard(!storage.get(key) && !running.has(key), '此批次已经开始，请查看提测记录')
    const rows = batch.rows.map(row => ({
      id: row.id, title: row.title || '', commit: row.commit || '',
      state: row.problem ? 'skipped' : 'waiting', problem: row.problem || '',
    }))
    const log = { id, release, started: Date.now(), target: batch.name, rows }
    const save = () => storage.set(key, log)
    running.add(key)
    try {
      save()
      for (const ref of batch.ready) {
        current()
        const row = rows.find(item => item.id === ref.id)
        row.state = 'running'
        save()
        Object.assign(row, await process(ref, release, id))
        save()
      }
      log.ended = Date.now()
      save()
      return log
    } finally {
      running.delete(key)
    }
  }

  return { list, read, execute }
}
