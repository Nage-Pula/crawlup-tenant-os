'use strict';

function authError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.publicMessage = message;
  if (code) err.code = code;
  return err;
}

module.exports = { authError };
