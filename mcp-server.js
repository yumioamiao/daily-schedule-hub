#!/usr/bin/env node
'use strict';
/* 日程中心 MCP 服务（stdio JSON-RPC）
   直接读写与桌面应用相同的 schedule-data.json，应用会自动刷新界面。 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');

const DATA_FILE = path.join(
  process.env.APPDATA || path.join(os.homedir(), '.config'),
  'daily-schedule-hub',
  'schedule-data.json'
);
const COLORS = ['#e74c3c', '#9b59b6', '#f39c12', '#2ecc71', '#3498db', '#1abc9c', '#e67e22', '#34495e', '#e84393'];

function pad(n) { return String(n).padStart(2, '0'); }
function uid(p) { return p + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6); }
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function parseDate(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return todayStr();
  if (s === '今天') return todayStr();
  const t = new Date();
  if (s === '明天') t.setDate(t.getDate() + 1);
  else if (s === '后天') t.setDate(t.getDate() + 2);
  else if (s === '昨天') t.setDate(t.getDate() - 1);
  else {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s) || /^(\d{1,2})-(\d{1,2})$/.exec(s);
    if (!m) return null;
    if (m.length === 4) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
    return `${t.getFullYear()}-${pad(+m[1])}-${pad(+m[2])}`;
  }
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}
function normTime(raw, fallback) {
  const s = String(raw == null ? '' : raw).trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return fallback || '';
  const h = +m[1], mi = +m[2];
  if (h > 23 || mi > 59) return fallback || '';
  return `${pad(h)}:${pad(mi)}`;
}
function toMin(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1] * 60 + +m[2]) : -1; }

function defaultData() {
  return {
    categories: [
      { id: 'daily', name: '日常', color: '#2ecc71', icon: 'calendar', builtin: true },
      { id: 'exercise', name: '锻炼', color: '#e74c3c', icon: 'dumbbell', builtin: true },
      { id: 'hobby', name: '爱好', color: '#9b59b6', icon: 'palette', builtin: true },
      { id: 'misc', name: '琐碎事件', color: '#f39c12', icon: 'pin', builtin: true }
    ],
    events: [], todos: [], groups: [], checkinItems: [], sops: [],
    settings: { widgetEnabled: false, checkinButtonEnabled: false, autoOpenVideo: true, autoOpenLead: 0, widgetStyle: 'standard' }
  };
}
function readData() {
  const base = defaultData();
  try {
    if (!fs.existsSync(DATA_FILE)) return base;
    const p = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    ['events', 'todos', 'groups', 'checkinItems', 'sops'].forEach(k => {
      if (Array.isArray(p[k])) base[k] = p[k];
    });
    if (Array.isArray(p.categories) && p.categories.length) base.categories = p.categories;
    base.settings = Object.assign({}, base.settings, p.settings || {});
  } catch (err) {
    process.stderr.write('[mcp] 读取数据失败: ' + err.message + '\n');
  }
  return base;
}
function writeData(d) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.mcp.tmp';
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8');
  try { fs.renameSync(tmp, DATA_FILE); }
  catch (err) { fs.copyFileSync(tmp, DATA_FILE); fs.unlinkSync(tmp); }
}
function resolveCategory(d, name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) {
    const dc = d.categories.find(c => c.name === '日常') || d.categories.find(c => c.id === 'daily') || d.categories[0];
    return dc ? dc.id : '';
  }
  let c = d.categories.find(x => x.name === n);
  if (!c) {
    c = { id: uid('c'), name: n, color: COLORS[d.categories.length % COLORS.length], builtin: false };
    d.categories.push(c);
  }
  return c.id;
}
function normalizeRepeat(raw) {
  const s = String(raw == null ? '' : raw).trim();
  const type = ['none', 'daily', 'weekly', 'monthly'].includes(s) ? s : 'none';
  return { type, until: '', days: [], excluded: [] };
}
function textResult(text) { return { content: [{ type: 'text', text }] }; }
function errorResult(text) { return { content: [{ type: 'text', text }] , isError: true }; }

const TOOLS = [
  {
    name: 'add_event',
    description: '新增一条日程。可指定日期、起止时间、分类、备注，以及是否加入打卡。日期支持 YYYY-MM-DD、M-D、今天/明天/后天。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '日程标题' },
        date: { type: 'string', description: '日期，默认今天' },
        startTime: { type: 'string', description: '开始时间 HH:MM' },
        endTime: { type: 'string', description: '结束时间 HH:MM' },
        category: { type: 'string', description: '分类名称，不存在时自动创建' },
        note: { type: 'string', description: '备注' },
        needCheckin: { type: 'boolean', description: '是否加入打卡页，默认 false' },
        repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'], description: '重复规则，默认 none' }
      },
      required: ['title', 'startTime', 'endTime']
    }
  },
  {
    name: 'add_todo',
    description: '新增一条待办。日期可选，默认今天；待办没有分类。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '待办内容' },
        date: { type: 'string', description: '日期，默认今天' },
        note: { type: 'string', description: '备注' }
      },
      required: ['title']
    }
  },
  {
    name: 'add_checkin_item',
    description: '新增一个习惯打卡项，支持布尔型（勾选完成）与数值型（达到目标算完成）。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '习惯名称' },
        date: { type: 'string', description: '起始日期，默认今天' },
        type: { type: 'string', enum: ['boolean', 'numeric'], description: '默认 boolean' },
        target: { type: 'number', description: '数值型目标值' },
        unit: { type: 'string', description: '单位，如 杯/分钟/页' },
        targetType: { type: 'string', enum: ['atLeast', 'atMost'], description: '达标方向，默认 atLeast' },
        repeat: { type: 'string', enum: ['none', 'daily', 'weekly', 'monthly'], description: '默认 daily' },
        videoKind: { type: 'string', enum: ['', 'url', 'file', 'audio'], description: '关联媒体类型：url 网页 / file 本地视频 / audio 本地音频' },
        videoTarget: { type: 'string', description: '关联媒体地址或本地路径' }
      },
      required: ['title']
    }
  },
  {
    name: 'add_group',
    description: '新增日程组合。fixed 模式每项需 startTime/endTime；flow 模式每项需 title 与 duration（分钟），起始时间由拖放决定。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '组合名称' },
        mode: { type: 'string', enum: ['fixed', 'flow'], description: '默认 fixed' },
        items: {
          type: 'array',
          description: '组合内项目',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              startTime: { type: 'string', description: 'fixed 模式：HH:MM' },
              endTime: { type: 'string', description: 'fixed 模式：HH:MM' },
              duration: { type: 'number', description: 'flow 模式：分钟数' },
              category: { type: 'string', description: '分类名称' }
            },
            required: ['title']
          }
        }
      },
      required: ['name', 'items']
    }
  },
  {
    name: 'add_sop',
    description: '新增 SOP 标准流程。日程标题命中任一关键词时，会在界面上显示悬浮胶囊。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'SOP 名称' },
        keywords: { type: 'string', description: '关键词，用逗号或空格分隔' },
        content: { type: 'string', description: '流程内容' }
      },
      required: ['title', 'content']
    }
  },
  {
    name: 'list_items',
    description: '查看现有条目及 id，便于确认或删除。kind 可选 event/todo/checkin/group/sop/all。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['event', 'todo', 'checkin', 'group', 'sop', 'all'], description: '默认 all' },
        date: { type: 'string', description: '只看某一天的日程/待办' },
        limit: { type: 'number', description: '每类最多显示条数，默认 30' }
      },
      required: []
    }
  },
  {
    name: 'delete_item',
    description: '按 id 删除一条日程、待办、打卡项、组合或 SOP。先用 list_items 获取 id。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['event', 'todo', 'checkin', 'group', 'sop'], description: '条目类型' },
        id: { type: 'string', description: '条目 id' }
      },
      required: ['kind', 'id']
    }
  }
];

function callTool(name, a) {
  const args = a && typeof a === 'object' ? a : {};
  const d = readData();

  if (name === 'add_event') {
    const title = String(args.title || '').trim();
    if (!title) return errorResult('title 不能为空');
    const date = parseDate(args.date);
    if (!date) return errorResult(`无法识别日期：${args.date}`);
    const startTime = normTime(args.startTime), endTime = normTime(args.endTime);
    if (!startTime || !endTime) return errorResult('startTime / endTime 需为 HH:MM');
    if (toMin(endTime) <= toMin(startTime)) return errorResult('endTime 必须晚于 startTime');
    const catId = resolveCategory(d, args.category);
    const e = {
      id: uid('e'), title, date, startTime, endTime, categoryId: catId,
      note: String(args.note || ''), needCheckin: args.needCheckin === true,
      repeat: normalizeRepeat(args.repeat), checkins: {},
      checkedIn: false, checkedAt: null, groupId: '', video: { kind: '', target: '' }
    };
    d.events.push(e); writeData(d);
    return textResult(`已添加日程「${e.title}」：${date} ${startTime}-${endTime}，id=${e.id}`);
  }

  if (name === 'add_todo') {
    const title = String(args.title || '').trim();
    if (!title) return errorResult('title 不能为空');
    const date = parseDate(args.date);
    if (!date) return errorResult(`无法识别日期：${args.date}`);
    const t = {
      id: uid('t'), title, date, done: false, createdAt: new Date().toISOString(),
      note: String(args.note || '')
    };
    d.todos.push(t); writeData(d);
    return textResult(`已添加待办「${t.title}」（${date}），id=${t.id}`);
  }

  if (name === 'add_checkin_item') {
    const title = String(args.title || '').trim();
    if (!title) return errorResult('title 不能为空');
    const date = parseDate(args.date);
    if (!date) return errorResult(`无法识别日期：${args.date}`);
    const numeric = args.type === 'numeric';
    const it = {
      id: uid('ci'), title, date, type: numeric ? 'numeric' : 'boolean',
      repeat: normalizeRepeat(args.repeat == null ? 'daily' : args.repeat), checkins: {},
      video: { kind: args.videoKind || '', target: args.videoTarget || '' }
    };
    if (numeric) {
      const target = Number(args.target);
      if (!isFinite(target)) return errorResult('数值型打卡项需要 target');
      it.target = target;
      it.unit = String(args.unit || '');
      it.targetType = args.targetType === 'atMost' ? 'atMost' : 'atLeast';
      it.step = 1;
    }
    d.checkinItems.push(it); writeData(d);
    return textResult(`已添加打卡项「${it.title}」（${numeric ? '数值型' : '布尔型'}，起始 ${date}），id=${it.id}`);
  }

  if (name === 'add_group') {
    const gname = String(args.name || '').trim();
    if (!gname) return errorResult('name 不能为空');
    if (!Array.isArray(args.items) || !args.items.length) return errorResult('items 不能为空');
    const mode = args.mode === 'flow' ? 'flow' : 'fixed';
    const items = args.items.map((raw, i) => {
      const title = String((raw && raw.title) || '').trim();
      if (!title) return null;
      const catId = resolveCategory(d, raw.category);
      if (mode === 'flow') {
        return {
          title, categoryId: catId, order: i + 1,
          duration: Math.max(5, Number(raw.duration) || 30),
          startTime: '', endTime: '', note: '', video: { kind: '', target: '' }, parallel: false
        };
      }
      const startTime = normTime(raw.startTime), endTime = normTime(raw.endTime);
      if (!startTime || !endTime) return null;
      return {
        title, categoryId: catId, startTime, endTime, order: i + 1,
        duration: Math.max(5, toMin(endTime) - toMin(startTime)),
        note: '', video: { kind: '', target: '' }, parallel: false
      };
    }).filter(Boolean);
    if (!items.length) return errorResult('没有有效的项目（fixed 模式需 startTime/endTime）');
    const g = { id: uid('g'), name: gname, items, mode };
    d.groups.push(g); writeData(d);
    return textResult(`已添加组合「${g.name}」（${mode === 'flow' ? '按时长顺序' : '固定时间'}，${items.length} 项），id=${g.id}`);
  }

  if (name === 'add_sop') {
    const title = String(args.title || '').trim();
    const content = String(args.content || '').trim();
    if (!title || !content) return errorResult('title 与 content 均不能为空');
    const sop = {
      id: uid('sop'), title, content,
      keywords: String(args.keywords || '')
    };
    d.sops.push(sop); writeData(d);
    return textResult(`已添加 SOP「${sop.title}」，id=${sop.id}`);
  }

  if (name === 'list_items') {
    const kind = String(args.kind || 'all');
    const limit = Math.max(1, Math.min(200, Number(args.limit) || 30));
    const date = args.date ? parseDate(args.date) : null;
    const catName = (id) => { const c = d.categories.find(x => x.id === id); return c ? c.name : ''; };
    const lines = [];
    const show = (label, list, fmt) => {
      if (!list.length) return;
      lines.push(`【${label}】共 ${list.length} 条`);
      list.slice(0, limit).forEach(x => lines.push('  ' + fmt(x)));
      if (list.length > limit) lines.push(`  ... 还有 ${list.length - limit} 条`);
    };
    const ev = d.events.filter(e => !date || e.date === date);
    const todos = d.todos.filter(t => !date || t.date === date);
    if (kind === 'all' || kind === 'event') show('日程', ev, e => `${e.id} | ${e.date} ${e.startTime}-${e.endTime} | ${e.title} | ${catName(e.categoryId)}${e.groupId ? ' | 组合' : ''}`);
    if (kind === 'all' || kind === 'todo') show('待办', todos, t => `${t.id} | ${t.date} | ${t.done ? '[x]' : '[ ]'} ${t.title}`);
    if (kind === 'all' || kind === 'checkin') show('打卡项', d.checkinItems, c => `${c.id} | ${c.date} | ${c.title} | ${c.type}${c.target != null ? ' 目标' + c.target + (c.unit || '') : ''}`);
    if (kind === 'all' || kind === 'group') show('组合', d.groups, g => `${g.id} | ${g.name} | ${g.mode === 'flow' ? '按时长顺序' : '固定时间'} | ${g.items.length} 项`);
    if (kind === 'all' || kind === 'sop') show('SOP', d.sops, s => `${s.id} | ${s.title} | 关键词：${s.keywords || '无'}`);
    return textResult(lines.length ? lines.join('\n') : '没有找到匹配的条目。');
  }

  if (name === 'delete_item') {
    const kind = String(args.kind || '');
    const id = String(args.id || '');
    const map = { event: 'events', todo: 'todos', checkin: 'checkinItems', group: 'groups', sop: 'sops' };
    const key = map[kind];
    if (!key) return errorResult('kind 无效，应为 event/todo/checkin/group/sop');
    const before = d[key].length;
    d[key] = d[key].filter(x => x.id !== id);
    if (d[key].length === before) return errorResult(`没有找到 id 为 ${id} 的${kind}条目`);
    writeData(d);
    return textResult(`已删除 ${kind} 条目：${id}`);
  }

  return errorResult(`未知工具：${name}`);
}

/* ===== stdio JSON-RPC ===== */
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); }
  catch (err) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (msg.id == null) return; // 通知类消息无需响应
  let result;
  if (msg.method === 'initialize') {
    result = {
      protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'daily-schedule-hub', version: '1.0.0' }
    };
  } else if (msg.method === 'ping') {
    result = {};
  } else if (msg.method === 'tools/list') {
    result = { tools: TOOLS };
  } else if (msg.method === 'tools/call') {
    const params = msg.params || {};
    try { result = callTool(params.name, params.arguments || {}); }
    catch (err) { result = errorResult('执行失败：' + err.message); }
  } else {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
    return;
  }
  send({ jsonrpc: '2.0', id: msg.id, result });
});
process.stderr.write('[mcp] daily-schedule-hub 已启动，数据文件：' + DATA_FILE + '\n');
