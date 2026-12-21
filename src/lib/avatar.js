function normalizeRawSrc(src) {
  if (!src || typeof src !== 'string') return '';
  let s = src.trim();
  if (!s) return '';

  // Strip Flutter Android/iOS asset wrapper prefix if present
  if (s.startsWith('file:///android_asset/flutter_assets/')) {
    s = s.slice('file:///android_asset/flutter_assets/'.length);
  }

  // Exclude unresolvable local mobile filesystem paths
  if (
    s.startsWith('/data/') ||
    s.startsWith('/storage/') ||
    s.startsWith('file://') ||
    s.startsWith('content://')
  ) {
    return '';
  }

  return s;
}

export function getAvatarCandidates(src) {
  const s = normalizeRawSrc(src);
  if (!s) return [];

  if (
    s.startsWith('http://') ||
    s.startsWith('https://') ||
    s.startsWith('data:') ||
    s.startsWith('blob:')
  ) {
    return [s];
  }

  if (s.startsWith('/')) return [s];
  if (s.startsWith('assets/')) return [`/${s}`];
  if (s.startsWith('images/')) return [`/assets/${s}`];
  if (s.startsWith('avatars/')) return [`/assets/images/${s}`];

  return [`/${s}`];
}
