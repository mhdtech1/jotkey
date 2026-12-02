/* Shared data helpers: defaults, sample snippets, site exclusion. */
(function () {
  'use strict';
  const SB = (globalThis.SB = globalThis.SB || {});

  const DEFAULT_SETTINGS = {
    enabled: true,
    triggerMode: 'immediate', // 'immediate' | 'delimiter'
    caseSensitive: false,
    wordBoundary: true,
    excludedSites: [],
    userVars: { name: 'Your Name', email: 'you@example.com', company: 'Your Company', phone: '' },
    syncEnabled: false,
    defaultType: 'rich',
    theme: 'system',
    formPosition: 'caret', // 'caret' | 'center'
    showToasts: true,
    caseNumberPattern: '\\d{8}', // Salesforce case number format, as a regular expression
  };

  function uid(prefix = '') {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function emptyStats() {
    return { total: 0, chars: 0, perSnippet: {}, daily: {} };
  }

  function normalizeSettings(s) {
    s = s || {};
    return Object.assign({}, DEFAULT_SETTINGS, s, { userVars: Object.assign({}, DEFAULT_SETTINGS.userVars, s.userVars || {}) });
  }

  async function loadAll() {
    const d = await chrome.storage.local.get(['snippets', 'folders', 'settings', 'stats']);
    return {
      snippets: d.snippets || [],
      folders: d.folders || [],
      settings: normalizeSettings(d.settings),
      stats: d.stats || emptyStats(),
    };
  }

  function globToRegex(p) {
    return new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
  }
  /** Exclusion entries: "example.com" (also matches subdomains), "*.example.com", or a URL prefix "https://site.com/path". */
  function isExcluded(settings, url) {
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    const host = u.hostname;
    for (let raw of settings.excludedSites || []) {
      raw = String(raw).trim();
      if (!raw || raw.startsWith('#')) continue;
      if (/^[a-z]+:\/\//i.test(raw)) {
        if (url.startsWith(raw) || globToRegex(raw + '*').test(url)) return true;
        continue;
      }
      if (raw.includes('*')) {
        if (globToRegex(raw).test(host)) return true;
      } else if (host === raw || host.endsWith('.' + raw)) return true;
    }
    return false;
  }

  SB.Store = { DEFAULT_SETTINGS, uid, emptyStats, normalizeSettings, loadAll, isExcluded };
})();
