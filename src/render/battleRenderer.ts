import { Application, Container, Graphics, Rectangle, Sprite, Texture } from "pixi.js";
import { TICK_RATE } from "../sim/constants";
import { SHIP_CLASS_IDS, SHIP_CLASSES, type ShipClassId } from "../sim/shipClasses";
import type { Frame } from "../worker/protocol";
import { modelBounds, SHIP_MODELS, UNIT_MODELS, type ShipModel } from "./shipModels";

/** Team colors: the player is white, the enemy red. */
export const TEAM_COLORS = [0xffffff, 0xe5484d] as const;

const TICK_MS = 1000 / TICK_RATE;
const BEAM_LIFE_MS = 110;
const BLIP_LIFE_MS = 380;
const TEXTURE_RESOLUTION = 6;

interface Beam {
  from: number;
  to: number;
  born: number;
  /** Line width in screen pixels (heavier weapons draw thicker beams). */
  width: number;
}

interface Blip {
  x: number;
  y: number;
  r: number;
  color: number;
  born: number;
  /** Missile blasts: a wide, thin ring with no white flash. */
  blast?: boolean;
}

/**
 * Draws a battle with PixiJS from sim Frames. Owns no game state: it interpolates between the
 * last two frames and draws transient effects (laser beams, destruction blips) from frame events.
 */
export class BattleRenderer {
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly border = new Graphics();
  private readonly ships = new Container();
  private readonly fx = new Graphics();
  private readonly ghost = new Sprite();
  /** Per class: battlefield ship, and placement preview (the whole group). */
  private textures: Texture[] = [];
  private anchors: [number, number][] = [];
  private ghostTextures: Texture[] = [];
  private ghostAnchors: [number, number][] = [];
  private readonly sprites: Sprite[] = [];

  private prev: Frame | null = null;
  private curr: Frame | null = null;
  private currAt = 0;
  /** Interpolated x, y per ship for the current render. */
  private interp = new Float32Array(0);
  private beams: Beam[] = [];
  private blips: Blip[] = [];
  private scale = 1;

  private constructor(private readonly host: HTMLElement) {}

  static async create(host: HTMLElement): Promise<BattleRenderer> {
    const r = new BattleRenderer(host);
    await r.init();
    return r;
  }

  private async init(): Promise<void> {
    await this.app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });
    this.host.appendChild(this.app.canvas);

    for (const id of SHIP_CLASS_IDS) {
      const [tex, anchor] = this.makeTexture(UNIT_MODELS[id]);
      this.textures.push(tex);
      this.anchors.push(anchor);
      const [gTex, gAnchor] = this.makeTexture(SHIP_MODELS[id]);
      this.ghostTextures.push(gTex);
      this.ghostAnchors.push(gAnchor);
    }

    this.ghost.visible = false;
    this.ghost.alpha = 0.45;
    this.world.addChild(this.border, this.ships, this.fx, this.ghost);
    this.app.stage.addChild(this.world);
    this.app.ticker.add(() => this.render());
  }

  /** White texture of a ship model (tinted per team), and the anchor that puts the model origin at the sprite position. */
  private makeTexture(model: ShipModel): [Texture, [number, number]] {
    const g = new Graphics();
    if (model.kind === "circles") for (const c of model.circles) g.circle(c.x, c.y, c.r).fill(0xffffff);
    else g.poly([...model.points]).fill(0xffffff);
    const [minX, minY, maxX, maxY] = modelBounds(model);
    const pad = 1;
    const frame = new Rectangle(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
    const tex = this.app.renderer.generateTexture({ target: g, frame, resolution: TEXTURE_RESOLUTION, antialias: true });
    g.destroy();
    return [tex, [-frame.x / frame.width, -frame.y / frame.height]];
  }

  setFrame(frame: Frame): void {
    const now = performance.now();
    this.prev = this.curr;
    this.curr = frame;
    this.currAt = now;

    for (let k = 0; k < frame.shots.length; k += 2) {
      const from = frame.shots[k]!;
      const attack = SHIP_CLASSES[SHIP_CLASS_IDS[frame.cls[from]!]!].attack;
      this.beams.push({ from, to: frame.shots[k + 1]!, born: now, width: 0.7 + attack.damage * 0.1 });
    }
    for (const i of frame.deaths) {
      const id = SHIP_CLASS_IDS[frame.cls[i]!]!;
      this.blips.push({
        x: frame.pos[i * 4]!,
        y: frame.pos[i * 4 + 1]!,
        r: Math.max(3, SHIP_CLASSES[id].radius),
        color: TEAM_COLORS[frame.team[i] as 0 | 1],
        born: now,
      });
    }
    this.addBlasts(frame, now);
  }

  /** Missile detonation rings. */
  private addBlasts(frame: Frame, now: number): void {
    for (let k = 0; k < frame.blasts.length; k += 4) {
      this.blips.push({
        x: frame.blasts[k]!,
        y: frame.blasts[k + 1]!,
        r: frame.blasts[k + 2]!,
        color: TEAM_COLORS[frame.blasts[k + 3] as 0 | 1],
        born: now,
        blast: true,
      });
    }
  }

  /** Converts a point in host-element pixels to world units, or null if it's off the battlefield. */
  screenToWorld(sx: number, sy: number): { x: number; y: number } | null {
    const f = this.curr;
    if (!f) return null;
    const x = (sx - this.world.x) / this.scale;
    const y = (sy - this.world.y) / this.scale;
    return x >= 0 && y >= 0 && x <= f.width && y <= f.height ? { x, y } : null;
  }

  /** Shows a translucent preview of the selected ship under the pointer (null hides it). */
  setGhost(classId: ShipClassId | null, sx = 0, sy = 0): void {
    const p = classId ? this.screenToWorld(sx, sy) : null;
    if (!classId || !p) {
      this.ghost.visible = false;
      return;
    }
    const c = SHIP_CLASS_IDS.indexOf(classId);
    this.ghost.texture = this.ghostTextures[c]!;
    this.ghost.anchor.set(...this.ghostAnchors[c]!);
    this.ghost.position.set(p.x, p.y);
    this.ghost.visible = true;
  }

  private render(): void {
    const f = this.curr;
    if (!f) return;
    const now = performance.now();

    // Fit the battlefield into the canvas, centered.
    const sw = this.app.screen.width, sh = this.app.screen.height;
    this.scale = Math.min(sw / f.width, sh / f.height);
    this.world.scale.set(this.scale);
    this.world.position.set((sw - f.width * this.scale) / 2, (sh - f.height * this.scale) / 2);

    this.border.clear().rect(0, 0, f.width, f.height).stroke({ width: 1 / this.scale, color: 0xffffff, alpha: 0.35 });

    // Ships, interpolated between the previous and current frame.
    const t = Math.min(1, (now - this.currAt) / TICK_MS);
    const p = this.prev;
    if (this.interp.length < f.count * 2) this.interp = new Float32Array(Math.max(f.count * 2, this.interp.length * 2));
    for (let i = 0; i < f.count; i++) {
      let x = f.pos[i * 4]!, y = f.pos[i * 4 + 1]!;
      if (p && i < p.count && p.alive[i]) {
        x = p.pos[i * 4]! + (x - p.pos[i * 4]!) * t;
        y = p.pos[i * 4 + 1]! + (y - p.pos[i * 4 + 1]!) * t;
      }
      this.interp[i * 2] = x;
      this.interp[i * 2 + 1] = y;

      const s = this.sprite(i, f.cls[i]!, f.team[i]!);
      s.visible = f.alive[i] === 1;
      if (!s.visible) continue;
      s.position.set(x, y);
      s.rotation = Math.atan2(f.pos[i * 4 + 2]!, -f.pos[i * 4 + 3]!); // models point up (-y)
    }

    // Effects.
    const g = this.fx.clear();
    const lw = 1 / this.scale;
    this.beams = this.beams.filter((b) => now - b.born < BEAM_LIFE_MS && b.from < f.count && b.to < f.count);
    for (const b of this.beams) {
      const a = 1 - (now - b.born) / BEAM_LIFE_MS;
      g.moveTo(this.interp[b.from * 2]!, this.interp[b.from * 2 + 1]!)
        .lineTo(this.interp[b.to * 2]!, this.interp[b.to * 2 + 1]!)
        .stroke({ width: lw * b.width, color: TEAM_COLORS[f.team[b.from] as 0 | 1], alpha: 0.85 * a });
    }
    // Missiles: a dot with a short tail, extrapolated along their velocity between frames.
    const ahead = Math.min(1, (now - this.currAt) / TICK_MS);
    for (let m = 0; m < f.missiles.length; m += 5) {
      const vx = f.missiles[m + 2]!, vy = f.missiles[m + 3]!;
      const x = f.missiles[m]! + vx * ahead, y = f.missiles[m + 1]! + vy * ahead;
      const color = TEAM_COLORS[f.missiles[m + 4] as 0 | 1];
      g.moveTo(x - vx * 2.2, y - vy * 2.2).lineTo(x, y).stroke({ width: lw * 1.2, color, alpha: 0.55 });
      g.circle(x, y, 1.6).fill({ color });
    }

    this.blips = this.blips.filter((b) => now - b.born < BLIP_LIFE_MS);
    for (const b of this.blips) {
      const k = (now - b.born) / BLIP_LIFE_MS;
      const fade = 1 - k;
      if (b.blast) {
        g.circle(b.x, b.y, b.r * (0.4 + k * 0.6)).fill({ color: b.color, alpha: fade * 0.18 }).stroke({ width: lw, color: b.color, alpha: fade * 0.8 });
        continue;
      }
      g.circle(b.x, b.y, b.r * (1 + k * 2.5)).stroke({ width: lw * 1.5, color: b.color, alpha: fade });
      g.circle(b.x, b.y, b.r * 1.3 * fade).fill({ color: 0xffffff, alpha: fade * 0.9 });
    }
  }

  private sprite(i: number, cls: number, team: number): Sprite {
    let s = this.sprites[i];
    if (!s) {
      s = new Sprite(this.textures[cls]!);
      s.anchor.set(...this.anchors[cls]!);
      s.tint = TEAM_COLORS[team as 0 | 1];
      this.sprites[i] = s;
      this.ships.addChild(s);
    }
    return s;
  }

  destroy(): void {
    this.app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true });
  }
}
