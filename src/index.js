import { config } from './config.js';
import {
  createBotInstance,
  getAllBotsState,
  getBotLogs,
  executeBotCommand,
  executeBotControl,
  removeBotInstance,
} from './botManager.js';
import { startDashboardServer } from './dashboardServer.js';

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

startDashboardServer({
  getBotsState: getAllBotsState,
  getBotLogs,
  createBot: createBotInstance,
  removeBot: removeBotInstance,
  executeCommand: executeBotCommand,
  executeControl: executeBotControl,
});

// Start primary AI bot from .env
createBotInstance({
  username: config.mcUsername,
  host: config.mcHost,
  port: config.mcPort,
  version: config.mcVersion,
  ownerUsername: config.ownerUsername,
  mode: 'ai',
});

// Start AFK bots inside botManager so they appear in the Web Dashboard & run on Render
if (config.enableAfkBots) {
  let afkConfigs = [
    { username: 'AFK_Lifesteal', serverSwitchCommand: '/server lifesteal' },
    { username: 'AFK_Oneblock', serverSwitchCommand: '/server oneblock' },
  ];

  if (process.env.AFK_BOTS?.trim()) {
    try {
      const parsed = JSON.parse(process.env.AFK_BOTS);
      if (Array.isArray(parsed)) {
        afkConfigs = parsed;
      }
    } catch (err) {
      console.warn('Invalid AFK_BOTS JSON in environment, using defaults:', err.message);
    }
  }

  for (const afk of afkConfigs) {
    if (!afk?.username) continue;
    createBotInstance({
      username: afk.username,
      host: afk.host || config.mcHost,
      port: afk.port || config.mcPort,
      version: afk.version || config.mcVersion,
      ownerUsername: config.ownerUsername,
      mode: 'afk',
      serverSwitchCommand: afk.serverSwitchCommand || '',
    });
  }
}
