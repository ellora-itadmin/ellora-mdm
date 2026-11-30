import { useEffect, useState } from 'react';

// Numbers ease up to their value (Apple-style), unless the user prefers reduced motion.
function useCountUp(target: number, ms = 900) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !Number.isFinite(target)) { setN(target); return; }
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min((t - start) / ms, 1);
      setN(Math.round(target * (1 - Math.pow(1 - p, 4))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return n;
}

export default function StatCard({
  label,
  value,
  sub,
  accent
}: {
  label: string;
  value: string | number;
  sub?: string;
  accent?: string;
}) {
  const numeric = typeof value === 'number';
  const animated = useCountUp(numeric ? (value as number) : 0);
  return (
    <div className="card stat" style={{ padding: '20px 22px', flex: 1, minWidth: 170 }}>
      <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)', marginBottom: 10, letterSpacing: '0.01em' }}>{label}</div>
      <div
        style={{
          fontFamily: 'var(--font-display)',
          fontSize: 40,
          fontWeight: 300,
          lineHeight: 1,
          letterSpacing: '-0.03em',
          color: accent || 'var(--text)',
          fontVariantNumeric: 'tabular-nums'
        }}
      >
        {numeric ? animated : value}
      </div>
      {sub && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 8 }}>{sub}</div>}
    </div>
  );
}
