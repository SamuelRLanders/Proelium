import type { ReactNode } from "react";
import { factionName } from "./gameSettings";

interface ChoiceProps {
  type?: "radio" | "checkbox";
  /** Radios with the same group are alternatives. */
  group: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

/** One option, drawn as a button-like tile. */
export function Choice({ type = "radio", group, checked, disabled, onSelect, children }: ChoiceProps) {
  return (
    <label className="choice">
      <input type={type} name={group} checked={checked} disabled={disabled} onChange={onSelect} />
      {children}
    </label>
  );
}

interface FactionPickerProps {
  factions: string[];
  /** Factions that other players have and that can't be shared. */
  taken?: string[];
  selected: string | null;
  onSelect: (faction: string) => void;
}

/** Picks a player's own faction. */
export function FactionPicker({ factions, taken = [], selected, onSelect }: FactionPickerProps) {
  return (
    <fieldset>
      <legend>Your faction</legend>
      <div className="choices factions">
        {factions.map((id) => (
          <Choice key={id} group="faction" checked={selected === id} disabled={taken.includes(id)} onSelect={() => onSelect(id)}>
            {factionName(id)}
            {taken.includes(id) && <small>Taken</small>}
          </Choice>
        ))}
      </div>
    </fieldset>
  );
}
