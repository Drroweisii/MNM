import { Camera } from "./engine/Camera";
import { InputManager } from "./engine/InputManager";
import { AudioEngine } from "./engine/AudioEngine";
import { TILE_SIZE, GRAVITY, CAMERA_LERP } from "./constants";
import { getLevelConfig, LevelConfig, EnemySpawn, CollectibleSpawn } from "./levels/LevelLoader";
import { ParticleSystem } from "./engine/ParticleSystem";
import { Ball } from "./entities/Ball";
import { Player } from "./entities/Player";

// ─── HUD data exposed to React ────────────────────────────────────────────────
export interface HudData {

  lives: number;
  health: number;
  maxHealth: number;
  stars: number;
  totalStars: number;
  coins: number;
  score: number;
  levelName: string;
}

export type GameScreen = "start" | "level-select" | "playing" | "paused" | "game-over" | "victory";

// ─── Main Game Class ──────────────────────────────────────────────────────────
export class Game {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  camera: Camera;
  input: InputManager;
  audio: AudioEngine;

  // Screen state
  screen: GameScreen = "start";
  onScreenChange: (s: GameScreen) => void = () => {};
  onHudUpdate: (h: HudData) => void = () => {};

  // Game data
  currentLevel = 1;
  levelConfig!: LevelConfig;
  tileMap: number[][] = [];
  mapCols = 0;
  mapRows = 0;

  // Player
  player: Player = new Player(100, 100);

  // Ball
  ball: Ball = new Ball(0, 0, 0, 0);

  // HUD state
  lives = 3;
  health = 3;
  maxHealth = 3;
  coins = 0;
  stars = 0;
  score = 0;
  levelTimeMs = 0;

  // Entities
  enemies: Array<{
    type: string; x: number; y: number; w: number; h: number;
    vx: number; vy: number; hp: number; maxHp: number;
    stunFrames: number; active: boolean; dir: number; timer: number;
    grounded: boolean; phase: number;
  }> = [];

  collectibles: Array<{
    type: string; x: number; y: number; active: boolean; bob: number; bobT: number;
  }> = [];

  particleSystem: ParticleSystem = new ParticleSystem();

  // Flags
  private lastKickPressed = false;
  private lastPausePressed = false;
  private hudDirty = true;
  private levelCompleteCooldown = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    this.ctx = ctx;
    this.camera = new Camera(canvas.width, canvas.height);
    this.input = new InputManager();
    this.audio = new AudioEngine();
  }

  resize(w: number, h: number) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.camera.resize(w, h);
  }

  destroy() {
    this.input.destroy();
  }

  // ─── Level Loading ─────────────────────────────────────────────────────────
  loadLevel(n: number) {
    this.currentLevel = n;
    this.levelConfig = getLevelConfig(n);
    this.tileMap = this.levelConfig.tileMap;
    this.mapRows = this.tileMap.length;
    this.mapCols = this.tileMap[0]?.length ?? 0;

    const worldW = this.mapCols * TILE_SIZE;
    const worldH = this.mapRows * TILE_SIZE;
    this.camera.setBounds(0, worldW, 0, worldH);

    // Reset player
    this.player = new Player(this.levelConfig.playerStart.x, this.levelConfig.playerStart.y);

    // Reset ball
    this.ball.active = false;

    // Reset HUD
    this.health = this.maxHealth;
    this.stars = 0;
    this.coins = 0;
    this.score = 0;
    this.levelTimeMs = 0;
    this.levelCompleteCooldown = 0;
    this.particleSystem.particles = [];

    // Center camera on player
    this.camera.x = this.player.x - this.canvas.width / 2;
    this.camera.y = this.player.y - this.canvas.height / 2;
    this.camera.x = Math.max(0, Math.min(this.camera.x, worldW - this.canvas.width));
    this.camera.y = Math.max(0, Math.min(this.camera.y, worldH - this.canvas.height));

    // Spawn enemies
    this.enemies = this.levelConfig.enemies.map((e: EnemySpawn) => ({
      type: e.type,
      x: e.x, y: e.y,
      w: e.type === "bot" ? 30 : e.type === "drone" ? 36 : e.type === "robot" ? 34 : 32,
      h: e.type === "bot" ? 44 : e.type === "drone" ? 20 : e.type === "robot" ? 48 : 32,
      vx: e.type === "drone" ? 0 : (e.dir ?? 1) * (e.type === "robot" ? 60 : e.type === "bot" ? 70 : 100),
      vy: 0,
      hp: e.type === "robot" ? 2 : 1,
      maxHp: e.type === "robot" ? 2 : 1,
      stunFrames: 0, active: true, dir: e.dir ?? 1, timer: 0, grounded: false,
      phase: 0,
    }));

    // Spawn collectibles
    this.collectibles = this.levelConfig.collectibles.map((c: CollectibleSpawn) => ({
      type: c.type,
      x: c.x, y: c.y,
      active: true,
      bob: 0,
      bobT: Math.random() * 10,
    }));

    this.hudDirty = true;
  }

  // ─── Tile Helpers ─────────────────────────────────────────────────────────
  getTile(col: number, row: number): number {
    if (col < 0 || col >= this.mapCols) return 1; // solid walls on sides
    if (row < 0) return 0;                        // open sky above world
    if (row >= this.mapRows) return 1;            // solid floor below world
    return this.tileMap[row][col];
  }

  isSolid(tile: number): boolean {
    return tile === 1 || tile === 3;
  }

  isPlatform(tile: number): boolean {
    return tile === 2;
  }

  // ─── AABB Tile Collision ───────────────────────────────────────────────────
  resolveAABB(
    x: number, y: number, w: number, h: number,
    vx: number, vy: number, dt: number,
    onlyDown = false // platforms: only collide from above
  ): { x: number; y: number; vx: number; vy: number; grounded: boolean; hitCeiling: boolean } {
    const T = TILE_SIZE;
    let grounded = false;
    let hitCeiling = false;

    // Move X first
    x += vx * dt;

    if (!onlyDown) {
      if (vx > 0) {
        const right = x + w;
        const tx = Math.floor(right / T);
        const r0 = Math.floor((y + 2) / T);
        const r1 = Math.floor((y + h - 2) / T);
        for (let r = r0; r <= r1; r++) {
          if (this.isSolid(this.getTile(tx, r))) {
            x = tx * T - w;
            vx = 0;
            break;
          }
        }
      } else if (vx < 0) {
        const tx = Math.floor(x / T);
        const r0 = Math.floor((y + 2) / T);
        const r1 = Math.floor((y + h - 2) / T);
        for (let r = r0; r <= r1; r++) {
          if (this.isSolid(this.getTile(tx, r))) {
            x = (tx + 1) * T;
            vx = 0;
            break;
          }
        }
      }
    }

    // Move Y
    y += vy * dt;

    if (vy >= 0) {
      // Moving down — check solid AND one-way platforms
      const bottom = y + h;
      const ty = Math.floor(bottom / T);
      // platform surface is at ty * T; player was above it if prevBottom <= ty * T + 1
      const prevBottom = bottom - vy * dt;
      const c0 = Math.floor((x + 2) / T);
      const c1 = Math.floor((x + w - 2) / T);
      for (let c = c0; c <= c1; c++) {
        const tile = this.getTile(c, ty);
        const platformTop = ty * T;
        if (this.isSolid(tile) || (this.isPlatform(tile) && prevBottom <= platformTop + 2)) {
          y = platformTop - h;
          vy = 0;
          grounded = true;
          break;
        }
      }
    } else {
      // Moving up — only solid blocks (never jump through one-way platforms)
      if (!onlyDown) {
        const ty = Math.floor(y / T);
        const c0 = Math.floor((x + 2) / T);
        const c1 = Math.floor((x + w - 2) / T);
        for (let c = c0; c <= c1; c++) {
          if (this.isSolid(this.getTile(c, ty))) {
            y = (ty + 1) * T;
            vy = 0;
            hitCeiling = true;
            break;
          }
        }
      }
    }

    // Kill zone — fell off world
    if (y > this.mapRows * T + 200) {
      y = this.levelConfig.playerStart.y;
      x = this.levelConfig.playerStart.x;
      vy = 0; vx = 0;
      if (this === this) { // player only check done outside
        this.takeDamage(1);
      }
    }

    return { x, y, vx, vy, grounded, hitCeiling };
  }

  // ─── Damage ────────────────────────────────────────────────────────────────
  takeDamage(amt: number) {
    if (this.player.invincibleFrames > 0) return;
    this.health -= amt;
    this.player.invincibleFrames = 90;
    this.audio.playSound("hurt");
    this.spawnParticles(this.player.x + this.player.width / 2, this.player.y + this.player.height / 2, "#ef4444", 8);
    if (this.health <= 0) {
      this.lives--;
      if (this.lives <= 0) {
        this.setScreen("game-over");
      } else {
        this.health = this.maxHealth;
        this.player = new Player(this.levelConfig.playerStart.x, this.levelConfig.playerStart.y);
                this.player.invincibleFrames = 120;
      }
    }
    this.hudDirty = true;
  }

  // ─── Particles ─────────────────────────────────────────────────────────────
  spawnParticles(x: number, y: number, color: string, count: number, opts?: { gravity?: boolean; speed?: number }) {
    this.particleSystem.spawn(x, y, color, count, opts);
  }

  // ─── Screen Transition ─────────────────────────────────────────────────────
  setScreen(s: GameScreen) {
    this.screen = s;
    this.onScreenChange(s);
  }

  // ─── Main Update ──────────────────────────────────────────────────────────
  update(dt: number) {
    if (this.screen === "playing") {
      this.updatePlaying(dt);
    }
    this.particleSystem.update(dt);
  }

  private updatePlaying(dt: number) {
    this.levelTimeMs += dt * 1000;

    // ── Pause toggle ──
    if (this.input.keys.pause && !this.lastPausePressed) {
      this.setScreen("paused");
    }
    this.lastPausePressed = this.input.keys.pause;

    this.player.update(
      dt,
      this.input,
      (x, y, w, h, vx, vy, delta) => this.resolveAABB(x, y, w, h, vx, vy, delta),
      () => {
        this.audio.playSound("land"); // or walk dust
      },
      () => this.audio.playSound("jump")
    );

    // Kick
    const kickPressed = this.input.keys.kick;
    if (kickPressed && !this.lastKickPressed && this.player.kickCooldown <= 0) {
      this.kickBall();
    }
    this.lastKickPressed = kickPressed;

    // Kill if fallen
    if (this.player.y > this.mapRows * TILE_SIZE + 100) {
        this.player = new Player(this.levelConfig.playerStart.x, this.levelConfig.playerStart.y);
        this.takeDamage(1);
    }

    // Camera
    this.camera.follow(this.player.x + this.player.width / 2, this.player.y + this.player.height / 2, dt);

    // Update ball
    this.updateBall(dt);

    // Update enemies
    this.updateEnemies(dt);

    // Update collectibles
    for (const c of this.collectibles) {
      if (!c.active) continue;
      c.bobT += dt;
      c.bob = Math.sin(c.bobT * 4) * 4;
      // Check player collision
      if (this.overlaps(this.player.x, this.player.y, this.player.width, this.player.height, c.x, c.y - c.bob, 28, 28)) {
        this.collectItem(c);
      }
    }

    // Check exit
    const exitTile = this.findTile(8);
    if (exitTile) {
      const ex = exitTile.col * TILE_SIZE;
      const ey = exitTile.row * TILE_SIZE;
      if (this.overlaps(this.player.x, this.player.y, this.player.width, this.player.height, ex, ey, TILE_SIZE, TILE_SIZE)) {
        if (this.levelCompleteCooldown <= 0 && this.stars >= this.levelConfig.requiredStars) {
          this.levelCompleteCooldown = 60;
          this.completeLevel();
        }
      }
    }

    if (this.levelCompleteCooldown > 0) this.levelCompleteCooldown--;

    // Push HUD update
    if (this.hudDirty) {
      this.hudDirty = false;
      this.onHudUpdate({
        lives: this.lives,
        health: this.health,
        maxHealth: this.maxHealth,
        stars: this.stars,
        totalStars: this.levelConfig.totalStars,
        coins: this.coins,
        score: this.score,
        levelName: this.levelConfig.name,
      });
    }
  }

  private kickBall() {
    const cx = this.player.x + this.player.width / 2;
    const cy = this.player.y + this.player.height * 0.4;
    this.ball = new Ball(
      cx + this.player.facing * 20,
      cy,
      this.player.facing * 480,
      this.player.vy < -100 ? -260 : -160
    );
    this.player.kickCooldown = 20;
    this.audio.playSound("kick");
  }

  private updateBall(dt: number) {
    if (!this.ball.active) return;

    this.ball.update(dt, (x, y) => this.getTile(x, y), (t) => this.isSolid(t));

    // Check enemy hit
    for (const e of this.enemies) {
      if (!e.active) continue;
      if (this.overlaps(this.ball.x - this.ball.radius, this.ball.y - this.ball.radius, this.ball.radius * 2, this.ball.radius * 2, e.x, e.y, e.w, e.h)) {
        this.hitEnemy(e);
        this.ball.vx *= -0.5;
        this.ball.vy *= -0.5;
        this.ball.bounces++;
        break;
      }
    }
  }

  private updateEnemies(dt: number) {
    for (const e of this.enemies) {
      if (!e.active) continue;

      if (e.stunFrames > 0) {
        e.stunFrames--;
        continue;
      }

      e.timer += dt;

      if (e.type === "rolling" || e.type === "bot" || e.type === "robot") {
        // Walk horizontally
        e.x += e.vx * dt;
        e.vy += 900 * dt;
        if (e.vy > 900) e.vy = 900;

        const res = this.resolveAABB(e.x, e.y, e.w, e.h, e.vx, e.vy, dt, e.type === "rolling" ? false : false);
        // Manual simple resolution for enemies
        e.y += e.vy * dt;

        // Floor check
        const botTileY = Math.floor((e.y + e.h) / TILE_SIZE);
        const midTileX = Math.floor((e.x + e.w / 2) / TILE_SIZE);
        if (this.isSolid(this.getTile(midTileX, botTileY)) || this.isPlatform(this.getTile(midTileX, botTileY))) {
          e.y = botTileY * TILE_SIZE - e.h;
          e.vy = 0;
          e.grounded = true;
        } else {
          e.grounded = false;
        }

        // Wall / edge reversal
        const wallTileX = e.vx > 0
          ? Math.floor((e.x + e.w + 4) / TILE_SIZE)
          : Math.floor((e.x - 4) / TILE_SIZE);
        const midRow = Math.floor((e.y + e.h / 2) / TILE_SIZE);
        if (this.isSolid(this.getTile(wallTileX, midRow))) {
          e.vx *= -1;
          e.x += e.vx * dt * 4;
        }

        // Ledge detection (rolling enemies reverse at edges)
        if (e.type === "rolling" && e.grounded) {
          const aheadCol = Math.floor((e.x + (e.vx > 0 ? e.w + 4 : -4)) / TILE_SIZE);
          const belowRow = Math.floor((e.y + e.h + 4) / TILE_SIZE);
          if (!this.isSolid(this.getTile(aheadCol, belowRow)) && !this.isPlatform(this.getTile(aheadCol, belowRow))) {
            e.vx *= -1;
          }
        }
      } else if (e.type === "drone") {
        // Flies at fixed Y, patrols horizontally
        e.x += e.vx * dt;
        const wallCol = e.vx > 0
          ? Math.floor((e.x + e.w) / TILE_SIZE)
          : Math.floor(e.x / TILE_SIZE);
        const midRow = Math.floor((e.y + e.h / 2) / TILE_SIZE);
        if (this.isSolid(this.getTile(wallCol, midRow))) {
          e.vx *= -1;
        }
        // Drone drops warning beacon as projectile (simplified: just deals damage on contact)
        e.timer += 0;
      }

      // Player contact damage
      if (this.player.invincibleFrames <= 0 &&
          this.overlaps(this.player.x, this.player.y, this.player.width, this.player.height, e.x, e.y, e.w, e.h)) {
        // Player landing on top of enemy (stomp)
        if (this.player.vy > 0 && (this.player.y + this.player.height) < (e.y + e.h * 0.5)) {
          this.player.vy = -280;
          this.hitEnemy(e);
          this.spawnParticles(e.x + e.w / 2, e.y, "#fbbf24", 6);
          this.score += 50;
          this.hudDirty = true;
        } else {
          this.takeDamage(1);
        }
      }
    }
  }

  private hitEnemy(e: (typeof this.enemies)[0]) {
    if (!e.active) return;
    e.hp--;
    e.stunFrames = 40;
    this.audio.playSound("enemyHit");
    this.spawnParticles(e.x + e.w / 2, e.y + e.h / 2, "#fbbf24", 5);
    if (e.hp <= 0) {
      e.active = false;
      this.score += 100;
      this.hudDirty = true;
      this.spawnParticles(e.x + e.w / 2, e.y + e.h / 2, "#fbbf24", 12);
    }
  }

  private collectItem(c: (typeof this.collectibles)[0]) {
    c.active = false;
    this.audio.playSound(c.type === "star" ? "star" : "coin");
    if (c.type === "coin") {
      this.coins++;
      this.score += 10;
    } else if (c.type === "star") {
      this.stars++;
      this.score += 100;
    } else if (c.type === "energy") {
      if (this.health < this.maxHealth) this.health++;
    } else if (c.type === "life") {
      this.lives++;
    } else if (c.type === "fragment") {
      this.stars = Math.min(this.stars + 1, this.levelConfig.totalStars);
      this.score += 500;
    }
    this.spawnParticles(c.x + 14, c.y + 14, c.type === "star" ? "#fbbf24" : "#22c55e", 6);
    this.hudDirty = true;
  }

  private completeLevel() {
    this.spawnParticles(this.player.x + this.player.width / 2, this.player.y, "#fbbf24", 20, { gravity: false });
    this.audio.playSound("levelComplete");
    setTimeout(() => this.setScreen("victory"), 800);
  }

  private findTile(id: number): { col: number; row: number } | null {
    for (let r = 0; r < this.mapRows; r++) {
      for (let c = 0; c < this.mapCols; c++) {
        if (this.tileMap[r][c] === id) return { col: c, row: r };
      }
    }
    return null;
  }

  private overlaps(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number) {
    return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  }

  // ─── Main Draw ────────────────────────────────────────────────────────────
  draw() {
    const { ctx, canvas, camera } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (this.screen === "playing" || this.screen === "paused") {
      this.drawBackground();
      this.drawTiles();
      this.drawCollectibles();
      this.drawEnemies();
      this.drawBall();
      this.drawPlayer();
      this.particleSystem.draw(ctx, camera.x, camera.y);

      // Pause dim
      if (this.screen === "paused") {
        ctx.fillStyle = "rgba(0,0,0,0.5)";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    } else {
      // Blank canvas for React screens (React overlays handle rendering)
      ctx.fillStyle = this.levelConfig?.bgColor ?? "#1e3a5f";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      this.particleSystem.draw(ctx, camera.x, camera.y);
    }
  }

  private drawBackground() {
    const { ctx, canvas, camera, levelConfig } = this;
    const bg = levelConfig.bgColor;
    const isNight = this.currentLevel === 3;

    // Sky gradient
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    if (isNight) {
      grad.addColorStop(0, "#0d1b3e");
      grad.addColorStop(1, "#1e3a5f");
    } else if (this.currentLevel === 2) {
      grad.addColorStop(0, "#0f2044");
      grad.addColorStop(1, "#1e40af");
    } else {
      grad.addColorStop(0, "#87CEEB");
      grad.addColorStop(1, "#c8e8ff");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Parallax hills / skyline
    if (this.currentLevel === 1) {
      this.drawHills(camera);
    } else if (this.currentLevel === 2) {
      this.drawCityscape(camera);
    } else {
      this.drawStadiumBg(camera);
    }
  }

  private drawHills(camera: Camera) {
    const { ctx, canvas } = this;
    const parallax = 0.3;
    const offX = -camera.x * parallax;

    ctx.fillStyle = "#16a34a";
    // Far hill
    ctx.beginPath();
    ctx.moveTo(0, canvas.height);
    for (let x = 0; x <= canvas.width; x += 20) {
      const wx = x - offX % (canvas.width * 2);
      const y = canvas.height - 120 + Math.sin((wx) * 0.008) * 60 + Math.sin((wx) * 0.02) * 25;
      if (x === 0) ctx.lineTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.lineTo(canvas.width, canvas.height);
    ctx.closePath();
    ctx.fill();

    // Clouds
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    const cloudOffX = (-camera.x * 0.15) % (canvas.width + 200);
    for (let i = 0; i < 3; i++) {
      const cx = ((i * 350 + cloudOffX + canvas.width + 200) % (canvas.width + 400)) - 100;
      const cy = 60 + i * 40;
      this.drawCloud(cx, cy);
    }
  }

  private drawCloud(x: number, y: number) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, 30, 0, Math.PI * 2);
    ctx.arc(x + 25, y - 10, 22, 0, Math.PI * 2);
    ctx.arc(x + 50, y, 28, 0, Math.PI * 2);
    ctx.arc(x + 25, y + 10, 20, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawCityscape(camera: Camera) {
    const { ctx, canvas } = this;
    const offX = (-camera.x * 0.25) % (canvas.width + 400);
    ctx.fillStyle = "#0d1b3e";
    const buildings = [60, 100, 80, 140, 90, 70, 120, 100, 150, 80, 60, 110];
    let bx = offX - 100;
    for (const bh of buildings) {
      ctx.fillRect(bx, canvas.height - bh - 60, 55, bh + 60);
      // Windows
      ctx.fillStyle = "rgba(255,255,150,0.6)";
      for (let wr = 0; wr < Math.floor(bh / 20); wr++) {
        for (let wc = 0; wc < 2; wc++) {
          if (Math.random() > 0.3) ctx.fillRect(bx + 8 + wc * 20, canvas.height - bh - 50 + wr * 20, 8, 10);
        }
      }
      ctx.fillStyle = "#0d1b3e";
      bx += 70;
    }
    // Floodlights
    ctx.fillStyle = "rgba(255,255,200,0.08)";
    for (let i = 0; i < 3; i++) {
      const lx = (i * 200 + 80 + offX * 0.5) % canvas.width;
      ctx.beginPath();
      ctx.moveTo(lx, -10);
      ctx.lineTo(lx - 80, canvas.height);
      ctx.lineTo(lx + 80, canvas.height);
      ctx.closePath();
      ctx.fill();
    }
  }

  private drawStadiumBg(camera: Camera) {
    const { ctx, canvas } = this;
    // Stars
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    for (let i = 0; i < 60; i++) {
      const sx = (i * 173 + 37) % canvas.width;
      const sy = (i * 97 + 13) % (canvas.height * 0.5);
      ctx.fillRect(sx, sy, 2, 2);
    }
    // Stadium bowl silhouette
    ctx.fillStyle = "#1a2a4a";
    ctx.beginPath();
    ctx.ellipse(canvas.width / 2, canvas.height + 40, canvas.width * 0.8, canvas.height * 0.5, 0, Math.PI, 0);
    ctx.fill();
    // Crowd color
    ctx.fillStyle = "#2a3a6a";
    ctx.beginPath();
    ctx.ellipse(canvas.width / 2, canvas.height + 30, canvas.width * 0.75, canvas.height * 0.45, 0, Math.PI, 0);
    ctx.fill();
  }

  private drawTiles() {
    const { ctx, camera } = this;
    const T = TILE_SIZE;
    const startCol = Math.max(0, Math.floor(camera.x / T) - 1);
    const endCol = Math.min(this.mapCols, Math.ceil((camera.x + camera.width) / T) + 1);
    const startRow = Math.max(0, Math.floor(camera.y / T) - 1);
    const endRow = Math.min(this.mapRows, Math.ceil((camera.y + camera.height) / T) + 1);

    for (let r = startRow; r < endRow; r++) {
      for (let c = startCol; c < endCol; c++) {
        const tile = this.tileMap[r][c];
        if (tile === 0) continue;
        const sx = c * T - camera.x;
        const sy = r * T - camera.y;

        if (tile === 1) {
          // Grass top, soil bottom
          ctx.fillStyle = "#4a7c59";
          ctx.fillRect(sx, sy, T, T);
          // Top grass stripe
          const topTile = this.getTile(c, r - 1);
          if (topTile === 0 || topTile === 2) {
            ctx.fillStyle = "#22c55e";
            ctx.fillRect(sx, sy, T, 10);
            ctx.fillStyle = "#16a34a";
            ctx.fillRect(sx, sy + 10, T, 4);
          }
          // Side shading
          ctx.fillStyle = "rgba(0,0,0,0.1)";
          ctx.fillRect(sx + T - 4, sy, 4, T);
        } else if (tile === 2) {
          // Platform — wooden plank with top surface highlight
          // Dark wood body
          ctx.fillStyle = "#7c4a1e";
          ctx.fillRect(sx, sy + 6, T, T - 6);
          // Plank top surface
          ctx.fillStyle = "#c8813a";
          ctx.fillRect(sx, sy, T, 14);
          // Bright top edge
          ctx.fillStyle = "#f0a85a";
          ctx.fillRect(sx, sy, T, 5);
          // Wood grain lines
          ctx.strokeStyle = "rgba(0,0,0,0.12)";
          ctx.lineWidth = 1;
          for (let g = 0; g < 3; g++) {
            ctx.beginPath();
            ctx.moveTo(sx + (T / 3) * g + 8, sy + 6);
            ctx.lineTo(sx + (T / 3) * g + 8, sy + T - 2);
            ctx.stroke();
          }
          // Subtle right shadow
          ctx.fillStyle = "rgba(0,0,0,0.15)";
          ctx.fillRect(sx + T - 3, sy + 6, 3, T - 6);
        } else if (tile === 3) {
          // Cracked wall
          ctx.fillStyle = "#6b7280";
          ctx.fillRect(sx, sy, T, T);
          ctx.strokeStyle = "#374151";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx + 8, sy + 4); ctx.lineTo(sx + 20, sy + T - 8);
          ctx.moveTo(sx + 30, sy + 8); ctx.lineTo(sx + 14, sy + T - 4);
          ctx.stroke();
        } else if (tile === 4) {
          // Switch
          ctx.fillStyle = "#1d4ed8";
          ctx.fillRect(sx + 4, sy + T - 16, T - 8, 16);
          ctx.fillStyle = "#3b82f6";
          ctx.beginPath();
          ctx.arc(sx + T / 2, sy + T - 16, 10, Math.PI, 0);
          ctx.fill();
          ctx.fillStyle = "#93c5fd";
          ctx.beginPath();
          ctx.arc(sx + T / 2, sy + T - 16, 6, Math.PI, 0);
          ctx.fill();
        } else if (tile === 5) {
          // Bounce pad
          ctx.fillStyle = "#15803d";
          ctx.fillRect(sx, sy + T - 12, T, 12);
          ctx.fillStyle = "#4ade80";
          ctx.fillRect(sx + 4, sy + T - 18, T - 8, 10);
        } else if (tile === 7) {
          // Locked gate
          ctx.fillStyle = "#78350f";
          ctx.fillRect(sx + T / 2 - 4, sy, 8, T);
          ctx.fillRect(sx, sy + T / 2 - 4, T, 8);
          ctx.fillStyle = "#fbbf24";
          ctx.beginPath();
          ctx.arc(sx + T / 2, sy + T / 2, 10, 0, Math.PI * 2);
          ctx.fill();
        } else if (tile === 8) {
          // Stadium exit
          ctx.fillStyle = "#1e40af";
          ctx.fillRect(sx, sy, T, T);
          ctx.fillStyle = "#3b82f6";
          ctx.fillRect(sx + 4, sy + 4, T - 8, T - 8);
          // Goal net pattern
          ctx.strokeStyle = "rgba(255,255,255,0.3)";
          ctx.lineWidth = 1;
          for (let i = 0; i < 4; i++) {
            ctx.beginPath();
            ctx.moveTo(sx + 4 + i * 10, sy + 4);
            ctx.lineTo(sx + 4 + i * 10, sy + T - 4);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(sx + 4, sy + 4 + i * 10);
            ctx.lineTo(sx + T - 4, sy + 4 + i * 10);
            ctx.stroke();
          }
          // Arrow
          ctx.fillStyle = "#fbbf24";
          ctx.font = "bold 18px Arial";
          ctx.textAlign = "center";
          ctx.fillText("►", sx + T / 2, sy + T / 2 + 6);
          ctx.textAlign = "left";
        } else if (tile === 9) {
          // Spikes
          ctx.fillStyle = "#6b7280";
          for (let i = 0; i < 4; i++) {
            ctx.beginPath();
            ctx.moveTo(sx + i * 12, sy + T);
            ctx.lineTo(sx + i * 12 + 6, sy + T - 20);
            ctx.lineTo(sx + i * 12 + 12, sy + T);
            ctx.fillStyle = "#94a3b8";
            ctx.fill();
          }
        }
      }
    }
  }

  private drawCollectibles() {
    const { ctx, camera } = this;
    for (const c of this.collectibles) {
      if (!c.active) continue;
      if (!camera.isVisible(c.x, c.y, 32, 32)) continue;
      const sx = c.x - camera.x;
      const sy = c.y - camera.y + c.bob;
      const pulse = 0.5 + 0.5 * Math.sin(c.bobT * 4);

      ctx.save();

      if (c.type === "coin") {
        // ── Football / Soccer ball ──────────────────────────────────────
        const cx2 = sx + 14, cy2 = sy + 14, r = 11;
        // Glow ring
        const grd = ctx.createRadialGradient(cx2, cy2, 4, cx2, cy2, r + 4);
        grd.addColorStop(0, "rgba(255,255,255,0.25)");
        grd.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = grd;
        ctx.beginPath(); ctx.arc(cx2, cy2, r + 4, 0, Math.PI * 2); ctx.fill();
        // White base
        ctx.beginPath(); ctx.arc(cx2, cy2, r, 0, Math.PI * 2);
        ctx.fillStyle = "#f0f0f0"; ctx.fill();
        ctx.strokeStyle = "#888"; ctx.lineWidth = 1; ctx.stroke();
        // Black pentagon patches (simplified)
        const patches = [0, 1, 2, 3, 4].map(i => ({
          px: cx2 + Math.cos((Math.PI * 2 * i) / 5 - Math.PI / 2) * 5.5,
          py: cy2 + Math.sin((Math.PI * 2 * i) / 5 - Math.PI / 2) * 5.5,
        }));
        ctx.fillStyle = "#111";
        // Center patch
        ctx.beginPath(); ctx.arc(cx2, cy2, 3, 0, Math.PI * 2); ctx.fill();
        patches.forEach(p => {
          ctx.beginPath(); ctx.arc(p.px, p.py, 2.2, 0, Math.PI * 2); ctx.fill();
        });

      } else if (c.type === "star") {
        // ── Glowing star ────────────────────────────────────────────────
        const cx2 = sx + 14, cy2 = sy + 14;
        // Outer glow
        ctx.shadowColor = "#fbbf24";
        ctx.shadowBlur = 10 + 6 * pulse;
        this.drawStarPath(cx2, cy2, 13, 5.5);
        ctx.fillStyle = "#fbbf24"; ctx.fill();
        ctx.shadowBlur = 0;
        // Bright inner highlight
        this.drawStarPath(cx2, cy2, 13, 5.5);
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.5; ctx.stroke();
        // Sparkle center
        ctx.fillStyle = `rgba(255,255,200,${0.5 + 0.5 * pulse})`;
        ctx.beginPath(); ctx.arc(cx2, cy2 - 2, 3.5, 0, Math.PI * 2); ctx.fill();
        // Corner sparkles
        [[-8,-8],[8,-8],[0,9]].forEach(([dx,dy]) => {
          ctx.globalAlpha = 0.3 + 0.5 * pulse;
          ctx.fillStyle = "#fff8";
          ctx.beginPath();
          ctx.arc(cx2 + dx, cy2 + dy, 1.5, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.globalAlpha = 1;

      } else if (c.type === "energy") {
        // ── Energy drink can ────────────────────────────────────────────
        // Can body
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.roundRect(sx + 8, sy + 4, 12, 20, 2);
        ctx.fill();
        // Highlight stripe
        ctx.fillStyle = "#f87171";
        ctx.fillRect(sx + 9, sy + 5, 3, 18);
        // Top/bottom caps
        ctx.fillStyle = "#9ca3af";
        ctx.fillRect(sx + 7, sy + 2, 14, 3);
        ctx.fillRect(sx + 7, sy + 23, 14, 3);
        // Lightning bolt
        ctx.fillStyle = "#fbbf24";
        ctx.font = "bold 11px Arial";
        ctx.textAlign = "center";
        ctx.fillText("⚡", sx + 14, sy + 18);
        ctx.textAlign = "left";

      } else if (c.type === "life") {
        // ── Heart ────────────────────────────────────────────────────────
        const hx = sx + 14, hy = sy + 15, hs = 10;
        ctx.shadowColor = "#ef4444";
        ctx.shadowBlur = 8 + 4 * pulse;
        ctx.fillStyle = "#ef4444";
        ctx.beginPath();
        ctx.moveTo(hx, hy + hs * 0.35);
        ctx.bezierCurveTo(hx, hy, hx - hs, hy, hx - hs, hy - hs * 0.35);
        ctx.bezierCurveTo(hx - hs, hy - hs * 0.9, hx, hy - hs * 0.9, hx, hy - hs * 0.5);
        ctx.bezierCurveTo(hx, hy - hs * 0.9, hx + hs, hy - hs * 0.9, hx + hs, hy - hs * 0.35);
        ctx.bezierCurveTo(hx + hs, hy, hx, hy, hx, hy + hs * 0.35);
        ctx.fill();
        ctx.shadowBlur = 0;
        // Highlight
        ctx.fillStyle = "rgba(255,150,150,0.5)";
        ctx.beginPath(); ctx.ellipse(hx - 3, hy - hs * 0.5, 3, 2, -0.4, 0, Math.PI * 2); ctx.fill();

      } else if (c.type === "fragment") {
        // ── Trophy fragment – glowing gold ────────────────────────────
        ctx.shadowColor = "#fbbf24";
        ctx.shadowBlur = 12 + 8 * pulse;
        this.drawTrophy(sx, sy, 28, 28, "#fbbf24");
        ctx.shadowBlur = 0;
      }

      ctx.restore();
    }
  }

  private drawStarPath(cx: number, cy: number, outer: number, inner: number) {
    const { ctx } = this;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const angle = (Math.PI / 5) * i - Math.PI / 2;
      const r = i % 2 === 0 ? outer : inner;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  private drawStar(cx: number, cy: number, r: number, color: string) {
    const { ctx } = this;
    this.drawStarPath(cx, cy, r, r * 0.42);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = "#b45309";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  private drawTrophy(x: number, y: number, w: number, h: number, color: string) {
    const { ctx } = this;
    ctx.fillStyle = color;
    // Cup body
    ctx.beginPath();
    ctx.moveTo(x + w * 0.2, y + h * 0.1);
    ctx.lineTo(x + w * 0.8, y + h * 0.1);
    ctx.lineTo(x + w * 0.7, y + h * 0.6);
    ctx.lineTo(x + w * 0.55, y + h * 0.65);
    ctx.lineTo(x + w * 0.55, y + h * 0.8);
    ctx.lineTo(x + w * 0.7, y + h * 0.8);
    ctx.lineTo(x + w * 0.7, y + h * 0.9);
    ctx.lineTo(x + w * 0.3, y + h * 0.9);
    ctx.lineTo(x + w * 0.3, y + h * 0.8);
    ctx.lineTo(x + w * 0.45, y + h * 0.8);
    ctx.lineTo(x + w * 0.45, y + h * 0.65);
    ctx.lineTo(x + w * 0.3, y + h * 0.6);
    ctx.closePath();
    ctx.fill();
    // Handles
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x + w * 0.15, y + h * 0.35, w * 0.1, -Math.PI * 0.8, Math.PI * 0.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + w * 0.85, y + h * 0.35, w * 0.1, -Math.PI * 0.2, Math.PI * 0.8);
    ctx.stroke();
  }

  private drawEnemies() {
    const { ctx, camera } = this;
    for (const e of this.enemies) {
      if (!e.active) continue;
      if (!camera.isVisible(e.x, e.y, e.w, e.h)) continue;
      const sx = e.x - camera.x;
      const sy = e.y - camera.y;
      const flash = e.stunFrames > 0 && Math.floor(e.stunFrames / 4) % 2 === 0;

      if (e.type === "rolling") {
        ctx.beginPath();
        ctx.arc(sx + e.w / 2, sy + e.h / 2, e.w / 2, 0, Math.PI * 2);
        ctx.fillStyle = flash ? "#fff" : "white";
        ctx.fill();
        ctx.strokeStyle = "#1a1a1a";
        ctx.lineWidth = 3;
        ctx.stroke();
        // Pentagon patches
        ctx.fillStyle = flash ? "#aaa" : "#1a1a1a";
        const rot = (e.x / 20) % (Math.PI * 2);
        for (let i = 0; i < 5; i++) {
          const a = (Math.PI * 2 / 5) * i + rot;
          ctx.beginPath();
          ctx.arc(sx + e.w / 2 + Math.cos(a) * 6, sy + e.h / 2 + Math.sin(a) * 6, 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.beginPath();
        ctx.arc(sx + e.w / 2, sy + e.h / 2, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.type === "bot") {
        // Body
        ctx.fillStyle = flash ? "#fff" : "#94a3b8";
        ctx.fillRect(sx + 5, sy + 12, e.w - 10, e.h - 12);
        // Head
        ctx.fillStyle = flash ? "#fff" : "#64748b";
        ctx.fillRect(sx + 8, sy, e.w - 16, 16);
        // Eyes
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(sx + 11, sy + 4, 4, 4);
        ctx.fillRect(sx + e.w - 15, sy + 4, 4, 4);
        // Antenna
        ctx.fillStyle = "#94a3b8";
        ctx.fillRect(sx + e.w / 2 - 1, sy - 6, 2, 8);
        ctx.fillStyle = "#ef4444";
        ctx.beginPath();
        ctx.arc(sx + e.w / 2, sy - 6, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (e.type === "robot") {
        ctx.fillStyle = flash ? "#fff" : (e.hp < e.maxHp ? "#f97316" : "#475569");
        ctx.fillRect(sx, sy, e.w, e.h);
        // Visor
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(sx + 6, sy + 8, e.w - 12, 10);
        // Armor plates
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 2;
        ctx.strokeRect(sx + 4, sy + 4, e.w - 8, e.h - 8);
        ctx.strokeRect(sx + 4, sy + 24, e.w - 8, 14);
      } else if (e.type === "drone") {
        // Body
        ctx.fillStyle = flash ? "#fff" : "#334155";
        ctx.beginPath();
        ctx.ellipse(sx + e.w / 2, sy + e.h / 2, e.w / 2, e.h / 2, 0, 0, Math.PI * 2);
        ctx.fill();
        // Rotors
        const rotAngle = Date.now() * 0.01;
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 2;
        for (let i = 0; i < 4; i++) {
          const a = (Math.PI / 2) * i + rotAngle;
          ctx.beginPath();
          ctx.moveTo(sx + e.w / 2, sy + e.h / 2);
          ctx.lineTo(sx + e.w / 2 + Math.cos(a) * e.w * 0.7, sy + e.h / 2 + Math.sin(a) * 8);
          ctx.stroke();
        }
        // Camera lens
        ctx.fillStyle = "#0ea5e9";
        ctx.beginPath();
        ctx.arc(sx + e.w / 2, sy + e.h / 2 + 2, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawBall() {
    this.ball.draw(this.ctx, this.camera.x, this.camera.y);
  }

  private drawPlayer() {
    this.player.draw(this.ctx, this.camera.x, this.camera.y);
  }

}
