import { expect, test, type Page } from "@playwright/test";
import { devAdmin, login, OWNER_EMAIL, TENANT_EMAIL } from "./helpers";

// B-08: every route for both roles × both locales — HTTP 200, no page or
// console errors, and (tenant, 390px) no horizontal page overflow. The
// route-sweep each batch used to rewrite by hand, committed once.
const admin = devAdmin();

async function fixtureIds() {
  const { data: tenantProfile } = await admin.auth.admin
    .listUsers({ perPage: 1000 })
    .then((r) => ({ data: r.data.users.find((u) => u.email === TENANT_EMAIL) }));
  if (!tenantProfile) throw new Error(`dev fixture user ${TENANT_EMAIL} not found`);
  const { data: profile } = await admin.from("profiles").select("person_id").eq("id", tenantProfile.id).single();
  const { data: tenancy } = await admin
    .from("tenancies")
    .select("id")
    .eq("primary_tenant_id", profile!.person_id)
    .eq("status", "active")
    .single();
  const { data: statement } = await admin
    .from("statements")
    .select("id")
    .eq("tenancy_id", tenancy!.id)
    .neq("status", "draft")
    .order("period_month", { ascending: false })
    .limit(1)
    .maybeSingle();
  return { tenancyId: tenancy!.id as string, statementId: (statement?.id as string | undefined) ?? null };
}

/** First detail page linked from a list the user can see, if there is one ("/persons" → "/persons/<uuid>"). */
async function firstDetail(page: Page, list: string): Promise<string[]> {
  await page.goto(list);
  await page.waitForLoadState("networkidle");
  const hrefs = await page.locator(`a[href^="${list}/"]`).evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const detail = hrefs.find((h) => /\/[0-9a-f]{8}-[0-9a-f-]{27}$/.test(h));
  return detail ? [detail] : [];
}

for (const locale of ["hu", "en"] as const) {
  test(`owner routes render cleanly (${locale})`, async ({ browser, baseURL }) => {
    const { tenancyId, statementId } = await fixtureIds();
    const routes = [
      "/dashboard",
      "/statements",
      ...(statementId ? [`/statements/${statementId}`] : []),
      "/meters",
      `/meters/${tenancyId}`,
      "/properties",
      "/tenancies",
      `/tenancies/${tenancyId}`,
      "/persons",
      "/requests",
      "/notices",
      "/settings",
      "/onboarding",
      "/offboarding",
      "/properties/new",
      "/tenancies/new",
      "/persons/new",
    ];
    const { context, page, errors } = await login(browser, admin, baseURL!, OWNER_EMAIL, { locale });
    // B-11: page queries now fail loudly, so open the detail pages too.
    for (const list of ["/properties", "/persons", "/requests", "/notices"]) routes.push(...(await firstDetail(page, list)));
    for (const path of routes) {
      errors.length = 0;
      const res = await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect.soft(res?.status(), `${path} status`).toBe(200);
      expect.soft(errors, `${path} errors`).toEqual([]);
    }
    await context.close();
  });

  test(`tenant routes render cleanly at 390px (${locale})`, async ({ browser, baseURL }) => {
    const { statementId } = await fixtureIds();
    const routes = [
      "/home",
      "/home/meters",
      "/home/statements",
      ...(statementId ? [`/home/statements/${statementId}`] : []),
      "/home/requests",
      "/home/notices",
      "/home/settings",
    ];
    const { context, page, errors } = await login(browser, admin, baseURL!, TENANT_EMAIL, {
      locale,
      viewport: { width: 390, height: 844 },
    });
    for (const list of ["/home/requests", "/home/notices"]) routes.push(...(await firstDetail(page, list)));
    for (const path of routes) {
      errors.length = 0;
      const res = await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect.soft(res?.status(), `${path} status`).toBe(200);
      expect.soft(errors, `${path} errors`).toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect.soft(overflow, `${path} horizontal overflow (px)`).toBeLessThanOrEqual(0);
    }
    await context.close();
  });

  test(`a tenant can't open owner pages (${locale})`, async ({ browser, baseURL }) => {
    const { tenancyId } = await fixtureIds();
    const { context, page } = await login(browser, admin, baseURL!, TENANT_EMAIL, { locale });
    for (const path of ["/dashboard", `/tenancies/${tenancyId}`, "/statements"]) {
      await page.goto(path);
      expect.soft(new URL(page.url()).pathname, `${path} should bounce`).not.toBe(path);
    }
    await context.close();
  });
}
