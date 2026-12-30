/* Jotkey dashboard. */
(function () {
  'use strict';
  const E = SB.Engine;
  const Store = SB.Store;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = E.escapeHtml;

  const S = {
    snippets: [], folders: [], settings: Store.normalizeSettings({}), stats: Store.emptyStats(),
    view: 'empty', selId: null, folderId: null, query: '', collapsed: new Set(), welcome: false,
    rmas: [], rmaFilter: 'open', rmaQuery: '',
  };
  try { S.collapsed = new Set(JSON.parse(localStorage.getItem('jk-collapsed') || '[]')); } catch (e) { /* ignore */ }

  const main = $('#main');
  const tree = $('#tree');

  // --------------------------------------------------------------- persistence
  let saveTimer = null;
  let lastWritten = '';
  function saveSoon(immediate) {
    setSaveState('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, immediate ? 0 : 350);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    lastWritten = JSON.stringify([S.snippets, S.folders]);
    await chrome.storage.local.set({ snippets: S.snippets, folders: S.folders, dataUpdated: Date.now() });
    setSaveState('Saved');
  }
  async function saveSettings() {
    await chrome.storage.local.set({ settings: S.settings, dataUpdated: Date.now() });
    applyTheme();
    toast('Settings saved');
  }
  function setSaveState(t) {
    const el = $('#saveState');
    if (el) el.textContent = t;
  }

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.stats) S.stats = ch.stats.newValue || Store.emptyStats();
    if (ch.rmas) {
      const next = ch.rmas.newValue || [];
      if (JSON.stringify(next) !== lastRmasWritten) {
        S.rmas = next;
        updateRmaCount();
        const busy = document.activeElement && document.activeElement.closest && document.activeElement.closest('#rma-form, .rma-tbl');
        if (S.view === 'rmas' && !busy) renderRmas();
      }
    }
    if (ch.settings) { S.settings = Store.normalizeSettings(ch.settings.newValue); applyTheme(); }
    if (ch.syncStatus && S.view === 'settings') renderSyncStatus(ch.syncStatus.newValue);
    if (ch.snippets || ch.folders) {
      const sn = ch.snippets ? ch.snippets.newValue || [] : S.snippets;
      const fo = ch.folders ? ch.folders.newValue || [] : S.folders;
      if (JSON.stringify([sn, fo]) === lastWritten) return;
      S.snippets = sn;
      S.folders = fo;
      renderTree();
      if (S.view === 'snippet' && !S.snippets.find((s) => s.id === S.selId)) show('empty');
      else if (S.view === 'snippet' && document.activeElement && !document.activeElement.closest('.editor-col')) renderMain();
    }
  });

  function applyTheme() {
    const t = S.settings.theme;
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    else document.documentElement.removeAttribute('data-theme');
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  // --------------------------------------------------------------- helpers
  const plainOf = (s) => (s.type === 'rich' ? E.htmlToText(s.content || '') : s.content || '');
  const sortedFolders = () => S.folders.slice().sort((a, b) => (a.order || 0) - (b.order || 0) || a.name.localeCompare(b.name));
  function ensureFolder() {
    if (!S.folders.length) S.folders.push({ id: Store.uid('f_'), name: 'My snippets', disabled: false, order: 0 });
    return S.folders[0];
  }
  function getSnippetByShortcut(sc) {
    const k = String(sc || '').trim().toLowerCase();
    return S.snippets.find((s) => (s.shortcut || '').trim().toLowerCase() === k) || null;
  }
  function fmtTime(t) {
    if (!t) return 'never';
    const d = new Date(t);
    const diff = Date.now() - t;
    if (diff < 60e3) return 'just now';
    if (diff < 3600e3) return Math.floor(diff / 60e3) + ' min ago';
    if (diff < 864e5) return Math.floor(diff / 3600e3) + ' h ago';
    return E.formatDate(d, 'MMM D, YYYY');
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function uniqueShortcut(base) {
    let sc = base, i = 2;
    while (getSnippetByShortcut(sc)) sc = base + i++;
    return sc;
  }

  // --------------------------------------------------------------- tree
  function renderTree() {
    const q = S.query.toLowerCase().trim();
    const terms = q.split(/\s+/).filter(Boolean);
    const match = (s) => {
      if (!terms.length) return true;
      const hay = (s.name + ' ' + (s.shortcut || '') + ' ' + plainOf(s)).toLowerCase();
      return terms.every((t) => hay.includes(t));
    };
    tree.innerHTML = '';
    let shown = 0;
    for (const f of sortedFolders()) {
      const items = S.snippets.filter((s) => s.folderId === f.id).sort((a, b) => a.name.localeCompare(b.name));
      const vis = items.filter(match);
      if (terms.length && !vis.length) continue;
      shown += vis.length;
      const wrap = document.createElement('div');
      wrap.className = 'folder' + (S.collapsed.has(f.id) && !terms.length ? ' collapsed' : '') + (f.disabled ? ' disabled' : '');
      const row = document.createElement('div');
      row.className = 'f-row' + (S.view === 'folder' && S.folderId === f.id ? ' active' : '');
      row.innerHTML = `<span class="caret">▾</span><span class="fname"></span>${f.disabled ? '<span class="off">off</span>' : ''}<span class="count">${items.length}</span>`;
      row.querySelector('.fname').textContent = f.name;
      row.querySelector('.caret').addEventListener('click', (e) => {
        e.stopPropagation();
        if (S.collapsed.has(f.id)) S.collapsed.delete(f.id); else S.collapsed.add(f.id);
        localStorage.setItem('jk-collapsed', JSON.stringify([...S.collapsed]));
        wrap.classList.toggle('collapsed');
      });
      row.addEventListener('click', () => { S.folderId = f.id; show('folder'); });
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop');
        const sn = S.snippets.find((s) => s.id === e.dataTransfer.getData('text/x-jotkey'));
        if (sn && sn.folderId !== f.id) {
          sn.folderId = f.id;
          sn.updatedAt = Date.now();
          saveSoon(true);
          renderTree();
          if (S.view === 'snippet' && S.selId === sn.id) $('#f-folder').value = f.id;
          toast(`Moved to ${f.name}`);
        }
      });
      wrap.append(row);
      const list = document.createElement('div');
      list.className = 's-list';
      for (const s of vis) {
        const r = document.createElement('div');
        r.className = 's-row' + (S.view === 'snippet' && S.selId === s.id ? ' active' : '');
        r.draggable = true;
        r.dataset.id = s.id;
        r.innerHTML = '<span class="nm"></span><span class="chip"></span>';
        r.querySelector('.nm').textContent = s.name || 'Untitled';
        const chip = r.querySelector('.chip');
        if (s.shortcut) chip.textContent = s.shortcut; else chip.remove();
        r.addEventListener('click', () => openSnippet(s.id));
        r.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/x-jotkey', s.id));
        list.append(r);
      }
      wrap.append(list);
      tree.append(wrap);
    }
    if (!tree.children.length) tree.innerHTML = `<div class="tree-empty">${terms.length ? 'No matches' : 'No snippets yet'}</div>`;
    $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === S.view));
    return shown;
  }
  function updateTreeRow(sn) {
    const r = tree.querySelector(`.s-row[data-id="${CSS.escape(sn.id)}"]`);
    if (!r) return renderTree();
    r.querySelector('.nm').textContent = sn.name || 'Untitled';
    let chip = r.querySelector('.chip');
    if (sn.shortcut) {
      if (!chip) { chip = document.createElement('span'); chip.className = 'chip'; r.append(chip); }
      chip.textContent = sn.shortcut;
    } else if (chip) chip.remove();
  }

  // --------------------------------------------------------------- routing
  function show(view) {
    S.view = view;
    location.hash = view === 'snippet' ? 's=' + S.selId : view === 'folder' ? 'f=' + S.folderId : view === 'empty' ? '' : view;
    renderTree();
    renderMain();
  }
  function openSnippet(id) {
    S.selId = id;
    show('snippet');
  }
  function renderMain() {
    previewUI = null;
    main.scrollTop = 0;
    switch (S.view) {
      case 'snippet': return renderSnippetEditor();
      case 'folder': return renderFolder();
      case 'settings': return renderSettings();
      case 'stats': return renderStats();
      case 'rmas': return renderRmas();
      case 'io': return renderIO();
      case 'help': return renderHelp();
      default: return renderEmpty();
    }
  }

  // --------------------------------------------------------------- empty / welcome
  function renderEmpty() {
    const k = navigator.platform.includes('Mac') ? '⌃⇧Space' : 'Ctrl+Shift+Space';
    main.innerHTML = `<div class="view">
      ${S.welcome ? `<div class="welcome"><h2>👋 Welcome to Jotkey</h2>
        <div>Type a shortcut anywhere on the web and it expands into a snippet.</div>
        <ol><li>Click <b>+ New snippet</b>, write some text and give it a shortcut like <code>/sig</code> — or bring your snippets over from <a href="#io">Import / Export</a>.</li><li>Type the shortcut in any text box (Gmail, a form, a chat).</li>
        <li>Press <kbd>${k}</kbd> to search all snippets, or right-click a text field.</li></ol></div>` : ''}
      <div class="empty-state"><div>
        <h1>Pick a snippet or make a new one</h1>
        <p>${S.snippets.length} snippets in ${S.folders.length} folders · ${S.stats.total || 0} expansions so far</p>
        <div class="row" style="justify-content:center"><button class="btn primary" id="es-new">+ New snippet</button><button class="btn" id="es-help">Command reference</button></div>
        <p class="muted" style="margin-top:22px">Quick search anywhere: <kbd>${k}</kbd> · Open popup: <kbd>Alt+Shift+J</kbd></p>
      </div></div></div>`;
    $('#es-new').onclick = () => newSnippet();
    $('#es-help').onclick = () => show('help');
  }

  // --------------------------------------------------------------- snippet editor
  const INSERTS = [
    ['Forms', [
      ['Text field', 'A single-line fill-in box', '{formtext: name=Name; default=}'],
      ['Paragraph field', 'A multi-line text box', '{formparagraph: name=Details; rows=3}'],
      ['Dropdown menu', 'Pick one option', '{formmenu: Option A; Option B; Option C; name=Choice}'],
      ['Multi-select', 'Pick several options', '{formmenu: Red; Green; Blue; name=Colors; multiple=yes}'],
      ['Toggle section', 'Optional text the user can include', '{formtoggle: name=Include extra; default=yes}Optional text here{endformtoggle}'],
      ['Date picker', 'Choose a date, formatted for you', '{formdate: name=Date; format=MMMM D, YYYY}'],
    ]],
    ['Dynamic', [
      ['Date / time', 'Current date, any format', '{time: MMMM D, YYYY}'],
      ['Relative date', 'e.g. 3 business days from now', '{time: dddd, MMM D; shift=+3BD}'],
      ['Clipboard', 'Whatever you last copied', '{clipboard}'],
      ['Cursor position', 'Where the caret lands after inserting', '{cursor}'],
      ['Page info', 'Title, URL, domain, selection…', '{site: title}'],
      ['Page element text', 'Read text using a CSS selector', '{site: text; selector=h1}'],
      ['Salesforce case number', 'From the open case (asks if none is found)', '{site: casenumber; ask=yes}'],
      ['RMA tracking number', "The case's tracking number from the RMA tracker", 'Return tracking ({rma: carrier}): {rma: tracking}\nTrack it here: {rma: link}'],
      ['Your info', 'Name/email/etc. from Settings', '{user: name}'],
      ['Random choice', 'Pick one at random', '{random: Option 1; Option 2; Option 3}'],
    ]],
    ['Logic & formulas', [
      ['Formula', 'Calculate a value', '{=upper(Name)}'],
      ['Variable', 'Store a value without output', '{total = 2 * 21}'],
      ['If / else', 'Conditional text', '{if: Choice = "Option A"}Text for A{elseif: Choice = "Option B"}Text for B{else}Otherwise{endif}'],
      ['Repeat', 'Repeat text N times or for each item', '{repeat: for item in split("a, b, c")}• {=item}\n{endrepeat}'],
      ['Import snippet', 'Embed another snippet by shortcut', '{import: /sig}'],
      ['Note', 'Shown in the form only, never inserted', '{note}Reminder for yourself{endnote}'],
    ]],
    ['Automation', [
      ['Press key', 'Enter, Tab, arrows, shift+tab…', '{key: tab}'],
      ['Wait', 'Pause before the next step', '{wait: 0.5s}'],
      ['Click element', 'Click a button by CSS selector', '{click: button[type=submit]}'],
    ]],
    ['Media', [
      ['Link', 'A hyperlink', '{link: https://example.com}link text{endlink}'],
      ['Image', 'Insert an image by URL', '{image: https://example.com/logo.png; width=120}'],
    ]],
  ];

  let previewUI = null;
  let previewTimer = null;
  let editorRange = null;
  let clipboardPreview = null;

  function renderSnippetEditor() {
    const sn = S.snippets.find((s) => s.id === S.selId);
    if (!sn) return renderEmpty();
    const st = S.stats.perSnippet[sn.id] || {};
    main.innerHTML = `<div class="view"><div class="editor-wrap">
      <div class="editor-col">
        <div class="ed-head">
          <input id="f-name" class="title-input" placeholder="Snippet name" data-sb-ignore>
          <span id="saveState" class="save-state"></span>
          <button id="b-dup" class="btn ghost small" title="Duplicate">Duplicate</button>
          <button id="b-del" class="btn ghost small danger" title="Delete">Delete</button>
        </div>
        <div class="ed-meta">
          <label class="field"><span>Shortcut</span><input id="f-sc" placeholder="/shortcut" data-sb-ignore spellcheck="false" autocomplete="off"></label>
          <label class="field"><span>Folder</span><select id="f-folder"></select></label>
          <div class="field"><span>Format</span><div class="seg" id="f-type"><button data-type="rich">Rich text</button><button data-type="plain">Plain text</button></div></div>
        </div>
        <div id="sc-warn" class="warn" hidden></div>
        <div class="editor-box">
          <div class="toolbar">
            <span id="richTools" style="display:contents">
              <button class="tb" data-cmd="bold" title="Bold (Ctrl+B)"><b>B</b></button>
              <button class="tb" data-cmd="italic" title="Italic (Ctrl+I)"><i>I</i></button>
              <button class="tb" data-cmd="underline" title="Underline (Ctrl+U)"><u>U</u></button>
              <button class="tb" data-cmd="strikeThrough" title="Strikethrough"><s>S</s></button>
              <input type="color" id="tb-color" title="Text color" value="#d33a3a">
              <span class="sep"></span>
              <button class="tb" data-cmd="formatBlock:h3" title="Heading">H</button>
              <button class="tb" data-cmd="insertUnorderedList" title="Bulleted list">•≡</button>
              <button class="tb" data-cmd="insertOrderedList" title="Numbered list">1≡</button>
              <button class="tb" data-cmd="link" title="Insert link">🔗</button>
              <button class="tb" data-cmd="removeFormat" title="Clear formatting">⌫</button>
            </span>
            <span class="spacer"></span>
            <div class="dropdown"><button id="b-insert" class="btn primary small">{ } Insert dynamic ▾</button><div class="menu" id="insertMenu" hidden></div></div>
          </div>
          <div id="richEditor" class="rich" contenteditable="true" data-sb-ignore data-placeholder="Write your snippet… use “Insert dynamic” to add fields, dates and more."></div>
          <textarea id="plainEditor" class="plain" data-sb-ignore spellcheck="false" placeholder="Write your snippet…"></textarea>
        </div>
        <div class="ed-foot"><span>Used ${st.uses || 0} times</span><span>Last used ${fmtTime(st.last)}</span><span>Edited ${fmtTime(sn.updatedAt)}</span><span>${(st.chars || 0).toLocaleString()} characters saved</span></div>
      </div>
      <div class="preview-col">
        <div class="panel"><div class="panel-hd">Preview <span class="muted">fill in the fields like you would on a page</span></div><div id="pv-form" class="pv-form"></div></div>
        <div class="panel"><div class="panel-hd">Output <span class="muted">what gets inserted</span></div><div id="pv-out" class="pv-out"></div></div>
        <div class="panel"><div class="panel-hd">Try it <span class="muted">type the shortcut in either box</span></div>
          <textarea id="tryit" class="tryit" placeholder="Plain text box — type ${esc(sn.shortcut || '/shortcut')}…"></textarea>
          <div id="tryce" class="tryce" contenteditable="true" data-placeholder="Rich text box — type ${esc(sn.shortcut || '/shortcut')}…"></div>
        </div>
      </div></div></div>`;

    const name = $('#f-name'), sc = $('#f-sc'), folderSel = $('#f-folder'), rich = $('#richEditor'), plain = $('#plainEditor');
    name.value = sn.name || '';
    sc.value = sn.shortcut || '';
    folderSel.innerHTML = sortedFolders().map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
    folderSel.value = sn.folderId;
    setTypeUI(sn.type);
    if (sn.type === 'rich') rich.innerHTML = E.sanitizeHtml(sn.content || '');
    else plain.value = sn.content || '';
    setSaveState('');

    const touch = () => { sn.updatedAt = Date.now(); saveSoon(); };
    name.addEventListener('input', () => { sn.name = name.value; touch(); updateTreeRow(sn); });
    sc.addEventListener('input', () => {
      sn.shortcut = sc.value.replace(/\s+/g, '');
      if (sc.value !== sn.shortcut) sc.value = sn.shortcut;
      touch();
      updateTreeRow(sn);
      checkShortcut(sn);
      $('#tryit').placeholder = `Plain text box — type ${sn.shortcut || '/shortcut'}…`;
    });
    folderSel.addEventListener('change', () => { sn.folderId = folderSel.value; touch(); renderTree(); });
    rich.addEventListener('input', () => { sn.content = rich.innerHTML; touch(); schedulePreview(); });
    plain.addEventListener('input', () => { sn.content = plain.value; touch(); schedulePreview(); });
    rich.addEventListener('paste', (e) => {
      const html = e.clipboardData.getData('text/html');
      if (!html) return;
      e.preventDefault();
      document.execCommand('insertHTML', false, cleanPaste(html));
    });
    const saveRange = () => {
      const sel = getSelection();
      if (sel.rangeCount && rich.contains(sel.getRangeAt(0).startContainer)) editorRange = sel.getRangeAt(0).cloneRange();
    };
    rich.addEventListener('keyup', saveRange);
    rich.addEventListener('mouseup', saveRange);
    rich.addEventListener('blur', saveRange);

    $$('#f-type button').forEach((b) => b.addEventListener('click', () => {
      const t = b.dataset.type;
      if (t === sn.type) return;
      if (t === 'plain') {
        sn.content = E.htmlToText(rich.innerHTML);
        plain.value = sn.content;
      } else {
        sn.content = E.textToHtml(plain.value);
        rich.innerHTML = sn.content;
      }
      sn.type = t;
      setTypeUI(t);
      touch();
      schedulePreview(true);
    }));

    $$('.tb').forEach((b) => b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const cmd = b.dataset.cmd;
      rich.focus();
      if (cmd === 'link') {
        const url = prompt('Link URL', 'https://');
        if (url && /^(https?:|mailto:|tel:)/i.test(url)) document.execCommand('createLink', false, url);
      } else if (cmd.startsWith('formatBlock:')) {
        const tag = cmd.split(':')[1];
        const cur = document.queryCommandValue('formatBlock');
        document.execCommand('formatBlock', false, cur === tag ? 'div' : tag);
      } else document.execCommand(cmd);
      sn.content = rich.innerHTML;
      touch();
      schedulePreview();
    }));
    $('#tb-color').addEventListener('input', (e) => {
      rich.focus();
      if (editorRange) { const s = getSelection(); s.removeAllRanges(); s.addRange(editorRange); }
      document.execCommand('foreColor', false, e.target.value);
      sn.content = rich.innerHTML;
      touch();
    });

    // Insert menu
    const menu = $('#insertMenu');
    menu.innerHTML = INSERTS.map(([g, items]) => `<div class="grp">${g}</div>` + items.map(([t, d, tpl], i) =>
      `<button data-tpl="${esc(tpl)}"><b>${esc(t)}</b><span>${esc(d)}</span></button>`).join('')).join('');
    $('#b-insert').addEventListener('mousedown', (e) => { e.preventDefault(); menu.hidden = !menu.hidden; });
    menu.addEventListener('mousedown', (e) => e.preventDefault());
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tpl]');
      if (!b) return;
      menu.hidden = true;
      insertTemplate(sn, b.dataset.tpl);
    });
    document.addEventListener('mousedown', closeMenuOutside, true);

    $('#b-dup').onclick = () => {
      const copy = Object.assign({}, sn, { id: Store.uid('s_'), name: sn.name + ' (copy)', shortcut: sn.shortcut ? uniqueShortcut(sn.shortcut + '-copy') : '', createdAt: Date.now(), updatedAt: Date.now() });
      S.snippets.push(copy);
      saveSoon(true);
      openSnippet(copy.id);
      toast('Duplicated');
    };
    $('#b-del').onclick = () => {
      if (!confirm(`Delete “${sn.name}”? This can't be undone.`)) return;
      S.snippets = S.snippets.filter((s) => s.id !== sn.id);
      saveSoon(true);
      show('empty');
      toast('Snippet deleted');
    };

    checkShortcut(sn);
    schedulePreview(true);
    if (!sn.name) name.focus();
  }
  function closeMenuOutside(e) {
    const m = $('#insertMenu');
    if (!m) { document.removeEventListener('mousedown', closeMenuOutside, true); return; }
    if (!e.target.closest('.dropdown')) m.hidden = true;
  }
  function setTypeUI(t) {
    $$('#f-type button').forEach((b) => b.classList.toggle('on', b.dataset.type === t));
    $('#richEditor').hidden = t !== 'rich';
    $('#plainEditor').hidden = t === 'rich';
    $('#richTools').style.display = t === 'rich' ? 'contents' : 'none';
  }
  function cleanPaste(html) {
    const t = document.createElement('template');
    t.innerHTML = E.sanitizeHtml(html.replace(/<!--[\s\S]*?-->/g, ''));
    t.content.querySelectorAll('*').forEach((el) => {
      el.removeAttribute('class');
      el.removeAttribute('id');
      const st = el.getAttribute('style');
      if (st) {
        const keep = st.split(';').filter((r) => /^\s*(font-weight|font-style|text-decoration|color)\s*:/i.test(r)).join(';');
        if (keep) el.setAttribute('style', keep); else el.removeAttribute('style');
      }
    });
    return t.innerHTML;
  }
  function insertTemplate(sn, tpl) {
    if (sn.type === 'rich') {
      const rich = $('#richEditor');
      rich.focus();
      const sel = getSelection();
      if (editorRange && rich.contains(editorRange.startContainer)) { sel.removeAllRanges(); sel.addRange(editorRange); }
      else { const r = document.createRange(); r.selectNodeContents(rich); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
      document.execCommand('insertText', false, tpl);
      sn.content = rich.innerHTML;
    } else {
      const ta = $('#plainEditor');
      ta.focus();
      document.execCommand('insertText', false, tpl);
      sn.content = ta.value;
    }
    sn.updatedAt = Date.now();
    saveSoon();
    schedulePreview(true);
  }

  function checkShortcut(sn) {
    const warn = $('#sc-warn');
    if (!warn) return;
    const sc = (sn.shortcut || '').trim();
    const msgs = [];
    if (sc) {
      const norm = (x) => (S.settings.caseSensitive ? x : x.toLowerCase());
      for (const o of S.snippets) {
        if (o.id === sn.id || !o.shortcut) continue;
        const a = norm(sc), b = norm(o.shortcut.trim());
        if (a === b) msgs.push(`Another snippet (“${esc(o.name)}”) already uses <code>${esc(o.shortcut)}</code>.`);
        else if (S.settings.triggerMode === 'immediate' && b.endsWith(a)) msgs.push(`Typing <code>${esc(o.shortcut)}</code> (“${esc(o.name)}”) will trigger this snippet first, because it ends with <code>${esc(sc)}</code>.`);
        else if (S.settings.triggerMode === 'immediate' && a.endsWith(b)) msgs.push(`<code>${esc(o.shortcut)}</code> (“${esc(o.name)}”) will fire before you finish typing this shortcut.`);
      }
      if (sc.length < 2) msgs.push('Very short shortcuts can trigger by accident. Try something like <code>/sig</code> or <code>;addr</code>.');
    }
    warn.innerHTML = msgs.slice(0, 3).join('<br>');
    warn.hidden = !msgs.length;
  }

  function schedulePreview(rebuild) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => buildPreview(rebuild), rebuild ? 0 : 250);
  }
  async function buildPreview() {
    const sn = S.snippets.find((s) => s.id === S.selId);
    const box = $('#pv-form');
    if (!sn || !box) return;
    const prep = E.prepare(sn.content || '', sn.type === 'rich');
    const analysis = E.analyze(prep.tree, getSnippetByShortcut);
    if (analysis.clipboard && clipboardPreview == null) {
      try { clipboardPreview = await navigator.clipboard.readText(); } catch (e) { clipboardPreview = '(your clipboard)'; }
    }
    const old = previewUI ? previewUI.getState() : { values: {}, randomCache: {} };
    const ctxBase = {
      now: new Date(), clipboard: clipboardPreview || '', isHtml: prep.isHtml, fields: analysis.fields, getSnippet: getSnippetByShortcut,
      userVars: S.settings.userVars, site: (k, sel) => ({ url: 'https://example.com/page', domain: 'example.com', host: 'example.com', path: '/page', title: 'Example page title', selection: '(selected text)', text: sel ? `(text of ${sel})` : '(page text)', value: '(field value)' }[k] || ''),
    };
    const values = {};
    for (const [k] of analysis.fields) if (k in old.values) values[k] = old.values[k];
    previewUI = SB.FormUI.mount(box, { tree: prep.tree, isHtml: prep.isHtml, fields: analysis.fields, ctxBase, values, randomCache: {}, onChange: () => renderOutput(sn, prep, ctxBase) });
    previewUI.render();
    if (!box.innerHTML.trim()) box.innerHTML = '<span class="muted">Nothing to preview yet.</span>';
    renderOutput(sn, prep, ctxBase);
  }
  function renderOutput(sn, prep, ctxBase) {
    const out = $('#pv-out');
    if (!out || !previewUI) return;
    const st = previewUI.getState();
    let output;
    try { output = E.render(prep.tree, Object.assign({}, ctxBase, { mode: 'output', values: st.values, randomCache: st.randomCache })); }
    catch (e) { output = '⚠ ' + e.message; }
    const isRich = sn.type === 'rich';
    const segs = E.segments(output);
    const parts = segs.map((s) => {
      if (s.type === 'text') {
        let v = s.v;
        if (s.cursorAt >= 0) v = v.slice(0, s.cursorAt) + '\u0002' + v.slice(s.cursorAt);
        let html = isRich ? E.sanitizeHtml(v) : E.textToHtml(v);
        return html.replace('\u0002', '<span class="caret-mark" title="Cursor ends here"></span>');
      }
      if (s.type === 'key') return `<span class="sb-badge">⌨ ${esc(s.v)}</span>`;
      if (s.type === 'wait') return `<span class="sb-badge">⏱ ${s.v / 1000}s</span>`;
      return `<span class="sb-badge">🖱 ${esc(s.v)}</span>`;
    });
    out.innerHTML = parts.join('') || '<span class="muted">(empty)</span>';
  }

  async function newSnippet(folderId, init) {
    const f = folderId ? S.folders.find((x) => x.id === folderId) : (S.view === 'folder' && S.folders.find((x) => x.id === S.folderId)) || (S.selId && S.folders.find((x) => x.id === (S.snippets.find((s) => s.id === S.selId) || {}).folderId)) || ensureFolder();
    const type = (init && init.type) || S.settings.defaultType;
    const sn = Object.assign({ id: Store.uid('s_'), name: '', shortcut: '', type, content: '', folderId: f.id, createdAt: Date.now(), updatedAt: Date.now() }, init || {});
    S.snippets.push(sn);
    S.collapsed.delete(f.id);
    await saveNow();
    openSnippet(sn.id);
  }

  // --------------------------------------------------------------- folder view
  function renderFolder() {
    const f = S.folders.find((x) => x.id === S.folderId);
    if (!f) return renderEmpty();
    const items = S.snippets.filter((s) => s.folderId === f.id);
    main.innerHTML = `<div class="view" style="max-width:860px">
      <div class="ed-head"><input id="fd-name" class="title-input" data-sb-ignore><span id="saveState" class="save-state"></span></div>
      <p class="sub">${items.length} snippet${items.length === 1 ? '' : 's'} · drag snippets in the sidebar onto a folder to move them</p>
      <div class="settings">
        <div class="set-row"><div class="lbl">Folder enabled</div><label class="switch"><input type="checkbox" id="fd-en"><span></span></label>
          <div class="desc">Shortcuts in a disabled folder won't expand. Handy for seasonal or shared sets.</div></div>
      </div>
      <div class="row" style="margin:18px 0">
        <button class="btn primary" id="fd-new">+ New snippet here</button>
        <button class="btn" id="fd-up">Move up</button><button class="btn" id="fd-down">Move down</button>
        <button class="btn" id="fd-export">Export folder</button>
        <button class="btn danger" id="fd-del">Delete folder</button>
      </div>
      <table class="tbl"><thead><tr><th>Name</th><th>Shortcut</th><th>Preview</th><th class="num">Uses</th></tr></thead><tbody>
      ${items.map((s) => `<tr data-id="${esc(s.id)}" style="cursor:pointer"><td>${esc(s.name || 'Untitled')}</td><td><code>${esc(s.shortcut || '')}</code></td><td class="muted">${esc(plainOf(s).slice(0, 80))}</td><td class="num">${(S.stats.perSnippet[s.id] || {}).uses || 0}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Empty folder</td></tr>'}
      </tbody></table></div>`;
    const nm = $('#fd-name');
    nm.value = f.name;
    nm.addEventListener('input', () => { f.name = nm.value || 'Untitled folder'; saveSoon(); renderTree(); });
    $('#fd-en').checked = !f.disabled;
    $('#fd-en').addEventListener('change', (e) => { f.disabled = !e.target.checked; saveSoon(true); renderTree(); });
    $('#fd-new').onclick = () => newSnippet(f.id);
    const move = (d) => {
      const list = sortedFolders();
      const i = list.indexOf(f), j = i + d;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((x, k) => { x.order = k; });
      saveSoon(true);
      renderTree();
    };
    $('#fd-up').onclick = () => move(-1);
    $('#fd-down').onclick = () => move(1);
    $('#fd-export').onclick = () => download(`jotkey-${f.name.replace(/\W+/g, '-').toLowerCase()}.json`, JSON.stringify({ app: 'jotkey', version: 1, folders: [f], snippets: items }, null, 2), 'application/json');
    $('#fd-del').onclick = () => {
      if (!confirm(`Delete folder “${f.name}” and its ${items.length} snippet(s)?`)) return;
      S.folders = S.folders.filter((x) => x.id !== f.id);
      S.snippets = S.snippets.filter((s) => s.folderId !== f.id);
      saveSoon(true);
      show('empty');
      toast('Folder deleted');
    };
    $$('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openSnippet(tr.dataset.id)));
  }

  // --------------------------------------------------------------- settings
  function renderSettings() {
    const s = S.settings;
    const builtin = ['name', 'email', 'company', 'phone'];
    const custom = Object.entries(s.userVars).filter(([k]) => !builtin.includes(k)).map(([k, v]) => `${k}=${v}`).join('\n');
    main.innerHTML = `<div class="view"><h1>Settings</h1><p class="sub">Changes save automatically.</p><div class="settings">
      <div class="set-row"><div class="lbl">Enable snippet expansion</div><label class="switch"><input type="checkbox" id="s-en"><span></span></label><div class="desc">Turn off to pause Jotkey everywhere.</div></div>
      <div class="set-row"><div class="lbl">When to expand</div><select id="s-trigger" class="input"><option value="immediate">As soon as the shortcut is typed</option><option value="delimiter">After a space, Tab, Enter or punctuation</option></select>
        <div class="desc">“After a space” lets shortcuts share prefixes (e.g. <code>/a</code> and <code>/ab</code>).</div></div>
      <div class="set-row"><div class="lbl">Case-sensitive shortcuts</div><label class="switch"><input type="checkbox" id="s-case"><span></span></label><div class="desc">If on, <code>/Sig</code> and <code>/sig</code> are different.</div></div>
      <div class="set-row"><div class="lbl">Only expand at word boundaries</div><label class="switch"><input type="checkbox" id="s-wb"><span></span></label><div class="desc">Shortcuts that start with a letter (like <code>brb</code>) won't fire in the middle of a word (like <code>abrb</code>).</div></div>
      <div class="set-row"><div class="lbl">Form window position</div><select id="s-pos" class="input"><option value="caret">Near the text cursor</option><option value="center">Centered on the page</option></select><div class="desc">Where fill-in forms appear.</div></div>
      <div class="set-row"><div class="lbl">Default format for new snippets</div><select id="s-type" class="input"><option value="rich">Rich text</option><option value="plain">Plain text</option></select><div class="desc">Rich text keeps bold, links and lists; text fields still get plain text.</div></div>
      <div class="set-row"><div class="lbl">Theme</div><select id="s-theme" class="input"><option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select><div class="desc">For the dashboard and popup.</div></div>
      <div class="set-row"><div class="lbl">Salesforce case number format</div><input id="s-casepat" class="input mono" style="width:140px" data-sb-ignore spellcheck="false"><div class="desc">Used by <code>{site: casenumber}</code>. The default <code>\\d{8}</code> means 8 digits, like <code>00012345</code>. If your org's case numbers look like <code>CS-123456</code>, use <code>CS-\\d+</code>.</div></div>
      <div class="set-row"><div class="lbl">Show notifications on pages</div><label class="switch"><input type="checkbox" id="s-toast"><span></span></label><div class="desc">Small messages for errors (copy confirmations always show).</div></div>
      <div class="set-row block"><div class="lbl">Blocked sites</div><div class="desc">One per line. <code>example.com</code> also blocks its subdomains; <code>*.corp.net</code> wildcards and full URL prefixes like <code>https://site.com/admin</code> also work.</div><textarea id="s-ex" data-sb-ignore spellcheck="false" placeholder="bank.example.com"></textarea></div>
      <div class="set-row block"><div class="lbl">Your info</div><div class="desc">Use these anywhere with <code>{user: name}</code>, <code>{user: email}</code>…</div>
        <div class="uvars">${builtin.map((k) => `<label for="u-${k}">${k}</label><input class="input" id="u-${k}" data-k="${k}" data-sb-ignore>`).join('')}</div>
        <div class="desc" style="margin-top:8px">Custom values, one <code>key=value</code> per line, e.g. <code>title=Head of Sales</code> → <code>{user: title}</code></div><textarea id="u-custom" data-sb-ignore spellcheck="false"></textarea></div>
      <div class="set-row"><div class="lbl">Sync with your Chrome account</div><label class="switch"><input type="checkbox" id="s-sync"><span></span></label>
        <div class="desc">Keeps snippets in step on every computer where you're signed into Chrome (up to about 95 KB of snippets). <span id="syncStatus"></span> <a href="#" id="syncNow">Sync now</a></div></div>
      <div class="set-row"><div class="lbl">Keyboard shortcuts</div><button class="btn" id="s-keys">Change…</button><div class="desc">Quick search defaults to <kbd>Ctrl+Shift+Space</kbd> and the popup to <kbd>Alt+Shift+J</kbd>. You can change them on Chrome's shortcuts page.</div></div>
      <div class="set-row"><div class="lbl">Version ${esc(chrome.runtime.getManifest().version)}</div><button class="btn" id="s-upd">Check for updates</button><div class="desc" id="updStatus">Jotkey checks for new releases every few hours.</div></div>
      <div class="set-row block"><div class="lbl">Automatic updates</div><div class="desc" id="auStatus">Checking…</div><div id="auSetup" hidden></div></div>
      <div class="set-row"><div class="lbl">Reset usage stats</div><button class="btn" id="s-reset-stats">Reset</button><div class="desc">Clears expansion counts and time saved.</div></div>
      <div class="set-row"><div class="lbl">Delete everything</div><button class="btn danger" id="s-wipe">Delete all snippets</button><div class="desc">Removes every snippet and folder. Export first if you might want them back.</div></div>
    </div></div>`;
    const bind = (id, key, prop = 'checked') => {
      const el = $(id);
      el[prop] = s[key];
      el.addEventListener('change', () => { s[key] = el[prop]; saveSettings(); });
    };
    bind('#s-en', 'enabled');
    bind('#s-trigger', 'triggerMode', 'value');
    bind('#s-case', 'caseSensitive');
    bind('#s-wb', 'wordBoundary');
    bind('#s-pos', 'formPosition', 'value');
    bind('#s-type', 'defaultType', 'value');
    bind('#s-theme', 'theme', 'value');
    bind('#s-toast', 'showToasts');
    bind('#s-sync', 'syncEnabled');
    $('#s-sync').addEventListener('change', () => { if (s.syncEnabled) chrome.runtime.sendMessage({ type: 'syncNow' }); });
    const cp = $('#s-casepat');
    cp.value = s.caseNumberPattern || '\\d{8}';
    cp.addEventListener('change', () => {
      try { new RegExp(cp.value); } catch (e) { toast('That format isn’t a valid pattern'); cp.value = s.caseNumberPattern; return; }
      s.caseNumberPattern = cp.value.trim() || '\\d{8}';
      saveSettings();
    });
    const ex = $('#s-ex');
    ex.value = (s.excludedSites || []).join('\n');
    ex.addEventListener('change', () => { s.excludedSites = ex.value.split('\n').map((x) => x.trim()).filter(Boolean); saveSettings(); });
    $$('.uvars input').forEach((inp) => {
      inp.value = s.userVars[inp.dataset.k] || '';
      inp.addEventListener('change', () => { s.userVars[inp.dataset.k] = inp.value; saveSettings(); });
    });
    const cu = $('#u-custom');
    cu.value = custom;
    cu.addEventListener('change', () => {
      const keep = {};
      builtin.forEach((k) => { keep[k] = s.userVars[k] || ''; });
      cu.value.split('\n').forEach((line) => {
        const m = /^\s*([^=]+?)\s*=\s*(.*)$/.exec(line);
        if (m) keep[m[1]] = m[2];
      });
      s.userVars = keep;
      saveSettings();
    });
    $('#syncNow').onclick = async (e) => {
      e.preventDefault();
      if (!s.syncEnabled) return toast('Turn on sync first');
      const r = await chrome.runtime.sendMessage({ type: 'syncNow' });
      toast(r && r.ok ? 'Synced' : 'Sync failed' + (r && r.error ? ': ' + r.error : ''));
    };
    chrome.storage.local.get('syncStatus').then((d) => renderSyncStatus(d.syncStatus));
    $('#s-keys').onclick = () => chrome.runtime.sendMessage({ type: 'openShortcuts' });
    const drawUpd = (u) => {
      const el = $('#updStatus');
      if (!el || !u) return;
      if (u.store) el.textContent = 'Installed from the Chrome Web Store — updates install automatically.';
      else if (u.error) el.textContent = `Couldn't check: ${u.error}.`;
      else if (u.available) el.innerHTML = `Version ${esc(u.latest)} is available. <a href="${esc(u.zip)}" target="_blank">Download it</a>, unzip it over your Jotkey folder and Jotkey reloads itself within a minute. To make this automatic, run the installer in the <code>updater</code> folder once (see README).`;
      else el.textContent = `You're up to date (checked ${fmtTime(u.checkedAt)}).`;
    };
    chrome.storage.local.get('updateInfo').then((d) => drawUpd(d.updateInfo));
    drawAutoUpdate();
    $('#s-upd').onclick = async () => { $('#updStatus').textContent = 'Checking…'; drawUpd(await chrome.runtime.sendMessage({ type: 'checkUpdate' })); };
    $('#s-reset-stats').onclick = async () => {
      if (!confirm('Reset all usage stats?')) return;
      await chrome.storage.local.set({ stats: Store.emptyStats() });
      toast('Stats reset');
    };
    $('#s-wipe').onclick = async () => {
      if (!confirm('Delete ALL snippets and folders? This cannot be undone.')) return;
      if (prompt('Type DELETE to confirm') !== 'DELETE') return;
      S.snippets = [];
      S.folders = [];
      ensureFolder();
      await saveNow();
      show('empty');
    };
  }
  let auPoll = null;
  async function drawAutoUpdate() {
    const st = $('#auStatus'), box = $('#auSetup');
    clearInterval(auPoll);
    if (!st) return;
    if (chrome.runtime.getManifest().update_url) { st.textContent = 'Installed from the Chrome Web Store, which keeps it up to date.'; return; }
    const r = await chrome.runtime.sendMessage({ type: 'nativeStatus' });
    const { nativeStatus: last } = await chrome.storage.local.get('nativeStatus');
    if (r && !r.missing) {
      box.hidden = true;
      const lastRun = last && last.at ? ` Last check ${fmtTime(last.at)}${last.ok === false ? ' failed: ' + esc(last.error || '') : last.updated ? ` (updated to ${esc(last.to)})` : ''}.` : '';
      st.innerHTML = `<b>On ✓</b> Jotkey checks for updates when Chrome starts and every hour, installs them in the background, and switches over while you're away from the keyboard.${lastRun}
        <div class="row" style="margin-top:8px"><button class="btn small" id="au-now">Update now</button><span class="muted" id="au-msg"></span></div>`;
      $('#au-now').onclick = async () => {
        $('#au-msg').textContent = 'Checking GitHub…';
        const u = await chrome.runtime.sendMessage({ type: 'installUpdate' });
        if (!u || u.ok === false) $('#au-msg').textContent = 'Update failed: ' + ((u && (u.error || u.log)) || 'unknown error');
        else if (u.updated) $('#au-msg').textContent = `Updated to ${u.to}. Restarting Jotkey…`;
        else $('#au-msg').textContent = `You're on the latest version (${u.to || u.from}).`;
      };
      return;
    }
    const win = /Windows/i.test(navigator.userAgent);
    const mac = /Mac/i.test(navigator.userAgent);
    const cmd = Store.setupCommand(chrome.runtime.id, win ? 'windows' : 'mac');
    const steps = win
      ? '<li>Click <b>Copy command</b>.</li><li>Press the <kbd>⊞ Windows</kbd> key, type <b>PowerShell</b> and press <kbd>Enter</kbd>.</li><li>Paste with <kbd>Ctrl+V</kbd> (or right-click), then press <kbd>Enter</kbd>.</li>'
      : `<li>Click <b>Copy command</b>.</li><li>${mac ? 'Press <kbd>⌘ Space</kbd>, type <b>Terminal</b> and press <kbd>Enter</kbd>' : 'Open a terminal'}.</li><li>Paste with <kbd>${mac ? '⌘' : 'Ctrl+Shift+'}V</kbd> and press <kbd>Enter</kbd>.</li>`;
    st.innerHTML = '<b>Not set up yet.</b> A one-time, 30-second setup lets Jotkey keep itself up to date: it installs new versions in the background and switches over while you’re away from the keyboard.';
    box.hidden = false;
    box.innerHTML = `<ol class="au-steps">${steps}</ol>
      <div class="row"><button class="btn primary" id="au-copy">Copy command</button><span class="muted small" id="au-wait"></span></div>
      <details class="au-show"><summary class="muted small">Show the command</summary><code class="mono" id="au-cmd"></code></details>`;
    $('#au-cmd').textContent = cmd;
    $('#au-copy').onclick = async () => {
      await navigator.clipboard.writeText(cmd);
      toast('Command copied');
      $('#au-wait').textContent = 'Waiting for setup to finish… this page will update by itself.';
    };
    // Flip to "On" as soon as the setup has run, without a refresh.
    auPoll = setInterval(async () => {
      if (!document.body.contains(st)) { clearInterval(auPoll); return; }
      const p = await chrome.runtime.sendMessage({ type: 'nativeStatus' });
      if (p && !p.missing) { clearInterval(auPoll); toast('Automatic updates are on'); drawAutoUpdate(); }
    }, 3000);
  }
  function renderSyncStatus(st) {
    const el = $('#syncStatus');
    if (!el) return;
    el.textContent = st ? `${st.ok ? '✓' : '⚠'} ${st.msg} (${fmtTime(st.at)}).` : '';
  }

  // --------------------------------------------------------------- stats
  function renderStats() {
    const st = S.stats;
    const minutes = Math.round((st.chars || 0) / 200); // ~40 wpm typing speed
    const days = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
      days.push([d, (st.daily || {})[d] || 0]);
    }
    const max = Math.max(1, ...days.map((d) => d[1]));
    const top = Object.entries(st.perSnippet || {})
      .map(([id, p]) => ({ s: S.snippets.find((x) => x.id === id), p }))
      .filter((x) => x.s)
      .sort((a, b) => b.p.uses - a.p.uses)
      .slice(0, 15);
    const unused = S.snippets.filter((s) => !(st.perSnippet || {})[s.id]).length;
    const fmtMin = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes} min`;
    main.innerHTML = `<div class="view"><h1>Stats</h1><p class="sub">Everything stays on this device.</p>
      <div class="card-grid">
        <div class="tile"><div class="k">Snippets expanded</div><div class="v">${(st.total || 0).toLocaleString()}</div></div>
        <div class="tile"><div class="k">Characters saved</div><div class="v">${(st.chars || 0).toLocaleString()}</div></div>
        <div class="tile"><div class="k">Typing time saved</div><div class="v">${fmtMin}</div></div>
        <div class="tile"><div class="k">Snippets / folders</div><div class="v">${S.snippets.length} / ${S.folders.length}</div></div>
      </div>
      <h2>Last 30 days</h2>
      <div class="bars">${days.map(([d, n]) => `<div class="bar${n ? '' : ' zero'}" style="height:${n ? Math.max(4, (n / max) * 100) : 2}%" title="${d}: ${n} expansion${n === 1 ? '' : 's'}"></div>`).join('')}</div>
      <div class="bars-axis"><span>${E.formatDate(E.parseDate(days[0][0]), 'MMM D')}</span><span>Today</span></div>
      <h2>Most used</h2>
      <table class="tbl"><thead><tr><th>Snippet</th><th>Shortcut</th><th class="num">Uses</th><th class="num">Chars saved</th><th>Last used</th></tr></thead><tbody>
      ${top.map(({ s, p }) => `<tr data-id="${esc(s.id)}" style="cursor:pointer"><td>${esc(s.name)}</td><td><code>${esc(s.shortcut || '')}</code></td><td class="num">${p.uses}</td><td class="num">${(p.chars || 0).toLocaleString()}</td><td>${fmtTime(p.last)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No expansions yet. Type a shortcut on any page to get started.</td></tr>'}
      </tbody></table>
      <p class="muted">${unused} snippet${unused === 1 ? ' has' : 's have'} never been used.</p></div>`;
    $$('tr[data-id]').forEach((tr) => tr.addEventListener('click', () => openSnippet(tr.dataset.id)));
  }

  // --------------------------------------------------------------- RMA tracker
  let lastRmasWritten = '';
  async function saveRmas() {
    lastRmasWritten = JSON.stringify(S.rmas);
    await chrome.storage.local.set({ rmas: S.rmas, dataUpdated: Date.now() });
    updateRmaCount();
  }
  function updateRmaCount() {
    const el = $('#rmaCount');
    if (!el) return;
    const open = S.rmas.filter((r) => SB.Tracking.isOpen(r)).length;
    el.textContent = open ? String(open) : '';
  }
  function renderRmas() {
    const T = SB.Tracking;
    const open = S.rmas.filter((r) => T.isOpen(r)).length;
    const carrierOpts = (sel) => Object.keys(T.CARRIERS).map((k) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(T.label(k))}</option>`).join('');
    const statusOpts = (sel) => T.STATUSES.map(([k, l]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');
    main.innerHTML = `<div class="view rma-view">
      <div class="rma-head"><div><h1>RMA tracker</h1><p class="sub" style="margin:0">${open} open · ${S.rmas.length} total</p></div>
        <span class="spacer"></span><button class="btn" id="rma-export"${S.rmas.length ? '' : ' disabled'}>Export CSV</button><button class="btn primary" id="rma-add">+ Add tracking number</button></div>
      <p class="sub">Add tracking numbers from a Salesforce case with the Jotkey popup, by selecting one and right-clicking <b>Jotkey › Add tracking number to RMA tracker</b>, or here. Click a tracking number to see where the package is. Use <code>{rma: tracking}</code> in a snippet to put the case's tracking number in an email.</p>
      <form id="rma-form" class="panel rma-form" hidden autocomplete="off">
        <label class="field rf-track"><span>Tracking number</span><input id="rf-track" class="mono" data-sb-ignore spellcheck="false" placeholder="1Z… · 9400… · 1234 5678 9012" required></label>
        <label class="field"><span>Carrier</span><select id="rf-carrier"><option value="">Detect automatically</option>${carrierOpts('')}</select></label>
        <label class="field"><span>Case number</span><input id="rf-case" data-sb-ignore spellcheck="false" placeholder="00012345"></label>
        <label class="field"><span>RMA number</span><input id="rf-rma" data-sb-ignore spellcheck="false" placeholder="optional"></label>
        <label class="field"><span>Customer</span><input id="rf-customer" data-sb-ignore placeholder="optional"></label>
        <label class="field"><span>Status</span><select id="rf-status">${statusOpts('awaiting')}</select></label>
        <label class="field rf-notes"><span>Notes</span><input id="rf-notes" data-sb-ignore placeholder="optional"></label>
        <div class="rf-actions"><span id="rf-hint" class="muted"></span><span class="spacer"></span><button type="button" class="btn ghost" id="rf-cancel">Cancel</button><button type="submit" class="btn primary">Add</button></div>
      </form>
      <div class="rma-bar">
        <div class="seg" id="rma-filter">
          <button data-f="open">Open (${open})</button><button data-f="done">Received / closed (${S.rmas.length - open})</button><button data-f="all">All (${S.rmas.length})</button>
        </div>
        <input id="rma-q" type="search" class="input" placeholder="Search case, tracking, customer, notes…" data-sb-ignore>
      </div>
      <div id="rma-list"></div>
    </div>`;

    const form = $('#rma-form');
    const showForm = (on) => { form.hidden = !on; if (on) $('#rf-track').focus(); };
    $('#rma-add').onclick = () => showForm(form.hidden);
    $('#rf-cancel').onclick = () => { form.reset(); $('#rf-hint').textContent = ''; showForm(false); };
    $('#rf-track').addEventListener('input', () => {
      const v = $('#rf-track').value;
      const d = T.detect(v);
      const dup = S.rmas.find((r) => r.tracking === T.normalize(v));
      $('#rf-hint').textContent = !v.trim() ? '' : dup ? `Already tracked${dup.caseNumber ? ' for case ' + dup.caseNumber : ''}.` : d ? `Looks like ${d.label}.` : 'Carrier not recognised; pick one or leave it as Other.';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const tracking = $('#rf-track').value;
      if (!T.normalize(tracking)) return;
      const { rma, existed } = await T.addRma({
        tracking, carrier: $('#rf-carrier').value || undefined, caseNumber: $('#rf-case').value, rmaNumber: $('#rf-rma').value,
        customer: $('#rf-customer').value, notes: $('#rf-notes').value, status: $('#rf-status').value,
      });
      S.rmas = (await chrome.storage.local.get('rmas')).rmas || [];
      lastRmasWritten = JSON.stringify(S.rmas);
      updateRmaCount();
      toast(existed ? `${rma.tracking} was already tracked` : `Added ${T.label(rma.carrier)} ${rma.tracking}`);
      if (!existed && !T.isOpen(rma)) S.rmaFilter = 'all';
      renderRmas();
    });
    $$('#rma-filter button').forEach((b) => {
      b.classList.toggle('on', b.dataset.f === S.rmaFilter);
      b.onclick = () => { S.rmaFilter = b.dataset.f; renderRmas(); };
    });
    const q = $('#rma-q');
    q.value = S.rmaQuery;
    q.addEventListener('input', () => { S.rmaQuery = q.value; drawRmaList(); });
    $('#rma-export').onclick = exportRmas;
    drawRmaList();
  }
  function drawRmaList() {
    const T = SB.Tracking;
    const box = $('#rma-list');
    if (!box) return;
    const terms = S.rmaQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = S.rmas
      .filter((r) => S.rmaFilter === 'all' || (S.rmaFilter === 'open' ? T.isOpen(r) : !T.isOpen(r)))
      .filter((r) => { const hay = [r.caseNumber, r.tracking, r.rmaNumber, r.customer, r.notes, T.label(r.carrier)].join(' ').toLowerCase(); return terms.every((t) => hay.includes(t)); })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!S.rmas.length) {
      box.innerHTML = `<div class="tile rma-empty"><b>No RMAs yet.</b><br>Open a Salesforce case that has a tracking number and click the Jotkey icon, or use <b>+ Add tracking number</b>.</div>`;
      return;
    }
    if (!rows.length) { box.innerHTML = '<div class="tile rma-empty">Nothing matches.</div>'; return; }
    const carrierOpts = (sel) => Object.keys(T.CARRIERS).map((k) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(T.label(k))}</option>`).join('');
    const statusOpts = (sel) => T.STATUSES.map(([k, l]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const days = (r) => Math.max(0, Math.floor((Date.now() - (r.createdAt || Date.now())) / 864e5));
    box.innerHTML = `<table class="tbl rma-tbl"><thead><tr><th>Case</th><th>Tracking number</th><th>Carrier</th><th>Status</th><th>Added</th><th>Notes</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-id="${esc(r.id)}" class="st-${esc(r.status)}">
        <td>${r.caseNumber ? (r.caseUrl ? `<a href="${esc(r.caseUrl)}" target="_blank" rel="noopener">${esc(r.caseNumber)}</a>` : esc(r.caseNumber)) : '<input class="rma-in rma-case" placeholder="add case #" data-sb-ignore>'}
          ${r.rmaNumber || r.customer ? `<div class="muted small">${esc([r.rmaNumber && 'RMA ' + r.rmaNumber, r.customer].filter(Boolean).join(' · '))}</div>` : ''}</td>
        <td><div class="rma-trk"><a class="mono" href="${esc(T.trackingUrl(r.carrier, r.tracking))}" target="_blank" rel="noopener" title="Track on ${esc(T.label(r.carrier))}">${esc(r.tracking)}</a>
          <button class="btn ghost small rma-copy" title="Copy tracking number">Copy</button></div></td>
        <td><select class="rma-in rma-carrier">${carrierOpts(r.carrier)}</select></td>
        <td><select class="rma-in rma-status">${statusOpts(r.status)}</select></td>
        <td class="nowrap">${esc(E.formatDate(new Date(r.createdAt || Date.now()), 'MMM D'))}${T.isOpen(r) ? `<div class="muted small">${days(r)} day${days(r) === 1 ? '' : 's'} open</div>` : ''}</td>
        <td><input class="rma-in rma-notes" value="${esc(r.notes || '')}" placeholder="—" data-sb-ignore></td>
        <td><button class="btn ghost small danger rma-del" title="Delete">Delete</button></td></tr>`).join('')}
      </tbody></table>`;
    const byRow = (el) => S.rmas.find((r) => r.id === el.closest('tr').dataset.id);
    const touch = (r) => { r.updatedAt = Date.now(); saveRmas(); };
    $$('.rma-status', box).forEach((el) => el.addEventListener('change', () => {
      const r = byRow(el); r.status = el.value; touch(r);
      toast(`${r.tracking}: ${T.statusLabel(r.status)}`);
      if (S.rmaFilter !== 'all') setTimeout(renderRmas, 600); else renderRmas();
    }));
    $$('.rma-carrier', box).forEach((el) => el.addEventListener('change', () => { const r = byRow(el); r.carrier = el.value; touch(r); drawRmaList(); }));
    $$('.rma-notes', box).forEach((el) => el.addEventListener('change', () => { const r = byRow(el); r.notes = el.value.trim(); touch(r); }));
    $$('.rma-case', box).forEach((el) => el.addEventListener('change', () => { const r = byRow(el); r.caseNumber = el.value.trim(); touch(r); drawRmaList(); }));
    $$('.rma-copy', box).forEach((el) => el.addEventListener('click', async () => { await navigator.clipboard.writeText(byRow(el).tracking); toast('Tracking number copied'); }));
    $$('.rma-del', box).forEach((el) => el.addEventListener('click', () => {
      const r = byRow(el);
      if (!confirm(`Delete the RMA for tracking number ${r.tracking}?`)) return;
      S.rmas = S.rmas.filter((x) => x !== r);
      saveRmas();
      renderRmas();
    }));
  }
  function exportRmas() {
    const T = SB.Tracking;
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['case', 'rma', 'customer', 'tracking', 'carrier', 'status', 'added', 'updated', 'notes', 'tracking_link'].join(',')];
    for (const r of S.rmas) {
      rows.push([r.caseNumber, r.rmaNumber, r.customer, r.tracking, T.label(r.carrier), T.statusLabel(r.status),
        E.formatDate(new Date(r.createdAt), 'YYYY-MM-DD'), E.formatDate(new Date(r.updatedAt || r.createdAt), 'YYYY-MM-DD'), r.notes, T.trackingUrl(r.carrier, r.tracking)].map(q).join(','));
    }
    download(`jotkey-rmas-${E.formatDate(new Date(), 'YYYY-MM-DD')}.csv`, rows.join('\r\n'), 'text/csv');
  }

  // --------------------------------------------------------------- import / export
  function renderIO() {
    main.innerHTML = `<div class="view" style="max-width:860px"><h1>Import / Export</h1><p class="sub">Bring snippets over from Text Blaze or another tool, back them up, or share a folder.</p>
      <h2>Import</h2>
      <div class="drop-zone" id="drop"><p><b>Drop a file here</b> or <label class="btn small" style="display:inline-flex">choose a file<input type="file" id="file" accept=".json,.csv,.tsv,.txt,application/json,text/csv" hidden></label></p>
        <p class="muted">Works with Text Blaze folder exports (JSON, formatting included), Text Blaze-style CSV (<code>shortcut, snippet, name</code>), CSV with a header row (<code>name</code>, <code>shortcut</code>, <code>content</code>, optional <code>folder</code>/<code>type</code>), Jotkey backups, and most other text expanders' JSON.</p></div>
      <div id="io-preview"></div>
      <h2>Export</h2><div class="row"><button class="btn" id="ex-json">Back up everything (JSON)</button><button class="btn" id="ex-csv">Export as CSV</button></div>
      </div>`;
    $('#ex-json').onclick = () => download(`jotkey-backup-${E.formatDate(new Date(), 'YYYY-MM-DD')}.json`, JSON.stringify({ app: 'jotkey', version: 1, exported: new Date().toISOString(), folders: S.folders, snippets: S.snippets, rmas: S.rmas, userVars: S.settings.userVars }, null, 2), 'application/json');
    $('#ex-csv').onclick = () => {
      const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const rows = [['name', 'shortcut', 'folder', 'type', 'content'].join(',')];
      for (const s of S.snippets) rows.push([s.name, s.shortcut, (S.folders.find((f) => f.id === s.folderId) || {}).name, s.type, s.content].map(q).join(','));
      download(`jotkey-snippets-${E.formatDate(new Date(), 'YYYY-MM-DD')}.csv`, rows.join('\r\n'), 'text/csv');
    };
    const drop = $('#drop');
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) previewImport(e.dataTransfer.files[0]); });
    $('#file').addEventListener('change', (e) => { if (e.target.files[0]) previewImport(e.target.files[0]); e.target.value = ''; });
  }

  async function previewImport(file) {
    const box = $('#io-preview');
    let result;
    const fileText = await file.text();
    let rmasIn = [];
    try { const j = JSON.parse(fileText); if (j && Array.isArray(j.rmas)) rmasIn = j.rmas.filter((r) => r && r.tracking); } catch (e) { /* not JSON */ }
    const newRmas = rmasIn.filter((r) => !S.rmas.some((x) => x.tracking === SB.Tracking.normalize(r.tracking)));
    try {
      result = SB.Importer.parse(fileText, file.name);
    } catch (e) {
      box.innerHTML = `<div class="warn" style="margin-top:12px">⚠ Couldn’t import <b>${esc(file.name)}</b>: ${esc(e.message)}</div>`;
      return;
    }
    const { folders, snippets, warnings, source } = result;
    const norm = (x) => (S.settings.caseSensitive ? x : x.toLowerCase());
    const existing = new Map(S.snippets.filter((s) => s.shortcut).map((s) => [norm(s.shortcut.trim()), s]));
    const same = snippets.filter((s) => { const o = s.shortcut && existing.get(norm(s.shortcut)); return o && o.content === s.content; });
    const clash = snippets.filter((s) => s.shortcut && existing.has(norm(s.shortcut)) && !same.includes(s));
    const noSc = snippets.filter((s) => !s.shortcut).length;
    const counts = folders.map((f) => [f, snippets.filter((s) => s.folderId === f.id).length]);
    box.innerHTML = `<div class="panel" style="margin-top:14px"><div class="panel-hd">Ready to import <span class="muted">${esc(file.name)} · detected ${esc(source)}</span></div><div class="panel-bd">
      ${newRmas.length ? `<p style="margin-top:0">Also <b>${newRmas.length}</b> RMA${newRmas.length === 1 ? '' : 's'} for the RMA tracker.</p>` : ''}
      <p style="margin-top:0"><b>${snippets.length}</b> snippet${snippets.length === 1 ? '' : 's'} in <b>${folders.length}</b> folder${folders.length === 1 ? '' : 's'}:
        ${counts.map(([f, n]) => `${esc(f.name)} (${n})`).join(', ')}.</p>
      ${same.length ? `<p class="muted">${same.length} already exist${same.length === 1 ? 's' : ''} with identical text and will be skipped.</p>` : ''}
      ${noSc ? `<p class="muted">${noSc} ha${noSc === 1 ? 's' : 've'} no shortcut — you can still insert ${noSc === 1 ? 'it' : 'them'} from quick search or the right-click menu.</p>` : ''}
      ${clash.length ? `<div class="field" style="margin:10px 0"><span>${clash.length} shortcut${clash.length === 1 ? ' is' : 's are'} already used (${clash.slice(0, 4).map((s) => `<code>${esc(s.shortcut)}</code>`).join(' ')}${clash.length > 4 ? ' …' : ''}). What should happen?</span>
        <select id="imp-clash" class="input" style="max-width:420px"><option value="rename">Import them with a new shortcut (e.g. ${esc(clash[0].shortcut)}-2)</option><option value="replace">Replace my existing snippets</option><option value="skip">Skip them</option></select></div>` : ''}
      ${warnings.length ? `<div class="warn">${warnings.map(esc).join('<br>')}</div>` : ''}
      <div class="row">${snippets.length - same.length ? `<button class="btn primary" id="imp-go">Import ${snippets.length - same.length} snippet${snippets.length - same.length === 1 ? '' : 's'}</button>` : '<span class="muted">Nothing new to import — you already have all of these.</span>'}<button class="btn ghost" id="imp-cancel">${snippets.length - same.length ? 'Cancel' : 'Close'}</button></div>
      </div></div>`;
    $('#imp-cancel').onclick = () => { box.innerHTML = ''; };
    if (!$('#imp-go')) return;
    $('#imp-go').onclick = async () => {
      const mode = $('#imp-clash') ? $('#imp-clash').value : 'rename';
      const add = [];
      let renamed = 0, replaced = 0, skipped = same.length;
      for (const s of snippets) {
        if (same.includes(s)) continue;
        if (clash.includes(s)) {
          if (mode === 'skip') { skipped++; continue; }
          if (mode === 'replace') {
            const old = existing.get(norm(s.shortcut));
            S.snippets = S.snippets.filter((x) => x !== old);
            replaced++;
          } else { s.shortcut = uniqueShortcut(s.shortcut + '-2'); renamed++; }
        }
        add.push(s);
      }
      const used = folders.filter((f) => add.some((s) => s.folderId === f.id));
      used.forEach((f, i) => { f.order = S.folders.length + i; });
      S.folders.push(...used);
      S.snippets.push(...add);
      if (newRmas.length) {
        const T = SB.Tracking;
        for (const r of newRmas) {
          const m = T.makeRma(r);
          if (T.STATUSES.some(([k]) => k === r.status)) m.status = r.status;
          if (r.createdAt) m.createdAt = +r.createdAt || m.createdAt;
          S.rmas.push(m);
        }
        await saveRmas();
      }
      await saveNow();
      renderTree();
      const bits = [`✓ Imported ${add.length} snippet${add.length === 1 ? '' : 's'}`];
      if (renamed) bits.push(`${renamed} got a new shortcut`);
      if (replaced) bits.push(`${replaced} replaced`);
      if (skipped) bits.push(`${skipped} skipped`);
      box.innerHTML = `<div class="panel" style="margin-top:14px"><div class="panel-bd">${esc(bits.join(' · '))}. ${used.length ? `<a href="#f=${esc(used[0].id)}" id="imp-open">Open ${esc(used[0].name)}</a>` : ''}</div></div>`;
      const open = $('#imp-open');
      if (open) open.onclick = (e) => { e.preventDefault(); S.folderId = used[0].id; show('folder'); };
    };
  }

  // --------------------------------------------------------------- help
  function renderHelp() {
    const row = (c, d) => `<tr><td><code>${esc(c)}</code></td><td>${d}</td></tr>`;
    main.innerHTML = `<div class="view help"><h1>Command reference</h1>
      <p class="sub">Put commands in curly braces anywhere in a snippet. Arguments are separated by <code>;</code>, named ones use <code>key=value</code>. Write <code>\\{</code> for a literal brace.</p>
      <h2>Forms</h2><table class="tbl"><tbody>
      ${row('{formtext: name=Client; default=Sam; cols=20}', 'Single-line text field.')}
      ${row('{formparagraph: name=Notes; rows=4}', 'Multi-line text field.')}
      ${row('{formmenu: Small; Medium; Large; name=Size; default=Medium}', 'Dropdown. Add <code>multiple=yes</code> for multi-select, and <code>sep=" / "</code> to change how choices are joined.')}
      ${row('{formtoggle: name=Discount; default=no}…{endformtoggle}', 'Checkbox that shows/hides the text inside. Without an end tag it simply sets a yes/no value.')}
      ${row('{formdate: name=Due; format=MMM D; default=+7D}', 'Date picker. <code>default</code> can be a date or a shift.')}
      </tbody></table>
      <h2>Dynamic values</h2><table class="tbl"><tbody>
      ${row('{time: YYYY-MM-DD}', 'Current date/time. Tokens: <code>YYYY YY MMMM MMM MM M Do DD D dddd ddd dd HH H hh h mm ss A a Q X Z</code>; text in <code>[brackets]</code> is literal.')}
      ${row('{time: MMM D; shift=+3BD}', 'Shift by <code>Y M W D BD h m s</code> (BD = business days). Combine: <code>+1M -2D</code>. Add <code>locale=fr</code> for translated names.')}
      ${row('{clipboard}', 'Text on your clipboard.')}
      ${row('{cursor}', 'Where the cursor is placed after inserting.')}
      ${row('{site: title}', 'From the current page: <code>url</code>, <code>domain</code>, <code>path</code>, <code>title</code>, <code>selection</code>, <code>text</code> (with <code>selector=</code>), <code>value</code> (an input, with <code>selector=</code>).')}
      ${row('{site: casenumber; ask=yes}', 'The Salesforce case number from the page you’re on, or from your most recently viewed Salesforce case tab. <code>ask=yes</code> shows a box to type it when none is found. Set the number format in Settings.')}
      ${row('{site: match; pattern=PO-(\\d+)}', 'The first match of a pattern in the page title or text (the part in parentheses, if any). Add <code>ask=yes</code> to prompt when nothing matches.')}
      ${row('{rma: tracking}', 'From the RMA tracker, for the case you’re on: <code>tracking</code>, <code>carrier</code>, <code>link</code> (carrier tracking page), <code>status</code>, <code>rma</code>, <code>customer</code>, <code>notes</code>. Add <code>ask=yes</code> to <code>{rma: tracking}</code> to type one when the case has none.')}
      ${row('{user: email}', 'Your info from Settings (name, email, company, phone, plus custom values).')}
      ${row('{random: Hi; Hello; Hey}', 'A random choice.')}
      ${row('{import: /sig}', 'Includes another snippet (its fields join this form).')}
      ${row('{link: https://site.com}text{endlink}', 'A link. <code>{link: url; text}</code> also works.')}
      ${row('{image: https://…/logo.png; width=120}', 'An image (rich text fields).')}
      ${row('{note}…{endnote}', 'Shown in the form only, never inserted.')}
      </tbody></table>
      <h2>Formulas & logic</h2><table class="tbl"><tbody>
      ${row('{=hours * rate}', 'Insert the result of a formula. Refer to fields by name (use <code>`Field name`</code> or <code>field_name</code> for names with spaces).')}
      ${row('{total = price * qty}', 'Set a variable without output.')}
      ${row('{if: Size = "Large"}…{elseif: Size = "Medium"}…{else}…{endif}', 'Conditional text. Operators: <code>= != &lt; &gt; &lt;= &gt;= and or not</code>.')}
      ${row('{repeat: 3}…{endrepeat}', 'Repeat a section. <code>{repeat: for x in split(List)}…{=x}…{endrepeat}</code> loops over items.')}
      </tbody></table>
      <p>Operators: <code>+ - * / % ^</code>, <code>&amp;</code> joins text, <code>[1, 2]</code> makes a list, <code>list[1]</code> picks an item (1-based).</p>
      <p>Functions: ${Object.keys(E.FN).sort().map((f) => `<code>${f}()</code>`).join(' ')}</p>
      <pre>{=proper("jane doe")}            → Jane Doe
{=currency(hours * 75)}           → $750.00
{=dateadd(today(), "+30D", "MMM D")} → a date 30 days out
{=if(len(Notes) > 0, "See notes", "")}
{=join(sort(split("c,a,b")), " / ")} → a / b / c</pre>
      <h2>Automation</h2><table class="tbl"><tbody>
      ${row('{key: tab}', 'Press a key: <code>enter tab shift+tab escape backspace delete up down left right home end space</code>. Add <code>count=3</code> to repeat.')}
      ${row('{wait: 0.5s}', 'Pause (ms, s or m). Useful when a page needs a moment between steps.')}
      ${row('{click: button.send}', 'Click the first element matching a CSS selector.')}
      </tbody></table>
      <h2>Using snippets</h2><table class="tbl"><tbody>
      <tr><td>Type the shortcut</td><td>Works in text boxes, text areas and rich editors (Gmail, Outlook web, LinkedIn, Slack web, Notion, Jira, Zendesk, …).</td></tr>
      <tr><td><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd></td><td>Quick search: find any snippet by name or content and insert it.</td></tr>
      <tr><td>Right-click</td><td>Insert from the Jotkey menu, create a snippet from selected text, or disable Jotkey on that site.</td></tr>
      <tr><td>Toolbar popup</td><td>Search, insert, or copy snippets; toggle Jotkey for the current site.</td></tr>
      <tr><td>Forms</td><td><kbd>Tab</kbd> between fields, <kbd>Enter</kbd> or <kbd>Ctrl</kbd>+<kbd>Enter</kbd> inserts, <kbd>Esc</kbd> cancels.</td></tr>
      </tbody></table>
      <p class="muted">Not supported: Google Docs/Sheets/Slides (they draw text on a canvas — use quick search, which copies the snippet for you to paste), browser-internal pages (chrome://, the Web Store) and password fields.</p>
      </div>`;
  }

  // --------------------------------------------------------------- wiring
  $('#search').addEventListener('input', (e) => { S.query = e.target.value; renderTree(); });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const first = tree.querySelector('.s-row');
      if (first) openSnippet(first.dataset.id);
    }
  });
  $('#newSnippet').addEventListener('click', () => newSnippet());
  $('#newFolder').addEventListener('click', async () => {
    const name = prompt('Folder name', 'New folder');
    if (!name) return;
    const f = { id: Store.uid('f_'), name, disabled: false, order: S.folders.length };
    S.folders.push(f);
    await saveNow();
    S.folderId = f.id;
    show('folder');
  });
  $$('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveNow(); }
  });
  window.addEventListener('hashchange', () => {
    const h = location.hash.slice(1);
    if (['settings', 'stats', 'io', 'help', 'rmas'].includes(h) && S.view !== h) show(h);
  });
  window.addEventListener('beforeunload', () => { if (saveTimer) saveNow(); });

  async function init() {
    const d = await Store.loadAll();
    Object.assign(S, d);
    S.rmas = (await chrome.storage.local.get('rmas')).rmas || [];
    updateRmaCount();
    if (!S.folders.length) { ensureFolder(); await saveNow(); }
    applyTheme();
    const h = decodeURIComponent(location.hash.slice(1));
    if (h === 'welcome') { S.welcome = true; show('empty'); }
    else if (h === 'new-from-selection') {
      const { pendingSnippet } = await chrome.storage.local.get('pendingSnippet');
      await chrome.storage.local.remove('pendingSnippet');
      const text = (pendingSnippet && pendingSnippet.text) || '';
      await newSnippet(null, { name: text.slice(0, 40).trim() || 'New snippet', type: 'plain', content: text });
      toast('Snippet created from your selection — give it a shortcut');
      setTimeout(() => $('#f-sc') && $('#f-sc').focus(), 50);
    } else if (h === 'new') await newSnippet();
    else if (h.startsWith('s=') && S.snippets.find((s) => s.id === h.slice(2))) openSnippet(h.slice(2));
    else if (h.startsWith('f=') && S.folders.find((f) => f.id === h.slice(2))) { S.folderId = h.slice(2); show('folder'); }
    else if (['settings', 'stats', 'io', 'help', 'rmas'].includes(h)) show(h);
    else if (h === 'autoupdate') {
      show('settings');
      setTimeout(() => { const el = $('#auStatus'); if (el) el.closest('.set-row').scrollIntoView({ block: 'center' }); }, 300);
    }
    else show('empty');
  }
  init();
})();
