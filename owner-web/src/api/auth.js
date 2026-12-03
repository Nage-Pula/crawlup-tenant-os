import { del, get, post, put } from './client.js';

// Password first sign in. WhatsApp is never sent by a routine login. The answer is one of:
//   { token, user, account }                                  signed in
//   { second_factor_required, methods, challenge }            the person switched a second step on: finish it with secondFactorVerify
//   { registration_required, setup_token, ... }               a renter who has not finished registering
// 409 with accounts: the phone belongs to several accounts, ask again with ownerAccountPublicId.
export const loginPassword = ({ phone, password, ownerAccountPublicId, trustDevice }) =>
  post('/auth/login-password', { phone, password, ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}) }, { auth: false, cookies: true });

// Second step. WhatsApp: secondFactorSend makes the one code (only when the person picks it). The app needs no send.
export const secondFactorSend = ({ challenge, method }) => post('/auth/second-factor/send', { challenge, method }, { auth: false, cookies: true });
export const secondFactorVerify = ({ challenge, method, code, trustDevice }) =>
  post('/auth/second-factor/verify', { challenge, method, code, ...(trustDevice ? { trust_device: true } : {}) }, { auth: false, cookies: true });

// Which sign in options this server has (Google needs a client id; without it the button is hidden).
export const fetchAuthConfig = () => get('/auth/config', { auth: false });

// Google. verify gives a short lived ticket for the sign up form. login signs in a person whose Google account is already linked.
export const googleVerify = (credential) => post('/auth/google/verify', { credential }, { auth: false });
export const googleLogin = ({ credential, ownerAccountPublicId }) =>
  post('/auth/google/login', { credential, ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}) }, { auth: false, cookies: true });
export const googleLink = (credential) => post('/auth/google/link', { credential });

// Forgot password: one code on WhatsApp, or the authenticator app code when WhatsApp cannot reach the number.
export const forgotStart = (phone) => post('/auth/forgot-password/start', { phone }, { auth: false });
export const forgotReset = ({ phone, code, password }) => post('/auth/forgot-password/reset', { phone, code, password }, { auth: false });

// Sign up. register needs the google_ticket of googleVerify. Then the phone is proved once: WhatsApp (signupSendCode), or the authenticator app.
export const registerOwner = (body) => post('/auth/register', body, { auth: false });
export const signupSendCode = (setup_token) => post('/auth/signup/send-code', { setup_token }, { auth: false });
export const signupUseAuthenticator = (setup_token) => post('/auth/signup/use-authenticator', { setup_token }, { auth: false });
export const signupConfirm = (body) => post('/auth/signup/confirm', body, { auth: false });

// Account security (signed in).
export const fetchSecurity = () => get('/auth/security');
export const regenerateBackupCodes = () => post('/auth/backup-codes/regenerate', {});
export const revokeTrustedDevices = () => post('/auth/revoke-devices', {}, { cookies: true });
// 'whatsapp_otp', 'totp', 'both' or 'none'.
export const setTwoFactorMethod = (method) => put('/auth/2fa-method', { method });
export const setupAuthenticator = () => post('/auth/authenticator/setup', {});
export const confirmAuthenticator = ({ code }) => post('/auth/authenticator/confirm', { code });
export const disableAuthenticator = ({ password }) => del('/auth/authenticator', { body: { password } });

export const fetchMe = () => get('/auth/me');

// Sets or changes the password of the signed in user. A new token comes back: the change ends every other session.
export const setPassword = ({ password, currentPassword }) =>
  post('/auth/set-password', { password, ...(currentPassword ? { currentPassword } : {}) });
