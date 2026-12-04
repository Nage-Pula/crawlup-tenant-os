import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { searchAll } from '../api/notifications.js';
import { useDismiss } from '../lib/useDismiss.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import Icon from './Icon.jsx';

const BASE_GROUPS = [
  { key: 'rooms', label: 'Rooms and floors', icon: 'rooms' },
  { key: 'tenants', label: 'Tenants', icon: 'users' },
  { key: 'payments', label: 'Payments to verify', icon: 'wallet' },
  { key: 'tickets', label: 'Tickets', icon: 'message' },
];

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// The header search. Type one or two characters and the matches come back grouped (rooms, tenants, payments to verify, tickets) after a 200 ms pause.
// Arrow keys move, Enter or a click opens the item, Escape closes. Cmd+K or Ctrl+K focuses it from anywhere.
// compact: a phone shows an icon that opens the same search as a full width panel (the field would not fit next to the title at 320px).
export default function OmniSearch({ compact = false }) {
  const navigate = useNavigate();
  const { terms } = useSelectedProperty();
  const GROUPS = useMemo(() => BASE_GROUPS.map((g) => (g.key === 'rooms' ? { ...g, label: `${terms.units} and floors` } : g)), [terms.units]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const q = useDebounced(text.trim(), 200);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  const query = useQuery({ queryKey: ['omnisearch', q], queryFn: () => searchAll(q), enabled: open && q.length >= 1, staleTime: 10000, retry: false });
  const flat = useMemo(() => {
    if (!query.data || query.data.q !== q) return [];
    return GROUPS.flatMap((g) => (query.data.groups[g.key] || []).map((item) => ({ ...item, group: g })));
  }, [query.data, q, GROUPS]);
  useEffect(() => { setActive(0); }, [q, query.data]);

  // Cmd+K / Ctrl+K. Both the desktop field and the phone icon exist in the page (CSS hides one), so only the one that is on screen answers.
  useEffect(() => {
    function onKey(e) {
      if (!((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k')) return;
      const el = rootRef.current;
      if (!el || el.offsetParent === null) return;
      e.preventDefault();
      setOpen(true);
      setTimeout(() => inputRef.current && inputRef.current.focus(), 0);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function go(item) {
    setOpen(false);
    setText('');
    navigate(item.url);
  }
  function onKeyDown(e) {
    if (e.key === 'Escape') { setOpen(false); e.currentTarget.blur(); return; }
    if (flat.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % flat.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + flat.length) % flat.length); }
    else if (e.key === 'Enter') { e.preventDefault(); go(flat[active] || flat[0]); }
  }

  const listId = compact ? 'omni-list-compact' : 'omni-list';
  const showPanel = open && (compact || q.length >= 1);
  const input = (
    <input
      ref={inputRef} type="search" role="combobox" aria-expanded={showPanel} aria-controls={listId} aria-autocomplete="list"
      aria-activedescendant={flat[active] ? `${listId}-${flat[active].type}-${flat[active].id}` : undefined}
      aria-label="Search rooms, tenants, payments and tickets" placeholder={compact ? 'Search rooms, tenants, payments' : 'Search  (Ctrl+K)'}
      value={text} maxLength={60} autoComplete="off"
      onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
    />
  );

  const panel = showPanel ? (
    <div className="omni-panel" id={listId} role="listbox" aria-label="Search results">
      {q.length < 1 ? <p className="omni-hint">Type a room number, a name, a UTR or a ticket code.</p> : null}
      {q.length >= 1 && query.isFetching && flat.length === 0 ? <p className="omni-hint" role="status">Searching</p> : null}
      {q.length >= 1 && query.isError ? <p className="omni-hint" role="alert">Search is not available right now.</p> : null}
      {q.length >= 1 && !query.isFetching && !query.isError && query.data && flat.length === 0 ? <p className="omni-hint" role="status">Nothing found for "{q}".</p> : null}
      {GROUPS.map((g) => {
        const items = flat.filter((x) => x.group.key === g.key);
        if (items.length === 0) return null;
        return (
          <div key={g.key} role="group" aria-label={g.label}>
            <p className="omni-group">{g.label}</p>
            {items.map((item) => {
              const idx = flat.indexOf(item);
              return (
                <button
                  type="button" role="option" key={`${item.type}-${item.id}`} id={`${listId}-${item.type}-${item.id}`} aria-selected={idx === active}
                  className={`omni-item${idx === active ? ' active' : ''}`} onMouseEnter={() => setActive(idx)} onClick={() => go(item)}
                >
                  <span className="omni-ico" aria-hidden="true"><Icon name={g.icon} size={16} /></span>
                  <span className="omni-text"><span className="omni-title ellipsis">{item.title}</span><span className="omni-sub ellipsis">{item.subtitle}</span></span>
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  ) : null;

  if (compact) {
    return (
      <div className="omni omni-compact" ref={rootRef}>
        <button type="button" className="icon-btn" aria-label="Search" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); setTimeout(() => inputRef.current && inputRef.current.focus(), 0); }}>
          <Icon name="search" size={20} />
        </button>
        {open ? (
          <div className="omni-sheet" role="dialog" aria-label="Search">
            <div className="omni-sheet-bar">
              <Icon name="search" size={18} />
              {input}
              <button type="button" className="icon-btn" aria-label="Close search" onClick={close}><Icon name="x" size={18} /></button>
            </div>
            {panel}
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <div className="omni omni-field" ref={rootRef}>
      <div className="desk-search"><Icon name="search" size={18} />{input}</div>
      {panel}
    </div>
  );
}
