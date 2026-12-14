import { useCallback, useState } from "react";
import { fleetShipCount, type Fleet } from "../sim/fleet";
import type { StructureId } from "./system/layout";
import { Starfield } from "./system/Starfield";
import { StructureDialog } from "./system/StructureDialog";
import { SystemView } from "./system/SystemView";

type Props = {
  fleet: Fleet;
  onFleet: () => void;
  onBattle: () => void;
};

/** The landing page: the player's home star system. Clicking a structure opens its dialog. */
export function HomeScreen({ fleet, onFleet, onBattle }: Props) {
  const [selected, setSelected] = useState<StructureId | null>(null);
  const close = useCallback(() => setSelected(null), []);
  const ships = fleetShipCount(fleet);

  return (
    <main className="system">
      <Starfield />
      <SystemView fleet={fleet} dimmed={selected !== null} onSelect={setSelected} />

      <div className="system-readout" aria-hidden="true">
        <p># home system</p>
        <p>// {ships} ships in orbit · select a structure</p>
      </div>

      {selected && <StructureDialog id={selected} fleet={fleet} onClose={close} onBattle={onBattle} onFleet={onFleet} />}
    </main>
  );
}
