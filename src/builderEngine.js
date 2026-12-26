import pkg from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import { config } from './config.js';

const { goals } = pkg;
const { GoalNear } = goals;

const NON_SOLID_BLOCKS = new Set(['air', 'cave_air', 'void_air', 'water', 'lava']);

// Exact 6-direction priority order: Bottom, North, South, East, West, Top
const PLACEMENT_DIRECTIONS = [
  { offset: new Vec3(0, -1, 0), face: new Vec3(0, 1, 0) }, // Bottom
  { offset: new Vec3(0, 0, -1), face: new Vec3(0, 0, 1) }, // North
  { offset: new Vec3(0, 0, 1), face: new Vec3(0, 0, -1) }, // South
  { offset: new Vec3(1, 0, 0), face: new Vec3(-1, 0, 0) }, // East
  { offset: new Vec3(-1, 0, 0), face: new Vec3(1, 0, 0) }, // West
  { offset: new Vec3(0, 1, 0), face: new Vec3(0, -1, 0) }, // Top
];

let isBuilding = false;
let buildProgress = {
  active: false,
  placed: 0,
  total: 0,
  currentBlock: '',
  lastCoords: null,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isCurrentlyBuilding() {
  return isBuilding;
}

export function getBuildProgress() {
  return { ...buildProgress };
}

export function stopBuild(bot) {
  if (!isBuilding) {
    return false;
  }
  isBuilding = false;
  try {
    bot.pathfinder.setGoal(null);
  } catch {
    // Ignore pathfinder cleanup errors
  }
  return true;
}

async function moveToBlock(bot, targetPos) {
  const goal = new GoalNear(targetPos.x, targetPos.y, targetPos.z, 3);

  let timeoutId;
  try {
    await Promise.race([
      bot.pathfinder.goto(goal),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Pathfinding timed out')), 5000);
      }),
    ]);
    clearTimeout(timeoutId);
  } catch {
    clearTimeout(timeoutId);
    try {
      bot.pathfinder.setGoal(null);
    } catch {
      // Ignore cleanup errors
    }
    // Fallback teleport near target so build never freezes
    bot.chat(`/tp ${bot.username} ${targetPos.x} ${targetPos.y + 1} ${targetPos.z}`);
    await sleep(200);
  }
}

async function giveAndEquipBlock(bot, blockName) {
  bot.chat(`/give ${bot.username} ${blockName} 1`);
  await sleep(200);

  const item = bot.inventory.items().find((i) => i.name === blockName);
  if (!item) {
    return false;
  }

  await bot.equip(item, 'hand');
  return true;
}

function findReferenceBlock(bot, targetPos) {
  for (const dir of PLACEMENT_DIRECTIONS) {
    const neighborPos = targetPos.plus(dir.offset);
    const neighborBlock = bot.blockAt(neighborPos);

    if (neighborBlock && !NON_SOLID_BLOCKS.has(neighborBlock.name)) {
      return { referenceBlock: neighborBlock, faceVector: dir.face };
    }
  }
  return null;
}

/**
 * Builds a sorted blueprint 4 blocks away from the player's floored position.
 * @param {import('mineflayer').Bot} bot
 * @param {Array<{x: number, y: number, z: number, block: string}>} blueprint
 * @param {import('vec3').Vec3} playerPos
 */
export async function buildBlueprint(bot, blueprint, playerPos) {
  if (isBuilding) {
    throw new Error('A build is already in progress.');
  }

  if (!Array.isArray(blueprint) || blueprint.length === 0) {
    throw new Error('Blueprint is empty.');
  }

  isBuilding = true;
  const origin = playerPos.floored().offset(4, 0, 4);
  const total = blueprint.length;
  let placedCount = 0;
  buildProgress = {
    active: true,
    placed: 0,
    total,
    currentBlock: '',
    lastCoords: null,
  };

  try {
    for (let i = 0; i < total; i++) {
      if (!isBuilding) {
        bot.chat('Build stopped!');
        console.log('Build aborted by user.');
        return;
      }

      const { x, y, z, block: blockName } = blueprint[i];
      const targetPos = origin.offset(x, y, z);

      try {
        await moveToBlock(bot, targetPos);

        if (!isBuilding) {
          bot.chat('Build stopped!');
          console.log('Build aborted by user.');
          return;
        }

        const equipped = await giveAndEquipBlock(bot, blockName);
        if (!equipped) {
          console.warn(
            `[${i + 1}/${total}] Warning: Block "${blockName}" not found in inventory. Skipping.`
          );
          continue;
        }

        const ref = findReferenceBlock(bot, targetPos);

        if (ref) {
          try {
            await bot.placeBlock(ref.referenceBlock, ref.faceVector);
          } catch (placeErr) {
            console.warn(
              `[${i + 1}/${total}] placeBlock failed (${placeErr.message}), using /setblock fallback.`
            );
            bot.chat(`/setblock ${targetPos.x} ${targetPos.y} ${targetPos.z} ${blockName}`);
          }
        } else {
          // Smart fallback for overhangs or floating blocks
          bot.chat(`/setblock ${targetPos.x} ${targetPos.y} ${targetPos.z} ${blockName}`);
        }

        placedCount++;
        buildProgress = {
          active: true,
          placed: placedCount,
          total,
          currentBlock: blockName,
          lastCoords: { x: targetPos.x, y: targetPos.y, z: targetPos.z },
        };
        console.log(
          `[${i + 1}/${total}] Placed ${blockName} at ${targetPos.x}, ${targetPos.y}, ${targetPos.z}`
        );
      } catch (blockErr) {
        console.warn(
          `[${i + 1}/${total}] Error placing ${blockName} at ${targetPos.x}, ${targetPos.y}, ${targetPos.z}: ${blockErr.message}`
        );
      }

      if (config.buildDelayMs > 0) {
        await sleep(config.buildDelayMs);
      }
    }

    if (isBuilding) {
      bot.chat(`Build complete! Placed ${placedCount}/${total} blocks.`);
      console.log(`Build complete! Placed ${placedCount}/${total} blocks.`);
    }
  } finally {
    isBuilding = false;
    buildProgress.active = false;
  }
}
