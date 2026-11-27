'use strict';

const express = require('express');
const { isUuid } = require('../utils/ids');

// Every router in the API is made here. A path parameter whose name ends in Id (:propertyId, :paymentId, a future :leadId ...)
// must be a UUID, otherwise the answer is the same 404 body that a missing or another account's record gets, so guessing numbers or
// strings teaches nothing. The check is installed on the router itself, so a new route can not forget it.
//
// It runs before the route's own middleware, which means a malformed id gets its 404 before the login check. That reveals nothing:
// the answer does not depend on anything but the shape of the id.

function nounOf(paramName) {
  // meterGroupId -> "meter group", propertyId -> "property"
  return paramName.replace(/Id$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
}

function validate(req, res, next, value, name) {
  if (isUuid(value)) return next();
  return res.status(404).json({ error: `${nounOf(name)} not found` });
}

function createRouter() {
  const router = express.Router();
  const own = router.params;
  // router.params maps a parameter name to its callbacks. For any name ending in Id the UUID check comes first.
  router.params = new Proxy(own, {
    get(target, name) {
      if (typeof name === 'string' && /Id$/.test(name)) return [validate, ...(target[name] || [])];
      return target[name];
    },
  });
  return router;
}

module.exports = { createRouter, nounOf };
