import { useState, useMemo } from 'react';
import { cn } from '../../lib/cn';
import { getAvatarCandidates } from '../../lib/avatar';

const sizeMap = {
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 text-base',
  xl: 'w-16 h-16 text-xl',
};

export function Avatar({ initials, src, size = 'md', className }) {
  const candidates = useMemo(() => getAvatarCandidates(src), [src]);
  const [attemptState, setAttemptState] = useState({ key: '', index: 0 });

  const cacheKey = src || '';
  const attemptIndex = attemptState.key === cacheKey ? attemptState.index : 0;
  const activeSrc = candidates[attemptIndex] || null;

  return (
    <div
      aria-label={`Avatar for ${initials}`}
      className={cn(
        'rounded-2xl bg-gradient-to-br from-primary to-secondary flex items-center justify-center font-bold text-white flex-shrink-0 select-none overflow-hidden relative shadow-sm',
        sizeMap[size],
        className
      )}
    >
      {activeSrc ? (
        <img
          src={activeSrc}
          alt={initials || 'User'}
          onError={() =>
            setAttemptState({
              key: cacheKey,
              index: attemptIndex + 1,
            })
          }
          className="w-full h-full object-cover"
        />
      ) : (
        initials ?? '?'
      )}
    </div>
  );
}
