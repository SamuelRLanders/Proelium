import { useState } from "react";
import { Comment, TerminalDialog } from "./TerminalDialog";

type Props = {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  /** Starts a new game: a new world from a new seed. */
  onNewGame: () => void;
};

type MenuDialog = "account" | "settings" | "help";

/**
 * Menu button in the top-left corner. The menu itself is a terminal dialog like every other,
 * anchored under the button; its sub-dialogs stack on top of it.
 */
export function MainMenu({ open, onToggle, onClose, onNewGame }: Props) {
  const [dialog, setDialog] = useState<MenuDialog | null>(null);
  const closeDialog = () => setDialog(null);

  return (
    <>
      <button type="button" className="menu-button" aria-label="Open menu" aria-expanded={open} onClick={onToggle}>
        <span />
        <span />
        <span />
      </button>

      {open && (
        <TerminalDialog
          title="proelium menu"
          placement="corner"
          onClose={onClose}
          actions={[
            { name: "new_game", run: () => void onNewGame() },
            { name: "sign_in", run: () => setDialog("account") },
            { name: "settings", run: () => setDialog("settings") },
            { name: "help", run: () => setDialog("help") },
          ]}
        >
          {/* Placeholder identity until sign-in exists. */}
          <p className="term-heading"># unnamed empire</p>
          <p className="term-heading"># not signed in</p>
        </TerminalDialog>
      )}

      {dialog === "account" && (
        <TerminalDialog title="sign in" onClose={closeDialog} actions={[{ name: "sign_in" }, { name: "create_account" }]}>
          <Comment>accounts aren't built yet, and games aren't saved yet.</Comment>
        </TerminalDialog>
      )}

      {dialog === "settings" && (
        <TerminalDialog
          title="settings"
          size="large"
          onClose={closeDialog}
          actions={[{ name: "edit_star_color" }, { name: "edit_user_name" }, { name: "other_settings" }]}
        />
      )}

      {dialog === "help" && (
        <TerminalDialog title="help" size="large" onClose={closeDialog}>
          <Comment>you fly your flagship through an endless map of hexes. everything you own is a ship.</Comment>
          <dl className="term-readout term-help">
            <div><dt>fly</dt><dd>move the cursor away from your flagship to head that way; bring it near to hold still</dd></div>
            <div><dt>cross</dt><dd>fly into a hex edge to enter the next hex</dd></div>
            <div><dt>click</dt><dd>an enemy to mark it for your fleet, or anywhere else to set a waypoint</dd></div>
            <div><dt>M</dt><dd>the map: send ships between hexes, see your territory (pauses the game)</dd></div>
            <div><dt>space</dt><dd>pause and look around</dd></div>
          </dl>
          <Comment>your fleets stay in contact through a chain of hexes you hold, back to your flagship. cut off, they can't be ordered.</Comment>
          <Comment>the phase advances once you've moved everything out of the hexes you held when it began.</Comment>
        </TerminalDialog>
      )}
    </>
  );
}
