import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import { config } from './config.js';

const MODEL_NAME = 'gemini-3.5-flash-lite';

const BLUEPRINT_SCHEMA = {
  type: Type.ARRAY,
  description: 'List of Minecraft blocks forming the 3D structure.',
  items: {
    type: Type.OBJECT,
    properties: {
      x: {
        type: Type.INTEGER,
        description: 'X coordinate relative to origin 0.',
      },
      y: {
        type: Type.INTEGER,
        description: 'Y coordinate relative to origin 0, where y = 0 is the ground floor.',
      },
      z: {
        type: Type.INTEGER,
        description: 'Z coordinate relative to origin 0.',
      },
      block: {
        type: Type.STRING,
        description:
          'Exact valid Minecraft 1.20.4 block/item ID without minecraft: prefix, e.g. oak_planks, cobblestone, glass, oak_log, stone_bricks, oak_stairs, torch.',
      },
    },
    required: ['x', 'y', 'z', 'block'],
  },
};

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function getClient() {
  if (!config.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not set in environment variables (.env).');
  }
  return new GoogleGenAI({ apiKey: config.geminiApiKey });
}

function normalizeAndSortBlueprint(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Gemini returned invalid JSON: ${err.message}`);
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Gemini blueprint response is not an array.');
  }

  const sanitized = parsed
    .filter(
      (entry) =>
        entry &&
        Number.isFinite(Number(entry.x)) &&
        Number.isFinite(Number(entry.y)) &&
        Number.isFinite(Number(entry.z)) &&
        typeof entry.block === 'string' &&
        entry.block.trim().length > 0
    )
    .map((entry) => ({
      x: Math.round(Number(entry.x)),
      y: Math.round(Number(entry.y)),
      z: Math.round(Number(entry.z)),
      block: entry.block.trim().toLowerCase().replace(/^minecraft:/, ''),
    }));

  // Critical sorting: bottom-to-top (y), then x ascending, then z ascending
  sanitized.sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return a.z - b.z;
  });

  return sanitized;
}

const INTENT_SCHEMA = {
  type: Type.OBJECT,
  description: 'Classified player intent, extracted parameters, and natural chat reply.',
  properties: {
    intent: {
      type: Type.STRING,
      enum: ['BUILD', 'FOLLOW', 'GUARD', 'COLLECT', 'STOP', 'CHAT'],
      description: 'The action the player wants the bot to perform.',
    },
    reply: {
      type: Type.STRING,
      description: 'A short, natural Minecraft chat reply matching the player language and tone.',
    },
    buildPrompt: {
      type: Type.STRING,
      nullable: true,
      description: 'Structure description if intent is BUILD.',
    },
    blockName: {
      type: Type.STRING,
      nullable: true,
      description: 'Valid Minecraft 1.20.4 block ID (e.g. oak_log, cobblestone) if intent is COLLECT.',
    },
    count: {
      type: Type.INTEGER,
      nullable: true,
      description: 'Quantity of blocks to gather if intent is COLLECT (default 10).',
    },
  },
  required: ['intent', 'reply'],
};

/**
 * Classifies a natural-language chat message mentioning the bot into an actionable intent.
 * @param {string} message
 * @param {string} botUsername
 * @returns {Promise<{intent: 'BUILD'|'FOLLOW'|'GUARD'|'COLLECT'|'STOP'|'CHAT', reply: string, buildPrompt?: string|null, blockName?: string|null, count?: number|null}>}
 */
export async function classifyPlayerIntent(message, botUsername) {
  const ai = getClient();

  const systemInstruction = [
    `You are ${botUsername}, an intelligent, friendly Minecraft companion and AI builder bot.`,
    'Analyze the player message and classify their intent into one of:',
    '- BUILD: player wants you to build a structure (extract buildPrompt).',
    '- FOLLOW: player wants you to follow them or come to them (e.g. "mere peeche aao", "follow me", "come here").',
    '- GUARD: player wants protection, bodyguard mode, or fighting hostile mobs (e.g. "mujhe bachao", "guard me", "protect me").',
    '- COLLECT: player wants you to mine or gather a resource (extract Minecraft 1.20.4 blockName like oak_log, cobblestone, iron_ore, and count defaulting to 10).',
    '- STOP: player wants you to stop your current task (e.g. "stop", "ruk jao", "bas karo").',
    '- CHAT: casual conversation, greeting, or question.',
    'Keep "reply" concise (under 100 characters) for Minecraft chat, matching the player language (e.g. English, Hindi/Urdu, Hinglish).',
  ].join(' ');

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Player message: "${message}"`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: INTENT_SCHEMA,
      },
    });

    if (!response?.text) {
      throw new Error('Empty response received from Gemini.');
    }

    const parsed = JSON.parse(response.text);
    return {
      intent: parsed.intent || 'CHAT',
      reply: parsed.reply || 'Okay!',
      buildPrompt: parsed.buildPrompt ? String(parsed.buildPrompt).trim() : null,
      blockName: parsed.blockName
        ? String(parsed.blockName).trim().toLowerCase().replace(/^minecraft:/, '')
        : null,
      count: Number.isFinite(Number(parsed.count)) && Number(parsed.count) > 0
        ? Math.round(Number(parsed.count))
        : 10,
    };
  } catch (err) {
    throw new Error(`Intent classification failed: ${err.message}`);
  }
}

const ANALYZE_SCHEMA = {
  type: Type.OBJECT,
  description: 'Structured AI diagnostic and tactical analysis of the Minecraft bot.',
  properties: {
    status: {
      type: Type.STRING,
      enum: ['HEALTHY', 'CAUTION', 'CRITICAL', 'OFFLINE'],
      description: 'Overall operational status of the bot.',
    },
    summary: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence summary of what the bot is doing and its current state.',
    },
    insights: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Key observations about health, inventory, surroundings, or recent logs.',
    },
    suggestedCommands: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Up to 3 actionable bot commands (e.g. "!guard", "!stop", "!collect oak_log 10").',
    },
  },
  required: ['status', 'summary', 'insights', 'suggestedCommands'],
};

/**
 * Analyzes live bot telemetry with Gemini and returns structured diagnostics & suggestions.
 * @param {object} telemetry
 */
export async function analyzeBotState(telemetry) {
  const ai = getClient();

  const systemInstruction = [
    'You are an expert Minecraft AI bot analyst and server operations assistant.',
    'Analyze the provided JSON telemetry of a Mineflayer bot (connection, vitals, position, active mode, build progress, inventory, nearby players, and recent logs).',
    'Give a concise, accurate assessment and up to 3 useful bot commands (!follow, !guard, !collect, !build, !stop, !server, etc.) if helpful.',
  ].join(' ');

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Bot Telemetry:\n${JSON.stringify(telemetry, null, 2)}`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: ANALYZE_SCHEMA,
      },
    });

    if (!response?.text) {
      throw new Error('Empty response received from Gemini.');
    }

    return JSON.parse(response.text);
  } catch (err) {
    throw new Error(`Bot analysis failed: ${err.message}`);
  }
}

/**
 * Generates a 3D Minecraft block blueprint from a text description.
 * @param {string} prompt
 * @returns {Promise<Array<{x: number, y: number, z: number, block: string}>>}
 */
export async function generateFromText(prompt) {
  const ai = getClient();

  const systemInstruction = [
    'You are an expert Minecraft 1.20.4 architect.',
    'Design a clean, recognizable 3D structure matching the user request.',
    'Use only valid Minecraft 1.20.4 block IDs (lowercase, no "minecraft:" prefix, e.g. oak_planks, cobblestone, glass, oak_log, stone_bricks, oak_stairs, torch).',
    'Keep the total block count between 40 and 200 blocks so builds finish quickly and look great.',
    'Coordinate rules: y = 0 is the ground floor, y increases upward; x and z are relative to origin 0.',
    'Avoid placing air blocks.',
  ].join(' ');

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Build request: ${prompt}`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: BLUEPRINT_SCHEMA,
      },
    });

    if (!response?.text) {
      throw new Error('Empty response received from Gemini.');
    }

    return normalizeAndSortBlueprint(response.text);
  } catch (err) {
    throw new Error(`Text-to-Build generation failed: ${err.message}`);
  }
}

/**
 * Generates a 3D Minecraft block blueprint from a local image in ./images/.
 * @param {string} imagePath
 * @param {string} [extraPrompt='']
 * @returns {Promise<Array<{x: number, y: number, z: number, block: string}>>}
 */
export async function generateFromImage(imagePath, extraPrompt = '') {
  const ai = getClient();

  const imagesDir = path.resolve(process.cwd(), 'images');
  const fileName = path.basename(imagePath);
  const resolvedPath = path.resolve(imagesDir, fileName);

  let fileBuffer;
  try {
    fileBuffer = await fs.readFile(resolvedPath);
  } catch (err) {
    throw new Error(`Could not read image "${resolvedPath}": ${err.message}`);
  }

  const ext = path.extname(fileName).toLowerCase();
  const mimeType = MIME_TYPES[ext] || 'image/png';
  const base64Image = fileBuffer.toString('base64');

  const systemInstruction = [
    'You are an expert Minecraft 1.20.4 pixel-art and 3D structure architect.',
    'Convert the provided image (pixel art or 3D building reference) into a recognizable Minecraft block blueprint.',
    'Use only valid Minecraft 1.20.4 block IDs (lowercase, no "minecraft:" prefix, e.g. white_concrete, oak_planks, stone_bricks, glass, black_wool).',
    'Keep the total block count reasonable (around 40 to 200 blocks) so it builds cleanly.',
    'Coordinate rules: y = 0 is the ground floor, y increases upward; x and z are relative to origin 0.',
    'Avoid placing air blocks.',
  ].join(' ');

  const textPrompt = extraPrompt?.trim()
    ? `Convert this image into a Minecraft structure. Extra instructions: ${extraPrompt.trim()}`
    : 'Convert this image into a Minecraft structure or pixel art.';

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: [
        {
          role: 'user',
          parts: [
            { text: textPrompt },
            {
              inlineData: {
                mimeType,
                data: base64Image,
              },
            },
          ],
        },
      ],
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: BLUEPRINT_SCHEMA,
      },
    });

    if (!response?.text) {
      throw new Error('Empty response received from Gemini.');
    }

    return normalizeAndSortBlueprint(response.text);
  } catch (err) {
    throw new Error(`Image-to-Build generation failed: ${err.message}`);
  }
}
