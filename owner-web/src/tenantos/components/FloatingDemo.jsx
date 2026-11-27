import { useEffect, useRef, useState } from 'react';
import { CalendarCheck2 } from 'lucide-react';
import { ctaClick } from '../lib/analytics.js';

export default function FloatingDemo({ onDemo }) {
  const [pos, setPos] = useState(null);
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const btnRef = useRef(null);

  useEffect(() => {
    const onResize = () => {
      setPos((prev) => {
        if (!prev) return prev;
        const maxX = Math.max(8, window.innerWidth - 120);
        const maxY = Math.max(8, window.innerHeight - 60);
        return {
          x: Math.min(Math.max(8, prev.x), maxX),
          y: Math.min(Math.max(8, prev.y), maxY),
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  function onPointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rect = btnRef.current.getBoundingClientRect();
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };
    btnRef.current.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 6) {
      dragRef.current.moved = true;
    }
    if (!dragRef.current.moved) return;
    const w = btnRef.current ? btnRef.current.offsetWidth : 120;
    const h = btnRef.current ? btnRef.current.offsetHeight : 46;
    const x = Math.min(Math.max(8, dragRef.current.origX + dx), window.innerWidth - w - 8);
    const y = Math.min(Math.max(8, dragRef.current.origY + dy), window.innerHeight - h - 8);
    setPos({ x, y });
  }

  function onPointerUp(e) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    if (btnRef.current && btnRef.current.hasPointerCapture(e.pointerId)) {
      btnRef.current.releasePointerCapture(e.pointerId);
    }
  }

  function onClick() {
    if (dragRef.current.moved) {
      dragRef.current.moved = false;
      return;
    }
    ctaClick('book_live_demo', 'mobile_floating_btn', 'drawer');
    onDemo();
  }

  const style = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px`, bottom: 'auto', right: 'auto' }
    : undefined;

  return (
    <button
      ref={btnRef}
      type="button"
      className="demo-float no-print"
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onClick}
      aria-label="Book a live demo or start a project, drag to move"
      title="Book Demo • Drag to move"
    >
      <CalendarCheck2 size={18} aria-hidden="true" />
      <span>Book Demo</span>
    </button>
  );
}
