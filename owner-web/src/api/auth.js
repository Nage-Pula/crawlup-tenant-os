import { get, post, put } from './client.js';

export const requestOtp = (phone) => post('/auth/request-otp', { phone }, { auth: false, cookies: true });

// code is the 6 digit app code, or an 8 character recovery code (ABCD-EFGH). trustDevice asks the server to trust this browser for 30 days.
export const verifyOtp = ({ phone, code, ownerAccountPublicId, trustDevice }) =>
  post('/auth/verify-otp', { phone, code, ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}), ...(trustDevice ? { trust_device: true } : {}) }, { auth: false, cookies: true });

// Signs in without a code from a browser that was trusted for 30 days (the cookie proves it). Refused with 401 otherwise.
export const loginTrusted = ({ phone, ownerAccountPublicId }) =>
  post('/auth/login-trusted', { phone, ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}) }, { auth: false, cookies: true });

// Account security: remaining recovery codes, trusted browsers, new codes (shown once), log out of all trusted browsers.
export const fetchSecurity = () => get('/auth/security');
export const regenerateBackupCodes = () => post('/auth/backup-codes/regenerate', {});
export const revokeTrustedDevices = () => post('/auth/revoke-devices', {}, { cookies: true });

// A person with an authenticator app gets { totp_required: true } after a right password: send the same call again with code (the app code or
// a recovery code). A browser trusted for 30 days skips that step.
export const loginPassword = ({ phone, password, ownerAccountPublicId, code, trustDevice }) =>
  post('/auth/login-password', {
    phone, password,
    ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}),
    ...(code ? { code } : {}),
    ...(trustDevice ? { trust_device: true } : {}),
  }, { auth: false, cookies: true });

// WhatsApp OTP sign in. send-whatsapp-otp gives { expiresInSeconds, resendAfterSeconds (45), devCode? (development only) }.
export const sendWhatsappOtp = (phone) => post('/auth/send-whatsapp-otp', { phone }, { auth: false, cookies: true });
export const verifyWhatsappOtp = ({ phone, code, ownerAccountPublicId, trustDevice }) =>
  post('/auth/verify-whatsapp-otp', { phone, code, ...(ownerAccountPublicId ? { ownerAccountPublicId } : {}), ...(trustDevice ? { trust_device: true } : {}) }, { auth: false, cookies: true });
// An owner picks the sign in method: 'whatsapp_otp', 'totp' or 'both'.
export const setTwoFactorMethod = (method) => put('/auth/2fa-method', { method });

export const fetchMe = () => get('/auth/me');

// Sets or changes the password of the signed in user. A new token comes back: the change ends every other session.
export const setPassword = ({ password, currentPassword }) =>
  post('/auth/set-password', { password, ...(currentPassword ? { currentPassword } : {}) });

// Self registration. The answer carries the authenticator setup (secret, otpauth link and a short lived setup token).
export const registerOwner = (body) => post('/auth/register', body, { auth: false });
// The first code from the app: activates it and signs the person in (same answer as verifyOtp).
export const confirmAuthenticator = ({ setup_token, code }) => post('/auth/register/confirm', { setup_token, code }, { auth: false });
// A signed in owner or staff member adds the app to their own sign in.
export const setupAuthenticator = () => post('/auth/authenticator/setup', {});
