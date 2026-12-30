/* Toolbar popup: search, insert, copy, per-site toggle. */
(async function () {
  'use strict';
  const E = SB.Engine, Store = SB.Store;
  const $ = (s) => document.querySelector(s);
  const data = await Store.loadAll();
  const testTab = new URLSearchParams(location.search).get('tabId'); // lets the dashboard/tests inspect a specific tab
  const [tab] = testTab ? [await chrome.tabs.get(+testTab)] : await chrome.tabs.query({ active: true, currentWindow: true });
  let host = '';
  try { const u = new URL(tab.url); if (/^https?:|^file:/.test(u.protocol)) host = u.hostname || 'local files'; } catch (e) { /* ignore */ }
  const s = data.settings;
  if (s.theme === 'light' || s.theme === 'dark') document.documentElement.setAttribute('data-theme', s.theme);

  const off = new Set(data.folders.filter((f) => f.disabled).map((f) => f.id));
  const plainOf = (x) => (x.type === 'rich' ? E.htmlToText(x.content) : x.content).replace(/\s+/g, ' ');
  let items = [], active = 0;

  function note(msg) {
    const n = $('#note');
    n.textContent = msg;
    n.hidden = !msg;
  }
  function draw() {
    const terms = $('#q').value.toLowerCase().split(/\s+/).filter(Boolean);
    items = data.snippets
      .filter((x) => !off.has(x.folderId))
      .filter((x) => { const hay = (x.name + ' ' + (x.shortcut || '') + ' ' + plainOf(x)).toLowerCase(); return terms.every((t) => hay.includes(t)); })
      .map((x) => ({ x, score: ((data.stats.perSnippet[x.id] || {}).uses || 0) + (terms[0] && (x.shortcut || '').toLowerCase().startsWith(terms[0]) ? 1e4 : 0) }))
      .sort((a, b) => b.score - a.score || a.x.name.localeCompare(b.x.name))
      .slice(0, 60)
      .map((o) => o.x);
    active = Math.min(active, Math.max(0, items.length - 1));
    const list = $('#list');
    list.innerHTML = '';
    if (!items.length) { list.innerHTML = '<div class="empty">No snippets found</div>'; return; }
    items.forEach((x, i) => {
      const row = document.createElement('div');
      row.className = 'item' + (i === active ? ' active' : '');
      row.setAttribute('role', 'option');
      row.innerHTML = '<span class="nm"></span><span class="sc"></span><button class="cp" title="Copy to clipboard">Copy</button><span class="pv"></span>';
      row.querySelector('.nm').textContent = x.name;
      row.querySelector('.sc').textContent = x.shortcut || '';
      row.querySelector('.pv').textContent = plainOf(x).slice(0, 120);
      row.querySelector('.cp').addEventListener('click', (e) => { e.stopPropagation(); copy(x); });
      row.addEventListener('click', () => insert(x));
      list.append(row);
    });
  }
  async function insert(x) {
    if (!host) return copy(x);
    chrome.runtime.sendMessage({ type: 'popupInsert', tabId: tab.id, id: x.id });
    window.close();
  }
  async function copy(x) {
    const getSnippet = (sc) => data.snippets.find((y) => (y.shortcut || '').toLowerCase() === String(sc).trim().toLowerCase());
    const prep = E.prepare(x.content, x.type === 'rich');
    const analysis = E.analyze(prep.tree, getSnippet);
    let clipboard = '';
    if (analysis.clipboard) { try { clipboard = await navigator.clipboard.readText(); } catch (e) { /* ignore */ } }
    const out = E.render(prep.tree, { now: new Date(), isHtml: prep.isHtml, fields: analysis.fields, getSnippet, userVars: data.settings.userVars, clipboard, site: (k) => (k === 'url' ? tab.url : k === 'title' ? tab.title : k === 'domain' ? host : '') });
    const html = x.type === 'rich' ? E.stripMarkers(out) : null;
    const text = E.stripMarkers(x.type === 'rich' ? E.htmlToText(out) : out);
    try {
      const parts = { 'text/plain': new Blob([text], { type: 'text/plain' }) };
      if (html) parts['text/html'] = new Blob([html], { type: 'text/html' });
      await navigator.clipboard.write([new ClipboardItem(parts)]);
    } catch (e) {
      await navigator.clipboard.writeText(text);
    }
    chrome.runtime.sendMessage({ type: 'recordUse', id: x.id, chars: text.length });
    note(analysis.hasForm ? `Copied “${x.name}” with default field values.` : `Copied “${x.name}”.`);
  }

  $('#q').addEventListener('input', () => { active = 0; draw(); });
  $('#q').addEventListener('keydown', (e) => {
    const rows = document.querySelectorAll('.item');
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) (e.ctrlKey || e.metaKey ? copy : insert)(items[active]); return; }
    else return;
    rows.forEach((r, i) => r.classList.toggle('active', i === active));
    if (rows[active]) rows[active].scrollIntoView({ block: 'nearest' });
  });

  const en = $('#en');
  en.checked = s.enabled;
  en.addEventListener('change', async () => {
    s.enabled = en.checked;
    await chrome.storage.local.set({ settings: s, dataUpdated: Date.now() });
    note(s.enabled ? 'Jotkey is on.' : 'Jotkey is paused everywhere.');
  });
  const siteBtn = $('#site');
  function drawSite() {
    if (!host) { siteBtn.hidden = true; return; }
    const blocked = Store.isExcluded(s, tab.url);
    siteBtn.textContent = blocked ? `Enable on ${host}` : `Disable on ${host}`;
  }
  siteBtn.addEventListener('click', async () => {
    if (Store.isExcluded(s, tab.url)) {
      s.excludedSites = s.excludedSites.filter((p) => !(host === p || host.endsWith('.' + p) || Store.isExcluded({ excludedSites: [p] }, tab.url)));
      note(`Jotkey is on for ${host}.`);
    } else {
      s.excludedSites.push(host);
      note(`Jotkey won't expand shortcuts on ${host}.`);
    }
    await chrome.storage.local.set({ settings: s, dataUpdated: Date.now() });
    drawSite();
  });
  $('#dash').addEventListener('click', () => { chrome.runtime.openOptionsPage(); window.close(); });
  $('#new').addEventListener('click', () => { chrome.tabs.create({ url: chrome.runtime.getURL('options.html#new') }); window.close(); });
  drawSite();
  draw();
  checkPage();
  scanPage();

  // Tracking numbers on the current page (e.g. a Salesforce case), one click to add to the RMA tracker.
  async function scanPage() {
    if (!host) return;
    const T = SB.Tracking;
    const r = await Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: 'scanTracking' }, { frameId: 0 }).catch(() => null),
      new Promise((res) => setTimeout(() => res(null), 2500)),
    ]);
    if (!r || !r.found || !r.found.length) return;
    const { rmas = [] } = await chrome.storage.local.get('rmas');
    const esc = E.escapeHtml;
    const el = $('#rmaScan');
    const sfCase = /(^|\.)(salesforce\.com|force\.com|salesforce-setup\.com|cloudforce\.com)$/i.test(host);
    el.innerHTML = `<div class="rs-hd"><span>📦 Tracking numbers${r.caseNumber ? ` <span class="muted">· case ${esc(r.caseNumber)}</span>` : ' on this page'}</span><a href="#" id="rs-open">Open tracker</a></div>`;
    for (const f of r.found.slice(0, 6)) {
      const row = document.createElement('div');
      row.className = 'rs-row';
      row.innerHTML = `<span class="rs-c">${esc(f.label)}</span><span class="rs-n" title="${esc(f.number)}">${esc(f.number)}</span>`;
      if (rmas.some((x) => x.tracking === f.number)) {
        row.insertAdjacentHTML('beforeend', '<span class="rs-done">Tracked ✓</span>');
      } else {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = 'Add to RMAs';
        b.onclick = async () => {
          b.disabled = true;
          await T.addRma({ tracking: f.number, carrier: f.carrier, caseNumber: r.caseNumber || '', caseUrl: sfCase ? tab.url : '' });
          b.replaceWith(Object.assign(document.createElement('span'), { className: 'rs-done', textContent: 'Added ✓' }));
        };
        row.append(b);
      }
      el.append(row);
    }
    $('#rs-open').onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('options.html#rmas') }); window.close(); };
    el.hidden = false;
  }
  showUpdate();

  async function showUpdate() {
    const esc = E.escapeHtml;
    const el = $('#update');
    if (chrome.runtime.getManifest().update_url) return; // Chrome Web Store installs update themselves
    const { updateInfo: u, justUpdated: j, nativeStatus: ns, autoUpdateNudgeHidden = 0 } =
      await chrome.storage.local.get(['updateInfo', 'justUpdated', 'nativeStatus', 'autoUpdateNudgeHidden']);
    // 1. Just updated: say so once.
    if (j && !j.seen && Date.now() - j.at < 3 * 864e5) {
      el.innerHTML = `✓ <b>Jotkey updated to ${esc(j.to)}</b> <a href="https://github.com/mhdtech1/jotkey/releases/tag/v${esc(j.to)}" target="_blank">What's new</a>`;
      el.hidden = false;
      chrome.storage.local.set({ justUpdated: Object.assign({}, j, { seen: true }) });
      return;
    }
    const autoOn = ns && ns.missing === false;
    if (autoOn) return; // updates install themselves; nothing for you to do
    // 2. Not set up: nudge (hidden for two weeks after "Not now").
    if (ns && ns.missing && Date.now() - autoUpdateNudgeHidden > 14 * 864e5) {
      el.innerHTML = `<b>Keep Jotkey up to date automatically</b><br>One-time, 30-second setup.
        <div class="up-actions"><button class="btn primary" id="up-setup">Set up</button><button class="btn" id="up-later">Not now</button></div>`;
      el.hidden = false;
      $('#up-setup').onclick = () => { chrome.tabs.create({ url: chrome.runtime.getURL('options.html#autoupdate') }); window.close(); };
      $('#up-later').onclick = () => { chrome.storage.local.set({ autoUpdateNudgeHidden: Date.now() }); el.hidden = true; };
      return;
    }
    // 3. A new version is out and has to be installed by hand.
    if (u && u.available) {
      el.innerHTML = `<b>Jotkey ${esc(u.latest)} is out</b> (you have ${esc(u.current)}). <a href="${esc(u.zip)}" target="_blank">Download</a> · <a href="${esc(u.page)}" target="_blank">What's new</a><br>
        Or <a href="#" id="up-setup2">set up automatic updates</a> and never do this by hand again.`;
      el.hidden = false;
      $('#up-setup2').onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('options.html#autoupdate') }); window.close(); };
    }
  }

  // Tell the user whether shortcuts will expand on this tab, and if not, why.
  async function checkPage() {
    const el = $('#status');
    const show = (html, ok) => { el.innerHTML = '<span>' + html + '</span>'; el.className = 'status ' + (ok ? 'ok' : 'bad'); el.hidden = false; };
    const esc = E.escapeHtml;
    const withShortcut = data.snippets.filter((x) => (x.shortcut || '').trim() && !off.has(x.folderId)).length;
    if (!host) return show('Shortcuts can’t run on this page (Chrome blocks extensions on its own pages and the Web Store). You can still copy snippets from the list below.');
    if (/^docs\.google\.com$/.test(host) && /^\/(document|spreadsheets|presentation)\//.test(new URL(tab.url).pathname)) {
      return show('Google Docs, Sheets and Slides draw their own text, so shortcuts can’t expand here. Click a snippet’s <b>Copy</b> button, then paste with Ctrl+V.');
    }
    if (!s.enabled) return show('Jotkey is paused everywhere. Turn on the switch above to use shortcuts.');
    if (Store.isExcluded(s, tab.url)) return show(`Jotkey is turned off on ${esc(host)}. Use the link at the bottom to turn it back on.`);
    if (!withShortcut) return show('None of your snippets has a shortcut yet. Open the <b>Dashboard</b>, pick a snippet and fill in its Shortcut box (for example <code>/sig</code>).');
    const ping = () => Promise.race([
      chrome.tabs.sendMessage(tab.id, { type: 'pingJotkey' }, { frameId: 0 }).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 600)),
    ]);
    let r = await ping();
    if (!r) {
      // The page was opened before Jotkey was installed or updated: start it now.
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/storage.js', 'src/engine.js', 'src/formui.js', 'src/tracking.js', 'src/content.js'] });
        await new Promise((res) => setTimeout(res, 150));
        r = await ping();
      } catch (e) { r = null; }
      if (r) return show(`Jotkey has been started on this page. Your ${withShortcut} shortcut${withShortcut === 1 ? '' : 's'} work here now.`, true);
      const fileHint = tab.url.startsWith('file:') ? ' For files on your computer, also turn on “Allow access to file URLs” for Jotkey in chrome://extensions.' : '';
      el.hidden = false;
      show(`Jotkey isn’t running on this page yet. <button id="reloadTab">Refresh the page</button> and try again.${fileHint}`);
      $('#reloadTab').onclick = () => { chrome.tabs.reload(tab.id); window.close(); };
      return;
    }
    show(`Active on this page · ${withShortcut} shortcut${withShortcut === 1 ? '' : 's'} ready. Type one in any text box.`, true);
  }
})();
