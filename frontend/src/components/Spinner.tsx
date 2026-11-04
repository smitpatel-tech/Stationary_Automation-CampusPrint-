interface SpinnerProps {
  fullscreen?: boolean;
  size?: 'sm' | 'md';
  label?: string;
}

export default function Spinner({ fullscreen, size, label }: SpinnerProps) {
  const cls = `spinner${size === 'sm' ? ' spinner-sm' : ''}`;
  if (fullscreen) {
    return (
      <div className="spinner-fullscreen">
        <div style={{ display:'flex', flexDirection:'column', alignItems:'center', gap:12 }}>
          <div className={cls} />
          {label && <span style={{ color:'var(--muted)', fontSize:14 }}>{label}</span>}
        </div>
      </div>
    );
  }
  return (
    <div style={{ display:'flex', alignItems:'center', gap:8 }}>
      <div className={cls} />
      {label && <span style={{ color:'var(--muted)', fontSize:14 }}>{label}</span>}
    </div>
  );
}
