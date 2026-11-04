'use strict';

const { ipcRenderer } = require('electron');

// ─── DOM refs ────────────────────────────────────────────────────────────────
const connStatus  = document.getElementById('connStatus');
const unpairBtn   = document.getElementById('unpairBtn');
const pairView    = document.getElementById('pairView');
const mainView    = document.getElementById('mainView');
const jobsToday   = document.getElementById('jobsToday');
const errorsToday = document.getElementById('errorsToday');
const printerList = document.getElementById('printerList');

// Pairing form elements
const pairCode    = document.getElementById('pairCode');
const pairName    = document.getElementById('pairName');
const pairBtn     = document.getElementById('pairBtn');
const pairError   = document.getElementById('pairError');
const pairSuccess = document.getElementById('pairSuccess');

// ─── View helpers ─────────────────────────────────────────────────────────────
function showPairView() {
  pairView.style.display = 'block';
  mainView.style.display = 'none';
  unpairBtn.style.display = 'none';
  connStatus.className = 'status-badge unpaired';
  connStatus.innerText = '● Not paired';
}

function showMainView() {
  pairView.style.display = 'none';
  mainView.style.display = 'block';
  unpairBtn.style.display = 'inline-flex';
}

// ─── Status update from main process ─────────────────────────────────────────
ipcRenderer.on('status-update', (_event, state) => {
  if (!state.paired) {
    showPairView();
    return;
  }

  showMainView();

  // Connection badge
  if (state.connected) {
    connStatus.className = 'status-badge connected';
    connStatus.innerText = '● Connected';
  } else {
    connStatus.className = 'status-badge reconnecting';
    connStatus.innerText = '● Reconnecting…';
  }

  // Stats
  jobsToday.innerText   = state.jobsToday   ?? 0;
  errorsToday.innerText = state.errorsToday ?? 0;

  // Printer list
  if (!state.printers || state.printers.length === 0) {
    printerList.innerHTML =
      '<div style="color: var(--muted); text-align: center; padding: 20px;">No printers enabled.</div>';
    return;
  }

  printerList.innerHTML = state.printers.map(p => {
    let dotClass = 'off';
    let text     = 'Off';
    if (p.enabled) {
      if (p.error)               { dotClass = 'error';    text = `Error: ${p.error}`; }
      else if (p.printingToken)  { dotClass = 'printing'; text = `Printing ${p.printingToken}`; }
      else if (p.isOnline === false) { dotClass = 'off';  text = 'Offline'; }
      else                       { dotClass = 'idle';     text = 'Idle'; }
    }

    return `
      <div class="printer-row">
        <div>
          <div class="p-name">${escHtml(p.displayName || p.osPrinterName)}</div>
          <div class="p-os">${escHtml(p.osPrinterName)}</div>
        </div>
        <div class="p-state">
          <div class="dot ${dotClass}"></div>
          <div>${escHtml(text)}</div>
        </div>
      </div>
    `;
  }).join('');
});

// ─── Pairing form ─────────────────────────────────────────────────────────────
pairBtn.addEventListener('click', async () => {
  const code = pairCode.value.trim().toUpperCase();
  const name = pairName.value.trim();

  pairError.style.display   = 'none';
  pairSuccess.style.display = 'none';

  if (code.length !== 8) {
    showPairError('Pairing code must be exactly 8 characters.');
    return;
  }
  if (!name) {
    showPairError('Please enter a name for this agent.');
    return;
  }

  pairBtn.disabled   = true;
  pairBtn.innerText  = 'Pairing…';

  try {
    const result = await ipcRenderer.invoke('pair', { code, name });
    if (result.ok) {
      pairSuccess.innerText      = '✓ Paired successfully! Starting sync loop…';
      pairSuccess.style.display  = 'block';
      pairCode.value = '';
      pairName.value = '';
      // Main process will broadcast a status-update with paired:true — UI
      // will switch to mainView automatically when it arrives.
    } else {
      showPairError(result.error || 'Pairing failed. Check the code and try again.');
    }
  } catch (err) {
    showPairError(`Unexpected error: ${err.message}`);
  } finally {
    pairBtn.disabled  = false;
    pairBtn.innerText = 'Pair';
  }
});

// Allow pressing Enter in either input to submit
[pairCode, pairName].forEach(el => {
  el.addEventListener('keydown', e => { if (e.key === 'Enter') pairBtn.click(); });
});

// ─── Unpair button ────────────────────────────────────────────────────────────
unpairBtn.addEventListener('click', async () => {
  if (!confirm('Unpair this agent? It will stop polling and lose its key. You can re-pair at any time.')) return;
  await ipcRenderer.invoke('unpair');
  // broadcastState from main will fire and switch us back to pairView.
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function showPairError(msg) {
  pairError.innerText      = msg;
  pairError.style.display  = 'block';
  pairSuccess.style.display = 'none';
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ─── Bootstrap ────────────────────────────────────────────────────────────────
// Request current state immediately so the right view shows on load.
ipcRenderer.invoke('get-state').then(state => {
  if (state) {
    // Synthesise a status-update event to reuse the same rendering path.
    ipcRenderer.emit('status-update', null, state);
  } else {
    showPairView();
  }
}).catch(() => showPairView());
