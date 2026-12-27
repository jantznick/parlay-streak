import { useEffect, useRef, type ReactNode } from 'react';

/** What is on screen stays where it is when this part, higher up the page, grows or shrinks. */
export function KeepsPlace({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = ref.current!;
    let height = element.offsetHeight;
    const observer = new ResizeObserver(() => {
      const grown = element.offsetHeight - height;
      height += grown;
      const endedAt = element.getBoundingClientRect().bottom - grown;
      if (grown !== 0 && endedAt <= 0) window.scrollBy({ top: grown, behavior: 'instant' });
    });
    observer.observe(element);
    // Some browsers do this themselves; together they would move the page twice
    document.documentElement.style.setProperty('overflow-anchor', 'none');
    return () => {
      observer.disconnect();
      document.documentElement.style.removeProperty('overflow-anchor');
    };
  }, []);

  return <div ref={ref}>{children}</div>;
}
