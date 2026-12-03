import { useEffect, useRef, useState } from 'react';
import WhatsAppIcon from './WhatsAppIcon.jsx';
import { AUTH_SUPPORT } from '../lib/authSupport.js';

const WA_URL = `${AUTH_SUPPORT.whatsappUrl}?text=${encodeURIComponent('Hello CrawlUP, I need help with Tenant OS.')}`;

export default function FloatingWhatsApp() {
  const [pos, setPos] = useState(null);
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const btnRef = useRef(null);

  useEffect(() => {
    const onResize = () => {
      setPos((prev) => {
        if (!prev) return prev;
        const maxX = Math.max(8, window.innerWidth - 68);
        const maxY = Math.max(8, window.innerHeight - 68);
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
    const w = btnRef.current ? btnRef.current.offsetWidth : 58;
    const h = btnRef.current ? btnRef.current.offsetHeight : 58;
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

  function onClick(e) {
    if (dragRef.current.moved) {
      e.preventDefault();
      dragRef.current.moved = false;
    }
  }

  const style = pos
    ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' }
    : undefined;

  return (
    <a
      ref={btnRef}
      href={WA_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="wa-float wa-interactive"
      style={style}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onClick={onClick}
      aria-label={`Chat with CrawlUP on WhatsApp (${AUTH_SUPPORT.phoneDisplay}), drag to move`}
      title={`Chat on WhatsApp (${AUTH_SUPPORT.phoneDisplay}) • Drag to move`}
    >
      <span className="wa-pulse" aria-hidden="true" />
      <span className="wa-emoji" aria-hidden="true"><WhatsAppIcon size={20} /></span>
      <span className="wa-label">WhatsApp</span>
      <span className="wa-online" aria-hidden="true" />
    </a>
  );
}
