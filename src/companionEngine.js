import pathfinderPkg from 'mineflayer-pathfinder';

const { goals } = pathfinderPkg;
const { GoalFollow, GoalNear } = goals;

const HOSTILE_MOBS = new Set([
  'zombie',
  'skeleton',
  'spider',
  'creeper',
  'husk',
  'drowned',
  'stray',
  'cave_spider',
  'witch',
  'pillager',
  'vindicator',
]);

const SWORD_PRIORITY = [
  'netherite_sword',
  'diamond_sword',
  'iron_sword',
  'stone_sword',
  'wooden_sword',
  'golden_sword',
];

let currentMode = null; // 'follow' | 'guard' | 'collect' | null
let guardInterval = null;
let isCollecting = false;

export function getCompanionMode() {
  return currentMode;
}

export function stopCompanion(bot) {
  const wasActive = currentMode !== null || isCollecting;

  if (guardInterval) {
    clearInterval(guardInterval);
    guardInterval = null;
  }

  currentMode = null;
  isCollecting = false;

  try {
    bot.pvp?.stop();
  } catch {
    // Ignore pvp stop errors
  }

  try {
    bot.collectBlock?.cancelTask?.();
  } catch {
    // Ignore collectblock cancel errors
  }

  try {
    bot.pathfinder?.setGoal(null);
  } catch {
    // Ignore pathfinder cleanup errors
  }

  return wasActive;
}

async function equipBestSword(bot) {
  const items = bot.inventory.items();
  for (const swordName of SWORD_PRIORITY) {
    const sword = items.find((item) => item.name === swordName);
    if (sword) {
      if (bot.heldItem?.type !== sword.type) {
        await bot.equip(sword, 'hand');
      }
      return true;
    }
  }
  return false;
}

function findNearestHostile(bot, referencePos, maxDistance = 10) {
  let nearest = null;
  let nearestDist = maxDistance;

  for (const entity of Object.values(bot.entities)) {
    if (!entity || !entity.position) continue;
    const mobName = (entity.name || '').toLowerCase();
    if (!HOSTILE_MOBS.has(mobName)) continue;

    const dist = entity.position.distanceTo(referencePos);
    if (dist <= nearestDist) {
      nearestDist = dist;
      nearest = entity;
    }
  }

  return nearest;
}

/**
 * Continuously follows the specified player until !stop is called.
 */
export function startFollow(bot, username) {
  stopCompanion(bot);

  const target = bot.players[username]?.entity;
  if (!target) {
    bot.chat(`Cannot see "${username}" nearby to follow.`);
    return false;
  }

  currentMode = 'follow';
  bot.pathfinder.setGoal(new GoalFollow(target, 2), true);
  console.log(`Companion mode: following ${username}`);
  return true;
}

/**
 * Stays near the player and attacks hostile mobs within 10 blocks.
 */
export function startGuard(bot, username) {
  stopCompanion(bot);

  const target = bot.players[username]?.entity;
  if (!target) {
    bot.chat(`Cannot see "${username}" nearby to guard.`);
    return false;
  }

  currentMode = 'guard';
  console.log(`Companion mode: guarding ${username}`);

  guardInterval = setInterval(async () => {
    if (currentMode !== 'guard') return;

    try {
      const ownerEntity = bot.players[username]?.entity;
      const anchorPos = ownerEntity?.position || bot.entity.position;
      const hostile = findNearestHostile(bot, anchorPos, 10);

      if (hostile) {
        await equipBestSword(bot);
        if (bot.pvp.target !== hostile) {
          bot.pvp.attack(hostile);
        }
        return;
      }

      if (bot.pvp.target) {
        bot.pvp.stop();
      }

      if (ownerEntity && bot.entity.position.distanceTo(ownerEntity.position) > 4) {
        bot.pathfinder.setGoal(new GoalFollow(ownerEntity, 2), true);
      }
    } catch (err) {
      console.warn('Guard tick error:', err.message);
    }
  }, 1000);

  return true;
}

/**
 * Finds, mines/gathers, and returns the requested resource to the player.
 */
export async function collectResource(bot, username, rawBlockName, count = 10) {
  stopCompanion(bot);

  const blockName = String(rawBlockName || '')
    .trim()
    .toLowerCase()
    .replace(/^minecraft:/, '');
  const requestedCount = Math.max(1, Math.min(64, Math.round(Number(count) || 10)));

  const blockType = bot.registry.blocksByName[blockName];
  if (!blockType) {
    bot.chat(`Unknown block "${blockName}".`);
    return;
  }

  currentMode = 'collect';
  isCollecting = true;

  try {
    const positions = bot.findBlocks({
      matching: blockType.id,
      maxDistance: 64,
      count: requestedCount,
    });

    if (!positions.length) {
      bot.chat(`No ${blockName} found within 64 blocks.`);
      return;
    }

    const targets = positions.map((pos) => bot.blockAt(pos)).filter(Boolean);
    bot.chat(`Collecting ${targets.length}x ${blockName}...`);
    console.log(`Collecting ${targets.length}x ${blockName} for ${username}`);

    await bot.collectBlock.collect(targets);

    if (!isCollecting) {
      return;
    }

    // Return to player and drop gathered items
    const playerEntity = bot.players[username]?.entity;
    if (playerEntity) {
      const pos = playerEntity.position;
      try {
        await Promise.race([
          bot.pathfinder.goto(new GoalNear(pos.x, pos.y, pos.z, 2)),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Return pathfinding timed out')), 10000)
          ),
        ]);
      } catch {
        bot.pathfinder.setGoal(null);
      }

      const matchingItems = bot.inventory
        .items()
        .filter((item) => item.name === blockName);

      let remainingToDrop = requestedCount;
      for (const item of matchingItems) {
        if (remainingToDrop <= 0) break;
        const dropAmount = Math.min(item.count, remainingToDrop);
        await bot.toss(item.type, null, dropAmount);
        remainingToDrop -= dropAmount;
      }
    }

    bot.chat(`Finished collecting ${blockName}!`);
  } catch (err) {
    if (isCollecting) {
      console.error(`Collect error (${blockName}):`, err.message);
      bot.chat(`Could not finish collecting ${blockName}: ${err.message}`);
    }
  } finally {
    if (currentMode === 'collect') {
      currentMode = null;
    }
    isCollecting = false;
  }
}
