import { Application, Container, Graphics, Rectangle, Sprite, Texture, TilingSprite } from "pixi.js";
import { SHIP_CLASS_IDS, SHIP_CLASSES, type ShipClassId } from "../sim/shipClasses";
import type { Frame } from "../worker/protocol";
import { modelBounds, SHIP_MODELS, UNIT_MODELS, type ShipModel } from "./shipModels";

/** Team colors: the player is white, the enemy grey (both read well on the red background). */
export const TEAM_COLORS = [0xffffff, 0x9a9aa6] as const;
const TEAM_CSS = ["#ffffff", "#9a9aa6"] as const;
/** Debris: a darker shade of the background red, so wreckage never reads as a ship. */
const DEBRIS_COLOR = 0x2a080c;
/** Expired debris fades out over this long. */
const DEBRIS_FADE_MS = 600;
/** Number of different shard shapes, and their radius in texture units. */
const DEBRIS_SHAPES = 8;
const DEBRIS_TEXTURE_R = 10;

const BEAM_LIFE_MS = 110;
const BLIP_LIFE_MS = 380;
const TEXTURE_RESOLUTION = 6;

/** Closest zoom, in screen pixels per world unit. The farthest zoom fits the whole map. */
const MAX_ZOOM = 3;
/** Below this zoom, ships stop shrinking so they stay visible as small glyphs. */
const MIN_SHIP_ZOOM = 0.4;
/** The map edge fades in within this many world units of a ship (or the placement cursor). */
const EDGE_REVEAL = 400;
/** The map edge is drawn in segments of this length, each with its own brightness. */
const EDGE_BIN = 50;
/** Keyboard panning speed, screen pixels per second. */
const KEY_PAN_SPEED = 900;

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

/** A layer of stars repeated across the sky. `depth` 1 is fixed to the map; lower drifts slower (parallax). */
interface StarLayer {
  sprite: TilingSprite;
  depth: number;
  alpha: number;
}

/**
 * Draws a battle with PixiJS from sim Frames. Owns no game state: it interpolates between the
 * last two frames, draws transient effects from frame events, and owns the camera and minimap.
 */
export class BattleRenderer {
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly border = new Graphics();
  private readonly debris = new Container();
  /** Chunk shapes: many-cornered, so they read as hull wreckage. */
  private chunkShapes: Texture[] = [];
  /** Debris sprites by sim index (sparse: removed pieces are deleted). */
  private readonly debrisSprites = new Map<number, Sprite>();
  /** World radius of each debris piece, so it can be rescaled when zooming out. */
  private readonly debrisRadius = new Map<number, number>();
  private debrisScale = 1;
  /** Expired debris sprites fading out. */
  private fading: { sprite: Sprite; born: number }[] = [];
  private readonly ships = new Container();
  private readonly fx = new Graphics();
  private readonly ghost = new Sprite();
  private stars: StarLayer[] = [];
  /** Per class: battlefield ship, and placement preview (the whole group). */
  private textures: Texture[] = [];
  private anchors: [number, number][] = [];
  private ghostTextures: Texture[] = [];
  private ghostAnchors: [number, number][] = [];
  private readonly sprites: Sprite[] = [];
  /** Class and team each sprite was made for (a slot can change hands after a deployment removal). */
  private readonly spriteKind: number[] = [];
  /** Remove tool: pointer position and pick radius in world units, or null when not in use. */
  private eraser: { x: number; y: number; r: number } | null = null;

  private prev: Frame | null = null;
  private curr: Frame | null = null;
  private currAt = 0;
  /** Interpolated x, y per ship for the current render. */
  private interp = new Float32Array(0);
  private beams: Beam[] = [];
  private blips: Blip[] = [];

  /** Camera: the world point at the center of the screen, and screen pixels per world unit. */
  private cam = { x: 0, y: 0, zoom: 1 };
  private camReady = false;
  private readonly keysHeld = new Set<string>();
  private minimap: HTMLCanvasElement | null = null;
  /** Per-segment brightness of each map edge: top, bottom, left, right. */
  private edges: Float32Array[] = [];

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

    this.stars = [
      { sprite: this.makeStarLayer(768, 110, 0.5, 1.0), depth: 0.55, alpha: 0.35 },
      { sprite: this.makeStarLayer(1024, 70, 0.8, 1.7), depth: 1, alpha: 0.7 },
    ];
    for (const layer of this.stars) this.app.stage.addChild(layer.sprite);

    this.ghost.visible = false;
    this.ghost.alpha = 0.45;
    // Chunks block shots, so keep them close to round and full-size: what you see is what blocks.
    for (let k = 0; k < DEBRIS_SHAPES; k++) this.chunkShapes.push(this.makeShard(7, 4, 0.82));
    this.world.addChild(this.border, this.debris, this.ships, this.fx, this.ghost);
    this.app.stage.addChild(this.world);
    this.app.ticker.add((ticker) => this.render(ticker.deltaMS));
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

  /**
   * A jagged shard: an irregular polygon of `minPoints` + up to `extra` - 1 more points, each
   * between `inner` and 1 of the full radius. Visual only, so unseeded randomness is fine.
   */
  private makeShard(minPoints: number, extra: number, inner: number): Texture {
    const g = new Graphics();
    const n = minPoints + Math.floor(Math.random() * extra);
    const pts: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = ((k + Math.random() * 0.6) / n) * Math.PI * 2;
      const r = DEBRIS_TEXTURE_R * (inner + Math.random() * (1 - inner));
      pts.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    g.poly(pts).fill(0xffffff);
    const R = DEBRIS_TEXTURE_R + 1;
    const tex = this.app.renderer.generateTexture({ target: g, frame: new Rectangle(-R, -R, R * 2, R * 2), resolution: TEXTURE_RESOLUTION, antialias: true });
    g.destroy();
    return tex;
  }

  /** A square tile of randomly scattered dots. Visual only, so unseeded randomness is fine. */
  private makeStarLayer(size: number, count: number, rMin: number, rMax: number): TilingSprite {
    const g = new Graphics();
    for (let k = 0; k < count; k++) {
      const r = rMin + Math.random() * (rMax - rMin);
      // Keep dots off the tile edges so they don't get clipped where tiles meet.
      g.circle(r + Math.random() * (size - 2 * r), r + Math.random() * (size - 2 * r), r).fill({
        color: 0xffffff,
        alpha: 0.4 + Math.random() * 0.6,
      });
    }
    const texture = this.app.renderer.generateTexture({ target: g, frame: new Rectangle(0, 0, size, size), resolution: 2 });
    g.destroy();
    return new TilingSprite({ texture, width: 1, height: 1 });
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
    for (let k = 0; k < frame.debrisAdded.length; k += 4) {
      const d = frame.debrisAdded[k]!;
      const r = frame.debrisAdded[k + 3]!;
      const s = new Sprite(this.chunkShapes[d % DEBRIS_SHAPES]!);
      s.anchor.set(0.5);
      s.tint = DEBRIS_COLOR;
      s.position.set(frame.debrisAdded[k + 1]!, frame.debrisAdded[k + 2]!);
      s.rotation = Math.random() * Math.PI * 2;
      s.scale.set((r / DEBRIS_TEXTURE_R) * this.debrisScale);
      this.debrisSprites.set(d, s);
      this.debrisRadius.set(d, r);
      this.debris.addChild(s);
    }
    for (const d of frame.debrisRemoved) {
      const s = this.debrisSprites.get(d);
      if (!s) continue;
      this.debrisSprites.delete(d);
      this.debrisRadius.delete(d);
      // A small grey puff where the piece broke up.
      this.blips.push({ x: s.x, y: s.y, r: 3, color: DEBRIS_COLOR, born: now, blast: true });
      s.destroy();
    }
    for (const d of frame.debrisExpired) {
      const s = this.debrisSprites.get(d);
      if (!s) continue;
      this.debrisSprites.delete(d);
      this.debrisRadius.delete(d);
      this.fading.push({ sprite: s, born: now });
    }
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

  // ---------- Camera ----------

  private get screenW(): number {
    return this.app.screen.width;
  }

  private get screenH(): number {
    return this.app.screen.height;
  }

  /** Farthest zoom: the whole map fits on screen with a small margin. */
  private minZoom(): number {
    const f = this.curr;
    if (!f) return 0.05;
    return Math.min(this.screenW / f.width, this.screenH / f.height) * 0.92;
  }

  /** Keeps the zoom in range and the view on the map; centers the map on any axis where it fits on screen. */
  private clampCamera(): void {
    const f = this.curr;
    if (!f) return;
    this.cam.zoom = Math.min(Math.max(this.cam.zoom, this.minZoom()), MAX_ZOOM);
    const clampAxis = (c: number, size: number, screen: number) => {
      const half = screen / 2 / this.cam.zoom;
      if (half * 2 >= size) return size / 2;
      const overscroll = half * 0.25; // let the edge of the map come a little way into view
      return Math.min(Math.max(c, half - overscroll), size - half + overscroll);
    };
    this.cam.x = clampAxis(this.cam.x, f.width, this.screenW);
    this.cam.y = clampAxis(this.cam.y, f.height, this.screenH);
  }

  /** Moves the view by a drag of (dx, dy) screen pixels. */
  panBy(dx: number, dy: number): void {
    this.cam.x -= dx / this.cam.zoom;
    this.cam.y -= dy / this.cam.zoom;
    this.clampCamera();
  }

  /** Zooms by `factor`, keeping the world point under screen point (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const before = this.screenToWorldRaw(sx, sy);
    this.cam.zoom *= factor;
    this.clampCamera();
    this.cam.x = before.x - (sx - this.screenW / 2) / this.cam.zoom;
    this.cam.y = before.y - (sy - this.screenH / 2) / this.cam.zoom;
    this.clampCamera();
  }

  centerOn(x: number, y: number): void {
    this.cam.x = x;
    this.cam.y = y;
    this.clampCamera();
  }

  /** Keyboard panning (WASD / arrows): the UI reports which keys are held. */
  setKeyHeld(key: string, held: boolean): void {
    if (held) this.keysHeld.add(key);
    else this.keysHeld.delete(key);
  }

  private screenToWorldRaw(sx: number, sy: number): { x: number; y: number } {
    return {
      x: this.cam.x + (sx - this.screenW / 2) / this.cam.zoom,
      y: this.cam.y + (sy - this.screenH / 2) / this.cam.zoom,
    };
  }

  /** Converts a point in host-element pixels to world units, or null if it's off the battlefield. */
  screenToWorld(sx: number, sy: number): { x: number; y: number } | null {
    const f = this.curr;
    if (!f) return null;
    const p = this.screenToWorldRaw(sx, sy);
    return p.x >= 0 && p.y >= 0 && p.x <= f.width && p.y <= f.height ? p : null;
  }

  // ---------- Minimap ----------

  /** Draws the whole map, all ships and the current view into this canvas every frame (null detaches). */
  attachMinimap(canvas: HTMLCanvasElement | null): void {
    this.minimap = canvas;
  }

  /** Converts a point in minimap CSS pixels to world units. */
  minimapToWorld(mx: number, my: number): { x: number; y: number } | null {
    const f = this.curr, c = this.minimap;
    if (!f || !c) return null;
    const { m, ox, oy } = this.minimapFit(c, f);
    return { x: (mx - ox) / m, y: (my - oy) / m };
  }

  private minimapFit(c: HTMLCanvasElement, f: Frame) {
    const cw = c.clientWidth, ch = c.clientHeight;
    const m = Math.min(cw / f.width, ch / f.height);
    return { m, ox: (cw - f.width * m) / 2, oy: (ch - f.height * m) / 2, cw, ch };
  }

  private drawMinimap(f: Frame): void {
    const c = this.minimap;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { m, ox, oy, cw, ch } = this.minimapFit(c, f);
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr);
      c.height = Math.round(ch * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    for (const team of [0, 1] as const) {
      ctx.fillStyle = TEAM_CSS[team];
      for (let i = 0; i < f.count; i++) {
        if (!f.alive[i] || f.team[i] !== team) continue;
        ctx.fillRect(ox + this.interp[i * 2]! * m - 1, oy + this.interp[i * 2 + 1]! * m - 1, 2, 2);
      }
    }

    // The part of the map currently on screen.
    const halfW = this.screenW / 2 / this.cam.zoom, halfH = this.screenH / 2 / this.cam.zoom;
    const x0 = Math.max(0, this.cam.x - halfW), y0 = Math.max(0, this.cam.y - halfH);
    const x1 = Math.min(f.width, this.cam.x + halfW), y1 = Math.min(f.height, this.cam.y + halfH);
    if (f.target) {
      const tx = ox + f.target.x * m, ty = oy + f.target.y * m;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(tx, ty, 3.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + x0 * m + 0.5, oy + y0 * m + 0.5, Math.max(1, (x1 - x0) * m - 1), Math.max(1, (y1 - y0) * m - 1));
  }

  // ---------- Placement preview ----------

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

  /** Shows the remove tool's pick ring under the pointer (screen px; null hides it). */
  setEraser(sx: number | null, sy = 0, radiusPx = 0): void {
    const p = sx === null ? null : this.screenToWorld(sx, sy);
    this.eraser = p ? { x: p.x, y: p.y, r: radiusPx / this.cam.zoom } : null;
  }

  /** Current zoom, screen pixels per world unit. */
  get zoom(): number {
    return this.cam.zoom;
  }

  // ---------- Frame ----------

  private render(deltaMS: number): void {
    const f = this.curr;
    if (!f) return;
    const now = performance.now();
    const sw = this.screenW, sh = this.screenH;

    if (!this.camReady) {
      this.cam = { x: f.width / 2, y: f.height / 2, zoom: 1 };
      this.camReady = true;
    }
    if (this.keysHeld.size > 0) {
      const step = (KEY_PAN_SPEED * deltaMS) / 1000;
      const k = this.keysHeld;
      const dx = (k.has("left") ? step : 0) - (k.has("right") ? step : 0);
      const dy = (k.has("up") ? step : 0) - (k.has("down") ? step : 0);
      this.panBy(dx, dy);
    }
    this.clampCamera(); // also handles window resizes
    const zoom = this.cam.zoom;
    this.world.scale.set(zoom);
    this.world.position.set(sw / 2 - this.cam.x * zoom, sh / 2 - this.cam.y * zoom);

    // Stars: tiles in screen space. Their offset follows the camera exactly (times depth, for
    // parallax), so panning reads as movement; their size is clamped so they stay small dots.
    const starFade = 0.5 + 0.5 * Math.min(1, Math.max(0, (zoom - 0.1) / 0.4));
    for (const layer of this.stars) {
      const s = layer.sprite;
      s.width = sw;
      s.height = sh;
      const move = zoom * layer.depth;
      s.tileScale.set(Math.min(Math.max(move, 0.5), 1.2));
      s.tilePosition.set(sw / 2 - this.cam.x * move, sh / 2 - this.cam.y * move);
      s.alpha = layer.alpha * starFade;
    }

    // Zoomed far out, draw ships (and their effects) larger than life so they stay visible.
    const shipScale = Math.max(1, MIN_SHIP_ZOOM / zoom);
    this.ghost.scale.set(shipScale);
    if (shipScale !== this.debrisScale) {
      this.debrisScale = shipScale;
      for (const [d, s] of this.debrisSprites) s.scale.set((this.debrisRadius.get(d)! / DEBRIS_TEXTURE_R) * shipScale);
    }

    this.fading = this.fading.filter(({ sprite, born }) => {
      const k = (now - born) / DEBRIS_FADE_MS;
      if (k >= 1) {
        sprite.destroy();
        return false;
      }
      sprite.alpha = 1 - k;
      return true;
    });

    // Ships, interpolated between the previous and current frame.
    const t = Math.min(1, (now - this.currAt) / f.tickMs);
    // After a deployment removal the same index can be a different ship: don't blend those.
    const p = this.prev && this.prev.rosterVersion === f.rosterVersion ? this.prev : null;
    if (this.interp.length < f.count * 2) this.interp = new Float32Array(Math.max(f.count * 2, this.interp.length * 2));
    for (let i = f.count; i < this.sprites.length; i++) this.sprites[i]!.visible = false;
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
      s.scale.set(shipScale);
      s.rotation = Math.atan2(f.pos[i * 4 + 2]!, -f.pos[i * 4 + 3]!); // models point up (-y)
    }

    this.drawBorder(f);

    // Effects. Line widths are in screen pixels.
    const g = this.fx.clear();
    const lw = 1 / zoom;
    if (f.target) this.drawTarget(g, f.target.x, f.target.y, zoom, now);
    if (this.eraser) {
      const e = this.eraser;
      g.circle(e.x, e.y, e.r).fill({ color: 0xffffff, alpha: 0.06 }).stroke({ width: lw, color: 0xffffff, alpha: 0.7 });
    }
    this.beams = this.beams.filter((b) => now - b.born < BEAM_LIFE_MS && b.from < f.count && b.to < f.count);
    for (const b of this.beams) {
      const a = 1 - (now - b.born) / BEAM_LIFE_MS;
      g.moveTo(this.interp[b.from * 2]!, this.interp[b.from * 2 + 1]!)
        .lineTo(this.interp[b.to * 2]!, this.interp[b.to * 2 + 1]!)
        .stroke({ width: lw * b.width, color: TEAM_COLORS[f.team[b.from] as 0 | 1], alpha: 0.85 * a });
    }
    // Missiles: a dot with a short tail, extrapolated along their velocity between frames.
    for (let m = 0; m < f.missiles.length; m += 5) {
      const vx = f.missiles[m + 2]!, vy = f.missiles[m + 3]!; // per tick, so t (in ticks) extrapolates
      const x = f.missiles[m]! + vx * t, y = f.missiles[m + 1]! + vy * t;
      const color = TEAM_COLORS[f.missiles[m + 4] as 0 | 1];
      g.moveTo(x - vx * 2.2 * shipScale, y - vy * 2.2 * shipScale).lineTo(x, y).stroke({ width: lw * 1.2, color, alpha: 0.55 });
      g.circle(x, y, 1.6 * shipScale).fill({ color });
    }

    this.blips = this.blips.filter((b) => now - b.born < BLIP_LIFE_MS);
    for (const b of this.blips) {
      const k = (now - b.born) / BLIP_LIFE_MS;
      const fade = 1 - k;
      if (b.blast) {
        g.circle(b.x, b.y, b.r * (0.4 + k * 0.6)).fill({ color: b.color, alpha: fade * 0.18 }).stroke({ width: lw, color: b.color, alpha: fade * 0.8 });
        continue;
      }
      const r = b.r * shipScale;
      g.circle(b.x, b.y, r * (1 + k * 2.5)).stroke({ width: lw * 1.5, color: b.color, alpha: fade });
      g.circle(b.x, b.y, r * 1.3 * fade).fill({ color: 0xffffff, alpha: fade * 0.9 });
    }

    this.drawMinimap(f);
  }

  /** The player's target point: a reticle of constant screen size with a slow pulse. */
  private drawTarget(g: Graphics, x: number, y: number, zoom: number, now: number): void {
    const px = 1 / zoom;
    const pulse = 0.5 + 0.5 * Math.sin(now / 320);
    const r = 11 * px;
    const color = 0xffffff;
    g.circle(x, y, r * (1.5 + pulse * 0.5)).stroke({ width: px, color, alpha: 0.25 + 0.2 * (1 - pulse) });
    g.circle(x, y, r).stroke({ width: px * 1.4, color, alpha: 0.9 });
    g.circle(x, y, 1.6 * px).fill({ color, alpha: 0.9 });
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      g.moveTo(x + dx * r * 0.45, y + dy * r * 0.45).lineTo(x + dx * r * 1.55, y + dy * r * 1.55);
    }
    g.stroke({ width: px * 1.4, color, alpha: 0.9 });
  }

  /**
   * The map edge is invisible except near ships (and the placement cursor): each edge is split
   * into segments whose brightness falls off with distance from the nearest ship.
   */
  private drawBorder(f: Frame): void {
    const w = f.width, h = f.height;
    if (this.edges.length === 0) {
      const nx = Math.ceil(w / EDGE_BIN), ny = Math.ceil(h / EDGE_BIN);
      this.edges = [new Float32Array(nx), new Float32Array(nx), new Float32Array(ny), new Float32Array(ny)];
    }
    const [top, bottom, left, right] = this.edges as [Float32Array, Float32Array, Float32Array, Float32Array];
    for (const e of this.edges) e.fill(0);

    // A point `perp` units from an edge, at position `along` it, lights nearby segments.
    const light = (bins: Float32Array, perp: number, along: number) => {
      if (perp >= EDGE_REVEAL) return;
      const k = 1 - Math.max(0, perp) / EDGE_REVEAL;
      const b0 = Math.max(0, Math.floor((along - EDGE_REVEAL) / EDGE_BIN));
      const b1 = Math.min(bins.length - 1, Math.floor((along + EDGE_REVEAL) / EDGE_BIN));
      for (let b = b0; b <= b1; b++) {
        const a = k * (1 - Math.abs((b + 0.5) * EDGE_BIN - along) / EDGE_REVEAL);
        if (a > bins[b]!) bins[b] = a;
      }
    };
    const reveal = (x: number, y: number) => {
      light(top, y, x);
      light(bottom, h - y, x);
      light(left, x, y);
      light(right, w - x, y);
    };
    for (let i = 0; i < f.count; i++) if (f.alive[i]) reveal(this.interp[i * 2]!, this.interp[i * 2 + 1]!);
    if (this.ghost.visible) reveal(this.ghost.x, this.ghost.y);

    const g = this.border.clear();
    const width = 1 / this.cam.zoom;
    const segments = (bins: Float32Array, fixed: number, horizontal: boolean, len: number) => {
      for (let b = 0; b < bins.length; b++) {
        const a = bins[b]!;
        if (a < 0.02) continue;
        const s0 = b * EDGE_BIN, s1 = Math.min(len, s0 + EDGE_BIN);
        if (horizontal) g.moveTo(s0, fixed).lineTo(s1, fixed);
        else g.moveTo(fixed, s0).lineTo(fixed, s1);
        g.stroke({ width, color: 0xffffff, alpha: 0.6 * a });
      }
    };
    segments(top, 0, true, w);
    segments(bottom, h, true, w);
    segments(left, 0, false, h);
    segments(right, w, false, h);
  }

  private sprite(i: number, cls: number, team: number): Sprite {
    let s = this.sprites[i];
    if (!s) {
      s = new Sprite();
      this.sprites[i] = s;
      this.spriteKind[i] = -1;
      this.ships.addChild(s);
    }
    const kind = cls * 2 + team;
    if (this.spriteKind[i] !== kind) {
      s.texture = this.textures[cls]!;
      s.anchor.set(...this.anchors[cls]!);
      s.tint = TEAM_COLORS[team as 0 | 1];
      this.spriteKind[i] = kind;
    }
    return s;
  }

  destroy(): void {
    this.minimap = null;
    this.app.destroy({ removeView: true }, { children: true, texture: true, textureSource: true });
  }
}
