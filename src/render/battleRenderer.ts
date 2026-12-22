import { Application, Container, Graphics, Rectangle, Sprite, Texture, TilingSprite } from "pixi.js";
import { STAR } from "../sim/bodies";
import { hexCenter, sameHex } from "../sim/map";
import { SHIP_CLASS_IDS, SHIP_CLASSES } from "../sim/shipClasses";
import type { Frame } from "../worker/protocol";
import { modelBounds, UNIT_MODELS, type ShipModel } from "./shipModels";

/** Team colors: the player is white, the enemy grey (both read well on the red background). */
export const TEAM_COLORS = [0xffffff, 0x9a9aa6] as const;
const TEAM_CSS = ["#ffffff", "#9a9aa6"] as const;
const BEAM_LIFE_MS = 110;
const BLIP_LIFE_MS = 380;
const TEXTURE_RESOLUTION = 6;

/** Closest zoom, in screen pixels per world unit. The farthest zoom fits the whole map. */
const MAX_ZOOM = 3;
/** Below this zoom, ships stop shrinking so they stay visible as small glyphs. */
const MIN_SHIP_ZOOM = 0.4;
/** The arena edge fades in within this many world units of a ship. */
const EDGE_REVEAL = 400;
/** The arena edge is drawn in segments of this length, each with its own brightness. */
const EDGE_BIN = 50;
/** A click this close to an enemy ship (screen pixels, beyond its hull) picks it. */
const PICK_SLOP_PX = 10;
/** Keyboard panning speed, screen pixels per second. */
const KEY_PAN_SPEED = 900;

/** Orders not yet taken up by the sim: a waypoint (null: cleared) and a marked slot (-1: cleared). */
export interface Intent {
  waypoint?: { x: number; y: number } | null;
  mark?: number;
}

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
  /** Ram hits: a small, quick ring with no white flash. */
  impact?: boolean;
  /** Exploding depots: `r` is half the blast's reach. */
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
  /** Stars and planets, drawn under everything else. */
  private readonly bodyLayer = new Graphics();
  private readonly ships = new Container();
  private readonly fx = new Graphics();
  private stars: StarLayer[] = [];
  /** Per class: the battlefield ship's texture and anchor. */
  private textures: Texture[] = [];
  private anchors: [number, number][] = [];
  private readonly sprites: Sprite[] = [];
  /** Class and team each sprite was made for. */
  private readonly spriteKind: number[] = [];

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
  /** The UI has freed the camera from the flagship (e.g. while paused). */
  private free = false;
  /** Orders the sim hasn't taken up yet, shown in place of the frame's (see setIntent). */
  private intent: Intent = {};
  private readonly keysHeld = new Set<string>();
  private minimap: HTMLCanvasElement | null = null;
  /** Per-segment brightness of each of the arena's six edges. */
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
    }

    this.stars = [
      { sprite: this.makeStarLayer(768, 110, 0.5, 1.0), depth: 0.55, alpha: 0.35 },
      { sprite: this.makeStarLayer(1024, 70, 0.8, 1.7), depth: 1, alpha: 0.7 },
    ];
    for (const layer of this.stars) this.app.stage.addChild(layer.sprite);

    this.world.addChild(this.bodyLayer, this.border, this.ships, this.fx);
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
    // A new hex: nothing to interpolate from, and the old hex's effects are gone.
    const moved = this.curr !== null && !sameHex(this.curr.hex, frame.hex);
    this.prev = moved ? null : this.curr;
    this.curr = frame;
    this.currAt = now;
    if (moved) {
      this.beams = [];
      this.blips = [];
    }

    for (let k = 0; k < frame.shots.length; k += 2) {
      const from = frame.shots[k]!;
      const attack = SHIP_CLASSES[SHIP_CLASS_IDS[frame.cls[from]!]!].attack;
      this.beams.push({ from, to: frame.shots[k + 1]!, born: now, width: 0.7 + (attack.kind === "none" ? 0 : attack.damage) * 0.1 });
    }
    for (let k = 0; k < frame.deaths.length; k += 4) {
      const id = SHIP_CLASS_IDS[frame.deaths[k + 2]!]!;
      this.blips.push({
        x: frame.deaths[k]!,
        y: frame.deaths[k + 1]!,
        r: Math.max(3, SHIP_CLASSES[id].radius),
        color: TEAM_COLORS[frame.deaths[k + 3] as 0 | 1],
        born: now,
      });
    }
    for (let k = 0; k < frame.blasts.length; k += 3) {
      this.blips.push({ x: frame.blasts[k]!, y: frame.blasts[k + 1]!, r: frame.blasts[k + 2]! / 2, color: 0xffffff, born: now, blast: true });
    }
    for (let k = 0; k < frame.rams.length; k += 2) {
      this.blips.push({ x: frame.rams[k]!, y: frame.rams[k + 1]!, r: 6, color: 0xffffff, born: now, impact: true });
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

  /**
   * Whether the camera is locked onto the player's flagship, keeping it at the centre of the
   * screen: while it's alive, unless the UI has freed the camera.
   */
  get following(): boolean {
    const f = this.curr;
    return !!f && !this.free && f.flagship >= 0 && f.alive[f.flagship] === 1;
  }

  /**
   * Shows a waypoint or mark the player has just ordered before the sim takes it up (at once,
   * even while paused). A field left undefined shows the frame's own.
   */
  setIntent(intent: Intent): void {
    this.intent = intent;
  }

  private shownWaypoint(f: Frame): { x: number; y: number } | null {
    return this.intent.waypoint !== undefined ? this.intent.waypoint : f.waypoint;
  }

  /** Slot of the marked enemy to draw, or -1. */
  private shownMark(f: Frame): number {
    const m = this.intent.mark !== undefined ? this.intent.mark : f.mark;
    return m >= 0 && m < f.count && f.alive[m] ? m : -1;
  }

  /** Frees the camera from the flagship (drag, keys and minimap pan it), or locks it back on. */
  setFree(free: boolean): void {
    this.free = free;
  }

  /**
   * Keeps the zoom in range and the view on the map; centers the map on any axis where it fits on
   * screen. While following the flagship, only the zoom is kept in range.
   */
  private clampCamera(): void {
    const f = this.curr;
    if (!f) return;
    this.cam.zoom = Math.min(Math.max(this.cam.zoom, this.minZoom()), MAX_ZOOM);
    if (this.following) return;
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
    if (this.following) return;
    this.cam.x -= dx / this.cam.zoom;
    this.cam.y -= dy / this.cam.zoom;
    this.clampCamera();
  }

  /** Zooms by `factor`, keeping the world point under screen point (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    if (this.following) {
      // The flagship stays at the centre.
      this.cam.zoom *= factor;
      this.clampCamera();
      return;
    }
    const before = this.screenToWorldRaw(sx, sy);
    this.cam.zoom *= factor;
    this.clampCamera();
    this.cam.x = before.x - (sx - this.screenW / 2) / this.cam.zoom;
    this.cam.y = before.y - (sy - this.screenH / 2) / this.cam.zoom;
    this.clampCamera();
  }

  centerOn(x: number, y: number): void {
    if (this.following) return;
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

    // The arena's outline.
    ctx.beginPath();
    hexVertices(f).forEach(([x, y], k) => (k === 0 ? ctx.moveTo(ox + x * m, oy + y * m) : ctx.lineTo(ox + x * m, oy + y * m)));
    ctx.closePath();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    for (const b of f.bodies) {
      ctx.beginPath();
      ctx.arc(ox + b.x * m, oy + b.y * m, Math.max(1.5, b.radius * m), 0, Math.PI * 2);
      if (b.kind === STAR) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.55)";
        ctx.fill();
      } else {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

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
    const mark = this.shownMark(f), waypoint = this.shownWaypoint(f);
    if (mark >= 0) {
      const mx = ox + this.interp[mark * 2]! * m, my = oy + this.interp[mark * 2 + 1]! * m;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.lineWidth = 1;
      ctx.strokeRect(mx - 3.5, my - 3.5, 7, 7);
    }
    if (waypoint) {
      const tx = ox + waypoint.x * m, ty = oy + waypoint.y * m;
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

  // ---------- Queries ----------

  /**
   * The enemy ship under screen point (sx, sy) in host pixels (the nearest one, within a few
   * pixels of its hull), or -1.
   */
  pickEnemy(sx: number, sy: number): number {
    const f = this.curr;
    if (!f) return -1;
    const p = this.screenToWorldRaw(sx, sy);
    const shipScale = Math.max(1, MIN_SHIP_ZOOM / this.cam.zoom);
    let best = -1, bestD = Infinity;
    for (let i = 0; i < f.count; i++) {
      if (!f.alive[i] || f.team[i] === 0) continue;
      const d = Math.hypot(this.interp[i * 2]! - p.x, this.interp[i * 2 + 1]! - p.y);
      const reach = SHIP_CLASSES[SHIP_CLASS_IDS[f.cls[i]!]!].radius * shipScale + PICK_SLOP_PX / this.cam.zoom;
      if (d <= reach && d < bestD) {
        best = i;
        bestD = d;
      }
    }
    return best;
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
    if (this.following) {
      const i = f.flagship;
      const pt = this.lerpPos(i, (now - this.currAt) / f.tickMs);
      this.cam.x = pt[0]!;
      this.cam.y = pt[1]!;
    } else if (this.keysHeld.size > 0) {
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
    // They're laid out over the whole map, so crossing into the next hex doesn't jump them.
    const starFade = 0.5 + 0.5 * Math.min(1, Math.max(0, (zoom - 0.1) / 0.4));
    const origin = hexCenter(f.hex, f.radius);
    const skyX = this.cam.x + origin.x, skyY = this.cam.y + origin.y;
    for (const layer of this.stars) {
      const s = layer.sprite;
      s.width = sw;
      s.height = sh;
      const move = zoom * layer.depth;
      s.tileScale.set(Math.min(Math.max(move, 0.5), 1.2));
      s.tilePosition.set(sw / 2 - skyX * move, sh / 2 - skyY * move);
      s.alpha = layer.alpha * starFade;
    }

    // Zoomed far out, draw ships (and their effects) larger than life so they stay visible.
    const shipScale = Math.max(1, MIN_SHIP_ZOOM / zoom);

    // Ships, interpolated between the previous and current frame.
    const t = Math.min(1, (now - this.currAt) / f.tickMs);
    if (this.interp.length < f.count * 2) this.interp = new Float32Array(Math.max(f.count * 2, this.interp.length * 2));
    for (let i = f.count; i < this.sprites.length; i++) this.sprites[i]!.visible = false;
    for (let i = 0; i < f.count; i++) {
      const pt = this.lerpPos(i, t);
      const x = pt[0]!, y = pt[1]!;
      this.interp[i * 2] = x;
      this.interp[i * 2 + 1] = y;

      const s = this.sprite(i, f.cls[i]!, f.team[i]!);
      s.visible = f.alive[i] === 1;
      if (!s.visible) continue;
      s.position.set(x, y);
      s.scale.set(shipScale);
      s.rotation = Math.atan2(f.pos[i * 4 + 2]!, -f.pos[i * 4 + 3]!); // models point up (-y)
      // Ships fade as their charge runs low, and go dim when it's gone.
      const charge = f.charge[i]! / 255;
      s.alpha = charge <= 0 ? 0.3 : 0.55 + 0.45 * Math.min(1, charge / 0.3);
    }

    this.drawBodies(f);
    this.drawBorder(f);

    // Effects. Line widths are in screen pixels.
    const g = this.fx.clear();
    const lw = 1 / zoom;
    const waypoint = this.shownWaypoint(f), mark = this.shownMark(f);
    if (waypoint) this.drawWaypoint(g, waypoint.x, waypoint.y, zoom, now);
    if (mark >= 0) {
      const r = SHIP_CLASSES[SHIP_CLASS_IDS[f.cls[mark]!]!].radius * shipScale;
      this.drawMark(g, this.interp[mark * 2]!, this.interp[mark * 2 + 1]!, r, zoom, now);
    }
    this.beams = this.beams.filter((b) => now - b.born < BEAM_LIFE_MS && b.from < f.count && b.to < f.count);
    for (const b of this.beams) {
      const a = 1 - (now - b.born) / BEAM_LIFE_MS;
      g.moveTo(this.interp[b.from * 2]!, this.interp[b.from * 2 + 1]!)
        .lineTo(this.interp[b.to * 2]!, this.interp[b.to * 2 + 1]!)
        .stroke({ width: lw * b.width, color: TEAM_COLORS[f.team[b.from] as 0 | 1], alpha: 0.85 * a });
    }
    this.blips = this.blips.filter((b) => now - b.born < BLIP_LIFE_MS);
    for (const b of this.blips) {
      const k = (now - b.born) / BLIP_LIFE_MS;
      const fade = 1 - k;
      if (b.blast) {
        // Exploding volatiles: a wide flash and a ring out to the blast's reach (not scaled up when zoomed out).
        g.circle(b.x, b.y, b.r * 2 * (0.4 + 0.6 * k)).stroke({ width: lw * 2, color: b.color, alpha: fade });
        g.circle(b.x, b.y, b.r * fade).fill({ color: 0xffffff, alpha: fade * 0.5 });
        continue;
      }
      if (b.impact) {
        g.circle(b.x, b.y, b.r * shipScale * (0.5 + k)).stroke({ width: lw, color: b.color, alpha: fade * 0.8 });
        continue;
      }
      const r = b.r * shipScale;
      g.circle(b.x, b.y, r * (1 + k * 2.5)).stroke({ width: lw * 1.5, color: b.color, alpha: fade });
      g.circle(b.x, b.y, r * 1.3 * fade).fill({ color: 0xffffff, alpha: fade * 0.9 });
    }

    this.drawMinimap(f);
  }

  private readonly lerpOut = [0, 0];

  /**
   * Ship i's position a fraction t (clamped to 1) of the way from the previous frame to the
   * current one (if the same ship was in that slot then). Returns a shared buffer, overwritten
   * by the next call.
   */
  private lerpPos(i: number, t: number): number[] {
    const f = this.curr!, p = this.prev, out = this.lerpOut;
    const x = f.pos[i * 4]!, y = f.pos[i * 4 + 1]!;
    if (!p || i >= p.count || !p.alive[i] || p.gid[i] !== f.gid[i]) {
      out[0] = x;
      out[1] = y;
    } else {
      const k = Math.min(1, t);
      out[0] = p.pos[i * 4]! + (x - p.pos[i * 4]!) * k;
      out[1] = p.pos[i * 4 + 1]! + (y - p.pos[i * 4 + 1]!) * k;
    }
    return out;
  }

  /** The marked enemy: four corner brackets around its hull, slowly breathing in and out. */
  private drawMark(g: Graphics, x: number, y: number, hull: number, zoom: number, now: number): void {
    const px = 1 / zoom;
    const pulse = 0.5 + 0.5 * Math.sin(now / 260);
    const h = hull + (7 + pulse * 3) * px; // half the bracket box
    const arm = Math.max(4 * px, h * 0.45);
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      const cx = x + sx * h, cy = y + sy * h;
      g.moveTo(cx - sx * arm, cy).lineTo(cx, cy).lineTo(cx, cy - sy * arm);
    }
    g.stroke({ width: px * 1.4, color: 0xffffff, alpha: 0.95 });
  }

  /** The player's waypoint: a reticle of constant screen size with a slow pulse. */
  private drawWaypoint(g: Graphics, x: number, y: number, zoom: number, now: number): void {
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
   * The arena edge is invisible except near ships: each of the six edges is split into segments
   * whose brightness falls off with distance from the nearest ship.
   */
  /**
   * Stars glow, dimming as they're harvested; planets are faint discs with a thin arc around them
   * showing how much is left.
   */
  private drawBodies(f: Frame): void {
    const g = this.bodyLayer.clear();
    const lw = 1 / this.cam.zoom;
    for (const b of f.bodies) {
      const left = b.total > 0 ? Math.max(0, b.amount / b.total) : 0;
      if (b.kind === STAR) {
        const glow = 0.25 + 0.75 * left;
        g.circle(b.x, b.y, b.radius * 3).fill({ color: 0xffffff, alpha: 0.03 * glow });
        g.circle(b.x, b.y, b.radius * 2).fill({ color: 0xffffff, alpha: 0.06 * glow });
        g.circle(b.x, b.y, b.radius * 1.35).fill({ color: 0xffffff, alpha: 0.12 * glow });
        g.circle(b.x, b.y, b.radius).fill({ color: 0xffffff, alpha: 0.2 + 0.7 * left });
      } else {
        g.circle(b.x, b.y, b.radius).fill({ color: 0xffffff, alpha: 0.07 }).stroke({ width: lw, color: 0xffffff, alpha: 0.45 });
        if (left > 0) {
          const r = b.radius + 6 * lw;
          g.moveTo(b.x, b.y - r).arc(b.x, b.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left).stroke({ width: lw, color: 0xffffff, alpha: 0.3 });
        }
      }
    }
  }

  private drawBorder(f: Frame): void {
    const verts = hexVertices(f);
    const cx = f.width / 2, cy = f.height / 2, apothem = f.width / 2, R = f.radius;
    if (this.edges.length === 0) {
      const bins = Math.ceil(R / EDGE_BIN);
      this.edges = Array.from({ length: 6 }, () => new Float32Array(bins));
    }
    for (const e of this.edges) e.fill(0);

    // Per edge: start vertex, unit vector along it, outward unit normal.
    const geo = this.edges.map((_, k) => {
      const [x0, y0] = verts[k]!, [x1, y1] = verts[(k + 1) % 6]!;
      const ux = (x1 - x0) / R, uy = (y1 - y0) / R;
      const mx = (x0 + x1) / 2 - cx, my = (y0 + y1) / 2 - cy;
      return { x0, y0, ux, uy, nx: mx / apothem, ny: my / apothem };
    });

    // A ship `perp` units from an edge, at position `along` it, lights nearby segments.
    const light = (bins: Float32Array, perp: number, along: number) => {
      const k = 1 - Math.max(0, perp) / EDGE_REVEAL;
      const b0 = Math.max(0, Math.floor((along - EDGE_REVEAL) / EDGE_BIN));
      const b1 = Math.min(bins.length - 1, Math.floor((along + EDGE_REVEAL) / EDGE_BIN));
      for (let b = b0; b <= b1; b++) {
        const a = k * (1 - Math.abs((b + 0.5) * EDGE_BIN - along) / EDGE_REVEAL);
        if (a > bins[b]!) bins[b] = a;
      }
    };
    for (let i = 0; i < f.count; i++) {
      if (!f.alive[i]) continue;
      const px = this.interp[i * 2]!, py = this.interp[i * 2 + 1]!;
      geo.forEach((e, k) => {
        const perp = apothem - ((px - cx) * e.nx + (py - cy) * e.ny);
        if (perp < EDGE_REVEAL) light(this.edges[k]!, perp, (px - e.x0) * e.ux + (py - e.y0) * e.uy);
      });
    }

    const g = this.border.clear();
    const width = 1 / this.cam.zoom;
    geo.forEach((e, k) => {
      const bins = this.edges[k]!;
      for (let b = 0; b < bins.length; b++) {
        const a = bins[b]!;
        if (a < 0.02) continue;
        const s0 = b * EDGE_BIN, s1 = Math.min(R, s0 + EDGE_BIN);
        g.moveTo(e.x0 + e.ux * s0, e.y0 + e.uy * s0).lineTo(e.x0 + e.ux * s1, e.y0 + e.uy * s1);
        g.stroke({ width, color: 0xffffff, alpha: 0.6 * a });
      }
    });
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

/** The arena's six corners, clockwise from the top (pointy-top hexagon centred in the frame's box). */
function hexVertices(f: Frame): [number, number][] {
  const cx = f.width / 2, cy = f.height / 2, a = f.width / 2, R = f.radius;
  return [
    [cx, cy - R],
    [cx + a, cy - R / 2],
    [cx + a, cy + R / 2],
    [cx, cy + R],
    [cx - a, cy + R / 2],
    [cx - a, cy - R / 2],
  ];
}
