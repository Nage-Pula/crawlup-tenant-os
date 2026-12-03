'use strict';

const { createRouter } = require('../../http/router');
const ctrl = require('./auth.controller');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');

const router = createRouter();

// Public. The only places a WhatsApp message can be made: signup/send-code, forgot-password/start, second-factor/send (a person who switched
// WhatsApp on as a second step, after a right password) and the platform admin login. Password and Google login send nothing.
router.get('/config',                       ctrl.config);
router.post('/login-password',              ctrl.loginPassword);
router.post('/second-factor/send',          ctrl.secondFactorSend);
router.post('/second-factor/verify',        ctrl.secondFactorVerify);
router.post('/google/verify',               ctrl.googleVerify);
router.post('/google/login',                ctrl.googleLogin);
router.post('/forgot-password/start',       ctrl.forgotStart);
router.post('/forgot-password/reset',       ctrl.forgotReset);
router.post('/register',                    ctrl.register);
router.post('/signup/send-code',            ctrl.signupSendCode);
router.post('/signup/use-authenticator',    ctrl.signupUseAuthenticator);
router.post('/signup/confirm',              ctrl.signupConfirm);

// Signed in.
router.put('/2fa-method',            requireAuth, requireRole('owner', 'staff'), ctrl.setTwoFactorMethod);
router.post('/set-password',         requireAuth, requireRole('owner', 'staff'), ctrl.setPassword);
router.post('/authenticator/setup',   requireAuth, requireRole('owner', 'staff'), ctrl.authenticatorSetup);
router.post('/authenticator/confirm', requireAuth, requireRole('owner', 'staff'), ctrl.authenticatorConfirm);
router.delete('/authenticator',       requireAuth, requireRole('owner', 'staff'), ctrl.authenticatorDisable);
router.post('/google/link',           requireAuth, requireRole('owner', 'staff', 'tenant'), ctrl.googleLink);
router.get('/security',               requireAuth, requireRole('owner', 'staff'), ctrl.securityOverview);
router.post('/backup-codes/regenerate', requireAuth, requireRole('owner', 'staff'), ctrl.regenerateBackupCodes);
router.post('/revoke-devices',        requireAuth, requireRole('owner', 'staff'), ctrl.revokeDevices);
router.post('/refresh',                requireAuth, ctrl.refresh);
router.get('/me',                     requireAuth, ctrl.me);

module.exports = router;
