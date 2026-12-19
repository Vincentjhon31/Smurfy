// Smurfy's logo: a violet folded-ribbon S. Built from resources/brand/smurfy-logo-source.png by scripts/brand-assets.cjs.
import logoUrl from '@/assets/logo.png';

export function Logo({ size = 22 }: { size?: number }) {
  return <img src={logoUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} className="flex-none select-none" />;
}
