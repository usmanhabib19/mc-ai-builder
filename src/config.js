import 'dotenv/config';

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) || parsed < 0 ? fallback : parsed;
};

export const config = {
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  mcHost: process.env.MC_HOST?.trim() || 'localhost',
  mcPort: parsePositiveInt(process.env.MC_PORT, 25565),
  mcUsername: process.env.MC_USERNAME?.trim() || 'AI_Builder',
  mcVersion: process.env.MC_VERSION?.trim() || '1.20.4',
  buildDelayMs: parsePositiveInt(process.env.BUILD_DELAY_MS, 250),
  ownerUsername: process.env.OWNER_USERNAME?.trim() || '',
  dashboardPort: parsePositiveInt(process.env.PORT || process.env.DASHBOARD_PORT, 3000),
  enableAfkBots: process.env.ENABLE_AFK_BOTS?.trim().toLowerCase() !== 'false',
};
