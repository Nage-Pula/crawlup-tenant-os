import { useEffect, useRef } from 'react';

// A row of chips that may be wider than the screen (12 floor tabs at 320px, for example).
// It is an intentional horizontal scroll area: data-scroll-x tells the 320px guard so, and the
// edge fade (see .chips[data-scroll-x] in base.css) shows on a side only when more chips are hidden there.
export default function ChipRow({ className = '', children, ...rest }) {
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      el.dataset.fadeStart = el.scrollLeft > 2 ? 'true' : 'false';
      el.dataset.fadeEnd = max > 2 && el.scrollLeft < max - 2 ? 'true' : 'false';
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    if (ro) ro.observe(el);
    const mo = typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
    if (mo) mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
    };
  }, []);

  return (
    <div ref={ref} className={`chips ${className}`.trim()} data-scroll-x="" {...rest}>
      {children}
    </div>
  );
}
