/* Offscreen document: the only MV3 context that can read the clipboard silently. */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  const ta = document.getElementById('ta');
  if (msg.type === 'read') {
    ta.value = '';
    ta.focus();
    document.execCommand('paste');
    sendResponse({ text: ta.value });
  } else if (msg.type === 'write') {
    let ok = false;
    const onCopy = (e) => {
      e.clipboardData.setData('text/plain', msg.text || '');
      if (msg.html) e.clipboardData.setData('text/html', msg.html);
      e.preventDefault();
      ok = true;
    };
    document.addEventListener('copy', onCopy);
    ta.value = msg.text || ' ';
    ta.select();
    document.execCommand('copy');
    document.removeEventListener('copy', onCopy);
    sendResponse({ ok });
  }
});
