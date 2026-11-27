// Where to send a person after they sign in. A protected page that finds nobody signed in sends them to /login with the
// page they wanted in router state ("from"). Login and Otp read it back here. Only paths inside this app are accepted,
// and the public screens are never a destination.
export function cleanReturn(value) {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  const path = value.split(/[?#]/)[0];
  if (path === '/' || path === '/login' || path === '/otp') return null;
  return value;
}

export function returnFrom(location) {
  return cleanReturn(location && location.state && location.state.from);
}
