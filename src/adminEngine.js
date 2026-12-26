import { GoogleGenAI, Type } from '@google/genai';
import { config } from './config.js';

const MODEL_NAME = 'gemini-3.5-flash-lite';
const COMMAND_DELAY_MS = 600;

const COMMAND_PLAN_SCHEMA = {
  type: Type.OBJECT,
  description: 'Ordered list of Minecraft server/plugin commands to execute.',
  properties: {
    commands: {
      type: Type.ARRAY,
      description:
        'Clean, ordered list of valid Minecraft, Paper, WorldGuard, LuckPerms, or EssentialsX commands, each starting with a leading "/".',
      items: {
        type: Type.STRING,
      },
    },
  },
  required: ['commands'],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let isExecutingSetup = false;

function stripColorCodes(text) {
  return String(text || '').replace(/§[0-9a-fk-or]/gi, '').trim();
}

function extractTextFromComponent(raw) {
  if (!raw) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return extractTextFromComponent(parsed);
      } catch {
        return stripColorCodes(trimmed);
      }
    }
    return stripColorCodes(trimmed);
  }
  if (Array.isArray(raw)) {
    return raw.map(extractTextFromComponent).join('');
  }
  if (typeof raw === 'object') {
    const base = raw.text || raw.translate || '';
    const extra = Array.isArray(raw.extra) ? raw.extra.map(extractTextFromComponent).join('') : '';
    return stripColorCodes(`${base}${extra}`);
  }
  return '';
}

function getItemLabel(item) {
  if (!item) return '';
  const custom = extractTextFromComponent(item.customName);
  if (custom) return custom;
  const display = extractTextFromComponent(item.displayName);
  return display || item.name || '';
}

function waitForWindow(bot, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let timer;
    const onOpen = (window) => {
      clearTimeout(timer);
      resolve(window);
    };
    timer = setTimeout(() => {
      bot.removeListener('windowOpen', onOpen);
      reject(new Error('Timed out waiting for crate editor GUI window to open.'));
    }, timeoutMs);
    bot.once('windowOpen', onOpen);
  });
}

function findGuiSlot(window, keywords, fallbackNames = []) {
  const containerEnd = window.inventoryStart ?? window.slots.length;
  const lowerKeywords = keywords.map((k) => k.toLowerCase());

  for (let i = 0; i < containerEnd; i++) {
    const item = window.slots[i];
    if (!item) continue;
    const label = getItemLabel(item).toLowerCase();
    if (lowerKeywords.some((kw) => label.includes(kw))) {
      return i;
    }
  }

  if (fallbackNames.length > 0) {
    for (let i = 0; i < containerEnd; i++) {
      const item = window.slots[i];
      if (!item) continue;
      if (fallbackNames.includes(item.name)) {
        return i;
      }
    }
  }

  return -1;
}

async function clickGuiSlot(bot, window, slot, labelForLog) {
  if (slot < 0) {
    throw new Error(`Could not find "${labelForLog}" in GUI.`);
  }
  console.log(`[CrateEditor] Clicking "${labelForLog}" at slot ${slot}`);
  await bot.clickWindow(slot, 0, 0);
}

async function ensureHotbarSlot36Item(bot, optionalItemName) {
  let slot36Item = bot.inventory.slots[36];

  if (!slot36Item && optionalItemName) {
    const cleanName = optionalItemName.trim().toLowerCase().replace(/^minecraft:/, '');
    bot.chat(`/give ${bot.username} ${cleanName} 1`);
    await sleep(350);
    slot36Item = bot.inventory.slots[36];

    if (!slot36Item) {
      const found = bot.inventory.items().find((i) => i.name === cleanName);
      if (found) {
        await bot.moveSlotItem(found.slot, 36);
        slot36Item = bot.inventory.slots[36];
      }
    }
  }

  if (!slot36Item) {
    const fallbackItem = bot.heldItem || bot.inventory.items()[0];
    if (fallbackItem) {
      if (fallbackItem.slot !== 36) {
        await bot.moveSlotItem(fallbackItem.slot, 36);
      }
      slot36Item = bot.inventory.slots[36];
    }
  }

  if (!slot36Item) {
    return null;
  }

  bot.setQuickBarSlot(0);
  await sleep(100);
  return slot36Item;
}

export function isAdminAuthorized(username) {
  if (!config.ownerUsername) {
    return false;
  }
  return username.trim().toLowerCase() === config.ownerUsername.toLowerCase();
}

export function stopAdminSetup() {
  const wasRunning = isExecutingSetup;
  isExecutingSetup = false;
  return wasRunning;
}

/**
 * Uses Gemini to translate a natural-language server administration request
 * into an ordered array of slash commands.
 * @param {string} instruction
 * @returns {Promise<string[]>}
 */
export async function planAdminCommands(instruction) {
  if (!config.geminiApiKey) {
    throw new Error('GEMINI_API_KEY is not set in .env.');
  }

  const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });

  const systemInstruction = [
    'You are an expert Minecraft 1.20.4 Paper server administrator.',
    'Translate the server owner instruction into a clean, ordered list of valid Minecraft, Paper, WorldGuard, LuckPerms, or EssentialsX commands.',
    'Every command MUST start with a leading "/" (for example: "/rg flag spawn pvp deny", "/lp creategroup vip", "/gamerule keepInventory true").',
    'Return only the exact executable commands needed in order. Do not include placeholders unless necessary or explanations.',
  ].join(' ');

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Server setup instruction: ${instruction}`,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: COMMAND_PLAN_SCHEMA,
      },
    });

    if (!response?.text) {
      throw new Error('Empty response received from Gemini.');
    }

    const parsed = JSON.parse(response.text);
    if (!Array.isArray(parsed?.commands)) {
      throw new Error('Gemini did not return a valid commands array.');
    }

    return parsed.commands
      .filter((cmd) => typeof cmd === 'string' && cmd.trim().length > 0)
      .map((cmd) => {
        const trimmed = cmd.trim();
        return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
      });
  } catch (err) {
    throw new Error(`Admin command planning failed: ${err.message}`);
  }
}

/**
 * Validates owner authorization, generates commands, and executes them safely with a 600ms delay.
 * @param {import('mineflayer').Bot} bot
 * @param {string} username
 * @param {string} instruction
 */
export async function handleSetupCommand(bot, username, instruction) {
  if (!config.ownerUsername) {
    bot.chat('OWNER_USERNAME is not configured in .env. Admin commands are disabled.');
    return;
  }

  if (!isAdminAuthorized(username)) {
    bot.chat(`Sorry ${username}, only the server owner (${config.ownerUsername}) can run !setup commands.`);
    console.warn(`Unauthorized !setup attempt by "${username}": ${instruction}`);
    return;
  }

  if (isExecutingSetup) {
    bot.chat('A server setup task is already running. Please wait or type !stop.');
    return;
  }

  if (!instruction?.trim()) {
    bot.chat('Usage: !setup <instruction>');
    return;
  }

  isExecutingSetup = true;

  try {
    bot.chat('Planning server setup commands with Gemini...');
    const commands = await planAdminCommands(instruction.trim());

    if (commands.length === 0) {
      bot.chat('No commands were generated for that instruction.');
      return;
    }

    bot.chat(`Generated ${commands.length} command(s). Executing now...`);

    for (let i = 0; i < commands.length; i++) {
      if (!isExecutingSetup) {
        bot.chat('Server setup stopped!');
        console.log('Admin setup aborted by !stop.');
        return;
      }

      const cmd = commands[i];
      bot.chat(cmd);
      console.log(`[Admin ${i + 1}/${commands.length}] Executed: ${cmd}`);

      if (i < commands.length - 1) {
        await sleep(COMMAND_DELAY_MS);
      }
    }

    bot.chat(`Setup complete! Executed ${commands.length} command(s).`);
  } catch (err) {
    console.error('Setup execution error:', err);
    bot.chat(`Setup error: ${err.message}`);
  } finally {
    isExecutingSetup = false;
  }
}

/**
 * Owner-only command to add the item in slot 36 (or via /give) to an ExcellentCrates v7 crate reward.
 * @param {import('mineflayer').Bot} bot
 * @param {string} username
 * @param {string} crateId
 * @param {string} rewardId
 * @param {string} [optionalItemName]
 */
export async function handleAddCrateItem(bot, username, crateId, rewardId, optionalItemName = '') {
  if (!config.ownerUsername) {
    bot.chat('OWNER_USERNAME is not configured in .env. Admin commands are disabled.');
    return;
  }

  if (!isAdminAuthorized(username)) {
    bot.chat(`Sorry ${username}, only the server owner (${config.ownerUsername}) can run !addcrateitem.`);
    console.warn(`Unauthorized !addcrateitem attempt by "${username}"`);
    return;
  }

  if (!crateId || !rewardId) {
    bot.chat('Usage: !addcrateitem <crateId> <rewardId> [itemName]');
    return;
  }

  if (isExecutingSetup) {
    bot.chat('An admin task is already running. Please wait or type !stop.');
    return;
  }

  isExecutingSetup = true;

  try {
    const itemToAdd = await ensureHotbarSlot36Item(bot, optionalItemName);
    if (!itemToAdd) {
      bot.chat('Hold an item in hotbar slot 1 (slot 36) or pass [itemName], e.g. !addcrateitem vote_crate diamond_sword diamond_sword');
      return;
    }

    bot.chat(`Adding ${itemToAdd.name} to crate "${crateId}" as reward "${rewardId}"...`);
    console.log(`[CrateEditor] Starting !addcrateitem: crate=${crateId}, reward=${rewardId}, item=${itemToAdd.name}`);

    // 1. Open /crates editor
    const editorPromise = waitForWindow(bot);
    bot.chat('/crates editor');
    const mainWin = await editorPromise;
    await sleep(300);

    // 2. Click Crates chest icon
    const cratesSlot = findGuiSlot(mainWin, ['crates', 'crate'], ['chest']);
    const cratesListPromise = waitForWindow(bot);
    await clickGuiSlot(bot, mainWin, cratesSlot, 'Crates');
    const cratesWin = await cratesListPromise;
    await sleep(300);

    // 3. Select <crateId>
    const crateSlot = findGuiSlot(cratesWin, [crateId]);
    const crateEditPromise = waitForWindow(bot);
    await clickGuiSlot(bot, cratesWin, crateSlot, `Crate "${crateId}"`);
    const crateEditWin = await crateEditPromise;
    await sleep(300);

    // 4. Click Rewards emerald icon
    const rewardsSlot = findGuiSlot(crateEditWin, ['rewards', 'reward'], ['emerald']);
    const rewardsListPromise = waitForWindow(bot);
    await clickGuiSlot(bot, crateEditWin, rewardsSlot, 'Rewards');
    const rewardsWin = await rewardsListPromise;
    await sleep(300);

    // 5. Click "New Reward" and type <rewardId> in chat when prompted
    const newRewardSlot = findGuiSlot(rewardsWin, ['new reward', 'create reward', 'new'], ['lime_dye', 'emerald', 'nether_star']);
    await clickGuiSlot(bot, rewardsWin, newRewardSlot, 'New Reward');
    await sleep(500);

    console.log(`[CrateEditor] Sending rewardId "${rewardId}" in chat...`);
    const postCreateWindowPromise = waitForWindow(bot, 6000).catch(() => null);
    bot.chat(rewardId);
    let rewardListOrEditWin = await postCreateWindowPromise;
    await sleep(400);

    if (!rewardListOrEditWin) {
      // Fallback: if GUI did not auto-reopen, re-open rewards list via /crates editor
      console.log('[CrateEditor] Re-opening /crates editor to locate newly created reward...');
      const p1 = waitForWindow(bot);
      bot.chat('/crates editor');
      const w1 = await p1;
      await sleep(250);
      const p2 = waitForWindow(bot);
      await clickGuiSlot(bot, w1, findGuiSlot(w1, ['crates', 'crate'], ['chest']), 'Crates');
      const w2 = await p2;
      await sleep(250);
      const p3 = waitForWindow(bot);
      await clickGuiSlot(bot, w2, findGuiSlot(w2, [crateId]), `Crate "${crateId}"`);
      const w3 = await p3;
      await sleep(250);
      const p4 = waitForWindow(bot);
      await clickGuiSlot(bot, w3, findGuiSlot(w3, ['rewards', 'reward'], ['emerald']), 'Rewards');
      rewardListOrEditWin = await p4;
      await sleep(300);
    }

    // 6. Open the new reward if we are on the rewards list
    const existingRewardSlot = findGuiSlot(rewardListOrEditWin, [rewardId]);
    let rewardEditWin = rewardListOrEditWin;
    if (existingRewardSlot >= 0) {
      const openRewardPromise = waitForWindow(bot);
      await clickGuiSlot(bot, rewardListOrEditWin, existingRewardSlot, `Reward "${rewardId}"`);
      rewardEditWin = await openRewardPromise;
      await sleep(300);
    }

    // 7. Click the Reward Items slot and place/click the held item (hotbar slot 0 = inventoryStart + 27)
    const itemsSlot = findGuiSlot(rewardEditWin, ['reward items', 'items', 'item'], ['chest', 'bundle', 'shulker_box']);
    const itemsGuiPromise = waitForWindow(bot, 4000).catch(() => null);
    await clickGuiSlot(bot, rewardEditWin, itemsSlot, 'Reward Items');
    const itemsGuiWin = await itemsGuiPromise;
    await sleep(300);

    if (itemsGuiWin) {
      // Sub-GUI opened: click first hotbar slot (inventoryStart + 27) to transfer item into Reward Items
      const hotbar0Slot = (itemsGuiWin.inventoryStart ?? 27) + 27;
      console.log(`[CrateEditor] Clicking hotbar slot ${hotbar0Slot} inside Reward Items GUI...`);
      await bot.clickWindow(hotbar0Slot, 0, 0);
      await sleep(250);
    } else {
      // Single-step click-with-cursor mode: pick up hotbar0 and click itemsSlot
      const hotbar0Slot = (rewardEditWin.inventoryStart ?? 27) + 27;
      await bot.clickWindow(hotbar0Slot, 0, 0);
      await sleep(150);
      await bot.clickWindow(itemsSlot, 0, 0);
      await sleep(250);
    }

    if (bot.currentWindow) {
      bot.closeWindow(bot.currentWindow);
    }

    bot.chat(`Added ${itemToAdd.name} to crate "${crateId}" (reward "${rewardId}")!`);
    console.log(`[CrateEditor] Successfully added ${itemToAdd.name} to ${crateId}/${rewardId}.`);
  } catch (err) {
    console.error('[CrateEditor] Error:', err);
    if (bot.currentWindow) {
      try {
        bot.closeWindow(bot.currentWindow);
      } catch {
        // Ignore window close errors
      }
    }
    bot.chat(`Crate setup error: ${err.message}`);
  } finally {
    isExecutingSetup = false;
  }
}
