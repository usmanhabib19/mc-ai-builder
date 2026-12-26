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
import { startDashboardServer, pushDashboardLog } from './dashboardServer.js';

const { pathfinder, Movements } = pathfinderPkg;

let activeBot = null;
let botConnected = false;
let activeCommandHandler = null;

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

async function handleTextBuild(bot, username, description) {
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
  console.log(`Generating blueprint from text "${description}" for ${username}...`);

  const blueprint = await generateFromText(description);
  bot.chat(`Blueprint ready (${blueprint.length} blocks). Starting build!`);

  await buildBlueprint(bot, blueprint, playerPos);
}

async function handleNaturalChat(bot, username, message) {
  console.log(`AI chat routed from ${username}: "${message}"`);
  const result = await classifyPlayerIntent(message, bot.username);

  if (result.reply) {
    bot.chat(result.reply);
  }

  switch (result.intent) {
    case 'BUILD':
      if (result.buildPrompt) {
        await handleTextBuild(bot, username, result.buildPrompt);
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

function startBot() {
  const bot = mineflayer.createBot({
    host: config.mcHost,
    port: config.mcPort,
    username: config.mcUsername,
    version: config.mcVersion,
  });

  bot.loadPlugin(pathfinder);
  bot.loadPlugin(pvpPkg.plugin);
  bot.loadPlugin(collectBlockPkg.plugin);

  bot.once('spawn', () => {
    try {
      botConnected = true;
      const movements = new Movements(bot);
      bot.pathfinder.setMovements(movements);
      const spawnMsg = `Bot "${bot.username}" spawned on ${config.mcHost}:${config.mcPort} (MC ${config.mcVersion}).`;
      console.log(spawnMsg);
      pushDashboardLog('SYSTEM', spawnMsg);
      bot.chat('AI Builder & Companion Bot ready! Type !help for commands.');
    } catch (err) {
      console.error('Error during spawn setup:', err.message);
      pushDashboardLog('ERROR', `Spawn setup error: ${err.message}`);
    }
  });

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

  async function handleCommand(username, command) {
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
      if (!config.ownerUsername) {
        bot.chat('OWNER_USERNAME is not configured in .env. Admin commands are disabled.');
        return;
      }
      if (!isAdminAuthorized(username)) {
        bot.chat(`Sorry ${username}, only the server owner (${config.ownerUsername}) can switch servers.`);
        console.warn(`Unauthorized !server attempt by "${username}"`);
        return;
      }
      const serverName = trimmed.slice('!server'.length).trim().split(/\s+/)[0];
      if (!serverName) {
        bot.chat('Usage: !server <name>');
        return;
      }
      console.log(`[Proxy] Switching to server "${serverName}" requested by ${username}`);
      bot.chat(`/server ${serverName}`);
      return;
    }

    if (trimmed === '!setup' || trimmed.startsWith('!setup ')) {
      const instruction = trimmed.slice('!setup'.length).trim();
      await handleSetupCommand(bot, username, instruction);
      return;
    }

    if (trimmed === '!addcrateitem' || trimmed.startsWith('!addcrateitem ')) {
      const parts = trimmed.slice('!addcrateitem'.length).trim().split(/\s+/).filter(Boolean);
      const [crateId, rewardId, optionalItemName] = parts;
      await handleAddCrateItem(bot, username, crateId, rewardId, optionalItemName);
      return;
    }

    if (trimmed === '!follow') {
      if (startFollow(bot, username)) {
        bot.chat(`Following ${username}! Type !stop to cancel.`);
      }
      return;
    }

    if (trimmed === '!guard') {
      if (startGuard(bot, username)) {
        bot.chat(`Guarding ${username}! Attacking hostile mobs within 10 blocks.`);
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

      await collectResource(bot, username, blockName, Number.isNaN(count) ? 10 : count);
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

      const playerPos = getPlayerPosition(bot, username);
      if (!playerPos) {
        bot.chat(`Could not locate player "${username}". Please come closer.`);
        return;
      }

      stopCompanion(bot);
      bot.chat(`Analyzing image "${filename}" with Gemini...`);
      console.log(`Generating blueprint from image "${filename}" for ${username}...`);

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

      await handleTextBuild(bot, username, description);
    }
  }

  activeBot = bot;
  activeCommandHandler = handleCommand;

  bot.on('messagestr', async (message) => {
    console.log('[CHAT]', message);
    pushDashboardLog('CHAT', message);

    const cleanMsg = message.replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
    if (!cleanMsg) return;

    // Ignore bot's own help or usage output
    if (cleanMsg.includes('=== AI Builder') || cleanMsg.includes('Usage:')) return;

    const cmdIndex = cleanMsg.indexOf('!');
    if (cmdIndex !== -1) {
      const command = cleanMsg.slice(cmdIndex).trim();
      const cmdWord = command.split(/\s+/)[0].toLowerCase();

      if (KNOWN_COMMANDS.has(cmdWord)) {
        const senderRaw = cleanMsg.slice(0, cmdIndex);
        const senderPart = senderRaw.toLowerCase();

        // Ignore messages sent by the bot itself
        if (senderPart.includes(bot.username.toLowerCase())) return;

        let sender = null;
        if (config.ownerUsername && senderPart.includes(config.ownerUsername.toLowerCase())) {
          sender = config.ownerUsername;
        } else {
          const fallbackMatch = senderRaw.match(CHAT_SENDER_REGEX);
          if (fallbackMatch) {
            sender = fallbackMatch[1];
          }
        }

        // Fallback to OWNER_USERNAME when chat arrives without a username prefix (e.g. "!follow")
        if (!sender && config.ownerUsername) {
          sender = config.ownerUsername;
        }

        if (!sender || sender.toLowerCase() === bot.username.toLowerCase()) return;

        console.log(`[PARSED CMD] Sender: ${sender}, Command: ${command}`);
        pushDashboardLog('CMD', `${sender}: ${command}`);

        try {
          await handleCommand(sender, command);
        } catch (err) {
          console.error(`Command error (${command}):`, err);
          bot.chat(`Error: ${err.message}`);
        }
        return;
      }
    }

    // Natural language AI chat when mentioning bot's name
    if (cleanMsg.toLowerCase().includes(bot.username.toLowerCase())) {
      const sepMatch = cleanMsg.match(/([a-zA-Z0-9_]{3,16})(?:>|\])?\s*(?::|»|->)\s*(.+)/);
      if (!sepMatch) return;
      const [, username, text] = sepMatch;
      if (username.toLowerCase() === bot.username.toLowerCase()) return;

      try {
        await handleNaturalChat(bot, username, text.trim());
      } catch (err) {
        console.error('Natural chat error:', err);
        bot.chat(`Error: ${err.message}`);
      }
    }
  });

  bot.on('kicked', (reason) => {
    botConnected = false;
    console.error('Bot was kicked from server:', reason);
    pushDashboardLog('ERROR', `Kicked: ${reason}`);
    stopBuild(bot);
    stopCompanion(bot);
    stopAdminSetup();
  });

  bot.on('error', (err) => {
    console.error('Bot encountered an error:', err.message);
    pushDashboardLog('ERROR', err.message);
  });

  bot.on('end', () => {
    botConnected = false;
    console.log('Bot disconnected from server.');
    pushDashboardLog('SYSTEM', 'Bot disconnected from server.');
    stopBuild(bot);
    stopCompanion(bot);
    stopAdminSetup();
  });
}

function getDashboardState() {
  const bot = activeBot;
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
    connected: botConnected,
    username: bot?.username || config.mcUsername,
    host: config.mcHost,
    port: config.mcPort,
    version: config.mcVersion,
    ownerUsername: config.ownerUsername,
    health: typeof bot?.health === 'number' ? bot.health : null,
    food: typeof bot?.food === 'number' ? bot.food : null,
    position: pos
      ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
      : null,
    dimension: bot?.game?.dimension || null,
    companionMode: getCompanionMode(),
    buildProgress: getBuildProgress(),
    inventory,
    players,
  };
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

startDashboardServer({
  getState: getDashboardState,
  executeCommand: async (command, mode) => {
    if (!activeBot || !botConnected) {
      throw new Error('Bot is currently offline.');
    }
    const sender = config.ownerUsername || activeBot.username;
    if (mode === 'ai') {
      pushDashboardLog('CMD', `[Dashboard AI] ${command}`);
      await handleNaturalChat(activeBot, sender, command);
      return { message: 'AI prompt processed' };
    }
    if (command.startsWith('!') && activeCommandHandler) {
      pushDashboardLog('CMD', `[Dashboard] ${command}`);
      await activeCommandHandler(sender, command);
      return { message: `Executed ${command}` };
    }
    pushDashboardLog('CMD', `[Dashboard Chat] ${command}`);
    activeBot.chat(command);
    return { message: `Sent to chat: ${command}` };
  },
  executeControl: async (action) => {
    if (action === 'stop_all') {
      if (activeBot) stopAllTasks(activeBot);
      pushDashboardLog('SYSTEM', 'All tasks stopped from Dashboard.');
      return { message: 'Stopped all tasks' };
    }
    if (action === 'reconnect') {
      pushDashboardLog('SYSTEM', 'Reconnecting bot from Dashboard...');
      try {
        activeBot?.quit('Dashboard reconnect');
      } catch {
        // Ignore quit errors
      }
      botConnected = false;
      setTimeout(() => startBot(), 1200);
      return { message: 'Reconnecting...' };
    }
    if (action === 'analyze') {
      const telemetry = getDashboardState();
      const analysis = await analyzeBotState(telemetry);
      pushDashboardLog('SYSTEM', `AI Analysis: ${analysis.status} — ${analysis.summary}`);
      return { analysis };
    }
    throw new Error(`Unknown control action: ${action}`);
  },
});

startBot();
