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

// Start primary bot from .env
createBotInstance({
  username: config.mcUsername,
  host: config.mcHost,
  port: config.mcPort,
  version: config.mcVersion,
  ownerUsername: config.ownerUsername,
  mode: 'ai',
});
