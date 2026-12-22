export function OffsetLogo({
  size = 24,
  accentColor = '#1ED760',
}: {
  size?: number;
  accentColor?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="32" height="32" rx="8" fill="#181818" />
      <rect
        x="0.75"
        y="0.75"
        width="30.5"
        height="30.5"
        rx="7.25"
        stroke="rgba(255,255,255,0.1)"
        strokeWidth="1.5"
      />
      <circle
        cx="13.5"
        cy="14.5"
        r="6.5"
        stroke={accentColor}
        strokeOpacity="0.35"
        strokeWidth="2.2"
      />
      <circle
        cx="17.5"
        cy="17"
        r="6.5"
        stroke={accentColor}
        strokeWidth="2.5"
      />
      <circle cx="17.5" cy="17" r="2.1" fill="#FFFFFF" />
    </svg>
  );
}
