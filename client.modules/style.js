export const styles = `
.rb-page,.rb-side,.rb-modal { color:var(--fx-ink); font-size:14px; line-height:1.5 }
.rb-page { height:100%; min-height:0; display:flex; flex-direction:column; background:var(--fx-bg); overflow:auto; container-type:inline-size }
.rb-page *, .rb-side *, .rb-modal * { box-sizing:border-box; min-width:0 }
.rb-side { display:grid; gap:14px; align-content:start; padding:12px 8px; max-height:100%; overflow:auto }
.rb-side label,.rb-modal label { display:grid; gap:6px; font-weight:550; font-size:13px }
.rb-page :is(input,select),.rb-side :is(input,select),.rb-modal :is(input,textarea,select) {
  color:var(--fx-ink); background:var(--fx-input); border:1px solid var(--fx-border-strong);
  border-radius:8px; padding:8px 10px; font:inherit; max-width:100%
}
.rb-page input[type=checkbox],.rb-modal input[type=checkbox] { accent-color:var(--fx-accent); cursor:pointer; width:16px; height:16px; flex:none; margin:0 }
.rb-side small,.rb-page small,.rb-modal small { font-size:12px; color:var(--fx-muted); line-height:1.6; overflow-wrap:anywhere }
.rb-head { display:grid; gap:14px; padding:22px 24px 14px; border-bottom:1px solid var(--fx-border) }
.rb-row { display:flex; align-items:center; flex-wrap:wrap; gap:10px }
.rb-grow { flex:1; min-width:100px; overflow-wrap:anywhere }
.rb-head h1 { margin:0; font-size:24px; font-weight:650; letter-spacing:-.03em }
.rb-head .rb-grow { display:grid; gap:3px }
.rb-tools input[type=search] { flex:1; min-width:145px }
.rb-tools select { max-width:190px }
.rb-switch { display:flex; border-radius:9px; background:var(--fx-panel-2); padding:3px }
.rb-switch button { border:0; border-radius:7px; background:transparent; color:var(--fx-muted); padding:6px 12px; font:inherit; cursor:pointer }
.rb-switch button[aria-pressed=true] { background:var(--fx-panel); color:var(--fx-ink); box-shadow:0 1px 4px var(--fx-shadow) }
.rb-board { flex:1; min-height:260px; display:flex; align-items:stretch; overflow:auto; gap:12px; padding:16px 22px 22px }
.rb-column { display:flex; flex:1 0 252px; flex-direction:column; gap:10px; background:var(--fx-panel-2); border:1px solid var(--fx-border); border-radius:14px; padding:12px; overflow:auto }
.rb-column h2 { display:flex; gap:9px; align-items:center; font-size:14px; margin:2px 1px 5px; color:var(--fx-ink) }
.rb-column h2:before { content:""; width:9px; height:9px; background:var(--stage); border-radius:50% }
.rb-column h2 small { margin-left:auto; font-variant-numeric:tabular-nums }
.rb-card { flex:none; display:grid; gap:9px; padding:13px; border:1px solid var(--fx-border); border-radius:10px; background:var(--fx-panel); overflow-wrap:anywhere }
.rb-card:has(input:checked) { border-color:var(--fx-accent); box-shadow:0 0 0 1px var(--fx-accent) }
.rb-card:hover { border-color:var(--fx-focus) }
.rb-ticket { display:block; text-align:left; font:inherit; font-weight:580; line-height:1.55; padding:0; border:none; background:none; cursor:pointer; color:var(--fx-ink); overflow-wrap:anywhere }
.rb-ticket:hover { color:var(--fx-blue) }
.rb-card .rb-row { gap:6px }
.rb-check { display:flex; gap:7px; align-items:center; cursor:pointer; padding:4px 0 }
.rb-badge { color:var(--fx-label); font-size:12px; background:var(--fx-panel-2); border-radius:5px; padding:3px 7px; max-width:100% }
.rb-card .fx-btn { font-size:12px; padding:5px 9px }
.rb-summary { display:flex; gap:10px; flex-wrap:wrap; align-items:center; color:var(--fx-muted); font-size:13px }
.rb-message { color:var(--fx-amber); overflow-wrap:anywhere }
.rb-error { color:var(--fx-red); overflow-wrap:anywhere }
.rb-ok { color:var(--fx-green) }
.rb-empty { text-align:center; padding:38px 12px; color:var(--fx-muted); flex:1 }
.rb-column .rb-empty { padding:22px 6px; border:1px dashed var(--fx-border-strong); border-radius:10px; flex:none; font-size:13px }
.rb-list { display:flex; flex-direction:column; gap:8px; padding:16px 22px; overflow:auto; min-height:200px }
.rb-list .rb-card { grid-template-columns:minmax(160px,1fr) minmax(200px,2fr) minmax(145px,1fr) auto; align-items:center }
.rb-modal { background:var(--fx-panel); color:var(--fx-ink); width:min(660px,94vw); max-height:88vh; padding:0; border:1px solid var(--fx-border); border-radius:16px; box-shadow:0 12px 44px var(--fx-shadow-deep); overflow:auto; overflow-wrap:anywhere }
.rb-modal::backdrop { background:color-mix(in srgb,var(--fx-ink) 22%,transparent) }
.rb-modal > form,.rb-form { display:grid; gap:14px }
.rb-modal > form { padding:20px }
.rb-modal [hidden] { display:none }
.rb-modal :is(input,textarea,select):disabled { opacity:.7 }
.rb-modal :is(button,input,textarea,select):focus-visible,.rb-page button:focus-visible { outline:2px solid var(--fx-focus); outline-offset:2px }
.rb-head [role=status]:empty { display:none }
.rb-form code,.rb-card .rb-note { overflow-wrap:anywhere; color:var(--fx-blue); font-size:12px }
.rb-modal h2 { font-size:18px; margin:0 }
.rb-modal h3 { font-size:14px; margin:0 }
.rb-modal textarea { resize:vertical; min-height:88px }
.rb-modal label.rb-check { display:flex; align-items:center }
.rb-modal .rb-dispatch { max-height:33vh; overflow:auto; gap:4px; padding:6px; border:1px solid var(--fx-border); border-radius:8px }
.rb-dispatch .rb-check { padding:6px; overflow-wrap:anywhere }
.rb-dispatch .rb-check:has(input:checked) { background:var(--fx-tint) }
.rb-confirmed { gap:3px }
.rb-confirmed:empty { display:none }
.rb-modal footer { display:flex; gap:10px; flex-wrap:wrap; justify-content:flex-end }
.rb-modal article { border-top:1px solid var(--fx-border); padding-top:12px; display:grid; gap:5px; white-space:pre-wrap }
.rb-modal .rb-note { white-space:pre-wrap; background:var(--fx-panel-2); padding:10px 12px; border-radius:8px; line-height:1.65; max-height:220px; overflow:auto }
.rb-modal [role=alert]:empty,.rb-page [hidden],.rb-side [hidden] { display:none }
@container (max-width:820px) {
  .rb-head { padding:14px }
  .rb-list .rb-card { grid-template-columns:1fr }
  .rb-list,.rb-board { padding:12px }
}

/* 状态计数始终作用于当前项目。筛选和视图控件与远端写入操作分行。 */
.rb-head { gap:11px; padding:17px 22px 12px; background:var(--fx-panel) }
.rb-head > .rb-row:first-child { gap:12px }
.rb-head h1 { font-size:21px }
.rb-head button,.rb-ticket,.rb-modal button,.rb-head input { -webkit-app-region:no-drag }
.rb-metrics { display:grid; grid-template-columns:repeat(5,minmax(92px,1fr)); gap:8px; overflow-x:auto }
.rb-metric { display:flex; gap:8px; align-items:center; background:var(--fx-panel-2); color:var(--fx-muted); border:1px solid var(--fx-border);
  border-radius:9px; padding:8px 12px; font:inherit; font-size:13px; white-space:nowrap; text-align:left; cursor:pointer }
.rb-metric:hover,.rb-metric:focus-visible { border-color:var(--marker) }
.rb-metric::before { content:""; display:block; width:7px; height:7px; border-radius:50%; background:var(--marker); flex:none }
.rb-metric strong { font-weight:650; color:var(--fx-ink); font-size:18px; font-variant-numeric:tabular-nums; margin-left:auto }
.rb-side { gap:10px }
.rb-head .rb-inline { display:flex; flex-wrap:wrap; align-items:center; padding:0; overflow:visible }
.rb-inline label { display:flex; align-items:center; flex:1 1 240px; white-space:nowrap }
.rb-inline select { flex:1; min-width:0 }
.rb-inline small { overflow-wrap:anywhere }
.rb-inline .rb-agent-summary { border:0; margin:0; padding:0 }
.rb-side select { width:100% }
.rb-agent-summary { color:var(--fx-muted); font-size:12px; border-top:1px solid var(--fx-border); margin-top:8px; padding-top:10px }
.rb-more { flex:none }
.rb-more summary { cursor:pointer; color:var(--fx-label); font-size:13px; padding:7px 0 }
.rb-more[open] { flex:1 0 100% }
.rb-facets { padding:6px 0 0 }
.rb-facets select { flex:1; max-width:none; min-width:118px }
.rb-board { gap:10px; padding:14px 18px 18px; min-height:340px; background:var(--fx-canvas) }
.rb-column { flex:1 0 clamp(250px,21cqw,350px); padding:0 10px 12px; gap:9px; border-radius:12px; scroll-padding-top:52px }
.rb-column > h2 { position:sticky; top:0; z-index:1; margin:0; padding:9px 2px; background:var(--fx-panel-2); border-bottom:1px solid var(--fx-border); flex:none }
.rb-column > h2 > button:first-child { cursor:pointer; border:none; color:inherit; background:none; padding:4px; font:inherit; font-weight:650; text-align:left }
.rb-column > h2 > small { margin:0 auto 0 0 }
.rb-column > h2 .fx-btn-ghost { font-size:12px; padding:4px 6px }
.rb-column.rb-folded { flex:0 0 52px; padding:0; overflow:hidden }
.rb-folded h2 { writing-mode:vertical-rl; width:100%; border:none; padding:15px 0; min-height:126px }
.rb-column[data-drop=allowed] { border-color:var(--fx-blue); background:color-mix(in srgb,var(--fx-blue) 8%,var(--fx-panel-2)) }
.rb-card { border-radius:10px; position:relative; padding:12px; box-shadow:0 1px 2px var(--fx-shadow) }
.rb-card[draggable=true] { cursor:grab }
.rb-card[data-agent] { border-inline-start:3px solid var(--fx-muted) }
.rb-card[data-agent=active] { border-inline-start-color:var(--fx-blue) }
.rb-card[data-agent=waiting] { border-inline-start-color:var(--fx-amber) }
.rb-card[data-agent=failed] { border-inline-start-color:var(--fx-red) }
.rb-card[data-agent=settled] { border-inline-start-color:var(--fx-green) }
.rb-card .rb-date { font-variant-numeric:tabular-nums; font-size:11px }
.rb-card .rb-ticket { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; overflow:hidden; width:100% }
.rb-card .rb-grow { display:grid; gap:5px }
.rb-card > .rb-row:first-child .rb-grow { display:block }
.rb-card > .rb-row:last-child { gap:4px }
.rb-card > .rb-row:last-child .fx-btn { flex:none; max-width:100%; white-space:normal }
.rb-card > .rb-row:last-child .fx-btn-ghost { color:var(--fx-muted) }
.rb-tight { gap:6px; padding:9px 11px }
.rb-tight .rb-ticket { -webkit-line-clamp:1 }
.rb-tight .rb-date,.rb-tight .rb-note,.rb-tight .rb-grow > small { display:none }
.rb-tight .rb-grow > .rb-message { display:block }
.rb-list .rb-card { grid-template-columns:minmax(135px,.9fr) minmax(180px,2fr) minmax(120px,1fr) minmax(140px,1.3fr) }
.rb-list .rb-card .rb-date { display:block }
.rb-group { flex:none; display:flex; align-items:center; gap:8px; font-weight:600; font-size:13px; padding:9px 3px 0; color:var(--fx-muted); overflow-wrap:anywhere }
.rb-group small { margin-left:auto }
.rb-tags { align-items:center; gap:5px; font-size:12px; overflow-wrap:anywhere }
.rb-tags:empty { display:none }
.rb-tag,.rb-hot { color:var(--fx-blue); border:1px solid var(--fx-border); border-radius:6px; padding:2px 6px }
.rb-hot { background:var(--fx-red-bg); color:var(--fx-red) }
.rb-tags progress,.rb-modal progress { width:100%; height:6px; accent-color:var(--fx-green) }
.rb-page .rb-excerpt { display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden }
.rb-modal.rb-inspector { width:min(835px,94vw) }
.rb-inspector h2 { font-size:17px; line-height:1.5 }
.rb-inspector footer { position:sticky; bottom:0; background:var(--fx-panel); padding:12px 0; border-top:1px solid var(--fx-border) }
.rb-inspector footer:empty { display:none }
.rb-tabs { display:flex; flex-wrap:wrap; gap:6px; padding-bottom:9px; border-bottom:1px solid var(--fx-border) }
.rb-tabs button[aria-pressed=true] { background:var(--fx-tint); color:var(--fx-ink); font-weight:650 }
.rb-agent { max-height:61vh; overflow:auto }
.rb-steps,.rb-planned { display:grid; gap:8px }
.rb-steps .rb-row > input { flex:1 }
.rb-steps .rb-row:has(input:checked) > input { text-decoration:line-through; color:var(--fx-muted) }
.rb-form summary,.rb-link { cursor:pointer; color:var(--fx-blue) }
.rb-form small,.rb-form span { overflow-wrap:anywhere }
.rb-modal footer [hidden],.rb-modal .rb-form[hidden],.rb-page .rb-summary[hidden] { display:none }
@container (max-width:850px) {
  .rb-list .rb-card { grid-template-columns:1fr }
  .rb-metrics { grid-template-columns:repeat(5,minmax(120px,1fr)) }
  .rb-head { padding:12px }
  .rb-head .fx-btn { padding:6px 8px; font-size:13px }
}
`
