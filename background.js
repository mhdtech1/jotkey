/* Jotkey background service worker. */
importScripts('src/storage.js', 'src/engine.js', 'src/tracking.js');
const Store = self.SB.Store;

const CONTENT_FILES = ['src/storage.js', 'src/engine.js', 'src/formui.js', 'src/tracking.js', 'src/content.js'];
const BUILD_VERSION = 'dev'; // stamped with the release version by scripts/build.sh

// After an update, Chrome can start with the new manifest but an old cached copy of this script.
// If the stamped version doesn't match, reload once (at most every 10 minutes) to pick up the new code.
(async () => {
  const v = chrome.runtime.getManifest().version;
  if (BUILD_VERSION === 'dev' || BUILD_VERSION === v) return;
  const { staleReloadAt = 0 } = await chrome.storage.local.get('staleReloadAt');
  if (Date.now() - staleReloadAt < 600000) return;
  await chrome.storage.local.set({ staleReloadAt: Date.now() });
  chrome.runtime.reload();
})();

// ------------------------------------------------------------------ install / startup
chrome.runtime.onInstalled.addListener(async (details) => {
  const d = await chrome.storage.local.get(['snippets', 'folders', 'settings', 'stats']);
  if (!d.snippets || !d.folders) {
    await chrome.storage.local.set({
      snippets: [], folders: [{ id: Store.uid('f_'), name: 'My snippets', disabled: false, order: 0 }],
      settings: Store.normalizeSettings(d.settings), stats: d.stats || Store.emptyStats(), dataUpdated: Date.now(),
    });
  } else {
    // Older versions shipped example snippets; remove them (and their folders, if now empty).
    const snippets = d.snippets.filter((s) => !String(s.id).startsWith('s_sample'));
    if (snippets.length !== d.snippets.length) {
      let folders = d.folders.filter((f) => !['f_start', 'f_work'].includes(f.id) || snippets.some((s) => s.folderId === f.id));
      if (!folders.length) folders = [{ id: Store.uid('f_'), name: 'My snippets', disabled: false, order: 0 }];
      await chrome.storage.local.set({ snippets, folders, dataUpdated: Date.now() });
    }
  }
  await addBuiltInSnippets();
  buildMenus();
  injectIntoOpenTabs();
  chrome.alarms.create('update-check', { periodInMinutes: 60 });
  chrome.alarms.create('disk-check', { periodInMinutes: 1 });
  chrome.storage.local.remove('updateInfo').then(() => checkForUpdate());
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('options.html#welcome') });
});
chrome.runtime.onStartup.addListener(() => {
  buildMenus();
  pullSync();
  checkForUpdate();
  chrome.alarms.create('disk-check', { periodInMinutes: 1 });
  checkDiskVersion();
});

// Built-in snippets. Each is added once, on install or update: an existing snippet with the same
// shortcut is left alone, and deleting a built-in doesn't bring it back.
const BUILT_INS = [
  { key: 'case', name: 'Salesforce case reply', shortcut: '/case', type: 'plain', content: 'Case #{site: casenumber; ask=yes}\n\n{cursor}' },
];
async function addBuiltInSnippets() {
  const d = await chrome.storage.local.get(['snippets', 'folders', 'builtInsAdded']);
  const added = d.builtInsAdded || [];
  const snippets = d.snippets || [];
  const folders = d.folders || [];
  let changed = false;
  for (const b of BUILT_INS) {
    if (added.includes(b.key)) continue;
    added.push(b.key);
    if (snippets.some((s) => (s.shortcut || '').trim().toLowerCase() === b.shortcut)) continue;
    if (!folders.length) folders.push({ id: Store.uid('f_'), name: 'My snippets', disabled: false, order: 0 });
    const now = Date.now();
    snippets.push({ id: Store.uid('s_'), name: b.name, shortcut: b.shortcut, type: b.type, content: b.content, folderId: folders[0].id, createdAt: now, updatedAt: now });
    changed = true;
  }
  await chrome.storage.local.set(Object.assign({ builtInsAdded: added }, changed ? { snippets, folders, dataUpdated: Date.now() } : {}));
}

async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (!tab.url || !/^(https?|file):/.test(tab.url)) continue;
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: CONTENT_FILES }).catch(() => {});
  }
}
async function ensureInjected(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'pingJotkey' }, { frameId: 0 });
  } catch (e) {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: CONTENT_FILES });
  }
}

// ------------------------------------------------------------------ context menus
let menuChain = Promise.resolve();
function buildMenus() {
  menuChain = menuChain.then(buildMenusNow).catch((e) => console.warn('menus', e));
  return menuChain;
}
async function buildMenusNow() {
  const { snippets = [], folders = [] } = await chrome.storage.local.get(['snippets', 'folders']);
  await chrome.contextMenus.removeAll();
  const mk = (o) => new Promise((r) => chrome.contextMenus.create(o, () => { void chrome.runtime.lastError; r(); }));
  await mk({ id: 'root', title: 'Jotkey', contexts: ['editable', 'selection', 'page'] });
  await mk({ id: 'quick', parentId: 'root', title: 'Search snippets…', contexts: ['editable'] });
  await mk({ id: 'fromSel', parentId: 'root', title: 'Create snippet from selection', contexts: ['selection'] });
  await mk({ id: 'addRma', parentId: 'root', title: 'Add tracking number to RMA tracker', contexts: ['selection'] });
  await mk({ id: 'sep1', parentId: 'root', type: 'separator', contexts: ['editable'] });
  const sorted = folders.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const f of sorted) {
    if (f.disabled) continue;
    const items = snippets.filter((s) => s.folderId === f.id).slice(0, 60);
    if (!items.length) continue;
    await mk({ id: 'f:' + f.id, parentId: 'root', title: f.name, contexts: ['editable'] });
    for (const s of items) {
      await mk({ id: 's:' + s.id, parentId: 'f:' + f.id, title: (s.name || 'Untitled') + (s.shortcut ? `   ${s.shortcut}` : ''), contexts: ['editable'] });
    }
  }
  await mk({ id: 'sep2', parentId: 'root', type: 'separator', contexts: ['editable', 'selection', 'page'] });
  await mk({ id: 'toggleSite', parentId: 'root', title: 'Disable Jotkey on this site', contexts: ['editable', 'page'] });
  await mk({ id: 'dash', parentId: 'root', title: 'Open dashboard', contexts: ['editable', 'selection', 'page'] });
}
let menuTimer = null;
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && (ch.snippets || ch.folders)) {
    clearTimeout(menuTimer);
    menuTimer = setTimeout(buildMenus, 400);
  }
  if (area === 'local' && (ch.snippets || ch.folders || ch.settings || ch.rmas) && !applyingSync) scheduleSyncPush();
  if (area === 'sync' && ch.jk_meta) pullSync();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);
  if (id === 'dash') return chrome.runtime.openOptionsPage();
  if (id === 'addRma') return addRmaFromSelection(info, tab);
  if (id === 'fromSel') {
    await chrome.storage.local.set({ pendingSnippet: { text: info.selectionText || '', url: info.pageUrl || '' } });
    return chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new-from-selection') });
  }
  if (id === 'toggleSite' && tab && tab.url) {
    const host = new URL(tab.url).hostname;
    const { settings } = await chrome.storage.local.get('settings');
    const s = Store.normalizeSettings(settings);
    if (!s.excludedSites.includes(host)) s.excludedSites.push(host);
    await chrome.storage.local.set({ settings: s, dataUpdated: Date.now() });
    return;
  }
  if (!tab) return;
  if (id === 'quick') {
    await ensureInjected(tab.id).catch(() => {});
    return chrome.tabs.sendMessage(tab.id, { type: 'openQuickSearch' }, { frameId: info.frameId || 0 }).catch(() => {});
  }
  if (id.startsWith('s:')) {
    await ensureInjected(tab.id).catch(() => {});
    chrome.tabs.sendMessage(tab.id, { type: 'insertSnippet', id: id.slice(2) }, { frameId: info.frameId || 0 }).catch(() => {});
  }
});

// ------------------------------------------------------------------ keyboard command
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'quick-search') return;
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^(https?|file):/.test(tab.url || '')) {
    if (tab && tab.url && tab.url.startsWith(chrome.runtime.getURL(''))) chrome.tabs.sendMessage(tab.id, { type: 'openQuickSearch' }).catch(() => {});
    return;
  }
  await ensureInjected(tab.id).catch(() => {});
  chrome.tabs.sendMessage(tab.id, { type: 'openQuickSearch' }).catch(() => {});
});

// ------------------------------------------------------------------ messages
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return;
  switch (msg.type) {
    case 'readClipboard':
      offscreenCall({ type: 'read' }).then((r) => sendResponse(r || { text: '' }), () => sendResponse({ text: '' }));
      return true;
    case 'writeClipboard':
      offscreenCall({ type: 'write', text: msg.text, html: msg.html }).then((r) => sendResponse(r || { ok: false }), () => sendResponse({ ok: false }));
      return true;
    case 'recordUse':
      recordUse(msg.id, msg.chars || 0);
      break;
    case 'editableFocused':
      if (sender.tab) chrome.storage.session.set({ ['focus:' + sender.tab.id]: { frameId: sender.frameId || 0, t: Date.now() } }).catch(() => {});
      break;
    case 'popupInsert':
      popupInsert(msg.tabId, msg.id).then(sendResponse, () => sendResponse({ ok: false }));
      return true;
    case 'syncNow':
      pushSync(true).then(() => pullSync()).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message }));
      return true;
    case 'findCaseNumber':
      findCaseNumberInTabs(msg.pattern, sender.tab && sender.tab.id).then(sendResponse, () => sendResponse({ number: '' }));
      return true;
    case 'nativeStatus':
      native('ping').then(async (r) => {
        const { nativeStatus: last = {} } = await chrome.storage.local.get('nativeStatus');
        await chrome.storage.local.set({ nativeStatus: Object.assign({}, last, { missing: !!r.missing, pingedAt: Date.now() }) });
        sendResponse(r);
      });
      return true;
    case 'installUpdate':
      nativeUpdate('manual').then(sendResponse);
      return true;
    case 'checkUpdate':
      checkForUpdate(true).then(sendResponse, (e) => sendResponse({ error: e.message }));
      return true;
    case 'openShortcuts':
      chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
      break;
  }
});

async function popupInsert(tabId, id) {
  await ensureInjected(tabId).catch(() => {});
  const key = 'focus:' + tabId;
  const s = await chrome.storage.session.get(key).catch(() => ({}));
  const frameId = s[key] ? s[key].frameId : 0;
  await new Promise((r) => setTimeout(r, 120)); // let the popup close so the page regains focus
  return chrome.tabs.sendMessage(tabId, { type: 'insertSnippet', id }, { frameId });
}

// ------------------------------------------------------------------ offscreen clipboard
let creatingOffscreen = null;
async function ensureOffscreen() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctxs.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({ url: 'offscreen.html', reasons: ['CLIPBOARD'], justification: 'Read and write the clipboard for {clipboard} snippets and copy actions.' })
      .finally(() => { creatingOffscreen = null; });
  }
  await creatingOffscreen;
}
async function offscreenCall(msg) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage(Object.assign({ target: 'offscreen' }, msg));
}

// ------------------------------------------------------------------ stats
let statsChain = Promise.resolve();
function recordUse(id, chars) {
  statsChain = statsChain.then(async () => {
    const { stats } = await chrome.storage.local.get('stats');
    const st = stats || Store.emptyStats();
    st.total = (st.total || 0) + 1;
    st.chars = (st.chars || 0) + chars;
    st.perSnippet = st.perSnippet || {};
    const p = st.perSnippet[id] || { uses: 0, chars: 0, last: 0 };
    p.uses++;
    p.chars += chars;
    p.last = Date.now();
    st.perSnippet[id] = p;
    st.daily = st.daily || {};
    const day = new Date().toISOString().slice(0, 10);
    st.daily[day] = (st.daily[day] || 0) + 1;
    const keys = Object.keys(st.daily).sort();
    while (keys.length > 120) delete st.daily[keys.shift()];
    await chrome.storage.local.set({ stats: st });
  }).catch((e) => console.warn('stats', e));
}

// ------------------------------------------------------------------ chrome.storage.sync (chunked)
const CHUNK = 3000;
const MAX_SYNC = 95000;
let syncTimer = null;
let applyingSync = false;
function scheduleSyncPush() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => pushSync(false).catch((e) => console.warn('sync push', e)), 3000);
}
async function pushSync(force) {
  const d = await chrome.storage.local.get(['snippets', 'folders', 'settings', 'rmas', 'dataUpdated', 'lastSynced']);
  const settings = Store.normalizeSettings(d.settings);
  if (!settings.syncEnabled) return;
  if (!force && d.lastSynced && d.dataUpdated && d.lastSynced >= d.dataUpdated) return;
  const updated = d.dataUpdated || Date.now();
  const syncSettings = Object.assign({}, settings);
  const payload = JSON.stringify({ snippets: d.snippets || [], folders: d.folders || [], settings: syncSettings, rmas: d.rmas || [], updated });
  if (payload.length > MAX_SYNC) {
    await chrome.storage.local.set({ syncStatus: { ok: false, at: Date.now(), msg: `Too large for Chrome sync (${Math.round(payload.length / 1024)} KB of ~95 KB). Use export/import instead.` } });
    return;
  }
  const items = { jk_meta: { n: Math.ceil(payload.length / CHUNK), updated, size: payload.length } };
  for (let i = 0; i * CHUNK < payload.length; i++) items['jk_' + i] = payload.slice(i * CHUNK, (i + 1) * CHUNK);
  const old = await chrome.storage.sync.get(null);
  const stale = Object.keys(old).filter((k) => /^jk_\d+$/.test(k) && !(k in items));
  await chrome.storage.sync.set(items);
  if (stale.length) await chrome.storage.sync.remove(stale);
  await chrome.storage.local.set({ lastSynced: updated, syncStatus: { ok: true, at: Date.now(), msg: `Synced ${Math.round(payload.length / 1024)} KB` } });
}
async function pullSync() {
  const local = await chrome.storage.local.get(['settings', 'dataUpdated']);
  if (!Store.normalizeSettings(local.settings).syncEnabled) return;
  const all = await chrome.storage.sync.get(null);
  const meta = all.jk_meta;
  if (!meta || !(meta.updated > (local.dataUpdated || 0))) return;
  let json = '';
  for (let i = 0; i < meta.n; i++) {
    if (typeof all['jk_' + i] !== 'string') return;
    json += all['jk_' + i];
  }
  let data;
  try { data = JSON.parse(json); } catch (e) { return; }
  applyingSync = true;
  try {
    await chrome.storage.local.set({
      snippets: data.snippets || [], folders: data.folders || [], rmas: data.rmas || [],
      settings: Store.normalizeSettings(Object.assign({}, data.settings, { syncEnabled: true })),
      dataUpdated: meta.updated, lastSynced: meta.updated,
      syncStatus: { ok: true, at: Date.now(), msg: 'Pulled latest snippets from another device' },
    });
  } finally {
    setTimeout(() => { applyingSync = false; }, 500);
  }
}

// ------------------------------------------------------------------ update checker
// Copies installed from the Chrome Web Store update themselves. Unpacked copies can't, so we check the
// GitHub releases of UPDATE_REPO and show a badge + popup banner when a newer version is out.
const UPDATE_REPO = 'mhdtech1/jotkey';
const fromStore = () => !!chrome.runtime.getManifest().update_url;
function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}
async function checkForUpdate(manual) {
  const current = chrome.runtime.getManifest().version;
  if (fromStore() && !manual) return { current, store: true };
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'No releases published yet' : 'GitHub returned ' + res.status);
    const rel = await res.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const asset = (rel.assets || []).find((a) => /\.zip$/i.test(a.name));
    const info = { current, latest, available: newer(latest, current), page: rel.html_url, zip: asset ? asset.browser_download_url : rel.html_url, notes: (rel.body || '').slice(0, 1500), checkedAt: Date.now() };
    await chrome.storage.local.set({ updateInfo: info });
    chrome.action.setBadgeText({ text: info.available ? 'NEW' : '' });
    if (info.available && !manual) nativeUpdate('new-release');
    if (info.available) chrome.action.setBadgeBackgroundColor({ color: '#5b61f0' });
    return info;
  } catch (e) {
    const info = { current, error: e.message, checkedAt: Date.now() };
    await chrome.storage.local.set({ updateInfo: info });
    return info;
  }
}
// When a newer version lands in this unpacked folder, switch to it, but only while you're not using
// the computer (no keyboard or mouse for a minute), so Jotkey never restarts in the middle of typing.
const IDLE_SECONDS = 60;
chrome.idle.setDetectionInterval(IDLE_SECONDS);
async function checkDiskVersion(force) {
  if (fromStore()) return;
  try {
    const res = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const onDisk = (await res.json()).version;
    if (!newer(onDisk, chrome.runtime.getManifest().version)) return;
    const state = force ? 'idle' : await chrome.idle.queryState(IDLE_SECONDS);
    if (state !== 'active') chrome.runtime.reload();
  } catch (e) { /* files mid-copy; try again next minute */ }
}
chrome.idle.onStateChanged.addListener((state) => { if (state !== 'active') checkDiskVersion(); });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'update-check') checkForUpdate();
  if (a.name === 'disk-check') checkDiskVersion();
});

// ------------------------------------------------------------------ Salesforce case numbers
// Fallback for {site: casenumber} when the current page doesn't show one (e.g. writing in Outlook or
// Gmail): look at the titles of open Salesforce tabs, most recently used first.
const SF_HOST = /(^|\.)(salesforce\.com|force\.com|salesforce-setup\.com|cloudforce\.com)$/i;
async function findCaseNumberInTabs(pattern, exceptTabId) {
  let num;
  try { num = new RegExp(pattern || '\\d{8}').source; } catch (e) { num = '\\d{8}'; }
  const re = new RegExp('(?:^|[^\\w])(' + num + ')(?![\\w])');
  const tabs = (await chrome.tabs.query({}))
    .filter((t) => t.id !== exceptTabId && t.url && t.title)
    .filter((t) => { try { return SF_HOST.test(new URL(t.url).hostname); } catch (e) { return false; } })
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  for (const t of tabs) {
    if (!/\bcase\b/i.test(t.title)) continue;
    const m = re.exec(t.title);
    if (m) return { number: m[1], from: t.title };
  }
  return { number: '' };
}

// ------------------------------------------------------------------ native updater
// updater/install-*.{ps1,sh} registers a native messaging host that runs the updater script.
// Asking it to update when Chrome starts means a restart is enough to get the newest release.
const NATIVE_HOST = 'com.jotkey.updater';
function native(action) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, { action }, (r) => {
        const err = chrome.runtime.lastError;
        resolve(err ? { missing: true, error: err.message } : r || { missing: true, error: 'No reply' });
      });
    } catch (e) { resolve({ missing: true, error: e.message }); }
  });
}
let nativeBusy = null;
function nativeUpdate(reason) {
  if (fromStore()) return Promise.resolve({ store: true });
  if (nativeBusy) return nativeBusy;
  nativeBusy = (async () => {
    const r = await native('update');
    await chrome.storage.local.set({ nativeStatus: Object.assign({}, r, { at: Date.now(), reason }) });
    if (r && r.updated) {
      chrome.action.setBadgeText({ text: '' });
      // Right after Chrome starts, or when asked to, switch now; otherwise wait until you're idle.
      setTimeout(() => checkDiskVersion(reason === 'chrome-start' || reason === 'manual'), 300);
    }
    return r;
  })().finally(() => { nativeBusy = null; });
  return nativeBusy;
}

// Notice "Updated to …" for the popup: compare with the last version that ran (doesn't rely on
// runtime.onInstalled, which isn't always delivered).
chrome.storage.local.get('lastRunVersion').then(async ({ lastRunVersion }) => {
  const v = chrome.runtime.getManifest().version;
  if (lastRunVersion === v) return;
  const set = { lastRunVersion: v };
  if (lastRunVersion && newer(v, lastRunVersion)) set.justUpdated = { from: lastRunVersion, to: v, at: Date.now() };
  await chrome.storage.local.set(set);
}).catch(() => {});

// Once per browser session (session storage is wiped whenever Chrome starts), ask the helper to
// install any new release. Doesn't depend on runtime.onStartup, which isn't always delivered.
chrome.storage.session.get('startupUpdateChecked').then((d) => {
  if (d.startupUpdateChecked) return;
  chrome.storage.session.set({ startupUpdateChecked: Date.now() });
  nativeUpdate('chrome-start');
}).catch(() => {});

// ------------------------------------------------------------------ RMA tracker
// Right-click > "Add tracking number to RMA tracker": picks the tracking number out of the selection
// and records it with the case number of the page it came from.
function trackingFromSelection(text) {
  const T = self.SB.Tracking;
  const whole = T.normalize(text);
  if (T.detect(whole)) return whole;
  const tokens = String(text).toUpperCase().match(/[0-9A-Z]{10,34}|\d{4}(?: \d{4}){2,5}(?: \d{1,4})?/g) || [];
  for (const tok of tokens) if (T.detect(tok)) return T.normalize(tok);
  return null;
}
async function addRmaFromSelection(info, tab) {
  const toastTab = (text) => tab && chrome.tabs.sendMessage(tab.id, { type: 'jotkeyToast', text }, { frameId: 0 }).catch(() => {});
  const tracking = trackingFromSelection(info.selectionText || '');
  if (tab) await ensureInjected(tab.id).catch(() => {});
  if (!tracking) return toastTab('That doesn’t look like a tracking number. You can still add it in Jotkey › RMA tracker.');
  let caseInfo = {};
  if (tab) caseInfo = (await chrome.tabs.sendMessage(tab.id, { type: 'caseInfo' }, { frameId: 0 }).catch(() => null)) || {};
  let caseUrl = '';
  try { if (tab && SF_HOST.test(new URL(tab.url).hostname)) caseUrl = tab.url; } catch (e) { /* ignore */ }
  const { rma, existed } = await self.SB.Tracking.addRma({ tracking, caseNumber: caseInfo.caseNumber || '', caseUrl });
  const T = self.SB.Tracking;
  toastTab(existed
    ? `${T.label(rma.carrier)} ${rma.tracking} is already in your RMA tracker${rma.caseNumber ? ' (case ' + rma.caseNumber + ')' : ''}.`
    : `Added ${T.label(rma.carrier)} ${rma.tracking} to your RMA tracker${rma.caseNumber ? ' for case ' + rma.caseNumber : ''}.`);
}
