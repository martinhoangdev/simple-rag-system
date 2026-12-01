import type { DocumentStatus } from "../shared/schemas/document.ts";

// Palette colours only, always with an icon and a text label, so colour is never the only
// signal (decision 16).
const BADGES: Record<DocumentStatus, { label: string; className: string; icon: string }> = {
  ready: { label: "Ready", className: "bg-lime text-charcoal", icon: "M3 8.5l3 3 7-7" },
  queued: { label: "Queued", className: "bg-slate text-white", icon: "M8 4v4l3 2" },
  processing: {
    label: "Processing",
    className: "bg-sky text-charcoal animate-pulse",
    icon: "M8 2a6 6 0 1 0 6 6",
  },
  failed: { label: "Failed", className: "bg-lavender text-charcoal", icon: "M8 3v6M8 12v1" },
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const badge = BADGES[status];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${badge.className}`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        className="size-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <path d={badge.icon} />
      </svg>
      {badge.label}
    </span>
  );
}
