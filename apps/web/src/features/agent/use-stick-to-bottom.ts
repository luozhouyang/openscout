import { useCallback, useEffect, useRef, useState } from 'react';

const BOTTOM_THRESHOLD_PX = 80;

/**
 * Keeps a scroll container pinned to the bottom while the user is already
 * there. Scrolling up unpins it and surfaces a "jump to latest" affordance.
 */
export function useStickToBottom(dependency: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }

    const onScroll = (): void => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
      stick.current = distance < BOTTOM_THRESHOLD_PX;
      setAtBottom(stick.current);
    };

    element.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      element.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Start a mount pinned to the latest turn, so a restored conversation
  // (history applied before mount) opens at its end instead of its beginning.
  // This does not touch `stick`, so a user who scrolls up afterwards still
  // unpins the view exactly as before.
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    element.scrollTop = element.scrollHeight;
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (element !== null && stick.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [dependency]);

  const scrollToBottom = useCallback(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    element.scrollTop = element.scrollHeight;
    stick.current = true;
    setAtBottom(true);
  }, []);

  return { ref, atBottom, scrollToBottom };
}
