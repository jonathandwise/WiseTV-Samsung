'use strict';
// Subtitle files next to a movie (Plex): SRT, WebVTT and the text of ASS/SSA. [{ from, to, text }], times in ms.
const time = (t) => {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(t);
  return m ? ((+(m[1] || 0) * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4].padEnd(3, '0') : null;
};
/** Without styling codes. Line breaks stay. */
const clean = (s) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>|\{\\[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h|&nbsp;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

function parse(text) {
  const out = [];
  const add = (from, to, t) => { const c = clean(t); if (from != null && to > from && c) out.push({ from, to, text: c }); };
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\[Script Info\]/im.test(body)) {
    let order = null;
    for (const line of body.split('\n')) {
      if (/^Format:/i.test(line)) order = line.slice(7).split(',').map((x) => x.trim().toLowerCase());
      const m = /^Dialogue:(.*)/i.exec(line);
      if (!m || !order) continue;
      const parts = m[1].split(',');
      add(time(parts[order.indexOf('start')] || ''), time(parts[order.indexOf('end')] || ''), parts.slice(order.length - 1).join(','));
    }
  } else {
    for (const b of body.split(/\n\s*\n/)) {
      const lines = b.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const [a, z] = lines[i].split('-->');
      add(time(a), time(z), lines.slice(i + 1).join('\n'));
    }
  }
  return out.sort((a, b) => a.from - b.from);
}
/** What to show at `ms`. */
const at = (list, ms) => list.filter((s) => s.from <= ms && s.to > ms).map((s) => s.text).join('\n');

module.exports = { parse, at, clean };
