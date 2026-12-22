import { fleetCost, fleetShipCount, POINT_CAP, type Fleet } from "../../sim/fleet";
import { FLEET_CLASS_IDS } from "../../sim/shipClasses";
import { ShipGlyph } from "../ShipGlyph";
import { Comment, Readout, TerminalDialog } from "../TerminalDialog";
import type { BaseLayout, BuildingType } from "../../base/baseLayout";
import { shipCountLabel, STRUCTURE_NAMES, type StructureId } from "./layout";

type Props = {
  id: StructureId;
  fleet: Fleet;
  layout: BaseLayout;
  onClose: () => void;
  onBattle: () => void;
  onFleet: () => void;
};

/** Placeholder dialogs for each structure. Content comes later; the actions that exist work. */
export function StructureDialog({ id, fleet, layout, onClose, onBattle, onFleet }: Props) {
  const title = STRUCTURE_NAMES[id];
  const ships = fleetShipCount(fleet);
  const count = (type: BuildingType) => layout.filter((b) => b.type === type).length;
  const fleetLine = `${ships} ships · ${fleetCost(fleet)} / ${POINT_CAP} pts`;

  switch (id) {
    case "hq":
      return (
        <TerminalDialog
          title={title}
          onClose={onClose}
          actions={[
            {
              name: "launch_battle",
              run: () => {
                if (ships === 0) return ["// your fleet is empty: build ships at the construction facility first"];
                onBattle();
              },
            },
            { name: "view_records" },
          ]}
        >
          <Comment>command center of your empire. battles are launched from here.</Comment>
          <Readout rows={[["fleet", fleetLine], ["record", "—"], ["rank", "—"]]} />
        </TerminalDialog>
      );

    case "shipyard":
      return (
        <TerminalDialog
          title={title}
          onClose={onClose}
          actions={[{ name: "edit_fleet", run: () => void onFleet() }, { name: "prototype_hull" }]}
        >
          <Comment>ships are built and prototyped here.</Comment>
          <Readout rows={[["fleet", fleetLine], ["build queue", "empty"], ["prototypes", "—"]]} />
        </TerminalDialog>
      );

    case "lab":
      return (
        <TerminalDialog title={title} onClose={onClose} actions={[{ name: "edit_doctrine" }, { name: "new_behavior" }]}>
          <Comment>program how your ships behave in battle: fleet doctrine, squadron behaviors and ship roles.</Comment>
          <Readout rows={[["doctrines", "—"], ["behaviors", "—"], ["roles", "—"]]} />
        </TerminalDialog>
      );

    case "solar":
      return (
        <TerminalDialog title={title} onClose={onClose} actions={[{ name: "add_panel" }]}>
          <Comment>harvests light from your star and feeds the batteries.</Comment>
          <Readout rows={[["panels", count("solar")], ["output", "—"]]} />
        </TerminalDialog>
      );

    case "batteries":
      return (
        <TerminalDialog title={title} onClose={onClose} actions={[{ name: "add_battery" }]}>
          <Comment>stores energy collected by the solar panels.</Comment>
          <Readout rows={[["banks", count("batteries")], ["charge", "—"], ["capacity", "—"]]} />
        </TerminalDialog>
      );

    case "storage":
      return (
        <TerminalDialog title={title} onClose={onClose} actions={[{ name: "view_inventory" }]}>
          <Comment>holds the materials used for construction.</Comment>
          <Readout rows={[["depots", count("storage")], ["materials", "—"], ["capacity", "—"]]} />
        </TerminalDialog>
      );

    case "fleet":
      return (
        <TerminalDialog title={title} onClose={onClose} actions={[{ name: "edit_fleet", run: () => void onFleet() }]}>
          <Comment>every ship you own, holding orbit around your star.</Comment>
          <Readout rows={[["total", fleetLine]]} />
          <ul className="term-ships">
            {FLEET_CLASS_IDS.filter((c) => fleet[c] > 0).map((c) => (
              <li key={c}>
                <span className="term-ship-glyph">
                  <ShipGlyph classId={c} scale={1.1} />
                </span>
                {shipCountLabel(c, fleet[c])}
              </li>
            ))}
          </ul>
        </TerminalDialog>
      );
  }
}
