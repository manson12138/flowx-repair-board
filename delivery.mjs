import { randomUUID } from 'node:crypto'
import { explain, requireBoard, ticketId, note, record, planTarget, checkReady, versionOf } from './board.mjs'

// 只有此模块允许将本地验收记录流转到 TAPD。会话、卡片和批次锁由主机实例共享。
export function delivery({
  tapd, projects, grant, signal, input, current, target, online, settings, sameTarget,
  prefix, scope, busy, previews, journal, load, readCard, save,
}) {
  async function preview() {
    requireBoard(grant.method !== 'oauth', '当前连接只支持读取，请在 Apps 更换连接方式')
    const { target: name, targetId = '' } = settings()
    requireBoard(name, '请填写项目的提测目标状态')
    const refs = input.cards
    requireBoard(Array.isArray(refs) && refs.length && refs.length <= 50, '每批请选择 1 至 50 张缺陷')
    const ids = refs.map(ref => ticketId(ref?.id))
    requireBoard(new Set(ids).size === ids.length, '清单中有重复缺陷')
    const rows = []
    const ready = []
    for (const ref of refs) {
      current()
      const row = { id: ref.id }
      try {
        const issue = await online(ref.id)
        const card = readCard(ref)
        Object.assign(row, { title: issue.title, status: issue.status, assignee: issue.assignee, commit: card.commit })
        const destination = planTarget(card, issue, name, targetId)
        ready.push({ id: ref.id, revision: ref.revision, destination, targetId })
        row.destination = destination
      } catch (error) {
        row.problem = explain(error, '读取失败，请检查连接和项目权限')
      }
      rows.push(row)
    }
    current()
    for (const [key, value] of previews) if (value.expires <= Date.now()) previews.delete(key)
    requireBoard(sameTarget(name, targetId), '项目设置已更改，请刷新看板')
    const token = randomUUID()
    if (ready.length) {
      requireBoard(previews.size < 100, '待确认清单过多，请稍后再试')
      previews.set(token, { scope, ready, rows, name, targetId, expires: Date.now() + 300000 })
    }
    return { token, rows, target: name }
  }

  // 写前先落盘。连接中断、主机重启或回执丢失时，只开放回读核对，禁止自动重发。
  async function submitOne(ref, release, batch) {
    const { id, destination } = ref
    const key = prefix + id
    requireBoard(!busy.has(key), '正在提测，请稍后核对')
    busy.add(key)
    try {
      const issue = await online(id)
      requireBoard(sameTarget(destination.to, ref.targetId), '目标状态已更改，请重新预览')
      // 工作流配置读取可能较慢。临写前再读详情，避免把工作流查询期间的改派带进写入。
      const refreshed = await projects.detail(target(id))
      const card = readCard(ref)
      requireBoard(versionOf(refreshed) === versionOf(issue), '写入前工单发生变化，已跳过，请重新核对')
      checkReady(card, issue, destination)
      card.pending = { destination, release, at: Date.now(), batch, source: issue.statusKey }
      record(card, 'start', 'attention', { destination, release, batch, remote: issue.status })
      save(id, card)
      let rejected = false
      let acknowledged = false
      try {
        current()
        await tapd.change(target(id), { action: 'transition', transition: destination.id }, signal)
        acknowledged = true
      } catch (error) {
        rejected = error?.kind === 'business'
      }
      current()
      const actual = await projects.detail(target(id))
      current()
      requireBoard(actual.id === id && actual.kind === 'bug', '请重新核对缺陷编号')
      if (acknowledged && actual.statusKey === destination.id) {
        finish(card, actual)
        save(id, card)
        return { id, state: 'submitted', status: actual.status }
      }
      if (rejected && actual.statusKey === issue.statusKey) {
        delete card.pending
        record(card, 'failed', 'verified', { release, batch, remote: actual.status, destination })
        save(id, card)
        return { id, state: 'failed', problem: 'TAPD 拒绝流转，请打开原单核对操作权限、必填字段和中间步骤' }
      }
      return { id, state: 'unknown', problem: actual.statusKey === destination.id ?
        '已到达目标，缺少本次写入回执，请核对版本和流转记录' : '状态尚未到达目标，请先核实结果' }
    } finally {
      busy.delete(key)
    }
  }

  function finish(card, actual, memo = '') {
    const { destination, release, batch } = card.pending
    delete card.pending
    record(card, 'submitted', 'submitted', { destination, release, batch: batch || '', memo, remote: actual.status })
  }

  async function submit() {
    const batch = previews.get(input.token)
    const release = note(input.release, 120)
    requireBoard(input.confirmed === true && release, '请确认工单已进入本次提测版本并填写版本')
    requireBoard(grant.method !== 'oauth' && batch?.scope === scope && batch.expires > Date.now(),
      '预览已失效，请重新生成清单')
    requireBoard(sameTarget(batch.name, batch.targetId), '提测状态已变更，请重新预览')
    // 单次消费，客户端无法临时替换工单或目标。每张单独保存，部分失败不重放成功项。
    previews.delete(input.token)
    return journal.execute(input.token, release, batch, async ref => {
      try {
        return await submitOne(ref, release, input.token)
      } catch (error) {
        current()
        const pending = load(ref.id).pending
        return { id: ref.id, state: pending ? 'unknown' : 'skipped',
          problem: explain(error, pending ? '写入结果待核实，请回读状态' : '读取失败，已跳过') }
      }
    }, current)
  }


  return { preview, submit, finish }
}
