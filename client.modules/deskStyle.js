// 仅在 Apps 正在挂载看板时扩展内容区，卸载后由宿主恢复设置页布局。
export const deskStyles = `
.fx-apps.fx-settings:has(> .fx-settings-inner > div > .rb-mount) { padding:0; overflow:hidden; scrollbar-gutter:auto }
.fx-apps > .fx-settings-inner:has(> div > .rb-mount) { display:flex; flex-direction:column; height:100%; max-width:none; margin:0 }
.fx-apps > .fx-settings-inner > div:has(> .rb-mount) { flex:1; min-height:0 }
.fx-apps > .fx-settings-inner:has(> div > .rb-mount) > .fx-apps-message:not(:empty) { margin:0; padding:8px 20px; max-height:20%; overflow:auto }
.rb-mount { width:100%; height:100%; min-height:0 }
.rb-page { --space:clamp(14px,2cqw,32px); overflow:hidden; background:var(--fx-panel); line-height:1.55 }
.rb-demo .rb-shell { flex:1; height:auto }
.rb-demo-bar { padding:8px 14px; background:var(--fx-tint); border-bottom:1px solid var(--fx-border); max-height:32%; overflow:auto }
.rb-demo-bar strong,.rb-demo .rb-modal h2::before { color:var(--fx-accent) }
.rb-demo .rb-modal h2::before { content:'演示 · ' }
.rb-page [hidden] { display:none!important }
.rb-shell { display:flex; flex-direction:column; height:100%; min-height:0 }
.rb-shell :is(button,select,input,summary) { -webkit-app-region:no-drag }
.rb-shell :is(h1,h2,h3,p) { margin:0; overflow-wrap:anywhere }
.rb-shell h2,.rb-shell .rb-head h1 { font-size:18px; font-weight:620; line-height:1.45 }
.rb-rail { flex:none; background:var(--fx-panel); border-bottom:1px solid var(--fx-border); max-height:40%; overflow:auto }
.rb-bar { padding:14px var(--space) 6px; gap:16px }
.rb-bar h1,.rb-nav,.rb-rail-end,.rb-menu { display:flex; align-items:center }
.rb-bar h1 { gap:9px; font-size:18px; white-space:nowrap }
.rb-rail svg,.rb-empty svg { flex:none; width:17px; height:17px; stroke:currentColor; fill:none; stroke-width:1.7; stroke-linejoin:round; stroke-linecap:round }
.rb-bar h1 svg { width:29px; height:29px; padding:5px; border-radius:8px; color:var(--fx-accent); background:color-mix(in srgb,var(--fx-accent) 12%,transparent) }
.rb-bar select { flex:0 1 320px; text-overflow:ellipsis }
.rb-rail-end { margin-inline-start:auto; gap:8px; flex-wrap:wrap }
.rb-rail-end .rb-agent-summary { margin:0 8px 0 0; padding:0; border:0 }
.rb-menu { padding:0 var(--space); gap:clamp(12px,2cqw,30px); overflow-x:auto }
.rb-nav,.rb-entry { font:inherit; color:var(--fx-label); text-align:start; border:0; background:none; cursor:pointer }
.rb-nav { flex:none; padding:12px 0 10px; gap:7px; white-space:nowrap; border-bottom:2px solid transparent; font-size:13px }
.rb-nav:last-child { margin-inline-start:auto }
.rb-nav small { font-variant-numeric:tabular-nums; padding:0 6px; background:var(--fx-panel-2); border-radius:6px }
.rb-nav small:empty,.rb-toolbar .rb-row:empty { display:none }
.rb-nav:hover { color:var(--fx-ink) }
.rb-nav[aria-pressed=true] { font-weight:600; color:var(--fx-accent); border-color:currentColor }
.rb-nav[aria-pressed=true] small { color:inherit; background:color-mix(in srgb,currentColor 10%,transparent) }
.rb-main { flex:1 }
.rb-toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px; padding:14px var(--space); border-bottom:1px solid var(--fx-border); max-height:42%; overflow:auto; flex:none }
.rb-toolbar .rb-grow { flex:1 1 230px }
.rb-toolbar input[type=search] { flex:0 1 310px }
.rb-toolbar .rb-report { flex:1 0 100%; font-variant-numeric:tabular-nums }
.rb-toolbar .rb-row { gap:6px }
.rb-toolbar .fx-btn,.rb-catalog-actions .fx-btn { flex:none }
.rb-page .rb-shell :is(select,input:not([type=checkbox],[type=radio])),.rb-page .fx-btn { font-size:13px; line-height:1.5; padding:7px 12px; border-radius:8px }
.rb-page .fx-btn { max-width:100%; justify-content:center; white-space:normal; overflow-wrap:anywhere }
.rb-page .fx-btn-ghost:not(.fx-btn-danger) { border-color:transparent; background:transparent; color:var(--fx-label) }
.rb-page .fx-btn-ghost:enabled:hover { background:var(--fx-panel-2); color:var(--fx-ink) }
.rb-page .fx-btn-primary { background:var(--fx-ink); color:var(--fx-inverse,var(--fx-panel)); border-color:transparent }
.rb-page .fx-btn-primary:enabled:hover { background:var(--fx-primary-hover,var(--fx-label)) }
.rb-page .rb-rail-end button { white-space:nowrap }
.rb-main,.rb-catalog,.rb-inbox,.rb-reading { display:flex; flex-direction:column; min-height:0; overflow:hidden }
.rb-alert { padding:8px 18px; background:var(--fx-panel-2); border-bottom:1px solid var(--fx-border); max-height:25%; overflow:auto; font-size:13px }
.rb-alert:empty { display:none }
.rb-split,.rb-catalog { flex:1; min-height:0 }
.rb-split { display:grid; grid-template-columns:clamp(302px,31cqw,480px) minmax(0,1fr); grid-template-rows:minmax(0,1fr) }
.rb-inbox { border-inline-end:1px solid var(--fx-border); background:var(--fx-bg) }
.rb-entries { flex:1; overflow:auto; padding:10px; scrollbar-gutter:stable; overscroll-behavior:contain }
.rb-entry { display:grid; width:100%; gap:6px; padding:14px; border-radius:10px; margin-bottom:4px; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
.rb-entry strong { font-weight:600; color:var(--fx-ink); display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
.rb-entry:hover { background:var(--fx-panel-2) }
.rb-entry[aria-pressed=true] { background:color-mix(in srgb,var(--fx-accent) 9%,var(--fx-panel)); box-shadow:inset 3px 0 var(--fx-accent) }
.rb-split.rb-blank { grid-template-columns:1fr }
.rb-blank .rb-reading { display:none }
.rb-blank .rb-inbox { border:0; background:var(--fx-panel) }
.rb-blank .rb-entries { display:flex; scrollbar-gutter:auto }
.rb-blank .rb-empty,.rb-list > .rb-empty { margin:auto; flex:none; display:grid; justify-items:center; gap:10px; max-width:100%; padding:24px 12px; font-size:13px }
.rb-empty svg { width:52px; height:52px; padding:13px; border-radius:16px; background:var(--fx-panel-2); margin-bottom:4px }
.rb-empty h2 { color:var(--fx-ink); font-size:17px }
.rb-empty .fx-btn { margin-top:8px }
.rb-state { color:var(--fx-accent); font-size:12px; font-weight:600 }
.rb-state.rb-ok { color:var(--fx-green) }
.rb-state.rb-message { color:var(--fx-amber) }
.rb-reading header,.rb-reading footer { display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:12px var(--space); border-bottom:1px solid var(--fx-border); font-size:13px }
.rb-reading article { flex:1; padding:24px max(var(--space), (100% - 940px)/2); overflow:auto; overflow-wrap:anywhere }
.rb-reading article h2 { margin:6px 0; font-size:21px }
.rb-reading footer { border-top:1px solid var(--fx-border); border-bottom:none; justify-content:flex-end; overflow:auto; max-height:42% }
.rb-reading footer .fx-btn-ghost { margin-inline-end:auto }
.rb-reading .rb-tabs { margin:22px 0 18px; padding:0; gap:18px }
.rb-prose h3,.rb-options h3 { font-size:14px; margin:21px 0 5px }
.rb-prose p,.rb-options p { white-space:pre-wrap; line-height:1.85 }
.rb-prose .rb-row { margin-top:24px }
.rb-compare { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(min(100%,315px),1fr)) }
.rb-patch { overflow:auto; max-height:39vh; font:13px/1.65 ui-monospace,monospace; background:var(--fx-panel-2); border-radius:8px; padding:10px }
.rb-options { padding:28px var(--space); width:min(100%,880px); margin-inline:auto; overflow:auto }
.rb-options .rb-side { padding:22px 0; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); max-height:none; border-bottom:1px solid var(--fx-border) }
.rb-options .rb-side :is(small,.rb-row) { grid-column:1/-1 }
.rb-shell .rb-back { display:none }
.rb-catalog { overflow:auto; container-type:inline-size }
.rb-catalog .rb-head { padding:14px var(--space); gap:12px; max-height:54%; overflow:auto; flex:none }
.rb-catalog .rb-metric { border:none; border-radius:6px; padding:5px 9px }
.rb-catalog .rb-metric strong { font-size:14px }
.rb-catalog .rb-list { min-height:0; padding:0 var(--space) 18px; gap:0; flex:1 }
.rb-catalog .rb-card { border-radius:8px; box-shadow:none }
.rb-catalog .rb-list .rb-card { border:0; border-bottom:1px solid var(--fx-border); border-radius:0; padding:13px 8px }
.rb-catalog .rb-list .rb-card:is(:hover,:focus-within,:has(input:checked)) { background:var(--fx-panel-2) }
.rb-catalog .rb-column { border-radius:9px; border:none }
.rb-catalog .rb-column:not(.rb-folded) { flex:1 0 240px }
.rb-catalog .rb-column > h2 .fx-btn-ghost { padding:4px 6px; font-size:12px }
.rb-catalog .rb-board { min-height:0; background:var(--fx-bg) }
.rb-page dialog.rb-modal { padding:0; border-radius:12px }
.rb-page .rb-modal > form { padding:22px; gap:18px }
.rb-page .rb-modal h2 { margin:0; font-size:18px }
.rb-page .fx-btn { transition:background-color .12s, border-color .12s }
.rb-page .rb-modal label { margin:0 }
.rb-page .rb-modal label span { margin:0; color:inherit; font-size:inherit }
.rb-page .rb-modal :is(input,textarea,select) { margin:0; font-size:14px }
.rb-page .rb-modal input[type=checkbox] { width:16px; height:16px; padding:0 }
.rb-page .rb-modal a { margin:0 }
.rb-page .rb-modal footer { gap:8px }
.rb-page .rb-modal p { margin:0 }
.rb-page .rb-catalog .rb-switch button { padding:5px 12px; border-radius:6px; background:transparent; border:none; color:var(--fx-muted) }
.rb-page .rb-catalog .rb-switch button[aria-pressed=true] { background:var(--fx-panel); color:var(--fx-ink) }
.rb-page .rb-catalog .rb-column h2 { margin:0; font-size:14px }
.rb-catalog .rb-tools,.rb-catalog .rb-summary { gap:8px }
.rb-catalog .rb-metric:hover { background:var(--fx-tint) }
.rb-catalog .rb-summary .fx-btn { padding-block:5px }
.rb-catalog .rb-list .rb-card { gap:12px }
.rb-page .rb-shell .rb-tabs button { color:var(--fx-muted); padding:8px 0; border-radius:0; background:none; border:0; border-bottom:2px solid transparent }
.rb-page .rb-shell .rb-tabs button[aria-pressed=true] { border-color:currentColor; color:var(--fx-accent) }
.rb-state { display:inline-flex; gap:6px; align-items:center }
.rb-state::before { content:''; width:6px; height:6px; background:currentColor; border-radius:50% }
.rb-reading article { scrollbar-gutter:stable }
.rb-reading article h2 { margin-block:8px 4px }
.rb-reading .rb-tabs { flex-wrap:nowrap; overflow-x:auto; margin-top:16px }
.rb-reading .rb-tabs button { white-space:nowrap; flex:none }
.rb-prose h3 { font-weight:600; margin:18px 0 4px }
.rb-prose p { color:var(--fx-label); overflow-wrap:anywhere }
.rb-prose code { font-size:12px; background:var(--fx-panel-2); padding:3px 6px; border-radius:5px }
.rb-prose .rb-row + .rb-row { margin-top:10px }
.rb-reading footer { background:var(--fx-panel-2) }
.rb-modal .rb-patch > div { min-width:max-content; padding-inline:6px }
.rb-modal .rb-patch .rb-ok { background:color-mix(in srgb,var(--fx-green) 9%,transparent) }
.rb-modal .rb-patch .rb-error { background:color-mix(in srgb,var(--fx-red) 9%,transparent) }
.rb-page .rb-modal:has(.rb-preflight,.rb-schedule) { width:min(620px,94vw) }
.rb-page .rb-modal > form:has(.rb-schedule,.rb-preflight,.rb-settings) { padding-block:0 }
.rb-page .rb-modal > form:has(.rb-schedule,.rb-preflight,.rb-settings) > .rb-row:first-child {
  position:sticky; top:0; z-index:1; background:var(--fx-panel); padding:14px 0; border-bottom:1px solid var(--fx-border)
}
.rb-page .rb-modal > form:has(.rb-schedule,.rb-preflight,.rb-settings) > footer { padding-bottom:16px }
.rb-page .rb-modal:has(.rb-schedule,.rb-preflight,.rb-settings) { background:var(--fx-panel); scroll-padding-top:74px }
.rb-page .rb-preflight { gap:12px }
.rb-page .rb-preflight article { gap:5px; padding-top:12px; font-size:13px }
.rb-preflight article > strong { display:flex; align-items:center; flex-wrap:wrap; gap:6px; font-size:14px }
.rb-jump { margin-inline-start:auto; gap:5px }
.rb-page .rb-jump .fx-btn { padding:5px 10px; font-size:12px }
.rb-page .rb-schedule { gap:12px }
.rb-scope { padding:10px 12px; border-radius:8px; background:var(--fx-panel-2); font-size:13px; font-variant-numeric:tabular-nums }
.rb-tuning { border-block:1px solid var(--fx-border) }
.rb-tuning summary { cursor:pointer; padding-block:12px; color:var(--fx-label); font-size:13px }
.rb-tuning .rb-form { padding-block:4px 16px; gap:12px }
.rb-schedule .rb-row > :is(.rb-guide,.rb-error) { flex-basis:100% }
.rb-schedule .rb-row > label { flex:1 1 165px }
.rb-schedule .rb-error { flex-basis:100%; color:var(--fx-red) }
.rb-page .rb-schedule label:not(.rb-check) { display:grid; gap:6px }
.rb-schedule :is(input:not([type=checkbox]),select) { width:100%; text-overflow:ellipsis }
.rb-page .rb-modal .rb-guide { display:grid; gap:4px; padding:10px 12px; background:var(--fx-panel-2); color:var(--fx-ink); border-radius:8px }
.rb-guide strong { color:var(--fx-accent); font-size:14px }
.rb-page .rb-modal .rb-guide + label { margin-top:-6px }
.rb-page .rb-schedule .rb-check { align-items:flex-start; gap:9px }
.rb-page .rb-schedule .rb-check input { margin-top:2px }
.rb-binding { display:grid; gap:8px; font-size:13px; overflow-wrap:anywhere }
.rb-page .rb-binding label + small { margin-top:0 }
.rb-binding > button { justify-self:start }
.rb-binding .rb-message { background:var(--fx-panel-2); padding:10px 12px; border-radius:8px }
.rb-binding-help summary { color:var(--fx-blue); cursor:pointer; padding-block:3px }
.rb-binding-help ol { padding:10px 12px 10px 30px; margin:6px 0 0; background:var(--fx-panel-2); border-radius:8px; color:var(--fx-label) }
.rb-binding-help li + li { margin-top:6px }
.rb-page .rb-settings { gap:12px }
.rb-page .rb-settings label:not(.rb-check) { display:grid; gap:6px }
.rb-settings select,.rb-settings input[type=search] { width:100%; min-width:0; text-overflow:ellipsis }
.rb-settings label + small { margin-top:-7px }
.rb-page .rb-settings .rb-reserve { display:flex; flex-direction:row-reverse; justify-content:space-between; align-items:center; cursor:pointer }
.rb-page .rb-settings .rb-reserve input[type=checkbox] { appearance:none; width:34px; height:20px; border-radius:12px; padding:3px; border:0; background:var(--fx-muted); flex:none }
.rb-reserve input::before { content:''; display:block; width:14px; height:14px; background:var(--fx-panel); border-radius:50% }
.rb-page .rb-settings .rb-reserve input[type=checkbox]:checked { background:var(--fx-accent) }
.rb-reserve input:checked::before { transform:translateX(14px) }
.rb-page .rb-reserve input[type=checkbox]:disabled { opacity:.4; cursor:default }
.rb-settings > strong { border-top:1px solid var(--fx-border); padding-top:16px }
.rb-advanced summary { cursor:pointer; font-size:13px; color:var(--fx-label); overflow-wrap:anywhere }
.rb-advanced > :not(summary) { display:block; margin-top:10px; font-size:13px }
.rb-picker { background:var(--fx-input); border:1px solid var(--fx-border-strong); border-radius:8px; padding:8px 10px }
.rb-page .rb-picker input[type=search] { margin-block:8px }
.rb-results { max-height:min(25vh,210px); overflow:auto; overscroll-behavior:contain }
.rb-result { display:flex; gap:10px; width:100%; text-align:start; padding:8px; border:none; background:none; color:var(--fx-ink); font:inherit; cursor:pointer; border-radius:6px; overflow-wrap:anywhere }
.rb-result small { flex:none; margin-inline-start:auto; max-width:35% }
.rb-result:hover,.rb-result:focus-visible { background:var(--fx-tint) }
@media (forced-colors:active) {
  .rb-page .rb-settings .rb-reserve input[type=checkbox] { appearance:auto }
  .rb-reserve input::before { display:none }
}
.rb-home { flex:1; overflow:auto; scrollbar-gutter:stable; background:var(--fx-bg); container-type:inline-size }
.rb-overview { display:grid; gap:20px; max-width:1320px; margin-inline:auto; padding:clamp(22px,3cqw,44px) var(--space) 32px; overflow-wrap:anywhere }
.rb-home .rb-intro h2 { font-size:clamp(21px,2.1cqw,28px); letter-spacing:-.025em }
.rb-home p { color:var(--fx-muted); font-size:14px; margin-top:5px }
.rb-numbers,.rb-home-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px }
.rb-home svg { width:18px; height:18px; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; fill:none; flex:none }
.rb-number,.rb-home-grid section,.rb-next { background:var(--fx-panel); border:1px solid var(--fx-border); border-radius:14px }
.rb-number { font:inherit; color:var(--fx-label); cursor:pointer; padding:16px 20px; display:flex; align-items:center; gap:10px }
.rb-number:hover { background:var(--fx-panel-2) }
.rb-number svg { color:var(--fx-muted) }
.rb-number:nth-child(2) svg { color:var(--fx-blue) }
.rb-number:nth-child(3) svg { color:var(--fx-accent) }
.rb-number:nth-child(4) svg { color:var(--fx-green) }
.rb-number strong { margin-inline-start:auto; font-variant-numeric:tabular-nums; font-size:24px; color:var(--fx-ink); font-weight:620 }
.rb-next,.rb-home-row { display:flex; gap:14px; align-items:center; flex-wrap:wrap }
.rb-next { padding:22px 24px; background:color-mix(in srgb,var(--fx-accent) 6%,var(--fx-panel)); border-color:color-mix(in srgb,var(--fx-accent) 26%,var(--fx-border)) }
.rb-next h3 { font-size:18px }
.rb-next .rb-grow { flex-basis:65% }
.rb-next p { color:var(--fx-label); display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; overflow:hidden }
.rb-page .rb-next button { padding:10px 19px; font-weight:600; font-size:14px }
.rb-home-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:20px }
.rb-home-grid section { padding:0 22px }
.rb-home-grid h3 { font-size:16px; padding:19px 0 10px }
.rb-home-row { padding:16px 0; min-height:82px }
.rb-home-row + .rb-home-row { border-top:1px solid var(--fx-border) }
.rb-home-row strong { font-size:14px; font-weight:600 }
.rb-home-row small { display:block; margin-top:3px; font-size:13px }
.rb-home-row svg,.rb-step { height:32px; width:32px; background:var(--fx-panel-2); color:var(--fx-label); border-radius:10px }
.rb-home-row svg { padding:7px }
.rb-step { display:grid; place-items:center; border-radius:50%; font-size:13px; font-weight:600 }
.rb-step.rb-done { background:color-mix(in srgb,var(--fx-green) 10%,transparent); color:var(--fx-green) }
.rb-page .rb-home-row button { white-space:nowrap }
@media (max-height:850px) {
  .rb-overview { padding-block:22px; gap:14px }
  .rb-home-row { min-height:70px; padding-block:11px }
  .rb-number { padding-block:11px }
  .rb-next { padding-block:16px }
}
@container (max-width:940px) {
  .rb-home-grid { grid-template-columns:1fr }
  .rb-number { padding:12px; gap:6px }
  .rb-number strong { font-size:20px }
  .rb-home-row { min-height:0; padding-block:12px }
}
@container (max-width:740px) {
  .rb-overview,.rb-home-grid { gap:14px }
  .rb-home-grid section { padding-inline:14px }
  .rb-numbers { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
  .rb-number { font-size:13px; padding:8px 12px }
  .rb-next { padding:16px }
  .rb-home-row { gap:9px }
  .rb-home-row small { font-size:12px }
  .rb-home .rb-next .rb-grow { flex-basis:100% }
}
@media (prefers-reduced-motion:reduce) { .rb-page .fx-btn { transition:none } }
@container (max-width:1130px) {
  .rb-menu { gap:16px }
  .rb-nav svg,.rb-rail-end .rb-agent-summary { display:none }
  .rb-bar select { flex:1 }
  .rb-toolbar input[type=search] { flex-basis:240px }
}
@container (max-width:760px) {
  .rb-split { grid-template-columns:minmax(0,1fr) }
  .rb-split:not(.rb-open) .rb-reading,.rb-open .rb-inbox,.rb-main:has(.rb-open:not([hidden])) .rb-toolbar { display:none }
  .rb-inbox { border:0 }
  .rb-bar { gap:8px; padding-block:8px 0 }
  .rb-bar h1 { font-size:16px }
  .rb-nav { gap:4px; padding-block:10px }
  .rb-toolbar { gap:8px; padding-block:10px }
  .rb-toolbar input[type=search] { order:1; flex:1 0 100% }
  .rb-toolbar .rb-grow { flex-basis:170px }
  .rb-shell .rb-back { display:inline-flex }
  .rb-reading article { padding-block:16px }
  .rb-reading article h2 { font-size:20px }
  .rb-reading .rb-tabs { gap:12px; font-size:13px }
  .rb-reading header,.rb-reading footer { gap:6px; padding:10px 12px }
  .rb-reading footer .fx-btn { padding:6px 8px; font-size:13px }
  .rb-demo-bar { padding:6px 10px; gap:6px; font-size:13px }
  .rb-demo-bar .fx-btn { padding:5px 8px }
  .rb-demo-bar small { display:none }
  .rb-demo-bar { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)) }
  .rb-demo-bar strong { grid-column:span 2 }
  .rb-demo-bar .fx-btn-primary { grid-row:1; grid-column:3 }
  .rb-page .rb-modal > form { padding:15px; gap:14px }
  .rb-page .fx-btn { padding:6px 9px }
}
@container (max-width:700px) {
  .rb-bar h1 span { display:none }
  .rb-bar select { flex:1 1 130px }
  .rb-bar .rb-rail-end { gap:4px }
  .rb-bar .rb-rail-end button { padding-inline:5px }
  .rb-nav small { display:none }
  .rb-menu { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:0 4px; padding-block:4px }
  .rb-nav,.rb-nav:last-child { margin:0; justify-content:center; padding:6px 0; font-size:12px }
  .rb-toolbar .rb-row { overflow-x:auto; flex-wrap:nowrap }
  .rb-toolbar .rb-row button { flex:none }
}
`
