import { useState } from "react";
import { Comment, TerminalDialog } from "./TerminalDialog";

type Props = {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onEditLayout: () => void;
};

type MenuDialog = "account" | "settings" | "help";

/**
 * Menu button in the top-left corner. The menu itself is a terminal dialog like every other,
 * anchored under the button; its sub-dialogs stack on top of it.
 */
export function MainMenu({ open, onToggle, onClose, onEditLayout }: Props) {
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
            { name: "edit_layout", run: () => void onEditLayout() },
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
          <Comment>accounts aren't built yet. your fleet is saved in this browser for now.</Comment>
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
          <Comment>this is your home system. everything you own orbits your star.</Comment>
          <dl className="term-readout term-help">
            <div><dt>headquarters</dt><dd>launch battles</dd></div>
            <div><dt>construction</dt><dd>build and prototype ships, edit your fleet</dd></div>
            <div><dt>behavior lab</dt><dd>program how your ships behave in battle</dd></div>
            <div><dt>solar panels</dt><dd>harvest starlight</dd></div>
            <div><dt>batteries</dt><dd>store the energy the panels collect</dd></div>
            <div><dt>storage</dt><dd>hold materials for construction</dd></div>
            <div><dt>fleet</dt><dd>your ships, in orbit on the outer lanes</dd></div>
          </dl>
          <Comment>hover a structure to pause its orbit. click it to open it.</Comment>
          <Comment>rearrange your base with edit_layout() in the menu: drag structures to new spots on the grid.</Comment>
        </TerminalDialog>
      )}
    </>
  );
}
