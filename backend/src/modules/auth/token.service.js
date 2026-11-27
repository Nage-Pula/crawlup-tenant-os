'use strict';

const jwt = require('jsonwebtoken');
const { JWT_SECRET, SESSION_IDLE_MINUTES } = require('../../config/env');

// A token names the user and the account by their PUBLIC ids only: sub (user), apub (account), plus role, iat and exp.
// No numeric database id is ever put in a token. requireAuth looks the internal ids up from the public ones.
// The role in the token is informational: the database decides (see requireAuth).
// ls is when the person really signed in (seconds). A refreshed token keeps it, so the session has a hard end (SESSION_MAX_HOURS).
function signToken(user, account, loginStart) {
  return jwt.sign(
    {
      sub:  user.public_id,
      apub: account.public_id,
      role: user.role,
      ls:   loginStart || Math.floor(Date.now() / 1000),
    },
    JWT_SECRET,
    { expiresIn: `${SESSION_IDLE_MINUTES}m` }
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

module.exports = { signToken, verifyToken };
