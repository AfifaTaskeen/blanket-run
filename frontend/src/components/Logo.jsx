// The mark: a folded blanket (the fold is the corner turned down) with a tick in it: "accounted for".
export function LogoMark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false" className="logo__mark">
      <rect width="32" height="32" rx="7" fill="#2F5F9E" />
      <path d="M6 8h20v16H6z" fill="#FFFFFF" />
      <path d="M26 8v6h-6z" fill="#DCE8F5" />
      <path d="M26 8l-6 6" stroke="#2F5F9E" strokeWidth="1.5" />
      <path d="M10 17l3.5 3.5L20 13.5" fill="none" stroke="#2F5F9E" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Logo({ href = '#/', inverse = false }) {
  return (
    <a className={`logo ${inverse ? 'logo--inverse' : ''}`} href={href} aria-label="Blanket Run, home">
      <LogoMark />
      <span className="logo__word">Blanket Run</span>
    </a>
  );
}
