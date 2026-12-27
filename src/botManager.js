import mineflayer from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import pvpPkg from 'mineflayer-pvp';
import collectBlockPkg from 'mineflayer-collectblock';
import { config } from './config.js';
import {
  generateFromText,
  generateFromImage,
  classifyPlayerIntent,
  analyzeBotState,
} from './geminiArchitect.js';
import {
  buildBlueprint,
  isCurrentlyBuilding,
  getBuildProgress,
  stopBuild,
} from './builderEngine.js';
import {
  startFollow,
  startGuard,
  collectResource,
  getCompanionMode,
  stopCompanion,
} from './companionEngine.js';
import {
  handleSetupCommand,
  handleAddCrateItem,
  isAdminAuthorized,
  stopAdminSetup,
} from './adminEngine.js';
import { broadcastEvent } from './dashboardServer.js';

const { pathfinder, Movements } = pathfinderPkg;

const MAX_LOGS_PER_BOT = 150;
const KNOWN_COMMANDS = new Set([
  '!follow',
  '!build',
  '!buildimg',
  '!setup',
  '!addcrateitem',
  '!server',
  '!stop',
  '!guard',
  '!collect',
  '!help',
]);
const CHAT_SENDER_REGEX = /([a-zA-Z0-9_]{3,16})(?:>|\])?\s*(?::|»|->)?\s*$/;

const bots = new Map();

function pushBotLog(botId, level, message) {
  const instance = bots.get(botId);
  if (!instance) return;

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: new Date().toLocaleTimeString('en-US', { hour12: false }),
    level,
    message: String(message),
  };

  instance.logs.push(entry);
  if (instance.logs.length > MAX_LOGS_PER_BOT) {
    instance.logs.shift();
  }

  broadcastEvent('bot_log', { botId, entry });
}

function sendHelp(bot) {
  bot.chat('=== AI Builder & Companion Commands ===');
  bot.chat('!build <desc> | !buildimg <file.png> [notes]');
  bot.chat('!follow | !guard | !collect <block> <count>');
  bot.chat('!setup <task> | !addcrateitem <crate> <reward> | !server <name>');
}

function getPlayerPosition(bot, username) {
  const player = bot.players[username];
  if (player?.entity?.position) {
    return player.entity.position.clone();
  }
  return null;
}

function stopAllTasks(bot) {
  const stoppedBuild = stopBuild(bot);
  const stoppedCompanion = stopCompanion(bot);
  const stoppedAdmin = stopAdminSetup();

  if ((stoppedCompanion || stoppedAdmin) && !stoppedBuild) {
    bot.chat('Stopped active task!');
  } else if (!stoppedBuild && !stoppedCompanion && !stoppedAdmin) {
    bot.chat('No active task is currently running.');
  }
}

async function handleTextBuild(bot, botId, username, description) {
  if (isCurrentlyBuilding()) {
    bot.chat('A build is already in progress! Type !stop to cancel it first.');
    return;
  }

  const playerPos = getPlayerPosition(bot, username);
  if (!playerPos) {
    bot.chat(`Could not locate player "${username}". Please come closer.`);
    return;
  }

  stopCompanion(bot);
  bot.chat(`Designing "${description}" with Gemini...`);
  pushBotLog(botId, 'SYSTEM', `Generating blueprint from "${description}" for ${username}...`);

  const blueprint = await generateFromText(description);
  bot.chat(`Blueprint ready (${blueprint.length} blocks). Starting build!`);

  await buildBlueprint(bot, blueprint, playerPos);
}

async function handleNaturalChat(bot, botId, username, message) {
  pushBotLog(botId, 'SYSTEM', `AI chat routed from ${username}: "${message}"`);
  const result = await classifyPlayerIntent(message, bot.username);

  if (result.reply) {
    bot.chat(result.reply);
  }

  switch (result.intent) {
    case 'BUILD':
      if (result.buildPrompt) {
        await handleTextBuild(bot, botId, username, result.buildPrompt);
      } else {
        bot.chat('Tell me what to build! e.g. !build a small cottage');
      }
      break;
    case 'FOLLOW':
      startFollow(bot, username);
      break;
    case 'GUARD':
      startGuard(bot, username);
      break;
    case 'COLLECT':
      if (result.blockName) {
        await collectResource(bot, username, result.blockName, result.count || 10);
      } else {
        bot.chat('Specify which block to collect, e.g. !collect oak_log 10');
      }
      break;
    case 'STOP':
      stopAllTasks(bot);
      break;
    case 'CHAT':
    default:
      break;
  }
}

function startAfkLoop(instance) {
  const scheduleNext = () => {
    if (instance.removed || !instance.connected) return;
    const delay = 20_000 + Math.random() * 10_000;
    instance.afkTimer = setTimeout(async () => {
      const bot = instance.bot;
      if (!bot?.entity || !instance.connected || instance.removed) return;
      try {
        await bot.look((Math.random() - 0.5) * Math.PI * 2, (Math.random() - 0.5) * 0.6, false);
        const action = Math.floor(Math.random() * 3);
        if (action === 0) {
          bot.setControlState('jump', true);
          setTimeout(() => bot.setControlState('jump', false), 250);
        } else if (action === 1) {
          bot.setControlState('forward', true);
          setTimeout(() => bot.setControlState('forward', false), 280);
        } else {
          bot.swingArm('right');
        }
        pushBotLog(instance.id, 'SYSTEM', 'Anti-AFK tick completed.');
      } catch (err) {
        pushBotLog(instance.id, 'ERROR', `Anti-AFK error: ${err.message}`);
      }
      scheduleNext();
    }, delay);
  };
  scheduleNext();
}

function connectBotInstance(instance) {
  if (instance.removed || instance.stopped) return;

  if (instance.afkTimer) {
    clearTimeout(instance.afkTimer);
    instance.afkTimer = null;
  }

  const { username, host, port, version, mode, serverSwitchCommand, ownerUsername } = instance.config;
  pushBotLog(instance.id, 'SYSTEM', `Connecting ${username} to ${host}:${port} (MC ${version})...`);
  console.log(`[${username}] Connecting to ${host}:${port} (MC ${version})...`);

  const bot = mineflayer.createBot({
    host,
    port,
    username,
    version,
  });

  instance.bot = bot;

  if (mode === 'ai') {
    bot.loadPlugin(pathfinder);
    bot.loadPlugin(pvpPkg.plugin);
    bot.loadPlugin(collectBlockPkg.plugin);
  }

  const handleCommand = async (sender, command) => {
    const trimmed = command.trim();
    if (!trimmed) return;

    if (trimmed === '!help') {
      sendHelp(bot);
      return;
    }

    if (trimmed === '!stop') {
      stopAllTasks(bot);
      return;
    }

    if (trimmed === '!server' || trimmed.startsWith('!server ')) {
      const effectiveOwner = ownerUsername || config.ownerUsername;
      if (effectiveOwner && sender.toLowerCase() !== effectiveOwner.toLowerCase() && !isAdminAuthorized(sender)) {
        bot.chat(`Sorry ${sender}, only the owner (${effectiveOwner}) can switch servers.`);
        return;
      }
      const serverName = trimmed.slice('!server'.length).trim().split(/\s+/)[0];
      if (!serverName) {
        bot.chat('Usage: !server <name>');
        return;
      }
      pushBotLog(instance.id, 'CMD', `Switching server to "${serverName}"`);
      bot.chat(`/server ${serverName}`);
      return;
    }

    if (mode !== 'ai') {
      bot.chat('This bot is running in Anti-AFK mode.');
      return;
    }

    if (trimmed === '!setup' || trimmed.startsWith('!setup ')) {
      await handleSetupCommand(bot, sender, trimmed.slice('!setup'.length).trim());
      return;
    }

    if (trimmed === '!addcrateitem' || trimmed.startsWith('!addcrateitem ')) {
      const parts = trimmed.slice('!addcrateitem'.length).trim().split(/\s+/).filter(Boolean);
      await handleAddCrateItem(bot, sender, parts[0], parts[1], parts[2]);
      return;
    }

    if (trimmed === '!follow') {
      if (startFollow(bot, sender)) {
        bot.chat(`Following ${sender}! Type !stop to cancel.`);
      }
      return;
    }

    if (trimmed === '!guard') {
      if (startGuard(bot, sender)) {
        bot.chat(`Guarding ${sender}! Attacking hostile mobs within 10 blocks.`);
      }
      return;
    }

    if (trimmed.startsWith('!collect ')) {
      const parts = trimmed.slice('!collect '.length).trim().split(/\s+/);
      const blockName = parts[0];
      const count = parts[1] ? Number.parseInt(parts[1], 10) : 10;
      if (!blockName) {
        bot.chat('Usage: !collect <block_name> [count]');
        return;
      }
      await collectResource(bot, sender, blockName, Number.isNaN(count) ? 10 : count);
      return;
    }

    if (trimmed.startsWith('!buildimg ')) {
      if (isCurrentlyBuilding()) {
        bot.chat('A build is already in progress! Type !stop to cancel it first.');
        return;
      }
      const args = trimmed.slice('!buildimg '.length).trim();
      const spaceIdx = args.indexOf(' ');
      const filename = spaceIdx === -1 ? args : args.slice(0, spaceIdx);
      const extraPrompt = spaceIdx === -1 ? '' : args.slice(spaceIdx + 1).trim();
      if (!filename) {
        bot.chat('Usage: !buildimg <filename.png> [optional instructions]');
        return;
      }
      const playerPos = getPlayerPosition(bot, sender);
      if (!playerPos) {
        bot.chat(`Could not locate player "${sender}". Please come closer.`);
        return;
      }
      stopCompanion(bot);
      bot.chat(`Analyzing image "${filename}" with Gemini...`);
      const blueprint = await generateFromImage(filename, extraPrompt);
      bot.chat(`Blueprint ready (${blueprint.length} blocks). Starting build!`);
      await buildBlueprint(bot, blueprint, playerPos);
      return;
    }

    if (trimmed.startsWith('!build ')) {
      const description = trimmed.slice('!build '.length).trim();
      if (!description) {
        bot.chat('Usage: !build <description>');
        return;
      }
      await handleTextBuild(bot, instance.id, sender, description);
    }
  };

  instance.handleCommand = handleCommand;

  bot.once('spawn', () => {
    instance.connected = true;
    try {
      if (mode === 'ai') {
        const movements = new Movements(bot);
        bot.pathfinder.setMovements(movements);
      }
      const msg = `Bot "${bot.username}" spawned on ${host}:${port} (MC ${version}).`;
      console.log(`[${instance.id}] ${msg}`);
      pushBotLog(instance.id, 'SYSTEM', msg);

      if (serverSwitchCommand) {
        setTimeout(() => {
          if (instance.connected && !instance.removed) {
            pushBotLog(instance.id, 'CMD', `Auto-switch: ${serverSwitchCommand}`);
            bot.chat(serverSwitchCommand);
          }
        }, 3000);
      }

      if (mode === 'ai') {
        bot.chat('AI Builder & Companion Bot ready! Type !help for commands.');
      } else {
        startAfkLoop(instance);
      }
    } catch (err) {
      pushBotLog(instance.id, 'ERROR', `Spawn setup error: ${err.message}`);
    }
  });

  bot.on('messagestr', async (message) => {
    console.log(`[CHAT][${username}]`, message);
    pushBotLog(instance.id, 'CHAT', message);

    if (mode !== 'ai') return;

    const cleanMsg = message.replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
    if (!cleanMsg) return;
    if (cleanMsg.includes('=== AI Builder') || cleanMsg.includes('Usage:')) return;

    const cmdIndex = cleanMsg.indexOf('!');
    if (cmdIndex !== -1) {
      const command = cleanMsg.slice(cmdIndex).trim();
      const cmdWord = command.split(/\s+/)[0].toLowerCase();

      if (KNOWN_COMMANDS.has(cmdWord)) {
        const senderRaw = cleanMsg.slice(0, cmdIndex);
        const senderPart = senderRaw.toLowerCase();
        if (senderPart.includes(bot.username.toLowerCase())) return;

        const effectiveOwner = ownerUsername || config.ownerUsername;
        let sender = null;
        if (effectiveOwner && senderPart.includes(effectiveOwner.toLowerCase())) {
          sender = effectiveOwner;
        } else {
          const fallbackMatch = senderRaw.match(CHAT_SENDER_REGEX);
          if (fallbackMatch) sender = fallbackMatch[1];
        }
        if (!sender && effectiveOwner) sender = effectiveOwner;
        if (!sender || sender.toLowerCase() === bot.username.toLowerCase()) return;

        pushBotLog(instance.id, 'CMD', `${sender}: ${command}`);
        try {
          await handleCommand(sender, command);
        } catch (err) {
          pushBotLog(instance.id, 'ERROR', `Command error (${command}): ${err.message}`);
          bot.chat(`Error: ${err.message}`);
        }
        return;
      }
    }

    if (cleanMsg.toLowerCase().includes(bot.username.toLowerCase())) {
      const sepMatch = cleanMsg.match(/([a-zA-Z0-9_]{3,16})(?:>|\])?\s*(?::|»|->)\s*(.+)/);
      if (!sepMatch) return;
      const [, sender, text] = sepMatch;
      if (sender.toLowerCase() === bot.username.toLowerCase()) return;

      try {
        await handleNaturalChat(bot, instance.id, sender, text.trim());
      } catch (err) {
        pushBotLog(instance.id, 'ERROR', `Natural chat error: ${err.message}`);
        bot.chat(`Error: ${err.message}`);
      }
    }
  });

  bot.on('kicked', (reason) => {
    instance.connected = false;
    pushBotLog(instance.id, 'ERROR', `Kicked: ${reason}`);
    if (mode === 'ai') {
      stopBuild(bot);
      stopCompanion(bot);
      stopAdminSetup();
    }
  });

  bot.on('error', (err) => {
    pushBotLog(instance.id, 'ERROR', err.message);
  });

  bot.on('end', () => {
    instance.connected = false;
    if (instance.afkTimer) {
      clearTimeout(instance.afkTimer);
      instance.afkTimer = null;
    }
    pushBotLog(instance.id, 'SYSTEM', 'Disconnected from server.');
    if (mode === 'ai') {
      stopBuild(bot);
      stopCompanion(bot);
      stopAdminSetup();
    } else if (!instance.removed && !instance.stopped && !instance.reconnecting) {
      instance.reconnecting = true;
      pushBotLog(instance.id, 'SYSTEM', 'AFK bot reconnecting in 10s...');
      setTimeout(() => {
        instance.reconnecting = false;
        if (!instance.removed && !instance.stopped) {
          connectBotInstance(instance);
        }
      }, 10_000);
    }
  });
}

export function createBotInstance(options = {}) {
  const username = String(options.username || config.mcUsername).trim();
  const host = String(options.host || config.mcHost).trim();
  const port = Number.parseInt(options.port, 10) || config.mcPort || 25565;
  const version = String(options.version || config.mcVersion || '1.20.4').trim();
  const ownerUsername = String(options.ownerUsername ?? config.ownerUsername).trim();
  const mode = options.mode === 'afk' ? 'afk' : 'ai';
  const serverSwitchCommand = String(options.serverSwitchCommand || '').trim();

  const id = `bot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const instance = {
    id,
    config: {
      username,
      host,
      port,
      version,
      ownerUsername,
      mode,
      serverSwitchCommand,
    },
    bot: null,
    connected: false,
    stopped: false,
    removed: false,
    reconnecting: false,
    logs: [],
    lastAnalysis: null,
    afkTimer: null,
    handleCommand: null,
  };

  bots.set(id, instance);
  connectBotInstance(instance);
  return getBotState(id);
}

export function getBotState(botId) {
  const instance = bots.get(botId);
  if (!instance) return null;

  const bot = instance.bot;
  const pos = bot?.entity?.position;
  const inventory = bot?.inventory
    ? bot.inventory.items().map((i) => ({ name: i.name, count: i.count, slot: i.slot }))
    : [];

  const players = bot?.players
    ? Object.values(bot.players)
        .filter((p) => p?.username && p.username !== bot.username)
        .map((p) => ({
          username: p.username,
          distance:
            pos && p.entity?.position
              ? Math.round(pos.distanceTo(p.entity.position))
              : null,
        }))
    : [];

  return {
    id: instance.id,
    connected: instance.connected,
    stopped: instance.stopped,
    mode: instance.config.mode,
    username: bot?.username || instance.config.username,
    host: instance.config.host,
    port: instance.config.port,
    version: instance.config.version,
    ownerUsername: instance.config.ownerUsername,
    serverSwitchCommand: instance.config.serverSwitchCommand,
    health: typeof bot?.health === 'number' ? bot.health : null,
    food: typeof bot?.food === 'number' ? bot.food : null,
    position: pos
      ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
      : null,
    dimension: bot?.game?.dimension || null,
    companionMode: instance.config.mode === 'ai' ? getCompanionMode() : 'afk',
    buildProgress: instance.config.mode === 'ai' ? getBuildProgress() : { active: false, placed: 0, total: 0 },
    inventory,
    players,
    lastAnalysis: instance.lastAnalysis,
  };
}

export function getAllBotsState() {
  return Array.from(bots.keys()).map((id) => getBotState(id));
}

export function getBotLogs(botId) {
  return bots.get(botId)?.logs || [];
}

export async function executeBotCommand(botId, command, execMode = 'command') {
  const instance = bots.get(botId);
  if (!instance) throw new Error('Bot not found.');
  if (!instance.bot || !instance.connected) throw new Error('Selected bot is currently offline.');

  const sender = instance.config.ownerUsername || instance.bot.username;

  if (execMode === 'ai') {
    if (instance.config.mode !== 'ai') {
      throw new Error('Selected bot is in Anti-AFK mode (no Gemini AI).');
    }
    pushBotLog(botId, 'CMD', `[Dashboard AI] ${command}`);
    await handleNaturalChat(instance.bot, botId, sender, command);
    return { message: 'AI prompt processed' };
  }

  if (command.startsWith('!') && instance.handleCommand) {
    pushBotLog(botId, 'CMD', `[Dashboard] ${command}`);
    await instance.handleCommand(sender, command);
    return { message: `Executed ${command}` };
  }

  pushBotLog(botId, 'CMD', `[Dashboard Chat] ${command}`);
  instance.bot.chat(command);
  return { message: `Sent to chat: ${command}` };
}

export async function executeBotControl(botId, action) {
  const instance = bots.get(botId);
  if (!instance) throw new Error('Bot not found.');

  if (action === 'stop_all') {
    if (instance.bot && instance.config.mode === 'ai') {
      stopAllTasks(instance.bot);
    }
    pushBotLog(botId, 'SYSTEM', 'All tasks stopped from Dashboard.');
    return { message: 'Stopped all tasks' };
  }

  if (action === 'stop_bot') {
    instance.stopped = true;
    instance.connected = false;
    if (instance.afkTimer) {
      clearTimeout(instance.afkTimer);
      instance.afkTimer = null;
    }
    if (instance.bot && instance.config.mode === 'ai') {
      stopAllTasks(instance.bot);
    }
    try {
      instance.bot?.quit('Stopped from dashboard');
    } catch {
      // Ignore quit errors
    }
    instance.bot = null;
    pushBotLog(botId, 'SYSTEM', 'Bot stopped & disconnected from Dashboard.');
    return { message: `${instance.config.username} stopped` };
  }

  if (action === 'reconnect') {
    instance.stopped = false;
    pushBotLog(botId, 'SYSTEM', 'Starting / reconnecting bot...');
    try {
      instance.bot?.quit('Dashboard reconnect');
    } catch {
      // Ignore quit errors
    }
    instance.connected = false;
    setTimeout(() => connectBotInstance(instance), 1000);
    return { message: 'Reconnecting...' };
  }

  if (action === 'analyze') {
    const telemetry = {
      ...getBotState(botId),
      recentLogs: instance.logs.slice(-20),
    };
    const analysis = await analyzeBotState(telemetry);
    instance.lastAnalysis = analysis;
    pushBotLog(botId, 'SYSTEM', `AI Analysis: ${analysis.status} — ${analysis.summary}`);
    return { analysis };
  }

  throw new Error(`Unknown control action: ${action}`);
}

export function removeBotInstance(botId) {
  const instance = bots.get(botId);
  if (!instance) return false;
  instance.removed = true;
  instance.connected = false;
  if (instance.afkTimer) clearTimeout(instance.afkTimer);
  try {
    instance.bot?.quit('Removed from dashboard');
  } catch {
    // Ignore quit errors
  }
  bots.delete(botId);
  return true;
}
