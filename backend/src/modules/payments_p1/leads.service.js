'use strict';

// Leads from the public company site (Brick L1). No login. A bot that fills the hidden field is answered like a person (201) and nothing is
// stored. Nothing here is logged: not the name, the email, the phone or the message. The IP address is not stored either.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const { sendLeadAlert } = require('../mail/mailer');

const SERVICES = ['rental_saas', 'custom', 'ecommerce', 'other'];
const FIELDS = ['name', 'email', 'phone', 'message', 'service', 'consent', 'website'];
const EMAIL = /^[^\s@]{1,100}@[^\s@]{1,80}\.[^\s@]{2,20}$/;

function text(value, name, min, max) {
  if (typeof value !== 'string') throw propError(400, `${name} is required`);
  const out = value.trim().replace(/\r\n/g, '\n');
  if (out.length < min) throw propError(400, `${name} is too short`);
  if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  return out;
}

async function createLead(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!FIELDS.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  // The honeypot: a real visitor never sees this field.
  if (typeof body.website === 'string' && body.website.trim() !== '') return { ok: true };
  const name = text(body.name, 'name', 2, 100);
  const email = text(body.email, 'email', 5, 190).toLowerCase();
  if (!EMAIL.test(email)) throw propError(400, 'email is not valid');
  let phone = null;
  if (body.phone !== undefined && body.phone !== null && String(body.phone).trim() !== '') {
    phone = String(body.phone).trim();
    if (!/^[+\d][\d\s()-]{6,18}$/.test(phone)) throw propError(400, 'phone is not valid');
  }
  const message = text(body.message, 'message', 5, 2000);
  const service = body.service === undefined ? 'other' : body.service;
  if (!SERVICES.includes(service)) throw propError(400, `service must be one of: ${SERVICES.join(', ')}`);
  if (body.consent !== true) throw propError(400, 'consent is required so we may reply to you');
  await pool.query('INSERT INTO `lead` (`public_id`, `name`, `email`, `phone`, `message`, `service`, `source`, `consent`) VALUES (?, ?, ?, ?, ?, ?, \'site\', 1)', [newPublicId(), name, email, phone, message, service]);
  // After the insert, fire and forget: an email problem never fails or delays the lead (sendLeadAlert never throws).
  sendLeadAlert({ name, email, phone, service, message });
  return { ok: true };
}

module.exports = { createLead, SERVICES };
