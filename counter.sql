-- =====================================================================
-- Toloc OS — カウンター単体モード（シール集計だけを、サーバーなしで動かす）
--
-- schema.sql を実行したあとに、このファイルを SQL Editor で全体を実行する（何度実行しても安全）。
-- 最後の行の合言葉（パスコード）を自分で決めた値に書き換えてから実行すること。
--
-- 仕組み:
--   - 画面（ブラウザ）が公開キー（anon）で Supabase に直接つなぐ
--   - 読み取り: 集計と数だけ anon に許可（Realtime で全員の画面に即時反映）
--   - 書き込み: 下の counter_* 関数だけ。どれも合言葉を確かめてから実行する
--   - 押した記録（sticker_taps）と合言葉の表は anon から見えない
-- =====================================================================

-- 合言葉などの設定（anon からは読めない）
create table if not exists app_settings (
    key text primary key,
    value text not null
);
alter table app_settings enable row level security;

-- Realtime で「自分の操作」と突き合わせるための目印
alter table sticker_counts add column if not exists last_tap_id text;

-- 都道府県（backend/stickers.py・frontend/lib/stickersApi.ts と一致させる）
create or replace function sticker_prefs()
returns text[]
language sql
immutable
as $$
    select array[
        '北海道','青森県','岩手県','宮城県','秋田県','山形県','福島県','茨城県','栃木県','群馬県','埼玉県','千葉県',
        '東京都','神奈川県','新潟県','富山県','石川県','福井県','山梨県','長野県','岐阜県','静岡県','愛知県','三重県',
        '滋賀県','京都府','大阪府','兵庫県','奈良県','和歌山県','鳥取県','島根県','岡山県','広島県','山口県','徳島県',
        '香川県','愛媛県','高知県','福岡県','佐賀県','長崎県','熊本県','大分県','宮崎県','鹿児島県','沖縄県','海外'
    ]::text[]
$$;

-- 合言葉の確認（違えば例外）
create or replace function counter_require(p_code text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    expected text;
begin
    select value into expected from app_settings where key = 'counter_passcode';
    -- 合言葉が未設定・書き換え忘れ・短すぎる場合は誰も書き込めない
    if expected is null or length(expected) < 8 or expected = 'ここを合言葉に書き換える'
       or p_code is distinct from expected then
        raise exception '合言葉が違います' using errcode = '28000';
    end if;
end;
$$;

create or replace function counter_check(p_code text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
    perform counter_require(p_code);
    return true;
end;
$$;

-- 色の検査: 1〜8色、決まった色だけ、重複なし、意味は1〜20文字
create or replace function counter_check_colors(p_colors jsonb)
returns void
language plpgsql
as $$
declare
    n int;
begin
    if p_colors is null or jsonb_typeof(p_colors) <> 'array' then
        raise exception '色の指定が正しくありません';
    end if;
    n := jsonb_array_length(p_colors);
    if n < 1 or n > 8 then
        raise exception '色は1〜8個にしてください';
    end if;
    if exists (
        select 1 from jsonb_array_elements(p_colors) c
        where jsonb_typeof(c) <> 'object'
           or not (c->>'key' = any (array['red','blue','yellow','green','orange','purple','pink','gray']))
           or coalesce(length(btrim(c->>'label')), 0) not between 1 and 20
    ) then
        raise exception '色の指定が正しくありません';
    end if;
    if (select count(distinct c->>'key') from jsonb_array_elements(p_colors) c) <> n then
        raise exception '同じ色が重複しています';
    end if;
end;
$$;

create or replace function counter_get_survey(p_id uuid)
returns sticker_surveys
language plpgsql
security definer
set search_path = public
as $$
declare
    s sticker_surveys%rowtype;
begin
    select * into s from sticker_surveys where id = p_id and deleted_at is null;
    if not found then
        raise exception '集計が見つかりません';
    end if;
    return s;
end;
$$;

create or replace function counter_create_survey(
    p_code text, p_title text, p_date date, p_location text, p_colors jsonb
)
returns sticker_surveys
language plpgsql
security definer
set search_path = public
as $$
declare
    s sticker_surveys%rowtype;
begin
    perform counter_require(p_code);
    if coalesce(length(btrim(p_title)), 0) not between 1 and 200 then
        raise exception '名前は1〜200文字にしてください';
    end if;
    perform counter_check_colors(p_colors);
    insert into sticker_surveys (title, survey_date, location, colors, status, created_by)
    values (btrim(p_title), p_date, nullif(btrim(left(p_location, 200)), ''), p_colors, 'active', 'カウンター')
    returning * into s;
    return s;
end;
$$;

-- 送られた項目だけ変える（p_set に含まれる名前: title / survey_date / location / colors / status）
create or replace function counter_update_survey(
    p_code text, p_id uuid, p_set text[], p_title text, p_date date, p_location text, p_colors jsonb, p_status text
)
returns sticker_surveys
language plpgsql
security definer
set search_path = public
as $$
declare
    s sticker_surveys%rowtype;
begin
    perform counter_require(p_code);
    s := counter_get_survey(p_id);
    if 'title' = any (p_set) then
        if coalesce(length(btrim(p_title)), 0) not between 1 and 200 then
            raise exception '名前は1〜200文字にしてください';
        end if;
        s.title := btrim(p_title);
    end if;
    if 'survey_date' = any (p_set) then
        s.survey_date := p_date;
    end if;
    if 'location' = any (p_set) then
        s.location := nullif(btrim(left(p_location, 200)), '');
    end if;
    if 'colors' = any (p_set) then
        perform counter_check_colors(p_colors);
        -- 数が入っている色は外せない
        if exists (
            select 1 from sticker_counts c
            where c.survey_id = p_id and c.count > 0
              and not exists (select 1 from jsonb_array_elements(p_colors) x where x->>'key' = c.color)
        ) then
            raise exception '数が入っている色は外せません';
        end if;
        s.colors := p_colors;
    end if;
    if 'status' = any (p_set) then
        if p_status not in ('active', 'done') then
            raise exception '状態が正しくありません';
        end if;
        s.status := p_status;
    end if;
    update sticker_surveys
    set title = s.title, survey_date = s.survey_date, location = s.location, colors = s.colors,
        status = s.status, updated_at = now()
    where id = p_id
    returning * into s;
    return s;
end;
$$;

create or replace function counter_delete_survey(p_code text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    perform counter_require(p_code);
    perform counter_get_survey(p_id);
    update sticker_surveys set deleted_at = now(), deleted_by = 'カウンター', updated_at = now() where id = p_id;
end;
$$;

-- 1回分を数える。p_device は端末ごとの目印（「自分の直前を取り消す」に使う）
create or replace function counter_tap(
    p_code text, p_survey uuid, p_pref text, p_color text, p_device text, p_tap_id text
)
returns setof sticker_counts
language plpgsql
security definer
set search_path = public
as $$
declare
    s sticker_surveys%rowtype;
    r sticker_counts%rowtype;
begin
    perform counter_require(p_code);
    s := counter_get_survey(p_survey);
    if s.status = 'done' then
        raise exception '終了した集計です。再開してから数えてください';
    end if;
    if not (p_pref = any (sticker_prefs())) then
        raise exception '都道府県が正しくありません';
    end if;
    if not exists (select 1 from jsonb_array_elements(s.colors) x where x->>'key' = p_color) then
        raise exception 'この集計に無い色です';
    end if;
    if coalesce(length(p_device), 0) not between 1 and 80 then
        raise exception '端末の目印が正しくありません';
    end if;
    insert into sticker_taps (survey_id, pref, color, actor) values (p_survey, p_pref, p_color, 'device:' || p_device);
    insert into sticker_counts (survey_id, pref, color, count, last_tap_id)
    values (p_survey, p_pref, p_color, 1, left(p_tap_id, 64))
    on conflict (survey_id, pref, color)
    do update set count = sticker_counts.count + 1, updated_at = now(), last_tap_id = left(p_tap_id, 64)
    returning * into r;
    return next r;
end;
$$;

-- この端末が最後に押した1回を取り消す（無ければ何も返さない）
create or replace function counter_undo(p_code text, p_survey uuid, p_device text)
returns setof sticker_counts
language plpgsql
security definer
set search_path = public
as $$
declare
    s sticker_surveys%rowtype;
    t sticker_taps%rowtype;
    r sticker_counts%rowtype;
begin
    perform counter_require(p_code);
    s := counter_get_survey(p_survey);
    if s.status = 'done' then
        raise exception '終了した集計です。再開してから操作してください';
    end if;
    select * into t from sticker_taps
    where survey_id = p_survey and actor = 'device:' || p_device and not undone
    order by id desc
    limit 1
    for update skip locked;
    if not found then
        return;
    end if;
    update sticker_taps set undone = true where id = t.id;
    update sticker_counts set count = greatest(0, count - 1), updated_at = now(), last_tap_id = null
    where survey_id = p_survey and pref = t.pref and color = t.color
    returning * into r;
    if found then
        return next r;
    end if;
end;
$$;

-- 全ての数を0にする（各画面へ変更が届くよう、行は消さずに0にする）
create or replace function counter_reset(p_code text, p_survey uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
    perform counter_require(p_code);
    perform counter_get_survey(p_survey);
    delete from sticker_taps where survey_id = p_survey;
    update sticker_counts set count = 0, updated_at = now(), last_tap_id = null where survey_id = p_survey;
    update sticker_surveys set updated_at = now() where id = p_survey;
end;
$$;

-- ---------------------------------------------------------------------
-- 権限
-- ---------------------------------------------------------------------
grant usage on schema public to anon;
grant select on sticker_surveys, sticker_counts to anon;

drop policy if exists counter_read_surveys on sticker_surveys;
create policy counter_read_surveys on sticker_surveys for select to anon using (deleted_at is null);
drop policy if exists counter_read_counts on sticker_counts;
create policy counter_read_counts on sticker_counts for select to anon using (
    exists (select 1 from sticker_surveys s where s.id = survey_id and s.deleted_at is null)
);

-- 関数は既定で誰でも実行できるため、いったん外してから必要なものだけ anon に許す
revoke execute on function counter_require(text) from public, anon, authenticated;
revoke execute on function counter_get_survey(uuid) from public, anon, authenticated;
revoke execute on function counter_check_colors(jsonb) from public, anon, authenticated;
revoke execute on function counter_check(text) from public, authenticated;
revoke execute on function counter_create_survey(text, text, date, text, jsonb) from public, authenticated;
revoke execute on function counter_update_survey(text, uuid, text[], text, date, text, jsonb, text) from public, authenticated;
revoke execute on function counter_delete_survey(text, uuid) from public, authenticated;
revoke execute on function counter_tap(text, uuid, text, text, text, text) from public, authenticated;
revoke execute on function counter_undo(text, uuid, text) from public, authenticated;
revoke execute on function counter_reset(text, uuid) from public, authenticated;
grant execute on function counter_check(text) to anon;
grant execute on function counter_create_survey(text, text, date, text, jsonb) to anon;
grant execute on function counter_update_survey(text, uuid, text[], text, date, text, jsonb, text) to anon;
grant execute on function counter_delete_survey(text, uuid) to anon;
grant execute on function counter_tap(text, uuid, text, text, text, text) to anon;
grant execute on function counter_undo(text, uuid, text) to anon;
grant execute on function counter_reset(text, uuid) to anon;
grant execute on function sticker_prefs() to anon;

-- Realtime（変更を全員の画面へ）
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['sticker_surveys', 'sticker_counts'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 合言葉（8文字以上の、推測されにくいものに書き換えてから実行する）
-- ---------------------------------------------------------------------
insert into app_settings (key, value) values ('counter_passcode', 'ここを合言葉に書き換える')
on conflict (key) do update set value = excluded.value;
