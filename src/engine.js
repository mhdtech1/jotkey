/*
 * Jotkey template engine.
 * Parses snippet text (plain or HTML) containing {commands}, evaluates
 * formulas, and renders output either for insertion or as an interactive form.
 * Works in browsers, service workers and Node (for tests).
 */
(function () {
  'use strict';
  const SB = (globalThis.SB = globalThis.SB || {});

  // Marker characters embedded in rendered output for actions that are not text.
  const M = '\u0001';
  const MARK_CURSOR = M + 'C' + M;

  // ---------------------------------------------------------------- utils
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return isNaN(code) ? m : String.fromCodePoint(code);
      }
      const v = ENT[e.toLowerCase()];
      return v === undefined ? m : v;
    });
  }
  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function textToHtml(s) {
    return escapeHtml(s).replace(/\r?\n/g, '<br>');
  }

  const BLOCK_TAGS = /^(p|div|li|ul|ol|h[1-6]|tr|table|blockquote|pre|section|article|header|footer|dl|dt|dd|hr)$/;
  function htmlToText(html) {
    html = String(html)
      .replace(/<(div|p)\b[^>]*>\s*<br\s*\/?>\s*<\/\1>/gi, '<$1>\n</$1>')
      .replace(/<br\s*\/?>\s*(<\/(div|p|li|h[1-6])>)/gi, '$1');
    let out = '';
    const lists = [];
    const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|<!--[\s\S]*?-->|([^<]+)|</g;
    let m;
    while ((m = re.exec(html))) {
      if (m[3] !== undefined) { out += decodeEntities(m[3]); continue; }
      if (!m[2]) { if (m[0] === '<') out += '<'; continue; }
      const close = !!m[1];
      const tag = m[2].toLowerCase();
      if (tag === 'br') { out += '\n'; continue; }
      if (tag === 'script' || tag === 'style') {
        if (!close) {
          const end = html.toLowerCase().indexOf('</' + tag, re.lastIndex);
          re.lastIndex = end < 0 ? html.length : end;
        }
        continue;
      }
      if (tag === 'img' && !close) {
        const alt = /alt="([^"]*)"/i.exec(m[0]);
        if (alt && alt[1]) out += decodeEntities(alt[1]);
        continue;
      }
      if (BLOCK_TAGS.test(tag)) {
        if (!close) {
          if (out && !out.endsWith('\n')) out += '\n';
          if (tag === 'ul' || tag === 'ol') lists.push({ type: tag, n: 0 });
          if (tag === 'li') {
            const l = lists[lists.length - 1];
            out += '  '.repeat(Math.max(0, lists.length - 1));
            out += l && l.type === 'ol' ? ++l.n + '. ' : '• ';
          }
        } else {
          if (out && !out.endsWith('\n')) out += '\n';
          if (tag === 'ul' || tag === 'ol') lists.pop();
        }
      }
    }
    return out.replace(/ /g, ' ').replace(/\n$/, '');
  }

  // ---------------------------------------------------------------- dates
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const pad = (n, l = 2) => String(Math.abs(n)).padStart(l, '0');
  function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function formatDate(d, fmt, locale) {
    if (!(d instanceof Date) || isNaN(d)) throw new Error('Invalid date');
    fmt = fmt == null || fmt === '' ? 'MMMM D, YYYY' : String(fmt);
    const intl = (opt) => new Intl.DateTimeFormat(locale, opt).format(d);
    const monthName = (len) => (locale ? intl({ month: len }) : len === 'long' ? MONTHS[d.getMonth()] : MONTHS[d.getMonth()].slice(0, 3));
    const dayName = (len) => (locale ? intl({ weekday: len === 'min' ? 'short' : len }) : len === 'long' ? DAYS[d.getDay()] : DAYS[d.getDay()].slice(0, len === 'short' ? 3 : 2));
    return fmt.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|Mo|M|Do|DDDD|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|A|a|Q|X|ZZ|Z/g, (t, lit) => {
      if (lit !== undefined) return lit;
      const h = d.getHours();
      switch (t) {
        case 'YYYY': return String(d.getFullYear());
        case 'YY': return pad(d.getFullYear() % 100);
        case 'MMMM': return monthName('long');
        case 'MMM': return monthName('short');
        case 'MM': return pad(d.getMonth() + 1);
        case 'Mo': return ordinal(d.getMonth() + 1);
        case 'M': return String(d.getMonth() + 1);
        case 'Do': return ordinal(d.getDate());
        case 'DDDD': {
          const start = new Date(d.getFullYear(), 0, 1);
          return pad(Math.floor((d - start) / 864e5) + 1, 3);
        }
        case 'DD': return pad(d.getDate());
        case 'D': return String(d.getDate());
        case 'dddd': return dayName('long');
        case 'ddd': return dayName('short');
        case 'dd': return dayName('min');
        case 'd': return String(d.getDay());
        case 'HH': return pad(h);
        case 'H': return String(h);
        case 'hh': return pad(h % 12 || 12);
        case 'h': return String(h % 12 || 12);
        case 'mm': return pad(d.getMinutes());
        case 'm': return String(d.getMinutes());
        case 'ss': return pad(d.getSeconds());
        case 's': return String(d.getSeconds());
        case 'A': return h < 12 ? 'AM' : 'PM';
        case 'a': return h < 12 ? 'am' : 'pm';
        case 'Q': return String(Math.floor(d.getMonth() / 3) + 1);
        case 'X': return String(Math.floor(d.getTime() / 1000));
        case 'Z':
        case 'ZZ': {
          const off = -d.getTimezoneOffset();
          const sign = off >= 0 ? '+' : '-';
          return sign + pad(Math.floor(Math.abs(off) / 60)) + (t === 'Z' ? ':' : '') + pad(Math.abs(off) % 60);
        }
      }
      return t;
    });
  }
  function addMonths(r, n) {
    const day = r.getDate();
    r.setDate(1);
    r.setMonth(r.getMonth() + Math.round(n));
    const dim = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
    r.setDate(Math.min(day, dim));
  }
  function shiftDate(d, spec) {
    const r = new Date(d);
    const re = /([+-])?\s*(\d+(?:\.\d+)?)\s*(BD|Y|M|W|D|h|m|s)/g;
    let m, any = false;
    while ((m = re.exec(String(spec)))) {
      any = true;
      const n = parseFloat(m[2]) * (m[1] === '-' ? -1 : 1);
      switch (m[3]) {
        case 'Y': addMonths(r, n * 12); break;
        case 'M': addMonths(r, n); break;
        case 'W': r.setDate(r.getDate() + Math.round(n * 7)); break;
        case 'D': r.setDate(r.getDate() + Math.round(n)); break;
        case 'h': r.setTime(r.getTime() + n * 3600e3); break;
        case 'm': r.setTime(r.getTime() + n * 60e3); break;
        case 's': r.setTime(r.getTime() + n * 1e3); break;
        case 'BD': {
          let left = Math.abs(Math.round(n));
          const step = n < 0 ? -1 : 1;
          while (left > 0) {
            r.setDate(r.getDate() + step);
            const wd = r.getDay();
            if (wd !== 0 && wd !== 6) left--;
          }
          break;
        }
      }
    }
    if (!any) throw new Error(`Invalid shift "${spec}" (try +3D, -1M, +2BD)`);
    return r;
  }
  function parseDate(v) {
    if (v instanceof Date) return new Date(v);
    const s = String(v == null ? '' : v).trim();
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    if (/^[+-]\s*\d/.test(s)) return shiftDate(new Date(), s);
    if (/^(now|today)$/i.test(s)) return new Date();
    const d = new Date(s);
    if (isNaN(d)) throw new Error(`"${s}" is not a date`);
    return d;
  }
  function parseDuration(s) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?|m|min)?\s*$/i.exec(String(s || '1s'));
    if (!m) return 1000;
    const n = parseFloat(m[1]);
    const u = (m[2] || 's').toLowerCase();
    const ms = u === 'ms' ? n : u.startsWith('m') ? n * 60000 : n * 1000;
    return Math.min(ms, 60000);
  }

  // ---------------------------------------------------------------- values
  function isNumeric(v) {
    if (typeof v === 'number') return isFinite(v);
    if (typeof v !== 'string') return false;
    return /^\s*-?[$€£¥]?\s*(\d[\d,]*(\.\d+)?|\.\d+)\s*%?\s*$/.test(v);
  }
  function toNum(v) {
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v == null) return 0;
    if (Array.isArray(v)) throw new Error('Expected a number but got a list');
    const s = String(v).trim();
    if (s === '') return 0;
    if (!isNumeric(s)) throw new Error(`"${s}" is not a number`);
    let n = Number(s.replace(/[$€£¥,%\s]/g, ''));
    if (s.endsWith('%')) n /= 100;
    return n;
  }
  function fmtNum(n) {
    if (!isFinite(n)) return String(n);
    return String(Number(n.toPrecision(12)));
  }
  function toStr(v) {
    if (v == null) return '';
    if (Array.isArray(v)) return v.map(toStr).join(', ');
    if (typeof v === 'number') return fmtNum(v);
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    return String(v);
  }
  function truthy(v) {
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      return !(s === '' || s === 'no' || s === 'false' || s === '0');
    }
    return !!v;
  }
  function toList(v) {
    if (Array.isArray(v)) return v;
    if (v == null || v === '') return [];
    return [v];
  }
  function eq(a, b) {
    if (isNumeric(a) && isNumeric(b)) return toNum(a) === toNum(b);
    if (typeof a === 'boolean' || typeof b === 'boolean') return truthy(a) === truthy(b);
    if (Array.isArray(a) || Array.isArray(b)) {
      const la = toList(a), lb = toList(b);
      return la.length === lb.length && la.every((x, i) => eq(x, lb[i]));
    }
    return toStr(a) === toStr(b);
  }
  function cmp(a, b) {
    if (isNumeric(a) && isNumeric(b)) return toNum(a) - toNum(b);
    return toStr(a).localeCompare(toStr(b));
  }

  // ---------------------------------------------------------------- formulas
  function lex(s) {
    const toks = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
        const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
        toks.push({ t: 'num', v: parseFloat(m[0]) });
        i += m[0].length;
        continue;
      }
      if (c === '"' || c === "'" || c === '“' || c === '‘') {
        const close = c === '“' ? '”' : c === '‘' ? '’' : c;
        let j = i + 1, str = '';
        while (j < s.length && s[j] !== close) {
          if (s[j] === '\\' && j + 1 < s.length) {
            j++;
            str += s[j] === 'n' ? '\n' : s[j] === 't' ? '\t' : s[j];
          } else str += s[j];
          j++;
        }
        if (j >= s.length) throw new Error('Missing closing quote');
        toks.push({ t: 'str', v: str });
        i = j + 1;
        continue;
      }
      if (c === '`') {
        const j = s.indexOf('`', i + 1);
        if (j < 0) throw new Error('Missing closing `');
        toks.push({ t: 'id', v: s.slice(i + 1, j), quoted: true });
        i = j + 1;
        continue;
      }
      if (/[A-Za-z_À-ɏͰ-῿぀-￯]/.test(c)) {
        const m = /^[A-Za-z_À-ɏͰ-῿぀-￯][\wÀ-ɏͰ-῿぀-￯]*/.exec(s.slice(i));
        toks.push({ t: 'id', v: m[0] });
        i += m[0].length;
        continue;
      }
      const two = s.substr(i, 2);
      if (['<=', '>=', '<>', '!=', '==', '&&', '||'].includes(two)) {
        toks.push({ t: 'op', v: two });
        i += 2;
        continue;
      }
      if ('+-*/%^&=<>!(),[]'.includes(c)) {
        toks.push({ t: 'op', v: c });
        i++;
        continue;
      }
      throw new Error(`Unexpected character "${c}"`);
    }
    return toks;
  }

  function parseFormula(src) {
    const toks = lex(src);
    let p = 0;
    const peek = () => toks[p];
    const isOp = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v;
    const isKw = (v) => toks[p] && toks[p].t === 'id' && !toks[p].quoted && toks[p].v.toLowerCase() === v;
    const expect = (v) => {
      if (!isOp(v)) throw new Error(`Expected "${v}"`);
      p++;
    };
    function list(close) {
      const items = [];
      if (!isOp(close)) {
        do items.push(parseOr());
        while (isOp(',') && ++p);
      }
      expect(close);
      return items;
    }
    function parseOr() {
      let l = parseAnd();
      while (isKw('or') || isOp('||')) { p++; l = { k: 'or', l, r: parseAnd() }; }
      return l;
    }
    function parseAnd() {
      let l = parseNot();
      while (isKw('and') || isOp('&&')) { p++; l = { k: 'and', l, r: parseNot() }; }
      return l;
    }
    function parseNot() {
      if (isKw('not') || isOp('!')) { p++; return { k: 'not', e: parseNot() }; }
      return parseCmp();
    }
    function parseCmp() {
      let l = parseCat();
      while (peek() && peek().t === 'op' && ['=', '==', '!=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
        const op = toks[p++].v;
        l = { k: 'bin', op, l, r: parseCat() };
      }
      return l;
    }
    function parseCat() {
      let l = parseAdd();
      while (isOp('&')) { p++; l = { k: 'bin', op: '&', l, r: parseAdd() }; }
      return l;
    }
    function parseAdd() {
      let l = parseMul();
      while (isOp('+') || isOp('-')) { const op = toks[p++].v; l = { k: 'bin', op, l, r: parseMul() }; }
      return l;
    }
    function parseMul() {
      let l = parsePow();
      while (isOp('*') || isOp('/') || isOp('%')) { const op = toks[p++].v; l = { k: 'bin', op, l, r: parsePow() }; }
      return l;
    }
    function parsePow() {
      const b = parseUnary();
      if (isOp('^')) { p++; return { k: 'bin', op: '^', l: b, r: parsePow() }; }
      return b;
    }
    function parseUnary() {
      if (isOp('-')) { p++; return { k: 'neg', e: parseUnary() }; }
      if (isOp('+')) { p++; return parseUnary(); }
      return parsePostfix();
    }
    function parsePostfix() {
      let e = parsePrimary();
      for (;;) {
        if (isOp('(')) {
          if (e.k !== 'var') throw new Error('Only functions can be called');
          p++;
          e = { k: 'call', name: e.name.toLowerCase(), args: list(')') };
        } else if (isOp('[')) {
          p++;
          const idx = parseOr();
          expect(']');
          e = { k: 'idx', e, idx };
        } else break;
      }
      return e;
    }
    function parsePrimary() {
      const t = toks[p++];
      if (!t) throw new Error('Formula ends unexpectedly');
      if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
      if (t.t === 'id') {
        if (!t.quoted) {
          const lw = t.v.toLowerCase();
          if (lw === 'true' || lw === 'yes') return { k: 'lit', v: true };
          if (lw === 'false' || lw === 'no') return { k: 'lit', v: false };
        }
        return { k: 'var', name: t.v };
      }
      if (t.t === 'op' && t.v === '(') {
        const e = parseOr();
        expect(')');
        return e;
      }
      if (t.t === 'op' && t.v === '[') return { k: 'list', items: list(']') };
      throw new Error(`Unexpected "${t.v}"`);
    }
    if (!toks.length) throw new Error('Empty formula');
    const ast = parseOr();
    if (p < toks.length) throw new Error(`Unexpected "${toks[p].v}"`);
    return ast;
  }

  const flat = (args) => args.reduce((a, v) => a.concat(Array.isArray(v) ? v : [v]), []);
  const FN = {
    upper: (s) => toStr(s).toUpperCase(),
    lower: (s) => toStr(s).toLowerCase(),
    proper: (s) => toStr(s).toLowerCase().replace(/(^|[\s\-'(/])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()),
    capitalize: (s) => { s = toStr(s); return s.charAt(0).toUpperCase() + s.slice(1); },
    trim: (s) => toStr(s).trim(),
    len: (v) => (Array.isArray(v) ? v.length : toStr(v).length),
    left: (s, n = 1) => toStr(s).slice(0, Math.max(0, toNum(n))),
    right: (s, n = 1) => (toNum(n) > 0 ? toStr(s).slice(-toNum(n)) : ''),
    mid: (s, start, n) => toStr(s).substr(Math.max(0, toNum(start) - 1), n === undefined ? undefined : toNum(n)),
    replace: (s, a, b = '') => toStr(s).split(toStr(a)).join(toStr(b)),
    regexreplace: (s, re, b = '', flags = 'g') => toStr(s).replace(new RegExp(toStr(re), toStr(flags)), toStr(b)),
    regextest: (s, re, flags = '') => new RegExp(toStr(re), toStr(flags)).test(toStr(s)),
    regexextract: (s, re, flags = '') => { const m = new RegExp(toStr(re), toStr(flags)).exec(toStr(s)); return m ? (m[1] !== undefined ? m[1] : m[0]) : ''; },
    contains: (s, sub) => (Array.isArray(s) ? s.some((x) => eq(x, sub)) : toStr(s).toLowerCase().includes(toStr(sub).toLowerCase())),
    startswith: (s, p) => toStr(s).toLowerCase().startsWith(toStr(p).toLowerCase()),
    endswith: (s, p) => toStr(s).toLowerCase().endsWith(toStr(p).toLowerCase()),
    split: (s, sep = ',') => toStr(s).split(toStr(sep)).map((x) => x.trim()).filter((x) => x !== ''),
    join: (l, sep = ', ') => toList(l).map(toStr).join(toStr(sep)),
    count: (l) => toList(l).length,
    sum: (...a) => flat(a).reduce((x, y) => x + toNum(y), 0),
    min: (...a) => Math.min(...flat(a).map(toNum)),
    max: (...a) => Math.max(...flat(a).map(toNum)),
    average: (...a) => { const l = flat(a); return l.length ? l.reduce((x, y) => x + toNum(y), 0) / l.length : 0; },
    round: (x, d = 0) => { const f = Math.pow(10, toNum(d)); return Math.round(toNum(x) * f) / f; },
    floor: (x) => Math.floor(toNum(x)),
    ceil: (x) => Math.ceil(toNum(x)),
    abs: (x) => Math.abs(toNum(x)),
    sqrt: (x) => Math.sqrt(toNum(x)),
    fixed: (x, d = 2) => toNum(x).toFixed(Math.max(0, Math.min(20, toNum(d)))),
    numformat: (x, d = 2) => toNum(x).toLocaleString('en-US', { minimumFractionDigits: toNum(d), maximumFractionDigits: toNum(d) }),
    currency: (x, code = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency: toStr(code) }).format(toNum(x)),
    percent: (x, d = 0) => (toNum(x) * 100).toFixed(toNum(d)) + '%',
    if: (c, a = '', b = '') => (truthy(c) ? a : b),
    not: (v) => !truthy(v),
    number: (v) => toNum(v),
    text: (v) => toStr(v),
    isblank: (v) => toStr(v).trim() === '',
    isnumber: (v) => isNumeric(v),
    repeat: (s, n) => toStr(s).repeat(Math.max(0, Math.min(1000, toNum(n)))),
    reverse: (v) => (Array.isArray(v) ? v.slice().reverse() : toStr(v).split('').reverse().join('')),
    sort: (l) => toList(l).slice().sort(cmp),
    unique: (l) => toList(l).filter((x, i, a) => a.findIndex((y) => eq(x, y)) === i),
    seq: (a, b, step = 1) => { const out = []; const s = toNum(step) || 1; for (let i = toNum(a); s > 0 ? i <= toNum(b) : i >= toNum(b); i += s) { out.push(i); if (out.length > 1000) break; } return out; },
    random: () => Math.random(),
    randint: (a, b) => Math.floor(Math.random() * (toNum(b) - toNum(a) + 1)) + toNum(a),
    choice: (...a) => { const l = flat(a); return l[Math.floor(Math.random() * l.length)]; },
    urlencode: (s) => encodeURIComponent(toStr(s)),
    today: (fmt = 'YYYY-MM-DD') => formatDate(new Date(), toStr(fmt)),
    now: (fmt = 'YYYY-MM-DD HH:mm') => formatDate(new Date(), toStr(fmt)),
    dateformat: (d, fmt = 'MMMM D, YYYY') => formatDate(parseDate(d), toStr(fmt)),
    dateadd: (d, spec, fmt = 'YYYY-MM-DD') => formatDate(shiftDate(parseDate(d), toStr(spec)), toStr(fmt)),
    datediff: (a, b, unit = 'D') => {
      const ms = parseDate(b) - parseDate(a);
      const u = { s: 1e3, m: 6e4, h: 36e5, D: 864e5, W: 6048e5 }[toStr(unit)] || 864e5;
      return Math.trunc(ms / u);
    },
  };
  FN.title = FN.proper;
  FN.avg = FN.average;
  FN.includes = FN.contains;
  FN.str = FN.text;
  FN.length = FN.len;
  FN.datetimeformat = FN.dateformat;

  function evaluate(ast, env) {
    switch (ast.k) {
      case 'lit': return ast.v;
      case 'var': return env.lookup(ast.name);
      case 'list': return ast.items.map((e) => evaluate(e, env));
      case 'neg': return -toNum(evaluate(ast.e, env));
      case 'not': return !truthy(evaluate(ast.e, env));
      case 'and': return truthy(evaluate(ast.l, env)) && truthy(evaluate(ast.r, env));
      case 'or': return truthy(evaluate(ast.l, env)) || truthy(evaluate(ast.r, env));
      case 'idx': {
        const v = evaluate(ast.e, env);
        let i = toNum(evaluate(ast.idx, env));
        const arr = Array.isArray(v) ? v : toStr(v).split('');
        if (i < 0) i = arr.length + i + 1;
        const r = arr[i - 1];
        return r === undefined ? '' : r;
      }
      case 'call': {
        const fn = FN[ast.name];
        if (!fn) throw new Error(`Unknown function "${ast.name}"`);
        return fn(...ast.args.map((a) => evaluate(a, env)));
      }
      case 'bin': {
        const l = evaluate(ast.l, env), r = evaluate(ast.r, env);
        switch (ast.op) {
          case '+':
            if (Array.isArray(l) || Array.isArray(r)) return toList(l).concat(toList(r));
            if (isNumeric(l) && isNumeric(r)) return toNum(l) + toNum(r);
            if ((l === '' || isNumeric(l)) && (r === '' || isNumeric(r))) return toNum(l) + toNum(r);
            return toStr(l) + toStr(r);
          case '-': return toNum(l) - toNum(r);
          case '*': return toNum(l) * toNum(r);
          case '/': {
            const d = toNum(r);
            if (d === 0) throw new Error('Division by zero');
            return toNum(l) / d;
          }
          case '%': return toNum(l) % toNum(r);
          case '^': return Math.pow(toNum(l), toNum(r));
          case '&': return toStr(l) + toStr(r);
          case '=': case '==': return eq(l, r);
          case '!=': case '<>': return !eq(l, r);
          case '<': return cmp(l, r) < 0;
          case '>': return cmp(l, r) > 0;
          case '<=': return cmp(l, r) <= 0;
          case '>=': return cmp(l, r) >= 0;
        }
      }
    }
    throw new Error('Bad formula');
  }

  const formulaCache = new Map();
  function compile(expr) {
    let c = formulaCache.get(expr);
    if (!c) {
      try { c = { ast: parseFormula(expr) }; } catch (e) { c = { err: e.message }; }
      if (formulaCache.size > 2000) formulaCache.clear();
      formulaCache.set(expr, c);
    }
    if (c.err) throw new Error(c.err);
    return c.ast;
  }

  // ---------------------------------------------------------------- tokenizer
  const KNOWN = new Set(['time', 'date', 'clipboard', 'cursor', 'formtext', 'formparagraph', 'formmenu', 'formtoggle', 'endformtoggle',
    'formdate', 'if', 'elseif', 'else', 'endif', 'repeat', 'endrepeat', 'note', 'endnote', 'key', 'wait', 'click', 'site', 'import',
    'user', 'random', 'image', 'link', 'endlink', 'rma']);
  const EXPR_CMDS = new Set(['if', 'elseif', 'repeat']);
  const FORM_CMDS = new Set(['formtext', 'formparagraph', 'formmenu', 'formtoggle', 'formdate']);
  let NODE_ID = 0;

  function findClose(src, i) {
    let depth = 0, inQ = false;
    for (let j = i; j < src.length && j < i + 5000; j++) {
      const ch = src[j];
      if (inQ) {
        if (ch === '\\') { j++; continue; }
        if (ch === '"') inQ = false;
        continue;
      }
      if (ch === '"') { inQ = true; continue; }
      if (ch === '\\') { j++; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth === 0) return j;
        depth--;
      } else if (ch === '\n' && depth === 0 && j - i > 300) return -1;
    }
    return -1;
  }
  function unquote(v) {
    v = v.trim();
    if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') v = v.slice(1, -1).replace(/\\"/g, '"');
    return v.replace(/\\;/g, ';').replace(/\\=/g, '=');
  }
  function splitArgs(s) {
    const parts = [];
    let cur = '', inQ = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length) { cur += c + s[i + 1]; i++; continue; }
      if (c === '"') inQ = !inQ;
      if (c === ';' && !inQ) { parts.push(cur); cur = ''; continue; }
      cur += c;
    }
    parts.push(cur);
    const pos = [], named = {}, order = [];
    for (const raw of parts) {
      if (!raw.trim()) continue;
      const m = /^\s*([A-Za-z_][\w-]*)\s*=(?!=)([\s\S]*)$/.exec(raw);
      if (m) { const k = m[1].toLowerCase(); named[k] = unquote(m[2]); order.push({ k }); }
      else { pos.push(unquote(raw)); order.push({ v: pos[pos.length - 1] }); }
    }
    return { pos, named, order };
  }
  function parseCommand(inner) {
    const s = inner.trim();
    if (!s) return null;
    if (s[0] === '=') return { t: 'cmd', name: '=', expr: s.slice(1).trim() };
    let m = /^([A-Za-z_][\w]*)\s*=(?!=)([\s\S]*)$/.exec(s);
    if (m && !KNOWN.has(m[1].toLowerCase())) return { t: 'cmd', name: 'assign', var: m[1], expr: m[2].trim() };
    m = /^([A-Za-z][\w-]*)\s*(?::([\s\S]*))?$/.exec(s);
    if (!m) return null;
    const name = m[1].toLowerCase();
    if (!KNOWN.has(name)) return null;
    const argStr = (m[2] || '').trim();
    const cmd = { t: 'cmd', name, argStr };
    if (EXPR_CMDS.has(name)) cmd.expr = argStr;
    else Object.assign(cmd, splitArgs(argStr));
    if (FORM_CMDS.has(name)) cmd.form = true;
    return cmd;
  }

  function tokenize(src, isHtml) {
    const toks = [];
    let buf = '', i = 0;
    const n = src.length;
    const pushText = () => { if (buf) { toks.push({ t: 'text', v: buf }); buf = ''; } };
    while (i < n) {
      const c = src[i];
      if (c === '\\' && (src[i + 1] === '{' || src[i + 1] === '}')) { buf += src[i + 1]; i += 2; continue; }
      if (isHtml && c === '<') {
        const j = src.indexOf('>', i);
        if (j < 0) { buf += src.slice(i); break; }
        pushText();
        toks.push({ t: 'tag', v: src.slice(i, j + 1) });
        i = j + 1;
        continue;
      }
      if (c === '{') {
        const end = findClose(src, i + 1);
        if (end < 0) { buf += c; i++; continue; }
        let inner = src.slice(i + 1, end);
        if (isHtml) inner = decodeEntities(inner.replace(/<[^>]*>/g, '')).replace(/ /g, ' ');
        const cmd = parseCommand(inner);
        if (cmd) { pushText(); cmd.raw = src.slice(i, end + 1); toks.push(cmd); }
        else buf += src.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      buf += c;
      i++;
    }
    pushText();
    return toks;
  }

  function buildTree(toks) {
    let pos = 0;
    function hasCloser(open, close) {
      let depth = 0;
      for (let j = pos; j < toks.length; j++) {
        const t = toks[j];
        if (t.t !== 'cmd') continue;
        if (t.name === open) depth++;
        else if (t.name === close) {
          if (depth === 0) return true;
          depth--;
        }
      }
      return false;
    }
    function block(stops) {
      const nodes = [];
      while (pos < toks.length) {
        const tk = toks[pos];
        if (tk.t === 'cmd' && stops && stops.includes(tk.name)) return nodes;
        pos++;
        tk.id = ++NODE_ID;
        if (tk.t !== 'cmd') { nodes.push(tk); continue; }
        if (tk.form) tk.fieldName = (tk.named.name || '').trim() || `field${tk.id}`;
        switch (tk.name) {
          case 'if': {
            const node = { t: 'if', id: tk.id, branches: [], elseBody: null };
            let cond = tk.expr;
            for (;;) {
              const body = block(['elseif', 'else', 'endif']);
              node.branches.push({ cond, body });
              const nx = toks[pos];
              if (!nx) break;
              pos++;
              if (nx.name === 'elseif') { cond = nx.expr; continue; }
              if (nx.name === 'else') {
                node.elseBody = block(['endif']);
                if (toks[pos]) pos++;
              }
              break;
            }
            nodes.push(node);
            break;
          }
          case 'repeat': {
            const body = block(['endrepeat']);
            if (toks[pos]) pos++;
            nodes.push({ t: 'repeat', id: tk.id, expr: tk.expr, body });
            break;
          }
          case 'note': {
            const body = block(['endnote']);
            if (toks[pos]) pos++;
            nodes.push({ t: 'note', id: tk.id, body });
            break;
          }
          case 'link': {
            if (hasCloser('link', 'endlink')) {
              const body = block(['endlink']);
              if (toks[pos]) pos++;
              nodes.push({ t: 'link', id: tk.id, cmd: tk, body });
            } else nodes.push(tk);
            break;
          }
          case 'formtoggle': {
            if (hasCloser('formtoggle', 'endformtoggle')) {
              tk.body = block(['endformtoggle']);
              if (toks[pos]) pos++;
            }
            nodes.push(tk);
            break;
          }
          case 'elseif': case 'else': case 'endif': case 'endrepeat': case 'endnote': case 'endformtoggle': case 'endlink':
            nodes.push({ t: 'text', id: tk.id, v: tk.raw, stray: true });
            break;
          default:
            nodes.push(tk);
        }
      }
      return nodes;
    }
    return block(null);
  }

  const prepCache = new Map();
  function prepare(content, isHtml) {
    const key = (isHtml ? 'h:' : 'p:') + content;
    let p = prepCache.get(key);
    if (!p) {
      p = { tree: buildTree(tokenize(String(content || ''), !!isHtml)), isHtml: !!isHtml };
      if (prepCache.size > 300) prepCache.clear();
      prepCache.set(key, p);
    }
    return p;
  }

  /** Walk a tree (and imported snippets) to find fields and required context. */
  function analyze(tree, getSnippet, depth = 0, acc) {
    acc = acc || { hasForm: false, clipboard: false, site: false, siteKinds: new Set(), fields: new Map(), imports: [], hasActions: false };
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.t === 'if') { n.branches.forEach((b) => walk(b.body)); if (n.elseBody) walk(n.elseBody); continue; }
        if (n.t === 'repeat' || n.t === 'note' || n.t === 'link') { walk(n.body); continue; }
        if (n.t !== 'cmd') continue;
        if (n.form) {
          acc.hasForm = true;
          if (!acc.fields.has(n.fieldName)) acc.fields.set(n.fieldName, n);
          if (n.body) walk(n.body);
        } else if (n.name === 'clipboard') acc.clipboard = true;
        else if (n.name === 'site') {
          acc.site = true;
          acc.siteKinds.add((n.pos[0] || 'url').toLowerCase());
          if (isYes(n.named.ask || '')) {
            // Becomes a text field only when the value can't be found on the page.
            const f = askField(n);
            acc.hasForm = true;
            if (!acc.fields.has(f.fieldName)) acc.fields.set(f.fieldName, f);
          }
        }
        else if (n.name === 'key' || n.name === 'wait' || n.name === 'click') acc.hasActions = true;
        else if (n.name === 'rma') {
          acc.rma = true;
          if (isYes(n.named.ask || '') && (n.pos[0] || 'tracking').toLowerCase() === 'tracking') {
            const f = rmaAskField(n);
            acc.hasForm = true;
            if (!acc.fields.has(f.fieldName)) acc.fields.set(f.fieldName, f);
          }
        }
        else if (n.name === 'import' && getSnippet && depth < 5) {
          const sn = getSnippet(n.pos[0]);
          if (sn) {
            acc.imports.push(sn);
            analyze(prepare(sn.content, sn.type === 'rich').tree, getSnippet, depth + 1, acc);
          }
        }
      }
    };
    walk(tree);
    return acc;
  }

  // ---------------------------------------------------------------- fields
  /** The text field a {site: …; ask=yes} command turns into when nothing is found. */
  function askField(n) {
    if (!n.askNode) {
      const label = n.named.name || ((n.pos[0] || '').toLowerCase() === 'casenumber' ? 'Case number' : 'Value');
      n.askNode = { t: 'cmd', name: 'formtext', form: true, id: n.id, fieldName: label, named: { name: label, cols: n.named.cols || '14' }, pos: [], order: [] };
    }
    return n.askNode;
  }
  function rmaAskField(n) {
    if (!n.askNode) {
      const label = n.named.name || 'Tracking number';
      n.askNode = { t: 'cmd', name: 'formtext', form: true, id: n.id, fieldName: label, named: { name: label, cols: '22' }, pos: [], order: [] };
    }
    return n.askNode;
  }
  function dateFieldFormat(node) {
    return node.named.format || node.pos[0] || 'MMMM D, YYYY';
  }
  function menuOptions(node) {
    if (node.named.options) return node.named.options.split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    const def = node.named.default;
    const multi = isYes(node.named.multiple || '');
    for (const o of node.order || node.pos.map((v) => ({ v }))) {
      if (o.v !== undefined) { if (!out.includes(o.v)) out.push(o.v); }
      else if (o.k === 'default' && def) {
        for (const d of multi ? def.split(',').map((x) => x.trim()).filter(Boolean) : [def]) if (!out.includes(d)) out.push(d);
      }
    }
    return out;
  }
  const isYes = (v) => /^(yes|true|1|on|y)$/i.test(String(v).trim());
  function dateDefaultRaw(node, now) {
    let d = new Date(now || Date.now());
    const def = node.named.default;
    if (def) {
      try { d = /^\s*[+-]\s*\d/.test(def) ? shiftDate(d, def) : parseDate(def); } catch (e) { /* use today */ }
    }
    return formatDate(d, 'YYYY-MM-DD');
  }
  function defaultValue(node, ctx) {
    const def = node.named.default;
    switch (node.name) {
      case 'formtext':
      case 'formparagraph':
        return def == null ? '' : def;
      case 'formmenu': {
        const opts = menuOptions(node);
        if (isYes(node.named.multiple || '')) return def ? def.split(',').map((s) => s.trim()).filter(Boolean) : [];
        return def != null ? def : opts[0] || '';
      }
      case 'formtoggle':
        return def == null ? true : isYes(def);
      case 'formdate': {
        const raw = dateDefaultRaw(node, ctx && ctx.now);
        return formatDate(parseDate(raw), dateFieldFormat(node));
      }
    }
    return '';
  }
  function getFieldValue(ctx, node) {
    const name = node.fieldName;
    if (!Object.prototype.hasOwnProperty.call(ctx.values, name)) ctx.values[name] = defaultValue(node, ctx);
    return ctx.values[name];
  }
  function initValues(fields, ctx) {
    const values = {};
    for (const [name, node] of fields) values[name] = defaultValue(node, ctx);
    return values;
  }

  const normName = (s) => String(s).toLowerCase().replace(/[\s_-]+/g, '_');
  function lookup(name, scope, ctx) {
    if (name in scope) return scope[name];
    const norm = normName(name);
    for (const k in scope) if (normName(k) === norm) return scope[k];
    for (const k of Object.keys(ctx.values)) if (normName(k) === norm) return ctx.values[k];
    if (ctx.fields) for (const [k, node] of ctx.fields) if (normName(k) === norm) return getFieldValue(ctx, node);
    throw new Error(`Unknown name "${name}"`);
  }
  function evalExpr(expr, scope, ctx) {
    return evaluate(compile(expr), { lookup: (n) => lookup(n, scope, ctx) });
  }

  // ---------------------------------------------------------------- render
  function render(tree, ctx) {
    ctx.values = ctx.values || {};
    ctx.scope = ctx.scope || Object.create(null);
    ctx.randomCache = ctx.randomCache || {};
    ctx.fieldNodes = ctx.fieldNodes || {};
    ctx.now = ctx.now || new Date();
    ctx.depth = ctx.depth || 0;
    ctx.iterations = 0;
    const out = [];
    renderNodes(tree, ctx, ctx.scope, out, !!ctx.isHtml);
    return out.join('');
  }

  function renderNodes(nodes, ctx, scope, out, src) {
    const form = ctx.mode === 'form';
    const h = form || src;
    const err = (e) => {
      const msg = '⚠ ' + (e && e.message ? e.message : String(e));
      out.push(h ? `<span class="sb-error">${escapeHtml(msg)}</span>` : `[${msg}]`);
    };
    for (const n of nodes) {
      switch (n.t) {
        case 'text': out.push(h && !src ? textToHtml(n.v) : n.v); break;
        case 'tag': out.push(n.v); break;
        case 'if': {
          let done = false;
          try {
            for (const b of n.branches) {
              if (truthy(evalExpr(b.cond, scope, ctx))) { renderNodes(b.body, ctx, scope, out, src); done = true; break; }
            }
            if (!done && n.elseBody) renderNodes(n.elseBody, ctx, scope, out, src);
          } catch (e) { err(e); }
          break;
        }
        case 'repeat': {
          try {
            const m = /^for\s+([A-Za-z_]\w*)\s+in\s+([\s\S]+)$/i.exec(n.expr.trim());
            let items, varName = null;
            if (m) { varName = m[1]; items = toList(evalExpr(m[2], scope, ctx)); }
            else {
              const count = Math.max(0, Math.floor(toNum(evalExpr(n.expr || '0', scope, ctx))));
              items = Array.from({ length: Math.min(count, 1000) }, (_, i) => i + 1);
            }
            for (const it of items) {
              if (++ctx.iterations > 2000) throw new Error('Too many repeats');
              const child = Object.create(scope);
              if (varName) child[varName] = it;
              renderNodes(n.body, ctx, child, out, src);
            }
          } catch (e) { err(e); }
          break;
        }
        case 'note':
          if (form) {
            out.push('<span class="sb-note">');
            renderNodes(n.body, ctx, scope, out, src);
            out.push('</span>');
          }
          break;
        case 'link': {
          const url = n.cmd.pos[0] || '';
          const safe = /^(https?:|mailto:|tel:)/i.test(url);
          if (h && safe) {
            out.push(`<a href="${escapeHtml(url)}">`);
            renderNodes(n.body, ctx, scope, out, src);
            out.push('</a>');
          } else renderNodes(n.body, ctx, scope, out, src);
          break;
        }
        case 'cmd':
          try { renderCmd(n, ctx, scope, out, src); } catch (e) { err(e); }
          break;
      }
    }
  }

  function renderCmd(n, ctx, scope, out, src) {
    const form = ctx.mode === 'form';
    const h = form || src;
    const emit = (v) => out.push(h ? textToHtml(toStr(v)) : toStr(v));
    const badge = (txt) => out.push(`<span class="sb-badge">${escapeHtml(txt)}</span>`);
    switch (n.name) {
      case 'time':
      case 'date': {
        let d = new Date(ctx.now);
        if (n.named.at) d = parseDate(n.named.at);
        if (n.named.shift) d = shiftDate(d, n.named.shift);
        emit(formatDate(d, n.pos[0] || n.named.format || 'MMMM D, YYYY', n.named.locale));
        break;
      }
      case 'clipboard':
        emit(ctx.clipboard || '');
        break;
      case 'cursor':
        if (!form) out.push(MARK_CURSOR);
        break;
      case 'formtext': case 'formparagraph': case 'formmenu': case 'formdate': case 'formtoggle': {
        const v = getFieldValue(ctx, n);
        if (form) {
          ctx.fieldNodes[n.id] = n;
          out.push(`<span data-sb-node="${n.id}"></span>`);
        }
        if (n.name === 'formtoggle') {
          if (n.body && truthy(v)) {
            if (form) out.push('<span class="sb-toggle-body">');
            renderNodes(n.body, ctx, scope, out, src);
            if (form) out.push('</span>');
          }
        } else if (!form) {
          emit(n.name === 'formmenu' && Array.isArray(v) ? v.map(toStr).join(n.named.sep != null ? n.named.sep : ', ') : v);
        }
        break;
      }
      case '=': {
        const v = evalExpr(n.expr, scope, ctx);
        emit(v);
        break;
      }
      case 'assign':
        scope[n.var] = evalExpr(n.expr, scope, ctx);
        break;
      case 'key': {
        const k = (n.pos[0] || 'enter').toLowerCase().replace(/\s+/g, '');
        const c = Math.max(1, Math.min(50, parseInt(n.named.count || '1', 10) || 1));
        if (form) badge('⌨ ' + k + (c > 1 ? ' ×' + c : ''));
        else for (let i = 0; i < c; i++) out.push(M + 'K:' + k + M);
        break;
      }
      case 'wait': {
        const ms = parseDuration(n.pos[0] || n.named.delay);
        if (form) badge('⏱ wait ' + ms / 1000 + 's');
        else out.push(M + 'W:' + ms + M);
        break;
      }
      case 'click': {
        const sel = (n.pos[0] || '').replace(/\u0001/g, '');
        if (form) badge('🖱 click ' + sel);
        else out.push(M + 'X:' + sel + M);
        break;
      }
      case 'site': {
        const kind = (n.pos[0] || 'url').toLowerCase();
        const v = ctx.site ? ctx.site(kind, n.named.selector || n.named.pattern || n.pos[1]) : '';
        if (!v && isYes(n.named.ask || '')) renderCmd(askField(n), ctx, scope, out, src);
        else emit(v);
        break;
      }
      case 'rma': {
        // The RMA tracked for the current case: tracking, carrier, link, status, rma, customer, notes.
        const field = (n.pos[0] || 'tracking').toLowerCase();
        const v = ctx.rma ? ctx.rma(field) : '';
        if (!v && isYes(n.named.ask || '') && field === 'tracking') {
          renderCmd(rmaAskField(n), ctx, scope, out, src);
        } else emit(v);
        break;
      }
      case 'user': {
        const key = (n.pos[0] || 'name').trim();
        const vars = ctx.userVars || {};
        let v = vars[key];
        if (v === undefined) {
          const k2 = Object.keys(vars).find((k) => normName(k) === normName(key));
          v = k2 ? vars[k2] : '';
        }
        emit(v);
        break;
      }
      case 'random': {
        if (!(n.id in ctx.randomCache)) ctx.randomCache[n.id] = n.pos[Math.floor(Math.random() * n.pos.length)] || '';
        emit(ctx.randomCache[n.id]);
        break;
      }
      case 'image': {
        const url = n.pos[0] || '';
        if (!/^(https?:|data:image\/)/i.test(url)) throw new Error('Image URL must start with https://');
        if (h) out.push(`<img src="${escapeHtml(url)}"${n.named.width ? ` width="${escapeHtml(n.named.width)}"` : ''} alt="${escapeHtml(n.named.alt || '')}">`);
        else out.push(url);
        break;
      }
      case 'link': {
        const url = n.pos[0] || '';
        const text = n.pos[1] || n.named.text || url;
        if (h && /^(https?:|mailto:|tel:)/i.test(url)) out.push(`<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`);
        else emit(text === url ? url : `${text} (${url})`);
        break;
      }
      case 'import': {
        const sc = n.pos[0] || '';
        if (ctx.depth >= 5) throw new Error('Imports nested too deeply');
        const sn = ctx.getSnippet ? ctx.getSnippet(sc) : null;
        if (!sn) throw new Error(`No snippet with shortcut "${sc}"`);
        const p = prepare(sn.content, sn.type === 'rich');
        const childH = form || p.isHtml;
        const sub = [];
        ctx.depth++;
        try { renderNodes(p.tree, ctx, scope, sub, p.isHtml); } finally { ctx.depth--; }
        let s = sub.join('');
        if (h && !childH) s = textToHtml(s);
        else if (!h && childH) s = htmlToText(s);
        out.push(s);
        break;
      }
      default:
        out.push(h && !src ? textToHtml(n.raw || '') : n.raw || '');
    }
  }

  /** Split rendered output into text / action segments. */
  function segments(output) {
    const pieces = String(output).split(M);
    const segs = [];
    let cur = { type: 'text', v: '', cursorAt: -1 };
    pieces.forEach((p, i) => {
      if (i % 2 === 0) { cur.v += p; return; }
      if (p === 'C') { if (cur.cursorAt < 0) cur.cursorAt = cur.v.length; return; }
      if (cur.v || cur.cursorAt >= 0) segs.push(cur);
      cur = { type: 'text', v: '', cursorAt: -1 };
      const kind = p[0], val = p.slice(2);
      if (kind === 'K') segs.push({ type: 'key', v: val });
      else if (kind === 'W') segs.push({ type: 'wait', v: parseInt(val, 10) || 0 });
      else if (kind === 'X') segs.push({ type: 'click', v: val });
    });
    if (cur.v || cur.cursorAt >= 0) segs.push(cur);
    return segs;
  }
  function stripMarkers(s) {
    return String(s).replace(/\u0001[^\u0001]*\u0001/g, '');
  }

  // ---------------------------------------------------------------- sanitizer (DOM only)
  const BAD_TAGS = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'BASE', 'FORM', 'FRAME', 'FRAMESET', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);
  function sanitizeHtml(html) {
    if (typeof document === 'undefined') return html;
    const t = document.createElement('template');
    t.innerHTML = html;
    const walk = (root) => {
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (BAD_TAGS.has(el.tagName)) { el.remove(); continue; }
        for (const a of Array.from(el.attributes)) {
          const n = a.name.toLowerCase();
          if (n.startsWith('on')) el.removeAttribute(a.name);
          else if ((n === 'href' || n === 'src' || n === 'xlink:href' || n === 'action' || n === 'formaction') &&
            /^\s*(javascript|vbscript|data:(?!image\/))/i.test(a.value)) el.removeAttribute(a.name);
        }
      }
    };
    walk(t.content);
    return t.innerHTML;
  }

  SB.Engine = {
    MARK_CURSOR, KNOWN, dateFieldFormat, prepare, analyze, render, segments, stripMarkers, initValues, defaultValue, dateDefaultRaw, menuOptions,
    formatDate, shiftDate, parseDate, parseDuration, evalFormula: (expr, vars = {}) => evalExpr(expr, Object.assign(Object.create(null), vars), { values: {} }),
    htmlToText, textToHtml, escapeHtml, decodeEntities, sanitizeHtml, toStr, truthy, isYes, FN,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = SB.Engine;
})();
