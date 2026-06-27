import { TILE_SIZE } from "../constants";

export class Ball {
  public x: number;
  public y: number;
  public vx: number;
  public vy: number;
  public radius: number = 10;
  public active: boolean = true;
  private life: number = 0;
  public bounces: number = 0;

  constructor(x: number, y: number, vx: number, vy: number) {
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
  }

  public update(dt: number, getTile: (x: number, y: number) => number, isSolid: (t: number) => boolean) {
    if (!this.active) return;
    this.life += dt;
    if (this.life > 4 || this.bounces >= 4) {
      this.active = false;
      return;
    }

    this.vx *= Math.pow(0.995, dt * 60);
    this.vy += 700 * dt;
    if (this.vy > 700) this.vy = 700;

    const nx = this.x + this.vx * dt;
    const ny = this.y + this.vy * dt;

    // X collision
    const tileX = this.vx > 0
      ? Math.floor((nx + this.radius) / TILE_SIZE)
      : Math.floor((nx - this.radius) / TILE_SIZE);
    const tileY = Math.floor(ny / TILE_SIZE);
    if (isSolid(getTile(tileX, tileY))) {
      this.vx *= -0.7;
      this.bounces++;
    } else {
      this.x = nx;
    }

    // Y collision
    const tileY2 = this.vy > 0
      ? Math.floor((this.y + this.radius) / TILE_SIZE)
      : Math.floor((this.y - this.radius) / TILE_SIZE);
    const tileX2 = Math.floor(this.x / TILE_SIZE);
    if (isSolid(getTile(tileX2, tileY2))) {
      this.vy *= -0.65;
      if (Math.abs(this.vy) < 60) this.vy = 0;
      this.bounces++;
    } else {
      this.y = ny;
    }
  }

  public draw(ctx: CanvasRenderingContext2D, cameraX: number, cameraY: number) {
    if (!this.active) return;
    const screenX = this.x - cameraX;
    const screenY = this.y - cameraY;

    // Ball shadow
    ctx.fillStyle = "rgba(0,0,0,0.3)";
    ctx.beginPath();
    ctx.ellipse(screenX, screenY + this.radius + 2, this.radius, this.radius * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Ball outer
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(screenX, screenY, this.radius, 0, Math.PI * 2);
    ctx.fill();

    // Pentagons
    ctx.fillStyle = "#000000";
    ctx.save();
    ctx.translate(screenX, screenY);
    ctx.rotate(this.x * 0.05); // Spin
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * 4, Math.sin(a) * 4, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
