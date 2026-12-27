let commandMode = 'command';
let activeLogFilter = 'ALL';
let botsList = [];
let selectedBotId = null;
const botLogs = new Map(); // Separate log history per botId
let evtSource = null;

const params = new URLSearchParams(window.location.search);
let backendBaseUrl = (
  params.get('backend') ||
  localStorage.getItem('mc_bot_backend_url') ||
  ''
).replace(/\/+$/, '');

const apiUrl = (path) => `${backendBaseUrl}${path}`;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const toast = $('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function requestJson(url, method = 'GET', payload = null) {
  const opts = { method, headers: {} };
  if (payload !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(payload);
  }
  const res = await fetch(apiUrl(url), opts);
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function sendBotCommand(command, mode = 'command') {
  if (!selectedBotId) return showToast('No bot selected.');
  try {
    const res = await requestJson('/api/command', 'POST', {
      botId: selectedBotId,
      command,
      mode,
    });
    showToast(res.message || `Sent: ${command}`);
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

function getSelectedBot() {
  return botsList.find((b) => b.id === selectedBotId) || botsList[0] || null;
}

async function selectBot(botId) {
  selectedBotId = botId;
  renderRoster();
  renderSelectedBot();

  if (!botLogs.has(botId)) {
    try {
      const data = await requestJson(`/api/bots/${encodeURIComponent(botId)}/logs`);
      botLogs.set(botId, data.logs || []);
    } catch {
      botLogs.set(botId, []);
    }
  }
  renderLogs();
}

function renderRoster() {
  const roster = $('bot-roster');
  if (!botsList.length) {
    roster.innerHTML = '<div class="roster-empty">No bots active. Click "+ New Bot" to deploy one.</div>';
    return;
  }

  roster.innerHTML = botsList
    .map((b) => {
      const activeClass = b.id === selectedBotId ? 'active' : '';
      const onlineClass = b.connected ? 'online' : '';
      const modeTag = b.mode === 'afk' ? 'AFK' : 'AI';
      const toggleBtn = b.stopped
        ? `<button class="bot-tab-action start" data-start-id="${escapeHtml(b.id)}" title="Start bot">▶ Start</button>`
        : `<button class="bot-tab-action stop" data-stop-id="${escapeHtml(b.id)}" title="Stop & disconnect bot">■ Stop</button>`;
      return `
        <div class="bot-tab ${activeClass} ${onlineClass}" data-bot-id="${escapeHtml(b.id)}">
          <span class="dot"></span>
          <strong>${escapeHtml(b.username)}</strong>
          <span class="bot-tab-meta">${escapeHtml(b.host)}:${b.port}</span>
          <span class="bot-tab-mode">${modeTag}</span>
          ${toggleBtn}
          <button class="bot-tab-close" data-remove-id="${escapeHtml(b.id)}" title="Remove bot">✕</button>
        </div>
      `;
    })
    .join('');

  roster.querySelectorAll('.bot-tab').forEach((tab) => {
    tab.addEventListener('click', (e) => {
      const stopId = e.target?.dataset?.stopId;
      if (stopId) {
        e.stopPropagation();
        toggleBotPower(stopId, 'stop_bot');
        return;
      }
      const startId = e.target?.dataset?.startId;
      if (startId) {
        e.stopPropagation();
        toggleBotPower(startId, 'reconnect');
        return;
      }
      const removeId = e.target?.dataset?.removeId;
      if (removeId) {
        e.stopPropagation();
        removeBot(removeId);
        return;
      }
      selectBot(tab.dataset.botId);
    });
  });
}

async function toggleBotPower(botId, action) {
  try {
    const res = await requestJson('/api/control', 'POST', { botId, action });
    const bot = botsList.find((b) => b.id === botId);
    if (bot) {
      bot.stopped = action === 'stop_bot';
      if (bot.stopped) bot.connected = false;
    }
    renderRoster();
    renderSelectedBot();
    showToast(res.message || (action === 'stop_bot' ? 'Bot stopped' : 'Bot starting...'));
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function removeBot(botId) {
  try {
    await requestJson(`/api/bots/${encodeURIComponent(botId)}`, 'DELETE');
    botLogs.delete(botId);
    botsList = botsList.filter((b) => b.id !== botId);
    if (selectedBotId === botId) {
      selectedBotId = botsList[0]?.id || null;
    }
    renderRoster();
    renderSelectedBot();
    renderLogs();
    showToast('Bot removed');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

function renderSelectedBot() {
  const state = getSelectedBot();
  const pill = $('connection-pill');

  if (!state) {
    pill.classList.remove('online');
    $('connection-text').textContent = 'No Bot';
    $('server-meta').textContent = 'Deploy a bot using "+ New Bot"';
    $('val-health').textContent = '-- / 20';
    $('bar-health').style.width = '0%';
    $('val-food').textContent = '-- / 20';
    $('bar-food').style.width = '0%';
    $('val-pos').textContent = '--, --, --';
    $('val-dim').textContent = 'Dimension: --';
    $('val-mode').textContent = 'IDLE';
    $('bar-build').style.width = '0%';
    $('val-build-text').textContent = 'No active build';
    $('inventory-grid').innerHTML = '<div class="empty-state">No bot selected</div>';
    $('players-list').innerHTML = '<div class="empty-state">No players visible</div>';
    return;
  }

  pill.classList.toggle('online', Boolean(state.connected));
  $('connection-text').textContent = state.connected ? `Online (${state.username})` : 'Offline';
  $('server-meta').textContent = `${state.host}:${state.port} • MC ${state.version} • Mode: ${state.mode.toUpperCase()} • Owner: ${state.ownerUsername || 'Not set'}`;

  const health = typeof state.health === 'number' ? Math.round(state.health) : null;
  const food = typeof state.food === 'number' ? Math.round(state.food) : null;

  $('val-health').textContent = health !== null ? `${health} / 20` : '-- / 20';
  $('bar-health').style.width = health !== null ? `${Math.min(100, (health / 20) * 100)}%` : '0%';

  $('val-food').textContent = food !== null ? `${food} / 20` : '-- / 20';
  $('bar-food').style.width = food !== null ? `${Math.min(100, (food / 20) * 100)}%` : '0%';

  $('val-pos').textContent = state.position
    ? `${state.position.x}, ${state.position.y}, ${state.position.z}`
    : '--, --, --';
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

  // Per-bot AI Analysis panel
  const analysis = state.lastAnalysis;
  if (analysis) {
    $('ai-status-badge').textContent = analysis.status || 'DONE';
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
  } else {
    $('ai-status-badge').textContent = 'READY';
    $('ai-summary').innerHTML =
      'Click <strong>Analyze Bot</strong> to inspect this bot\'s live vitals, inventory, nearby players, and console logs with Gemini.';
    $('ai-insights').innerHTML = '';
    $('ai-suggestions').innerHTML = '';
  }

  // Inventory
  const invGrid = $('inventory-grid');
  const items = state.inventory || [];
  $('inv-count').textContent = `${items.length} slots`;
  invGrid.innerHTML = items.length
    ? items
        .map((i) => `<div class="inv-pill"><span>${escapeHtml(i.name)}</span><span class="inv-qty">×${i.count}</span></div>`)
        .join('')
    : '<div class="empty-state">Inventory empty or bot offline</div>';

  // Players
  const playersList = $('players-list');
  const players = state.players || [];
  $('players-count').textContent = String(players.length);
  playersList.innerHTML = players.length
    ? players
        .map(
          (p) =>
            `<div class="player-pill"><span>${escapeHtml(p.username)}</span>${
              p.distance !== null ? `<span class="inv-qty">${p.distance}m</span>` : ''
            }</div>`
        )
        .join('')
    : '<div class="empty-state">No players visible</div>';
}

function renderLogs() {
  const feed = $('console-feed');
  const logs = (selectedBotId && botLogs.get(selectedBotId)) || [];
  const filtered =
    activeLogFilter === 'ALL' ? logs : logs.filter((e) => e.level === activeLogFilter);

  feed.innerHTML = filtered
    .map(
      (entry) =>
        `<div class="log-line"><span class="log-time">${entry.time}</span><span class="log-level lvl-${entry.level}">[${entry.level}]</span><span>${escapeHtml(entry.message)}</span></div>`
    )
    .join('');

  feed.scrollTop = feed.scrollHeight;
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

// Header controls
$('btn-stop-all').addEventListener('click', async () => {
  if (!selectedBotId) return;
  try {
    await requestJson('/api/control', 'POST', { botId: selectedBotId, action: 'stop_all' });
    showToast('Stopped all active tasks');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btn-reconnect').addEventListener('click', async () => {
  if (!selectedBotId) return;
  try {
    await requestJson('/api/control', 'POST', { botId: selectedBotId, action: 'reconnect' });
    showToast('Reconnecting bot...');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btn-analyze').addEventListener('click', async () => {
  if (!selectedBotId) return showToast('No bot selected');
  const badge = $('ai-status-badge');
  badge.textContent = 'ANALYZING...';
  $('ai-summary').textContent = 'Gemini is inspecting bot telemetry...';
  $('ai-insights').innerHTML = '';
  $('ai-suggestions').innerHTML = '';

  try {
    const { analysis } = await requestJson('/api/control', 'POST', {
      botId: selectedBotId,
      action: 'analyze',
    });
    const bot = getSelectedBot();
    if (bot) bot.lastAnalysis = analysis;
    renderSelectedBot();
  } catch (err) {
    badge.textContent = 'ERROR';
    $('ai-summary').textContent = `Analysis failed: ${err.message}`;
  }
});

// New Bot Modal
const modal = $('new-bot-modal');
const openModal = () => modal.classList.add('open');
const closeModal = () => modal.classList.remove('open');

$('btn-new-bot').addEventListener('click', openModal);
$('btn-close-modal').addEventListener('click', closeModal);
$('btn-cancel-modal').addEventListener('click', closeModal);

$('new-bot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    username: $('nb-username').value.trim(),
    mode: $('nb-mode').value,
    host: $('nb-host').value.trim(),
    port: Number.parseInt($('nb-port').value, 10) || 25565,
    version: $('nb-version').value.trim() || '1.20.4',
    ownerUsername: $('nb-owner').value.trim(),
    serverSwitchCommand: $('nb-switch').value.trim(),
  };

  try {
    const res = await requestJson('/api/bots', 'POST', payload);
    closeModal();
    $('new-bot-form').reset();
    $('nb-port').value = '25565';
    $('nb-version').value = '1.20.4';
    botsList.push(res.bot);
    await selectBot(res.bot.id);
    showToast(`Deployed ${res.bot.username} to ${res.bot.host}:${res.bot.port}`);
  } catch (err) {
    showToast(`Error: ${err.message}`);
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

// Initial load + SSE stream
async function initDashboard() {
  if ($('backend-url-input')) {
    $('backend-url-input').value = backendBaseUrl;
  }

  try {
    const data = await requestJson('/api/state');
    botsList = data.bots || [];

    if (Array.isArray(data.images)) {
      $('image-select').innerHTML =
        '<option value="">Select ./images/ file...</option>' +
        data.images.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
    }

    if (botsList.length > 0) {
      await selectBot(botsList[0].id);
    } else {
      renderRoster();
      renderSelectedBot();
    }
  } catch (err) {
    console.error('Initial state fetch failed:', err);
  }

  if (evtSource) {
    evtSource.close();
  }

  evtSource = new EventSource(apiUrl('/api/events'));
  evtSource.addEventListener('state', (e) => {
    const payload = JSON.parse(e.data);
    botsList = payload.bots || [];
    if (!selectedBotId && botsList.length > 0) {
      selectBot(botsList[0].id);
      return;
    }
    renderRoster();
    renderSelectedBot();
  });

  evtSource.addEventListener('bot_log', (e) => {
    const { botId, entry } = JSON.parse(e.data);
    if (!botLogs.has(botId)) botLogs.set(botId, []);
    const list = botLogs.get(botId);
    list.push(entry);
    if (list.length > 150) list.shift();
    if (botId === selectedBotId) {
      renderLogs();
    }
  });
}

$('btn-save-backend')?.addEventListener('click', () => {
  const val = $('backend-url-input').value.trim().replace(/\/+$/, '');
  backendBaseUrl = val;
  if (val) {
    localStorage.setItem('mc_bot_backend_url', val);
    showToast(`Backend set to ${val}`);
  } else {
    localStorage.removeItem('mc_bot_backend_url');
    showToast('Using local backend');
  }
  botLogs.clear();
  initDashboard();
});

initDashboard();
