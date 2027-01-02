export function throwIfBuildCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException('Chunk build cancelled', 'AbortError');
}

export function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof document !== 'undefined' && document.hidden) setTimeout(resolve, 0);
    else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}
