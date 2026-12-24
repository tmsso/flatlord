import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// B-11: a page query whose `error` is dropped renders an empty section when
// it fails, which looks exactly like "there is no data". Every read in a page
// or page loader must therefore either take `error` or end in
// `.throwOnError()` (the route's error page then shows). File URLs go through
// signUrls(), which logs and carries on: a missing thumbnail isn't worth
// losing the page.
const ROOT = join(__dirname, "../..");
const SCOPE = ["src/app", "src/lib"];
// Loaders outside those folders whose result a person reads as fact: pages,
// PDFs and the amount-due message. Other server modules aren't covered yet.
const LOADERS = [
  "src/server/billing/render-statement-pdf.ts",
  "src/server/documents/generate-declaration.ts",
  "src/server/field-editability/get-field-policy-map.ts",
  "src/server/handover/load-handover-snapshots.ts",
  "src/server/handover/render-handover-pdf.ts",
  "src/server/modules/get-modules.ts",
  "src/server/notifications/resolve-amount-due-context.ts",
  "src/server/offboarding/load-offboarding.ts",
  "src/server/onboarding/load-onboarding.ts",
  "src/server/persons/get-required-fields.ts",
  "src/server/tenancies/get-tenant-access.ts",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) ? [full] : [];
  });
}

/** The query expressions a `{ data }` binding can come from: through await, parentheses and both ternary branches. */
function sources(expr: ts.Expression | undefined): ts.Expression[] {
  if (!expr) return [];
  if (ts.isAwaitExpression(expr) || ts.isParenthesizedExpression(expr)) return sources(expr.expression);
  if (ts.isConditionalExpression(expr)) return [...sources(expr.whenTrue), ...sources(expr.whenFalse)];
  return [expr];
}

export function droppedErrors(file: string, text: string): { line: number; expr: ts.Expression }[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; expr: ts.Expression }[] = [];
  const check = (name: ts.BindingName, init: ts.Expression | undefined) => {
    if (!ts.isObjectBindingPattern(name)) return;
    const keys = name.elements.map((e) => (e.propertyName ?? e.name).getText(sf));
    if (!keys.includes("data") || keys.includes("error")) return;
    for (const expr of sources(init)) {
      const code = expr.getText(sf);
      const isQuery = /\.(from|rpc)\(/.test(code) || ts.isIdentifier(expr);
      if (isQuery && !/\.throwOnError\(\)$/.test(code)) found.push({ line: sf.getLineAndCharacterOfPosition(expr.getStart(sf)).line + 1, expr });
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isArrayBindingPattern(node.name)) {
        const call = sources(node.initializer)[0];
        const list = call && ts.isCallExpression(call) && call.expression.getText(sf) === "Promise.all" ? call.arguments[0] : undefined;
        if (list && ts.isArrayLiteralExpression(list)) {
          node.name.elements.forEach((el, i) => {
            if (ts.isBindingElement(el)) check(el.name, list.elements[i]);
          });
        }
      } else check(node.name, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe("page queries", () => {
  it("never drop their error", () => {
    const offenders = [...SCOPE.flatMap((dir) => sourceFiles(join(ROOT, dir))), ...LOADERS.map((f) => join(ROOT, f))].flatMap((file) =>
      droppedErrors(file, readFileSync(file, "utf8")).map((o) => `${relative(ROOT, file)}:${o.line}`),
    );
    expect(offenders).toEqual([]);
  });

  it("the check itself catches a plain, a Promise.all and a conditional query", () => {
    const code = `
      const { data: a } = await db.from("x").select();
      const [{ data: b }, { data: ok, error }] = await Promise.all([db.from("y").select(), db.from("z").select()]);
      const { data: c } = ids.length ? await db.from("w").select() : { data: [] };
      const { data: fine } = await db.from("v").select().throwOnError();`;
    expect(droppedErrors("sample.ts", code)).toHaveLength(3);
  });
});
