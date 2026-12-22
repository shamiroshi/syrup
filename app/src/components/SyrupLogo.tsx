export function SyrupLogo({ size = 40 }: { size?: number }) {
  return (
    <img
      className="brand-logo"
      src="/assets/logo.png"
      width={size}
      height={size}
      alt="Syrup"
    />
  );
}

export function PillArt({ className = "", alt = "" }: { className?: string; alt?: string }) {
  return <img className={`pill-art ${className}`.trim()} src="/assets/pill.png" alt={alt} />;
}
