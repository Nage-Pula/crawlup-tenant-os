import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import LeadForm from './LeadForm.jsx';

// A slide over holding the lead form. Focus is trapped inside, Escape closes it, and focus returns to the button that opened it.
export default function Drawer({ state, onClose }) {
  const open = Boolean(state);
  const panel = useRef(null);
  const opener = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    opener.current = document.activeElement;
    const first = panel.current && panel.current.querySelector('input:not([tabindex="-1"]), button');
    if (first) first.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && panel.current) {
        const items = [...panel.current.querySelectorAll('button:not([disabled]), input:not([tabindex="-1"]), textarea, a[href]')];
        if (items.length === 0) return;
        const a = items[0]; const z = items[items.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
        else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = ''; if (opener.current && opener.current.focus) opener.current.focus(); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <AnimatePresence>
      {open ? (
        <>
          <motion.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} onClick={onClose} />
          <motion.aside ref={panel} className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-h" initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={{ type: 'spring', stiffness: 380, damping: 40 }}>
            <div className="drawer-head">
              <h2 id="drawer-h">Book a live demo or start a project</h2>
              <button type="button" className="icon-b" aria-label="Close" onClick={onClose}><X size={20} /></button>
            </div>
            <LeadForm idp="drawer" initialService={state.service || 'rental_saas'} onDone={onClose} onLinkClick={onClose} />
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}
