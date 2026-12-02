import { structuredPatch } from "diff";

// A target's Definition at one point in time; null when the Database object does not exist.
export type TargetDefinition = {
  kind: string;
  name: string;
  definition: string | null;
};

// Unified diff per target, in target order, for the person approving a Proposal.
export function renderDiff(
  before: readonly TargetDefinition[],
  after: readonly TargetDefinition[],
): string {
  return before
    .map((old, index) => {
      const next = after[index];
      const label = `${old.kind} ${old.name}`;
      const oldText = old.definition ?? "";
      const newText = next?.definition ?? "";
      if (old.definition === (next?.definition ?? null)) return `${label}: unchanged\n`;

      // Three lines of context, as `diff -u` prints, so the approver reads a familiar format.
      const patch = structuredPatch(label, label, oldText, newText, undefined, undefined, {
        context: 3,
      });
      const header = [
        `--- ${label} (${old.definition === null ? "absent" : "before"})`,
        `+++ ${label} (${next?.definition == null ? "removed" : "after"})`,
      ];
      const hunks = patch.hunks.flatMap((hunk) => [
        `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@`,
        ...hunk.lines,
      ]);
      return `${[...header, ...hunks].join("\n")}\n`;
    })
    .join("\n");
}

// GNU convention: an empty range starts at the line before it, so a created object reads -0,0.
function range(start: number, lines: number): string {
  return `${lines === 0 ? start - 1 : start},${lines}`;
}
