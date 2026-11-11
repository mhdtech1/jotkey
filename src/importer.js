/*
 * Import snippets from other tools.
 * Handles Jotkey backups, Text Blaze JSON exports (including Quill/Delta rich text),
 * CSV files (Text Blaze's "shortcut, snippet, name" layout or headed columns) and
 * generic JSON from other text expanders. Exported as SB.Importer and for Node tests.
 */
(function () {
  'use strict';
  const SB = (globalThis.SB = globalThis.SB || {});
  const E = SB.Engine || (typeof require !== 'undefined' ? require('./engine.js') : null);
  const esc = E.escapeHtml;
  let idn = 0;
  const uid = (p) => p + Date.now().toString(36) + (++idn).toString(36) + Math.random().toString(36).slice(2, 6);

  const SHORTCUT_KEYS = ['shortcut', 'trigger', 'abbreviation', 'abbr', 'keyword', 'key', 'shortCut', 'shortcode'];
  const NAME_KEYS = ['name', 'title', 'label', 'description'];
  const CONTENT_KEYS = ['content', 'text', 'snippet', 'html', 'body', 'phrase', 'expansion', 'value', 'replacement', 'delta', 'data'];
  const CHILD_KEYS = ['snippets', 'items', 'children', 'phrases', 'entries', 'folders', 'groups'];
  const pick = (o, keys) => { for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; return undefined; };

  // ---------------------------------------------------------------- Quill Delta → HTML
  function isDelta(v) {
    return v && typeof v === 'object' && Array.isArray(v.ops);
  }
  function inlineHtml(text, a) {
    let h = esc(text);
    if (!a) return h;
    if (a.code) h = `<code>${h}</code>`;
    if (a.bold) h = `<b>${h}</b>`;
    if (a.italic) h = `<i>${h}</i>`;
    if (a.underline) h = `<u>${h}</u>`;
    if (a.strike) h = `<s>${h}</s>`;
    const style = [];
    if (a.color && /^[#\w(),.\s%]+$/.test(a.color)) style.push(`color:${a.color}`);
    if (a.background && /^[#\w(),.\s%]+$/.test(a.background)) style.push(`background-color:${a.background}`);
    if (style.length) h = `<span style="${style.join(';')}">${h}</span>`;
    if (a.link && /^(https?:|mailto:|tel:)/i.test(a.link)) h = `<a href="${esc(a.link)}">${h}</a>`;
    return h;
  }
  function deltaToHtml(delta, warn) {
    const lines = [];
    let cur = [];
    for (const op of delta.ops) {
      if (typeof op.insert === 'string') {
        const parts = op.insert.split('\n');
        parts.forEach((p, i) => {
          if (p) cur.push(inlineHtml(p, op.attributes));
          if (i < parts.length - 1) { lines.push({ html: cur.join(''), attrs: (op.attributes || {}) }); cur = []; }
        });
      } else if (op.insert && typeof op.insert === 'object') {
        const ins = op.insert;
        if (ins.image) cur.push(`<img src="${esc(ins.image)}" alt="">`);
        else {
          // Unknown embed (e.g. a form field stored as an object): keep any text-like payload.
          const key = Object.keys(ins)[0];
          const val = ins[key];
          if (typeof val === 'string' && val.trim().startsWith('{')) cur.push(esc(val));
          else if (warn) warn(`an embedded "${key}" item`);
        }
      }
    }
    if (cur.length) lines.push({ html: cur.join(''), attrs: {} });
    let out = '', list = null;
    for (const l of lines) {
      const type = l.attrs.list === 'ordered' ? 'ol' : l.attrs.list ? 'ul' : null;
      if (list && list !== type) { out += `</${list}>`; list = null; }
      if (type) {
        if (!list) { out += `<${type}>`; list = type; }
        out += `<li>${l.html || '<br>'}</li>`;
      } else if (l.attrs.header) {
        const n = Math.min(6, Math.max(1, +l.attrs.header || 3));
        out += `<h${n}>${l.html}</h${n}>`;
      } else out += `<div>${l.html || '<br>'}</div>`;
    }
    if (list) out += `</${list}>`;
    return out;
  }

  // ---------------------------------------------------------------- content normalization
  const RICH_TAGS = /<(b|strong|i|em|u|s|strike|a|img|ul|ol|li|h[1-6]|span|font|table|code|blockquote)\b/i;
  const ANY_TAG = /<\/?(div|p|br|b|strong|i|em|u|s|a|img|ul|ol|li|span|h[1-6]|font|table|tr|td)\b[^>]*>/i;
  /** Returns { type: 'rich'|'plain', content } from whatever the source stored. */
  function normalizeContent(raw, warn) {
    if (raw == null) return { type: 'plain', content: '' };
    if (typeof raw === 'string') {
      const t = raw.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && /"ops"\s*:/.test(t)) {
        try { return normalizeContent(JSON.parse(t), warn); } catch (e) { /* not JSON: treat as text */ }
      }
      if (ANY_TAG.test(raw)) {
        const html = E.sanitizeHtml(raw);
        return RICH_TAGS.test(html) ? { type: 'rich', content: html } : { type: 'plain', content: E.htmlToText(html) };
      }
      return { type: 'plain', content: raw.replace(/\r\n?/g, '\n') };
    }
    if (isDelta(raw)) return normalizeContent(deltaToHtml(raw, warn), warn);
    if (typeof raw === 'object') {
      if (isDelta(raw.delta)) return normalizeContent(raw.delta, warn);
      const inner = pick(raw, ['html', 'delta', 'text', 'content', 'value', 'plain']);
      if (inner !== undefined && inner !== raw) return normalizeContent(inner, warn);
    }
    return { type: 'plain', content: String(raw) };
  }

  /** Commands in braces that this engine doesn't understand (left as literal text). */
  const KNOWN_EXTRA = new Set(['=']);
  function unsupportedCommands(content) {
    const text = /<[a-z]/i.test(content) ? E.htmlToText(content) : content;
    const found = new Set();
    const re = /(^|[^\\])\{\s*([a-zA-Z][\w-]*)\s*(:|\})/g;
    let m;
    while ((m = re.exec(text))) {
      const name = m[2].toLowerCase();
      if (!E.KNOWN.has(name) && !KNOWN_EXTRA.has(name)) found.add(name);
    }
    return [...found];
  }

  // ---------------------------------------------------------------- CSV
  function parseCSV(text) {
    const rows = [];
    let row = [], cur = '', q = false;
    const delim = (text.split('\n')[0].match(/\t/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? '\t' : ',';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"' && cur === '') q = true;
      else if (c === delim) { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); rows.push(row); row = []; cur = '';
      } else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim()));
  }
  function fromCSV(text) {
    const rows = parseCSV(text.replace(/^﻿/, ''));
    if (!rows.length) throw new Error('The file is empty');
    const head = rows[0].map((h) => h.trim().toLowerCase());
    const find = (...names) => head.findIndex((h) => names.includes(h));
    let cols = {
      shortcut: find('shortcut', 'trigger', 'abbreviation', 'keyword'),
      content: find('content', 'snippet', 'text', 'body', 'expansion', 'phrase', 'html'),
      name: find('name', 'title', 'label', 'description'),
      folder: find('folder', 'group', 'category'),
      type: find('type', 'format'),
    };
    if (cols.content < 0 && cols.shortcut < 0) {
      // No header: Text Blaze's CSV layout is shortcut, snippet, name.
      cols = { shortcut: 0, content: 1, name: rows[0].length > 2 ? 2 : -1, folder: -1, type: -1 };
    } else rows.shift();
    if (cols.content < 0) throw new Error('Couldn’t find a column with the snippet text (name it "content" or "snippet")');
    return rows.map((r) => {
      const get = (i) => (i >= 0 && r[i] != null ? r[i] : '');
      const t = get(cols.type).toLowerCase();
      return { shortcut: get(cols.shortcut), name: get(cols.name), content: get(cols.content), folder: get(cols.folder), type: t === 'rich' || t === 'plain' ? t : undefined };
    });
  }

  // ---------------------------------------------------------------- JSON
  function looksLikeSnippet(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    const c = pick(o, CONTENT_KEYS);
    if (c === undefined) return false;
    if (typeof c === 'object' && !isDelta(c) && !isDelta(c.delta) && pick(c, ['html', 'text', 'delta', 'content']) === undefined) return false;
    return pick(o, SHORTCUT_KEYS) !== undefined || pick(o, NAME_KEYS) !== undefined;
  }
  function fromJSON(data) {
    const out = [];
    const seen = new Set();
    const walk = (node, folder, depth) => {
      if (!node || typeof node !== 'object' || depth > 12 || seen.has(node)) return;
      seen.add(node);
      if (Array.isArray(node)) { node.forEach((n) => walk(n, folder, depth + 1)); return; }
      if (looksLikeSnippet(node) && !CHILD_KEYS.some((k) => Array.isArray(node[k]) && node[k].length)) {
        const sc = pick(node, SHORTCUT_KEYS);
        out.push({
          shortcut: typeof sc === 'string' ? sc : '',
          name: String(pick(node, NAME_KEYS) || ''),
          raw: pick(node, CONTENT_KEYS),
          folder: folder || (typeof node.folder === 'string' ? node.folder : '') || '',
          folderRef: node.folderId || node.folder_id || node.parent_id || node.parentId,
          type: node.type === 'rich' || node.type === 'plain' ? node.type : undefined,
        });
        return;
      }
      // A folder: has a name and a list of children.
      const childKey = CHILD_KEYS.find((k) => Array.isArray(node[k]));
      const fname = pick(node, ['name', 'title', 'label']);
      const next = childKey && typeof fname === 'string' ? (folder ? folder + ' / ' : '') + fname : folder;
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, k === childKey ? next : folder, depth + 1);
      }
    };
    walk(data, '', 0);
    // Resolve folder ids to names when folders are listed separately.
    const folderList = Array.isArray(data && data.folders) ? data.folders : [];
    const byId = {};
    folderList.forEach((f) => { if (f && f.id != null) byId[f.id] = f.name || f.title; });
    out.forEach((s) => { if (!s.folder && s.folderRef != null && byId[s.folderRef]) s.folder = byId[s.folderRef]; });
    return out;
  }

  // ---------------------------------------------------------------- entry point
  /**
   * Parse a file's text into { folders, snippets, warnings, source }.
   * Snippets get fresh ids and point at the new folders.
   */
  function parse(text, filename) {
    const t = String(text || '').replace(/^﻿/, '').trim();
    if (!t) throw new Error('The file is empty');
    let rows, source;
    const isJSON = t.startsWith('{') || t.startsWith('[');
    if (isJSON && !/\.(csv|tsv|txt)$/i.test(filename || '')) {
      let data;
      try { data = JSON.parse(t); } catch (e) { throw new Error('This file isn’t valid JSON: ' + e.message); }
      if (data && data.app === 'jotkey') source = 'Jotkey backup';
      else if (/blaze/i.test(JSON.stringify(data).slice(0, 2000)) || /blaze/i.test(filename || '')) source = 'Text Blaze';
      else source = 'JSON';
      rows = fromJSON(data);
      if (!rows.length) throw new Error('Couldn’t find any snippets in this JSON file');
    } else {
      rows = fromCSV(t);
      source = 'CSV';
    }

    const warnings = [];
    const folders = [];
    const fByName = {};
    const folderFor = (name) => {
      name = (name || '').trim() || (source === 'Jotkey backup' ? 'Imported' : `Imported from ${source}`);
      if (!fByName[name]) { fByName[name] = { id: uid('f_'), name, disabled: false, order: 0 }; folders.push(fByName[name]); }
      return fByName[name].id;
    };
    const unsupported = {};
    const snippets = rows.map((r) => {
      const embeds = new Set();
      const norm = r.raw !== undefined ? normalizeContent(r.raw, (w) => embeds.add(w)) : normalizeContent(r.content);
      let { type, content } = norm;
      if (r.type === 'plain' && type === 'rich') { type = 'plain'; content = E.htmlToText(content); }
      if (r.type === 'rich' && type === 'plain') { type = 'rich'; content = E.textToHtml(content); }
      const shortcut = String(r.shortcut || '').replace(/\s+/g, '');
      const name = (r.name || '').trim() || (shortcut ? shortcut.replace(/^\W+/, '') : '') || E.htmlToText(content).slice(0, 40).trim() || 'Untitled';
      for (const c of unsupportedCommands(content)) (unsupported[c] = unsupported[c] || []).push(name);
      if (embeds.size) warnings.push(`“${name}” contained ${[...embeds].join(', ')} that couldn’t be converted.`);
      return { id: uid('s_'), name, shortcut, type, content, folderId: folderFor(r.folder), createdAt: Date.now(), updatedAt: Date.now() };
    });
    for (const [cmd, names] of Object.entries(unsupported)) {
      warnings.push(`{${cmd}} isn’t supported, so it will be typed out as-is in: ${names.slice(0, 5).map((n) => '“' + n + '”').join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}.`);
    }
    return { folders, snippets, warnings, source };
  }

  SB.Importer = { parse, deltaToHtml, normalizeContent, unsupportedCommands, parseCSV };
  if (typeof module !== 'undefined' && module.exports) module.exports = SB.Importer;
})();
