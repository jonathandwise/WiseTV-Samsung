// Search across channels, the TV guide, movies, series and Plex.
import { useEffect, useState } from 'preact/hooks';
import { call, Fmt } from './lib';
import { isFavorite, nav, setSetting, setState, showToast, toggleFavorite, tune, useStore } from './store';
import { CenterMessage, forgetPlace, Img, List, Spinner, TextInput } from './components';
import { nowOn } from './guide';

let last = { q: '', results: null };

export function SearchScreen() {
  const pid = useStore((s) => s.playlistId);
  const history = useStore((s) => s.settings.searchHistory) || [];
  useStore((s) => s.favoriteChanges);
  const [query, setQuery] = useState(last.q);
  const [results, setResults] = useState(last.results);
  const [busy, setBusy] = useState(null);
  const [back] = useState(!!last.results);
  const q = query.trim();

  useEffect(() => {
    if (last.q === query && last.results) return undefined; // back from a result
    last = { q: query, results: null };
    forgetPlace('search');
    if (q.length < 2) { setResults(null); setBusy(null); return undefined; }
    let alive = true;
    const show = (r) => { if (alive) { last.results = r; setResults(r); } };
    const t = setTimeout(async () => {
      setBusy('Searching…');
      try {
        // What's on the TV shows at once; the guide has to be read through, and Plex servers (a friend's may be off) come last.
        let r = await call('search.run', pid, q);
        show(r);
        if (alive) setBusy('Searching the TV guide…');
        r = { ...r, programs: await call('search.programs', pid, q, () => alive) };
        show(r);
        if (alive) setBusy('Searching Plex…');
        show({ ...r, plex: await call('search.plex', q) });
      } catch (e) { if (alive) showToast(e.message); } finally { if (alive) setBusy(null); }
      if (alive) setSetting('searchHistory', [q, ...history.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 10));
    }, 500);
    return () => { alive = false; clearTimeout(t); };
  }, [query, pid]);

  const menu = async (c, p) => setState({ programMenu: { channel: c, program: p || await nowOn(c) } });
  const items = [];
  const add = (header, list) => { if (list.length) items.push({ header }, ...list); };
  if (q.length < 2 && history.length) {
    add('Recent searches', history.map((h) => ({ title: h, ok: () => setQuery(h) })).concat({ title: 'Clear search history', quiet: true, ok: () => { setSetting('searchHistory', []); showToast('Search history cleared'); } }));
  } else if (results) {
    add('Channels', results.channels.map((c) => ({ title: (isFavorite(c) ? '★ ' : '') + c.name, sub: `${c.number} · ${c.groupName}`, img: c.logo, channel: c, ok: () => tune(c, true) })));
    add('On TV', results.programs.map(({ p, c }) => ({
      title: p.title, sub: `${Fmt.day(p.start)} ${Fmt.range(p.start, p.stop)} · ${c.name}`, img: c.logo, channel: c, program: p, ok: () => (p.start <= Date.now() && p.stop > Date.now() ? tune(c, true) : menu(c, p)),
    })));
    add('Movies', results.movies.map((v) => ({ title: v.name, sub: v.year || 'Movie', img: v.poster, poster: true, ok: () => nav.push({ name: 'movie', playlistId: pid, id: v.streamId }) })));
    add('Series', results.series.map((s) => ({ title: s.name, sub: s.year || 'Series', img: s.cover, poster: true, ok: () => nav.push({ name: 'series', playlistId: pid, id: s.seriesId }) })));
    add('Plex', results.plex.map((it) => ({
      title: it.type === 'episode' ? `${it.grandparentTitle} · S${it.parentIndex} E${it.index}` : it.title, sub: it.type === 'movie' ? `Movie${it.year ? ` · ${it.year}` : ''}` : it.type === 'show' ? 'Series' : it.title, img: it.img, poster: true,
      ok: () => nav.push(it.type === 'movie' ? { name: 'plexMovie', serverId: it.serverId, ratingKey: it.ratingKey } : { name: 'plexShow', serverId: it.serverId, ratingKey: it.type === 'show' ? it.ratingKey : it.grandparentRatingKey }),
    })));
  }
  return (
    <div class="page">
      <TextInput label="Search channels, programs, movies and series" value={query} onInput={setQuery} autoFocus={!back} placeholder="Press OK to type" />
      <div class="row muted small mt8 search-note">{busy ? <Spinner text={busy} /> : items.some((i) => i.channel) ? 'On a channel  ·  Hold OK: options  ·  Play/Pause: favorite' : ''}</div>
      <div class="fill-rest">
        {items.length ? (
          <List id="search" key={q.length < 2 ? 'history' : 'results'} row={92} items={items} autoFocus={back} onOk={(it) => it.ok()} onOptions={(it) => { if (it.channel) menu(it.channel, it.program); }} onFavorite={(it) => { if (it.channel) toggleFavorite(it.channel); }}
            render={(it) => (
              <div class="line-item">
                {it.img !== undefined ? <div class={it.poster ? 'result-img poster-thumb' : 'result-img'}><Img src={it.img} fit={it.poster ? 'cover' : 'contain'} /></div> : null}
                <div class="grow minw0"><div class={`ell ${it.quiet ? 'muted' : ''}`}>{it.title}</div>{it.sub ? <div class="small dim ell">{it.sub}</div> : null}</div>
              </div>
            )} />
        ) : <CenterMessage title={q.length < 2 ? 'Type at least two letters' : busy || !results ? 'Searching…' : `Nothing found for “${q}”`} />}
      </div>
    </div>
  );
}
