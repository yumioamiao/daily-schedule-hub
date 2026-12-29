const $ = (id) => document.getElementById(id);
const catFilterWrap = $('category-filter-wrap');
const COLORS = ['#e74c3c', '#9b59b6', '#f39c12', '#2ecc71', '#3498db', '#1abc9c', '#e67e22', '#34495e', '#e84393'];
const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

let data = { categories: [], events: [], groups: [], settings: {} };
let state = { date: '', view: 'day', primary: 'schedule', category: 'all' };
const SCHEDULE_VIEWS = ['day', 'week', 'month', 'groups'];
const DATE_TOOLBAR_VIEWS = ['day', 'week', 'month'];
let lastScheduleView = 'day';
function primaryOf(view) { return SCHEDULE_VIEWS.includes(view) ? 'schedule' : view; }
function setView(view) {
  if (SCHEDULE_VIEWS.includes(view)) lastScheduleView = view;
  state.view = view;
  state.primary = primaryOf(view);
  syncViewSwitch();
}
let onlyThisMode = false;
let todoToEventSourceId = '';   // 由待办转入日程时，记录来源待办 id
let applyGroupId = null;
let importParsed = null;
let mediaRowIndex = -1;
let newCatRowIndex = -1;
let newCatPrevId = '';
const collapsedGroups = new Set();   // 组合页卡片折叠
const expandedGroups = new Set();    // 日视图中已展开的组合
let groupMode = 'fixed';             // 当前组合编辑模式

function pad(n) { return String(n).padStart(2, '0'); }
function toStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function todayStr() { return toStr(new Date()); }
function parseDate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return toStr(d); }
function shiftMonth(s, n) {
  const d = parseDate(s);
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return toStr(new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), lastDay)));
}
function diffDays(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function toMin(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1] * 60 + +m[2]) : 0; }
function minToStr(m) { m = ((m % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function catOf(id) { return data.categories.find(c => c.id === id) || { id, name: '未分类', color: '#95a5a6' }; }
// 新建日程/组合时的默认分类：优先「日常」
function defaultCategory() {
  return data.categories.find(c => c.name === '日常') || data.categories.find(c => c.id === 'daily') || data.categories[0] || null;
}
function groupOf(id) { return (data.groups || []).find(g => g.id === id); }
function weekday(s) { return DAY_NAMES[parseDate(s).getDay()]; }
function uid(prefix) { return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6); }

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

function normalizeData() {
  if (!Array.isArray(data.groups)) data.groups = [];
  if (!Array.isArray(data.todos)) data.todos = [];
  if (!Array.isArray(data.checkinItems)) data.checkinItems = [];
  if (!Array.isArray(data.sops)) data.sops = [];
  if (!data.settings) data.settings = {};
  data.events.forEach(e => {
    if (!e.repeat) e.repeat = { type: 'none' };
    if (!Array.isArray(e.repeat.excluded)) e.repeat.excluded = [];
    // 旧数据兼容：没有该字段的历史日程默认视为需要打卡，保持原有打卡行为
    if (typeof e.needCheckin !== 'boolean') e.needCheckin = true;
  });
  rollOverdueTodos();
}
// 未勾选的待办自动顺延到今天（不需要手动填日期）
function rollOverdueTodos() {
  const today = todayStr();
  let changed = false;
  (data.todos || []).forEach(t => {
    if (!t.done && t.date && t.date < today) { t.date = today; changed = true; }
  });
  if (changed) save();
}
async function load() {
  data = await window.api.getData();
  normalizeData();
}
async function save() { await window.api.saveData(data); }

/* ===== 重复规则与实例展开 ===== */
function eventOccursOn(e, date) {
  const r = e.repeat || { type: 'none' };
  if (!r.type || r.type === 'none') return e.date === date;
  if (date < e.date) return false;
  if (r.until && date > r.until) return false;
  if (Array.isArray(r.excluded) && r.excluded.includes(date)) return false;
  const d = parseDate(date);
  if (r.type === 'daily') return true;
  if (r.type === 'weekly') return d.getDay() === parseDate(e.date).getDay();
  if (r.type === 'monthly') return d.getDate() === parseDate(e.date).getDate();
  if (r.type === 'custom') return (r.days || []).includes(d.getDay());
  return false;
}
function isCheckedOn(e, date) {
  if (e.date === date) return !!e.checkedIn;
  return !!(e.checkins && e.checkins[date]);
}
function expandForDate(date) {
  const list = [];
  data.events.forEach(e => {
    if (!eventOccursOn(e, date)) return;
    const virtual = e.date !== date;
    const ov = e.timeOverrides && e.timeOverrides[date];
    list.push(Object.assign({}, e, {
      _date: date,
      _virtual: virtual,
      _sourceId: e.id,
      startTime: (ov && ov.startTime) || e.startTime,
      endTime: (ov && ov.endTime) || e.endTime,
      checkedIn: isCheckedOn(e, date),
      checkedAt: virtual ? (e.checkins && e.checkins[date]) : e.checkedAt
    }));
  });
  return list;
}
function repeatLabel(r) {
  if (!r || !r.type || r.type === 'none') return '';
  const map = { daily: '每天', weekly: '每周', monthly: '每月', custom: '每周 ' + (r.days || []).map(d => DAY_NAMES[d]).join('/') };
  return map[r.type] || '';
}

/* ===== 独立打卡项（不绑定日程，参考 uhabits 两类习惯） =====
   type: 'boolean' 是否完成型（勾选打卡）；'numeric' 数值型（记录数值+目标，达标算完成）
   兼容旧数据：没有 type 字段的一律视为 boolean
*/
function ciType(it) { return it && it.type === 'numeric' ? 'numeric' : 'boolean'; }
function checkinItemOccursOn(it, date) {
  const r = it.repeat || { type: 'none' };
  if (!r.type || r.type === 'none') return it.date === date;
  if (date < it.date) return false;
  if (r.until && date > r.until) return false;
  if (Array.isArray(r.excluded) && r.excluded.includes(date)) return false;
  const d = parseDate(date);
  if (r.type === 'daily') return true;
  if (r.type === 'weekly') return d.getDay() === parseDate(it.date).getDay();
  if (r.type === 'monthly') return d.getDate() === parseDate(it.date).getDate();
  if (r.type === 'custom') return (r.days || []).includes(d.getDay());
  return false;
}
// 数值型当天记录的值：checkins[date] 可直接是数字，也可以是 {value,at}
function ciValueOn(it, date) {
  if (!it.checkins || !(date in it.checkins)) return null;
  const raw = it.checkins[date];
  if (typeof raw === 'number') return raw;
  if (raw && typeof raw === 'object' && 'value' in raw) return Number(raw.value);
  // 布尔型旧记录视为打卡
  return raw ? 1 : null;
}
// 数值型是否达标
function ciTargetMet(it, value) {
  if (value == null) return false;
  const target = Number(it.target);
  if (!isFinite(target)) return value > 0;
  return (it.targetType || 'atLeast') === 'atMost' ? value <= target : value >= target;
}
function ciIsDone(it, date) {
  if (ciType(it) === 'boolean') return !!(it.checkins && it.checkins[date]);
  return ciTargetMet(it, ciValueOn(it, date));
}
function checkinItemCheckedOn(it, date) { return ciIsDone(it, date); }
function expandCheckinItems(date) {
  return (data.checkinItems || []).filter(it => checkinItemOccursOn(it, date)).map(it => {
    const value = ciValueOn(it, date);
    return {
      ...it, _date: date, _virtual: it.date !== date,
      _type: ciType(it), _value: value,
      checkedIn: ciIsDone(it, date)
    };
  });
}
// 迷你日历红点：只标记当天有日程的日期（按日程原始 date 判断，不算重复展开）。
// 打卡项、打卡记录、待办都不参与红点判定。
function hasRealContentOn(date) {
  return (data.events || []).some(e => e.date === date);
}

/* ===== SOP：关键词命中 + 日程悬浮胶囊 ===== */
// 关键词按逗号（中/英）、顿号、分号、空白、换行拆分
function sopKeywords(sop) {
  return String(sop.keywords || '')
    .split(/[,，、;；\s\n]+/)
    .map(k => k.trim())
    .filter(Boolean);
}
// 返回标题或备注命中的 SOP 列表（大小写不敏感）
function sopMatchesTitle(title, note) {
  const t = `${String(title || '')} ${String(note || '')}`.toLowerCase();
  if (!t.trim()) return [];
  return (data.sops || []).filter(sop => sopKeywords(sop).some(k => t.includes(k.toLowerCase())));
}
// 生成日程上的 SOP 胶囊（鼠标悬浮显示 SOP 全文，用全局 tooltip 避免被容器裁剪）
function sopBadgesHtml(title, note) {
  const hits = sopMatchesTitle(title, note);
  if (!hits.length) return '';
  return `<span class="sop-badges">${hits.map(sop =>
    `<span class="sop-badge" data-sop-tip="${sop.id}" title="${esc(sop.title)}">📖 ${esc(sop.title)}</span>`
  ).join('')}</span>`;
}
// 全局 tooltip（挂载一次，事件委托）
function bindSopTooltips() {
  let tip = document.getElementById('sop-tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'sop-tooltip';
    tip.className = 'sop-tooltip';
    tip.hidden = true;
    document.body.appendChild(tip);
  }
  const show = (el) => {
    const sop = (data.sops || []).find(s => s.id === el.dataset.sopTip);
    if (!sop) return;
    tip.innerHTML = `<div class="sop-tip-head">📖 ${esc(sop.title)}</div>
      <div class="sop-tip-body">${esc(sop.content || '（暂无内容）')}</div>`;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = r.left, top = r.bottom + 6;
    if (left + tw > window.innerWidth - 10) left = window.innerWidth - tw - 10;
    if (top + th > window.innerHeight - 10) top = r.top - th - 6;
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, top) + 'px';
  };
  const hide = () => { tip.hidden = true; };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-sop-tip]');
    if (el) show(el);
  });
  document.addEventListener('mouseout', (e) => {
    const el = e.target.closest('[data-sop-tip]');
    if (el && !el.contains(e.relatedTarget)) hide();
  });
  window.addEventListener('scroll', hide, true);
}

/* ===== 渲染 ===== */
// 右上角分类下拉：总览 + 各分类（括号里是当日数量）
function renderCategoryFilter() {
  const sel = $('category-filter');
  if (!sel) return;
  const counts = {};
  expandForDate(state.date).forEach(e => { counts[e.categoryId] = (counts[e.categoryId] || 0) + 1; });
  const all = expandForDate(state.date).length;
  sel.innerHTML = `<option value="all">总览（${all}）</option>` +
    data.categories.map(c => `<option value="${c.id}">${esc(c.name)}（${counts[c.id] || 0}）</option>`).join('') +
    `<option value="__manage__">⚙ 管理分类…</option>`;
  sel.value = state.category || 'all';
}

// 侧栏迷你月历：点日期跳转，带日程圆点标记
function renderMiniCal() {
  const box = $('mini-cal');
  if (!box) return;
  const cur = parseDate(state.date);
  const y = cur.getFullYear(), m = cur.getMonth();
  const first = new Date(y, m, 1);
  const start = new Date(y, m, 1 - first.getDay());
  let html = `<div class="mc-head">
    <button id="mc-prev" title="上个月">‹</button>
    <b>${y} 年 ${m + 1} 月</b>
    <button id="mc-next" title="下个月">›</button>
  </div>`;
  html += '<div class="mc-week">' + ['日', '一', '二', '三', '四', '五', '六'].map(d => `<span>${d}</span>`).join('') + '</div>';
  html += '<div class="mc-grid">';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const ds = toStr(d);
    const cls = [d.getMonth() !== m ? 'out' : '', ds === todayStr() ? 'today' : '', ds === state.date ? 'sel' : ''].filter(Boolean).join(' ');
    // 红点只标记当天有日程的日期；打卡项、打卡记录、待办都不算，也不做重复展开。
    const has = hasRealContentOn(ds);
    html += `<button class="mc-day ${cls}" data-d="${ds}" title="${ds}">${d.getDate()}${has ? '<i class="mcdot"></i>' : ''}</button>`;
  }
  html += '</div>';
  box.innerHTML = html;
  box.querySelectorAll('[data-d]').forEach(b => {
    // 点击侧栏日期：无论当前在待办/打卡/SOP 还是其他视图，都跳转到当天所在周的周视图
    b.onclick = () => { state.date = b.dataset.d; setView('week'); render(); };
  });
  $('mc-prev').onclick = () => { state.date = shiftMonth(state.date, -1); render(); };
  $('mc-next').onclick = () => { state.date = shiftMonth(state.date, 1); render(); };
}

const DAY_START = 6;   // 时间格起点 06:00
const DAY_END = 24;    // 终点 24:00
const HOUR_H = 56;     // 每小时像素高度

function eventBlockHtml(e, geom, foldGid) {
  const c = catOf(e.categoryId);
  const done = !!e.checkedIn;
  const rp = repeatLabel(e.repeat);
  const g = e.groupId ? groupOf(e.groupId) : null;
  const tight = geom.h < 62;
  return `<div class="dg-event ${done ? 'done' : ''} ${tight ? 'tight' : ''}"
      style="top:${geom.top}px;height:${geom.h}px;left:${geom.left}%;width:${geom.width}%;border-left-color:${esc(c.color)}"
      data-id="${e.id}" data-date="${e._date}" data-edit="${e.id}" title="点击编辑：${esc(e.title)} ${esc(e.startTime)}-${esc(e.endTime)}">
    <div class="dge-line">
      <span class="dge-title">${esc(e.title)}</span>
      <span class="dge-time">${esc(e.startTime)}-${esc(e.endTime)}${rp ? ' ↻' + esc(rp) : ''}${g ? ' ◈' + esc(g.name) : ''}</span>
      ${!tight ? `<span class="dge-meta">${e.video && e.video.target ? '▶ ' + esc(mediaLabel(e.video.kind)) : esc(c.name)}</span>` : ''}
      ${sopBadgesHtml(e.title, e.note)}
    </div>
    ${foldGid ? `<button class="dge-fold-up" data-unfold="${esc(foldGid)}" title="折叠整个组合">↑ 折叠</button>` : ''}
    <div class="dge-actions">
      ${e.needCheckin && !done ? `<button class="checkin" data-act="checkin" data-id="${e.id}" data-date="${e._date}" title="打卡">✓</button>` : ''}
      ${e.video && e.video.target ? `<button class="video" data-act="video" data-id="${e.id}" title="打开视频/音频">▶</button>` : ''}
      ${e.applyId ? `<button class="del" data-act="delete-group" data-id="${e.id}" data-apply="${e.applyId}" data-date="${e._date}" title="删除整个组合">◈×</button>` : ''}
      <button data-act="edit" data-id="${e.id}" data-date="${e._date}" title="编辑">✎</button>
      <button class="del" data-act="delete" data-id="${e.id}" data-date="${e._date}" title="删除这一条">×</button>
    </div>
  </div>`;
}

// 把同一时段的日程分配到并排的列，返回每条的几何信息
function layoutDayEvents(list) {
  const rows = list.slice().sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
  const clusters = [];
  let cur = [], curEnd = -1;
  rows.forEach(e => {
    const s = toMin(e.startTime), en = Math.max(toMin(e.endTime), s + 20);
    if (cur.length && s >= curEnd) { clusters.push(cur); cur = []; curEnd = -1; }
    cur.push({ e, s, en });
    curEnd = Math.max(curEnd, en);
  });
  if (cur.length) clusters.push(cur);
  const out = [];
  clusters.forEach(cluster => {
    // 贪心分列
    const ends = [];
    cluster.forEach(item => {
      let col = ends.findIndex(x => x <= item.s);
      if (col < 0) { col = ends.length; ends.push(item.en); }
      else ends[col] = item.en;
      item.col = col;
    });
    const cols = ends.length;
    cluster.forEach(item => {
      const top = Math.max(0, (item.s - DAY_START * 60) / 60 * HOUR_H);
      const h = Math.max(22, (item.en - item.s) / 60 * HOUR_H - 2);
      out.push({ e: item.e, top, h, left: item.col / cols * 100, width: 100 / cols });
    });
  });
  return out;
}

function renderDay() {
  let list = expandForDate(state.date);
  if (state.category !== 'all') list = list.filter(e => e.categoryId === state.category);
  const hours = [];
  for (let h = DAY_START; h < DAY_END; h++) hours.push(h);
  const bodyH = hours.length * HOUR_H;

  const geoms = layoutDayEvents(list);
  // 组合折叠：同一组合且>=2项，默认折叠成一个块
  const groupIds = {};
  list.forEach(e => { if (e.groupId) groupIds[e.groupId] = (groupIds[e.groupId] || 0) + 1; });
  const foldable = Object.keys(groupIds).filter(g => groupIds[g] >= 2 && !expandedGroups.has(g));
  const opened = Object.keys(groupIds).filter(g => groupIds[g] >= 2 && expandedGroups.has(g));
  // 展开的组合：折叠按钮放在时间上最后一条日程的尾端
  const groupLast = {};
  opened.forEach(gid => {
    const items = geoms.filter(x => x.e.groupId === gid);
    if (!items.length) return;
    const last = items.slice().sort((a, b) => (a.top + a.h) - (b.top + b.h)).pop();
    groupLast[gid] = last.e.id;
  });

  // 折叠组合作为一个整体参与列布局，避免遮住同一时段的其他日程
  const placeholders = [];
  foldable.forEach(gid => {
    const items = geoms.filter(x => x.e.groupId === gid);
    if (!items.length) return;
    const top = Math.min.apply(null, items.map(i => i.top));
    const bottom = Math.max.apply(null, items.map(i => i.top + i.h));
    placeholders.push({
      id: '__fold_' + gid, _date: state.date, _fold: gid,
      startTime: minToStr(DAY_START * 60 + top / HOUR_H * 60),
      endTime: minToStr(Math.min(1439, DAY_START * 60 + bottom / HOUR_H * 60))
    });
  });
  const layoutGeoms = layoutDayEvents(
    list.filter(e => !(e.groupId && foldable.includes(e.groupId))).concat(placeholders)
  );
  const blocks = layoutGeoms.filter(x => !x.e._fold).map(x => eventBlockHtml(x.e, x, groupLast[x.e.groupId] === x.e.id ? x.e.groupId : '')).join('');
  const folds = layoutGeoms.filter(x => x.e._fold).map(x => {
    const gid = x.e._fold;
    const g = groupOf(gid);
    return `<div class="dg-fold" style="top:${x.top}px;height:${Math.max(24, x.h)}px;left:${x.left}%;width:${x.width}%" data-fold="${gid}">
      <b>◈ ${esc(g ? g.name : '组合')}（${groupIds[gid]} 项）</b><span>点击展开</span>
      <button class="fold-del" data-delgroup="${gid}" data-date="${state.date}" title="删除整个组合">×</button></div>`;
  }).join('');
  // 已展开组合的标题条放在时间网格之外，只做展示与整体删除；折叠入口在末条日程尾端
  const openedBar = !opened.length ? '' : `<div class="dg-opened-bar">${opened.map(gid => {
    const g = groupOf(gid);
    return `<div class="dg-opened-head">
      <b>◈ ${esc(g ? g.name : '组合')}（${groupIds[gid]} 项）· 已展开</b>
      <span class="oho-right"><span>末条日程 ↑ 折叠</span><button class="fold-del" data-delgroup="${gid}" data-date="${state.date}" title="删除整个组合">×</button></span>
    </div>`;
  }).join('')}</div>`;

  let nowLine = '';
  if (state.date === todayStr()) {
    const d = new Date();
    const mins = d.getHours() * 60 + d.getMinutes();
    if (mins >= DAY_START * 60 && mins <= DAY_END * 60) {
      nowLine = `<div class="dg-now" style="top:${(mins - DAY_START * 60) / 60 * HOUR_H}px"></div>`;
    }
  }

  $('content').innerHTML = `
    ${!list.length ? `<div style="background:#f0f5ff;border:1px solid #d7e3ff;color:#2c4c8a;border-radius:10px;padding:10px 14px;font-size:13px;margin-bottom:12px">
      这一天还没有日程 — 可点「＋ 新建日程」，或在时间格上右键添加组合。</div>` : ''}
    ${openedBar}
    <div class="day-grid" id="day-grid">
      <div class="dg-times">${hours.map(h => `<div class="dg-hour-label">${pad(h)}:00</div>`).join('')}</div>
      <div class="dg-body" id="dg-body" style="height:${bodyH}px">
        ${hours.map(() => '<div class="dg-row"></div>').join('')}
        ${nowLine}
        <div class="dg-events">${blocks}${folds}</div>
      </div>
    </div>`;
  bindEventActions();
  $('content').querySelectorAll('[data-fold]').forEach(el => {
    el.onclick = (ev) => { ev.stopPropagation(); expandedGroups.add(el.dataset.fold); render(); };
  });
  $('content').querySelectorAll('[data-unfold]').forEach(el => {
    el.onclick = (ev) => { ev.stopPropagation(); expandedGroups.delete(el.dataset.unfold); render(); };
  });
  $('content').querySelectorAll('[data-delgroup]').forEach(btn => {
    btn.onclick = (ev) => { ev.stopPropagation(); deleteAppliedGroup(null, btn.dataset.date, btn.dataset.delgroup); };
  });
  // 点击日程块本体即可编辑（按钮上的点击已单独处理）
  $('content').querySelectorAll('.dg-event[data-edit]').forEach(el => {
    el.onclick = (ev) => {
      if (ev.target.closest('button')) return;
      openEventModal(el.dataset.edit, null, el.dataset.date);
    };
  });
  // 时间格内拖放：计算落在哪个时间点
  const body = $('dg-body');
  const pointFromEvent = (e) => {
    const rect = body.getBoundingClientRect();
    const mins = DAY_START * 60 + (e.clientY - rect.top) / HOUR_H * 60;
    return Math.max(DAY_START * 60, Math.min(DAY_END * 60 - 5, Math.round(mins / 5) * 5));
  };
  setupDropZone(body, () => state.date, (e) => minToStr(pointFromEvent(e)));
  // 右键弹出组合菜单：以右键所在时刻为顺序组合起点
  body.oncontextmenu = (e) => {
    e.preventDefault();
    showGroupContextMenu(e.clientX, e.clientY, state.date, pointFromEvent(e));
  };
}

// 日视图右键菜单：在时间格上右键，列出所有组合，选择后应用到该时刻
function hideGroupContextMenu() {
  const m = document.getElementById('group-ctx-menu');
  if (m) m.hidden = true;
}
function showGroupContextMenu(x, y, date, startMin) {
  let m = document.getElementById('group-ctx-menu');
  if (!m) {
    m = document.createElement('div');
    m.id = 'group-ctx-menu';
    m.className = 'group-ctx-menu';
    m.hidden = true;
    document.body.appendChild(m);
  }
  const groups = data.groups || [];
  const timeLabel = minToStr(startMin);
  if (!groups.length) {
    m.innerHTML = `<div class="gcm-head">右键添加组合</div><div class="gcm-empty">还没有日程组合，请先到「组合」页创建</div>`;
  } else {
    m.innerHTML = `<div class="gcm-head">添加到 ${date.slice(5)} ${timeLabel}</div>` +
      groups.map(g => `<button class="gcm-item" data-gid="${g.id}">
        <span class="gcm-name">${esc(g.name)}</span>
        <small>${g.items.length} 项${g.mode === 'flow' ? ' · 顺序' : ''}</small>
      </button>`).join('');
    m.querySelectorAll('.gcm-item').forEach(btn => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const gid = btn.dataset.gid;
        const g = groupOf(gid);
        // 固定组合按自身时间点排布；顺序组合以右键时刻为起点
        const useStart = g && g.mode === 'flow' ? startMin : undefined;
        applyGroupToDate(gid, date, false, useStart);
        hideGroupContextMenu();
      };
    });
  }
  m.hidden = false;
  // 定位在视口内
  const w = 220, h = m.offsetHeight || Math.min(320, 40 + groups.length * 34);
  m.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 4)) + 'px';
}

function jumpToDay(date) {
  state.date = date;
  setView('day');
  render();
}

// 周/月视图：单击只选中日期（保持当前视图），双击才进入日视图。
// 选中时不重建内容 DOM，否则双击事件会因元素被替换而失效。
function selectDateCell(date) {
  state.date = date;
  $('date-picker').value = date;
  $('date-label').textContent = `${date.slice(5)} ${weekday(date)}`;
  $('content').querySelectorAll('.week-day[data-date], .month-cell[data-date]').forEach(el => {
    el.classList.toggle('sel', el.dataset.date === date);
  });
  renderMiniCal();
}

function renderWeek() {
  const start = addDays(state.date, -parseDate(state.date).getDay());
  $('content').classList.add('week-view');
  let html = '<div class="week-grid">';
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i);
    let list = expandForDate(d);
    if (state.category !== 'all') list = list.filter(e => e.categoryId === state.category);
    list.sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
    html += `<div class="week-day ${d === todayStr() ? 'today' : ''} ${d === state.date ? 'sel' : ''}" data-date="${d}">
      <h4>${weekday(d)} <small>${d.slice(5)}</small></h4>
      ${list.map(e => `<div class="week-ev" data-edit="${e.id}" data-date="${d}">
        <b>${esc(e.startTime)} ${esc(e.title)}</b></div>`).join('')}
    </div>`;
  }
  html += '</div>';
  $('content').innerHTML = html;
  $('content').querySelectorAll('[data-edit]').forEach(el => {
    el.onclick = (ev) => { ev.stopPropagation(); openEventModal(el.dataset.edit, null, el.dataset.date); };
    el.ondblclick = (ev) => ev.stopPropagation();
  });
  $('content').querySelectorAll('.week-day').forEach(el => {
    setupDropZone(el, () => el.dataset.date);
    el.onclick = (ev) => { if (ev.target.closest('.week-ev')) return; selectDateCell(el.dataset.date); };
    el.ondblclick = (ev) => { if (ev.target.closest('.week-ev')) return; jumpToDay(el.dataset.date); };
  });
}

function renderMonth() {
  const cur = parseDate(state.date);
  const year = cur.getFullYear(), month = cur.getMonth();
  const first = new Date(year, month, 1);
  const gridStart = new Date(year, month, 1 - first.getDay());
  let html = `<div class="month-title">${year} 年 ${month + 1} 月 <small>点击任意一天查看当天日程</small></div>`;
  html += '<div class="month-weekdays">' + DAY_NAMES.map(n => `<div>${n}</div>`).join('') + '</div>';
  html += '<div class="month-grid">';
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const ds = toStr(d);
    const out = d.getMonth() !== month;
    const list = expandForDate(ds).sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
    html += `<div class="month-cell ${out ? 'out' : ''} ${ds === todayStr() ? 'today' : ''} ${ds === state.date ? 'sel' : ''}" data-date="${ds}">
      <div class="mnum">${d.getDate()}</div>
      ${list.slice(0, 3).map(e => `<div class="month-ev">${esc(e.startTime)} ${esc(e.title)}</div>`).join('')}
      ${list.length > 3 ? `<div class="month-more">还有 ${list.length - 3} 项</div>` : ''}
    </div>`;
  }
  html += '</div>';
  $('content').innerHTML = html;
  $('content').querySelectorAll('.month-cell').forEach(el => {
    el.onclick = () => selectDateCell(el.dataset.date);
    el.ondblclick = () => jumpToDay(el.dataset.date);
    setupDropZone(el, () => el.dataset.date);
  });
}

function renderGroups() {
  $('content').innerHTML = `
    ${data.groups.length ? `<div class="group-grid">${data.groups.map(g => {
      const flow = g.mode === 'flow';
      const ordered = flow ? g.items.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
        : g.items.slice().sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
      return `<div class="group-card ${collapsedGroups.has(g.id) ? 'collapsed' : ''}" draggable="true" data-gid="${g.id}">
        <div class="group-card-head">
          <h3>${esc(g.name)}</h3>
          <button class="fold-btn" data-act="fold" data-gid="${g.id}" title="折叠/展开">${collapsedGroups.has(g.id) ? '展开 ▾' : '折叠 ▴'}</button>
        </div>
        <div class="gcount">共 ${g.items.length} 项${flow ? ' · 按时长顺序排列' : '固定日程'}</div>
        <div class="group-preview">${ordered.slice(0, 5).map((it, i) => {
          const lead = flow ? `${i + 1}.` : esc(it.startTime);
          const tail = flow ? `${Number(it.duration) || 30}分钟` : '';
          return `<div><b>${lead}</b><span>${esc(it.title)}</span>${tail ? `<span style="color:#7a5aa8">${tail}</span>` : ''}${it.parallel ? '<span style="color:#7a5aa8">并行</span>' : ''}${it.video && it.video.target ? '<span style="color:#c0383d">▶</span>' : ''}</div>`;
        }).join('')}
          ${g.items.length > 5 ? `<div><b>…</b><span>还有 ${g.items.length - 5} 项</span></div>` : ''}</div>
        <div class="group-actions">
          <button class="action-btn" data-act="today" data-gid="${g.id}">应用到今天</button>
          <button class="action-btn" data-act="range" data-gid="${g.id}">批量应用</button>
          <button class="action-btn" data-act="edit" data-gid="${g.id}">编辑</button>
        </div>
      </div>`;
    }).join('')}</div>`
      : `<div class="empty-state"><div class="big">◇</div><div>还没有日程组合</div>
         <p style="margin-top:8px;font-size:12px;color:var(--muted)">点右上「＋ 新建组合」创建，或「导入 TXT」批量导入。</p></div>`}`;
  $('content').querySelectorAll('.group-card').forEach(el => bindDragSource(el, el.dataset.gid));
  $('content').querySelectorAll('[data-act]').forEach(btn => {
    btn.onclick = () => {
      const gid = btn.dataset.gid;
      if (btn.dataset.act === 'today') {
        const g = groupOf(gid);
        if (g && g.mode === 'flow') {
          setView('day'); state.date = todayStr(); render();
          toast('顺序组合：请把它拖到时间格上的目标时刻');
        } else applyGroupToDate(gid, todayStr());
      }
      if (btn.dataset.act === 'range') openApplyModal(gid);
      if (btn.dataset.act === 'edit') openGroupModal(gid);
      if (btn.dataset.act === 'fold') {
        if (collapsedGroups.has(gid)) collapsedGroups.delete(gid); else collapsedGroups.add(gid);
        renderGroups();
      }
    };
  });
  // 卡片可拖拽，避免点击按钮时轻微移动被识别成拖拽而吞掉点击
  $('content').querySelectorAll('.group-actions button').forEach(b => {
    b.draggable = false;
    b.onmousedown = (e) => e.stopPropagation();
  });
}

/* ===== SOP 管理界面 ===== */
function renderSops() {
  const sops = data.sops || [];
  $('content').innerHTML = `
    <div class="sops-page">
      <div class="sops-summary">
        <span>共 <b>${sops.length}</b> 个 SOP</span>
      </div>
      ${sops.length ? `<div class="sop-grid">${sops.map(sop => {
        const kws = sopKeywords(sop);
        return `<div class="sop-card">
          <div class="sop-card-head">
            <h3>📖 ${esc(sop.title)}</h3>
            <div class="sop-card-actions">
              <button class="mini-btn" data-sop-edit="${sop.id}">编辑</button>
              <button class="mini-btn del" data-sop-del="${sop.id}">删除</button>
            </div>
          </div>
          <div class="sop-card-kws">${kws.length ? kws.map(k => `<span class="sop-kw">${esc(k)}</span>`).join('') : '<span class="sop-kw-empty">未设置关键词</span>'}</div>
          <div class="sop-card-content">${esc(sop.content || '（暂无内容）')}</div>
        </div>`;
      }).join('')}</div>` : `<div class="empty-state" style="padding:60px 20px"><div class="big">📖</div><div>还没有 SOP</div><p style="margin-top:8px;font-size:12px">点右上「＋ 新建 SOP」，例如整理晨间流程、数据清洗步骤，并填写关联关键词。</p></div>`}
    </div>`;
  $('content').querySelectorAll('[data-sop-edit]').forEach(b => { b.onclick = () => openSopModal(b.dataset.sopEdit); });
  $('content').querySelectorAll('[data-sop-del]').forEach(b => { b.onclick = () => deleteSop(b.dataset.sopDel); });
}

function openSopModal(id) {
  const sop = id ? (data.sops || []).find(s => s.id === id) : null;
  $('sop-id').value = sop ? sop.id : '';
  $('sop-modal-title').textContent = sop ? '编辑 SOP' : '新建 SOP';
  $('delete-sop-btn').hidden = !sop;
  $('sop-title').value = sop ? sop.title : '';
  $('sop-keywords').value = sop ? (sop.keywords || '') : '';
  $('sop-content').value = sop ? (sop.content || '') : '';
  $('sop-modal').hidden = false;
  setTimeout(() => $('sop-title').focus(), 0);
}

function saveSop() {
  const title = $('sop-title').value.trim();
  if (!title) { toast('请填写 SOP 名称'); return; }
  const payload = {
    title,
    keywords: $('sop-keywords').value.trim(),
    content: $('sop-content').value
  };
  const id = $('sop-id').value;
  if (id) {
    const sop = (data.sops || []).find(s => s.id === id);
    if (sop) Object.assign(sop, payload);
  } else {
    data.sops.push(Object.assign({ id: uid('sop') }, payload));
  }
  save().then(() => {
    $('sop-modal').hidden = true;
    render();
    toast(id ? 'SOP 已更新' : 'SOP 已创建');
  });
}

function deleteSop(id) {
  const sop = (data.sops || []).find(s => s.id === id);
  if (!sop) return;
  if (!confirm(`确定删除 SOP「${sop.title}」吗？`)) return;
  data.sops = data.sops.filter(s => s.id !== id);
  save().then(() => { render(); toast('SOP 已删除'); });
}

/* ===== 待办页面 ===== */
function todoRowHtml(t) {
  return `<div class="todo-row ${t.done ? 'done' : ''}">
    <button class="todo-check ${t.done ? 'on' : ''}" data-todo-toggle="${t.id}" title="${t.done ? '标记未完成' : '标记完成'}">${t.done ? '✓' : ''}</button>
    <div class="todo-main" data-todo-edit="${t.id}" title="点击编辑">
      <div class="todo-title">${esc(t.title)}</div>
      ${t.note ? `<div class="todo-sub">${esc(t.note)}</div>` : ''}
    </div>
    <button class="cr-mini" data-todo-toevent="${t.id}" title="加入日程">→日程</button>
    <button class="cr-mini" data-todo-edit="${t.id}" title="编辑">✎</button>
    <button class="cr-mini del" data-todo-del="${t.id}" title="删除">×</button>
  </div>`;
}

// 把待办转入日程：打开日程弹窗并预填标题/备注，保存后自动勾选该待办
function convertTodoToEvent(id) {
  const t = (data.todos || []).find(x => x.id === id);
  if (!t) return;
  openEventModal(null, { title: t.title, note: t.note || '' }, state.date, id);
}

function renderTodo() {
  rollOverdueTodos();
  const all = data.todos || [];
  const sorted = all.slice().sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0));
  const doneCount = all.filter(t => t.done && t.date === todayStr()).length;
  const showDone = data.settings.showDoneTodos !== false;
  const visible = showDone ? sorted : sorted.filter(t => !t.done);

  $('content').innerHTML = `
    <div class="checkin-page">
      <div class="todo-done-line">
        <span>今天完成了 <b>${doneCount}</b> 项</span>
        <button type="button" class="mini-btn" id="todo-toggle-done" title="切换是否显示已完成的待办">${showDone ? '隐藏已完成' : '显示已完成'}</button>
      </div>
      <div class="todo-quick-add">
        <input id="todo-quick-input" placeholder="写点什么… 回车即可添加" maxlength="80">
        <button class="primary-btn" id="todo-quick-submit">添加</button>
      </div>
      <div class="todo-list">
        ${visible.length ? visible.map(t => todoRowHtml(t)).join('')
          : (all.length ? '当前没有未完成的待办，可点右上「显示已完成」查看历史记录。' : '还没有待办。输入一行后回车，或点右上「＋ 添加待办」。')}
      </div>
      <div class="checkin-hint">提示：待办不需要填日期，未勾选的会自动顺延到下一天；点文字可编辑，左侧方框可勾选完成。点「→日程」可把待办转入当天日程（保存后自动勾选完成）。待办也会出现在桌面凝练版卡片里；快速录入可用「待办|标题」。</div>
    </div>`;

  $('todo-toggle-done').onclick = async () => {
    data.settings.showDoneTodos = !showDone;
    await save();
    render();
  };

  const quickInput = $('todo-quick-input');
  const quickAdd = async () => {
    if (!quickInput) return;
    const title = quickInput.value.trim();
    if (!title) return;
    data.todos.push({ id: uid('t'), title, date: todayStr(), done: false, createdAt: new Date().toISOString(), note: '' });
    await save();
    quickInput.value = '';
    render();
    toast('待办已添加');
  };
  const qs = $('todo-quick-submit');
  if (qs) qs.onclick = quickAdd;
  if (quickInput) quickInput.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); quickAdd(); } };
  $('content').querySelectorAll('[data-todo-toggle]').forEach(btn => {
    btn.onclick = () => toggleTodo(btn.dataset.todoToggle);
  });
  $('content').querySelectorAll('[data-todo-edit]').forEach(el => {
    el.onclick = () => openTodoModal(el.dataset.todoEdit);
  });
  $('content').querySelectorAll('[data-todo-del]').forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); deleteTodo(btn.dataset.todoDel); };
  });
  $('content').querySelectorAll('[data-todo-toevent]').forEach(btn => {
    btn.onclick = (e) => { e.stopPropagation(); convertTodoToEvent(btn.dataset.todoToevent); };
  });
}

function openTodoModal(id) {
  const t = id ? (data.todos || []).find(x => x.id === id) : null;
  $('todo-modal-title').textContent = t ? '编辑待办' : '添加待办';
  $('todo-id').value = t ? t.id : '';
  $('todo-title').value = t ? t.title : '';
  $('todo-note').value = t ? (t.note || '') : '';
  $('delete-todo-btn').hidden = !t;
  $('todo-modal').hidden = false;
  setTimeout(() => $('todo-title').focus(), 30);
}

async function saveTodo() {
  const title = $('todo-title').value.trim();
  if (!title) { toast('请输入待办内容'); return; }
  const id = $('todo-id').value;
  const payload = {
    title,
    note: $('todo-note').value.trim()
  };
  if (id) {
    const t = (data.todos || []).find(x => x.id === id);
    if (t) Object.assign(t, payload);
  } else {
    data.todos.push(Object.assign({ id: uid('t'), date: todayStr(), done: false, createdAt: new Date().toISOString() }, payload));
  }
  await save();
  $('todo-modal').hidden = true;
  render();
  toast(id ? '待办已更新' : '待办已添加');
}

async function toggleTodo(id) {
  const t = (data.todos || []).find(x => x.id === id);
  if (!t) return;
  t.done = !t.done;
  await save();
  render();
}

async function deleteTodo(id) {
  const t = (data.todos || []).find(x => x.id === id);
  if (!t || !confirm(`确定删除待办「${t.title}」吗？`)) return;
  data.todos = data.todos.filter(x => x.id !== id);
  await save();
  render();
  toast('待办已删除');
}

// 打卡页日期轴滚轮翻周的节流锁
let weekWheelLock = false;

// 独立打卡页：日程打卡与打卡项合并为一个清单，概览移入点击后的详情弹窗
function renderCheckin() {
  const today = todayStr();
  const date = state.date;
  // 只有勾选「需要打卡」的日程才进入打卡页
  const events = expandForDate(date).filter(e => e.needCheckin).sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
  const ciList = expandCheckinItems(date);

  // 统一统计口径：需要打卡的日程 + 打卡项
  const all = events.concat(ciList);
  const totalDone = all.filter(x => x.checkedIn).length;
  const total = all.length;
  const pct = total ? Math.round(totalDone / total * 100) : 0;

  const dueCount = (d) => {
    const ev = expandForDate(d).filter(e => e.needCheckin);
    const ci = expandCheckinItems(d);
    return ev.length + ci.length;
  };
  const doneCount = (d) => {
    const ev = expandForDate(d).filter(e => e.needCheckin && e.checkedIn).length;
    const ci = expandCheckinItems(d).filter(e => e.checkedIn).length;
    return ev + ci;
  };

  // 周条以当前选中日期结尾，可向前翻，方便补打卡历史数据
  const week = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(date, -i);
    const dl = dueCount(d), dd = doneCount(d);
    week.push({ d, dl, dd });
  }

  // 合并清单：日程项在前（按时间），打卡项在后
  const rows = [];
  events.forEach(e => {
    const c = catOf(e.categoryId);
    rows.push(`<div class="checkin-row ${e.checkedIn ? 'done' : ''}" style="border-left-color:${esc(c.color)}">
      <div class="cr-main" data-cd-detail="${e.id}" data-cd-date="${e._date}" title="点击查看总结">
        <div class="cr-title">${esc(e.title)}</div>
        <div class="cr-sub">${esc(e.startTime)}-${esc(e.endTime)} · ${esc(c.name)}${e._virtual ? ' · 重复' : ''}${e.groupId ? ' · ◈' + esc((groupOf(e.groupId) || {}).name || '') : ''}</div>
      </div>
      <button class="cr-check ${e.checkedIn ? 'on' : ''}" data-cid="${e.id}" data-date="${e._date}" title="${e.checkedIn ? '撤销打卡' : '打卡'}">${e.checkedIn ? '✓' : ''}</button>
      <button class="cr-stat" data-cd-detail="${e.id}" data-cd-date="${e._date}" title="总结">统计</button>
    </div>`);
  });
  ciList.forEach(it => {
    const rp = repeatLabel(it.repeat);
    const sub = rp ? '↻ ' + esc(rp) : (it._virtual ? '重复' : '仅这一天');
    const val = it._value == null ? '' : it._value;
    const ctrl = it._type === 'numeric'
      ? `<div class="cci-numeric-ctrl">
          <button class="step-btn" data-ci-step="${it.id}" data-date="${it._date}" data-step="-1" title="减一">−</button>
          <input type="number" class="cci-val" data-ci-value="${it.id}" data-date="${it._date}" value="${val}" step="${esc(it.step || 1)}" placeholder="0" aria-label="数值">
          <span class="cci-unit">${esc(it.unit || '')}</span>
          <button class="step-btn" data-ci-step="${it.id}" data-date="${it._date}" data-step="1" title="加一">＋</button>
        </div>`
      : `<button class="cr-check ${it.checkedIn ? 'on' : ''}" data-ci-toggle="${it.id}" data-date="${it._date}" title="${it.checkedIn ? '撤销打卡' : '打卡'}">${it.checkedIn ? '✓' : ''}</button>`;
    const meta = it._type === 'numeric'
      ? `${sub} · 目标 ${(it.targetType || 'atLeast') === 'atMost' ? '≤' : '≥'}${esc(it.target)}${esc(it.unit || '')}`
      : `${sub} · 是否完成型`;
    rows.push(`<div class="checkin-row ${it.checkedIn ? 'done' : ''} ${it._type === 'numeric' ? 'numeric' : ''}">
      <div class="cr-main" data-ci-detail="${it.id}" title="点击查看总结">
        <div class="cr-title">${esc(it.title)}</div>
        <div class="cr-sub">${meta}</div>
      </div>
      ${ctrl}
      ${it.video && it.video.target ? `<button class="cr-mini" data-ci-video="${it.id}" title="打开关联的视频/音频/网页">▶</button>` : ''}
      <button class="cr-stat" data-ci-detail="${it.id}" title="总结">统计</button>
      <button class="cr-mini" data-ci-edit="${it.id}" title="编辑">✎</button>
      <button class="cr-mini del" data-ci-del="${it.id}" title="删除">×</button>
    </div>`);
  });

  const emptyMsg = !events.length && !ciList.length
    ? '<div class="checkin-ci-empty">这一天没有需要打卡的项目。可在日程里勾选「加入打卡」，或点右上「＋ 添加」创建习惯打卡项。</div>'
    : '';

  $('content').innerHTML = `
    <div class="checkin-page">
      <div class="week-strip-wrap">
        <button class="week-page" id="week-prev" title="上一周">‹</button>
        <div class="week-strip">
          ${week.map(w => `<div class="wday ${w.d === today ? 'today' : ''} ${w.d === date ? 'sel' : ''}" data-jump="${w.d}" title="${w.d}">
            <div class="wd-name">${weekday(w.d).slice(1)}</div>
            <div class="wd-num">${w.d.slice(5)}</div>
            <div class="wd-bar"><i style="width:${w.dl ? Math.round(w.dd / w.dl * 100) : 0}%"></i></div>
          </div>`).join('')}
        </div>
        <button class="week-page" id="week-next" title="下一周" ${date >= today ? 'disabled' : ''}>›</button>
      </div>
      <div class="checkin-sec-title">
        <span>${date === today ? '今日' : date} 打卡清单</span>
      </div>
      <div class="checkin-rows">
        ${rows.join('')}${emptyMsg}
      </div>
      <div class="checkin-hint">提示：点标题或「统计」查看单个项目的总结与历史；在总结里点过去的日期可补打卡，方便迁移习惯数据。也可在上方日期轴滚动鼠标滚轮、滚动左侧日历或改日期回到之前的日子补打卡。</div>
    </div>`;

  $('content').querySelectorAll('[data-jump]').forEach(el => {
    el.onclick = () => { state.date = el.dataset.jump; render(); };
  });
  const wpPrev = $('week-prev'), wpNext = $('week-next');
  if (wpPrev) wpPrev.onclick = () => { state.date = addDays(state.date, -7); render(); };
  if (wpNext) wpNext.onclick = () => { const d = addDays(state.date, 7); if (d <= todayStr()) { state.date = d; render(); } };
  // 日期轴滚轮翻周：上滚上一周，下滚下一周（不超过今天）
  const weekWrap = $('content').querySelector('.week-strip-wrap');
  if (weekWrap) weekWrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (weekWheelLock) return;
    weekWheelLock = true;
    const d = addDays(state.date, e.deltaY > 0 ? 7 : -7);
    if (d <= todayStr()) { state.date = d; render(); }
    setTimeout(() => { weekWheelLock = false; }, 220);
  }, { passive: false });
  $('content').querySelectorAll('[data-cid]').forEach(btn => {
    btn.onclick = () => {
      const e = data.events.find(x => x.id === btn.dataset.cid);
      if (!e) return;
      if (isCheckedOn(e, btn.dataset.date)) undoCheckin(e.id, btn.dataset.date);
      else doCheckin(e.id, btn.dataset.date);
    };
  });
  $('content').querySelectorAll('[data-ci-toggle]').forEach(btn => {
    btn.onclick = () => toggleCheckinItem(btn.dataset.ciToggle, btn.dataset.date);
  });
  $('content').querySelectorAll('[data-ci-step]').forEach(btn => {
    btn.onclick = () => {
      const it = (data.checkinItems || []).find(x => x.id === btn.dataset.ciStep);
      if (!it) return;
      const cur = Number(ciValueOn(it, btn.dataset.date) || 0);
      setCheckinItemValue(it.id, btn.dataset.date, cur + Number(btn.dataset.step));
    };
  });
  $('content').querySelectorAll('[data-ci-value]').forEach(inp => {
    inp.onchange = () => {
      const raw = inp.value.trim();
      setCheckinItemValue(inp.dataset.ciValue, inp.dataset.date, raw === '' ? null : Number(raw));
    };
  });
  $('content').querySelectorAll('[data-ci-video]').forEach(btn => {
    btn.onclick = () => {
      const it = (data.checkinItems || []).find(x => x.id === btn.dataset.ciVideo);
      if (it && it.video && it.video.target) window.api.openVideo(it.video.target, it.video.kind);
    };
  });
  $('content').querySelectorAll('[data-ci-edit]').forEach(btn => {
    btn.onclick = () => openCheckinItemModal(btn.dataset.ciEdit);
  });
  $('content').querySelectorAll('[data-ci-del]').forEach(btn => {
    btn.onclick = () => deleteCheckinItem(btn.dataset.ciDel);
  });
  // 日程 / 打卡项详情：点击标题或统计按钮
  $('content').querySelectorAll('[data-cd-detail]').forEach(el => {
    el.onclick = () => openHabitDetail(el.dataset.cdDetail, 'event', el.dataset.cdDate);
  });
  $('content').querySelectorAll('[data-ci-detail]').forEach(el => {
    el.onclick = () => openHabitDetail(el.dataset.ciDetail, 'ci');
  });
}

function render() {
  syncViewSwitch();
  // 日程操作工具行（日期选择 / 今天 / 星期 / 分类 / 存为组合等）只在日/周/月视图显示，组合视图不显示
  $('schedule-toolbar').hidden = !DATE_TOOLBAR_VIEWS.includes(state.view);
  catFilterWrap.hidden = !DATE_TOOLBAR_VIEWS.includes(state.view);
  // 日/周/月视图不显示页面标题与副标题，只保留工具行与内容区（月视图内容中保留年月与提示行）
  $('page-head').hidden = DATE_TOOLBAR_VIEWS.includes(state.view);
  $('content').classList.remove('week-view');
  $('date-picker').value = state.date;
  $('date-label').textContent = `${state.date.slice(5)} ${weekday(state.date)}`;
  const pageTitles = {
    day: ['今日日程', '按时间格安排今天，安排满意时可一键存为组合。'],
    week: ['周计划', '一览这一周每天要做的事。'],
    month: ['计划日历', '按自然月查看与安排，点某天查看当天日程。'],
    todo: ['待办', '把零散小事记下来，完成一项勾掉一项。'],
    checkin: ['打卡', '记录习惯，积累连续天数。'],
    groups: ['日程组合', '把固定流程打包，拖到日历即可应用。'],
    sops: ['SOP 流程库', '归纳标准流程，日程命中关键词时悬浮即可查看。']
  };
  const pt = pageTitles[state.view] || pageTitles.day;
  $('page-title').textContent = pt[0];
  $('page-subtitle').textContent = pt[1];
  // 顶栏右侧操作按钮：组合页含「导入 TXT / 从当天日程创建 / ＋ 新建组合」，SOP 页含「＋ 新建 SOP」
  const actions = $('page-head-actions');
  actions.innerHTML = '';
  // 每次渲染先清空工具行按钮，避免切到待办/打卡/SOP 时残留同 id 的「＋ 新建日程」抢占点击
  $('schedule-toolbar-actions').innerHTML = '';
  $('schedule-toolbar').appendChild(catFilterWrap);
  if (state.view === 'groups') {
    actions.innerHTML = `
      <button class="ghost-btn" id="page-import-group-btn">导入 TXT</button>
      <button class="ghost-btn" id="page-from-day-btn">从当天日程创建</button>
      <button class="primary-btn" id="page-add-btn">＋ 新建组合</button>`;
    actions.hidden = false;
    $('page-import-group-btn').onclick = openImportModal;
    $('page-from-day-btn').onclick = createGroupFromDay;
    $('page-add-btn').onclick = () => openGroupModal();
  } else if (state.view === 'sops') {
    actions.innerHTML = `<button class="primary-btn" id="page-add-btn">＋ 新建 SOP</button>`;
    actions.hidden = false;
    $('page-add-btn').onclick = () => openSopModal();
  } else if (state.view === 'todo') {
    actions.innerHTML = `<button class="primary-btn" id="page-add-btn">＋ 添加待办</button>`;
    actions.hidden = false;
    $('page-add-btn').onclick = () => openTodoModal();
  } else if (state.view === 'checkin') {
    actions.innerHTML = `<button class="primary-btn" id="page-add-btn">＋ 新建打卡</button>`;
    actions.hidden = false;
    $('page-add-btn').onclick = () => openCheckinItemModal();
  } else if (state.view === 'day' || state.view === 'week' || state.view === 'month') {
    // 日期选择、今天、星期、分类与「存为组合 / 清空当天 / 新建日程」同行显示在日程工具行
    actions.innerHTML = '';
    actions.hidden = true;
    const tActions = $('schedule-toolbar-actions');
    tActions.innerHTML =
      (state.view === 'day' ? '<button class="ghost-btn" id="page-save-day-group-btn">存为组合</button>' : '') +
      '<span id="cat-filter-slot"></span>' +
      `<button class="ghost-btn" id="page-clear-day-btn">清空当天</button><button class="primary-btn" id="page-add-btn">＋ 新建日程</button>`;
    $('cat-filter-slot').replaceWith(catFilterWrap);
    $('page-add-btn').onclick = () => openEventModal();
    $('page-clear-day-btn').onclick = () => clearDayEvents(state.date);
    if (state.view === 'day') $('page-save-day-group-btn').onclick = () => saveDayAsGroup(state.date);
  } else {
    actions.hidden = true;
    $('schedule-toolbar-actions').innerHTML = '';
  }
  renderCategoryFilter();
  renderMiniCal();
  if (state.view === 'groups') renderGroups();
  else if (state.view === 'sops') renderSops();
  else if (state.view === 'day') renderDay();
  else if (state.view === 'month') renderMonth();
  else if (state.view === 'checkin') renderCheckin();
  else if (state.view === 'todo') renderTodo();
  else renderWeek();
  if (state.view !== 'groups' && state.view !== 'sops' && state.view !== 'month' && state.view !== 'checkin' && state.view !== 'todo') setupDropZone($('content'), () => state.date);
}

function bindEventActions() {
  $('content').querySelectorAll('[data-act]').forEach(btn => {
    btn.onclick = (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.id;
      const date = btn.dataset.date;
      if (btn.dataset.act === 'delete-group') {
        deleteAppliedGroup(btn.dataset.apply, date || btn.dataset.date);
        return;
      }
      const e = data.events.find(x => x.id === id);
      if (!e) return;
      if (btn.dataset.act === 'edit') openEventModal(id, null, date);
      if (btn.dataset.act === 'video') window.api.openVideo(e.video.target, e.video.kind);
      if (btn.dataset.act === 'checkin') doCheckin(id, date);
      if (btn.dataset.act === 'delete') deleteSingleEvent(id, date);
    };
  });
}

// 删除单条日程：重复日程只排除当天，普通日程直接删除
async function deleteSingleEvent(id, date) {
  const e = data.events.find(x => x.id === id);
  if (!e) return;
  if (e.repeat && e.repeat.type && e.repeat.type !== 'none') {
    if (!Array.isArray(e.repeat.excluded)) e.repeat.excluded = [];
    if (!e.repeat.excluded.includes(date)) e.repeat.excluded.push(date);
    await save();
    render();
    toast('已从重复系列中排除这一天');
  } else {
    if (!confirm(`确定删除日程「${e.title}」吗？`)) return;
    data.events = data.events.filter(x => x.id !== id);
    await save();
    render();
    toast('日程已删除');
  }
}

// 删除拖入/右键应用的整个组合：按批次 applyId 精确删除，旧数据按 groupId+日期兜底
async function deleteAppliedGroup(applyId, date, groupId) {
  const targets = data.events.filter(e => applyId
    ? e.applyId === applyId
    : (e.groupId && e.groupId === groupId && (!date || e.date === date)));
  if (!targets.length) { toast('没有找到这个组合的日程'); return; }
  const name = targets[0].groupName || (groupOf(targets[0].groupId) || {}).name || '组合';
  if (!confirm(`确定删除整个组合「${name}」吗？将移除这 ${targets.length} 条日程。`)) return;
  const ids = new Set(targets.map(e => e.id));
  data.events.forEach(e => {
    if (!ids.has(e.id)) return;
    if (e.repeat && e.repeat.type && e.repeat.type !== 'none') {
      if (!Array.isArray(e.repeat.excluded)) e.repeat.excluded = [];
      if (!e.repeat.excluded.includes(date)) e.repeat.excluded.push(date);
    }
  });
  data.events = data.events.filter(e => !(ids.has(e.id) && !(e.repeat && e.repeat.type && e.repeat.type !== 'none')));
  await save();
  render();
  toast(`已删除整个组合「${name}」（${targets.length} 条）`);
}

// 清空指定日期的全部日程：重复日程排除当天，一次性日程删除
async function clearDayEvents(date) {
  const list = expandForDate(date);
  if (!list.length) { toast('这一天没有日程'); return; }
  if (!confirm(`确定清空 ${date} 的全部 ${list.length} 条日程吗？重复日程只会排除当天，不影响其他日期。`)) return;
  const ids = new Set(list.map(e => e.id));
  data.events.forEach(e => {
    if (!ids.has(e.id)) return;
    if (e.repeat && e.repeat.type && e.repeat.type !== 'none') {
      if (!Array.isArray(e.repeat.excluded)) e.repeat.excluded = [];
      if (!e.repeat.excluded.includes(date)) e.repeat.excluded.push(date);
    }
  });
  data.events = data.events.filter(e => !(ids.has(e.id) && !(e.repeat && e.repeat.type && e.repeat.type !== 'none')));
  await save();
  render();
  toast(`已清空 ${date} 的日程`);
}

function syncViewSwitch() {
  const primary = state.primary || primaryOf(state.view);
  $('primary-switch').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.primary === primary));
  $('sub-switch').hidden = primary !== 'schedule';
  // 日期选择与「今天」只在日/周/月视图显示，组合/待办/打卡/SOP 不显示
  $('date-nav').hidden = !DATE_TOOLBAR_VIEWS.includes(state.view);
  $('sub-switch').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.view === state.view));
}

/* ===== 日程弹窗 ===== */
function openEventModal(id, preset, instanceDate, fromTodoId) {
  todoToEventSourceId = fromTodoId || ''; // 每次打开弹窗都重置，避免误删待办
  const source = id ? data.events.find(x => x.id === id) : null;
  const virtual = !!(source && instanceDate && source.date !== instanceDate);
  onlyThisMode = false;
  $('repeat-banner').hidden = !virtual;
  $('event-modal-title').textContent = virtual ? '编辑重复日程（本次）' : (source ? '编辑日程' : '新建日程');
  $('event-source-id').value = source ? source.id : '';
  $('event-virtual-date').value = virtual ? instanceDate : '';
  $('event-id').value = source ? source.id : '';
  $('delete-event-btn').hidden = !source;
  $('delete-event-btn').textContent = virtual ? '排除这一天' : '删除';

  const sel = $('event-category');
  sel.innerHTML = data.categories.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const src = source || preset || {};
  $('event-title').value = src.title || '';
  if (src.categoryId) sel.value = src.categoryId;
  else {
    const dc = defaultCategory();
    sel.value = dc ? dc.id : '';
  }
  $('event-date').value = instanceDate || src.date || state.date;
  $('event-start').value = src.startTime || '09:00';
  $('event-end').value = src.endTime || '10:00';
  $('event-note').value = src.note || '';
  $('event-need-checkin').checked = !!src.needCheckin; // 新建默认不加入打卡，编辑时保留原设置

  const r = src.repeat || { type: 'none' };
  $('event-repeat').value = r.type || 'none';
  $('repeat-until').value = r.until || '';
  renderDayPicker('repeat-days', r.days || [1, 3, 5]);
  updateRepeatField();

  const v = src.video || { kind: '', target: '' };
  $('video-kind').value = v.kind || '';
  $('video-target').value = v.target || '';
  updateVideoField();
  const hasMore = (r.type && r.type !== 'none') || !!v.kind || !!src.needCheckin;
  $('event-more-fields').hidden = true;
  $('event-more-toggle').dataset.label = hasMore ? '更多设置（已配置）▾' : '更多设置 ▾';
  $('event-more-toggle').textContent = $('event-more-toggle').dataset.label;
  $('event-modal').hidden = false;
}

function renderDayPicker(containerId, selected) {
  const box = $(containerId);
  box.innerHTML = [1, 2, 3, 4, 5, 6, 0].map(d => `<button type="button" data-day="${d}" class="${selected.includes(d) ? 'on' : ''}">${DAY_NAMES[d]}</button>`).join('');
  box.querySelectorAll('button').forEach(b => {
    b.onclick = () => b.classList.toggle('on');
  });
}
function getDayPicker(containerId) {
  return Array.from($(containerId).querySelectorAll('button.on')).map(b => +b.dataset.day);
}
function updateRepeatField() {
  const type = $('event-repeat').value;
  $('repeat-days-field').hidden = type !== 'custom';
}

function updateVideoField() {
  const kind = $('video-kind').value;
  $('video-target-field').hidden = !kind;
  $('pick-video-btn').hidden = !(kind === 'file' || kind === 'audio');
  $('video-target-label').textContent = kind === 'audio' ? '本地音频路径' : kind === 'file' ? '本地视频路径' : '教程链接';
  $('video-target').placeholder = kind === 'audio' ? '点击右侧按钮选择音频文件' : kind === 'file' ? '点击右侧按钮选择视频文件' : 'https://...';
}
// 打卡项关联媒体字段
function updateCiVideoField() {
  const kind = $('ci-video-kind').value;
  $('ci-video-target-field').hidden = !kind;
  $('pick-ci-video-btn').hidden = !(kind === 'file' || kind === 'audio');
  $('ci-video-target-label').textContent = kind === 'audio' ? '本地音频路径' : kind === 'file' ? '本地视频路径' : '教程链接';
  $('ci-video-target').placeholder = kind === 'audio' ? '点击右侧按钮选择音频文件' : kind === 'file' ? '点击右侧按钮选择视频文件' : 'https://...';
}

function doCheckin(id, date) {
  const e = data.events.find(x => x.id === id);
  if (!e || isCheckedOn(e, date)) return;
  if (e.date === date) {
    e.checkedIn = true; e.checkedAt = new Date().toISOString();
  } else {
    if (!e.checkins) e.checkins = {};
    e.checkins[date] = new Date().toISOString();
  }
  save().then(() => { if (!$('checkin-modal').hidden) renderCheckinModal(); render(); toast(`已打卡：${e.title}`); });
}
function undoCheckin(id, date) {
  const e = data.events.find(x => x.id === id);
  if (!e) return;
  if (e.date === date) { e.checkedIn = false; e.checkedAt = null; }
  else if (e.checkins) delete e.checkins[date];
  save().then(() => { renderCheckinModal(); render(); });
}

/* ===== 独立打卡项操作 ===== */
async function toggleCheckinItem(id, date) {
  const it = (data.checkinItems || []).find(x => x.id === id);
  if (!it) return;
  if (ciType(it) === 'numeric') return; // 数值型用输入记录，不走勾选
  if (!it.checkins) it.checkins = {};
  if (it.checkins[date]) delete it.checkins[date];
  else it.checkins[date] = new Date().toISOString();
  await save();
  render();
  toast(it.checkins[date] ? `已打卡：${it.title}` : `已撤销：${it.title}`);
}
// 数值型记录：写入当天数值；null 或至少型填 0 表示清除
async function setCheckinItemValue(id, date, value) {
  const it = (data.checkinItems || []).find(x => x.id === id);
  if (!it) return;
  if (!it.checkins) it.checkins = {};
  const atLeast = (it.targetType || 'atLeast') === 'atLeast';
  if (value == null || (atLeast && value === 0)) delete it.checkins[date];
  else it.checkins[date] = value;
  await save();
  render();
  const done = ciIsDone(it, date);
  const recorded = it.checkins[date] != null;
  const shown = !recorded ? '已清除' : (done ? '已达标' : '已记录');
  toast(`${it.title}：${shown}${recorded ? ` ${it.checkins[date]}${it.unit || ''}` : ''}`);
}
function openCheckinItemModal(id) {
  const it = id ? (data.checkinItems || []).find(x => x.id === id) : null;
  $('ci-id').value = it ? it.id : '';
  $('ci-modal-title').textContent = it ? '编辑打卡项' : '添加打卡项';
  $('delete-ci-btn').hidden = !it;
  $('ci-title').value = it ? it.title : '';
  $('ci-date').value = it ? it.date : state.date;
  const type = ciType(it);
  $('ci-type').value = type;
  $('ci-unit').value = it ? (it.unit || '') : '';
  $('ci-target').value = it && it.target != null ? it.target : '';
  $('ci-target-type').value = it ? (it.targetType || 'atLeast') : 'atLeast';
  $('ci-step').value = it ? (it.step || 1) : 1;
  updateCiTypeField();
  const r = it && it.repeat ? it.repeat : { type: 'daily' };
  $('ci-repeat').value = r.type || 'daily';
  $('ci-until').value = r.until || '';
  renderDayPicker('ci-days', r.days || [1, 2, 3, 4, 5, 6, 0]);
  updateCiRepeatField();
  const v = it && it.video ? it.video : { kind: '', target: '' };
  $('ci-video-kind').value = v.kind || '';
  $('ci-video-target').value = v.target || '';
  updateCiVideoField();
  $('ci-modal').hidden = false;
  setTimeout(() => $('ci-title').focus(), 0);
}
function updateCiTypeField() {
  const numeric = $('ci-type').value === 'numeric';
  $('ci-numeric-fields').hidden = !numeric;
  $('ci-numeric-hint').hidden = numeric;
}
function updateCiRepeatField() {
  $('ci-days-field').hidden = $('ci-repeat').value !== 'custom';
}
function saveCheckinItem() {
  const title = $('ci-title').value.trim();
  const date = $('ci-date').value;
  if (!title || !date) { toast('请填写名称和日期'); return; }
  const type = $('ci-type').value;
  const repeatCfg = {
    type: $('ci-repeat').value,
    until: $('ci-until').value || '',
    days: getDayPicker('ci-days'),
    excluded: []
  };
  const numericCfg = type === 'numeric' ? {
    unit: $('ci-unit').value.trim(),
    target: Number($('ci-target').value),
    targetType: $('ci-target-type').value,
    step: Math.max(1, Number($('ci-step').value) || 1)
  } : {};
  const video = { kind: $('ci-video-kind').value, target: $('ci-video-target').value.trim() };
  const id = $('ci-id').value;
  if (id) {
    const it = (data.checkinItems || []).find(x => x.id === id);
    if (it) {
      const typeChanged = ciType(it) !== type;
      if (it.date !== date || typeChanged) it.checkins = {};
      Object.assign(it, { title, date, repeat: repeatCfg, type, video }, numericCfg);
      if (type !== 'numeric') { delete it.unit; delete it.target; delete it.targetType; delete it.step; }
    }
  } else {
    data.checkinItems.push(Object.assign({ id: uid('ci'), title, date, repeat: repeatCfg, type, checkins: {}, video }, numericCfg));
  }
  save().then(() => {
    $('ci-modal').hidden = true;
    state.date = date;
    render();
    toast(id ? '打卡项已更新' : '打卡项已添加');
  });
}
function deleteCheckinItem(id) {
  const it = (data.checkinItems || []).find(x => x.id === id);
  if (!it) return;
  if (!confirm(`确定删除打卡项「${it.title}」吗？打卡记录也会一并删除。`)) return;
  data.checkinItems = data.checkinItems.filter(x => x.id !== id);
  save().then(() => { render(); toast('打卡项已删除'); });
}

function streakCount() {
  const dates = new Set();
  data.events.forEach(e => {
    if (e.needCheckin === false) return;
    if (e.checkedIn) dates.add(e.date);
    if (e.checkins) Object.keys(e.checkins).forEach(d => dates.add(d));
  });
  (data.checkinItems || []).forEach(it => {
    if (!it.checkins) return;
    if (ciType(it) === 'numeric') {
      Object.keys(it.checkins).forEach(d => { if (ciTargetMet(it, ciValueOn(it, d))) dates.add(d); });
    } else {
      Object.keys(it.checkins).forEach(d => dates.add(d));
    }
  });
  let streak = 0;
  let cursor = todayStr();
  if (!dates.has(cursor)) cursor = addDays(cursor, -1);
  while (dates.has(cursor)) { streak++; cursor = addDays(cursor, -1); }
  return streak;
}

/* ===== 习惯总结（参考 uhabits 的单个习惯详情；概览已整合进详情弹窗） ===== */
// 把日程或打卡项归一化为统一 habit 视图，便于共用统计
function asHabit(kind, id, instanceDate) {
  if (kind === 'event') {
    const e = (data.events || []).find(x => x.id === id);
    if (!e) return null;
    return {
      kind: 'event', id: e.id, raw: e, title: e.title, date: e.date, repeat: e.repeat,
      numeric: false, unit: '', target: '', targetType: 'atLeast',
      occurs: d => eventOccursOn(e, d),
      done: d => isCheckedOn(e, d),
      value: d => null,
      setDone: (d, v) => setEventCheckin(e, d, v)
    };
  }
  const it = (data.checkinItems || []).find(x => x.id === id);
  if (!it) return null;
  return {
    kind: 'ci', id: it.id, raw: it, title: it.title, date: it.date, repeat: it.repeat,
    numeric: ciType(it) === 'numeric', unit: it.unit || '', target: it.target, targetType: it.targetType || 'atLeast',
    occurs: d => checkinItemOccursOn(it, d),
    done: d => ciIsDone(it, d),
    value: d => ciValueOn(it, d),
    setDone: (d, v) => ciToggleAt(it, d, v)
  };
}

function setEventCheckin(e, date, val) {
  if (val) {
    if (e.date === date) { e.checkedIn = true; e.checkedAt = new Date().toISOString(); }
    else { if (!e.checkins) e.checkins = {}; e.checkins[date] = new Date().toISOString(); }
  } else {
    if (e.date === date) { e.checkedIn = false; e.checkedAt = null; }
    else if (e.checkins) delete e.checkins[date];
  }
}
function ciToggleAt(it, date, val) {
  if (ciType(it) === 'numeric') return; // 数值型用下拉框记录
  if (!it.checkins) it.checkins = {};
  if (val) it.checkins[date] = new Date().toISOString();
  else delete it.checkins[date];
}

// 单个习惯从起始日至今的统计（受重复规则与截止日期约束）
function habitStats(h) {
  const today = todayStr();
  let d = h.date || today;
  let guard = 0, due = 0, done = 0, best = 0, run = 0;
  const values = [];
  while (d <= today && guard++ < 3660) {
    if (h.occurs(d)) {
      due++;
      if (h.done(d)) { done++; run++; best = Math.max(best, run); }
      else run = 0;
      const v = h.value(d);
      if (v != null) values.push(v);
    }
    d = addDays(d, 1);
  }
  let cursor = today, cur = 0, g2 = 0;
  if (!h.done(cursor)) cursor = addDays(cursor, -1);
  while (g2++ < 3660 && h.occurs(cursor) && h.done(cursor)) {
    cur++; cursor = addDays(cursor, -1);
  }
  return {
    due, done, best, streak: cur,
    rate: due ? Math.round(done / due * 100) : 0,
    numeric: h.numeric,
    last: values.length ? values[values.length - 1] : null,
    avg: values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length * 10) / 10 : null,
    target: h.target, unit: h.unit, targetType: h.targetType
  };
}

// 最近 n 天的小格子（用于详情概览）
function habitMiniHtml(h, n) {
  const today = todayStr();
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const due = h.occurs(d);
    const done = h.done(d);
    out.push(`<i class="${!due ? 'mc-void' : done ? 'mc-done' : 'mc-miss'}" title="${d}"></i>`);
  }
  return out.join('');
}

// 历史网格：列=周、行=星期（与 uhabits 一致）；从起始日到今天全部可滚动查看，过去日期可点补打卡
function habitHistoryHtml(h) {
  const today = todayStr();
  const end = addDays(today, 6 - parseDate(today).getDay());
  const floor = addDays(today, -730); // 最多回溯两年，避免无效数据生成过多格子
  const startRaw = h.date && h.date <= today ? h.date : addDays(today, -83);
  const start = startRaw < floor ? floor : startRaw;
  const total = Math.round((parseDate(end) - parseDate(start)) / 86400000) + 1;
  const cells = [];
  for (let i = total - 1; i >= 0; i--) {
    const d = addDays(end, -i);
    const future = d > today;
    const due = h.occurs(d);
    const done = h.done(d);
    const v = h.value(d);
    let cls = 'habit-cell', style = '';
    if (future) cls += ' future';
    else if (!due || d < start) cls += ' void';
    else if (done) {
      cls += ' done';
      if (h.numeric) {
        const target = Number(h.target);
        const ratio = isFinite(target) && target > 0
          ? Math.max(.35, Math.min(1, Number(v || 0) / target)) : 1;
        style = ` style="opacity:${ratio.toFixed(2)}"`;
      }
    } else cls += ' miss';
    const tip = `${d}${v != null ? ' · ' + v + h.unit : ''}${done ? ' · 已完成' : due ? ' · 未完成' : ' · 非计划日'}`;
    const clickable = due && !future && d >= start ? ` data-hday="${d}"` : '';
    cells.push(`<div class="${cls}${clickable ? ' clickable' : ''}" title="${esc(tip)}"${style}${clickable}></div>`);
  }
  return `<div class="habit-history-wrap">
    <div class="habit-history-labels">${DAY_NAMES.map(d => `<span>${d.slice(1)}</span>`).join('')}</div>
    <div class="habit-history-scroll" id="habit-history-scroll">
      <div class="habit-history-grid" data-hkind="${h.kind}" data-hid="${h.id}">${cells.join('')}</div>
    </div>
  </div>
  <div class="habit-history-foot"><span>${start} 起</span><span>今天</span></div>
  <div class="habit-history-tip">滚轮或拖滚动条查看更早记录 · 点过去日期可补打卡${h.numeric ? '（加减或输入数值）' : ''}</div>`;
}

// 数值型在历史格子上用加减控件补打卡
function showHistoryValuePop(cell, h, d) {
  document.querySelectorAll('.hist-value-pop').forEach(x => x.remove());
  const rect = cell.getBoundingClientRect();
  const cur = ciValueOn(h.raw, d);
  const step = Math.max(1, Number(h.raw.step) || 1);
  const pop = document.createElement('div');
  pop.className = 'hist-value-pop hist-value-stepper';
  pop.innerHTML = `<button class="step-btn" data-hstep="-1" title="减一">−</button>
    <input type="number" class="cci-val" value="${cur == null ? '' : cur}" step="${step}" placeholder="0" aria-label="数值">
    <span class="cci-unit">${esc(h.unit || '')}</span>
    <button class="step-btn" data-hstep="1" title="加一">＋</button>`;
  pop.style.left = Math.min(window.innerWidth - 180, Math.max(4, rect.left)) + 'px';
  pop.style.top = (rect.bottom + 4) + 'px';
  $('habit-detail-body').appendChild(pop);
  const input = pop.querySelector('input');
  input.focus();
  const close = () => { pop.remove(); document.removeEventListener('mousedown', outside); };
  const outside = (e) => { if (!pop.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', outside), 0);
  const commit = (val) => {
    if (!h.raw.checkins) h.raw.checkins = {};
    if (val == null || val === '') delete h.raw.checkins[d];
    else h.raw.checkins[d] = Number(val);
    close();
    save().then(() => {
      openHabitDetail(h.id, h.kind, d);
      render();
      toast(val == null || val === '' ? `已清除 ${d} 的记录` : `已补打卡 ${d}：${val}${h.unit}`);
    });
  };
  pop.querySelectorAll('[data-hstep]').forEach(b => {
    b.onclick = () => {
      const base = input.value.trim() === '' ? 0 : Number(input.value);
      commit(Math.max(0, base + Number(b.dataset.hstep) * step));
    };
  });
  input.onchange = () => commit(input.value.trim() === '' ? null : Number(input.value));
}

// 单个习惯总结弹窗（概览 + 历史已整合于此，不再单独列区）
function openHabitDetail(id, kind, instanceDate) {
  const h = asHabit(kind || 'ci', id, instanceDate);
  if (!h) return;
  const s = habitStats(h);
  const rp = repeatLabel(h.repeat);
  const start = h.date || '';
  $('habit-detail-title').textContent = h.title;
  const numericCards = s.numeric ? `
    <div class="hs-card"><b>${s.last == null ? '—' : s.last}${s.unit}</b><span>最近记录</span></div>
    <div class="hs-card"><b>${s.avg == null ? '—' : s.avg}${s.unit}</b><span>平均值</span></div>
    <div class="hs-card"><b>${s.targetType === 'atMost' ? '≤' : '≥'}${esc(s.target)}${s.unit}</b><span>目标</span></div>` : '';
  $('habit-detail-body').innerHTML = `
    <div class="habit-detail-meta">${s.numeric ? '数值型' : '是否完成型'} · ${rp ? '↻ ' + esc(rp) : '仅这一天'}${start ? ' · 起始 ' + esc(start) : ''}${h.raw.until ? ' · 截止 ' + esc(h.raw.until) : ''}</div>
    <div class="habit-stats">
      <div class="hs-card"><b>${s.streak}</b><span>当前连续</span></div>
      <div class="hs-card"><b>${s.best}</b><span>最长连续</span></div>
      <div class="hs-card"><b>${s.rate}%</b><span>完成率</span></div>
      <div class="hs-card"><b>${s.done}/${s.due}</b><span>完成 / 应打卡</span></div>
      ${numericCards}
    </div>
    <div class="hc-mini habit-overview-mini">${habitMiniHtml(h, 14)}</div>
    <div class="habit-detail-sec">历史记录（可滚动）</div>
    ${habitHistoryHtml(h)}
    <div class="habit-legend">
      <span><i class="habit-cell done"></i> 完成</span>
      <span><i class="habit-cell miss"></i> 未完成</span>
      <span><i class="habit-cell void"></i> 非计划日</span>
    </div>`;
  $('habit-detail-modal').hidden = false; // 先显示再量宽度，否则 hidden 时 scrollWidth 为 0
  // 历史网格默认定位到最近日期，滚轮可横向查看更早记录
  const scrollBox = $('habit-detail-body').querySelector('.habit-history-scroll');
  if (scrollBox) {
    scrollBox.scrollLeft = scrollBox.scrollWidth;
    scrollBox.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        scrollBox.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
  }
  // 历史格子可点击补打卡：完成型直接切换，数值型弹出数值选择
  const grid = $('habit-detail-body').querySelector('.habit-history-grid');
  if (grid) {
    grid.querySelectorAll('[data-hday]').forEach(cell => {
      cell.onclick = () => {
        const d = cell.dataset.hday;
        if (h.numeric) { showHistoryValuePop(cell, h, d); return; }
        const next = !h.done(d);
        h.setDone(d, next);
        save().then(() => {
          openHabitDetail(id, h.kind, instanceDate);
          render();
          toast(next ? `已补打卡 ${d}` : `已撤销 ${d}`);
        });
      };
    });
  }
}

function renderCheckinModal() {
  const today = todayStr();
  const list = expandForDate(today).filter(e => e.needCheckin).sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
  const done = list.filter(e => e.checkedIn).length;
  $('checkin-body').innerHTML = `
    <div class="streak"><b>${streakCount()}</b>连续打卡天数</div>
    <div style="font-size:12px;color:#7b8499;margin-bottom:10px">今日进度 ${done}/${list.length}</div>
    <div class="checkin-list">${list.length ? list.map(e => {
      const c = catOf(e.categoryId);
      return `<div class="checkin-item ${e.checkedIn ? 'done' : ''}">
        <div class="info"><b>${esc(e.title)}</b><small style="color:${esc(c.color)}">${esc(c.name)} · ${esc(e.startTime)}${e._virtual ? ' · 重复' : ''}</small></div>
        <button class="action-btn ${e.checkedIn ? '' : 'checkin'}" data-cid="${e.id}" data-date="${e._date}">${e.checkedIn ? '撤销' : '打卡'}</button>
      </div>`;
    }).join('') : '<div style="text-align:center;color:#7b8499;padding:20px">今天还没有日程</div>'}</div>`;
  $('checkin-body').querySelectorAll('[data-cid]').forEach(btn => {
    btn.onclick = () => {
      const e = data.events.find(x => x.id === btn.dataset.cid);
      if (e.checkedIn || isCheckedOn(e, btn.dataset.date)) undoCheckin(e.id, btn.dataset.date);
      else doCheckin(e.id, btn.dataset.date);
    };
  });
}

function openCategoryModal(id) {
  const c = id ? data.categories.find(x => x.id === id) : null;
  $('category-id').value = c ? c.id : '';
  $('category-modal-title').textContent = c ? '编辑分类' : '添加分类';
  $('category-name').value = c ? c.name : '';
  const chosen = c ? c.color : COLORS[data.categories.length % COLORS.length];
  $('color-picker').innerHTML = COLORS.map(col => `<button type="button" class="color-option ${col === chosen ? 'selected' : ''}" style="background:${col}" data-color="${col}"></button>`).join('');
  $('color-picker').querySelectorAll('[data-color]').forEach(b => {
    b.onclick = () => {
      $('color-picker').querySelectorAll('.color-option').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
    };
  });
  $('category-modal').hidden = false;
}

// 分类管理：列出全部分类，支持编辑 / 删除（内置分类不可删）
function openCategoryManager() {
  const box = $('cat-manage-list');
  if (!box) return;
  const renderList = () => {
    if (!data.categories.length) { box.innerHTML = '<div class="cat-manage-empty">还没有分类</div>'; return; }
    box.innerHTML = data.categories.map(c => {
      const used = data.events.filter(e => e.categoryId === c.id).length;
      return `<div class="cat-manage-row">
        <span class="nav-dot" style="background:${esc(c.color)}"></span>
        <span class="cm-name">${esc(c.name)}</span>
        <small>${used} 项日程</small>
        <button class="mini-btn" data-cm-edit="${c.id}">编辑</button>
        <button class="mini-btn cm-del" data-cm-del="${c.id}" ${c.builtin ? 'disabled title="内置分类不可删除"' : ''}>×</button>
      </div>`;
    }).join('');
    box.querySelectorAll('[data-cm-edit]').forEach(b => {
      b.onclick = () => { $('cat-manage-modal').hidden = true; openCategoryModal(b.dataset.cmEdit); };
    });
    box.querySelectorAll('[data-cm-del]').forEach(b => {
      b.onclick = () => deleteCategory(b.dataset.cmDel, renderList);
    });
  };
  renderList();
  $('cat-manage-modal').hidden = false;
}
async function deleteCategory(id, after) {
  const c = data.categories.find(x => x.id === id);
  if (!c || c.builtin) return;
  const used = data.events.filter(e => e.categoryId === id).length;
  if (!confirm(`确定删除分类「${c.name}」吗？${used ? `\n该分类下有 ${used} 条日程，将改为「未分类」。` : ''}`)) return;
  data.categories = data.categories.filter(x => x.id !== id);
  data.events.forEach(e => { if (e.categoryId === id) e.categoryId = ''; });
  if (state.category === id) state.category = 'all';
  await save();
  toast('分类已删除');
  render();
  if (after) after();
}

/* ===== 组合弹窗 ===== */
function openGroupModal(id, presetItems) {
  const g = id ? groupOf(id) : null;
  $('group-id').value = g ? g.id : '';
  $('group-modal-title').textContent = g ? '编辑日程组合' : '新建日程组合';
  $('group-name').value = g ? g.name : '';
  $('delete-group-btn').hidden = !g;
  groupMode = (g && g.mode) || 'fixed';
  $('group-mode').value = groupMode;
  updateGroupModeUI();
  const items = g ? g.items : (presetItems || []);
  renderGroupItems(items.length ? items : [emptyGroupItem()]);
  $('group-modal').hidden = false;
}
function updateGroupModeUI() {
  groupMode = $('group-mode').value;
  const flow = groupMode === 'flow';
  $('flow-tip').hidden = !flow;
  $('group-items-title').textContent = flow ? '包含日程（按顺序 + 每项耗时）' : '包含日程（固定时间点）';
  $('group-item-head').innerHTML = flow
    ? '<span>顺序</span><span>日程名称</span><span>耗时(分钟)</span><span>分类</span><span>并行</span><span>媒体</span><span></span>'
    : '<span>开始</span><span>日程名称</span><span>结束</span><span>分类</span><span>并行</span><span>媒体</span><span></span>';
}
function emptyGroupItem() {
  return {
    title: '', categoryId: (defaultCategory() ? defaultCategory().id : ''),
    startTime: '', endTime: '', order: 1, duration: 30,
    note: '', video: { kind: '', target: '' }, parallel: false
  };
}
function mediaLabel(kind) {
  return ({ url: '链接', file: '视频', audio: '音频' })[kind] || '媒体';
}
function renderGroupItems(items) {
  const flow = groupMode === 'flow';
  let sorted = (items || []).slice();
  if (flow) sorted.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  // 固定时间点模式：未填时间的行统一排在最后，新增项始终位于最后一项下方
  else sorted.sort((a, b) => {
    const ae = !a.startTime, be = !b.startTime;
    if (ae !== be) return ae ? 1 : -1;
    return toMin(a.startTime) - toMin(b.startTime);
  });
  $('group-items').innerHTML = sorted.map((it, i) => {
    const v = it.video || { kind: '', target: '' };
    const has = !!(v.target && v.kind);
    const timeCols = flow
      ? `<input type="number" class="gi-order" min="1" max="99" value="${Number(it.order) || i + 1}" title="发生顺序">`
        + `<input type="text" class="gi-title" maxlength="60" placeholder="日程标题（可留空）" value="${esc(it.title)}">`
        + `<input type="number" class="gi-duration" min="5" max="480" step="5" value="${Number(it.duration) || 30}" title="耗时（分钟）">`
      : `<input type="time" class="gi-start" value="${esc(it.startTime)}">`
        + `<input type="text" class="gi-title" maxlength="60" placeholder="日程标题（可留空）" value="${esc(it.title)}">`
        + `<input type="time" class="gi-end" value="${esc(it.endTime)}">`;
    return `<div class="group-item-row" data-i="${i}">
      ${timeCols}
      <select class="gi-cat">${data.categories.map(c => `<option value="${c.id}" ${c.id === it.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new__">＋ 新建分类</option></select>
      <input type="checkbox" class="gi-parallel" title="可与其他日程同时进行" ${it.parallel ? 'checked' : ''}>
      <button type="button" class="gi-media-btn ${has ? 'has-media' : ''}" title="关联视频 / 音频 / 链接">${has ? '▶ ' + esc(mediaLabel(v.kind)) : '＋媒体'}</button>
      <input type="hidden" class="gi-video-kind" value="${esc(v.kind)}">
      <input type="hidden" class="gi-video-target" value="${esc(v.target)}">
      <button type="button" class="del-item" title="删除">×</button>
    </div>`;
  }).join('');
  $('group-items').querySelectorAll('.del-item').forEach(b => {
    b.onclick = () => { b.closest('.group-item-row').remove(); };
  });
  $('group-items').querySelectorAll('.gi-media-btn').forEach(b => {
    b.onclick = () => {
      const rows = Array.from($('group-items').querySelectorAll('.group-item-row'));
      openMediaModal(rows.indexOf(b.closest('.group-item-row')));
    };
  });
  $('group-items').querySelectorAll('.gi-cat').forEach(sel => {
    sel.onfocus = () => { sel.dataset.prev = sel.value; };
  });
}
function readGroupItems() {
  const flow = groupMode === 'flow';
  return Array.from($('group-items').querySelectorAll('.group-item-row')).map((row, i) => {
    const base = {
      title: row.querySelector('.gi-title').value.trim(),
      categoryId: row.querySelector('.gi-cat').value,
      note: '',
      video: {
        kind: row.querySelector('.gi-video-kind').value,
        target: row.querySelector('.gi-video-target').value.trim()
      },
      parallel: !!row.querySelector('.gi-parallel').checked
    };
    if (flow) {
      base.order = Number(row.querySelector('.gi-order').value) || i + 1;
      base.duration = Math.max(5, Number(row.querySelector('.gi-duration').value) || 30);
      base.startTime = ''; base.endTime = '';
    } else {
      base.startTime = row.querySelector('.gi-start').value;
      base.endTime = row.querySelector('.gi-end').value;
      base.order = i + 1;
      base.duration = Math.max(5, toMin(base.endTime) - toMin(base.startTime));
    }
    return base;
  });
}
function createGroupFromDay() {
  const list = expandForDate(state.date).sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
  if (!list.length) { toast('当天没有日程可创建组合'); return; }
  openGroupModal(null, list.map(e => ({
    title: e.title, categoryId: e.categoryId, startTime: e.startTime, endTime: e.endTime,
    note: e.note || '', video: e.video || { kind: '', target: '' }, parallel: !!e.parallel
  })));
}

// 一键把某一天的全部日程保存为固定时间组合，方便之后复用
async function saveDayAsGroup(date) {
  const list = expandForDate(date).sort((a, b) => toMin(a.startTime) - toMin(b.startTime));
  if (!list.length) { toast('这一天没有日程可保存为组合'); return; }
  const baseName = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日 日程`;
  let name = baseName, n = 2;
  while ((data.groups || []).some(g => g.name === name)) name = `${baseName} ${n++}`;
  const items = list.map(e => ({
    title: e.title, categoryId: e.categoryId, startTime: e.startTime, endTime: e.endTime,
    note: e.note || '', video: e.video ? { kind: e.video.kind || '', target: e.video.target || '' } : { kind: '', target: '' },
    parallel: !!e.parallel, order: 1,
    duration: Math.max(5, toMin(e.endTime) - toMin(e.startTime))
  }));
  if (!data.groups) data.groups = [];
  data.groups.push({ id: uid('g'), name, items, mode: 'fixed' });
  await save();
  render();
  toast(`已把 ${date.slice(5)} 的 ${items.length} 条日程存为组合「${name}」`);
}

function openNewCatModal(rowIndex, prevId) {
  newCatRowIndex = rowIndex;
  newCatPrevId = prevId || ((defaultCategory() ? defaultCategory().id : ''));
  $('newcat-name').value = '';
  const chosen = COLORS[data.categories.length % COLORS.length];
  $('newcat-colors').innerHTML = COLORS.map(col => `<button type="button" class="color-option ${col === chosen ? 'selected' : ''}" style="background:${col}" data-color="${col}"></button>`).join('');
  $('newcat-colors').querySelectorAll('[data-color]').forEach(b => {
    b.onclick = () => {
      $('newcat-colors').querySelectorAll('.color-option').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
    };
  });
  $('newcat-modal').hidden = false;
  setTimeout(() => $('newcat-name').focus(), 0);
}
async function saveNewCat() {
  const name = $('newcat-name').value.trim();
  if (!name) { toast('请输入分类名称'); return; }
  const color = $('newcat-colors').querySelector('.selected')?.dataset.color || COLORS[0];
  const c = { id: uid('c'), name, color, builtin: false };
  data.categories.push(c);
  await save();
  const items = readGroupItems();
  if (newCatRowIndex >= 0) items[newCatRowIndex].categoryId = c.id;
  renderGroupItems(items);
  renderCategoryFilter();
  $('newcat-modal').hidden = true;
  toast('已新建分类：' + name);
}
function cancelNewCat() {
  if (newCatRowIndex < 0) return;
  const items = readGroupItems();
  items[newCatRowIndex].categoryId = newCatPrevId;
  renderGroupItems(items);
  newCatRowIndex = -1;
}

function openMediaModal(rowIndex) {
  mediaRowIndex = rowIndex;
  const row = $('group-items').querySelectorAll('.group-item-row')[rowIndex];
  if (!row) return;
  $('media-kind').value = row.querySelector('.gi-video-kind').value || '';
  $('media-target').value = row.querySelector('.gi-video-target').value || '';
  updateMediaField();
  $('media-modal').hidden = false;
}
function updateMediaField() {
  const kind = $('media-kind').value;
  $('media-target-field').hidden = !kind;
  $('pick-media-btn').hidden = !(kind === 'file' || kind === 'audio');
  $('media-target-label').textContent = kind === 'url' ? '链接地址' : kind === 'audio' ? '本地音频路径' : '本地视频路径';
  $('media-target').placeholder = kind === 'url' ? 'https://...' : kind === 'audio' ? '点击右侧按钮选择音频文件' : '点击右侧按钮选择视频文件';
}
function saveMedia() {
  const row = $('group-items').querySelectorAll('.group-item-row')[mediaRowIndex];
  if (!row) return;
  const kind = $('media-kind').value;
  const target = $('media-target').value.trim();
  if (kind && !target) { toast('请填写链接或选择文件'); return; }
  row.querySelector('.gi-video-kind').value = kind;
  row.querySelector('.gi-video-target').value = target;
  const btn = row.querySelector('.gi-media-btn');
  btn.textContent = kind ? '▶ ' + mediaLabel(kind) : '＋媒体';
  btn.classList.toggle('has-media', !!(kind && target));
  $('media-modal').hidden = true;
}

// 计算组合应用到某天时每项的起止时间
// flow 模式：起点必须由拖放落点（startMin）给出；不再有组合内预设的起始时间
function resolveGroupItems(g, startMin) {
  if (g.mode === 'flow') {
    const sorted = g.items.slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
    let cursor = typeof startMin === 'number' ? startMin : 8 * 60; // 无落点时兜底 08:00
    let lastStart = cursor;
    return sorted.map(item => {
      const dur = Math.max(5, Number(item.duration) || 30);
      // 并行项与上一项同时开始，且不推进游标
      const s = item.parallel ? lastStart : cursor;
      const en = s + dur;
      if (!item.parallel) { cursor = en; lastStart = s; }
      return Object.assign({}, item, { startTime: minToStr(s), endTime: minToStr(en) });
    });
  }
  return g.items.map(item => Object.assign({}, item));
}

function applyGroupToDate(groupId, date, silent, startMin) {
  const g = groupOf(groupId);
  if (!g) return 0;
  const items = resolveGroupItems(g, startMin);
  const applyId = uid('ap');
  items.forEach(item => {
    data.events.push(Object.assign({
      id: uid('e'), date: date,
      checkedIn: false, checkedAt: null, needCheckin: false,
      repeat: { type: 'none', excluded: [] },
      groupId: g.id, applyId, groupName: g.name,
      video: item.video || { kind: '', target: '' },
      parallel: !!item.parallel,
      note: item.note || ''
    }, item));
  });
  if (!silent) {
    save().then(() => { render(); toast(`已应用组合「${g.name}」到 ${date}`); });
  }
  return items.length;
}

function openApplyModal(groupId) {
  const g = groupOf(groupId);
  if (!g) return;
  applyGroupId = groupId;
  $('apply-group-name').textContent = `◈ ${g.name}（${g.items.length} 项日程）${g.mode === 'flow' ? ' · 按时长顺序' : ''}`;
  $('apply-time-field').hidden = g.mode !== 'flow';
  $('apply-time').value = '08:00';
  $('apply-start').value = todayStr();
  $('apply-days').value = 30;
  $('apply-pattern').value = 'daily';
  renderDayPicker('apply-days-picker', [1, 2, 3, 4, 5]);
  updateApplyField();
  updateApplySummary();
  $('apply-modal').hidden = false;
}
function updateApplyField() {
  $('apply-days-field').hidden = $('apply-pattern').value !== 'custom';
}
function matchApplyPattern(date, start, pattern, customDays) {
  const day = parseDate(date).getDay();
  if (pattern === 'daily') return true;
  if (pattern === 'weekdays') return day >= 1 && day <= 5;
  if (pattern === 'weekly') return day === parseDate(start).getDay();
  if (pattern === 'monthly') return parseDate(date).getDate() === parseDate(start).getDate();
  if (pattern === 'custom') return customDays.includes(day);
  return false;
}
function updateApplySummary() {
  const start = $('apply-start').value;
  const days = Math.max(1, Math.min(365, Number($('apply-days').value) || 30));
  const pattern = $('apply-pattern').value;
  const custom = getDayPicker('apply-days-picker');
  if (!start) { $('apply-summary').textContent = ''; return; }
  let matched = 0;
  for (let i = 0; i < days; i++) {
    if (matchApplyPattern(addDays(start, i), start, pattern, custom)) matched++;
  }
  const g = groupOf(applyGroupId);
  const per = g ? g.items.length : 0;
  $('apply-summary').innerHTML = `将创建 <b>${matched}</b> 天 × <b>${per}</b> 项 = <b>${matched * per}</b> 条日程<br>如需修改单点日程，可在应用后单独编辑。`;
}
function confirmApply() {
  const start = $('apply-start').value;
  const days = Math.max(1, Math.min(365, Number($('apply-days').value) || 30));
  const pattern = $('apply-pattern').value;
  const custom = getDayPicker('apply-days-picker');
  if (!start) { toast('请选择开始日期'); return; }
  let matched = 0;
  for (let i = 0; i < days; i++) {
    const d = addDays(start, i);
    if (matchApplyPattern(d, start, pattern, custom)) {
      const g = groupOf(applyGroupId);
      const startMin = g && g.mode === 'flow' ? toMin($('apply-time').value || '08:00') : undefined;
      applyGroupToDate(applyGroupId, d, true, startMin);
      matched++;
    }
  }
  save().then(() => {
    $('apply-modal').hidden = true;
    state.date = start;
    render();
    toast(`已批量应用 ${matched} 天`);
  });
}

/* ===== TXT 组合导入 ===== */
function parseGroupText(text) {
  const lines = String(text == null ? '' : text).replace(/\r/g, '').split('\n');
  let name = '';
  const items = [], errors = [], warnings = [], unknownCats = [];

  lines.forEach((raw, idx) => {
    let line = raw.trim();
    if (!line) return;
    if (/^(#|\/\/)/.test(line)) {
      if (!name) name = line.replace(/^[#\/\s]+/, '').trim();
      return;
    }
    const nm = line.match(/^(?:组合名称|组合名|名称|name)\s*[:：=]\s*(.+)$/i);
    if (nm) { name = nm[1].trim(); return; }

    let catName = '';
    let m = line.match(/[\[【（(]\s*([^\]】）)]{1,12})\s*[\]】）)]\s*$/);
    if (m) { catName = m[1].trim(); line = line.slice(0, m.index).trim(); }
    else {
      m = line.match(/[|｜]\s*([^|｜]{1,12})\s*$/);
      if (m) { catName = m[1].trim(); line = line.slice(0, m.index).trim(); }
      else {
        m = line.match(/@([^\s@]{1,12})\s*$/);
        if (m) { catName = m[1].trim(); line = line.slice(0, m.index).trim(); }
      }
    }

    const tm = line.match(/(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:[-~～—–至到]\s*(\d{1,2})\s*[:：]\s*(\d{2}))?/);
    if (!tm || tm.index !== 0) { errors.push(`第 ${idx + 1} 行缺少时间：${raw.trim()}`); return; }
    const startTime = `${pad(Number(tm[1]))}:${tm[2]}`;
    let endTime = tm[3] == null ? '' : `${pad(Number(tm[3]))}:${tm[4]}`;
    if (!endTime) {
      const plus = toMin(startTime) + 30;
      endTime = `${pad(Math.floor(plus / 60) % 24)}:${pad(plus % 60)}`;
      warnings.push(`第 ${idx + 1} 行未写结束时间，按 30 分钟处理`);
    } else if (toMin(endTime) <= toMin(startTime)) {
      warnings.push(`第 ${idx + 1} 行结束时间早于开始时间，已按 30 分钟处理`);
      const plus = toMin(startTime) + 30;
      endTime = `${pad(Math.floor(plus / 60) % 24)}:${pad(plus % 60)}`;
    }

    const title = line.slice(tm.index + tm[0].length).replace(/^[\s\-—–:：、,，|]+/, '').trim();
    if (!title) { errors.push(`第 ${idx + 1} 行缺少日程名称：${raw.trim()}`); return; }

    let categoryId = '';
    if (catName) {
      const found = data.categories.find(c => c.name === catName)
        || data.categories.find(c => c.name.includes(catName) || catName.includes(c.name));
      if (found) categoryId = found.id;
      else if (!unknownCats.includes(catName)) unknownCats.push(catName);
    } else {
      categoryId = (defaultCategory() ? defaultCategory().id : '');
    }
    items.push({ title, categoryId, catName, startTime, endTime, note: '' });
  });

  return { name, items, errors, warnings, unknownCats };
}

function updateImportPreview() {
  const parsed = parseGroupText($('import-text').value);
  importParsed = parsed;
  const effectiveName = $('import-name').value.trim() || parsed.name;
  const parts = [];
  if (effectiveName) parts.push(`<div class="pv-ok">组合名称：${esc(effectiveName)}</div>`);
  parts.push(`<div>成功解析 <b>${parsed.items.length}</b> 项日程</div>`);
  parsed.items.forEach(it => {
    const cat = catOf(it.categoryId);
    parts.push(`<div class="pv-row"><b>${esc(it.startTime)}-${esc(it.endTime)}</b><span>${esc(it.title)}</span><span style="color:${esc(cat.color)}">${esc(it.catName || cat.name)}</span></div>`);
  });
  parsed.unknownCats.forEach(c => parts.push(`<div class="pv-warn">· 分类「${esc(c)}」不存在，导入时会自动新建</div>`));
  parsed.warnings.forEach(w => parts.push(`<div class="pv-warn">· ${esc(w)}</div>`));
  parsed.errors.forEach(e => parts.push(`<div class="pv-err">· ${esc(e)}</div>`));
  if (!parsed.items.length && !parsed.errors.length) {
    parts.push('<div style="color:#a3aab9">在上方粘贴内容或选择 TXT 文件，这里会实时显示解析结果。</div>');
  }
  $('import-preview').innerHTML = parts.join('');
}

function openImportModal() {
  $('import-text').value = '';
  $('import-name').value = '';
  $('import-file-name').textContent = '';
  updateImportPreview();
  $('import-modal').hidden = false;
}

async function confirmImport() {
  if (!importParsed || !importParsed.items.length) { toast('没有可导入的日程，请检查 TXT 内容'); return; }
  const name = $('import-name').value.trim() || importParsed.name || '导入的组合';
  const items = importParsed.items.map(it => {
    let cid = it.categoryId;
    if (it.catName && !data.categories.some(c => c.id === cid)) {
      let c = data.categories.find(x => x.name === it.catName);
      if (!c) {
        c = { id: uid('c'), name: it.catName, color: COLORS[data.categories.length % COLORS.length], builtin: false };
        data.categories.push(c);
      }
      cid = c.id;
    }
    if (!cid) cid = (defaultCategory() ? defaultCategory().id : '');
    return { title: it.title, categoryId: cid, startTime: it.startTime, endTime: it.endTime, note: '' };
  });
  data.groups.push({ id: uid('g'), name, items });
  await save();
  $('import-modal').hidden = true;
  setView('groups');
  render();
  toast(`已导入组合「${name}」，共 ${items.length} 项`);
}

/* ===== 底部快速录入：一行一条，字段用 | 分隔，首字段为类型 ===== */
// 解析日期：支持 今天/明天/后天、YYYY-MM-DD、M-D 或 M/D（补当前年）；失败返回 null
function qiParseDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s === '今天') return todayStr();
  if (s === '明天') return addDays(todayStr(), 1);
  if (s === '后天') return addDays(todayStr(), 2);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
  m = /^(\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (m) return `${new Date().getFullYear()}-${pad(+m[1])}-${pad(+m[2])}`;
  return null;
}
// 解析时段：形如 07:00-07:30（也接受 ~ 或 —）；返回 {startTime,endTime} 或 null
function qiParseRange(raw) {
  const m = /^(\d{1,2}:\d{2})\s*[-~—至]\s*(\d{1,2}:\d{2})$/.exec(String(raw || '').trim());
  if (!m) return null;
  const startTime = m[1].replace(/^(\d):/, '0$1');
  const endTime = m[2].replace(/^(\d):/, '0$1');
  if (toMin(endTime) <= toMin(startTime)) return null;
  return { startTime, endTime };
}
// 解析分类名：存在则复用，不存在则自动新建，返回 categoryId
function qiResolveCategory(name) {
  const n = String(name || '').trim();
  if (!n) return (defaultCategory() ? defaultCategory().id : '');
  let c = data.categories.find(x => x.name === n);
  if (!c) {
    c = { id: uid('c'), name: n, color: COLORS[data.categories.length % COLORS.length], builtin: false };
    data.categories.push(c);
  }
  return c.id;
}
// 解析单行 -> { ok, type, payload } 或 { ok:false, error }
function parseQuickLine(line) {
  const parts = String(line).split('|').map(s => s.trim());
  const type = parts.shift();
  if (type === '日程' || type === 'event') {
    const [title, dateRaw, rangeRaw, catName] = parts;
    if (!title || !dateRaw || !rangeRaw) return { ok: false, error: '日程缺少标题/日期/时段' };
    const date = qiParseDate(dateRaw);
    const range = qiParseRange(rangeRaw);
    if (!date) return { ok: false, error: `无法识别日期「${dateRaw}」` };
    if (!range) return { ok: false, error: `无法识别时段「${rangeRaw}」` };
    return { ok: true, type: 'event', payload: {
      title, date, ...range, categoryId: qiResolveCategory(catName), needCheckin: false
    }};
  }
  if (type === '待办' || type === 'todo') {
    const title = parts.shift();
    if (!title) return { ok: false, error: '待办缺少标题' };
    // 待办不需要分类；为兼容旧格式，第二字段若是日期则按其归到当天，其余字段忽略
    let date = todayStr();
    const maybeDate = parts.length ? qiParseDate(parts[0]) : null;
    if (maybeDate) date = maybeDate;
    return { ok: true, type: 'todo', payload: {
      id: uid('t'), title, date, done: false,
      createdAt: new Date().toISOString(), note: ''
    }};
  }
  if (type === '打卡' || type === 'checkin') {
    const [title, dateRaw, kindRaw, targetRaw, unitRaw] = parts;
    if (!title || !dateRaw) return { ok: false, error: '打卡缺少标题/日期' };
    const date = qiParseDate(dateRaw);
    if (!date) return { ok: false, error: `无法识别日期「${dateRaw}」` };
    const numeric = ['数值', '数字', 'numeric', 'num'].includes((kindRaw || '').toLowerCase());
    const payload = { id: uid('ci'), title, date, type: numeric ? 'numeric' : 'boolean',
      repeat: { type: 'daily', until: '', days: [], excluded: [] }, checkins: {} };
    if (numeric) {
      const t = Number(targetRaw);
      if (!isFinite(t)) return { ok: false, error: '数值型打卡缺少有效目标' };
      payload.target = t; payload.unit = unitRaw || ''; payload.targetType = 'atLeast'; payload.step = 1;
    }
    return { ok: true, type: 'checkin', payload };
  }
  if (type === '组合' || type === 'group') {
    const [name, modeRaw, itemsRaw] = parts;
    if (!name || !itemsRaw) return { ok: false, error: '组合缺少名称或项目' };
    const flow = ['顺序', '按时长', 'flow'].includes((modeRaw || '').toLowerCase());
    const segs = String(itemsRaw).split(/[;；]/).map(s => s.trim()).filter(Boolean);
    if (!segs.length) return { ok: false, error: '组合没有有效项目' };
    const items = segs.map((seg, i) => {
      const base = { title: '', categoryId: (defaultCategory() ? defaultCategory().id : ''), note: '', video: { kind: '', target: '' }, parallel: false };
      if (flow) {
        // 标题:分钟（:+ 后为分钟数），可省略时长默认30
        const mm = /^(.*?)[:：]\s*(\d+)\s*分钟?$/.exec(seg);
        base.title = mm ? mm[1].trim() : seg;
        base.order = i + 1;
        base.duration = mm ? Math.max(5, Number(mm[2])) : 30;
        base.startTime = ''; base.endTime = '';
      } else {
        // 开始-结束 标题
        const rm = /^(\d{1,2}:\d{2})\s*[-~—至]\s*(\d{1,2}:\d{2})\s+(.+)$/.exec(seg);
        if (!rm) return null;
        base.startTime = rm[1].replace(/^(\d):/, '0$1');
        base.endTime = rm[2].replace(/^(\d):/, '0$1');
        base.title = rm[3].trim();
        base.order = i + 1;
        base.duration = Math.max(5, toMin(base.endTime) - toMin(base.startTime));
      }
      return base.title ? base : null;
    }).filter(Boolean);
    if (!items.length) return { ok: false, error: flow ? '顺序组合项目格式应为「标题:分钟」' : '固定组合项目格式应为「07:00-07:30 标题」' };
    return { ok: true, type: 'group', payload: {
      id: uid('g'), name, items, mode: flow ? 'flow' : 'fixed'
    }};
  }
  if (type === 'SOP' || type === 'sop') {
    const [title, kwsRaw, contentRaw] = parts;
    if (!title) return { ok: false, error: 'SOP 缺少名称' };
    const content = String(contentRaw || '').replace(/\\n/g, '\n');
    return { ok: true, type: 'sop', payload: {
      id: uid('sop'), title, keywords: kwsRaw || '', content
    }};
  }
  return { ok: false, error: `未知类型「${type}」` };
}

async function submitQuickInput() {
  const text = $('qi-text').value;
  const lines = String(text).split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  if (!lines.length) { toast('请先输入内容'); return; }
  const okTypes = { event: 0, todo: 0, checkin: 0, group: 0, sop: 0 };
  const errors = [];
  lines.forEach((line, i) => {
    const r = parseQuickLine(line);
    if (!r.ok) { errors.push(`第${i + 1}行：${r.error}`); return; }
    const p = r.payload;
    if (r.type === 'event') {
      data.events.push(Object.assign({}, p, { id: uid('e'), checkedIn: false, checkedAt: null, repeat: { type: 'none', excluded: [] }, checkins: {}, groupId: '', video: { kind: '', target: '' }, note: '' }));
      okTypes.event++;
    } else if (r.type === 'todo') {
      data.todos.push(p); okTypes.todo++;
    } else if (r.type === 'checkin') {
      data.checkinItems.push(p); okTypes.checkin++;
    } else if (r.type === 'group') {
      data.groups.push(p); okTypes.group++;
    } else if (r.type === 'sop') {
      data.sops.push(p); okTypes.sop++;
    }
  });
  const total = okTypes.event + okTypes.todo + okTypes.checkin + okTypes.group + okTypes.sop;
  if (!total) { toast('没有成功录入任何条目，请检查格式'); return; }
  await save();
  $('qi-text').value = '';
  renderCategoryFilter(); renderMiniCal(); render();
  const label = { event: '日程', todo: '待办', checkin: '打卡', group: '组合', sop: 'SOP' };
  const okDesc = Object.keys(okTypes).filter(k => okTypes[k]).map(k => `${label[k]}${okTypes[k]}`).join('、');
  toast(`已录入 ${total} 条（${okDesc}）${errors.length ? `，跳过 ${errors.length} 行` : ''}`);
  if (errors.length) $('qi-hint').textContent = errors.join('；');
  else $('qi-hint').textContent = '类型：日程 / 待办 / 打卡 / 组合 / SOP，字段用 | 分隔';
}

/* ===== 拖拽 ===== */
function bindDragSource(el, groupId) {
  el.draggable = true;
  el.ondragstart = (e) => {
    e.dataTransfer.setData('text/plain', 'group:' + groupId);
    e.dataTransfer.effectAllowed = 'copy';
    el.classList.add('dragging');
    $('drop-hint').hidden = false;
  };
  el.ondragend = () => {
    el.classList.remove('dragging');
    $('drop-hint').hidden = true;
    $('content').classList.remove('drag-over');
  };
}
function setupDropZone(el, getDate, getTime) {
  if (!el) return;
  el.ondragover = (e) => {
    if (!e.dataTransfer.types.includes('text/plain')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    el.classList.add('drag-over');
  };
  el.ondragleave = (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drag-over'); };
  el.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drag-over');
    $('drop-hint').hidden = true;
    const raw = e.dataTransfer.getData('text/plain');
    if (!raw.startsWith('group:')) return;
    const groupId = raw.slice(6);
    const date = getDate();
    const startMin = getTime ? toMin(getTime(e)) : undefined;
    if (state.view === 'groups') setView('day');
    state.date = date;
    applyGroupToDate(groupId, date, false, startMin);
  };
}

function soundLabel(name) {
  if (!name) return '无铃声';
  const m = /^Alarm(\d+)\.wav$/i.exec(name);
  if (m) return `闹铃 ${Number(m[1])}`;
  const r = /^Ring(\d+)\.wav$/i.exec(name);
  if (r) return `铃声 ${Number(r[1])}`;
  const map = {
    'Windows Notify Calendar.wav': '日历提醒',
    'Windows Notify.wav': '系统通知',
    'Windows Ding.wav': '叮咚',
    'Windows Default.wav': '系统默认',
    'Windows Balloon.wav': '气泡提示'
  };
  return map[name] || name.replace(/\.wav$/i, '');
}
async function openSettings() {
  $('set-widget').checked = !!data.settings.widgetEnabled;
  $('set-widget-style').value = data.settings.widgetStyle === 'compact' ? 'compact' : 'standard';
  $('set-checkin-btn').checked = !!data.settings.checkinButtonEnabled;
  $('set-auto-video').checked = !!data.settings.autoOpenVideo;
  $('set-lead').value = data.settings.autoOpenLead || 0;
  const opts = await window.api.getSoundOptions();
  const items = [{ value: '', label: '无铃声' }].concat(
    (opts.builtins || []).map(n => ({ value: n, label: soundLabel(n) }))
  );
  const current = opts.current || '';
  if (current.startsWith('custom:') && !items.some(x => x.value === current)) {
    const fname = current.slice(7).split(/[\\/]/).pop();
    items.push({ value: current, label: `自定义：${fname}` });
  }
  const sel = $('set-start-sound');
  sel.innerHTML = items.map(x => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join('');
  sel.value = current;
  $('settings-modal').hidden = false;
}

function bindStatic() {
  // 底部快速录入
  $('qi-submit-btn').onclick = submitQuickInput;
  $('qi-help-btn').onclick = () => { $('qi-help-modal').hidden = false; };
  $('qi-fold-btn').onclick = () => {
    const box = $('quick-input');
    box.classList.toggle('folded');
    $('qi-fold-btn').textContent = box.classList.contains('folded') ? '▾' : '▴';
  };
  $('qi-head').ondblclick = () => { $('qi-fold-btn').click(); };
  // 右键组合菜单：点击空白处 / 滚动 / Esc 关闭
  document.addEventListener('click', (e) => {
    const m = document.getElementById('group-ctx-menu');
    if (m && !m.hidden && !m.contains(e.target)) hideGroupContextMenu();
  });
  document.addEventListener('contextmenu', (e) => {
    const m = document.getElementById('group-ctx-menu');
    if (m && !m.hidden && !e.target.closest('#dg-body')) hideGroupContextMenu();
  });
  $('content').addEventListener('scroll', hideGroupContextMenu);
  $('today-btn').onclick = () => { state.date = todayStr(); render(); };
  $('date-picker').onchange = (e) => { if (e.target.value) { state.date = e.target.value; render(); } };
  $('primary-switch').querySelectorAll('button').forEach(b => {
    b.onclick = () => {
      const p = b.dataset.primary;
      setView(p === 'schedule' ? lastScheduleView : p);
      render();
    };
  });
  $('sub-switch').querySelectorAll('button').forEach(b => {
    b.onclick = () => { setView(b.dataset.view); render(); };
  });
  $('category-filter').onchange = (e) => {
    const value = e.target.value;
    if (value === '__manage__') {
      e.target.value = state.category || 'all';
      openCategoryManager();
      return;
    }
    state.category = value;
    render();
  };
  $('add-category-btn').onclick = () => openCategoryModal();
  // 侧栏迷你日历：滚轮翻页（上滚上一月，下滚下一月）
  const miniCal = $('mini-cal');
  let mcWheelLock = false;
  miniCal.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (mcWheelLock) return;
    mcWheelLock = true;
    state.date = shiftMonth(state.date, e.deltaY > 0 ? 1 : -1);
    render();
    setTimeout(() => { mcWheelLock = false; }, 220);
  }, { passive: false });
  const cmAdd = $('cm-add-btn');
  if (cmAdd) cmAdd.onclick = () => { $('cat-manage-modal').hidden = true; openCategoryModal(); };
  $('settings-btn').onclick = openSettings;

  document.querySelectorAll('[data-close]').forEach(b => {
    b.onclick = () => { $(b.dataset.close).hidden = true; };
  });
  document.querySelectorAll('.modal-mask').forEach(mask => {
    mask.onclick = (e) => { if (e.target === mask) mask.hidden = true; };
  });

  $('event-more-toggle').onclick = () => {
    const box = $('event-more-fields');
    const open = box.hidden;
    box.hidden = !open;
    $('event-more-toggle').textContent = open ? '收起更多 ▴' : ($('event-more-toggle').dataset.label || '更多设置 ▾');
  };
  $('video-kind').onchange = updateVideoField;
  $('ci-video-kind').onchange = updateCiVideoField;
  $('pick-ci-video-btn').onclick = async () => {
    const p = await window.api.pickVideo();
    if (p) { $('ci-video-target').value = p; toast('已选择文件'); }
  };
  $('media-kind').onchange = updateMediaField;
  $('pick-media-btn').onclick = async () => {
    const p = await window.api.pickMedia();
    if (p) { $('media-target').value = p; toast('已选择文件'); }
  };
  $('save-media-btn').onclick = saveMedia;
  $('group-items').onchange = (e) => {
    if (!e.target.classList.contains('gi-cat') || e.target.value !== '__new__') return;
    const rows = Array.from($('group-items').querySelectorAll('.group-item-row'));
    const idx = rows.indexOf(e.target.closest('.group-item-row'));
    openNewCatModal(idx, e.target.dataset.prev);
  };
  document.querySelectorAll('[data-close="newcat-modal"]').forEach(b => {
    b.addEventListener('click', cancelNewCat);
  });
  $('save-newcat-btn').onclick = saveNewCat;
  $('event-repeat').onchange = updateRepeatField;
  $('ci-repeat').onchange = updateCiRepeatField;
  $('ci-type').onchange = updateCiTypeField;
  $('save-ci-btn').onclick = saveCheckinItem;
  $('save-todo-btn').onclick = saveTodo;
  $('delete-todo-btn').onclick = () => {
    const id = $('todo-id').value;
    if (id) { $('todo-modal').hidden = true; deleteTodo(id); }
  };
  $('save-sop-btn').onclick = saveSop;
  $('delete-sop-btn').onclick = () => {
    const id = $('sop-id').value;
    if (id) { $('sop-modal').hidden = true; deleteSop(id); }
  };
  $('delete-ci-btn').onclick = () => {
    const id = $('ci-id').value;
    if (id) { $('ci-modal').hidden = true; deleteCheckinItem(id); }
  };
  $('pick-video-btn').onclick = async () => {
    const p = await window.api.pickVideo();
    if (p) { $('video-target').value = p; toast('已选择视频文件'); }
  };
  $('only-this-btn').onclick = () => {
    onlyThisMode = true;
    $('repeat-banner').innerHTML = '<b>仅改这一天</b>：保存后会生成一条独立日程，原重复系列中该日期将被排除。';
    toast('已切换为仅修改这一天');
  };

  $('add-group-item-btn').onclick = () => {
    const items = readGroupItems();
    const fresh = emptyGroupItem();
    if (groupMode === 'flow') fresh.order = items.reduce((m, x) => Math.max(m, Number(x.order) || 0), 0) + 1;
    items.push(fresh);
    renderGroupItems(items);
  };
  $('group-mode').onchange = () => {
    const items = readGroupItems();
    updateGroupModeUI();
    renderGroupItems(items);
  };
  $('save-group-btn').onclick = async () => {
    const name = $('group-name').value.trim();
    if (!name) { toast('请输入组合名称'); return; }
    const allRows = readGroupItems();
    const items = allRows.filter(it => it.title);
    if (!items.length) { toast('请至少填写一项日程名称'); return; }
    // flow 模式重新编号，保持顺序连续
    if (groupMode === 'flow') items.forEach((it, i) => { it.order = i + 1; });
    const id = $('group-id').value;
    if (id) {
      const g = groupOf(id);
      if (g) { g.name = name; g.items = items; g.mode = groupMode; delete g.flowStart; }
    } else {
      data.groups.push({ id: uid('g'), name, items, mode: groupMode });
    }
    await save();
    $('group-modal').hidden = true;
    render();
    toast(id ? '组合已更新' : '组合已创建');
  };
  $('delete-group-btn').onclick = async () => {
    const id = $('group-id').value;
    if (!id || !confirm('确定删除这个组合吗？已应用的日程不会被删除。')) return;
    data.groups = data.groups.filter(g => g.id !== id);
    await save();
    $('group-modal').hidden = true;
    render();
    toast('组合已删除');
  };
  $('apply-pattern').onchange = () => { updateApplyField(); updateApplySummary(); };
  $('apply-start').onchange = updateApplySummary;
  $('apply-days').oninput = updateApplySummary;
  $('apply-days-picker').onclick = (e) => { if (e.target.tagName === 'BUTTON') setTimeout(updateApplySummary, 0); };
  $('confirm-apply-btn').onclick = confirmApply;

  $('import-text').oninput = updateImportPreview;
  $('import-name').oninput = updateImportPreview;
  $('pick-txt-btn').onclick = async () => {
    const res = await window.api.pickTxt();
    if (!res) return;
    $('import-text').value = res.text;
    $('import-file-name').textContent = res.name + '.txt';
    if (!$('import-name').value.trim()) $('import-name').value = res.name;
    updateImportPreview();
    toast('已读取 TXT 文件');
  };
  $('confirm-import-btn').onclick = confirmImport;

  $('event-form').onsubmit = async (e) => {
    e.preventDefault();
    const sourceId = $('event-source-id').value;
    const virtualDate = $('event-virtual-date').value;
    const source = sourceId ? data.events.find(x => x.id === sourceId) : null;
    const payload = {
      id: source ? source.id : uid('e'),
      title: $('event-title').value.trim(),
      categoryId: $('event-category').value,
      date: $('event-date').value,
      startTime: $('event-start').value,
      endTime: $('event-end').value,
      note: $('event-note').value.trim(),
      needCheckin: $('event-need-checkin').checked,
      video: { kind: $('video-kind').value, target: $('video-target').value.trim() }
    };
    if (!payload.title || !payload.date || !payload.startTime || !payload.endTime) return;
    if (toMin(payload.endTime) <= toMin(payload.startTime)) { toast('结束时间必须晚于开始时间'); return; }

    const repeatCfg = {
      type: $('event-repeat').value,
      until: $('repeat-until').value || '',
      days: getDayPicker('repeat-days'),
      excluded: source && source.repeat && Array.isArray(source.repeat.excluded) ? source.repeat.excluded.slice() : []
    };

    if (source && virtualDate && onlyThisMode) {
      source.repeat.excluded = source.repeat.excluded.filter(d => d !== virtualDate);
      source.repeat.excluded.push(virtualDate);
      data.events.push(Object.assign({}, payload, {
        id: uid('e'), date: virtualDate, groupId: source.groupId || '',
        checkedIn: false, checkedAt: null, repeat: { type: 'none', excluded: [] }
      }));
    } else if (source) {
      Object.assign(source, payload, { repeat: repeatCfg });
      if (source.date !== payload.date || source.startTime !== payload.startTime) {
        source.checkedIn = false; source.checkedAt = null; source.checkins = {};
      }
    } else {
      data.events.push(Object.assign({}, payload, {
        checkedIn: false, checkedAt: null, repeat: repeatCfg, checkins: {}, groupId: ''
      }));
    }
    // 由待办转入：保存日程后把来源待办勾选完成（保留记录，计入今天完成数）
    const fromTodo = todoToEventSourceId;
    if (fromTodo) {
      const t = (data.todos || []).find(x => x.id === fromTodo);
      if (t) { t.done = true; t.date = todayStr(); }
      todoToEventSourceId = '';
    }
    await save();
    state.date = payload.date;
    $('event-modal').hidden = true;
    render();
    toast(fromTodo ? '待办已加入日程' : (onlyThisMode ? '已生成独立日程' : (source ? '日程已更新' : '日程已添加')));
  };

  $('delete-event-btn').onclick = async () => {
    const id = $('event-id').value;
    const virtualDate = $('event-virtual-date').value;
    const e = data.events.find(x => x.id === id);
    if (!e) return;
    if (virtualDate) {
      if (!e.repeat.excluded.includes(virtualDate)) e.repeat.excluded.push(virtualDate);
      toast('已从重复系列中排除这一天');
    } else {
      if (!confirm('确定删除整个日程系列吗？')) return;
      data.events = data.events.filter(x => x.id !== id);
      toast('日程系列已删除');
    }
    await save();
    $('event-modal').hidden = true;
    render();
  };

  const settingMap = [
    ['set-widget', 'widgetEnabled', 'showWidget', 'hideWidget'],
    ['set-checkin-btn', 'checkinButtonEnabled', 'showCheckinButton', 'hideCheckinButton']
  ];
  settingMap.forEach(([elId, key, showFn, hideFn]) => {
    $(elId).onchange = async (e) => {
      data.settings[key] = e.target.checked;
      await save();
      if (e.target.checked) window.api[showFn](); else window.api[hideFn]();
      toast(e.target.checked ? '已开启' : '已关闭');
    };
  });
  $('set-widget-style').onchange = async (e) => {
    data.settings.widgetStyle = e.target.value;
    await save();
    window.api.resizeWidget(e.target.value === 'compact' ? 372 : 340, e.target.value === 'compact' ? 600 : 460);
    toast(e.target.value === 'compact' ? '桌面卡片已切换为凝练版' : '桌面卡片已切换为标准版');
  };
  $('set-auto-video').onchange = async (e) => { data.settings.autoOpenVideo = e.target.checked; await save(); };
  $('set-lead').onchange = async (e) => { data.settings.autoOpenLead = Math.max(0, Number(e.target.value) || 0); e.target.value = data.settings.autoOpenLead; await save(); };
  $('set-start-sound').onchange = async (e) => { data.settings.startSound = e.target.value; await save(); };
  $('set-start-sound-test').onclick = () => {
    const ok = window.api.previewSound($('set-start-sound').value);
    if (!ok) toast('所选铃声不可用，请重新选择');
  };
  $('set-start-sound-pick').onclick = async () => {
    const p = await window.api.pickMedia();
    if (!p) return;
    data.settings.startSound = 'custom:' + p;
    await save();
    await openSettings();
    window.api.previewSound(data.settings.startSound);
    toast('已设置自定义开始铃声');
  };

  setupDropZone($('topbar'), () => state.date);
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey) {
      const map = { '1': 'day', '2': 'week', '3': 'groups', '4': 'month', '5': 'checkin', '6': 'sops', '7': 'todo' };
      if (map[e.key]) {
        e.preventDefault();
        setView(map[e.key]);
        render();
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        openImportModal();
      }
      return;
    }
    // N：新建日程（焦点不在输入框时生效）
    if (e.key.toLowerCase() === 'n' && !e.altKey) {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      e.preventDefault();
      openEventModal();
    }
  });
  window.api.onDataChanged((fresh) => { data = fresh; normalizeData(); render(); });
  window.api.onVideoOpened((payload) => { toast(`已自动打开视频：${payload.title}`); });
  window.api.onNotice((text) => { if (text) toast(text); });
}

if (!window.api) {
  // 直接用浏览器打开 HTML 时没有桌面接口，给出明确引导而不是静默失效
  const notice = document.getElementById('no-api-notice');
  if (notice) notice.hidden = false;
} else {
  (async function init() {
    await load();
    state.date = todayStr();
    bindStatic();
    bindSopTooltips();
    render();
  })();
}
