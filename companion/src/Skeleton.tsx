/** A calm placeholder in the shape of what is coming: lines that shimmer instead of "Loading…". */
export function Skeleton({ rows = 3, avatar = false }: { rows?: number; avatar?: boolean }) {
  return (
    <div className="skel" aria-busy="true" aria-live="polite">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skel-row">
          {avatar && <span className="skel-box" />}
          <span className="skel-line" style={{ width: `${88 - ((i * 17) % 40)}%` }} />
        </div>
      ))}
    </div>
  );
}
