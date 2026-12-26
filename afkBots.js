import 'dotenv/config';
import mineflayer from 'mineflayer';

const DEFAULT_HOST = process.env.MC_HOST?.trim() || 'localhost';
const DEFAULT_PORT = Number.parseInt(process.env.MC_PORT, 10) || 25565;
const DEFAULT_VERSION = process.env.MC_VERSION?.trim() || '1.20.4';

// Configure your AFK bots here. Each bot can target a different Velocity backend server.
const BOT_CONFIGS = [
  {
    username: 'AFK_Lifesteal',
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    version: DEFAULT_VERSION,
    serverSwitchCommand: '/server lifesteal',
  },
  {
    username: 'AFK_Oneblock',
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    version: DEFAULT_VERSION,
    serverSwitchCommand: '/server oneblock',
  },
];

const RECONNECT_DELAY_MS = 10_000;
const SWITCH_DELAY_MS = 3_000;
const MIN_AFK_INTERVAL_MS = 20_000;
const MAX_AFK_INTERVAL_MS = 30_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

async function performAntiAfkAction(bot, label) {
  if (!bot?.entity) return;

  try {
    // 1. Random short look direction
    const yaw = randomBetween(-Math.PI, Math.PI);
    const pitch = randomBetween(-0.4, 0.4);
    await bot.look(yaw, pitch, false);

    // 2. Random brief movement or arm swing
    const action = Math.floor(Math.random() * 4);
    if (action === 0) {
      bot.setControlState('jump', true);
      await sleep(250);
      bot.setControlState('jump', false);
    } else if (action === 1) {
      bot.setControlState('forward', true);
      await sleep(300);
      bot.setControlState('forward', false);
    } else if (action === 2) {
      bot.setControlState('back', true);
      await sleep(300);
      bot.setControlState('back', false);
    } else {
      bot.swingArm('right');
    }

    console.log(`[${label}] Anti-AFK tick completed.`);
  } catch (err) {
    console.warn(`[${label}] Anti-AFK action error: ${err.message}`);
  }
}

function startAfkBot(botConfig) {
  const { username, host, port, version, serverSwitchCommand } = botConfig;
  let afkTimer = null;
  let switchTimer = null;
  let reconnectTimer = null;
  let reconnecting = false;

  const clearTimers = () => {
    if (afkTimer) {
      clearTimeout(afkTimer);
      afkTimer = null;
    }
    if (switchTimer) {
      clearTimeout(switchTimer);
      switchTimer = null;
    }
  };

  const scheduleReconnect = (reason) => {
    if (reconnecting) return;
    reconnecting = true;
    clearTimers();
    console.log(`[${username}] ${reason}. Reconnecting in ${RECONNECT_DELAY_MS / 1000}s...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      startAfkBot(botConfig);
    }, RECONNECT_DELAY_MS);
  };

  const scheduleNextAfkTick = (bot) => {
    const delay = Math.round(randomBetween(MIN_AFK_INTERVAL_MS, MAX_AFK_INTERVAL_MS));
    afkTimer = setTimeout(async () => {
      await performAntiAfkAction(bot, username);
      if (!reconnecting) {
        scheduleNextAfkTick(bot);
      }
    }, delay);
  };

  console.log(`[${username}] Connecting to ${host}:${port} (MC ${version})...`);

  const bot = mineflayer.createBot({
    host,
    port,
    username,
    version,
  });

  bot.once('spawn', () => {
    console.log(`[${username}] Spawned on ${host}:${port}.`);

    if (serverSwitchCommand) {
      switchTimer = setTimeout(() => {
        try {
          console.log(`[${username}] Running switch command: ${serverSwitchCommand}`);
          bot.chat(serverSwitchCommand);
        } catch (err) {
          console.warn(`[${username}] Failed to send switch command: ${err.message}`);
        }
      }, SWITCH_DELAY_MS);
    }

    scheduleNextAfkTick(bot);
  });

  bot.on('kicked', (reason) => {
    console.warn(`[${username}] Kicked: ${reason}`);
    scheduleReconnect('Kicked from server');
  });

  bot.on('error', (err) => {
    console.error(`[${username}] Error: ${err.message}`);
  });

  bot.on('end', () => {
    scheduleReconnect('Disconnected from server');
  });

  return () => {
    clearTimers();
    if (reconnectTimer) clearTimeout(reconnectTimer);
  };
}

for (const botConfig of BOT_CONFIGS) {
  startAfkBot(botConfig);
}
