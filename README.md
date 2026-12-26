# Minecraft AI Builder Bot

An autonomous Minecraft builder bot powered by **Mineflayer** and **Google Gemini (`gemini-3.5-flash-lite`)**. Type a text prompt or reference an image in Minecraft chat, and the bot will generate a 3D block blueprint and build it block-by-block near you.

## Prerequisites

- **Node.js** v18+ (tested with v24)
- A **Minecraft Java Edition 1.20.4** server (with cheats/OP enabled for the bot so `/give`, `/tp`, and `/setblock` work)
- A **Google Gemini API Key**

## Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your `GEMINI_API_KEY` and server details:
   ```env
   GEMINI_API_KEY=your_api_key_here
   MC_HOST=localhost
   MC_PORT=25565
   MC_USERNAME=AI_Builder
   MC_VERSION=1.20.4
   BUILD_DELAY_MS=250
   OWNER_USERNAME=YourMinecraftUsername
   ```

3. **Grant the bot OP permissions** on your Minecraft server (in server console):
   ```text
   op AI_Builder
   ```

4. **Start the bot:**
   ```bash
   npm start
   ```

## Chat Commands

- `!build <description>` — Ask Gemini to design and build a 3D structure (40–200 blocks) near your position.
- `!buildimg <filename.png> [optional instructions]` — Reads an image from `./images/<filename.png>` and builds it in Minecraft.
- `!follow` — Bot continuously follows you until `!stop`.
- `!guard` — Bot stays near you and attacks hostile mobs (zombies, skeletons, spiders, creepers, etc.) within 10 blocks using the best sword in its inventory.
- `!collect <block_name> <count>` — Finds, mines/gathers the requested block (e.g., `!collect oak_log 10`), and brings it back to you.
- `!setup <task>` — *(Owner only)* Translates a natural-language server admin request into Minecraft/Paper/WorldGuard/LuckPerms/EssentialsX commands and executes them safely with a 600ms delay.
- `!addcrateitem <crateId> <rewardId> [itemName]` — *(Owner only)* Navigates the ExcellentCrates v7 `/crates editor` GUI to add the item in hotbar slot 1 (slot 36, or given via `/give`) to the specified crate reward.
- `!server <name>` — *(Owner only)* Switches the bot to another Velocity backend server via `/server <name>`.
- `!stop` — Immediately stops any ongoing build, companion, or setup task.
- `!help` — Displays available commands in chat.

### Natural Language AI Chat

Mention the bot's username in normal chat (e.g., `AI_Builder mere peeche aao`, `AI_Builder mujhe bachao`, `AI_Builder build a cozy cabin`) and Gemini (`gemini-3.5-flash-lite`) will classify your intent (`BUILD`, `FOLLOW`, `GUARD`, `COLLECT`, `STOP`, or `CHAT`), reply naturally, and execute the action.
