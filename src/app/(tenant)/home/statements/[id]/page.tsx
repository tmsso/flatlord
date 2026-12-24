import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { TenantStatementDetail } from "@/components/tenant-statement-detail";
import { assertNoQueryError } from "@/lib/supabase/require-row";
import { appToday } from "@/lib/app-today";

export default async function TenantStatementDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations("statements");
  const supabase = await createClient();

  // RLS scopes this to the caller's own tenancy — a statement belonging
  // to a different tenancy simply returns no row (null), not an error;
  // notFound() renders Next's 404 rather than throwing. A genuine query
  // error (bad column, connection issue, etc) is a distinct case, checked
  // separately below rather than folded into the same 404.
  const { data: statement, error: statementError } = await supabase
    .from("statements")
    .select("id, period_month, status, due_date, total, issued_at, created_at")
    .eq("id", id)
    // B-26: a draft 404s for the tenant (RLS 0026 is the backstop).
    .neq("status", "draft")
    .maybeSingle();
  assertNoQueryError("home/statements/[id]", statementError);
  if (!statement) notFound();

  // charge_types(code) join is for the D-07 (B-07) render-time label
  // resolution only — see the admin statement detail page's identical
  // comment.
  const { data: lineItemRows } = await supabase
    .from("statement_line_items")
    .select("id, description, quantity, unit_rate, amount, is_billable, charge_schedule_id, meter_id, adjustment_id, sort_order, charge_types(code)")
    .eq("statement_id", id)
    .order("sort_order")
    .throwOnError();

  const { data: paymentRows } = await supabase
    .from("payments")
    .select("id, amount, paid_at, method")
    .eq("statement_id", id)
    .order("paid_at")
    .throwOnError();

  return (
    <div className="flex flex-col gap-6">
      <div className="text-xs text-muted-foreground">{t("title")}</div>
      <TenantStatementDetail
        statement={{
          id: statement.id,
          periodMonth: statement.period_month,
          status: statement.status,
          dueDate: statement.due_date,
          issuedAt: statement.issued_at,
          total: statement.total,
        }}
        lineItems={(lineItemRows ?? []).map((li) => {
          const chargeType = li.charge_types as unknown as { code: string | null } | { code: string | null }[] | null;
          const chargeTypeRef = Array.isArray(chargeType) ? chargeType[0] : chargeType;
          return {
            id: li.id,
            description: li.description,
            quantity: li.quantity == null ? null : Number(li.quantity),
            unitRate: li.unit_rate == null ? null : Number(li.unit_rate),
            amount: li.amount,
            isBillable: li.is_billable,
            chargeScheduleId: li.charge_schedule_id,
            meterId: li.meter_id,
            adjustmentId: li.adjustment_id,
            chargeTypeCode: chargeTypeRef?.code ?? null,
          };
        })}
        payments={(paymentRows ?? []).map((p) => ({ id: p.id, amount: p.amount, paidAt: p.paid_at, method: p.method }))}
        today={appToday()}
      />
    </div>
  );
}
