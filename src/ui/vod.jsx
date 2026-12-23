// Movies and Series: categories on the left, posters on the right; pages for provider and Plex titles.
import { useMemo, useState } from 'preact/hooks';
import { call, Fmt, ratingText, useQuery } from './lib';
import { nav, playPlex, playQueue, showToast, useStore } from './store';
import { Btn, CenterMessage, forgetPlace, Img, List, ProgressLine } from './components';

const CONTINUE = '__continue';
const FAVORITES = '__fav';
const RECENT = '__recent';
const PLEX_ERROR = 'plexerror:';
const COLS = 6;
const where = {}; // the category you were in, for movies and series

export function VodBrowser({ kind }) {
  const pid = useStore((s) => s.playlistId);
  const pl = (useStore((s) => s.playlists) || []).find((p) => p.id === pid);
  const gen = pl ? pl.vodGen : 0;
  const place = `${kind}|${pid}`;
  const [selected, setSelected] = useState(where[place] || RECENT);
  const [onPosters] = useState(!!where[place]);
  const cats = useQuery(() => call('vod.categories', pid, kind), [pid, kind], ['channel_groups']);
  const plexEntries = useQuery(() => call('vod.plexEntries', kind), [kind]);
  const entries = useMemo(() => [[CONTINUE, 'Continue watching'], [FAVORITES, 'Favorites'], [RECENT, 'Recently added'], ...(plexEntries.data || []), ...((cats.data || []).map((c) => [c.categoryId, c.name]))]
    .map(([id, name]) => ({ id, name })), [cats.data, plexEntries.data]);
  const tables = selected === FAVORITES ? ['favorites'] : selected === CONTINUE ? ['progress'] : [];
  const cards = useQuery(() => call('vod.cards', kind, pid, selected), [kind, pid, selected, gen], tables);

  const open = (card) => {
    where[place] = selected;
    if (card.id.startsWith('plex:')) {
      const [server, rk] = card.id.substring(5).split(':');
      nav.push({ name: kind === 'movie' ? 'plexMovie' : 'plexShow', serverId: server, ratingKey: rk });
    } else nav.push({ name: kind, playlistId: pid, id: card.id });
  };
  const choose = (it) => { if (it.id !== selected) { forgetPlace(`posters|${place}`); setSelected(it.id); } };
  if (!cats.data) return <CenterMessage title="Loading…" />;
  if (!gen && !cats.data.length && !(plexEntries.data || []).length) {
    return <CenterMessage title={kind === 'movie' ? 'No movies yet' : 'No series yet'} subtitle="They'll appear after the playlist finishes updating, if your provider has them." />;
  }
  const list = cards.loading && !cards.data ? null : cards.data;
  let body;
  if (cards.loading || !list) body = cards.error ? <CenterMessage title="Couldn't load this" subtitle={cards.error} /> : <CenterMessage title="Loading…" />;
  if (list && (!cards.loading || tables.length)) {
    if (list.length) {
      body = (
        <List key={selected} id={`posters|${place}`} className="posters" row={430} cols={COLS} items={list} autoFocus={onPosters} keyOf={(c) => c.id} onOk={open}
          render={(c) => <Poster card={c} />} />
      );
    } else if (selected.startsWith(PLEX_ERROR)) body = <CenterMessage title={`Can't reach the Plex server “${selected.substring(PLEX_ERROR.length)}”`} subtitle="It may be switched off, or not shared anymore. Choose servers in Settings › Plex servers." />;
    else body = <CenterMessage title={cards.error ? "Couldn't load this" : selected === CONTINUE ? 'Nothing in progress' : selected === FAVORITES ? 'No favorites yet' : 'Nothing here'} subtitle={cards.error || (selected === FAVORITES ? 'Open a title and choose Add to favorites.' : null)} />;
  }
  return (
    <div class="vod">
      <div class="cat-list"><List row={64} items={entries} initial={entries.findIndex((e) => e.id === selected)} autoFocus={!onPosters} keyOf={(e) => e.id} onOk={choose} render={(e) => <div class="list-item ell">{e.name}{e.id === selected ? <span class="mark" /> : null}</div>} /></div>
      <div class="vod-body">{body}</div>
    </div>
  );
}

function Poster({ card }) {
  return (
    <div class="poster">
      <div class="poster-img">
        <div class="poster-fallback">{card.title}</div>
        <Img src={card.image} />
        {ratingText(card.rating) ? <span class="badge">{ratingText(card.rating)}</span> : null}
        {card.progress != null ? <ProgressLine value={card.progress} className="poster-progress" /> : null}
      </div>
      <div class="poster-title clamp2">{card.title}</div>
    </div>
  );
}

const Backdrop = ({ src, opacity = 0.25 }) => <>{src ? <div class="backdrop-img" style={{ backgroundImage: `url("${src.replace(/"/g, '%22')}")`, opacity }} /> : null}<div class="backdrop-fade" /></>;
const ResumeInfo = ({ position, duration }) => (position > 60000 && duration > 0 ? <div class="row mb18"><ProgressLine value={position / duration} width={300} /><span class="muted ml12">{Fmt.duration(duration - position)} left</span></div> : null);
const favorite = async (key, pid) => { await call('favorites.toggle', key, pid); };

// ============================================================================ a movie

function MoviePage({ art, poster, title, meta, note, position, duration, plays, extra, plot, director, cast }) {
  return (
    <div class="detail">
      <Backdrop src={art} />
      <div class="detail-body">
        <div class="detail-poster"><Img src={poster} /></div>
        <div class="grow minw0">
          <div class="detail-title clamp2">{title}</div>
          {meta ? <div class="muted mt8">{meta}</div> : null}
          {note ? <div class="accent small mt8">{note}</div> : null}
          <div class="mt24" />
          <ResumeInfo position={position} duration={duration} />
          <div class="row buttons">
            {position > 60000 ? <><Btn primary autoFocus onClick={() => plays(true)}>Resume from {Fmt.clock(position)}</Btn><Btn onClick={() => plays(false)}>Play from the start</Btn></> : <Btn primary autoFocus onClick={() => plays(false)}>Play</Btn>}
            {extra}
          </div>
          {plot ? <div class="plot mt24 clamp7">{plot}</div> : null}
          {director ? <div class="muted small mt18 ell">Director: {director}</div> : null}
          {cast ? <div class="muted small mt8 clamp2">Cast: {cast}</div> : null}
        </div>
      </div>
    </div>
  );
}

export function MovieDetail({ playlistId: pid, id }) {
  const key = `movie:${pid}:${id}`;
  const data = useQuery(() => call('vod.movie', pid, id), [pid, id]);
  const info = useQuery(() => call('vod.movieInfo', pid, id), [pid, id]);
  const p = useQuery(() => call('progress.get', key), [key], ['progress']).data;
  const favs = useQuery(() => call('favorites.keys', pid), [pid], ['favorites']).data || [];
  if (!data.data) return <CenterMessage title={data.error || 'Loading…'} />;
  const { vod } = data.data;
  if (!vod) return <CenterMessage title="This movie is no longer available" />;
  const inf = info.data || {};
  const resume = p && !p.finished ? p.position : 0;
  const play = async (from) => { try { await playQueue([await call('vod.moviePlayable', pid, id, inf.ext)], 0, from ? resume : 0); } catch (e) { showToast(e.message); } };
  return (
    <MoviePage art={inf.backdrop || inf.image || vod.poster} poster={inf.image || vod.poster} title={vod.name} position={resume} duration={p ? p.duration : 0} plays={play}
      meta={[(inf.releaseDate || '').substring(0, 4) || vod.year, inf.genre, inf.duration && inf.duration !== '00:00:00' ? inf.duration : null, ratingText(inf.rating || vod.rating)].filter(Boolean).join('   ·   ')}
      extra={<Btn onClick={() => favorite(key, pid)}>{favs.includes(key) ? '★ In favorites' : 'Add to favorites'}</Btn>} plot={inf.plot} director={inf.director} cast={inf.cast} />
  );
}

export function PlexMovie({ serverId, ratingKey }) {
  const q = useQuery(() => call('plex.movie', serverId, ratingKey), [serverId, ratingKey]);
  const source = useQuery(() => call('plex.serverName', serverId), [serverId]).data;
  const it = q.data;
  if (!it) return <CenterMessage title={q.error ? "Couldn't load this from Plex" : 'Loading…'} subtitle={q.error} />;
  return (
    <MoviePage art={it.artImg} poster={it.img} title={it.title} note={it.convertNote} position={it.offset} duration={it.durationMs} plays={(from) => playPlex([it], 0, from)}
      meta={[it.year, it.genres.slice(0, 3).join(', '), it.durationMs > 0 ? Fmt.duration(it.durationMs) : null, it.contentRating, it.rating > 0 ? `★ ${it.rating.toFixed(1)}` : null, source].filter(Boolean).join('   ·   ')}
      extra={it.watched ? null : <Btn onClick={async () => { await call('plex.markWatched', serverId, it.ratingKey); q.reload(); showToast('Marked as watched'); }}>Mark as watched</Btn>}
      plot={it.summary} director={it.directors.join(', ')} cast={it.cast.join(', ')} />
  );
}

// ============================================================================ a show

function ShowPage({ id, art, poster, title, meta, plot, main, extra, seasons, season, onSeason, episodes, at, onPlay, problem }) {
  const list = episodes.filter((e) => e.season === season);
  return (
    <div class="detail">
      <Backdrop src={art} opacity={0.18} />
      <div class="detail-col">
        <div class="row series-head">
          <div class="series-poster"><Img src={poster} /></div>
          <div class="grow minw0 col">
            <div class="detail-title ell">{title}</div>
            {meta ? <div class="muted mt8 ell">{meta}</div> : null}
            <div class="dim clamp3 mt8">{plot || ''}</div>
            <div class="grow" />
            <div class="row buttons">{main}{extra}</div>
          </div>
        </div>
        {problem ? <div class="muted mt24">{problem}</div> : (
          <>
            {seasons.length > 1 ? <div class="row seasons scroller">{seasons.map((s) => <Btn key={s} small selected={s === season} onClick={() => onSeason(s)}>Season {s}</Btn>)}</div> : <div class="mt18" />}
            <div class="fill-rest">
              <List key={season} id={`episodes|${id}|${season}`} row={112} items={list} initial={Math.max(0, list.findIndex((e) => e.index === at))} keyOf={(e) => e.key} onOk={(e) => onPlay(e.index, true)}
                render={(e) => (
                  <div class="line-item episode">
                    {e.img ? <div class="ep-thumb"><Img src={e.img} /></div> : null}
                    <span class="ep-num">E{e.number}</span>
                    <div class="grow minw0">
                      <div class="ell">{e.title}{e.watched ? <span class="muted small">&nbsp;&nbsp;watched</span> : null}</div>
                      {e.plot ? <div class="small dim ell">{e.plot}</div> : null}
                      {e.progress > 0 && !e.watched ? <div class="mt8"><ProgressLine value={e.progress} width={270} /></div> : null}
                    </div>
                    <span class="muted small">{e.durationMs > 0 ? Fmt.duration(e.durationMs) : ''}</span>
                  </div>
                )} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
const seasonsText = (n) => (n ? `${n} season${n === 1 ? '' : 's'}` : null);

export function SeriesDetail({ playlistId: pid, id }) {
  const favKey = `series:${pid}:${id}`;
  const data = useQuery(() => call('vod.series', pid, id), [pid, id]);
  const info = useQuery(() => call('vod.seriesInfo', pid, id), [pid, id]);
  const progress = useQuery(() => call('progress.series', pid, id), [pid, id], ['progress']).data || [];
  const favs = useQuery(() => call('favorites.keys', pid), [pid], ['favorites']).data || [];
  const [season, setSeason] = useState(null);
  if (!data.data) return <CenterMessage title={data.error || 'Loading…'} />;
  const { series } = data.data;
  if (!series) return <CenterMessage title="This series is no longer available" />;
  const inf = info.data ? info.data.info : null;
  const playables = info.data ? info.data.playables : [];
  const eps = inf ? inf.episodes : [];
  const byKey = new Map(progress.map((p) => [p.key, p]));
  const last = progress.reduce((a, b) => (!a || b.updatedAt > a.updatedAt ? b : a), null);
  const seasons = [...new Set(eps.map((e) => e.season))];
  let at = null; // the episode to go on with
  if (last) { const i = playables.findIndex((x) => x.key === last.key); if (i >= 0) at = last.finished ? (i + 1 < playables.length ? i + 1 : null) : i; }
  const cur = season !== null ? season : at !== null ? playables[at].season : seasons[0];
  const play = (i, resume) => { const p = byKey.get(playables[i].key); playQueue(playables, i, resume && p && !p.finished ? p.position : 0); };
  const first = at !== null ? at : 0;
  return (
    <ShowPage id={favKey} art={(inf && inf.backdrop) || series.cover} poster={(inf && inf.cover) || series.cover} title={series.name} plot={inf && inf.plot}
      meta={[((inf && inf.releaseDate) || '').substring(0, 4) || series.year, (inf && inf.genre) || series.genre, seasonsText(seasons.length), ratingText((inf && inf.rating) || series.rating)].filter(Boolean).join('   ·   ')}
      main={playables.length ? <Btn primary autoFocus onClick={() => play(first, true)}>{at !== null ? 'Continue' : 'Play'} S{playables[first].season} E{playables[first].episode}</Btn> : null}
      extra={!info.data && !info.error ? null : <Btn onClick={() => favorite(favKey, pid)}>{favs.includes(favKey) ? '★ In favorites' : 'Add to favorites'}</Btn>}
      problem={info.error || (!info.data ? 'Loading episodes…' : !eps.length ? 'No episodes available' : null)} seasons={seasons} season={cur} onSeason={setSeason} at={at} onPlay={play}
      episodes={eps.map((e, i) => { const p = byKey.get(playables[i].key); return { key: playables[i].key, index: i, season: e.season, number: e.number, title: e.title || `Episode ${e.number}`, plot: e.plot, durationMs: (e.durationSecs || 0) * 1000, watched: !!(p && p.finished), progress: p && p.duration > 0 ? p.position / p.duration : 0 }; })} />
  );
}

export function PlexShow({ serverId, ratingKey }) {
  const q = useQuery(() => call('plex.show', serverId, ratingKey), [serverId, ratingKey]);
  const [season, setSeason] = useState(null);
  if (!q.data) return <CenterMessage title={q.error ? "Couldn't load this from Plex" : 'Loading…'} subtitle={q.error} />;
  const { show, episodes: eps } = q.data;
  const seasons = [...new Set(eps.map((e) => e.parentIndex).filter((x) => x != null))].sort((a, b) => a - b);
  let at = eps.findIndex((e) => e.offset > 60000 && !e.watched);
  if (at < 0) { let last = -1; eps.forEach((e, i) => { if (e.watched) last = i; }); at = eps.findIndex((e, i) => i > last && !e.watched); }
  const go = at >= 0 ? at : 0;
  return (
    <ShowPage id={`plex:${serverId}:${ratingKey}`} art={show.artImg} poster={show.img} title={show.title} plot={show.summary}
      meta={[show.year, show.genres.slice(0, 3).join(', '), seasonsText(seasons.length), show.leafCount ? `${show.viewedLeafCount}/${show.leafCount} watched` : null].filter(Boolean).join('   ·   ')}
      main={eps.length ? <Btn primary autoFocus onClick={() => playPlex(eps, go, at >= 0)}>{at >= 0 && eps[go].offset > 60000 ? 'Continue' : 'Play'} S{eps[go].parentIndex} E{eps[go].index}</Btn> : null}
      problem={eps.length ? null : 'No episodes available'} seasons={seasons} season={season !== null ? season : eps.length ? eps[go].parentIndex : 0} onSeason={setSeason} at={at} onPlay={(i, resume) => playPlex(eps, i, resume)}
      episodes={eps.map((e, i) => ({ key: e.ratingKey, index: i, season: e.parentIndex, number: e.index, title: e.title, plot: e.summary, img: e.img, durationMs: e.durationMs, watched: e.watched, progress: e.durationMs > 0 ? e.offset / e.durationMs : 0 }))} />
  );
}
