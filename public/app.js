let commandMode = 'command';
let activeLogFilter = 'ALL';
let allLogs = [];

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const toast = $('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function sendBotCommand(command, mode = 'command') {
  try {
    const res = await postJson('/api/command', { command, mode });
    showToast(res.message || `Sent: ${command}`);
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

function renderState(state) {
  const pill = $('connection-pill');
  pill.classList.toggle('online', Boolean(state.connected));
  $('connection-text').textContent = state.connected ? `Online (${state.username})` : 'Offline';

  $('server-meta').textContent = `${state.host}:${state.port} • MC ${state.version} • Owner: ${state.ownerUsername || 'Not set'}`;

  const health = typeof state.health === 'number' ? Math.round(state.health) : null;
  const food = typeof state.food === 'number' ? Math.round(state.food) : null;

  $('val-health').textContent = health !== null ? `${health} / 20` : '-- / 20';
  $('bar-health').style.width = health !== null ? `${Math.min(100, (health / 20) * 100)}%` : '0%';

  $('val-food').textContent = food !== null ? `${food} / 20` : '-- / 20';
  $('bar-food').style.width = food !== null ? `${Math.min(100, (food / 20) * 100)}%` : '0%';

  if (state.position) {
    $('val-pos').textContent = `${state.position.x}, ${state.position.y}, ${state.position.z}`;
  } else {
    $('val-pos').textContent = '--, --, --';
  }
  $('val-dim').textContent = `Dimension: ${state.dimension || '--'}`;

  const modeLabel = state.buildProgress?.active
    ? 'BUILDING'
    : (state.companionMode || 'IDLE').toUpperCase();
  $('val-mode').textContent = modeLabel;

  const bp = state.buildProgress;
  if (bp && bp.total > 0) {
    const pct = Math.round((bp.placed / bp.total) * 100);
    $('bar-build').style.width = `${pct}%`;
    $('val-build-text').textContent = bp.active
      ? `Building: ${bp.placed}/${bp.total} (${bp.currentBlock || '...'})`
      : `Last build: ${bp.placed}/${bp.total} blocks`;
  } else {
    $('bar-build').style.width = '0%';
    $('val-build-text').textContent = 'No active build';
  }

  // Inventory
  const invGrid = $('inventory-grid');
  const items = state.inventory || [];
  $('inv-count').textContent = `${items.length} slots`;
  if (!items.length) {
    invGrid.innerHTML = '<div class="empty-state">Inventory empty or bot offline</div>';
  } else {
    invGrid.innerHTML = items
      .map(
        (item) =>
          `<div class="inv-pill"><span>${item.name}</span><span class="inv-qty">×${item.count}</span></div>`
      )
      .join('');
  }

  // Players
  const playersList = $('players-list');
  const players = state.players || [];
  $('players-count').textContent = String(players.length);
  if (!players.length) {
    playersList.innerHTML = '<div class="empty-state">No players visible</div>';
  } else {
    playersList.innerHTML = players
      .map(
        (p) =>
          `<div class="player-pill"><span>${p.username}</span>${
            p.distance !== null ? `<span class="inv-qty">${p.distance}m</span>` : ''
          }</div>`
      )
      .join('');
  }

  // Images dropdown (only update if changed)
  if (Array.isArray(state.images)) {
    const select = $('image-select');
    const current = select.value;
    const existingOptions = Array.from(select.options).slice(1).map((o) => o.value);
    if (JSON.stringify(existingOptions) !== JSON.stringify(state.images)) {
      select.innerHTML = '<option value="">Select ./images/ file...</option>' +
        state.images.map((name) => `<option value="${name}">${name}</option>`).join('');
      if (state.images.includes(current)) {
        select.value = current;
      }
    }
  }
}

function renderLogs() {
  const feed = $('console-feed');
  const filtered =
    activeLogFilter === 'ALL'
      ? allLogs
      : allLogs.filter((entry) => entry.level === activeLogFilter);

  feed.innerHTML = filtered
    .map(
      (entry) =>
        `<div class="log-line"><span class="log-time">${entry.time}</span><span class="log-level lvl-${entry.level}">[${entry.level}]</span><span>${escapeHtml(entry.message)}</span></div>`
    )
    .join('');

  feed.scrollTop = feed.scrollHeight;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Mode switcher (Command vs Gemini AI)
document.querySelectorAll('.seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    commandMode = btn.dataset.mode;
    $('command-input').placeholder =
      commandMode === 'ai'
        ? 'Ask Gemini AI naturally (e.g. "mere peeche aao" or "build a tower")...'
        : 'Type !follow, /server lifesteal, or !build cottage...';
  });
});

// Log filters
document.querySelectorAll('.filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeLogFilter = btn.dataset.filter;
    renderLogs();
  });
});

// Command form
$('command-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('command-input');
  const cmd = input.value.trim();
  if (!cmd) return;
  input.value = '';
  await sendBotCommand(cmd, commandMode);
});

// Quick action chips
document.querySelectorAll('.chip-btn[data-cmd]').forEach((btn) => {
  btn.addEventListener('click', () => sendBotCommand(btn.dataset.cmd, 'command'));
});

$('btn-switch-server').addEventListener('click', () => {
  const srv = $('server-name-input').value.trim();
  if (!srv) return showToast('Enter a server name (e.g. lifesteal)');
  sendBotCommand(`!server ${srv}`, 'command');
});

// Header actions
$('btn-stop-all').addEventListener('click', async () => {
  try {
    await postJson('/api/control', { action: 'stop_all' });
    showToast('Stopped all active tasks');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btn-reconnect').addEventListener('click', async () => {
  try {
    await postJson('/api/control', { action: 'reconnect' });
    showToast('Reconnecting bot...');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btn-analyze').addEventListener('click', async () => {
  const badge = $('ai-status-badge');
  badge.textContent = 'ANALYZING...';
  $('ai-summary').textContent = 'Gemini is inspecting bot telemetry...';
  $('ai-insights').innerHTML = '';
  $('ai-suggestions').innerHTML = '';

  try {
    const { analysis } = await postJson('/api/control', { action: 'analyze' });
    badge.textContent = analysis.status || 'DONE';
    $('ai-summary').textContent = analysis.summary || 'Analysis complete.';
    $('ai-insights').innerHTML = (analysis.insights || [])
      .map((item) => `<li>${escapeHtml(item)}</li>`)
      .join('');
    $('ai-suggestions').innerHTML = (analysis.suggestedCommands || [])
      .map(
        (cmd) =>
          `<button class="chip-btn" data-suggest="${escapeHtml(cmd)}">Run: ${escapeHtml(cmd)}</button>`
      )
      .join('');

    document.querySelectorAll('[data-suggest]').forEach((btn) => {
      btn.addEventListener('click', () => sendBotCommand(btn.dataset.suggest, 'command'));
    });
  } catch (err) {
    badge.textContent = 'ERROR';
    $('ai-summary').textContent = `Analysis failed: ${err.message}`;
  }
});

// Studio forms
$('build-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const prompt = $('build-prompt').value.trim();
  if (!prompt) return showToast('Enter a structure description');
  sendBotCommand(`!build ${prompt}`, 'command');
});

$('collect-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const block = $('collect-block').value.trim();
  const count = $('collect-count').value || '10';
  if (!block) return showToast('Enter a block name (e.g. oak_log)');
  sendBotCommand(`!collect ${block} ${count}`, 'command');
});

$('buildimg-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const file = $('image-select').value;
  const notes = $('image-notes').value.trim();
  if (!file) return showToast('Select an image from ./images/');
  sendBotCommand(notes ? `!buildimg ${file} ${notes}` : `!buildimg ${file}`, 'command');
});

$('setup-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const inst = $('setup-instruction').value.trim();
  if (!inst) return showToast('Enter a server setup instruction');
  sendBotCommand(`!setup ${inst}`, 'command');
});

$('crate-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const crateId = $('crate-id').value.trim();
  const rewardId = $('reward-id').value.trim();
  const item = $('crate-item').value.trim();
  if (!crateId || !rewardId) return showToast('Enter crateId and rewardId');
  sendBotCommand(
    item ? `!addcrateitem ${crateId} ${rewardId} ${item}` : `!addcrateitem ${crateId} ${rewardId}`,
    'command'
  );
});

// Initial load + SSE live stream
async function initDashboard() {
  try {
    const res = await fetch('/api/state');
    const data = await res.json();
    renderState(data);
    if (Array.isArray(data.logs)) {
      allLogs = data.logs;
      renderLogs();
    }
  } catch (err) {
    console.error('Initial state fetch failed:', err);
  }

  const evtSource = new EventSource('/api/events');
  evtSource.addEventListener('state', (e) => {
    renderState(JSON.parse(e.data));
  });
  evtSource.addEventListener('logs', (e) => {
    allLogs = JSON.parse(e.data);
    renderLogs();
  });
  evtSource.addEventListener('log', (e) => {
    allLogs.push(JSON.parse(e.data));
    if (allLogs.length > 150) allLogs.shift();
    renderLogs();
  });
}

initDashboard();
