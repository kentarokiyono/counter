import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * カウンター単体モード（/counter）。Supabase の REST を偽物で置き換え、counter.sql の関数と同じ動きをさせる。
 * Realtime はつながらないため、他の端末の変更は定期的な読み直しで反映されることを確かめる。
 */
const CODE = "toloc-e2e-2026";
const PREFS_OK = new Set(["福島県", "東京都", "海外", "北海道"]);

interface SurveyRow {
  id: string;
  title: string;
  survey_date: string | null;
  location: string | null;
  event_id: null;
  colors: { key: string; label: string }[];
  status: "active" | "done";
  created_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
interface CountRow {
  id: string;
  survey_id: string;
  pref: string;
  color: string;
  count: number;
  updated_at: string;
  last_tap_id: string | null;
}

function fakeSupabase() {
  const surveys: SurveyRow[] = [];
  const counts: CountRow[] = [];
  const taps: { id: number; survey_id: string; pref: string; color: string; actor: string; undone: boolean }[] = [];
  let seq = 0;
  const now = () => new Date(Date.now() + seq++).toISOString();
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  const err = (route: Route, message: string, code = "P0001") =>
    route.fulfill({ status: code === "28000" ? 403 : 400, json: { code, message, details: null, hint: null } });
  const survey = (id: string) => surveys.find((s) => s.id === id && !s.deleted_at);

  const rpc: Record<string, (a: Record<string, unknown>, route: Route) => unknown> = {
    counter_check: () => true,
    counter_create_survey: (a) => {
      const s: SurveyRow = {
        id: uuid(),
        title: String(a.p_title),
        survey_date: (a.p_date as string) ?? null,
        location: (a.p_location as string) ?? null,
        event_id: null,
        colors: a.p_colors as SurveyRow["colors"],
        status: "active",
        created_by: "カウンター",
        created_at: now(),
        updated_at: now(),
        deleted_at: null,
      };
      surveys.push(s);
      return s;
    },
    counter_update_survey: (a) => {
      const s = survey(String(a.p_id))!;
      const set = a.p_set as string[];
      if (set.includes("title")) s.title = String(a.p_title);
      if (set.includes("status")) s.status = a.p_status as SurveyRow["status"];
      if (set.includes("colors")) s.colors = a.p_colors as SurveyRow["colors"];
      s.updated_at = now();
      return s;
    },
    counter_tap: (a) => {
      const s = survey(String(a.p_survey));
      if (!s) throw new Error("集計が見つかりません");
      if (s.status === "done") throw new Error("終了した集計です。再開してから数えてください");
      if (!PREFS_OK.has(String(a.p_pref))) throw new Error("都道府県が正しくありません");
      taps.push({ id: ++seq, survey_id: s.id, pref: String(a.p_pref), color: String(a.p_color), actor: String(a.p_device), undone: false });
      let c = counts.find((x) => x.survey_id === s.id && x.pref === a.p_pref && x.color === a.p_color);
      if (!c) {
        c = { id: uuid(), survey_id: s.id, pref: String(a.p_pref), color: String(a.p_color), count: 0, updated_at: now(), last_tap_id: null };
        counts.push(c);
      }
      c.count += 1;
      c.updated_at = now();
      c.last_tap_id = String(a.p_tap_id);
      return [c];
    },
    counter_undo: (a) => {
      const mine = taps.filter((t) => t.survey_id === a.p_survey && t.actor === a.p_device && !t.undone);
      const t = mine[mine.length - 1];
      if (!t) return [];
      t.undone = true;
      const c = counts.find((x) => x.survey_id === t.survey_id && x.pref === t.pref && x.color === t.color)!;
      c.count = Math.max(0, c.count - 1);
      c.updated_at = now();
      c.last_tap_id = null;
      return [c];
    },
    counter_reset: (a) => {
      for (const c of counts) if (c.survey_id === a.p_survey) c.count = 0;
      return null;
    },
    counter_delete_survey: (a) => {
      survey(String(a.p_id))!.deleted_at = now();
      return null;
    },
  };

  async function handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    const cors = { "access-control-allow-origin": "*" };
    if (path.startsWith("rpc/")) {
      const fn = path.slice(4);
      const args = (req.postDataJSON() ?? {}) as Record<string, unknown>;
      if (args.p_code !== CODE) return err(route, "合言葉が違います", "28000");
      try {
        const out = rpc[fn](args, route);
        return route.fulfill({ status: 200, headers: cors, json: out });
      } catch (e) {
        return err(route, (e as Error).message);
      }
    }
    // select: ?id=eq.x&deleted_at=is.null&survey_id=eq.y
    let rows = (
      path === "sticker_surveys" ? surveys.filter((s) => !s.deleted_at) : path === "sticker_counts" ? counts.filter((c) => survey(c.survey_id)) : []
    ) as unknown as Record<string, unknown>[];
    for (const [k, v] of url.searchParams) {
      if (v.startsWith("eq.")) rows = rows.filter((r) => String(r[k]) === v.slice(3));
    }
    return route.fulfill({ status: 200, headers: cors, json: rows });
  }
  return { handle, surveys, counts };
}

async function setup(page: Page) {
  const fake = fakeSupabase();
  await page.route("http://localhost:54321/rest/v1/**", (r) => fake.handle(r));
  // Realtime はつながらない（読み直しで反映される）
  await page.route("http://localhost:54321/realtime/**", (r) => r.abort());
  return fake;
}

test("カウンター単体モード: 合言葉で入り、数える・取り消す・他の端末の分が反映される", async ({ page, context }) => {
  const fake = await setup(page);
  await page.goto("/counter");

  // 合言葉
  await page.getByLabel("合言葉").fill("ちがう");
  await page.getByRole("button", { name: "はじめる" }).click();
  await expect(page.getByText("合言葉が違います")).toBeVisible();
  await page.getByLabel("合言葉").fill(CODE);
  await page.getByRole("button", { name: "はじめる" }).click();
  await expect(page.getByRole("heading", { name: "シール集計" })).toBeVisible();

  // 作成して数える
  await page.getByRole("button", { name: "＋ 最初の集計を作成" }).click();
  const sheet = page.getByRole("dialog", { name: "新しいシール集計" });
  await sheet.getByPlaceholder("例: 道の駅なみえ 来場者調査").fill("E2E 単体モード");
  await sheet.getByLabel("赤の意味").fill("10代");
  await page.getByRole("button", { name: "作成", exact: true }).click();
  await expect(page.getByRole("heading", { name: "E2E 単体モード" })).toBeVisible();
  expect(page.url()).toMatch(/\/counter\/[0-9a-f-]+$/);

  await page.getByRole("button", { name: /^福島県/ }).click();
  await page.getByRole("button", { name: /^福島県/ }).click();
  await expect(page.getByRole("button", { name: "福島県（2）" })).toBeVisible();
  await page.getByRole("button", { name: "↶ 自分の直前を取り消す" }).click();
  await expect(page.getByRole("button", { name: "福島県（1）" })).toBeVisible();

  // 他の端末が数えた分（Realtime が無くても定期的な読み直しで反映）
  const id = page.url().split("/").pop()!;
  fake.counts.push({ id: "other", survey_id: id, pref: "海外", color: "blue", count: 3, updated_at: new Date().toISOString(), last_tap_id: null });
  await expect(page.getByRole("button", { name: "海外（3）" })).toBeVisible({ timeout: 20_000 });

  // 集計表と CSV（ブラウザで作る）
  await page.getByRole("radio", { name: "集計表" }).click();
  await expect(page.getByRole("table").getByRole("row", { name: /合計\s*1\s*3\s*0\s*0\s*4/ })).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    w.showSaveFilePicker = async (opts: { suggestedName: string }) => ({
      createWritable: async () => ({
        write: async (b: Blob) => {
          w.__csv = { name: opts.suggestedName, text: await b.text() };
        },
        close: async () => {},
      }),
    });
  });
  await page.getByText("CSVで保存（0件を除く）").click();
  await expect(page.getByText("保存しました")).toBeVisible();
  const csv = (await page.evaluate(() => (window as unknown as { __csv: { text: string } }).__csv))!;
  expect(csv.text).toContain("都道府県,10代,青,黄,緑,計\r\n福島県,1,0,0,0,1\r\n海外,0,3,0,0,3\r\n合計,1,3,0,0,4");

  // 一覧に戻ると合計が出る。合言葉は端末に残り、開き直しても入力不要
  await page.getByRole("link", { name: "シール集計" }).first().click();
  await expect(page.getByRole("link", { name: /E2E 単体モード.*4枚/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("link", { name: /E2E 単体モード/ })).toBeVisible();

  // 本体のログインは求められない
  await expect(page.getByText("大学のアカウントでログイン")).toHaveCount(0);
  void context;
});
