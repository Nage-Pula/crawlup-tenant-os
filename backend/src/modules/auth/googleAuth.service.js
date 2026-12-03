'use strict';

// Google sign in and linking, for owners, staff and renters.
//   verify   a Google credential becomes a short lived google_ticket (used by sign up). Nothing is created or opened.
//   login    a returning person signs in with Google. The Google subject id must already be linked to a login (by sign up, or by "link" while
//            signed in): an email that merely matches is never enough. The second step they switched on still applies, as after a password.
//   link     a signed in person links their own Google account. A Google account that is already linked to someone else in the same account is refused.

const pool = require('../../db/pool');
const google = require('./google.service');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { authError } = require('./errors');
const authService = require('./auth.service');

async function verify(body) {
  const profile = await google.verifyCredential(body && body.credential);
  return { google_ticket: google.signTicket(profile), email: profile.email, name: profile.name };
}

const notLinked = () => authError(401, 'this Google account is not linked to a CrawlUP account yet. Sign in with your password, then link Google in Integrations.', 'google_not_linked');

async function login(body, ctx, opts = {}) {
  const profile = await google.verifyCredential(body && body.credential);
  authService.checkAccountId(body && body.ownerAccountPublicId);
  const forTenant = opts.audience === 'tenant';
  let matches = await authService.resolveActiveUsers({ googleSub: profile.sub, roles: forTenant ? ['tenant'] : ['owner', 'staff'], includePending: forTenant });
  if (forTenant) matches = await require('../tenantapp/access.service').onlyEnabledTenants(matches);
  if (body && body.ownerAccountPublicId) matches = matches.filter((m) => m.account.public_id === body.ownerAccountPublicId);
  if (matches.length === 0) throw notLinked();
  if (matches.length > 1) {
    const err = authError(409, 'multiple accounts');
    err.accounts = authService.accountChoices(matches);
    throw err;
  }
  return authService.finishFirstFactor(matches[0], { how: 'Signed in with Google', action: ACTIONS.AUTH_LOGIN_GOOGLE }, ctx, opts);
}

async function link(context, body, ctx) {
  const profile = await google.verifyCredential(body && body.credential);
  const [[me]] = await pool.query('SELECT `id`, `public_id`, `google_sub` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [context.userId, context.ownerAccountId]);
  if (!me) throw authError(401, 'unauthorized');
  if (me.google_sub) throw authError(409, 'a Google account is already linked');
  const [[clash]] = await pool.query('SELECT 1 AS x FROM `user` WHERE `owner_account_id` = ? AND `google_sub` = ? LIMIT 1', [context.ownerAccountId, profile.sub]);
  if (clash) throw authError(409, 'this Google account is already linked to another person in this account');
  await pool.query('UPDATE `user` SET `google_sub` = ?, `google_email` = ?, `google_linked_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `google_sub` IS NULL', [profile.sub, profile.email, me.id]);
  await audit.record(ctx, { action: ACTIONS.AUTH_GOOGLE_LINKED, entityType: 'user', entityPublicId: me.public_id, summary: 'Linked a Google account' });
  return { linked: true, email: profile.email };
}

module.exports = { verify, login, link };
