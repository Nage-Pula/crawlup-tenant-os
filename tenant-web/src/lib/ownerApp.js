// Where the host app lives (the Host Login tab and the "Open Host Console" link). Set VITE_OWNER_APP_URL in production; in dev it is the local owner app.
export const OWNER_APP_URL = (import.meta.env.VITE_OWNER_APP_URL || (import.meta.env.DEV ? 'http://localhost:5173' : '')).replace(/\/$/, '');
