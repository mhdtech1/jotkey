/*
 * Shipment tracking numbers and the RMA tracker's data.
 * Detects the carrier from a tracking number's format, builds carrier tracking links,
 * finds tracking numbers in page text, and saves RMAs to chrome.storage.local ("rmas").
 * Works in pages, the service worker and Node (for tests).
 */
(function () {
  'use strict';
  const SB = (globalThis.SB = globalThis.SB || {});

  const CARRIERS = {
    ups: { label: 'UPS', url: (n) => `https://www.ups.com/track?tracknum=${n}` },
    fedex: { label: 'FedEx', url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${n}` },
    usps: { label: 'USPS', url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}` },
    dhl: { label: 'DHL', url: (n) => `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}` },
    amazon: { label: 'Amazon', url: (n) => `https://track.amazon.com/tracking/${n}` },
    ontrac: { label: 'OnTrac', url: (n) => `https://www.ontrac.com/tracking/?number=${n}` },
    canadapost: { label: 'Canada Post', url: (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${n}` },
    other: { label: 'Other', url: (n) => `https://www.google.com/search?q=${encodeURIComponent('track ' + n)}` },
  };

  // Ordered: the first match wins. "strong" formats are unmistakable; weak ones (plain digit runs)
  // are only picked out of page text when a shipping word is nearby.
  const PATTERNS = [
    { carrier: 'ups', strong: true, re: /^1Z[0-9A-Z]{16}$/ },
    { carrier: 'amazon', strong: true, re: /^TBA\d{12}$/ },
    { carrier: 'usps', strong: true, re: /^[A-Z]{2}\d{9}US$/ },
    { carrier: 'canadapost', strong: true, re: /^[A-Z]{2}\d{9}CA$/ },
    { carrier: 'ontrac', strong: true, re: /^[CD]\d{14}$/ },
    { carrier: 'dhl', strong: true, re: /^(JJD|JVGL)\d{10,18}$/ },
    { carrier: 'fedex', strong: true, re: /^96\d{20}$/ }, // FedEx Ground 96…
    { carrier: 'usps', strong: true, re: /^(9[1-5]|82)\d{18,20}$/ }, // USPS 92…/93…/94…/95… (20–22 digits)
    { carrier: 'usps', strong: false, re: /^(70|23|03)\d{18}$/ }, // USPS certified mail (20 digits)
    { carrier: 'fedex', strong: false, re: /^(\d{12}|\d{15})$/ },
    { carrier: 'dhl', strong: false, re: /^\d{10}$/ },
    { carrier: 'usps', strong: false, re: /^\d{20,22}$/ },
  ];

  function normalize(raw) {
    return String(raw || '').toUpperCase().replace(/[\s-]/g, '');
  }
  /** { carrier, label, strong } for a tracking number, or null if it doesn't look like one. */
  function detect(raw) {
    const n = normalize(raw);
    for (const p of PATTERNS) if (p.re.test(n)) return { carrier: p.carrier, label: CARRIERS[p.carrier].label, strong: p.strong };
    return null;
  }
  function trackingUrl(carrier, raw) {
    const n = normalize(raw);
    return (CARRIERS[carrier] || CARRIERS.other).url(encodeURIComponent(n));
  }
  function label(carrier) {
    return (CARRIERS[carrier] || CARRIERS.other).label;
  }

  const CONTEXT = /track|tracking|fedex|ups\b|usps|dhl|ship|waybill|awb|label|return|rma|carrier|parcel|package/i;
  const CANDIDATE = /\b(1Z[0-9A-Z]{16}|TBA\d{12}|[A-Z]{2}\d{9}(?:US|CA)|[CD]\d{14}|(?:JJD|JVGL)\d{10,18}|\d{4}(?: \d{4}){2,5}(?: \d{1,4})?|\d{10,22})\b/gi;
  /** Tracking numbers in a block of text: [{ number, carrier, label }], unique, in order of appearance. */
  function findInText(text) {
    const out = [];
    const seen = new Set();
    const t = String(text || '');
    let m;
    CANDIDATE.lastIndex = 0;
    while ((m = CANDIDATE.exec(t))) {
      const number = normalize(m[1]);
      const d = detect(number);
      if (!d || seen.has(number)) continue;
      if (!d.strong && !CONTEXT.test(t.slice(Math.max(0, m.index - 80), m.index))) continue;
      seen.add(number);
      out.push({ number, carrier: d.carrier, label: d.label });
    }
    return out;
  }

  // ---------------------------------------------------------------- RMA records
  const STATUSES = [
    ['awaiting', 'Awaiting shipment'],
    ['transit', 'In transit'],
    ['delivered', 'Delivered'],
    ['received', 'Received'],
    ['closed', 'Closed'],
  ];
  const statusLabel = (s) => (STATUSES.find((x) => x[0] === s) || STATUSES[0])[1];
  const isOpen = (r) => r.status !== 'closed' && r.status !== 'received';

  function makeRma(input) {
    const tracking = normalize(input.tracking);
    const d = detect(tracking);
    const now = Date.now();
    return {
      id: 'rma_' + now.toString(36) + Math.random().toString(36).slice(2, 7),
      tracking,
      carrier: input.carrier && CARRIERS[input.carrier] ? input.carrier : d ? d.carrier : 'other',
      caseNumber: String(input.caseNumber || '').trim(),
      rmaNumber: String(input.rmaNumber || '').trim(),
      customer: String(input.customer || '').trim(),
      notes: String(input.notes || '').trim(),
      caseUrl: String(input.caseUrl || ''),
      status: input.status || 'awaiting',
      createdAt: now,
      updatedAt: now,
    };
  }
  /**
   * Add an RMA to storage. If the tracking number is already tracked, fills in a missing case number
   * and returns { rma, existed: true } instead of adding a duplicate.
   */
  async function addRma(input) {
    const tracking = normalize(input.tracking);
    if (!tracking) throw new Error('Enter a tracking number');
    const { rmas = [] } = await chrome.storage.local.get('rmas');
    const existing = rmas.find((r) => r.tracking === tracking);
    if (existing) {
      let changed = false;
      for (const k of ['caseNumber', 'caseUrl', 'rmaNumber', 'customer']) {
        if (!existing[k] && input[k]) { existing[k] = String(input[k]).trim(); changed = true; }
      }
      if (changed) {
        existing.updatedAt = Date.now();
        await chrome.storage.local.set({ rmas, dataUpdated: Date.now() });
      }
      return { rma: existing, existed: true };
    }
    const rma = makeRma(input);
    rmas.unshift(rma);
    await chrome.storage.local.set({ rmas, dataUpdated: Date.now() });
    return { rma, existed: false };
  }

  SB.Tracking = { CARRIERS, STATUSES, normalize, detect, trackingUrl, label, findInText, statusLabel, isOpen, makeRma, addRma };
  if (typeof module !== 'undefined' && module.exports) module.exports = SB.Tracking;
})();
