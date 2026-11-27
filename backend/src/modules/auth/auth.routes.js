'use strict';

const { createRouter } = require('../../http/router');
const ctrl = require('./auth.controller');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');

const router = createRouter();

router.post('/request-otp',   ctrl.requestOtp);
router.post('/verify-otp',    ctrl.verifyOtp);
router.post('/send-whatsapp-otp',   ctrl.sendWhatsappOtp);
router.post('/verify-whatsapp-otp', ctrl.verifyWhatsappOtp);
router.put('/2fa-method', requireAuth, requireRole('owner'), ctrl.setTwoFactorMethod);
router.post('/login-password', ctrl.loginPassword);
router.post('/login-trusted', ctrl.loginTrusted);
router.post('/set-password',  requireAuth, requireRole('owner', 'staff'), ctrl.setPassword);
router.post('/register',         ctrl.register);
router.post('/register/confirm', ctrl.registerConfirm);
router.post('/authenticator/setup', requireAuth, requireRole('owner', 'staff'), ctrl.authenticatorSetup);
router.get('/security', requireAuth, requireRole('owner', 'staff'), ctrl.securityOverview);
router.post('/backup-codes/regenerate', requireAuth, requireRole('owner', 'staff'), ctrl.regenerateBackupCodes);
router.post('/revoke-devices', requireAuth, requireRole('owner', 'staff'), ctrl.revokeDevices);
router.get('/me',             requireAuth, ctrl.me);

module.exports = router;
