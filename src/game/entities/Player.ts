import { InputManager } from "../engine/InputManager";
import { TILE_SIZE } from "../constants";

export class Player {
  public x: number = 0;
  public y: number = 0;
  public vx: number = 0;
  public vy: number = 0;
  public width: number = 28;
  public height: number = 44;
  
  public grounded: boolean = false;
  public facing: number = 1; // 1 = right, -1 = left
  public coyoteFrames: number = 0;
  public jumpBuffer: number = 0;
  public jumpHeld: boolean = false;
  public jumpCut: boolean = false;
  public kickCooldown: number = 0;
  public invincibleFrames: number = 0;
  public animFrame: number = 0;
  
  constructor(startX: number, startY: number) {
    this.x = startX;
    this.y = startY;
  }
  
  public update(
    dt: number,
    input: InputManager,
    resolveAABB: (x: number, y: number, w: number, h: number, vx: number, vy: number, dt: number) => {x: number, y: number, vx: number, vy: number, grounded: boolean},
    spawnWalkDust: () => void,
    playJumpSound: () => void
  ) {
    // Physics / Input
    const topSpeed = 260;
    if (input.keys.left) {
      this.vx -= 1200 * dt;
      if (this.vx < -topSpeed) this.vx = -topSpeed;
      this.facing = -1;
    } else if (input.keys.right) {
      this.vx += 1200 * dt;
      if (this.vx > topSpeed) this.vx = topSpeed;
      this.facing = 1;
    } else {
      const friction = this.grounded ? 0.72 : 0.88;
      this.vx *= friction;
      if (Math.abs(this.vx) < 8) this.vx = 0;
    }

    // Gravity
    this.vy += 950 * dt;
    if (this.vy > 950) this.vy = 950;

    // Coyote time
    if (this.grounded) {
      this.coyoteFrames = 8;
    } else if (this.coyoteFrames > 0) {
      this.coyoteFrames--;
    }

    // Jump buffer
    if (input.keys.up) {
      this.jumpBuffer = 12;
    } else if (this.jumpBuffer > 0) {
      this.jumpBuffer--;
    }

    // Jump — trigger
    if (this.jumpBuffer > 0 && this.coyoteFrames > 0 && !this.jumpHeld) {
      this.vy = -580;
      this.jumpBuffer = 0;
      this.coyoteFrames = 0;
      this.jumpHeld = true;
      this.jumpCut = false;
      playJumpSound();
    }

    // Jump cut
    if (!input.keys.up && this.vy < -150 && !this.grounded && !this.jumpCut) {
      this.vy *= 0.45;
      this.jumpCut = true;
    }

    // Anim
    if (this.grounded) {
      this.animFrame += (Math.abs(this.vx) / topSpeed) * dt * 10;
    }

    if (this.kickCooldown > 0) this.kickCooldown--;
    if (this.invincibleFrames > 0) this.invincibleFrames--;

    // Collision
    const prev = this.grounded;
    const res = resolveAABB(this.x, this.y, this.width, this.height, this.vx, this.vy, dt);
    this.x = res.x;
    this.y = res.y;
    this.vx = res.vx;
    this.vy = res.vy;
    this.grounded = res.grounded;

    if (!prev && this.grounded) {
      spawnWalkDust();
    }
    if (this.grounded) {
      this.jumpHeld = false;
      this.jumpCut = false;
    }

    if (Math.abs(this.vx) > 10 && this.grounded) {
      if (Math.random() < dt * 8) {
        spawnWalkDust();
      }
    }
  }

  public draw(ctx: CanvasRenderingContext2D, cameraX: number, cameraY: number) {
    const sx = this.x - cameraX;
    const sy = this.y - cameraY;
    const w = this.width;
    const h = this.height;

    // Flicker when invincible
    if (this.invincibleFrames > 0 && Math.floor(this.invincibleFrames / 4) % 2 === 0) return;

    ctx.save();
    if (this.facing === -1) {
      ctx.translate(sx + w / 2, sy + h / 2);
      ctx.scale(-1, 1);
      ctx.translate(-(sx + w / 2), -(sy + h / 2));
    }

    // Legs (animated)
    const legSwing = this.grounded ? Math.sin(this.animFrame * Math.PI / 2) * 8 : 0;
    ctx.fillStyle = "#1e3a5f";
    // Left leg
    ctx.fillRect(sx + 4, sy + h - 14 - legSwing, 10, 14 + legSwing);
    // Right leg
    ctx.fillRect(sx + w - 14, sy + h - 14 + legSwing, 10, 14 - Math.min(0, legSwing));

    // Body - green jersey
    ctx.fillStyle = "#15803d";
    ctx.fillRect(sx + 2, sy + 14, w - 4, h - 28);

    // Jersey stripe
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(sx + w / 2 - 2, sy + 14, 4, h - 28);

    // Arms
    ctx.fillStyle = "#d97706"; // skin
    const armSwing = -legSwing;
    ctx.fillRect(sx - 2, sy + 16 + armSwing, 8, 18);
    ctx.fillRect(sx + w - 6, sy + 16 - armSwing, 8, 18);

    // Head
    ctx.fillStyle = "#f5c58a";
    ctx.beginPath();
    ctx.arc(sx + w / 2, sy + 9, 11, 0, Math.PI * 2);
    ctx.fill();

    // Hair
    ctx.fillStyle = "#78350f";
    ctx.fillRect(sx + w / 2 - 9, sy, 18, 8);
    ctx.beginPath();
    ctx.arc(sx + w / 2, sy + 4, 9, Math.PI, 0);
    ctx.fill();

    // Eyes
    ctx.fillStyle = "#1a1a1a";
    ctx.beginPath();
    ctx.arc(sx + w / 2 - 4, sy + 9, 2, 0, Math.PI * 2);
    ctx.arc(sx + w / 2 + 4, sy + 9, 2, 0, Math.PI * 2);
    ctx.fill();

    // Kick leg animation
    if (this.kickCooldown > 10) {
      ctx.fillStyle = "#1e3a5f";
      ctx.save();
      ctx.translate(sx + w - 4, sy + h - 14);
      ctx.rotate(Math.PI * 0.5);
      ctx.fillRect(0, 0, 14, 10);
      ctx.restore();
    }

    ctx.restore();
  }
}
