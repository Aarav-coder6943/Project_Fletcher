const BARS = 16;

/**
 * A small waveform that animates only while the examiner speaks or the
 * microphone is live. Static otherwise — no decorative motion.
 */
export function Waveform({
  active,
  tone = 'signal',
  height = 28,
}: {
  active: boolean;
  tone?: 'signal' | 'ash';
  height?: number;
}) {
  const color = tone === 'signal' ? 'bg-signal' : 'bg-ash';
  return (
    <div
      aria-hidden="true"
      className="flex items-center gap-[3px]"
      style={{ height }}
      data-active={active ? 'true' : 'false'}
    >
      {Array.from({ length: BARS }, (_, i) => (
        <span
          key={i}
          className={`w-[3px] rounded-full ${color} ${active ? 'wave-bar' : ''}`}
          style={{
            height,
            animationDelay: `${(i % 5) * 110 + i * 20}ms`,
            transform: active ? undefined : 'scaleY(0.18)',
            opacity: active ? 1 : 0.4,
            transition: 'opacity 200ms ease',
          }}
        />
      ))}
    </div>
  );
}
