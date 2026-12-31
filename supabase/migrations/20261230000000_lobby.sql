-- Creating, joining and looking up games.
--
-- Browsers never touch the tables: row level security is on with no policies, so the
-- only way in is create_game, join_game, switch_faction and get_game at the bottom of this file.

create table public.games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  player_count int not null check (player_count between 2 and 10),
  map_size text not null check (map_size in ('small', 'normal', 'large', 'extra-large', 'expansive')),
  faction_mode text not null check (faction_mode in ('random', 'selected')),
  faction_pool text[] not null,
  share_factions boolean not null,
  time_frame_minutes int not null check (time_frame_minutes in (1, 5, 10, 60, 720, 1440, 10080)),
  -- 'now' starts the game when the last player joins, 'next' at the next time frame after that.
  start_rule text not null check (start_rule in ('now', 'next')),
  -- The host's time zone, which decides when a day or a week begins.
  time_zone text not null,
  created_at timestamptz not null default now(),
  -- Set when the last player joins.
  starts_at timestamptz,
  constraint enough_factions check (
    cardinality(faction_pool) >= case when share_factions then 1 else player_count end
  )
);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games (id) on delete cascade,
  seat int not null,
  faction text not null,
  -- Secret: whoever holds it is this player.
  token uuid not null unique default gen_random_uuid(),
  joined_at timestamptz not null default now(),
  unique (game_id, seat)
);

alter table public.games enable row level security;
alter table public.players enable row level security;

-- The first time frame boundary after p_from, on the clock of p_time_zone. Days begin at
-- 00:00 and weeks on Monday (2001-01-01 was one).
create function public.next_start(p_from timestamptz, p_minutes int, p_time_zone text)
returns timestamptz language sql stable set search_path = '' as $$
  select (
    date_bin(make_interval(mins => p_minutes), p_from at time zone p_time_zone, timestamp '2001-01-01')
    + make_interval(mins => p_minutes)
  ) at time zone p_time_zone;
$$;

-- Refuses a faction that a player can't pick: outside the pool, or another player's.
create function public.check_faction(g public.games, p_faction text, p_player_id uuid default null)
returns void language plpgsql stable set search_path = '' as $$
begin
  if p_faction is null or p_faction <> all (g.faction_pool) then
    raise exception 'Choose one of the factions in this game.';
  end if;
  if not g.share_factions and exists (
    select 1 from public.players
    where game_id = g.id and faction = p_faction and id is distinct from p_player_id
  ) then
    raise exception 'Another player already has that faction.';
  end if;
end;
$$;

-- Seats a player, settles their faction, and schedules the start once the game is full.
create function public.add_player(p_game_id uuid, p_faction text)
returns uuid language plpgsql set search_path = '' as $$
declare
  g public.games;
  v_count int;
  v_taken text[];
  v_faction text;
  v_token uuid;
begin
  -- The lock makes simultaneous joins take turns.
  select * into g from public.games where id = p_game_id for update;
  select count(*), coalesce(array_agg(faction), '{}') into v_count, v_taken
    from public.players where game_id = g.id;

  if v_count >= g.player_count then
    raise exception 'This game is full.';
  end if;

  if g.faction_mode = 'random' then
    select f into v_faction from unnest(g.faction_pool) f
      where g.share_factions or f <> all (v_taken)
      order by random() limit 1;
  else
    perform public.check_faction(g, p_faction);
    v_faction := p_faction;
  end if;

  insert into public.players (game_id, seat, faction)
    values (g.id, v_count + 1, v_faction) returning token into v_token;

  if v_count + 1 = g.player_count then
    update public.games set starts_at = case g.start_rule
      when 'now' then clock_timestamp()
      else public.next_start(clock_timestamp(), g.time_frame_minutes, g.time_zone)
    end where id = g.id;
  end if;

  return v_token;
end;
$$;

-- Supabase lets browsers call every public function by default; these are internal.
revoke execute on function public.next_start, public.check_faction, public.add_player from public, anon, authenticated;

create function public.create_game(
  p_players int,
  p_map_size text,
  p_faction_mode text,
  p_faction_pool text[],
  p_share_factions boolean,
  p_time_frame_minutes int,
  p_start_rule text,
  p_time_zone text,
  p_faction text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  -- No I, L, O, 0 or 1, which are easy to mix up.
  c_letters constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text;
  v_game_id uuid;
  v_time_zone text := p_time_zone;
begin
  if cardinality(p_faction_pool) > 50
    or exists (select 1 from unnest(p_faction_pool) f where f is null or f !~ '^[a-z0-9-]{1,40}$')
    or cardinality(p_faction_pool) <> (select count(distinct f) from unnest(p_faction_pool) f)
  then
    raise exception 'That faction pool is not valid.';
  end if;

  -- A browser can know a time zone that this database doesn't.
  begin
    perform now() at time zone v_time_zone;
  exception when invalid_parameter_value then
    v_time_zone := 'UTC';
  end;

  loop
    select string_agg(substr(c_letters, 1 + floor(random() * length(c_letters))::int, 1), '')
      into v_code from generate_series(1, 6);
    begin
      insert into public.games (
        code, player_count, map_size, faction_mode, faction_pool, share_factions,
        time_frame_minutes, start_rule, time_zone
      ) values (
        v_code, p_players, p_map_size, p_faction_mode, p_faction_pool, p_share_factions,
        p_time_frame_minutes, p_start_rule, v_time_zone
      ) returning id into v_game_id;
      exit;
    exception when unique_violation then
      -- The code is in use: try another.
    end;
  end loop;

  return jsonb_build_object('code', v_code, 'token', public.add_player(v_game_id, p_faction));
end;
$$;

create function public.join_game(p_code text, p_faction text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_game_id uuid;
begin
  select id into v_game_id from public.games where code = p_code;
  if v_game_id is null then
    raise exception 'There is no game with that code.';
  end if;
  return jsonb_build_object('code', p_code, 'token', public.add_player(v_game_id, p_faction));
end;
$$;

-- What a browser may know about a game, or null if there is none with that code.
create function public.get_game(p_code text, p_token uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'code', g.code,
    'players', g.player_count,
    'mapSize', g.map_size,
    'factionMode', g.faction_mode,
    'factionPool', g.faction_pool,
    'shareFactions', g.share_factions,
    'timeFrameMinutes', g.time_frame_minutes,
    'startRule', g.start_rule,
    'startsAt', g.starts_at,
    'now', now(),
    'seats', (
      select jsonb_agg(jsonb_build_object('seat', p.seat, 'faction', p.faction) order by p.seat)
      from public.players p where p.game_id = g.id
    ),
    'yourSeat', (select p.seat from public.players p where p.game_id = g.id and p.token = p_token)
  )
  from public.games g where g.code = p_code;
$$;

-- Changes a player's faction before the game starts, and returns the updated game.
create function public.switch_faction(p_code text, p_token uuid, p_faction text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
  v_player_id uuid;
begin
  select * into g from public.games where code = p_code for update;
  select id into v_player_id from public.players where game_id = g.id and token = p_token;
  if v_player_id is null then
    raise exception 'You are not in this game.';
  elsif g.faction_mode <> 'selected' then
    raise exception 'Factions are random in this game.';
  elsif g.starts_at <= clock_timestamp() then
    raise exception 'This game has already started.';
  end if;
  perform public.check_faction(g, p_faction, v_player_id);
  update public.players set faction = p_faction where id = v_player_id;
  return public.get_game(p_code, p_token);
end;
$$;

grant execute on function public.create_game, public.join_game, public.switch_faction, public.get_game to anon, authenticated;
