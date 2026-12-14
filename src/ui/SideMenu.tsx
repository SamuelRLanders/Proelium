import { useEffect, useRef } from "react";

type Props = {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
};

export function SideMenu({ open, onToggle, onClose }: Props) {
  const firstItem = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    firstItem.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <>
      <button
        type="button"
        className={`menu-button${open ? " is-open" : ""}`}
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="side-menu"
        onClick={onToggle}
      >
        <span />
        <span />
        <span />
      </button>

      <div className={`menu-backdrop${open ? " is-open" : ""}`} onClick={onClose} aria-hidden="true" />

      <aside id="side-menu" className={`side-menu${open ? " is-open" : ""}`} inert={!open} aria-label="Menu">
        {/* Placeholders: wire up once these screens exist. */}
        <button ref={firstItem} type="button" className="pill">Settings</button>
        <button type="button" className="pill">How to play</button>
        <button type="button" className="pill">About</button>
      </aside>
    </>
  );
}
