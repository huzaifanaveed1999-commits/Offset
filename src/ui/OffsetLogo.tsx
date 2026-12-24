export function OffsetLogo({
  size = 24,
  accentColor = '#E26D43',
  className = '',
}: {
  size?: number;
  accentColor?: string;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`.trim()}
    >
      {/* Matte desk-instrument housing */}
      <rect width="32" height="32" rx="8" fill="#1C1A18" />
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="7.25"
        stroke="rgba(244,238,228,0.12)"
        strokeWidth="1.2"
      />
      {/* Warm bone outer offset dial ring */}
      <circle
        cx="14.5"
        cy="16"
        r="7.25"
        stroke="#F3EFE8"
        strokeWidth="2.1"
      />
      {/* Subtle sage counterweight tick at 12 o'clock */}
      <line
        x1="14.5"
        y1="6.4"
        x2="14.5"
        y2="9.1"
        stroke="#6BA882"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      {/* Cutout gap + offset terracotta hardware indicator dot */}
      <circle cx="21.5" cy="11.5" r="4.1" fill="#1C1A18" />
      <circle cx="21.5" cy="11.5" r="2.9" fill={accentColor} />
    </svg>
  );
}
