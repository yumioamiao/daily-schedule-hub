const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, screen, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.daily.schedule.hub');

let mainWindow = null;
let widgetWindow = null;
let checkinWindow = null;
let tray = null;
let videoTimer = null;
let reminderTimer = null;
let reminderWindow = null;
let reminderShowing = false;
let soundTimer = null;
let soundWindow = null;
const reminderQueue = [];
const notifiedSounds = new Set();
let dataWatcher = null;
let lastWrittenJson = '';
const openedVideos = new Set();
const notifiedEvents = new Set();

const dataPath = path.join(app.getPath('userData'), 'schedule-data.json');

function defaultData() {
  return {
    categories: [
      { id: 'daily', name: '日常', color: '#2ecc71', icon: 'calendar', builtin: true },
      { id: 'exercise', name: '锻炼', color: '#e74c3c', icon: 'dumbbell', builtin: true },
      { id: 'hobby', name: '爱好', color: '#9b59b6', icon: 'palette', builtin: true },
      { id: 'misc', name: '琐碎事件', color: '#f39c12', icon: 'pin', builtin: true }
    ],
    events: [],
    todos: [],
    groups: [],
    checkinItems: [],
    sops: [],
    settings: {
      widgetEnabled: false,
      widgetStyle: 'standard',
      checkinButtonEnabled: false,
      autoOpenVideo: true,
      autoOpenLead: 0,
      startSound: 'Windows Notify Calendar.wav'
    }
  };
}

function readData() {
  try {
    if (fs.existsSync(dataPath)) {
      const parsed = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
      const base = defaultData();
      return {
        categories: Array.isArray(parsed.categories) ? parsed.categories : base.categories,
        events: Array.isArray(parsed.events) ? parsed.events : [],
        todos: Array.isArray(parsed.todos) ? parsed.todos : [],
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        checkinItems: Array.isArray(parsed.checkinItems) ? parsed.checkinItems : [],
        sops: Array.isArray(parsed.sops) ? parsed.sops : [],
        settings: Object.assign({}, base.settings, parsed.settings || {})
      };
    }
  } catch (err) {
    console.error('[schedule] read data failed:', err);
  }
  return defaultData();
}

function writeData(data) {
  try {
    fs.mkdirSync(path.dirname(dataPath), { recursive: true });
    const json = JSON.stringify(data, null, 2);
    fs.writeFileSync(dataPath, json, 'utf8');
    lastWrittenJson = json;
  } catch (err) {
    console.error('[schedule] write data failed:', err);
    throw err;
  }
}

// MCP / 外部进程可能直接改写数据文件，监听后刷新所有窗口
function startDataWatcher() {
  if (dataWatcher) return;
  try {
    if (fs.existsSync(dataPath)) lastWrittenJson = fs.readFileSync(dataPath, 'utf8');
  } catch (err) { /* 忽略首次读取失败 */ }
  let timer = null;
  dataWatcher = fs.watch(path.dirname(dataPath), { persistent: false }, (eventType, filename) => {
    if (!filename || path.basename(filename) !== path.basename(dataPath)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const raw = fs.readFileSync(dataPath, 'utf8');
        if (raw === lastWrittenJson) return;
        lastWrittenJson = raw;
        const d = readData();
        broadcast('data:changed', d);
      } catch (err) {
        console.error('[schedule] external data reload failed:', err);
      }
    }, 180);
  });
}

function broadcast(channel, payload) {
  [mainWindow, widgetWindow, checkinWindow].forEach((win) => {
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send(channel, payload);
    }
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    title: '日程中心',
    backgroundColor: '#f4f6fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (mainWindow.removeMenu) mainWindow.removeMenu();
  mainWindow.on('close', (event) => {
    if (app.isQuitting) return;
    event.preventDefault();
    mainWindow.hide();
  });
}

function createWidgetWindow() {
  if (widgetWindow && !widgetWindow.isDestroyed()) {
    widgetWindow.show();
    return;
  }
  const compact = readData().settings.widgetStyle === 'compact';
  widgetWindow = new BrowserWindow({
    width: compact ? 372 : 340,
    height: compact ? 600 : 460,
    minWidth: 260,
    minHeight: 240,
    transparent: true,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  widgetWindow.loadFile(path.join(__dirname, 'renderer', 'widget.html'));
  const area = screen.getPrimaryDisplay().workAreaSize;
  widgetWindow.setPosition(Math.max(0, area.width - 360), 80);
  widgetWindow.setAlwaysOnTop(true, 'floating');
  widgetWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
}

function createCheckinWindow() {
  if (checkinWindow && !checkinWindow.isDestroyed()) {
    checkinWindow.show();
    return;
  }
  checkinWindow = new BrowserWindow({
    width: 92,
    height: 92,
    transparent: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  checkinWindow.loadFile(path.join(__dirname, 'renderer', 'checkin-button.html'));
  const area = screen.getPrimaryDisplay().workAreaSize;
  checkinWindow.setPosition(Math.max(0, area.width - 110), Math.max(0, area.height - 140));
  checkinWindow.setAlwaysOnTop(true, 'floating');
  checkinWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
}

function makeTrayIcon() {
  const size = 64;
  const canvas = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const rounded = (x < 8 || y < 8 || x > size - 8 || y > size - 8) &&
        ((x < 8 && y < 8) || (x > size - 8 && y < 8) || (x < 8 && y > size - 8) || (x > size - 8 && y > size - 8));
      if (rounded) {
        canvas[i] = 0; canvas[i + 1] = 0; canvas[i + 2] = 0; canvas[i + 3] = 0;
      } else {
        canvas[i] = 79; canvas[i + 1] = 70; canvas[i + 2] = 229; canvas[i + 3] = 255;
      }
    }
  }
  // 画一个白色日历格子（简易像素图形）
  const rect = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * size + x) * 4;
      canvas[i] = 255; canvas[i + 1] = 255; canvas[i + 2] = 255; canvas[i + 3] = 255;
    }
  };
  rect(15, 20, 49, 46);
  for (let y = 22; y < 44; y++) for (let x = 17; x < 47; x++) {
    const i = (y * size + x) * 4;
    canvas[i] = 79; canvas[i + 1] = 70; canvas[i + 2] = 229; canvas[i + 3] = 255;
  }
  rect(15, 20, 49, 25);
  rect(20, 13, 25, 21);
  rect(39, 13, 44, 21);
  return nativeImage.createFromBuffer(canvas, { width: size, height: size });
}

function createTray() {
  try {
    tray = new Tray(makeTrayIcon());
  } catch (err) {
    console.error('[schedule] tray failed:', err);
    return;
  }
  tray.setToolTip('日程中心');
  const rebuild = () => {
    const data = readData();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开日程中心', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
      { type: 'separator' },
      {
        label: data.settings.widgetEnabled ? '隐藏桌面卡片' : '显示桌面卡片',
        click: () => {
          const d = readData();
          const next = !d.settings.widgetEnabled;
          d.settings.widgetEnabled = next;
          writeData(d);
          if (next) createWidgetWindow(); else if (widgetWindow) widgetWindow.hide();
          rebuild();
          broadcast('data:changed', d);
        }
      },
      {
        label: data.settings.checkinButtonEnabled ? '隐藏桌面打卡按钮' : '显示桌面打卡按钮',
        click: () => {
          const d = readData();
          const next = !d.settings.checkinButtonEnabled;
          d.settings.checkinButtonEnabled = next;
          writeData(d);
          if (next) createCheckinWindow(); else if (checkinWindow) checkinWindow.hide();
          rebuild();
          broadcast('data:changed', d);
        }
      },
      { type: 'separator' },
      { label: '退出', click: () => { app.isQuitting = true; app.quit(); } }
    ]));
  };
  rebuild();
  tray.on('double-click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
}

function pad(n) { return String(n).padStart(2, '0'); }
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function nowMinutes() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
function toMinutes(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1] * 60 + +m[2]) : -1; }
function parseDate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); }
function eventOccursOn(e, date) {
  const r = e.repeat || { type: 'none' };
  if (r.type === 'none' || !r.type) return e.date === date;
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
function minToStr(m) {
  const v = Math.max(0, Math.min(1439, Math.round(m)));
  return `${pad(Math.floor(v / 60))}:${pad(v % 60)}`;
}
// 展开某天的日程实例，尊重单日时间覆盖（延时只影响当天，不改变整个重复系列）
function expandEventsForDate(data, date) {
  const out = [];
  (data.events || []).forEach(e => {
    if (!eventOccursOn(e, date)) return;
    const ov = e.timeOverrides && e.timeOverrides[date];
    out.push(Object.assign({}, e, {
      startTime: (ov && ov.startTime) || e.startTime,
      endTime: (ov && ov.endTime) || e.endTime,
      _virtual: e.date !== date,
      _date: date
    }));
  });
  return out.sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
}
function setOccurrenceTime(data, ev, date, startTime, endTime) {
  const raw = (data.events || []).find(x => x.id === ev.id);
  if (!raw) return;
  if (raw.date === date) {
    raw.startTime = startTime;
    raw.endTime = endTime;
  } else {
    if (!raw.timeOverrides) raw.timeOverrides = {};
    raw.timeOverrides[date] = { startTime, endTime };
  }
}
function markOccurrenceComplete(data, ev, date) {
  const raw = (data.events || []).find(x => x.id === ev.id);
  if (!raw) return;
  if (raw.date === date) {
    raw.checkedIn = true;
    raw.checkedAt = new Date().toISOString();
  } else {
    if (!raw.checkins) raw.checkins = {};
    raw.checkins[date] = new Date().toISOString();
  }
}
function removeOccurrence(data, ev, date) {
  const raw = (data.events || []).find(x => x.id === ev.id);
  if (!raw) return;
  if (raw.date === date) {
    data.events = data.events.filter(x => x.id !== raw.id);
  } else {
    if (!raw.repeat) raw.repeat = { type: 'none', excluded: [] };
    if (!Array.isArray(raw.repeat.excluded)) raw.repeat.excluded = [];
    if (!raw.repeat.excluded.includes(date)) raw.repeat.excluded.push(date);
  }
}
// 计算延时后的冲突计划：部分重叠顺延，完全覆盖则可询问是否取消
function computeDelayPlan(dayEvents, current, minutes) {
  const curS = toMinutes(current.startTime), curE = toMinutes(current.endTime);
  const newS = curS + minutes, newE = curE + minutes;
  const others = dayEvents
    .filter(b => b.id !== current.id && !b.parallel)
    .map(b => ({ ...b, s: toMinutes(b.startTime), e: toMinutes(b.endTime) }))
    .filter(b => b.s >= 0 && b.e > b.s && b.e > curS)
    .sort((a, b) => a.s - b.s);
  let occupiedEnd = newE;
  const shifted = [], covered = [];
  for (const b of others) {
    if (b.s >= occupiedEnd) break;
    if (b.e <= newS) continue;
    if (b.s >= newS && b.e <= occupiedEnd) { covered.push(b); continue; }
    shifted.push({ ...b, from: b.s, to: occupiedEnd });
    occupiedEnd += Math.max(5, b.e - b.s);
  }
  return { newS, newE, shifted, covered };
}
// 对当天日程延时并顺延后续日程；被完全覆盖的日程询问是否取消
function applyDelayToDay(data, current, date, minutes) {
  const dayEvents = expandEventsForDate(data, date);
  const plan = computeDelayPlan(dayEvents, current, minutes);
  let cancelledIds = [];
  if (plan.covered.length) {
    const lines = plan.covered.map(b => `· ${b.title}（${b.startTime}-${b.endTime}）`);
    const res = dialog.showMessageBox(reminderWindow, {
      type: 'question',
      buttons: ['保留并顺延', '取消后面的日程'],
      defaultId: 0,
      cancelId: 0,
      title: '日程时间完全覆盖',
      message: `延时后的「${current.title}」将完全覆盖 ${plan.covered.length} 项后续日程，是否取消？`,
      detail: lines.join('\n')
    });
    if (res.response === 1) cancelledIds = plan.covered.map(b => b.id);
  }
  const cancelSet = new Set(cancelledIds);
  plan.covered.forEach(b => { if (cancelSet.has(b.id)) removeOccurrence(data, b, date); });

  // 重新按顺序计算保留日程的推移位置（取消的不占位）
  const kept = dayEvents.filter(b => b.id !== current.id && !b.parallel && !cancelSet.has(b.id))
    .map(b => ({ ...b, s: toMinutes(b.startTime), e: toMinutes(b.endTime) }))
    .filter(b => b.s >= 0 && b.e > b.s && b.e > curStartOf(current))
    .sort((a, b) => a.s - b.s);
  let occupiedEnd = plan.newE;
  let shiftedCount = 0;
  for (const b of kept) {
    if (b.s >= occupiedEnd) break;
    if (b.e <= plan.newS) continue;
    const dur = Math.max(5, b.e - b.s);
    const st = occupiedEnd, en = Math.min(1439, occupiedEnd + dur);
    setOccurrenceTime(data, b, date, minToStr(st), minToStr(en));
    occupiedEnd = Math.min(1439, en);
    shiftedCount++;
  }
  setOccurrenceTime(data, current, date, minToStr(plan.newS), minToStr(Math.min(1439, plan.newE)));
  return { shifted: shiftedCount, cancelled: cancelSet.size, newStart: minToStr(plan.newS), newEnd: minToStr(Math.min(1439, plan.newE)) };
}
function curStartOf(ev) { return toMinutes(ev.startTime); }

// 日程开始铃声：内置 Windows 提示音 + 用户自定义音频
function builtinSoundOptions() {
  const dir = path.join(process.env.WINDIR || 'C:\\Windows', 'Media');
  try {
    return fs.readdirSync(dir)
      .filter(f => /^(Alarm\d+\.wav|Ring\d+\.wav|Windows (Notify|Ding|Default|Balloon).*\.wav)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
  } catch (err) {
    return [];
  }
}
function resolveSound(setting) {
  if (!setting || typeof setting !== 'string') return null;
  if (setting.startsWith('custom:')) {
    const p = setting.slice(7);
    return fs.existsSync(p) ? p : null;
  }
  const dir = path.join(process.env.WINDIR || 'C:\\Windows', 'Media');
  const p = path.join(dir, path.basename(setting));
  return fs.existsSync(p) ? p : null;
}
function playSoundFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  try {
    if (!soundWindow || soundWindow.isDestroyed()) {
      soundWindow = new BrowserWindow({
        width: 1,
        height: 1,
        show: false,
        skipTaskbar: true,
        webPreferences: {
          preload: path.join(__dirname, 'preload.js'),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      soundWindow._ready = false;
      soundWindow._pending = null;
      soundWindow.once('closed', () => { soundWindow = null; });
      soundWindow.webContents.once('did-finish-load', () => {
        soundWindow._ready = true;
        if (soundWindow._pending) soundWindow.webContents.send('sound:play', soundWindow._pending);
        soundWindow._pending = null;
      });
      soundWindow.loadFile(path.join(__dirname, 'renderer', 'sound.html'));
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = {
      '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
      '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac'
    }[ext] || 'audio/wav';
    const src = `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`;
    if (soundWindow._ready) soundWindow.webContents.send('sound:play', src);
    else soundWindow._pending = src;
    return true;
  } catch (err) {
    console.error('[schedule] play sound failed:', err);
    return false;
  }
}
// 日程开始时的 Windows 系统通知
function showStartNotification(ev, categoryName) {
  try {
    if (typeof Notification === 'undefined' || !Notification.isSupported()) return;
    const body = [
      ev.startTime && ev.endTime ? `${ev.startTime} - ${ev.endTime}` : '',
      categoryName || '',
      ev.note ? String(ev.note).slice(0, 80) : ''
    ].filter(Boolean).join(' · ');
    new Notification({
      title: ev.title || '日程开始',
      body,
      icon: makeTrayIcon(),
      silent: false
    }).show();
  } catch (err) {
    console.error('[schedule] start notification failed:', err);
  }
}
// 日程到达开始时间时播放所选铃声并弹出 Windows 通知（同一日程同一天同一时段只触发一次）
function startEventStartWatcher() {
  if (soundTimer) clearInterval(soundTimer);
  soundTimer = setInterval(() => {
    try {
      const data = readData();
      const setting = data.settings.startSound;
      const soundFile = setting ? resolveSound(setting) : null;
      const date = todayStr();
      const now = nowMinutes();
      expandEventsForDate(data, date).forEach((ev) => {
        if (isCheckedOn(ev, date)) return;
        const start = toMinutes(ev.startTime);
        if (start < 0 || now < start || now > start + 2) return;
        const key = `${ev.id}|${date}|${ev.startTime}`;
        if (notifiedSounds.has(key)) return;
        notifiedSounds.add(key);
        if (soundFile) playSoundFile(soundFile);
        const cat = (data.categories || []).find(c => c.id === ev.categoryId);
        showStartNotification(ev, cat ? cat.name : '');
      });
    } catch (err) {
      console.error('[schedule] event start watcher failed:', err);
    }
  }, 15000);
  soundTimer.unref && soundTimer.unref();
}

function openVideo(target, kind) {
  if (!target) return false;
  if (kind === 'url' || /^(https?:\/\/|file:\/\/)/i.test(target)) {
    shell.openExternal(target);
    return true;
  }
  const resolved = path.isAbsolute(target) ? target : path.resolve(process.cwd(), target);
  if (fs.existsSync(resolved)) {
    shell.openPath(resolved);
    return true;
  }
  dialog.showErrorBox('视频文件不存在', `找不到本地视频：\n${resolved}\n\n请在日程编辑里重新选择文件。`);
  return false;
}

function startVideoWatcher() {
  if (videoTimer) clearInterval(videoTimer);
  videoTimer = setInterval(() => {
    try {
      const data = readData();
      if (!data.settings.autoOpenVideo) return;
      const date = todayStr();
      const now = nowMinutes();
      expandEventsForDate(data, date).forEach((ev) => {
        if (!ev.video || !ev.video.target) return;
        if (isCheckedOn(ev, date)) return;
        const start = toMinutes(ev.startTime);
        const lead = Number(data.settings.autoOpenLead) || 0;
        if (start < 0 || now < start - lead || now > start + 30) return;
        const key = `${ev.id}|${date}|${ev.startTime}`;
        if (openedVideos.has(key)) return;
        openedVideos.add(key);
        openVideo(ev.video.target, ev.video.kind);
        broadcast('video:opened', { id: ev.id, title: ev.title });
      });
    } catch (err) {
      console.error('[schedule] video watcher failed:', err);
    }
  }, 15000);
  videoTimer.unref && videoTimer.unref();
}

function showReminder(payload) {
  if (!reminderWindow || reminderWindow.isDestroyed()) {
    reminderWindow = new BrowserWindow({
      width: 480,
      height: 440,
      minWidth: 360,
      minHeight: 300,
      title: '日程提醒',
      show: false,
      alwaysOnTop: true,
      resizable: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    reminderWindow._ready = false;
    reminderWindow._pending = payload;
    reminderWindow.once('ready-to-show', () => {
      reminderWindow.show();
      reminderWindow.focus();
    });
    reminderWindow.webContents.once('did-finish-load', () => {
      reminderWindow._ready = true;
      reminderWindow.webContents.send('reminder:data', reminderWindow._pending);
    });
    reminderWindow.on('closed', () => {
      reminderWindow = null;
      if (reminderQueue.length) showNextReminder();
    });
    reminderWindow.loadFile(path.join(__dirname, 'renderer', 'reminder.html'));
    reminderWindow.setAlwaysOnTop(true, 'floating');
  } else {
    reminderWindow._pending = payload;
    if (reminderWindow._ready) reminderWindow.webContents.send('reminder:data', payload);
    reminderWindow.show();
    reminderWindow.focus();
  }
}

function showNextReminder() {
  if (!reminderQueue.length) {
    reminderShowing = false;
    if (reminderWindow && !reminderWindow.isDestroyed()) reminderWindow.hide();
    return;
  }
  reminderShowing = true;
  showReminder(reminderQueue.shift());
}
function enqueueReminder(payload) {
  reminderQueue.push(payload);
  if (!reminderShowing) showNextReminder();
}

// 日程到达结束时间时弹出提醒窗口，询问是否完成/延时（同一日程同一天同一时段只提醒一次）
function startReminderWatcher() {
  if (reminderTimer) clearInterval(reminderTimer);
  reminderTimer = setInterval(() => {
    try {
      const data = readData();
      if (data.settings.reminderEnabled === false) return;
      const date = todayStr();
      const now = nowMinutes();
      const dayEvents = expandEventsForDate(data, date);
      dayEvents.forEach((ev) => {
        if (isCheckedOn(ev, date)) return;
        const end = toMinutes(ev.endTime);
        if (end < 0 || now < end || now > end + 30) return;
        const key = `${ev.id}|${date}|${ev.endTime}`;
        if (notifiedEvents.has(key)) return;
        notifiedEvents.add(key);
        const cat = (data.categories || []).find(c => c.id === ev.categoryId);
        enqueueReminder({
          id: ev.id,
          title: ev.title,
          date,
          startTime: ev.startTime,
          endTime: ev.endTime,
          categoryName: cat ? cat.name : '',
          note: ev.note || '',
          video: ev.video || null,
          dayEvents: dayEvents.map(b => ({
            id: b.id, title: b.title, startTime: b.startTime, endTime: b.endTime,
            parallel: !!b.parallel
          }))
        });
      });
    } catch (err) {
      console.error('[schedule] reminder watcher failed:', err);
    }
  }, 15000);
  reminderTimer.unref && reminderTimer.unref();
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createMainWindow();
  createTray();
  const data = readData();
  if (data.settings.widgetEnabled) createWidgetWindow();
  if (data.settings.checkinButtonEnabled) createCheckinWindow();
  startDataWatcher();
  startVideoWatcher();
  startEventStartWatcher();
  startReminderWatcher();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); else mainWindow.show(); });
});

app.on('window-all-closed', (event) => { event.preventDefault(); });
app.on('before-quit', () => { app.isQuitting = true; });

ipcMain.handle('data:get', () => readData());
ipcMain.handle('data:save', (event, data) => { writeData(data); broadcast('data:changed', data); return true; });
ipcMain.handle('video:open', (event, target, kind) => openVideo(target, kind));
ipcMain.handle('sound:options', () => ({
  builtins: builtinSoundOptions(),
  current: readData().settings.startSound || ''
}));
ipcMain.handle('sound:preview', (event, setting) => {
  const file = resolveSound(setting);
  return file ? playSoundFile(file) : false;
});
ipcMain.handle('video:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择视频或音频', properties: ['openFile'],
    filters: [
      { name: '媒体文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'flv', 'wmv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] },
      { name: '视频文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'flv', 'wmv'] },
      { name: '音频文件', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('media:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择视频或音频', properties: ['openFile'],
    filters: [
      { name: '媒体文件', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'flv', 'wmv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('file:readTxt', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择 TXT 日程组合', properties: ['openFile'],
    filters: [{ name: '文本文件', extensions: ['txt'] }, { name: '所有文件', extensions: ['*'] }]
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
  const file = res.filePaths[0];
  try {
    const buf = fs.readFileSync(file);
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (err) {
      try { text = new TextDecoder('gbk').decode(buf); }
      catch (err2) { text = buf.toString('utf8'); }
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return { name: path.basename(file, path.extname(file)), text };
  } catch (err) {
    console.error('[schedule] read txt failed:', err);
    dialog.showErrorBox('读取失败', `无法读取文件：\n${file}`);
    return null;
  }
});
ipcMain.handle('widget:show', () => createWidgetWindow());
ipcMain.handle('widget:hide', () => { if (widgetWindow) widgetWindow.hide(); });
ipcMain.handle('checkin-button:show', () => createCheckinWindow());
ipcMain.handle('checkin-button:hide', () => { if (checkinWindow) checkinWindow.hide(); });
ipcMain.handle('window:minimize', () => { if (mainWindow) mainWindow.minimize(); });
ipcMain.handle('widget:close', () => { if (widgetWindow) widgetWindow.hide(); });
ipcMain.handle('checkin-button:close', () => { if (checkinWindow) checkinWindow.hide(); });
ipcMain.handle('checkin:resize', (event, w, h) => { if (checkinWindow && !checkinWindow.isDestroyed()) checkinWindow.setSize(w, h); });
ipcMain.handle('widget:resize', (event, w, h) => { if (widgetWindow && !widgetWindow.isDestroyed()) widgetWindow.setSize(w, h); });
function finishReminder() {
  if (reminderWindow && !reminderWindow.isDestroyed()) reminderWindow.hide();
  if (reminderQueue.length) showNextReminder();
  else reminderShowing = false;
}
ipcMain.handle('reminder:close', () => { finishReminder(); return true; });
ipcMain.handle('reminder:complete', () => {
  const p = reminderWindow && reminderWindow._pending;
  if (p && p.id) {
    try {
      const d = readData();
      markOccurrenceComplete(d, { id: p.id }, p.date);
      writeData(d);
      broadcast('data:changed', d);
      broadcast('notice', `已完成：${p.title}`);
    } catch (err) { console.error('[schedule] reminder complete failed:', err); }
  }
  finishReminder();
  return true;
});
ipcMain.handle('reminder:snooze', (event, minutes) => {
  const p = reminderWindow && reminderWindow._pending;
  const delay = Math.max(1, Math.min(480, Math.round(Number(minutes) || 10)));
  let result = null;
  if (p && p.id) {
    try {
      const d = readData();
      const dayList = expandEventsForDate(d, p.date);
      const current = dayList.find(x => x.id === p.id);
      if (current) {
        result = applyDelayToDay(d, current, p.date, delay);
        writeData(d);
        broadcast('data:changed', d);
        const notes = [`「${current.title}」已延时 ${delay} 分钟至 ${result.newStart}`];
        if (result.shifted) notes.push(`顺延后续 ${result.shifted} 项`);
        if (result.cancelled) notes.push(`取消 ${result.cancelled} 项`);
        broadcast('notice', notes.join('，'));
      }
    } catch (err) { console.error('[schedule] reminder snooze failed:', err); }
  }
  finishReminder();
  return result;
});
ipcMain.handle('main:show', () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } });
