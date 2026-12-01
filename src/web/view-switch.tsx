import * as Tooltip from "@radix-ui/react-tooltip";

const SEGMENT =
  "rounded px-3 py-1 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-charcoal";

// "Ask" stays disabled until retrieval exists; then this becomes routing between two views
// (decision 3).
export function ViewSwitch() {
  return (
    <div className="flex gap-1 rounded border border-charcoal p-0.5">
      <button type="button" aria-pressed="true" className={`${SEGMENT} bg-charcoal text-lime`}>
        Documents
      </button>
      <Tooltip.Provider delayDuration={200}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            {/* aria-disabled, not disabled: the button keeps focus and hover, so the tooltip
                reaches keyboard and pointer users alike. */}
            <button
              type="button"
              aria-pressed="false"
              aria-disabled="true"
              className={`${SEGMENT} cursor-not-allowed opacity-50`}
              onClick={(event) => event.preventDefault()}
            >
              Ask
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              sideOffset={6}
              className="rounded bg-ink px-2 py-1 text-sm text-white shadow-lg"
            >
              Coming soon
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </div>
  );
}
