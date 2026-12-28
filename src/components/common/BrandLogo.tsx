// src/components/common/BrandLogo.tsx
import React from 'react';

export type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface BrandLogoProps {
  size?: BrandLogoSize;
  shape?: 'rounded' | 'circle';
  highRes?: boolean;
  priority?: boolean;
  className?: string;
  alt?: string;
}

const SIZE_CLASSES: Record<BrandLogoSize, string> = {
  xs: 'h-8 w-8 p-0.5',
  sm: 'h-10 w-10 p-0.5',
  md: 'h-11 w-11 p-0.5',
  lg: 'h-14 w-14 p-1',
  xl: 'h-20 w-20 p-1',
};

const SIZE_PX: Record<BrandLogoSize, number> = {
  xs: 32,
  sm: 40,
  md: 44,
  lg: 56,
  xl: 80,
};

const RADIUS_CLASSES: Record<BrandLogoSize, string> = {
  xs: 'rounded-lg',
  sm: 'rounded-xl',
  md: 'rounded-xl',
  lg: 'rounded-2xl',
  xl: 'rounded-2xl',
};

/**
 * Renders the official Atma Malik Institute of Technology and Research (AMRIT)
 * emblem consistently across light and dark surfaces without distortion or clipping.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'sm',
  shape = 'rounded',
  highRes = false,
  priority = false,
  className = '',
  alt = 'Atma Malik Institute of Technology and Research logo',
}) => {
  const src = highRes || size === 'lg' || size === 'xl' ? '/icons/icon-512.png' : '/icons/icon-192.png';
  const radiusClass = shape === 'circle' ? 'rounded-full' : RADIUS_CLASSES[size];
  const dim = SIZE_PX[size];

  return (
    <span
      className={`inline-flex shrink-0 aspect-square items-center justify-center overflow-hidden bg-white ring-1 ring-[#CBD5E1] shadow-glass-sm dark:ring-[#00E5FF]/40 dark:shadow-[0_0_18px_rgba(41,121,255,0.32)] ${SIZE_CLASSES[size]} ${radiusClass} ${className}`}
    >
      <img
        src={src}
        alt={alt}
        width={dim}
        height={dim}
        decoding="async"
        {...(priority ? ({ fetchPriority: 'high' } as Record<string, string>) : {})}
        className="h-full w-full object-contain select-none"
      />
    </span>
  );
};

export default BrandLogo;
