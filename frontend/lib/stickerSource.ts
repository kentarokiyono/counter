// シール集計のデータの読み書き先。
//   app     … Toloc OS 本体（バックエンド経由・ログイン必須）
//   counter … カウンター単体モード（ブラウザから Supabase に直接。書き込みは合言葉付きの DB 関数だけ）
import { createContext, useContext } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { applyLive, subscribeLive } from "./live";
import { getSupabaseClient } from "./supabase";
import * as api from "./stickersApi";
import type { ColorKey, StickerColor, StickerCount, Survey } from "./stickersApi";

export type SurveyInput = {
  title: string;
  survey_date?: string;
  location?: string;
  event_id?: string;
  colors?: StickerColor[];
};
export type SurveyPatch = Partial<Pick<Survey, "title" | "survey_date" | "location" | "event_id" | "colors" | "status">>;

export interface Handlers {
  /** 数の変更（他の人の操作も含む） */
  onCount?: (row: StickerCount) => void;
  /** 集計の追加・変更・削除 */
  onSurvey?: (event: "INSERT" | "UPDATE" | "DELETE", row: Survey) => void;
  /** 集計の数がすべて0になった（app のリセット） */
  onReset?: (surveyId: string) => void;
  /** 接続し直したとき（取りこぼしがあるかもしれないので読み直す） */
  onResync?: () => void;
}

export interface StickerSource {
  mode: "app" | "counter";
  /** 一覧のURL（"/stickers" | "/counter"） */
  basePath: string;
  listSurveys(): Promise<Survey[]>;
  createSurvey(input: SurveyInput): Promise<Survey>;
  getSurvey(id: string): Promise<{ survey: Survey; counts: StickerCount[] }>;
  patchSurvey(id: string, input: SurveyPatch): Promise<Survey>;
  deleteSurvey(id: string): Promise<void>;
  tap(id: string, pref: string, color: ColorKey, tapId: string): Promise<StickerCount>;
  /** 自分（この端末）の直前の1回を取り消す。無ければ例外 */
  undo(id: string): Promise<StickerCount>;
  reset(id: string): Promise<void>;
  /** 変更を購読する。surveyId を渡すとその集計の数だけ。戻り値で解除 */
  subscribe(handlers: Handlers, surveyId?: string): () => void;
}

// ---------------------------------------------------------------------------
// app（バックエンド経由）
// ---------------------------------------------------------------------------
export const appSource: StickerSource = {
  mode: "app",
  basePath: "/stickers",
  listSurveys: api.listSurveys,
  createSurvey: api.createSurvey,
  getSurvey: api.getSurvey,
  patchSurvey: api.patchSurvey,
  deleteSurvey: api.deleteSurvey,
  tap: (id, pref, color, tapId) => api.tap(id, pref, color, tapId),
  undo: api.undoTap,
  reset: async (id) => {
    await api.resetSurvey(id);
  },
  subscribe(h, surveyId) {
    const offs = [
      subscribeLive(
        "sticker_counts",
        (ev, row) => {
          if (surveyId && String(row.survey_id) !== surveyId) return;
          if (ev === "DELETE" && row.reset) h.onReset?.(String(row.survey_id));
          else if (ev !== "DELETE") h.onCount?.(row as unknown as StickerCount);
        },
        h.onResync
      ),
      subscribeLive("sticker_surveys", (ev, row) => {
        if (surveyId && String(row.id) !== surveyId) return;
        h.onSurvey?.(ev, row as unknown as Survey);
      }),
    ];
    return () => offs.forEach((f) => f());
  },
};

// ---------------------------------------------------------------------------
// counter（Supabase 直結）
// ---------------------------------------------------------------------------
const DEVICE_KEY = "toloc_counter_device";

/** この端末の目印（「自分の直前を取り消す」に使う）。保存できない環境ではページを開いている間だけ */
let memDevice = "";
export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    if (!memDevice) memDevice = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return memDevice;
  }
}

/** Supabase のエラーを画面に出せる文に */
function fail(error: { message?: string; code?: string } | null): never {
  const msg = error?.message ?? "";
  if (error?.code === "28000" || msg.includes("合言葉")) throw new Error("合言葉が違います");
  if (/Failed to fetch|NetworkError|network/i.test(msg)) throw new Error("通信できませんでした。電波の良い場所で試してください");
  throw new Error(msg || "処理できませんでした");
}

type Row = Record<string, unknown>;
const asCount = (r: Row) => ({ ...r, tap_id: (r.last_tap_id as string | null) ?? null }) as unknown as StickerCount;

async function readCounts(surveyId?: string): Promise<StickerCount[]> {
  const sb = getSupabaseClient();
  const out: StickerCount[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let q = sb.from("sticker_counts").select("*").order("id").range(from, from + PAGE - 1);
    if (surveyId) q = q.eq("survey_id", surveyId);
    const { data, error } = await q;
    if (error) fail(error);
    out.push(...(data ?? []).map(asCount));
    if (!data || data.length < PAGE) return out;
  }
}

/** 合言葉を確かめる（正しければ true） */
export async function checkPasscode(code: string): Promise<boolean> {
  const { error } = await getSupabaseClient().rpc("counter_check", { p_code: code });
  if (!error) return true;
  if (error.code === "28000" || error.message.includes("合言葉")) return false;
  fail(error);
}

export function counterSource(code: string): StickerSource {
  const sb = () => getSupabaseClient();
  const rpc = async <T,>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await sb().rpc(fn, args);
    if (error) fail(error);
    return data as T;
  };
  const first = (data: Row[] | Row | null): Row | null => (Array.isArray(data) ? (data[0] ?? null) : data);

  return {
    mode: "counter",
    basePath: "/counter",
    async listSurveys() {
      const { data, error } = await sb().from("sticker_surveys").select("*").is("deleted_at", null);
      if (error) fail(error);
      const totals = new Map<string, number>();
      for (const c of await readCounts()) totals.set(c.survey_id, (totals.get(c.survey_id) ?? 0) + c.count);
      return ((data ?? []) as Survey[])
        .map((s) => ({ ...s, total: totals.get(s.id) ?? 0 }))
        .sort(
          (a, b) =>
            (b.survey_date ?? "").localeCompare(a.survey_date ?? "") || b.created_at.localeCompare(a.created_at)
        );
    },
    createSurvey: (input) =>
      rpc<Survey>("counter_create_survey", {
        p_code: code,
        p_title: input.title,
        p_date: input.survey_date ?? null,
        p_location: input.location ?? null,
        p_colors: input.colors ?? api.DEFAULT_COLORS,
      }),
    async getSurvey(id) {
      const { data, error } = await sb().from("sticker_surveys").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
      if (error) fail(error);
      if (!data) throw new Error("集計が見つかりません");
      return { survey: data as Survey, counts: await readCounts(id) };
    },
    patchSurvey: (id, input) =>
      rpc<Survey>("counter_update_survey", {
        p_code: code,
        p_id: id,
        p_set: Object.keys(input).filter((k) => k !== "event_id"),
        p_title: input.title ?? null,
        p_date: input.survey_date ?? null,
        p_location: input.location ?? null,
        p_colors: input.colors ?? null,
        p_status: input.status ?? null,
      }),
    deleteSurvey: async (id) => {
      await rpc("counter_delete_survey", { p_code: code, p_id: id });
    },
    async tap(id, pref, color, tapId) {
      const row = first(
        await rpc<Row[]>("counter_tap", {
          p_code: code,
          p_survey: id,
          p_pref: pref,
          p_color: color,
          p_device: deviceId(),
          p_tap_id: tapId,
        })
      );
      if (!row) throw new Error("記録できませんでした");
      return asCount(row);
    },
    async undo(id) {
      const row = first(await rpc<Row[]>("counter_undo", { p_code: code, p_survey: id, p_device: deviceId() }));
      if (!row) throw new Error("取り消せる操作がありません");
      return asCount(row);
    },
    reset: async (id) => {
      await rpc("counter_reset", { p_code: code, p_survey: id });
    },
    subscribe(h, surveyId) {
      let channel: RealtimeChannel | null = null;
      let connectedOnce = false;
      const name = `stickers-${surveyId ?? "all"}-${Math.random().toString(36).slice(2)}`;
      try {
        channel = sb()
          .channel(name)
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "sticker_counts",
              ...(surveyId ? { filter: `survey_id=eq.${surveyId}` } : {}),
            },
            (p) => {
              if (p.eventType !== "DELETE") h.onCount?.(asCount(p.new as Row));
            }
          )
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "sticker_surveys",
              ...(surveyId ? { filter: `id=eq.${surveyId}` } : {}),
            },
            (p) => {
              if (p.eventType === "DELETE") return;
              const row = p.new as Survey & { deleted_at?: string | null };
              // 削除は deleted_at を入れる更新として届く
              h.onSurvey?.(row.deleted_at ? "DELETE" : p.eventType, row);
            }
          )
          .subscribe((status) => {
            if (status === "SUBSCRIBED") {
              // 2回目以降の接続は、切れていた間の変更を取りこぼしているので読み直す
              if (connectedOnce) h.onResync?.();
              connectedOnce = true;
            }
          });
      } catch {
        channel = null;
      }
      // Realtime が使えない・切れている場合に備えて、画面を開いている間は定期的に読み直す
      const timer = window.setInterval(() => {
        if (!document.hidden) h.onResync?.();
      }, 15_000);
      const onVisible = () => {
        if (!document.hidden) h.onResync?.();
      };
      document.addEventListener("visibilitychange", onVisible);
      return () => {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisible);
        if (channel) sb().removeChannel(channel);
      };
    },
  };
}

export const StickerSourceContext = createContext<StickerSource>(appSource);
export const useStickerSource = () => useContext(StickerSourceContext);

export { applyLive };
