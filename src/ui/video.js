// Where the picture shows. The TV draws video behind the page, so the page's background leaves a hole there: the
// guide's preview box, or the whole screen in the player.
import { useEffect, useRef } from 'preact/hooks';
import { call } from './lib';

const pieces = () => [...document.querySelectorAll('#backdrop > div')];
function layout(r) {
  const [top, bottom, left, right] = pieces();
  const place = (el, x, y, w, h) => { Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${Math.max(0, w)}px`, height: `${Math.max(0, h)}px` }); };
  const W = window.innerWidth;
  const H = window.innerHeight;
  const hole = r || { x: 0, y: H, w: W, h: 0 };
  place(top, 0, 0, W, hole.y);
  place(bottom, 0, hole.y + hole.h, W, H - hole.y - hole.h);
  place(left, 0, hole.y, hole.x, hole.h);
  place(right, hole.x + hole.w, hole.y, W - hole.x - hole.w, hole.h);
  const o = document.getElementById('av-player');
  if (o) place(o, r ? r.x : 0, r ? r.y : 0, r ? r.w : W, r ? r.h : H);
}
export const hideVideo = () => layout(null);

/** The element the picture shows through. */
export function useVideoHole() {
  const ref = useRef(null);
  useEffect(() => {
    const b = ref.current.getBoundingClientRect();
    const r = { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) };
    layout(r);
    const k = 1920 / window.innerWidth;
    call('player.setRect', { x: Math.round(r.x * k), y: Math.round(r.y * k), w: Math.round(r.w * k), h: Math.round(r.h * k) });
    return hideVideo;
  }, []);
  return ref;
}
export function useFullVideo() {
  useEffect(() => {
    layout({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight });
    call('player.setRect', null);
    return hideVideo;
  }, []);
}
