export function CrawlupMark({ size = 32, className = '' }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}crawlup-logo.png`}
      alt=""
      width={size}
      height={size}
      className={className}
      style={{
        width: size,
        height: size,
        objectFit: 'contain',
        borderRadius: Math.max(6, Math.round(size * 0.22)),
        flex: 'none',
      }}
    />
  );
}

export default function CrawlupLogo({
  variant = 'full',
  height = 32,
  theme = 'dark',
  className = '',
}) {
  if (variant === 'mark') {
    return <CrawlupMark size={height} className={className} />;
  }

  const isTenant = variant === 'tenant';
  const titleColor = theme === 'light' ? '#0f2547' : '#ffffff';
  const subColor = theme === 'light' ? '#4a5a73' : '#a5b4fc';
  const accentColor = '#f37021';
  const subChars = (isTenant ? 'TENANT OS' : 'IT SERVICES').split('');

  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: Math.max(8, Math.round(height * 0.28)),
        lineHeight: 1,
        userSelect: 'none',
        minWidth: 0,
      }}
    >
      <CrawlupMark size={height} />
      <span style={{ display: 'inline-flex', flexDirection: 'column', gap: '3px', width: 'max-content' }}>
        <span
          style={{
            fontSize: Math.max(15, Math.round(height * 0.58)),
            fontWeight: 800,
            letterSpacing: '-0.03em',
            color: titleColor,
            fontFamily: 'var(--font-head, var(--font, system-ui, sans-serif))',
            whiteSpace: 'nowrap',
          }}
        >
          Crawl<span style={{ color: accentColor }}>UP</span>
        </span>
        <span
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            width: '100%',
            fontSize: Math.max(11, Math.round(height * 0.28)),
            fontWeight: 700,
            textTransform: 'uppercase',
            color: subColor,
            whiteSpace: 'nowrap',
          }}
        >
          {subChars.map((ch, idx) => (
            <span key={idx}>{ch === ' ' ? '\u00A0' : ch}</span>
          ))}
        </span>
      </span>
    </span>
  );
}
