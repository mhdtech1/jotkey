/* Jotkey content script: detects shortcuts, shows forms, inserts snippets. */
(function () {
  'use strict';
  // Each injection gets its own token. When the extension is reloaded or updated, Chrome cuts off
  // copies of this script in already-open tabs and a fresh copy is injected; the newest copy wins
  // and older ones go quiet instead of blocking it.
  const ME = {};
  globalThis.__jotkeyInstance = ME;
  function alive() {
    if (globalThis.__jotkeyInstance !== ME) return false;
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }

  // A frame whose parent is same-origin (e.g. CKEditor's about:blank iframe in Salesforce) is handled
  // by the parent's copy of this script, because editors that rewrite their frame with document.open()
  // wipe out any listeners this copy would add. Such copies only forward messages upward.
  let PASSIVE = false;
  try { PASSIVE = window !== window.top && !!window.frameElement; } catch (e) { PASSIVE = false; }
  if (PASSIVE) {
    try {
      chrome.runtime.onMessage.addListener((msg) => {
        if (!msg || (msg.type !== 'insertSnippet' && msg.type !== 'openQuickSearch')) return;
        try { window.frameElement.ownerDocument.defaultView.dispatchEvent(new CustomEvent('jotkey-forward', { detail: JSON.stringify(msg) })); } catch (e) { /* ignore */ }
      });
      window.addEventListener('jotkey-forward', (e) => {
        try { window.frameElement.ownerDocument.defaultView.dispatchEvent(new CustomEvent('jotkey-forward', { detail: e.detail })); } catch (x) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
    return;
  }

  const SB = globalThis.SB;
  const E = SB.Engine;
  const Store = SB.Store;
  const MAXCTX = 80;

  let snippets = [];
  let rmas = [];
  let folders = [];
  let settings = Store.normalizeSettings({});
  let stats = Store.emptyStats();
  let index = [];
  let lastChars = new Set();
  let busy = false;
  let overlay = null; // { host, onKey }
  let lastTarget = null;

  // ------------------------------------------------------------- data
  function rebuild() {
    const off = new Set(folders.filter((f) => f.disabled).map((f) => f.id));
    const cs = settings.caseSensitive;
    index = snippets
      .filter((s) => s.shortcut && s.shortcut.trim() && !off.has(s.folderId))
      .map((s) => ({ sc: s.shortcut.trim(), cmp: cs ? s.shortcut.trim() : s.shortcut.trim().toLowerCase(), snippet: s }))
      .sort((a, b) => b.sc.length - a.sc.length);
    lastChars = new Set(index.map((i) => i.cmp.slice(-1)));
  }
  function load() {
    try {
      chrome.storage.local.get(['snippets', 'folders', 'settings', 'stats', 'rmas'], (d) => {
        rmas = d.rmas || [];
        snippets = d.snippets || [];
        folders = d.folders || [];
        settings = Store.normalizeSettings(d.settings);
        stats = d.stats || Store.emptyStats();
        rebuild();
      });
    } catch (e) { /* extension context gone */ }
  }
  load();
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      if (ch.snippets) snippets = ch.snippets.newValue || [];
      if (ch.folders) folders = ch.folders.newValue || [];
      if (ch.settings) settings = Store.normalizeSettings(ch.settings.newValue);
      if (ch.stats) stats = ch.stats.newValue || Store.emptyStats();
      if (ch.rmas) rmas = ch.rmas.newValue || [];
      if (ch.snippets || ch.folders || ch.settings) rebuild();
    });
  } catch (e) { /* ignore */ }

  const enabledHere = () => settings.enabled && !Store.isExcluded(settings, location.href);
  function getSnippetByShortcut(sc) {
    if (!sc) return null;
    const k = sc.trim().toLowerCase();
    return snippets.find((s) => (s.shortcut || '').trim().toLowerCase() === k) || null;
  }
  function send(msg) {
    try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch (e) { return Promise.resolve(null); }
  }

  // ------------------------------------------------------------- editables
  /** Shadow root of an element, including closed ones (which Lightning components can use). */
  function shadowOf(el) {
    if (el.shadowRoot) return el.shadowRoot;
    try { return chrome.dom && chrome.dom.openOrClosedShadowRoot ? chrome.dom.openOrClosedShadowRoot(el) : null; } catch (e) { return null; }
  }
  function frameDoc(el) {
    if (!el || (el.tagName !== 'IFRAME' && el.tagName !== 'FRAME')) return null;
    try { const d = el.contentDocument; return d && d.documentElement ? d : null; } catch (e) { return null; }
  }
  /** The focused element, looking through shadow roots and same-origin iframes. */
  function deepActive(doc = document) {
    let a = doc.activeElement;
    for (let i = 0; a && i < 60; i++) {
      const sr = shadowOf(a);
      if (sr && sr.activeElement) { a = sr.activeElement; continue; }
      const d = frameDoc(a);
      if (d && d.activeElement) { attachWin(d.defaultView); a = d.activeElement; continue; }
      break;
    }
    return a;
  }
  const docOf = (n) => (n && n.ownerDocument) || document;
  function selFor(el) {
    const root = el && el.getRootNode ? el.getRootNode() : document;
    if (root && root.nodeType === 11 && typeof root.getSelection === 'function') return root.getSelection();
    return docOf(el).getSelection();
  }
  /** Offset of a (possibly nested) same-origin frame's viewport within this page. */
  function frameOffset(doc) {
    let x = 0, y = 0;
    while (doc && doc !== document) {
      let fe = null;
      try { fe = doc.defaultView.frameElement; } catch (e) { break; }
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      x += r.left + fe.clientLeft;
      y += r.top + fe.clientTop;
      doc = fe.ownerDocument;
    }
    return { x, y };
  }
  function focusEl(el) {
    const chain = [];
    let d = docOf(el);
    while (d && d !== document) {
      let fe = null;
      try { fe = d.defaultView.frameElement; } catch (e) { break; }
      if (!fe) break;
      chain.unshift(fe);
      d = fe.ownerDocument;
    }
    for (const f of chain) { try { f.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }
  const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', '']);
  function editableFrom(node) {
    if (!node || node.nodeType !== 1) return null;
    const root = node.getRootNode && node.getRootNode();
    if (root && root.host && root.host.hasAttribute && root.host.hasAttribute('data-sb-ignore')) return null;
    if (node.closest && node.closest('[data-sb-ignore]')) return null;
    if (node.tagName === 'TEXTAREA') return node.readOnly || node.disabled ? null : { kind: 'input', el: node };
    if (node.tagName === 'INPUT') {
      const t = (node.getAttribute('type') || 'text').toLowerCase();
      if (!TEXT_TYPES.has(t) || node.readOnly || node.disabled) return null;
      return { kind: 'input', el: node };
    }
    if (node.isContentEditable) {
      let host = node;
      while (host.parentElement && host.parentElement.isContentEditable) host = host.parentElement;
      return { kind: 'ce', el: host };
    }
    return null;
  }
  function inputCaret(el) {
    let s = null, e = null;
    try { s = el.selectionStart; e = el.selectionEnd; } catch (x) { /* email inputs */ }
    if (s == null) { s = e = el.value.length; return { s, e, noSel: true }; }
    return { s, e };
  }

  /** Collect text nodes backwards from the caret, up to `max` characters. */
  function collectBack(host, node, offset, max) {
    const parts = [];
    let total = 0;
    const w = docOf(host).createTreeWalker(host, NodeFilter.SHOW_TEXT);
    if (node.nodeType === 3) {
      parts.push({ node, start: Math.max(0, offset - max), end: offset });
      total += offset;
      w.currentNode = node;
    } else {
      let c = offset > 0 ? node.childNodes[offset - 1] : null;
      if (c) {
        while (c.lastChild) c = c.lastChild;
        if (c.nodeType === 3) {
          parts.push({ node: c, start: Math.max(0, c.data.length - max), end: c.data.length });
          total += c.data.length;
        }
        w.currentNode = c;
      } else w.currentNode = node;
    }
    let cur;
    while (total < max && (cur = w.previousNode())) {
      const len = cur.data.length;
      parts.push({ node: cur, start: Math.max(0, len - (max - total)), end: len });
      total += len;
    }
    return parts;
  }

  function getContext(ed) {
    if (ed.kind === 'input') {
      const c = inputCaret(ed.el);
      if (c.s !== c.e) return null;
      return { text: ed.el.value.slice(Math.max(0, c.s - MAXCTX), c.s), caret: c.s };
    }
    const sel = selFor(ed.el);
    if (!sel || !sel.rangeCount || !sel.isCollapsed || !ed.el.contains(sel.focusNode)) return null;
    const parts = collectBack(ed.el, sel.focusNode, sel.focusOffset, MAXCTX);
    const text = parts.map((p) => p.node.data.slice(p.start, p.end)).reverse().join('');
    return { text, parts, focusNode: sel.focusNode, focusOffset: sel.focusOffset };
  }

  function findMatch(text) {
    if (!text) return null;
    const cmpText = settings.caseSensitive ? text : text.toLowerCase();
    for (const it of index) {
      if (!cmpText.endsWith(it.cmp)) continue;
      const before = text.charAt(text.length - it.sc.length - 1);
      if (settings.wordBoundary && before && /^[\p{L}\p{N}_]/u.test(it.sc) && /[\p{L}\p{N}_]/u.test(before)) continue;
      return it;
    }
    return null;
  }

  /** Build an insertion target covering the `len` characters before the caret. */
  function shortcutTarget(ed, c, len) {
    if (ed.kind === 'input') return { kind: 'input', el: ed.el, start: c.caret - len, end: c.caret };
    let remaining = len, startNode = null, startOff = 0;
    for (const p of c.parts) {
      const avail = p.end - p.start;
      if (remaining <= avail) { startNode = p.node; startOff = p.end - remaining; remaining = 0; break; }
      remaining -= avail;
    }
    if (!startNode) return null;
    const range = docOf(startNode).createRange();
    range.setStart(startNode, startOff);
    range.setEnd(c.focusNode, c.focusOffset);
    return { kind: 'ce', el: ed.el, range };
  }
  function currentTarget(ed) {
    if (ed.kind === 'input') {
      const c = inputCaret(ed.el);
      return { kind: 'input', el: ed.el, start: c.s, end: c.e };
    }
    const sel = selFor(ed.el);
    let range;
    if (sel && sel.rangeCount && ed.el.contains(sel.getRangeAt(0).startContainer)) range = sel.getRangeAt(0).cloneRange();
    else {
      range = docOf(ed.el).createRange();
      range.selectNodeContents(ed.el);
      range.collapse(false);
    }
    return { kind: 'ce', el: ed.el, range };
  }
  function restoreTarget(t) {
    focusEl(t.el);
    if (t.kind === 'input') {
      try { t.el.setSelectionRange(t.start, t.end); } catch (e) { /* ignore */ }
    } else {
      const sel = selFor(t.el);
      try { sel.removeAllRanges(); sel.addRange(t.range); } catch (e) { /* ignore */ }
    }
  }
  function targetRect(t) {
    try {
      if (!t) return null;
      let r = null;
      if (t.kind === 'ce') {
        r = t.range.getBoundingClientRect();
        if (!(r.width || r.height || r.top)) r = null;
      }
      r = r || t.el.getBoundingClientRect();
      const o = frameOffset(docOf(t.el));
      return { left: r.left + o.x, right: r.right + o.x, top: r.top + o.y, bottom: r.bottom + o.y };
    } catch (e) { /* ignore */ }
    return null;
  }

  // ------------------------------------------------------------- insertion
  function setNativeValue(el, value) {
    const win = docOf(el).defaultView || window;
    const proto = el.tagName === 'TEXTAREA' ? (win.HTMLTextAreaElement || HTMLTextAreaElement).prototype : (win.HTMLInputElement || HTMLInputElement).prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    desc.set.call(el, value);
  }
  function insertIntoInput(el, text, cursorBack) {
    const c = inputCaret(el);
    const before = el.value;
    const expected = before.slice(0, c.s) + text + before.slice(c.e);
    let ok = false;
    if (!c.noSel) {
      const doc = docOf(el);
      try { ok = text ? doc.execCommand('insertText', false, text) : doc.execCommand('delete'); } catch (e) { ok = false; }
    }
    if (!ok || (el.value === before && expected !== before)) {
      setNativeValue(el, expected);
      try { el.setSelectionRange(c.s + text.length, c.s + text.length); } catch (e) { /* ignore */ }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (cursorBack > 0) {
      const p = inputCaret(el).e - cursorBack;
      try { el.setSelectionRange(p, p); } catch (e) { /* ignore */ }
    }
  }
  function insertIntoCE(host, html, plain, cursorBack) {
    const plainOnly = host.getAttribute('contenteditable') === 'plaintext-only';
    const doc = docOf(host);
    let ok = false;
    try {
      if (plainOnly || html == null) ok = plain ? doc.execCommand('insertText', false, plain) : doc.execCommand('delete');
      else ok = html ? doc.execCommand('insertHTML', false, html) : doc.execCommand('delete');
    } catch (e) { ok = false; }
    if (!ok) {
      // Many rich editors (ProseMirror, Lexical, Draft…) handle synthetic paste events.
      const dt = new DataTransfer();
      dt.setData('text/plain', plain);
      if (html && !plainOnly) dt.setData('text/html', html);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      host.dispatchEvent(ev);
      if (!ev.defaultPrevented) {
        const sel = selFor(host);
        if (sel.rangeCount) {
          const r = sel.getRangeAt(0);
          r.deleteContents();
          const frag = r.createContextualFragment(plainOnly || html == null ? E.escapeHtml(plain) : html);
          const last = frag.lastChild;
          r.insertNode(frag);
          if (last) { r.setStartAfter(last); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
          host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
        }
      }
    }
    if (cursorBack > 0) {
      const sel = selFor(host);
      for (let i = 0; i < cursorBack && i < 5000; i++) sel.modify('move', 'backward', 'character');
    }
  }
  /** Is the caret (or the end of the selection) followed by nothing else on its line? */
  function caretAtLineEnd(host) {
    const sel = selFor(host);
    if (!sel || !sel.rangeCount) return false;
    const doc = docOf(host);
    const view = doc.defaultView || window;
    const end = sel.getRangeAt(0);
    let block = end.endContainer.nodeType === 1 ? end.endContainer : end.endContainer.parentElement;
    while (block && block !== host && !/^(block|list-item|flex|grid|table-cell)$/.test(view.getComputedStyle(block).display)) block = block.parentElement;
    if (!block) return false;
    const r = doc.createRange();
    r.setStart(end.endContainer, end.endOffset);
    r.setEnd(block, block.childNodes.length);
    if (r.toString().replace(/[\u200b\ufeff]/g, '') !== '') return false;
    const rest = r.cloneContents();
    return !rest.querySelector || !rest.querySelector('br, img, input, iframe');
  }
  /** Insert a chunk of rendered output at the caret of the focused editable. */
  function insertChunk(v, isRich, cursorAt) {
    const el = deepActive();
    const ed = editableFrom(el);
    const after = cursorAt >= 0 ? v.slice(cursorAt) : '';
    if (!ed) return false;
    if (ed.kind === 'input') {
      const text = isRich ? E.htmlToText(v) : v;
      const back = after ? (isRich ? E.htmlToText(after) : after).length : 0;
      insertIntoInput(ed.el, text, back);
    } else {
      let html = E.sanitizeHtml(isRich ? v : E.textToHtml(v));
      // A <br> at the very end of a line is invisible, so "text<br><br>" shows only one line break.
      // Add one more when inserting at the end of a line, as editors do.
      if (/<br\s*\/?>\s*$/i.test(html) && caretAtLineEnd(ed.el)) html += '<br>';
      const plain = isRich ? E.htmlToText(v) : v;
      const back = after ? (isRich ? E.htmlToText(after) : after).length : 0;
      insertIntoCE(ed.el, html, plain, back);
    }
    return true;
  }

  const KEYS = {
    enter: ['Enter', 13], tab: ['Tab', 9], escape: ['Escape', 27], esc: ['Escape', 27], backspace: ['Backspace', 8], delete: ['Delete', 46],
    up: ['ArrowUp', 38], down: ['ArrowDown', 40], left: ['ArrowLeft', 37], right: ['ArrowRight', 39], space: [' ', 32], home: ['Home', 36], end: ['End', 35],
  };
  function focusables(doc) {
    const view = doc.defaultView || window;
    return Array.from(doc.querySelectorAll('a[href],button,input,select,textarea,[tabindex],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'))
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length && view.getComputedStyle(el).visibility !== 'hidden' && !(el.type === 'hidden'));
  }
  function moveFocus(dir) {
    let cur = deepActive();
    const ed = editableFrom(cur);
    if (ed) cur = ed.el;
    const list = focusables(docOf(cur));
    const i = list.indexOf(cur);
    const next = list[i + dir] || null;
    if (next) {
      next.focus();
      if (next.select && /^(INPUT|TEXTAREA)$/.test(next.tagName)) { try { const l = next.value.length; next.setSelectionRange(l, l); } catch (e) { /* ignore */ } }
      else if (next.isContentEditable) {
        const sel = selFor(next), r = docOf(next).createRange();
        r.selectNodeContents(next); r.collapse(false); sel.removeAllRanges(); sel.addRange(r);
      }
    }
  }
  async function pressKey(spec) {
    const partsK = spec.split('+');
    const name = partsK.pop();
    const mods = new Set(partsK);
    const def = KEYS[name] || [name.length === 1 ? name : name.charAt(0).toUpperCase() + name.slice(1), 0];
    const el = deepActive() || document.body;
    const doc = docOf(el);
    const init = { key: def[0], code: def[0] === ' ' ? 'Space' : def[0], keyCode: def[1], which: def[1], bubbles: true, cancelable: true, composed: true,
      shiftKey: mods.has('shift'), ctrlKey: mods.has('ctrl'), altKey: mods.has('alt'), metaKey: mods.has('meta') || mods.has('cmd') };
    const down = new KeyboardEvent('keydown', init);
    const notCancelled = el.dispatchEvent(down);
    if (notCancelled) {
      const ed = editableFrom(el);
      const k = def[0];
      if (k === 'Enter') {
        if (ed && ed.kind === 'ce') doc.execCommand(init.shiftKey ? 'insertLineBreak' : 'insertParagraph');
        else if (ed && ed.el.tagName === 'TEXTAREA') insertIntoInput(ed.el, '\n', 0);
        else if (ed && ed.el.form) {
          el.dispatchEvent(new KeyboardEvent('keypress', init));
          if (typeof ed.el.form.requestSubmit === 'function') ed.el.form.requestSubmit(); else ed.el.form.submit();
        }
      } else if (k === 'Tab') moveFocus(init.shiftKey ? -1 : 1);
      else if (k === 'Backspace' || k === 'Delete') {
        if (ed) doc.execCommand(k === 'Backspace' ? 'delete' : 'forwardDelete');
      } else if (k.startsWith('Arrow') || k === 'Home' || k === 'End') {
        if (ed && ed.kind === 'input') {
          const c = inputCaret(ed.el);
          let p = c.e;
          if (k === 'ArrowLeft') p = Math.max(0, p - 1);
          else if (k === 'ArrowRight') p = Math.min(ed.el.value.length, p + 1);
          else if (k === 'Home' || k === 'ArrowUp') p = 0;
          else p = ed.el.value.length;
          try { ed.el.setSelectionRange(p, p); } catch (e) { /* ignore */ }
        } else if (ed) {
          const sel = selFor(ed.el);
          const map = { ArrowLeft: ['backward', 'character'], ArrowRight: ['forward', 'character'], ArrowUp: ['backward', 'line'], ArrowDown: ['forward', 'line'], Home: ['backward', 'lineboundary'], End: ['forward', 'lineboundary'] };
          sel.modify('move', map[k][0], map[k][1]);
        }
      } else if (k === ' ' && ed) insertChunk(' ', false, -1);
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    await sleep(30);
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function insertOutput(target, output, isRich, extra) {
    const segs = E.segments(output);
    restoreTarget(target);
    let first = true;
    const lastIdx = segs.length - 1;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.type === 'text') {
        insertChunk(s.v, isRich, i === lastIdx ? s.cursorAt : -1);
      } else {
        if (first && ((target.kind === 'input' && target.start !== target.end) || (target.kind === 'ce' && !target.range.collapsed))) insertChunk('', false, -1);
        if (s.type === 'key') await pressKey(s.v);
        else if (s.type === 'wait') await sleep(s.v);
        else if (s.type === 'click') {
          const el = document.querySelector(s.v) || docOf(deepActive()).querySelector(s.v);
          if (el) el.click(); else toast(`Couldn't find "${s.v}" to click`);
          await sleep(50);
        }
      }
      first = false;
    }
    if (!segs.length) insertChunk('', false, -1);
    if (extra) insertChunk(extra, false, -1);
  }

  // ------------------------------------------------------------- running snippets
  function siteValue(kind, selector, selectionText, pre = {}) {
    switch (kind) {
      case 'url': return location.href;
      case 'domain': case 'host': return location.hostname;
      case 'path': return location.pathname;
      case 'title': return document.title;
      case 'selection': return selectionText || '';
      case 'text': {
        if (!selector) return (document.body ? document.body.innerText : '').slice(0, 20000);
        const el = document.querySelector(selector);
        return el ? (el.innerText || el.textContent || '').trim() : '';
      }
      case 'value': {
        const el = selector && document.querySelector(selector);
        return el ? el.value || '' : '';
      }
      case 'casenumber': return pre.casenumber || '';
      case 'match': return pre['match:' + selector] || '';
      default: throw new Error(`Unknown site property "${kind}" (url, domain, path, title, selection, text, value, match, casenumber)`);
    }
  }
  /** Visible text of the page, including text inside shadow roots and same-origin frames. */
  function deepText(root, max = 400000) {
    let out = '';
    const walk = (node) => {
      for (let c = node.firstChild; c && out.length < max; c = c.nextSibling) {
        if (c.nodeType === 3) { out += c.data; continue; }
        if (c.nodeType !== 1) continue;
        if ((c.tagName === 'INPUT' || c.tagName === 'TEXTAREA') && c.value && c.type !== 'password' && c.type !== 'hidden') out += ' ' + c.value + ' ';
        if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(c.tagName)) continue;
        if (c.checkVisibility && !c.checkVisibility()) continue;
        const sr = shadowOf(c);
        if (sr) walk(sr);
        const fd = frameDoc(c);
        if (fd && fd.body) walk(fd.body);
        walk(c);
        out += ' ';
      }
    };
    if (root) walk(root);
    return out;
  }
  function firstMatch(re, text) {
    const m = re.exec(text || '');
    return m ? (m[1] !== undefined ? m[1] : m[0]).trim() : '';
  }
  /**
   * Salesforce case number: the page title first (Lightning titles record pages "00012345 | Case | …"),
   * then a "Case Number" / "Case #" label in the page, then other open Salesforce tabs.
   */
  async function detectCaseNumber() {
    let num;
    try { num = new RegExp(settings.caseNumberPattern || '\\d{8}').source; } catch (e) { num = '\\d{8}'; }
    const inTitle = new RegExp('(?:^|[^\\w])(' + num + ')(?![\\w])');
    const titled = /\|\s*case\b|\bcase\b/i.test(document.title) ? firstMatch(inTitle, document.title) : '';
    if (titled) return titled;
    const labelled = new RegExp('case\\s*(?:number|no\\.?|#)\\s*[:#]?\\s*(' + num + ')(?![\\w])', 'i');
    const onPage = firstMatch(labelled, deepText(document.body));
    if (onPage) return onPage;
    const r = await send({ type: 'findCaseNumber', pattern: num });
    return (r && r.number) || '';
  }
  async function buildCtx(prep, analysis) {
    const selectionText = String(docOf(deepActive()).getSelection() || document.getSelection() || '');
    let clipboard = '';
    if (analysis.clipboard) {
      const r = await send({ type: 'readClipboard' });
      clipboard = (r && r.text) || '';
    }
    const pre = {};
    if ((analysis.siteKinds && analysis.siteKinds.has('casenumber')) || analysis.rma) pre.casenumber = await detectCaseNumber();
    // {rma: …} reads the current case's RMA: one still in progress first, then the most recently updated.
    const T = SB.Tracking;
    const caseRma = analysis.rma && pre.casenumber
      ? rmas.filter((r) => r.caseNumber === pre.casenumber)
        .sort((a, b) => (T.isOpen(b) - T.isOpen(a)) || ((b.updatedAt || 0) - (a.updatedAt || 0)))[0] || null
      : null;
    if (analysis.siteKinds && analysis.siteKinds.has('match')) {
      const walkMatch = (nodes) => nodes.forEach((n) => {
        if (n.t === 'cmd' && n.name === 'site' && (n.pos[0] || '').toLowerCase() === 'match') {
          const pat = n.named.pattern || n.pos[1] || '';
          if (pat && !(('match:' + pat) in pre)) {
            let re = null;
            try { re = new RegExp(pat, 'i'); } catch (e) { /* bad pattern: no match */ }
            pre['match:' + pat] = re ? firstMatch(re, document.title) || firstMatch(re, deepText(document.body)) : '';
          }
        }
        if (n.body) walkMatch(n.body);
        if (n.branches) n.branches.forEach((b) => walkMatch(b.body));
        if (n.elseBody) walkMatch(n.elseBody);
      });
      walkMatch(prep.tree);
    }
    return {
      now: new Date(), clipboard, isHtml: prep.isHtml, fields: analysis.fields, getSnippet: getSnippetByShortcut,
      userVars: settings.userVars, site: (k, s) => siteValue(k, s, selectionText, pre),
      rma: (field) => rmaValue(caseRma, field),
    };
  }
  function rmaValue(r, field) {
    if (!r) return '';
    const T = SB.Tracking;
    switch (field) {
      case 'tracking': return r.tracking;
      case 'carrier': return T.label(r.carrier);
      case 'link': case 'url': return T.trackingUrl(r.carrier, r.tracking);
      case 'status': return T.statusLabel(r.status);
      case 'rma': case 'rmanumber': return r.rmaNumber || '';
      case 'customer': return r.customer || '';
      case 'notes': return r.notes || '';
      case 'case': case 'casenumber': return r.caseNumber || '';
      default: throw new Error(`Unknown RMA field "${field}" (tracking, carrier, link, status, rma, customer, notes)`);
    }
  }
  /** True if the form would actually show a field (fields can sit in inactive branches or be ask=yes fallbacks). */
  function formHasFields(prep, analysis, ctxBase) {
    const ctx = Object.assign({}, ctxBase, { mode: 'form', values: {}, fieldNodes: {} });
    try { E.render(prep.tree, ctx); } catch (e) { return true; }
    return Object.keys(ctx.fieldNodes).length > 0;
  }

  async function runSnippet(snippet, target, opts = {}) {
    const isRich = snippet.type === 'rich';
    const prep = E.prepare(snippet.content, isRich);
    const analysis = E.analyze(prep.tree, getSnippetByShortcut);
    const ctxBase = await buildCtx(prep, analysis);
    let state = { values: {}, randomCache: {} };
    if (analysis.hasForm && formHasFields(prep, analysis, ctxBase)) {
      state = await openForm(snippet, prep, analysis, ctxBase, target);
      if (!state) {
        if (target) restoreTarget(Object.assign({}, target, target.kind === 'input' ? { start: target.end } : { range: collapsedEnd(target.range) }));
        return;
      }
    }
    const output = E.render(prep.tree, Object.assign({}, ctxBase, { mode: 'output', values: state.values, randomCache: state.randomCache }));
    const plainLen = E.stripMarkers(isRich ? E.htmlToText(output) : output).length;
    if (!target) {
      const plain = E.stripMarkers(isRich ? E.htmlToText(output) : output);
      const html = isRich ? E.stripMarkers(output) : null;
      const r = await send({ type: 'writeClipboard', text: plain, html });
      toast(r && r.ok ? `Copied “${snippet.name}” — paste it with Ctrl+V` : 'Click into a text field first');
    } else {
      await insertOutput(target, output, isRich, opts.extra || '');
    }
    send({ type: 'recordUse', id: snippet.id, chars: Math.max(0, plainLen - (opts.typed || 0)) });
  }
  function collapsedEnd(range) {
    const r = range.cloneRange();
    r.collapse(false);
    return r;
  }

  async function trigger(snippet, ed, c, len, extra) {
    const target = shortcutTarget(ed, c, len);
    if (!target) return;
    busy = true;
    try { await runSnippet(snippet, target, { typed: len, extra }); }
    catch (e) { console.error('[Jotkey]', e); toast('Jotkey: ' + e.message); }
    finally { busy = false; }
  }

  // ------------------------------------------------------------- listeners
  // The same handler functions are attached to this window and to every same-origin iframe that gets
  // focus. addEventListener ignores duplicates, so re-attaching is harmless; that lets us re-attach
  // whenever an editor rewrites its frame with document.open() (which erases listeners).
  function onInput(e) {
    if (!alive() || busy || overlay || settings.triggerMode !== 'immediate' || !enabledHere()) return;
    if (e.isComposing || (e.inputType && !e.inputType.startsWith('insert'))) return;
    const target = e.composedPath ? e.composedPath()[0] : e.target;
    const ed = editableFrom(target && target.nodeType === 1 ? target : null) || editableFrom(deepActive());
    if (!ed) return;
    const c = getContext(ed);
    if (!c || !c.text) return;
    const last = c.text.slice(-1);
    if (!lastChars.has(settings.caseSensitive ? last : last.toLowerCase())) return;
    const m = findMatch(c.text);
    if (m) trigger(m.snippet, ed, c, m.sc.length, '');
  }

  const DELIMS = new Set([' ', 'Tab', 'Enter', '.', ',', ';', ':', '!', '?', ')']);
  function onKeydown(e) {
    if (overlay) {
      if (e.composedPath().includes(overlay.host)) {
        overlay.onKey(e);
        e.stopImmediatePropagation();
      }
      return;
    }
    if (!alive() || busy || settings.triggerMode !== 'delimiter' || !DELIMS.has(e.key) || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !enabledHere()) return;
    const ed = editableFrom(deepActive());
    if (!ed) return;
    const c = getContext(ed);
    if (!c) return;
    const m = findMatch(c.text);
    if (!m) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const extra = e.key === ' ' || (e.key.length === 1 && e.key !== ' ') ? e.key : '';
    trigger(m.snippet, ed, c, m.sc.length, extra);
  }
  function onKeyOther(e) {
    if (overlay && e.composedPath().includes(overlay.host)) { e.stopImmediatePropagation(); return; }
    if (e.type === 'keyup' && !overlay) remember();
  }
  const onFocusin = () => setTimeout(remember, 0);
  const onMouseup = () => { if (!overlay) setTimeout(remember, 0); };
  function onForward(e) {
    if (!alive()) return;
    let msg;
    try { msg = JSON.parse(e.detail); } catch (x) { return; }
    handleMessage(msg, () => {});
  }

  const HANDLERS = [['input', onInput], ['keydown', onKeydown], ['keypress', onKeyOther], ['keyup', onKeyOther], ['focusin', onFocusin], ['mouseup', onMouseup], ['jotkey-forward', onForward]];
  function attachWin(win) {
    if (!win) return;
    try { for (const [type, fn] of HANDLERS) win.addEventListener(type, fn, true); } catch (e) { /* cross-origin */ }
  }
  attachWin(window);
  /** Attach to every same-origin frame along the current focus chain. */
  function syncFrames() {
    if (alive()) deepActive();
  }
  window.addEventListener('blur', () => setTimeout(syncFrames, 0), true);
  setInterval(() => { if (document.hasFocus()) syncFrames(); }, 700);

  let lastFocusPing = 0;
  function remember() {
    if (!alive()) return;
    const ed = editableFrom(deepActive());
    if (!ed) return;
    lastTarget = { ed, target: currentTarget(ed), time: Date.now() };
    if (Date.now() - lastFocusPing > 1500) {
      lastFocusPing = Date.now();
      send({ type: 'editableFocused' });
    }
  }

  function frameHasFocus() {
    if (!document.hasFocus()) return false;
    const a = deepActive();
    // Focus inside a cross-origin frame: that frame's own copy handles it.
    return !(a && (a.tagName === 'IFRAME' || a.tagName === 'FRAME'));
  }

  function handleMessage(msg, sendResponse) {
      if (msg.type === 'scanTracking') {
        // Tracking numbers on this page (text, field values, Lightning components, editor frames).
        detectCaseNumber().then((caseNumber) => sendResponse({
          caseNumber, url: location.href, title: document.title,
          found: SB.Tracking.findInText(deepText(document.body)),
        }), () => sendResponse({ found: [] }));
        return true;
      }
      if (msg.type === 'caseInfo') {
        detectCaseNumber().then((caseNumber) => sendResponse({ caseNumber, url: location.href }), () => sendResponse({}));
        return true;
      }
      if (msg.type === 'jotkeyToast') { toast(msg.text); return; }
      if (msg.type === 'openQuickSearch') {
        if (frameHasFocus() || (window === window.top && !document.hasFocus())) openQuickSearch();
      } else if (msg.type === 'insertSnippet') {
        const sn = snippets.find((s) => s.id === msg.id);
        if (!sn) { sendResponse({ ok: false }); return; }
        const ed = editableFrom(deepActive());
        let target = ed ? currentTarget(ed) : null;
        if (!target && lastTarget && lastTarget.ed.el.isConnected) target = lastTarget.target;
        setTimeout(() => runSnippet(sn, target).catch((e) => toast('Jotkey: ' + e.message)), msg.delay || 0);
        sendResponse({ ok: true, inserted: !!target });
      } else if (msg.type === 'pingJotkey') {
        sendResponse({ ok: true, shortcuts: index.length, enabled: settings.enabled, excluded: Store.isExcluded(settings, location.href) });
      }
  }
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || !msg.type || !alive()) return;
      return handleMessage(msg, sendResponse);
    });
  } catch (e) { /* ignore */ }

  // ------------------------------------------------------------- overlay UI
  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .backdrop { position: fixed; inset: 0; background: rgba(15, 18, 30, .18); pointer-events: auto; }
  .card { position: fixed; pointer-events: auto; width: min(560px, calc(100vw - 24px)); max-height: min(70vh, 640px); display: flex; flex-direction: column;
    background: #fff; color: #1d2130; border: 1px solid #dfe2ea; border-radius: 12px; box-shadow: 0 18px 50px rgba(20, 24, 40, .28);
    font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; overflow: hidden; animation: pop .12s ease-out; }
  @keyframes pop { from { transform: translateY(4px); opacity: 0 } to { transform: none; opacity: 1 } }
  .hd { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid #eceef3; }
  .title { font-weight: 600; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sc { font: 12px ui-monospace, Menlo, monospace; color: #5b61f0; background: #eef0ff; padding: 1px 6px; border-radius: 4px; }
  .x { border: 0; background: none; font-size: 18px; cursor: pointer; color: #8a90a2; padding: 0 4px; }
  .body { padding: 14px; overflow: auto; flex: 1; }
  .body p, .body div { margin: 0; }
  .body ul, .body ol { margin: 4px 0; padding-left: 22px; }
  .ft { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid #eceef3; background: #fafbfc; }
  .hint { flex: 1; color: #8a90a2; font-size: 12px; }
  button.b { font: inherit; border-radius: 8px; padding: 6px 14px; cursor: pointer; border: 1px solid #d5d8e2; background: #fff; color: inherit; }
  button.ok { background: #5b61f0; border-color: #5b61f0; color: #fff; font-weight: 600; }
  .sb-f { font: inherit; font-size: 13px; color: inherit; background: #f6f7ff; border: 1px solid #c9ccf7; border-radius: 6px; padding: 2px 6px; margin: 1px 0; vertical-align: baseline; max-width: 100%; }
  .sb-f:focus { outline: 2px solid #5b61f0; outline-offset: 0; background: #fff; }
  textarea.sb-f { display: block; width: 100%; resize: vertical; }
  .sb-toggle, .sb-multi { display: inline-flex; gap: 10px; align-items: center; background: #f6f7ff; }
  .sb-multi label, .sb-toggle { cursor: pointer; }
  .sb-toggle-body { border-left: 3px solid #c9ccf7; padding-left: 6px; }
  .sb-note { display: block; background: #fff8e1; border: 1px dashed #f0c96a; border-radius: 6px; padding: 4px 8px; margin: 4px 0; color: #6b5310; }
  .sb-badge { display: inline-block; font-size: 11px; background: #eceef3; color: #545a6e; border-radius: 4px; padding: 0 5px; margin: 0 2px; }
  .sb-error { color: #c62828; background: #fdecea; border-radius: 4px; padding: 0 4px; font-size: 12px; }
  .q { width: 100%; border: 0; outline: 0; font: inherit; font-size: 16px; padding: 14px 16px; background: transparent; color: inherit; border-bottom: 1px solid #eceef3; }
  .list { overflow: auto; flex: 1; padding: 6px; }
  .item { display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
  .item.active { background: #eef0ff; }
  .item .nm { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item .pv { grid-column: 1 / -1; color: #6b7185; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .item .fd { color: #8a90a2; font-size: 11px; }
  .empty { padding: 20px; text-align: center; color: #8a90a2; }
  .toast { position: fixed; right: 16px; bottom: 16px; pointer-events: auto; background: #1d2130; color: #fff; padding: 10px 14px; border-radius: 10px; font: 13px system-ui, sans-serif; box-shadow: 0 8px 30px rgba(0,0,0,.25); max-width: 360px; }
  a { color: #5b61f0; }
  @media (prefers-color-scheme: dark) {
    .card { background: #1e2130; color: #e7e9f1; border-color: #343850; }
    .hd, .q { border-color: #2d3145; } .ft { background: #191c29; border-color: #2d3145; }
    .sc { background: #2b2f5a; color: #b4b8ff; }
    button.b { background: #262a3c; border-color: #3a3f58; }
    button.ok { background: #6f74ff; border-color: #6f74ff; }
    .sb-f, .sb-toggle, .sb-multi { background: #262a40; border-color: #4a4f80; }
    .sb-f:focus { background: #1e2130; }
    .sb-note { background: #3a3220; border-color: #806a30; color: #f0dca0; }
    .sb-badge { background: #2d3145; color: #b8bdd0; }
    .item.active { background: #2b2f5a; } .item .pv { color: #9aa0b5; }
    a { color: #9ea2ff; }
  }`;

  function createHost() {
    const host = document.createElement('jotkey-ui');
    host.setAttribute('data-sb-ignore', '');
    host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>`;
    document.documentElement.appendChild(host);
    return { host, root };
  }
  function place(card, rect) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let top, left;
    if (rect && settings.formPosition === 'caret') {
      top = rect.bottom + 8;
      if (top + ch > vh - 8) top = Math.max(8, rect.top - ch - 8);
      left = Math.min(Math.max(8, rect.left), vw - cw - 8);
    } else {
      top = Math.max(8, vh * 0.14);
      left = (vw - cw) / 2;
    }
    card.style.top = Math.max(8, Math.min(top, vh - ch - 8)) + 'px';
    card.style.left = Math.max(8, left) + 'px';
  }

  function openForm(snippet, prep, analysis, ctxBase, target) {
    return new Promise((resolve) => {
      const { host, root } = createHost();
      const bd = document.createElement('div');
      bd.className = 'backdrop';
      const card = document.createElement('div');
      card.className = 'card';
      card.setAttribute('role', 'dialog');
      card.innerHTML = `<div class="hd"><span class="title"></span><span class="sc"></span><button class="x" title="Cancel">×</button></div>
        <div class="body"></div>
        <div class="ft"><span class="hint">Enter or Ctrl+Enter to insert · Esc to cancel</span><button class="b cancel">Cancel</button><button class="b ok">Insert</button></div>`;
      card.querySelector('.title').textContent = snippet.name || 'Snippet';
      card.querySelector('.sc').textContent = snippet.shortcut || '';
      root.append(bd, card);
      const ui = SB.FormUI.mount(card.querySelector('.body'), { tree: prep.tree, isHtml: prep.isHtml, fields: analysis.fields, ctxBase });
      ui.render();
      place(card, targetRect(target));
      ui.focusFirst();
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        overlay = null;
        host.remove();
        resolve(ok ? ui.getState() : null);
      };
      overlay = {
        host,
        onKey(e) {
          if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
          else if (e.key === 'Enter') {
            const t = e.composedPath()[0];
            if (t && ((t.tagName === 'INPUT' && t.type !== 'checkbox') || t.tagName === 'SELECT')) { e.preventDefault(); finish(true); }
          }
        },
      };
      card.querySelector('.ok').addEventListener('click', () => finish(true));
      card.querySelector('.cancel').addEventListener('click', () => finish(false));
      card.querySelector('.x').addEventListener('click', () => finish(false));
      bd.addEventListener('mousedown', () => finish(false));
    });
  }

  function folderName(id) {
    const f = folders.find((x) => x.id === id);
    return f ? f.name : '';
  }
  function openQuickSearch() {
    if (overlay) return;
    const ed = editableFrom(deepActive());
    const target = ed ? currentTarget(ed) : (lastTarget && lastTarget.ed.el.isConnected && Date.now() - lastTarget.time < 60000 ? lastTarget.target : null);
    const { host, root } = createHost();
    const bd = document.createElement('div');
    bd.className = 'backdrop';
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `<input class="q" placeholder="Search snippets by name, shortcut or text…" spellcheck="false"><div class="list"></div>
      <div class="ft"><span class="hint">↑↓ to navigate · Enter to ${target ? 'insert' : 'copy'} · Esc to close</span></div>`;
    root.append(bd, card);
    const q = card.querySelector('.q');
    const list = card.querySelector('.list');
    let items = [], active = 0;
    const off = new Set(folders.filter((f) => f.disabled).map((f) => f.id));
    const plainOf = (s) => (s.type === 'rich' ? E.htmlToText(s.content) : s.content).replace(/\s+/g, ' ');
    function draw() {
      const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      items = snippets
        .filter((s) => !off.has(s.folderId))
        .map((s) => {
          const hay = (s.name + ' ' + (s.shortcut || '') + ' ' + plainOf(s)).toLowerCase();
          if (!terms.every((t) => hay.includes(t))) return null;
          let score = (stats.perSnippet[s.id] && stats.perSnippet[s.id].uses) || 0;
          if (terms.length && (s.shortcut || '').toLowerCase().startsWith(terms[0])) score += 10000;
          if (terms.length && s.name.toLowerCase().startsWith(terms[0])) score += 5000;
          return { s, score };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, 50)
        .map((x) => x.s);
      active = Math.min(active, Math.max(0, items.length - 1));
      list.innerHTML = '';
      if (!items.length) {
        list.innerHTML = '<div class="empty">No snippets found</div>';
        return;
      }
      items.forEach((s, i) => {
        const row = document.createElement('div');
        row.className = 'item' + (i === active ? ' active' : '');
        row.innerHTML = '<span class="nm"></span><span class="sc"></span><span class="pv"></span>';
        row.querySelector('.nm').textContent = s.name;
        row.querySelector('.sc').textContent = s.shortcut || '';
        row.querySelector('.pv').textContent = (folderName(s.folderId) ? folderName(s.folderId) + ' · ' : '') + plainOf(s).slice(0, 140);
        row.addEventListener('mousemove', () => { if (active !== i) { active = i; mark(); } });
        row.addEventListener('click', () => choose(i));
        list.append(row);
      });
    }
    function mark() {
      list.querySelectorAll('.item').forEach((el, i) => el.classList.toggle('active', i === active));
      const el = list.children[active];
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    }
    function close() {
      overlay = null;
      host.remove();
    }
    function choose(i) {
      const sn = items[i];
      close();
      if (!sn) return;
      if (target) restoreTarget(target);
      busy = true;
      runSnippet(sn, target).catch((e) => toast('Jotkey: ' + e.message)).finally(() => { busy = false; });
    }
    overlay = {
      host,
      onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); close(); if (target) restoreTarget(target); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(items.length - 1, active + 1); mark(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); mark(); }
        else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
      },
    };
    q.addEventListener('input', () => { active = 0; draw(); });
    bd.addEventListener('mousedown', () => { close(); if (target) restoreTarget(target); });
    draw();
    place(card, null);
    q.focus();
  }

  let toastTimer = null;
  function toast(msg) {
    if (!settings.showToasts && !/copied|click into|rma tracker/i.test(msg)) return;
    const { host, root } = createHost();
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    root.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => host.remove(), 3500);
    t.addEventListener('click', () => host.remove());
  }

  // Exposed for the dashboard page (which also runs this script for the "Try it" box).
  SB.Content = { runSnippet, openQuickSearch };
})();
