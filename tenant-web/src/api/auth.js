import { get, post } from './client.js';

// The renter app signs in with a password (or Google). A routine sign in sends no WhatsApp message. audience: 'tenant' keeps this apart from the host app.
// The answer is { token, user, account }, or { registration_required, setup_token, google_linked } for a renter who has not finished registering.
export const loginPassword = ({ phone, password, ownerAccountPublicId }) =>
  post('/auth/login-password', { phone, password, audience: 'tenant', ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}) }, { auth: false, cookies: true });

export const fetchAuthConfig = () => get('/auth/config', { auth: false });
export const googleVerify = (credential) => post('/auth/google/verify', { credential }, { auth: false });
export const googleLogin = ({ credential, ownerAccountPublicId }) =>
  post('/auth/google/login', { credential, audience: 'tenant', ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}) }, { auth: false, cookies: true });

// Registration, once: confirm the mobile number (one WhatsApp code, or the authenticator app when the number is not on WhatsApp), link Google, choose a password.
export const signupSendCode = (setup_token) => post('/auth/signup/send-code', { setup_token }, { auth: false });
export const signupUseAuthenticator = (setup_token) => post('/auth/signup/use-authenticator', { setup_token }, { auth: false });
export const signupConfirm = (body) => post('/auth/signup/confirm', body, { auth: false });

// Forgot password: a WhatsApp code, or the authenticator app code when WhatsApp cannot reach the number.
export const forgotStart = (phone) => post('/auth/forgot-password/start', { phone, audience: 'tenant' }, { auth: false });
export const forgotReset = ({ phone, code, password }) => post('/auth/forgot-password/reset', { phone, code, password, audience: 'tenant' }, { auth: false });

export const fetchMe = () => get('/auth/me');
