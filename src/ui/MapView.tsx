import { useMemo, useState } from "react";
import { SQRT3 } from "../sim/arena";
import { bodyName, MATERIALS, STAR, type Body } from "../sim/bodies";
import { TICK_RATE } from "../sim/constants";
import { coordKey, edgeToward, hexCenter, neighbor, sameHex, type HexCoord } from "../sim/map";
import { FLEET_CLASS_IDS, SHIP_CLASSES, type FleetClassId } from "../sim/shipClasses";
import type { HexSummary, KnownHex, MoveCommand, WorldSummary } from "../sim/world";

type Props = {
  summary: WorldSummary;
  /** The hex the battle view shows (the flagship's, or the last one it was in). */
  shown: HexCoord;
  onMove: (from: HexCoord, dest: HexCoord, ships: MoveCommand["ships"]) => void;
  onRecall: (from: HexCoord) => void;
  onRecover: (at: HexCoord) => void;
  onRefine: (at: HexCoord, material: number) => void;
  /** Debug: drop a bot fleet into a hex. */
  onDebugBots: (at: HexCoord) => void;
  onClose: () => void;
};

const label = (at: HexCoord) => `${at.q}, ${at.r}`;

/** A pointy-top hexagon of this size (centre to vertex) around (x, y), as SVG points. */
function hexPoints(x: number, y: number, size: number): string {
  const h = (SQRT3 / 2) * size;
  return [
    [x, y - size], [x + h, y - size / 2], [x + h, y + size / 2],
    [x, y + size], [x - h, y + size / 2], [x - h, y - size / 2],
  ].map(([px, py]) => `${px!.toFixed(3)},${py!.toFixed(3)}`).join(" ");
}

type Counts = Partial<Record<FleetClassId, number>>;

/** How many of each class, as "30 fighters, 10 rammers". */
function describeShips(counts: Counts): string {
  return FLEET_CLASS_IDS.map((id) => [counts[id] ?? 0, SHIP_CLASSES[id].name.toLowerCase()] as const)
    .filter(([n]) => n > 0)
    .map(([n, name]) => `${n} ${name}${n === 1 ? "" : "s"}`)
    .join(", ");
}

/** One line about a body: "rocky planet · 3,400 left · metals 70%, volatiles 12%". */
function describeBody(b: KnownHex["bodies"][number]): string {
  const left = Math.round(b.amount).toLocaleString("en-US");
  const pct = b.total > 0 ? Math.round((b.amount / b.total) * 100) : 0;
  if (b.kind === STAR) return `${bodyName(b)} · ${pct}% left`;
  const mix = b.mix
    .map((m, k) => [m, MATERIALS[k]!] as const)
    .filter(([m]) => m >= 0.05)
    .sort((p, q) => q[0] - p[0])
    .map(([m, name]) => `${name} ${Math.round(m * 100)}%`)
    .join(", ");
  return `${bodyName(b)} planet · ${left} left (${pct}%) · ${mix}`;
}

/** Small glyphs for a hex's bodies, in a row: a filled dot per star, a ring per planet. */
function BodyGlyphs({ bodies, x, y }: { bodies: Pick<Body, "kind" | "amount" | "total">[]; x: number; y: number }) {
  const step = 0.17;
  const x0 = x - ((bodies.length - 1) * step) / 2;
  return (
    <>
      {bodies.map((b, k) => {
        const spent = b.total > 0 && b.amount <= 0;
        return b.kind === STAR ? (
          <circle key={k} className={spent ? "map-body spent" : "map-body star"} cx={x0 + k * step} cy={y} r={0.055} />
        ) : (
          <circle key={k} className={spent ? "map-body spent" : "map-body planet"} cx={x0 + k * step} cy={y} r={0.045} />
        );
      })}
    </>
  );
}

/**
 * The strategic map, opened over the battle (the game pauses while it's open). Shows the hexes
 * where the player has ships, whether they're in contact, battles, the hexes the phase rule wants
 * left, and moves on their way. Select a hex in contact, choose how many of each class go, click a
 * neighbouring hex, and send(). The flagship isn't sent from here: it's flown across.
 */
export function MapView({ summary, shown, onMove, onRecall, onRecover, onRefine, onDebugBots, onClose }: Props) {
  const held = useMemo(() => new Map(summary.hexes.map((h) => [coordKey(h.at), h])), [summary]);
  const flagshipHex = summary.hexes.find((h) => h.flagship);
  const [selected, setSelected] = useState<HexCoord | null>(flagshipHex?.at ?? null);
  const sel: HexSummary | undefined = selected ? held.get(coordKey(selected)) : undefined;
  const [counts, setCounts] = useState<Counts>({ ...sel?.ships });
  const [dest, setDest] = useState<HexCoord | null>(null);
  const [log, setLog] = useState<string[]>([]);
  /** Refine targets chosen while the map is open (the summary only catches up when the game runs). */
  const [refining, setRefining] = useState<Record<string, number>>({});

  const phaseKeys = useMemo(() => new Set(summary.phaseHexes.map(coordKey)), [summary]);
  const known = useMemo(() => new Map(summary.known.map((k) => [coordKey(k.at), k])), [summary]);
  const selKnown = selected ? known.get(coordKey(selected)) : undefined;

  // Every hex worth drawing: the player's, the phase's, and the neighbours of those in contact.
  const cells = useMemo(() => {
    const out = new Map<string, HexCoord>();
    const add = (at: HexCoord) => out.set(coordKey(at), at);
    add(shown);
    for (const at of summary.phaseHexes) add(at);
    for (const k of summary.known) add(k.at);
    for (const h of summary.hexes) {
      add(h.at);
      if (h.connected) for (let k = 0; k < 6; k++) add(neighbor(h.at, k));
    }
    return [...out.values()];
  }, [summary, shown]);

  const viewBox = useMemo(() => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const at of cells) {
      const c = hexCenter(at, 1);
      minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x);
      minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
    }
    const pad = 1.3;
    return `${minX - pad} ${minY - pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`;
  }, [cells]);

  const select = (at: HexCoord | null) => {
    setSelected(at);
    setDest(null);
    const h = at ? held.get(coordKey(at)) : undefined;
    setCounts({ ...h?.ships });
  };

  const canSendFrom = !!sel?.connected && !!sel.ships && Object.values(sel.ships).some((n) => (n ?? 0) > 0);

  const onCell = (at: HexCoord) => {
    if (selected && canSendFrom && edgeToward(selected, at) >= 0) {
      setDest(dest && sameHex(dest, at) ? null : at);
      return;
    }
    if ((held.has(coordKey(at)) || known.has(coordKey(at))) && !(selected && sameHex(selected, at))) select(at);
    else select(null);
  };

  const send = () => {
    if (!selected || !dest || !sel?.ships) return;
    const ships: Counts = {};
    for (const id of FLEET_CLASS_IDS) {
      const n = Math.max(0, Math.min(sel.ships[id] ?? 0, Math.floor(counts[id] ?? 0)));
      if (n > 0) ships[id] = n;
    }
    if (Object.keys(ships).length === 0) return;
    onMove(selected, dest, ships);
    setLog((l) => [...l, `// sent ${describeShips(ships)} from ${label(selected)} to ${label(dest)}`]);
    setDest(null);
  };

  const recall = () => {
    if (!selected) return;
    onRecall(selected);
    setLog((l) => [...l, `// recalled the moves from ${label(selected)}`]);
  };

  const recover = (at: HexCoord) => {
    onRecover(at);
    setLog((l) => [...l, `// the flagship recovers in ${label(at)}`]);
  };

  const outbound = sel?.outbound?.reduce((a, b) => a + b, 0) ?? 0;
  // What sending the chosen ships would cost (ships already on their way pay nothing more, so this can overstate).
  const moveCost = summary.moveEnergy * FLEET_CLASS_IDS.reduce((sum, id) => sum + SHIP_CLASSES[id].mass * Math.max(0, counts[id] ?? 0), 0);
  const canPay = moveCost <= summary.stores.energy;

  const dropBots = () => {
    if (!selected) return;
    onDebugBots(selected);
    setLog((l) => [...l, `// debug: a bot fleet flies into ${label(selected)}`]);
  };

  return (
    <div className="world-map" role="dialog" aria-label="Map">
      <svg className="world-map-svg" viewBox={viewBox} preserveAspectRatio="xMidYMid meet">
        {cells.map((at) => {
          const key = coordKey(at);
          const h = held.get(key);
          const c = hexCenter(at, 1);
          const isSel = !!selected && sameHex(selected, at);
          const isDestOption = !!selected && canSendFrom && edgeToward(selected, at) >= 0;
          const isDest = !!dest && sameHex(dest, at);
          const cls = [
            "map-hex",
            h ? (h.connected ? "held" : "cut") : "",
            isSel ? "selected" : "",
            isDestOption ? "option" : "",
            isDest ? "dest" : "",
          ].filter(Boolean).join(" ");
          const total = h?.ships ? Object.values(h.ships).reduce((a, b) => a + (b ?? 0), 0) : 0;
          return (
            <g key={key} onClick={() => onCell(at)}>
              <polygon className={cls} points={hexPoints(c.x, c.y, 0.95)} />
              {phaseKeys.has(key) && <polygon className="map-hex-phase" points={hexPoints(c.x, c.y, 0.78)} />}
              <text className="map-coord" x={c.x} y={c.y - 0.52}>{label(at)}</text>
              {known.has(key) && <BodyGlyphs bodies={known.get(key)!.bodies} x={c.x} y={c.y - 0.3} />}
              {h && (
                h.connected ? (
                  <>
                    <text className="map-count" x={c.x} y={c.y + 0.1}>
                      {h.flagship ? "▲ " : ""}{total}
                    </text>
                    {(h.enemies ?? 0) > 0 && (
                      <text className={h.battle ? "map-enemy map-battle" : "map-enemy"} x={c.x} y={c.y + 0.42}>
                        {h.battle ? "! " : ""}vs {h.enemies}
                      </text>
                    )}
                  </>
                ) : (
                  <text className="map-cut" x={c.x} y={c.y + 0.08}>no contact</text>
                )
              )}
            </g>
          );
        })}
        {summary.hexes.map((h) =>
          (h.outbound ?? []).map((n, k) => {
            if (n === 0) return null;
            const a = hexCenter(h.at, 1), b = hexCenter(neighbor(h.at, k), 1);
            const dx = b.x - a.x, dy = b.y - a.y;
            const x1 = a.x + dx * 0.3, y1 = a.y + dy * 0.3, x2 = a.x + dx * 0.62, y2 = a.y + dy * 0.62;
            return (
              <g key={`${coordKey(h.at)}>${k}`} className="map-move">
                <line x1={x1} y1={y1} x2={x2} y2={y2} />
                <polygon points={`${x2 + dx * 0.08},${y2 + dy * 0.08} ${x2 - dy * 0.05},${y2 + dx * 0.05} ${x2 + dy * 0.05},${y2 - dx * 0.05}`} />
                <text x={(x1 + x2) / 2 - dy * 0.12} y={(y1 + y2) / 2 + dx * 0.12}>{n}</text>
              </g>
            );
          }),
        )}
      </svg>

      <div className="world-map-panel">
        <span className="world-map-title"># map · phase {summary.phase}</span>
        <span className="battle-note">// leave every dotted hex to advance the phase</span>

        {summary.recoverIn >= 0 && (
          <span className="battle-note">
            {summary.recoverIn > 0
              ? `// flagship lost: it can recover in ${Math.ceil(summary.recoverIn / TICK_RATE)} s (when the game runs)`
              : "// flagship lost: choose a hex where you have ships to recover it"}
          </span>
        )}

        {selected && (
          <div className="world-map-section">
            <span className="world-map-title"># hex {label(selected)}</span>
            {selKnown &&
              (selKnown.bodies.length === 0 ? (
                <span className="battle-note">// empty space</span>
              ) : (
                selKnown.bodies.map((b) => <span key={b.id} className="battle-note">// {describeBody(b)}</span>)
              ))}
            {!sel && <span className="battle-note">// none of your ships are here</span>}
          </div>
        )}
        {selected && sel && (
          <div className="world-map-section">
            {!sel.connected ? (
              <span className="battle-note">// cut off: no contact. its ships keep doing what they were doing.</span>
            ) : (
              <>
                <span className="battle-note">
                  // {describeShips(sel.ships!) || "no ships but the flagship"}
                  {sel.flagship ? " · flagship" : ""}
                  {(sel.energy ?? 0) > 0 ? ` · ${Math.floor(sel.energy!).toLocaleString("en-US")} energy stored` : ""}
                  {(sel.lowCharge ?? 0) > 0 ? ` · ${sel.lowCharge} recharging` : ""}
                  {(sel.depleted ?? 0) > 0 ? ` · ${sel.depleted} out of charge` : ""}
                  {(sel.enemies ?? 0) > 0 ? ` · ${sel.enemies} enemies` : ""}
                  {sel.battle ? " · battle" : ""}
                </span>
                <span className="battle-note">
                  //{" "}
                  {MATERIALS.map((m, k) => [m, Math.floor(sel.materials?.[k] ?? 0)] as const)
                    .filter(([, n]) => n > 0)
                    .map(([m, n]) => `${m} ${n.toLocaleString("en-US")}`)
                    .join(", ") || "no materials"}
                  {(sel.raw ?? 0) >= 1 ? ` · raw mix ${Math.floor(sel.raw!).toLocaleString("en-US")}` : ""}
                </span>
                {canSendFrom && (
                  <>
                    {FLEET_CLASS_IDS.filter((id) => (sel.ships![id] ?? 0) > 0).map((id) => {
                      const have = sel.ships![id] ?? 0;
                      return (
                        <label key={id} className="world-map-count">
                          <span>{SHIP_CLASSES[id].name}</span>
                          <input
                            type="number"
                            min={0}
                            max={have}
                            value={counts[id] ?? 0}
                            onChange={(e) =>
                              setCounts({ ...counts, [id]: Math.max(0, Math.min(have, Math.floor(Number(e.target.value) || 0))) })
                            }
                          />
                          <span className="battle-note">/ {have}</span>
                        </label>
                      );
                    })}
                    <span className="battle-note">
                      {dest
                        ? `// to ${label(dest)} · costs ${Math.ceil(moveCost).toLocaleString("en-US")} energy${canPay ? "" : " (not enough)"}`
                        : "// click a neighbouring hex to send them there"}
                    </span>
                  </>
                )}
                {sel.flagship && <span className="battle-note">// the flagship isn't sent: fly it across an edge</span>}
                {sel.refineTarget !== null && (
                  <>
                    <span className="battle-note">// refineries here make:</span>
                    <div className="world-map-choices">
                      {MATERIALS.map((m, k) => {
                        const current = refining[coordKey(selected)] ?? sel.refineTarget;
                        return (
                          <button
                            key={m}
                            type="button"
                            className="code-btn"
                            aria-pressed={current === k}
                            onClick={() => {
                              onRefine(selected, k);
                              setRefining((r) => ({ ...r, [coordKey(selected)]: k }));
                            }}
                          >
                            {m}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
                <div className="world-map-actions">
                  {canSendFrom && (
                    <button type="button" className="code-btn" onClick={send} disabled={!dest || !canPay}>
                      send()
                    </button>
                  )}
                  {outbound > 0 && (
                    <button type="button" className="code-btn" onClick={recall} title="Cancel the moves ordered from this hex">
                      recall()
                    </button>
                  )}
                </div>
              </>
            )}
            {summary.recoverIn === 0 && (
              <div className="world-map-actions">
                <button type="button" className="code-btn" onClick={() => recover(selected)}>
                  recover({label(selected)})
                </button>
              </div>
            )}
          </div>
        )}
        {selected && (
          <div className="world-map-actions">
            <button type="button" className="code-btn" onClick={dropBots} title="Debug: a random bot fleet flies into this hex">
              debug_bots()
            </button>
          </div>
        )}
        {!selected && <span className="battle-note">// click a hex to see what's there and what you have in it</span>}

        {log.length > 0 && (
          <div className="world-map-log">
            {log.map((line, i) => <span key={i} className="battle-note">{line}</span>)}
            <span className="battle-note">// orders take effect when the game resumes</span>
          </div>
        )}

        <div className="world-map-actions">
          <button type="button" className="code-btn" onClick={onClose} title="Close the map (M or Esc)">
            close()
          </button>
        </div>
      </div>
    </div>
  );
}
