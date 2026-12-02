import { describe, expect, it } from "vitest";
import { renderDiff } from "./diff.ts";

const FEE_BEFORE = `CREATE OR REPLACE FUNCTION poistenie.fn_poplatok_upomienky(p_stupen integer)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_stupen
    WHEN 1 THEN 0
    WHEN 2 THEN 5
    WHEN 3 THEN 10
  END
$function$
`;

const FEE_AFTER = FEE_BEFORE.replace("WHEN 2 THEN 5", "WHEN 2 THEN 7").replace(
  "WHEN 3 THEN 10",
  "WHEN 3 THEN 15",
);

describe("renderDiff", () => {
  it("shows a changed routine as a unified diff of its Definition", () => {
    const diff = renderDiff(
      [{ kind: "function", name: "fn_poplatok_upomienky", definition: FEE_BEFORE }],
      [{ kind: "function", name: "fn_poplatok_upomienky", definition: FEE_AFTER }],
    );

    expect(diff).toBe(`--- function fn_poplatok_upomienky (before)
+++ function fn_poplatok_upomienky (after)
@@ -5,7 +5,7 @@
 AS $function$
   SELECT CASE p_stupen
     WHEN 1 THEN 0
-    WHEN 2 THEN 5
-    WHEN 3 THEN 10
+    WHEN 2 THEN 7
+    WHEN 3 THEN 15
   END
 $function$
`);
  });

  it("shows a Database object the Proposal creates as all added lines", () => {
    const diff = renderDiff(
      [{ kind: "view", name: "v_novy", definition: null }],
      [
        {
          kind: "view",
          name: "v_novy",
          definition: "CREATE OR REPLACE VIEW poistenie.v_novy AS\n SELECT 1;\n",
        },
      ],
    );

    expect(diff).toBe(`--- view v_novy (absent)
+++ view v_novy (after)
@@ -0,0 +1,2 @@
+CREATE OR REPLACE VIEW poistenie.v_novy AS
+ SELECT 1;
`);
  });

  it("joins several targets and marks an unchanged one", () => {
    const definition = "CREATE OR REPLACE VIEW poistenie.v_top AS\n SELECT 1;\n";
    const diff = renderDiff(
      [
        { kind: "function", name: "fn_poplatok_upomienky", definition: FEE_BEFORE },
        { kind: "view", name: "v_top", definition },
      ],
      [
        { kind: "function", name: "fn_poplatok_upomienky", definition: FEE_AFTER },
        { kind: "view", name: "v_top", definition },
      ],
    );

    expect(diff).toContain("+    WHEN 2 THEN 7\n");
    expect(diff.endsWith("\nview v_top: unchanged\n")).toBe(true);
  });
});
