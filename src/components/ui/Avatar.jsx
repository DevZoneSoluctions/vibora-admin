import { useState } from 'react';
import { cn } from '../../lib/cn';

const sizeMap = {
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 text-base',
  xl: 'w-16 h-16 text-xl',
};

function resolveImageSrc(src) {
  if (!src || typeof src !== 'string') return null;
  if (src.startsWith('http') || src.startsWith('/') || src.startsWith('data:')) {
    return src;
  }
  if (src.startsWith('assets/')) {
    return `/${src}`;
  }
  return null;
}

export function Avatar({ initials, src, size = 'md', className }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const resolvedSrc = resolveImageSrc(src);
  const showImage = Boolean(resolvedSrc && failedSrc !== resolvedSrc);

  return (
    <div
      aria-label={`Avatar for ${initials}`}
      className={cn(
        'rounded-2xl bg-gradient-to-br from-primary to-secondary flex items-center justify-center font-bold text-white flex-shrink-0 select-none overflow-hidden relative shadow-sm',
        sizeMap[size],
        className
      )}
    >
      {showImage ? (
        <img
          src={resolvedSrc}
          alt={initials || 'User'}
          onError={() => setFailedSrc(resolvedSrc)}
          className="w-full h-full object-cover"
        />
      ) : (
        initials ?? '?'
      )}
    </div>
  );
}
