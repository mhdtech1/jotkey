const T = require('../src/tracking.js');
let pass = 0, fail = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) pass++; else { fail++; console.log('FAIL', name, '\n  got: ', g, '\n  want:', w); } };
const c = (n) => (T.detect(n) || {}).carrier || null;

// Carrier detection
t('ups', c('1Z999AA10123456784'), 'ups');
t('ups lowercase + spaces', c('1z 999 aa1 0123456784'), 'ups');
t('fedex 12', c('123456789012'), 'fedex');
t('fedex 15', c('123456789012345'), 'fedex');
t('fedex ground 96', c('9612019123456789012345'), 'fedex');
t('usps 22', c('9400 1000 0000 0000 0000 00'), 'usps');
t('usps 9205', c('92055901755477000000000015'.slice(0, 22)), 'usps');
t('usps intl', c('EC123456789US'), 'usps');
t('usps certified', c('70191234567890123456'), 'usps');
t('dhl 10', c('1234567890'), 'dhl');
t('dhl ecommerce', c('JJD0012345678901'), 'dhl');
t('amazon', c('TBA123456789012'), 'amazon');
t('ontrac', c('C12345678901234'), 'ontrac');
t('canada post', c('RA123456789CA'), 'canadapost');
t('not tracking: short', c('12345'), null);
t('not tracking: case number', c('00001026'), null);
t('not tracking: SF record id', c('5005g00000AbCdEFGH'), null);
t('strong flag', [T.detect('1Z999AA10123456784').strong, T.detect('1234567890').strong], [true, false]);

// Links
t('ups link', T.trackingUrl('ups', '1z999aa10123456784'), 'https://www.ups.com/track?tracknum=1Z999AA10123456784');
t('fedex link', T.trackingUrl('fedex', '123456789012'), 'https://www.fedex.com/fedextrack/?trknbr=123456789012');
t('usps link', T.trackingUrl('usps', '9400 1000 0000 0000 0000 00'), 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000');
t('unknown carrier link', T.trackingUrl('nope', 'ABC'), 'https://www.google.com/search?q=track%20ABC');

// Finding numbers in page text
const page = `Case 00001026 · Phone (555) 123-4567 · Account 5551234567
Customer shipped the return via UPS: 1Z999AA10123456784.
Replacement FedEx tracking 123456789012 sent Monday.
Label: 9400 1000 0000 0000 0000 00
Record 5005g00000AbCdEFGH, order 0012345678901234 total 12345.
Ref 123456789012 unrelated.`;
t('find in page', T.findInText(page).map((x) => x.number + ' ' + x.carrier), [
  '1Z999AA10123456784 ups',
  '123456789012 fedex',
  '9400100000000000000000 usps',
]);
t('phone number without context ignored', T.findInText('Call 5551234567 anytime').length, 0);
t('weak number with context', T.findInText('DHL waybill 1234567890').map((x) => x.carrier), ['dhl']);
t('dedupe', T.findInText('1Z999AA10123456784 and again 1z999aa10123456784').length, 1);

// Records
const r = T.makeRma({ tracking: ' 1z999aa10123456784 ', caseNumber: '00001026 ' });
t('make rma', [r.tracking, r.carrier, r.caseNumber, r.status], ['1Z999AA10123456784', 'ups', '00001026', 'awaiting']);
t('carrier override', T.makeRma({ tracking: '123456789012', carrier: 'dhl' }).carrier, 'dhl');
t('status label', [T.statusLabel('transit'), T.isOpen({ status: 'received' }), T.isOpen({ status: 'transit' })], ['In transit', false, true]);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
