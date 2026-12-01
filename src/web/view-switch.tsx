import { showView, type View } from "./use-view.ts";

const SEGMENT =
  "rounded px-3 py-1 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-charcoal";
const ACTIVE = `${SEGMENT} bg-charcoal text-lime`;

export function ViewSwitch({ view }: { view: View }) {
  return (
    <div className="flex gap-1 rounded border border-charcoal p-0.5">
      <button
        type="button"
        aria-pressed={view === "documents"}
        className={view === "documents" ? ACTIVE : SEGMENT}
        onClick={() => showView("documents")}
      >
        Documents
      </button>
      <button
        type="button"
        aria-pressed={view === "ask"}
        className={view === "ask" ? ACTIVE : SEGMENT}
        onClick={() => showView("ask")}
      >
        Ask
      </button>
    </div>
  );
}
