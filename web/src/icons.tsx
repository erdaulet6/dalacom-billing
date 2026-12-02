import { useId } from 'react';

/** Фирменный глобус DALACOM (тот же рисунок, что в интро). */
export function Globe({ className }: { className?: string }) {
  const id = useId().replace(/:/g, '');
  return (
    // overflow: visible — точка-спутник (cx 62, r 3.6) выходит за рамку 64×64 и иначе обрезается
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true" overflow="visible" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#16B262" /><stop offset=".5" stopColor="#12B5C2" /><stop offset="1" stopColor="#0B6BDB" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#g${id})`} strokeLinecap="round">
        <circle cx="32" cy="32" r="26" strokeWidth="4.2" />
        <ellipse cx="32" cy="32" rx="11" ry="26" strokeWidth="3" />
        <path d="M7 32h50M11 19.5h42M11 44.5h42" strokeWidth="2.6" />
        <ellipse cx="32" cy="32" rx="34" ry="10" strokeWidth="2.4" transform="rotate(-24 32 32)" />
      </g>
      <circle cx="62" cy="18" r="3.6" fill="#16B262" />
    </svg>
  );
}

const P: Record<string, string> = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm9 16-4.2-4.2',
  route: 'M5 6h4v4H5zM15 14h4v4h-4zM9 8h4a2 2 0 0 1 2 2v4',
  box: 'M4 7l8-4 8 4v10l-8 4-8-4V7Zm0 0 8 4 8-4M12 11v10',
  order: 'M7 3h10v18H7zM10 8h4M10 12h4M10 16h2',
  log: 'M5 5h14M5 10h14M5 15h9M5 20h6',
  ont: 'M3 13h18v6H3zM7 16h.01M11 16h.01M8 13l-2-6M16 13l2-6',
  sim: 'M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  alert: 'M12 3 2 20h20L12 3Zm0 6v5m0 3h.01',
  olt: 'M3 5h18v5H3zM3 14h18v5H3zM7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6',
  odf: 'M5 3h14v18H5zM9 7h6M9 11h6M9 15h6',
  splitter: 'M3 12h6M9 12l6-6M9 12l6-2M9 12l6 2M9 12l6 6M15 6h5M15 10h5M15 14h5M15 18h5',
  home: 'M3 11 12 4l9 7v9H3v-9ZM9 20v-6h6v6',
  signal: 'M4 18h2v2H4zM9 14h2v6H9zM14 10h2v10h-2zM19 5h2v15h-2z',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M5 19h14',
  back: 'M15 6l-6 6 6 6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 8v5m0-8.5h.01',
  mcp: 'M4 12h4l2-5 4 10 2-5h4',
  plug: 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8ZM12 16v5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 15v2',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  eyeOff: 'M3 3l18 18M10.6 6.1A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3.2 3.9M6.6 7.5C4 9.2 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2',
  arrow: 'M5 12h14m0 0-5-5m5 5-5 5',
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={P[name] ?? P.box} />
    </svg>
  );
}
