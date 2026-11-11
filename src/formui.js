/* Interactive form renderer: shows a snippet with live, editable fields. */
(function () {
  'use strict';
  const SB = (globalThis.SB = globalThis.SB || {});
  const E = SB.Engine;

  function mount(container, opts) {
    const values = opts.values || {};
    const randomCache = opts.randomCache || {};
    const rawDates = {};
    const controls = new Map();
    let queued = false;
    const doc = container.ownerDocument;

    for (const [name, node] of opts.fields) {
      if (node.name === 'formdate' && !(name in rawDates)) rawDates[name] = E.dateDefaultRaw(node, opts.ctxBase.now);
    }

    function ctx() {
      return Object.assign({}, opts.ctxBase, {
        mode: 'form', values, randomCache, fields: opts.fields, isHtml: opts.isHtml, fieldNodes: {}, scope: Object.create(null),
      });
    }

    function schedule() {
      if (queued) return;
      queued = true;
      (doc.defaultView || globalThis).requestAnimationFrame(() => {
        queued = false;
        render();
        if (opts.onChange) opts.onChange();
      });
    }

    function sizeText(el, cols) {
      if (cols) { el.style.width = cols + 'ch'; return; }
      const len = Math.max((el.value || '').length, (el.placeholder || '').length, 6);
      el.style.width = Math.min(48, len + 2) + 'ch';
    }

    function getControl(node) {
      if (controls.has(node.id)) return controls.get(node.id);
      const name = node.fieldName;
      const label = node.named.name ? node.named.name : '';
      let el;
      switch (node.name) {
        case 'formtext': {
          el = doc.createElement('input');
          el.type = 'text';
          el.className = 'sb-f sb-text';
          el.placeholder = label || 'text';
          el.addEventListener('input', (e) => {
            values[name] = el.value;
            sizeText(el, parseInt(node.named.cols, 10));
            if (!e.isComposing) schedule();
          });
          break;
        }
        case 'formparagraph': {
          el = doc.createElement('textarea');
          el.className = 'sb-f sb-para';
          el.rows = parseInt(node.named.rows, 10) || 3;
          el.cols = parseInt(node.named.cols, 10) || 40;
          el.placeholder = label || 'paragraph';
          el.addEventListener('input', (e) => { values[name] = el.value; if (!e.isComposing) schedule(); });
          break;
        }
        case 'formmenu': {
          const options = E.menuOptions(node);
          if (E.isYes(node.named.multiple || '')) {
            el = doc.createElement('span');
            el.className = 'sb-f sb-multi';
            el.title = label;
            for (const o of options) {
              const lab = doc.createElement('label');
              const cb = doc.createElement('input');
              cb.type = 'checkbox';
              cb.value = o;
              cb.addEventListener('change', () => {
                values[name] = Array.from(el.querySelectorAll('input:checked')).map((c) => c.value);
                schedule();
              });
              lab.append(cb, doc.createTextNode(' ' + o));
              el.append(lab);
            }
          } else {
            el = doc.createElement('select');
            el.className = 'sb-f sb-menu';
            for (const o of options) {
              const op = doc.createElement('option');
              op.value = o;
              op.textContent = o;
              el.append(op);
            }
            el.addEventListener('change', () => { values[name] = el.value; schedule(); });
          }
          break;
        }
        case 'formdate': {
          el = doc.createElement('input');
          el.type = 'date';
          el.className = 'sb-f sb-date';
          el.addEventListener('change', () => {
            if (!el.value) return;
            rawDates[name] = el.value;
            values[name] = E.formatDate(E.parseDate(el.value), E.dateFieldFormat(node));
            schedule();
          });
          break;
        }
        case 'formtoggle': {
          el = doc.createElement('label');
          el.className = 'sb-f sb-toggle';
          const cb = doc.createElement('input');
          cb.type = 'checkbox';
          el.append(cb, doc.createTextNode(' ' + (label || 'Include')));
          cb.addEventListener('change', () => { values[name] = cb.checked; schedule(); });
          break;
        }
      }
      el.dataset.field = name;
      if (label) el.title = label;
      controls.set(node.id, el);
      return el;
    }

    function sync(el, node) {
      const v = values[node.fieldName];
      const active = el.getRootNode().activeElement;
      if (active === el || el.contains(active)) return;
      switch (node.name) {
        case 'formtext':
          el.value = E.toStr(v);
          sizeText(el, parseInt(node.named.cols, 10));
          break;
        case 'formparagraph': el.value = E.toStr(v); break;
        case 'formmenu':
          if (el.tagName === 'SELECT') el.value = E.toStr(v);
          else el.querySelectorAll('input').forEach((c) => { c.checked = (Array.isArray(v) ? v : [v]).includes(c.value); });
          break;
        case 'formdate': el.value = rawDates[node.fieldName] || ''; break;
        case 'formtoggle': el.querySelector('input').checked = E.truthy(v); break;
      }
    }

    function render() {
      const root = container.getRootNode();
      const active = root.activeElement;
      let focus = null;
      if (active && container.contains(active)) {
        try { focus = { el: active, s: active.selectionStart, e: active.selectionEnd }; } catch (e) { focus = { el: active }; }
      }
      const c = ctx();
      let html;
      try { html = E.render(opts.tree, c); } catch (e) { html = `<span class="sb-error">⚠ ${E.escapeHtml(e.message)}</span>`; }
      container.innerHTML = E.sanitizeHtml(html);
      container.querySelectorAll('[data-sb-node]').forEach((span) => {
        const node = c.fieldNodes[span.getAttribute('data-sb-node')];
        if (!node) return;
        const el = getControl(node);
        span.replaceWith(el);
        sync(el, node);
      });
      if (focus && focus.el.isConnected && root.activeElement !== focus.el) {
        focus.el.focus({ preventScroll: true });
        try { if (focus.s != null) focus.el.setSelectionRange(focus.s, focus.e); } catch (e) { /* not a text control */ }
      }
    }

    return {
      render,
      values,
      randomCache,
      focusFirst() {
        const first = container.querySelector('input,select,textarea');
        if (first) {
          first.focus({ preventScroll: true });
          if (first.select && first.type === 'text') first.select();
        }
      },
      getState: () => ({ values, randomCache }),
    };
  }

  SB.FormUI = { mount };
})();
