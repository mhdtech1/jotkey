const E = require('../src/engine.js');
global.SB = { Engine: E };
const I = require('../src/importer.js');
let pass = 0, fail = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) pass++; else { fail++; console.log('FAIL', name, '\n  got: ', g, '\n  want:', w); } };

// Text Blaze-style JSON: folders containing snippets whose text is a Quill Delta
const tb = {
  folders: [{ name: 'Sales', snippets: [
    { name: 'Signature', shortcut: '/sig', content: { delta: { ops: [
      { insert: 'Best,\n' }, { insert: 'Mazen', attributes: { bold: true } }, { insert: '\n' },
      { insert: 'site', attributes: { link: 'https://x.com' } }, { insert: '\n' },
      { insert: 'one' }, { insert: '\n', attributes: { list: 'bullet' } }, { insert: 'two' }, { insert: '\n', attributes: { list: 'bullet' } },
    ] } } },
    { name: 'Plain', shortcut: '/p', content: { delta: { ops: [{ insert: 'Hi {formtext: name=n}\n' }] } } },
    { name: 'Remote', shortcut: '/r', text: 'Data: {urlload: https://api.x.com; done=(x) -> x} and {button: label=Go}' },
  ] }, { name: 'Support', snippets: [{ name: 'Thanks', shortcut: '/ty', text: 'Thanks!' }] }],
};
const r1 = I.parse(JSON.stringify(tb), 'TextBlaze-export.json');
t('tb source', r1.source, 'Text Blaze');
t('tb folders', r1.folders.map(f => f.name), ['Sales', 'Support']);
t('tb count', r1.snippets.length, 4);
t('tb rich', r1.snippets[0].type, 'rich');
t('tb html', r1.snippets[0].content, '<div>Best,</div><div><b>Mazen</b></div><div><a href="https://x.com">site</a></div><ul><li>one</li><li>two</li></ul>');
t('tb plain delta', [r1.snippets[1].type, r1.snippets[1].content], ['plain', 'Hi {formtext: name=n}']);
t('tb warns unsupported', r1.warnings.length === 2 && r1.warnings[0].includes('{urlload}') && r1.warnings[1].includes('{button}'), true);

// Delta stored as a JSON string
const r2 = I.parse(JSON.stringify([{ shortcut: '/x', name: 'X', text: JSON.stringify({ ops: [{ insert: 'bold', attributes: { bold: true } }, { insert: '\n' }] }) }]), 'a.json');
t('delta string', [r2.snippets[0].type, r2.snippets[0].content], ['rich', '<div><b>bold</b></div>']);

// Text Blaze CSV import layout: no header, shortcut, snippet, name
const r3 = I.parse('/hi,"Hello, there\nfriend",Greeting\n/bye,Bye,\n', 'snips.csv');
t('csv noheader', r3.snippets.map(s => [s.shortcut, s.name, s.content]), [['/hi', 'Greeting', 'Hello, there\nfriend'], ['/bye', 'bye', 'Bye']]);
t('csv folder', r3.folders.map(f => f.name), ['Imported from CSV']);

// Headed CSV with folder + rich html
const r4 = I.parse('﻿Name,Shortcut,Snippet,Folder\nSig,/s,<b>Me</b>,Mine\nAddr,/a,1 Main St,Mine\n', 'x.csv');
t('csv header', r4.snippets.map(s => [s.name, s.shortcut, s.type, s.folderId === r4.folders[0].id]), [['Sig', '/s', 'rich', true], ['Addr', '/a', 'plain', true]]);
t('csv folder name', r4.folders.map(f => f.name), ['Mine']);

// Jotkey backup round-trip keeps folder names via folderId
const bk = { app: 'jotkey', version: 1, folders: [{ id: 'f1', name: 'Work' }, { id: 'f2', name: 'Home' }], snippets: [
  { id: 'a', name: 'A', shortcut: '/a', type: 'rich', content: '<b>a</b>', folderId: 'f2' }, { id: 'b', name: 'B', shortcut: '/b', type: 'plain', content: 'b <tag-like> text', folderId: 'f1' }] };
const r5 = I.parse(JSON.stringify(bk), 'backup.json');
t('backup source', r5.source, 'Jotkey backup');
t('backup folders', r5.snippets.map(s => r5.folders.find(f => f.id === s.folderId).name), ['Home', 'Work']);
t('backup types kept', r5.snippets.map(s => [s.type, s.content]), [['rich', '<b>a</b>'], ['plain', 'b <tag-like> text']]);

// Generic expander JSON (e.g. espanso-like / other tools)
const r6 = I.parse(JSON.stringify({ groups: [{ title: 'Misc', items: [{ abbreviation: ';e', expansion: 'me@x.com' }] }] }), 'other.json');
t('generic', r6.snippets.map(s => [s.shortcut, s.content, s.name]), [[';e', 'me@x.com', 'e']]);
t('generic folder', r6.folders[0].name, 'Misc');

t('empty json errors', (() => { try { I.parse('{"a":1}', 'x.json'); return 'no'; } catch (e) { return e.message; } })(), 'Couldn’t find any snippets in this JSON file');

// Text Blaze formmenu: default= is itself an option
const R = (src) => { const p = E.prepare(src, false); const a = E.analyze(p.tree); return E.render(p.tree, { isHtml: false, fields: a.fields, values: {} }); };
const menuNode = (src) => E.prepare(src, false).tree[0];
t('tb menu default is option', E.menuOptions(menuNode('{formmenu: A; default=B; C; name=m}')), ['A', 'B', 'C']);
t('tb menu default value', R('{formmenu: A; default=B; C}'), 'B');
t('tb wait delay', JSON.stringify(E.segments(E.render(E.prepare('{wait: delay=2s}', false).tree, { values: {} }))), JSON.stringify([{ type: 'wait', v: 2000 }]));
t('tb formdate positional fmt', /^\d{4}\/\d{2}\/\d{2}$/.test(R('{formdate: YYYY/MM/DD; name=d}')), true);
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
