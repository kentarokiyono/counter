// カウンター単体モード（シール集計だけを Supabase 直結で使う）
/** "1" なら、どのURLを開いてもカウンターへ移る（本体のサーバーを用意する前の運用） */
export const COUNTER_ONLY = process.env.NEXT_PUBLIC_COUNTER_ONLY === "1";

export function isCounterPath(pathname: string | null): boolean {
  return !!pathname && (pathname === "/counter" || pathname.startsWith("/counter/"));
}
