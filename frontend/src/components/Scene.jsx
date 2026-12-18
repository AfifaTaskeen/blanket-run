// Original illustration, drawn for this project (no stock imagery, no real people, no partner logos).
// A winter dusk: a collection centre on the left, a shelter with lit windows on the right, a volunteer on a scooter
// between them carrying a bundle, and the route they take. Amber is the only warm colour: the lights people are waiting by.
export default function Scene() {
  const flakes = [[40, 40], [120, 90], [210, 30], [300, 70], [380, 25], [460, 80], [540, 45], [600, 110], [80, 150], [260, 130], [430, 140], [570, 190], [30, 220], [340, 190]];
  return (
    <svg className="scene" viewBox="0 0 640 400" role="img" aria-label="Illustration: a volunteer on a scooter carries blankets from a collection centre to a shelter with lit windows on a snowy evening.">
      <rect width="640" height="400" fill="#DCE8F5" />
      <rect y="250" width="640" height="150" fill="#F5F8FC" />
      <rect y="300" width="640" height="100" fill="#FFFFFF" />
      {flakes.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 2.6 : 1.7} fill="#FFFFFF" opacity={i % 2 ? 0.85 : 1} />
      ))}

      {/* collection centre */}
      <g>
        <rect x="28" y="196" width="150" height="110" fill="#6F93C4" />
        <path d="M20 196 103 148l83 48z" fill="#2F5F9E" />
        <path d="M20 196 103 148l83 48" fill="none" stroke="#FFFFFF" strokeWidth="5" strokeLinejoin="round" opacity=".9" />
        <rect x="52" y="226" width="44" height="80" fill="#2F4D74" />
        <rect x="112" y="224" width="46" height="34" fill="#E8BD65" />
        <rect x="190" y="276" width="46" height="9" fill="#E8BD65" />
        <rect x="194" y="267" width="40" height="9" fill="#FFFFFF" stroke="#9FB2C6" />
        <rect x="190" y="258" width="46" height="9" fill="#4A78B5" />
        <rect x="193" y="249" width="38" height="9" fill="#E8BD65" />
      </g>

      {/* shelter */}
      <g>
        <rect x="456" y="178" width="156" height="128" fill="#6F93C4" />
        <path d="M446 178 534 120l88 58z" fill="#2F5F9E" />
        <path d="M446 178 534 120l88 58" fill="none" stroke="#FFFFFF" strokeWidth="5" strokeLinejoin="round" opacity=".9" />
        <rect x="480" y="206" width="30" height="34" fill="#E8BD65" />
        <rect x="528" y="206" width="30" height="34" fill="#E8BD65" />
        <rect x="576" y="206" width="22" height="34" fill="#E8BD65" opacity=".7" />
        <rect x="508" y="262" width="34" height="44" fill="#2F4D74" />
        <rect x="516" y="262" width="18" height="44" fill="#E8BD65" opacity=".4" />
      </g>

      {/* route */}
      <path d="M170 324 C 250 340, 330 352, 410 336 S 500 320, 520 312" fill="none" stroke="#2F5F9E" strokeWidth="3" strokeDasharray="2 10" strokeLinecap="round" />

      {/* volunteer on a scooter, carrying a bundle */}
      <g transform="translate(272 262)">
        <circle cx="12" cy="62" r="13" fill="#17263A" stroke="#6F93C4" strokeWidth="3" />
        <circle cx="94" cy="62" r="13" fill="#17263A" stroke="#6F93C4" strokeWidth="3" />
        <path d="M12 62h34l12-26h14l8 26" fill="none" stroke="#17263A" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M70 36l-4-20" stroke="#17263A" strokeWidth="5" strokeLinecap="round" />
        <path d="M60 16h18" stroke="#17263A" strokeWidth="5" strokeLinecap="round" />
        <circle cx="40" cy="-4" r="9" fill="#F2C9A5" />
        <path d="M30 6h20l6 30H26z" fill="#2F5F9E" />
        <path d="M50 14l18 4" stroke="#2F5F9E" strokeWidth="6" strokeLinecap="round" />
        <rect x="-12" y="22" width="34" height="28" fill="#E8BD65" />
        <rect x="-12" y="30" width="34" height="5" fill="#17263A" opacity=".25" />
        <rect x="-12" y="40" width="34" height="5" fill="#17263A" opacity=".25" />
      </g>
    </svg>
  );
}
