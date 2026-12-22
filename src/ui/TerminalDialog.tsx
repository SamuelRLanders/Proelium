import { useEffect, useRef, useState, type ReactNode } from "react";

export type TerminalAction = {
  /** Shown as `name()`. */
  name: string;
  /**
   * What the action does. It may return lines to print in the dialog's output. Leave it out
   * for actions that don't exist yet: they print a "coming soon" note.
   */
  run?: () => string[] | void | Promise<string[] | void>;
};

type Props = {
  title: string;
  onClose: () => void;
  actions?: TerminalAction[];
  size?: "normal" | "large";
  /** Where it opens: the middle of the screen, or the top-left corner under the menu button. */
  placement?: "center" | "corner";
  children?: ReactNode;
};

/**
 * Modal dialog in the terminal style: `# title`, comment lines, and actions as `function()`
 * buttons. Built on the native <dialog>, which gives focus trapping, Esc and the backdrop.
 */
export function TerminalDialog({ title, onClose, actions = [], size = "normal", placement = "center", children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [output, setOutput] = useState<string[]>([]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);

  const print = (lines: string[]) => setOutput((o) => [...o, ...lines].slice(-12));
  const run = (action: TerminalAction) => {
    const printed = action.run ? action.run() : ["// not built yet: coming soon"];
    if (printed instanceof Promise) {
      print([`> ${action.name}()`]);
      printed.then((lines) => lines && print(lines), (err: unknown) => print([`// ${err instanceof Error ? err.message : String(err)}`]));
    } else if (printed) {
      print([`> ${action.name}()`, ...printed]);
    }
  };

  return (
    <dialog
      ref={ref}
      className={`term-dialog term-${size} term-${placement}`}
      aria-label={title}
      // Esc. Closing goes through the parent, which unmounts this.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A press on the backdrop lands on the <dialog> itself; presses inside land on .term-body.
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="term-body">
        <button type="button" className="term-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <h2 className="term-title"># {title}</h2>
        {children}
        {actions.length > 0 && (
          <div className="term-actions">
            {actions.map((a) => (
              <button key={a.name} type="button" className="code-btn" onClick={() => run(a)}>
                {a.name}()
              </button>
            ))}
          </div>
        )}
        {output.length > 0 && (
          <pre className="term-output" aria-live="polite">
            {output.join("\n")}
          </pre>
        )}
      </div>
    </dialog>
  );
}

/** A `// comment` line. */
export function Comment({ children }: { children: ReactNode }) {
  return <p className="term-comment">// {children}</p>;
}

/** Aligned `key  value` rows. */
export function Readout({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="term-readout">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
