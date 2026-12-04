import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchAuthConfig } from '../api/auth.js';

// Sign in with Google (Google Identity Services). Hidden when the server has no Google client id, or when Google's script cannot load
// (an offline phone, a blocker): the page then carries on with the password. onCredential gets Google's signed ID token; the server checks it.
const SRC = 'https://accounts.google.com/gsi/client';
let loading = null;
function loadScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SRC; el.async = true; el.defer = true;
    el.onload = () => resolve();
    el.onerror = () => { loading = null; reject(new Error('Google could not load')); };
    document.head.appendChild(el);
  });
  return loading;
}

export function useAuthConfig() {
  return useQuery({ queryKey: ['auth-config'], queryFn: fetchAuthConfig, staleTime: 5 * 60 * 1000, retry: false });
}

export default function GoogleButton({ onCredential, text = 'signin_with', disabled = false, onFailed = null }) {
  const cfg = useAuthConfig();
  const box = useRef(null);
  const handler = useRef(onCredential);
  const [failed, setFailed] = useState(false);
  handler.current = onCredential;
  const client = cfg.data && cfg.data.google && cfg.data.google.enabled ? cfg.data.google.oauthClient : null;

  useEffect(() => {
    if (!client || !box.current) return undefined;
    let live = true;
    loadScript().then(() => {
      if (!live || !box.current) return;
      window.google.accounts.id.initialize({ client_id: client, callback: (r) => { if (r && r.credential && handler.current) handler.current(r.credential); }, ux_mode: 'popup' });
      box.current.innerHTML = '';
      // Google's button is 200 to 400 px wide: it never overflows a 320 px screen.
      const width = Math.max(200, Math.min(360, box.current.clientWidth || 280));
      window.google.accounts.id.renderButton(box.current, { type: 'standard', theme: 'outline', size: 'large', text, shape: 'pill', width, logo_alignment: 'left' });
    }).catch(() => { if (live) { setFailed(true); if (onFailed) onFailed(); } });
    return () => { live = false; };
  }, [client, text]);

  if (!client || failed) return null;
  return <div ref={box} className="google-btn" aria-label="Sign in with Google" style={{ display: 'flex', justifyContent: 'center', minHeight: 44, opacity: disabled ? 0.5 : 1, pointerEvents: disabled ? 'none' : 'auto' }} />;
}
