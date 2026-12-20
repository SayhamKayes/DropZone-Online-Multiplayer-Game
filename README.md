<p align="center">
  <img src="./assets/logo.svg" alt="DropZone - Online Multiplayer Battle Royale" width="460" />
</p>

<h1 align="center">DropZone - Online Multiplayer Battle Royale</h1>

<p align="center">
  <strong>Authoritative WebSocket Multiplayer &bull; Three.js 3D Island &bull; PUBG-Style Enterable Houses &amp; Loot &bull; CrazyGames SDK v3 Ready</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Three.js-0.165-000000?style=flat-square&logo=threedotjs" alt="Three.js" />
  <img src="https://img.shields.io/badge/TypeScript-5.5-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-20+-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/WebSockets-ws%208.18-0ea5e9?style=flat-square" alt="WebSockets" />
  <img src="https://img.shields.io/badge/CrazyGames-SDK%20v3-7c3aed?style=flat-square" alt="CrazyGames SDK v3" />
  <img src="https://img.shields.io/badge/Docker-Render%20Ready-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker Ready" />
</p>

---

## Table of Contents

1. [Overview](#1-overview)
2. [Tech Stack & Tools Used](#2-tech-stack--tools-used)
3. [System & Multiplayer Architecture Diagrams](#3-system--multiplayer-architecture-diagrams)
4. [Project Structure & File Guide](#4-project-structure--file-guide)
5. [Core Gameplay Features (A–Z)](#5-core-gameplay-features-az)
6. [Security & Anti-Cheat Architecture](#6-security--anti-cheat-architecture)
7. [Local Development & Run Commands](#7-local-development--run-commands)
8. [Deploying the Multiplayer Server on Render.com](#8-deploying-the-multiplayer-server-on-rendercom)
9. [Packaging & Uploading to CrazyGames](#9-packaging--uploading-to-crazygames)
10. [How to Push Future Updates](#10-how-to-push-future-updates)

---

## 1. Overview

**DropZone** is a fast-loading, 60 FPS browser-based **3D Battle Royale FPS** built for online multiplayer on **CrazyGames** and web portals. Up to **25 combatants** (real players + smart AI bots filling empty slots) skydive **unarmed** onto a deterministically generated 420m × 420m 3D island, enter 40+ buildings through interactive hinged doors, scavenge per-match randomized weapons and medical supplies, manage a PUBG-style **Extra Boost Bar**, and fight inside a shrinking 5-phase Blue Safe Zone until one champion remains.

---

## Screenshots & Gameplay Preview

> All high-resolution 16:9 CrazyGames screenshots & the H.264 MP4 gameplay trailer are generated locally inside [`preview/`](./preview/) (excluded from Git via `.gitignore` to keep the server repository lightweight; ready for direct CrazyGames Developer Portal upload).

- **Gameplay Trailer Video (1280×720 H.264 MP4):** [`preview/dropzone-trailer.mp4`](./preview/dropzone-trailer.mp4)

| Intro Screen (Live 3D Battle Showcase) | AAA Full-Screen Main Lobby |
| :---: | :---: |
| ![DropZone Intro Screen](./preview/01-intro-screen.png) | ![DropZone Main Lobby](./preview/02-main-lobby.png) |

| Camera, Graphics & Keymapping Settings | Full-Screen Pre-Match Loading |
| :---: | :---: |
| ![DropZone Settings](./preview/03-settings-camera.png) | ![DropZone Match Loading](./preview/04-match-loading.png) |

| Live 3D Airdrop & TPP Gameplay | PUBG Backpack, Swap-Drop & Auto-Loot Limits |
| :---: | :---: |
| ![DropZone Skydive & Combat](./preview/05-skydive-gameplay.png) | ![DropZone Backpack UI](./preview/06-backpack-loot-ui.png) |

---

## 2. Tech Stack & Tools Used

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **3D Engine** | **Three.js (`^0.165.0`)** | 3D island terrain, 40+ hollow enterable houses, hinged doors, authentic procedural 3D weapon & consumable models, soldier avatars, FPP/TPP camera, tracers |
| **Frontend Bundler** | **Vite (`^5.3.1`)** | Lightning-fast dev server & ultra-compact production bundle (`base: './'` for CrazyGames iframe sub-paths) |
| **Language** | **TypeScript (`^5.5.0`)** | End-to-end strict type safety across `shared/`, `server/`, and `client/` |
| **Audio Engine** | **Web Audio API (Procedural)** | Zero-MB synthesized gunshots (per weapon archetype), **3D Stereo-Panned Enemy Footsteps**, door latches, reloads, hitmarkers, victory chords |
| **Multiplayer Backend** | **Node.js + Express (`^4.19.2`) + `ws` (`^8.18.0`)** | 20 Hz authoritative simulation server, public matchmaking, private rooms, anti-cheat ballistics, rate limiting |
| **Portal Integration** | **CrazyGames HTML5 SDK v3** | Instant Multiplayer, Invite Links, `updateRoom`, User Profiles, `muteAudio` / `disableChat`, `gameplayStart/Stop`, `happytime`, Midgame & Rewarded Ads |
| **Packaging** | **Custom Node.js PKZIP (`scripts/package-crazygames.mjs`)** | Zero-dependency ZIP packager with built-in QA validation (`index.html` at root, relative paths, file count & size check) |
| **Container & Cloud** | **Docker (`node:20-alpine`) + Render Blueprint (`render.yaml`)** | Standalone server-only production container (`USER node`), works cleanly even when `client/` is kept private in `.gitignore` |

---

## 3. System & Multiplayer Architecture Diagrams

### 3.1 High-Level Deployment & Runtime Architecture

```mermaid
flowchart TD
    subgraph Browser["Player Browser (CrazyGames Iframe / Localhost)"]
        UI["HUD, Intro, Lobby Hub, Settings, Bag & Loading UI"]
        GameCtrl["DropzoneGame Controller\n(60-144 FPS Client Prediction + Auto-Loot/Door)"]
        ThreeJS["WorldRenderer (Three.js)\n(3D Island, Enterable Houses, Guns, FPP/TPP)"]
        WebAudio["Procedural Web Audio\n(Stereo 3D Footsteps & Gunshots)"]
        CGSDK["CrazyGames SDK v3 Bridge\n(InviteLink, InstantMP, Ads, Settings)"]
        OfflineSim["OfflineBattleRoyaleSim\n(Automatic Fallback if Server Offline)"]

        UI <--> GameCtrl
        GameCtrl --> ThreeJS
        GameCtrl --> WebAudio
        GameCtrl <--> CGSDK
        GameCtrl -. "Offline / Fallback" .-> OfflineSim
    end

    subgraph Shared["Shared Deterministic Core (shared/src/index.ts)"]
        Math["Terrain Heightmap, Solid Wall/Roof/Tree Colliders,\nraycastWorld(), hasLineOfSight(), Weapons & Protocol"]
    end

    subgraph Cloud["Authoritative Multiplayer Server (Render.com / Docker)"]
        HTTP["Express HTTP API\n(/health, /api/rooms, CORS, Security Headers)"]
        WSS["Hardened WebSocket Gateway\n(Origin Allowlist, IP Cap, Rate Limiter, 8KB MaxPayload)"]
        RoomMgr["GameRoom 20Hz Loop\n(Physics, Ballistics, Doors, Loot, Zone, Match Phases)"]
        BotAI["Smart BotController AI\n(Doorway Waypoints, Anti-Stuck, Strict LOS Combat)"]

        HTTP --> WSS
        WSS --> RoomMgr
        RoomMgr <--> BotAI
    end

    GameCtrl <== "WSS (20Hz Inputs & Snapshots)" ==> WSS
    GameCtrl -- "HTTPS GET /health, /api/rooms" --> HTTP
    Shared -. "Compiled into Client & Server" .-> GameCtrl
    Shared -. "Compiled into Client & Server" .-> RoomMgr
```

### 3.2 Match Lifecycle & 20Hz Authoritative Network Flow

```mermaid
sequenceDiagram
    participant P as Player Client (60 FPS)
    participant CG as CrazyGames SDK v3
    participant S as Authoritative Server (20 Hz)
    participant B as AI Bots (up to 24)

    P->>CG: SDK.init() + getUser() + check isInstantMultiplayer / inviteParams
    P->>S: WSS Connect (Origin & IP Limit Verified)
    P->>S: { type: "join", username, roomId?, createPrivate? }
    S-->>P: { type: "init", island, randomizedLoot, doorStates, snapshot }
    P->>CG: updateRoom({ roomId, isJoinable: true }) + gameplayStart()

    loop Every 50ms (20 Hz Authoritative Tick)
        P->>S: { type: "input", forward, right, yaw, pitch, fire, reload, interact... }
        B->>S: computeInput() (Doorway Waypoints + hasLineOfSight)
        S->>S: Simulate Physics, Collisions, raycastWorld() Ballistics, Zone & Boost Regen
        S-->>P: { type: "snapshot", players, zone, plane } + shots / kills / loot_update / door_update
        P->>P: 60 FPS Client Prediction + Gentle X/Z Reconciliation + Stereo Footsteps
    end

    Note over P,S: Last Survivor Standing -> Victory Royale
    S-->>P: snapshot (phase: "ending", winnerName)
    P->>CG: happytime() + gameplayStop()
    P->>CG: requestAd("midgame") on Play Again
    P->>S: { type: "play_again" } (Persistent Room Rematch!)
```

---

## 4. Project Structure & File Guide

```text
DropZone/
├── assets/                          # Public repo brand assets (for README & portal)
│   ├── favicon.svg                  # Vector DropZone shield/reticle icon
│   ├── icon.png                     # High-resolution 1:1 tactical game emblem
│   └── logo.svg                     # Full horizontal DROPZONE wordmark
├── shared/
│   ├── package.json
│   └── src/
│       └── index.ts                 # Shared terrain math, wall/roof/tree colliders, raycastWorld(),
│                                    #   hasLineOfSight(), doorway waypoints, weapons, consumables, protocol
├── server/
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example                 # Template for Render secret environment variables
│   └── src/
│       ├── index.ts                 # Hardened Express + WebSocket server, rate limiter, origin allowlist,
│       │                            #   IP cap, heartbeat keepalive, graceful shutdown, /health, /api/rooms
│       ├── room.ts                  # Authoritative 20Hz Battle Royale simulation, swap-drop guns,
│       │                            #   bag drop/pickup, doors, zone phases, boost regen
│       └── bot.ts                   # Smart PUBG Bot AI (doorway entry/exit, anti-stuck detour, LOS combat)
├── client/                          # (Kept private in .gitignore for server-only GitHub repos)
│   ├── index.html                   # App shell, favicons, manifest, CrazyGames SDK v3, UI overlays
│   ├── vite.config.mjs              # Vite build config with `base: './'` for CrazyGames relative paths
│   ├── .env.example                 # Template for `VITE_WS_URL=wss://...`
│   ├── public/                      # Static copied assets (favicon.svg, icon.png, logo.svg, site.webmanifest)
│   └── src/
│       ├── main.ts                  # Entry point & CrazyGames SDK bootstrap
│       ├── game.ts                  # Game controller, 60 FPS prediction, Bag UI, Settings, Keymapping,
│       │                            #   Matchmaking/Rooms browser, Loading Screen, Footstep Radar
│       ├── world.ts                 # Three.js 3D island, non-Z-fighting houses, hinged doors,
│       │                            #   FPP/TPP camera + avatar, live 3D Lobby firefight showcase
│       ├── models.ts                # Authentic procedural 3D models for all 6 guns & PUBG meds/gear
│       ├── audio.ts                 # Procedural Web Audio synthesizer + 3D Stereo Enemy Footsteps
│       ├── settings.ts              # Persistent user settings & 23 custom keybindings (`localStorage`)
│       ├── crazygames.ts            # Complete CrazyGames HTML5 SDK v3 multiplayer & ad wrapper
│       ├── offlineSim.ts            # Local 25-combatant fallback simulator matching server protocol
│       └── styles.css               # Responsive tactical dark UI styling
├── scripts/
│   └── package-crazygames.mjs       # Builds client, validates QA rules & creates crazygames-upload.zip
├── Dockerfile                       # Hardened server+shared production container (non-root `USER node`)
├── render.yaml                      # 1-click Render.com Blueprint deployment spec
├── .gitignore                       # Protects `client/`, `.env*`, keys, credentials & build outputs
├── package.json                     # Workspace scripts (`build`, `start:server`, `package:crazygames`)
└── README.md                        # Complete documentation & CrazyGames/Render guide
```

---

## 5. Core Gameplay Features (A–Z)

- **Unarmed Battle Royale Drop:** Every human and bot spawns empty-handed (Fists) with zero weapons, armor, or meds - everyone must enter houses and loot after landing.
- **40+ Enterable Houses & Hinged Doors:** Every house, warehouse, tower, and bunker has 4 hollow walls, flat terrain-cleared interior floor (zero Z-fighting), roof, doorstep, and an animated swinging door.
- **Per-Match Randomized Loot:** Fresh random seed spawns 160+ interior & exterior items every match so weapon locations change every round.
- **6 Distinct 3D Weapons (Ground Loot & Held Viewmodels):**
  - `P9-Tactical` (Sidearm Pistol), `MP-Phantom` (Suppressed SMG), `M4-Tactical` (M416 AR), `AK-Vanguard` (Wooden-stock AKM), `SG-Breacher` (Pump Shotgun), `AWM-Striker` (Olive 8× Scoped Sniper with Bipod).
- **PUBG Healing & Extra Boost Bar System:**
  - `[4]` **Med Kit** (Olive military briefcase w/ red cross) → **100% Full Health** recovery.
  - `[5]` **First Aid Kit** (White medical pouch w/ red cross) → **+60% Health** recovery.
  - `[6]` **Painkiller** (Orange/amber pill bottle w/ white cap) → **+60 Extra Boost Bar**.
  - `[7]` **Energy Drink** (Metallic blue/silver tall can) → **+40 Extra Boost Bar**.
  - **Boost Benefits:** Passive continuous HP regeneration while `Boost > 0`, plus **Max HP Regen + 14% Movement Speed Boost + tighter weapon stability** when `Boost ≥ 60`.
- **Weapon Swap-Drop & Full Backpack (`TAB` / `B`):** Picking up a gun when slots are full drops the replaced weapon (with remaining ammo) on the ground. Open the Bag anytime to drop or use any gun, vest, med, boost, or ammo, or pick up nearby ground items directly.
- **Auto-Open Doors (`O`) & Smart Auto-Pickup (`L`):** Toggle Auto-Open Doors ON/OFF, toggle Auto-Pickup between `BASIC` (auto-picks only 1st gun + vest, rest manual) and `ON` (auto-picks up to your custom Bag Limits!).
- **PUBG 3D Enemy Footsteps:** Real left/right stereo-panned boot footsteps + pulsing directional `👣` indicators around the crosshair & minimap.
- **Realistic Ballistics & Smart Bots:** Bullets stop accurately on walls, house roofs, floors, closed doors, crates, rocks, tree trunks, and terrain hills (`raycastWorld`). Bots navigate cleanly through doorways with anti-stuck corner detours and strict `hasLineOfSight` checks.
- **AAA UI & Full Customization:** Animated Intro screen with live 3D battle showcase, open full-screen Lobby (Left Controls Guide, Top-Right Settings, Bottom-Left Matchmaking, Bottom-Right Rooms), Full-Screen Loading screen, **FPP & TPP Camera**, FOV, Sensitivity, Graphics Quality, and **23 Rebindable Keybinds**.

---

## 6. Security & Anti-Cheat Architecture

1. **Server-Authoritative Physics & Combat:** Movement speed, collisions, fire rate, ammo, reload timing, loot/door interaction range, healing timers, and hitscan raycasts are validated exclusively on the server - browser DevTools cannot cheat speed, ammo, or wall-shots.
2. **Origin Allowlist (`ALLOWED_ORIGINS`):** Rejects unauthorized third-party websites at WebSocket upgrade with `403 Forbidden`.
3. **Anti-DoS Protection:** Per-IP connection cap (`MAX_CONNECTIONS_PER_IP`), per-socket rate limiter (`65 msgs/sec`), `8 KB` max WebSocket payload (`maxPayload`), and max room cap (`MAX_ROOMS`).
4. **Input Sanitization & Hardened Headers:** All numeric packets are finite-checked and clamped; chat/usernames strip control characters; `X-Powered-By` disabled; `X-Content-Type-Options: nosniff`.
5. **Secrets & Repo Hygiene:** `.gitignore` blocks `client/`, all `.env*` files, private keys, and credentials. **Never put secret API keys or database URLs in `client/`** - store them exclusively in Render Dashboard → Environment Variables.

---

## 7. Local Development & Run Commands

Run from `F:\Games_Creation\DropZone`:

```powershell
# 1. Install dependencies (first time only)
npm install

# 2. Build server + client
npm run build

# 3. Start unified server (serves both client & live WebSocket on http://localhost:8080)
npm run start:server
```

Open **`http://localhost:8080`** in your browser! *(Open 2 tabs and use **Create Private Room** → **Invite** to test live multiplayer locally.)*

For hot-reload client development:
```powershell
# Terminal 1
npm run start:server

# Terminal 2 (client on http://localhost:5173)
npm run dev:client
```

---

## 8. Deploying the Multiplayer Server on Render.com

CrazyGames hosts only static client files (`.zip`). Deploy the WebSocket server to Render so players worldwide can join the same live matches:

1. Push your repository to a **Private GitHub Repository** (`.gitignore` automatically hides `client/` and all `.env*` files; `Dockerfile` builds cleanly from `server/` + `shared/` only).
2. Log in to [render.com](https://render.com) → **New +** → **Blueprint** → select your repository (auto-detects `render.yaml` & `Dockerfile`).
3. Wait ~2–3 minutes and verify `https://<your-service>.onrender.com/health` returns `{"status":"ok", ...}`.
4. *(Recommended when live)* In Render Dashboard → **Environment**, add:
   ```env
   ALLOWED_ORIGINS=crazygames.com,crazygames.io,localhost
   ```
5. Your production WebSocket URL is: `wss://<your-service>.onrender.com`.

*(Free tier is great for testing & CrazyGames QA; upgrade to Starter \$7/mo once published for 24/7 zero-sleep uptime.)*

---

## 9. Packaging & Uploading to CrazyGames

1. Create `client/.env.production` (see `client/.env.example`):
   ```env
   VITE_WS_URL=wss://<your-service>.onrender.com
   ```
2. Build & verify the CrazyGames submission bundle:
   ```powershell
   npm run package:crazygames
   ```
   This generates **`crazygames-upload.zip`** with `index.html` at the ZIP root, 100% relative `./` asset paths, official CrazyGames SDK v3 tag, favicon/icons, and tiny bundle size (< 1 MB).
3. Go to [developer.crazygames.com](https://developer.crazygames.com) → Create Game → enable **Multiplayer** → upload **`crazygames-upload.zip`** → add cover art (16:9, 2:3, 1:1) & screenshots → test in **CrazyGames QA Tool** → **Submit for Review**!

---

## 10. How to Push Future Updates

- **Client-only changes (UI, 3D models, audio, controls):** Test locally (`npm run build && npm run start:server`), run `npm run package:crazygames`, and upload the new `crazygames-upload.zip` under **Builds → Upload New Version** in CrazyGames Developer Portal.
- **Server-only changes (Bot AI, weapon balance, zone speed, security):** Push to GitHub (`git push`) - Render automatically rebuilds and deploys the live server with zero ZIP re-upload needed.
- **Full-stack / protocol changes (`shared/` + `server/` + `client/`):** Push the server update to GitHub first so Render deploys, then run `npm run package:crazygames` and upload the updated `crazygames-upload.zip` to CrazyGames.

