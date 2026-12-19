# カウンター単体モード（シール集計だけを先に使う）

Toloc OS 本体（ログイン・サーバー）を用意する前に、シール集計だけを動かす手順。所要時間: 15分ほど。
必要なもの: Supabase と Vercel のアカウント（どちらも無料プランで可）。サーバー（Render）・Google ログインの設定は不要。

- ログインは無し。**合言葉**を知っている人だけが数えたり集計を作ったりできる
- URL を知っている人は数を見ることはできる（合言葉がないと変更はできない）
- 数はクラウドに保存され、複数のスマホで同時に数えても全員の画面にすぐ反映される
- 「自分の直前を取り消す」は端末ごと（そのスマホで最後に押した1回）

---

## 1. Supabase

1. https://supabase.com/dashboard → **New project**
   - Name: `toloc` / Database Password: 「Generate」/ Region: **Northeast Asia (Tokyo)**
2. 左メニュー **SQL Editor** → New query → リポジトリの `schema.sql` を全部貼り付け → **Run**
3. New query → `counter.sql` を全部貼り付け → **最後の行の `ここを合言葉に書き換える` を自分で決めた合言葉に書き換え**（8文字以上）→ **Run**
4. Project Settings → **API Keys** で Publishable key（`sb_publishable_...`）を控える …… 【A】
5. Project Settings → Data API の Project URL を控える …… 【B】`https://xxxx.supabase.co`

## 2. Vercel

1. https://vercel.com → Add New → Project → GitHub の `counter` リポジトリを Import
2. **Root Directory** に `frontend` を指定
3. **Environment Variables** に追加

| 名前 | 値 |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | 【B】 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 【A】 |
| `NEXT_PUBLIC_COUNTER_ONLY` | `1` |

4. **Deploy** → 表示された URL（例 `https://toloc-xxxx.vercel.app`）を開く → `/counter` に移る

ブランチ `main` にマージする前に使う場合は、Vercel の Settings → Git → Production Branch を作業ブランチにする。

## 3. 使い方

1. URL を開き、合言葉を入れる（その端末では次回から入力不要）
2. 「新しい集計」→ 名前・日付・場所・色と意味（例: 赤 = 10代）→ 作成
3. 色を選んで都道府県を押す。押し間違いは「↶ 自分の直前を取り消す」
4. 「集計表」で表・グラフ、PDF・CSV で保存
5. 終わったら「終了にする」（数えられなくなる。「再開」で戻せる）

スマホのホーム画面に追加しておくと、アプリのように開ける（Safari の共有 →「ホーム画面に追加」）。

## 合言葉を変える

SQL Editor で実行:

```sql
update app_settings set value = '新しい合言葉' where key = 'counter_passcode';
```

各端末は次に開いたとき、新しい合言葉の入力を求められる。

## 本体に移るとき

`docs/SETUP.md` の手順で本体を用意し、Vercel の `NEXT_PUBLIC_COUNTER_ONLY` を消す（または `0`）。
単体モードで数えたデータは同じ表に入っているので、本体の「シール集計」からそのまま見られる。
単体モードを使わなくなったら、anon（公開キー）からの読み取りを止めるために SQL Editor で次を実行する:

```sql
revoke select on sticker_surveys, sticker_counts from anon;
```

## うまくいかないとき

| 症状 | 確認すること |
|---|---|
| 「NEXT_PUBLIC_SUPABASE_URL … が未設定です」 | Vercel の環境変数。変更後は Deployments → Redeploy |
| 正しい合言葉でも「合言葉が違います」 | `counter.sql` の最後の行を書き換えてから実行したか。8文字以上か |
| 「Could not find the function」 | `counter.sql` を実行したか |
| 他の人の数がすぐ出ない | 電波。届かなくても15秒ごとに読み直す |
