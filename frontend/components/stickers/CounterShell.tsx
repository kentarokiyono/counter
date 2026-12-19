"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ToastProvider } from "@/components/Toast";
import { CenterLogo } from "@/components/TeamLogo";
import { StickerSourceContext, checkPasscode, counterSource } from "@/lib/stickerSource";
import { getSupabaseClient } from "@/lib/supabase";

const CODE_KEY = "toloc_counter_code";

function readCode(): string {
  try {
    return localStorage.getItem(CODE_KEY) ?? "";
  } catch {
    return "";
  }
}

function saveCode(code: string) {
  try {
    if (code) localStorage.setItem(CODE_KEY, code);
    else localStorage.removeItem(CODE_KEY);
  } catch {
    // 保存できない環境では、ページを開いている間だけ使う
  }
}

type State =
  | { kind: "checking" }
  | { kind: "gate"; message?: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; code: string };

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-grouped p-6">
      <div className="w-full max-w-sm rounded-2xl bg-card p-6 text-center shadow-xs">
        <img src="/toloc-logo.png" alt="Toloc トロック" className="mx-auto mb-4 h-28 w-28" />
        <h1 className="text-lg font-semibold text-label">シール集計</h1>
        <p className="mt-1 text-sm text-label-2">大阪大学 福島拠点 観光班 Toloc</p>
        {children}
        <CenterLogo className="mx-auto mt-8 h-auto w-full max-w-[220px]" />
      </div>
    </div>
  );
}

function Gate({ message, onEnter }: { message?: string; onEnter: (code: string) => Promise<string | null> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(message ?? "");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setBusy(true);
    const err = await onEnter(code.trim());
    setBusy(false);
    if (err) setError(err);
  }

  return (
    <Card>
      <form onSubmit={submit} className="mt-6 space-y-3 text-left">
        <label className="block">
          <span className="mb-1 block px-1 text-[13px] text-label-2">合言葉</span>
          <input
            type="password"
            autoComplete="current-password"
            className="ios-input"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoFocus
          />
        </label>
        {error && <p className="px-1 text-sm text-danger">{error}</p>}
        <button type="submit" className="ios-btn w-full py-3" disabled={busy || !code.trim()}>
          {busy ? "確認中..." : "はじめる"}
        </button>
      </form>
    </Card>
  );
}

/** カウンター単体モードの外枠: 合言葉の確認、上部バー、データの読み書き先 */
export default function CounterShell({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<State>({ kind: "checking" });

  useEffect(() => {
    try {
      getSupabaseClient();
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const saved = readCode();
    if (!saved) {
      setState({ kind: "gate" });
      return;
    }
    checkPasscode(saved)
      .then((ok) => {
        if (ok) setState({ kind: "ready", code: saved });
        else {
          saveCode("");
          setState({ kind: "gate", message: "合言葉が変わりました。新しい合言葉を入れてください" });
        }
      })
      // 電波が悪いときは、前回の合言葉のまま開く（書き込み時にもう一度確かめられる）
      .catch(() => setState({ kind: "ready", code: saved }));
  }, []);

  const source = useMemo(() => (state.kind === "ready" ? counterSource(state.code) : null), [state]);

  async function enter(code: string): Promise<string | null> {
    try {
      if (!(await checkPasscode(code))) return "合言葉が違います";
    } catch (e) {
      return e instanceof Error ? e.message : "確認できませんでした";
    }
    saveCode(code);
    setState({ kind: "ready", code });
    return null;
  }

  if (state.kind === "checking")
    return <div className="flex min-h-screen items-center justify-center bg-grouped text-sm text-label-3">読み込み中...</div>;
  if (state.kind === "error")
    return (
      <Card>
        <p className="mt-5 rounded-xl bg-p-red px-3 py-2.5 text-left text-sm text-p-red-ink">{state.message}</p>
      </Card>
    );
  if (state.kind === "gate" || !source) return <Gate message={state.kind === "gate" ? state.message : undefined} onEnter={enter} />;

  return (
    <ToastProvider>
      <StickerSourceContext.Provider value={source}>
        <div className="min-h-screen bg-grouped">
          <header className="sticky top-0 z-30 flex h-12 items-center justify-between gap-3 border-b border-separator bg-bar px-4 backdrop-blur-xl md:h-14 md:px-6">
            <Link href="/counter" className="flex min-w-0 items-center gap-2">
              <img src="/toloc-logo.png" alt="" className="h-7 w-7 shrink-0" />
              <span className="truncate text-[15px] font-bold text-label">Toloc シール集計</span>
            </Link>
            <button
              type="button"
              className="ios-btn-plain shrink-0 text-[14px]"
              onClick={() => {
                if (!confirm("この端末から合言葉を消します。次に開くときにもう一度入力が必要です。")) return;
                saveCode("");
                setState({ kind: "gate" });
              }}
            >
              合言葉を消す
            </button>
          </header>
          <main className="mx-auto overflow-x-clip px-4 pb-16 pt-4 text-label md:px-8 md:pt-8">{children}</main>
        </div>
      </StickerSourceContext.Provider>
    </ToastProvider>
  );
}
