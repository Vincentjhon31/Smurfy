// Long lists are drawn a screenful or two at a time. Drawing thousands of rows at once would freeze the window.
import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How many to draw, and an element for the end of the list that asks for more when it comes into view. */
export function useMore(total: number, step: number): { count: number; end: ReactNode } {
  const [count, setCount] = useState(step);
  const ref = useRef<HTMLLIElement>(null);
  const more = count < total;
  useEffect(() => {
    if (!more) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setCount((c) => c + step), { rootMargin: '600px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [more, count, step]);
  return { count, end: more ? <li ref={ref} aria-hidden="true" className="h-px" /> : null };
}
