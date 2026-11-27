'use strict';

function propError(status, message, extra) {
  const err = new Error(message);
  err.status = status;
  err.publicMessage = message;
  // Extra public fields of the answer (for example the code and the usage of a plan limit).
  if (extra) err.extra = extra;
  return err;
}

function isDuplicate(err) {
  return err.code === 'ER_DUP_ENTRY' || err.errno === 1062;
}

module.exports = { propError, isDuplicate };
