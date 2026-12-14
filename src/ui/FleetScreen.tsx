import { useEffect, useState } from "react";
import { fleetCost, fleetShipCount, maxCount, POINT_CAP, type Fleet } from "../sim/fleet";
import { SHIP_CLASSES, SHIP_CLASS_IDS, type ShipClass, type ShipClassId } from "../sim/shipClasses";
import { ShipGlyph } from "./ShipGlyph";
import { useHoldRepeat } from "./useHoldRepeat";

type Props = {
  fleet: Fleet;
  onSetCount: (id: ShipClassId, count: number) => void;
  onAdjust: (id: ShipClassId, delta: number) => void;
  onClear: () => void;
  onBack: () => void;
};

export function FleetScreen({ fleet, onSetCount, onAdjust, onClear, onBack }: Props) {
  const used = fleetCost(fleet);

  return (
    <div className="screen">
      <header className="screen-header">
        <button type="button" className="pill" onClick={onBack}>
          ← Home
        </button>
        <h1 className="screen-label">My Fleet</h1>
      </header>

      <main className="fleet">
        <PointsMeter used={used} cap={POINT_CAP} ships={fleetShipCount(fleet)} />

        <aside className="fleet-side">
          <FleetPreview fleet={fleet} />
        </aside>

        <ul className="ship-list">
          {SHIP_CLASS_IDS.map((id) => (
            <ShipRow
              key={id}
              ship={SHIP_CLASSES[id]}
              count={fleet[id]}
              max={maxCount(fleet, id)}
              onSetCount={(n) => onSetCount(id, n)}
              onAdjust={(d) => onAdjust(id, d)}
            />
          ))}
        </ul>

        <div className="fleet-footer">
          <button type="button" className="pill pill-quiet" onClick={onClear} disabled={used === 0}>
            Clear fleet
          </button>
        </div>
      </main>
    </div>
  );
}

function PointsMeter({ used, cap, ships }: { used: number; cap: number; ships: number }) {
  return (
    <section className="points" aria-label="Points">
      <div className="points-row">
        <span className="points-value">
          <strong>{used}</strong> / {cap} pts
        </span>
        <span className="points-meta">
          {cap - used} left · {ships} ships
        </span>
      </div>
      <div className="points-bar" role="meter" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={used} aria-label="Points used">
        <div className="points-fill" style={{ width: `${(used / cap) * 100}%` }} />
      </div>
    </section>
  );
}

/** Every ship in the fleet at true relative size, biggest first. */
function FleetPreview({ fleet }: { fleet: Fleet }) {
  const order = [...SHIP_CLASS_IDS].sort((p, q) => SHIP_CLASSES[q].radius - SHIP_CLASSES[p].radius);
  const glyphs = order.flatMap((id) =>
    Array.from({ length: fleet[id] }, (_, i) => <ShipGlyph key={`${id}-${i}`} classId={id} scale={1.4} className="preview-ship" />),
  );

  return (
    <section className="preview" aria-label="Fleet preview">
      {glyphs.length > 0 ? glyphs : <p className="preview-empty">No ships yet</p>}
    </section>
  );
}

type RowProps = {
  ship: ShipClass;
  count: number;
  max: number;
  onSetCount: (n: number) => void;
  onAdjust: (delta: number) => void;
};

function ShipRow({ ship, count, max, onSetCount, onAdjust }: RowProps) {
  const minus = useHoldRepeat(() => onAdjust(-1));
  const plus = useHoldRepeat(() => onAdjust(1));
  const a = ship.attack;

  return (
    <li className="ship">
      <div className="ship-model">
        <ShipGlyph classId={ship.id} scale={3} />
      </div>

      <div className="ship-info">
        <div className="ship-heading">
          <h2 className="ship-name">{ship.name}</h2>
          <span className="ship-role">{ship.role}</span>
          <span className="ship-cost">{ship.cost} pts</span>
        </div>
        <p className="ship-desc">{ship.description}</p>
        <dl className="ship-stats">
          <Stat label="Health" value={ship.groupSize > 1 ? `${ship.health} ×${ship.groupSize}` : ship.health} />
          <Stat label="Speed" value={ship.speed} />
          <Stat label="Attack" value={a.kind === "ram" ? "Ram" : a.kind === "laser" ? "Laser" : "Missile"} />
          <Stat label="Damage" value={a.damage} />
          <Stat label="Range" value={a.kind === "ram" ? "Contact" : a.range} />
          {a.kind !== "ram" && <Stat label="Fire rate" value={`${+(1 / a.cooldown).toFixed(1)}/s`} />}
          {a.kind === "missile" && <Stat label="Splash" value={a.splash} />}
        </dl>
      </div>

      <div className="ship-count">
        <div className="stepper">
          <button type="button" className="step" aria-label={`Remove one ${ship.name}`} disabled={count <= 0} {...minus}>
            −
          </button>
          <CountInput value={count} label={`${ship.name} count`} onCommit={onSetCount} />
          <button type="button" className="step" aria-label={`Add one ${ship.name}`} disabled={count >= max} {...plus}>
            +
          </button>
        </div>
        <span className="ship-subtotal">
          {ship.groupSize > 1 ? `${count * ship.groupSize} drones · ` : ""}
          {count * ship.cost} pts
        </span>
      </div>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/** Editable count. Commits on Enter or blur; the fleet clamps it to what points allow. */
function CountInput({ value, label, onCommit }: { value: number; label: string; onCommit: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = parseInt(draft, 10);
    if (Number.isNaN(n)) setDraft(String(value));
    else {
      onCommit(n);
      setDraft(String(value)); // replaced by the clamped value via the effect if it changed
    }
  };

  return (
    <input
      className="count"
      type="text"
      inputMode="numeric"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 4))}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      onFocus={(e) => e.currentTarget.select()}
    />
  );
}
