import { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { today } from '@/lib/utils';

/**
 * Christmas week (21–27 December, Sri Lanka time). Outside this window every
 * export here is a no-op, so the dashboards look exactly as usual.
 */
export function isChristmasWeek(date = today()) {
  const md = date.slice(5);
  return md >= '12-21' && md <= '12-27';
}

/** Dashboard greeting: the usual time-of-day greeting, with a festive touch during Christmas week. */
export function festiveGreeting(base: string, date = today()) {
  if (!isChristmasWeek(date)) return base;
  const md = date.slice(5);
  if (md === '12-25') return 'Merry Christmas';
  if (md === '12-24') return 'Happy Christmas Eve';
  return base;
}

// Fixed positions so the layout is stable between renders (no random jumps).
const FLAKES = [
  [4, 0, 9, 3], [11, 2.4, 11, 4], [19, 5.1, 8, 3], [27, 1.2, 12, 5], [35, 3.8, 10, 3], [43, 0.6, 9, 4], [51, 4.4, 13, 3],
  [59, 1.9, 10, 5], [67, 6.2, 9, 3], [74, 0.3, 11, 4], [81, 3.1, 12, 3], [88, 5.6, 9, 5], [95, 2.2, 10, 3],
] as const;
const LIGHTS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6'];

/**
 * Light Christmas decoration around a dashboard header: a string of softly
 * twinkling lights and a few drifting snowflakes. Purely decorative — it never
 * takes clicks, focus or screen-reader attention, and stays still for people
 * who prefer reduced motion.
 */
export function Festive({ children }: { children: ReactNode }) {
  if (!isChristmasWeek()) return <>{children}</>;
  return (
    <div className="relative">
      <div aria-hidden className="pointer-events-none absolute inset-x-0 -top-2 bottom-0 overflow-hidden motion-reduce:hidden">
        {FLAKES.map(([left, delay, dur, size], i) => (
          <span key={i} className="festive-flake absolute -top-2 rounded-full bg-sky-200/70 dark:bg-white/60" style={{ left: `${left}%`, width: size, height: size, animationDelay: `${delay}s`, animationDuration: `${dur}s` }} />
        ))}
      </div>
      <div aria-hidden className="pointer-events-none absolute -top-3 left-0 right-0 flex justify-between px-1 sm:right-auto sm:w-72 sm:gap-4 sm:justify-start">
        {Array.from({ length: 12 }).map((_, i) => (
          <span key={i} className="festive-light h-1.5 w-1.5 rounded-full" style={{ backgroundColor: LIGHTS[i % LIGHTS.length], color: LIGHTS[i % LIGHTS.length], animationDelay: `${(i % 4) * 0.6}s` }} />
        ))}
      </div>
      <div className="relative">{children}</div>
    </div>
  );
}

// Page-wide light snowfall: [left %, delay s, duration s, size px].
const SNOW = Array.from({ length: 28 }, (_, i) => [(i * 37) % 100 + (i % 3) * 0.7, (i * 1.7) % 14, 12 + (i * 5) % 9, 2 + (i % 3)] as const);

/**
 * Small snowflakes drifting down the whole window, on every page, during
 * Christmas week only (rendered once at the app root). It sits above the page but
 * below menus and dialogs, ignores the mouse, keyboard and screen readers, and
 * is hidden for people who prefer reduced motion — so nothing behind it is
 * ever blocked.
 */
export function SnowFall() {
  if (!isChristmasWeek()) return null;
  // Portalled to <body> so page entrance animations (transforms) can't trap it inside the page box.
  return createPortal(
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[25] overflow-hidden motion-reduce:hidden">
      {SNOW.map(([left, delay, dur, size], i) => (
        <span key={i} className="festive-snow absolute -top-3 rounded-full bg-sky-300/50 dark:bg-white/40" style={{ left: `${left}%`, width: size, height: size, animationDelay: `-${delay}s`, animationDuration: `${dur}s` }} />
      ))}
    </div>,
    document.body,
  );
}

/** Small tree after the greeting during Christmas week. */
export const FestiveMark = () => (isChristmasWeek() ? <span aria-hidden className="ml-1.5 inline-block">🎄</span> : null);
