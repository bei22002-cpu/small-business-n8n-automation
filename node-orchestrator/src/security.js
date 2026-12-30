// Copyright (c) 2026 John Beimfohr. All rights reserved.
const crypto = require('crypto');

function timingSafeEqualString(a, b) {
  const ab = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ab.length !== bb.length) {
    try {
      crypto.timingSafeEqual(ab, ab);
    } catch {
      /* ignore */
    }
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

function requireWebhookSecret(req, res, next) {
  const expected = process.env.ORCHESTRATOR_WEBHOOK_SECRET;
  if (!expected) {
    res.status(500).json({ ok: false, error: 'Server misconfigured: ORCHESTRATOR_WEBHOOK_SECRET' });
    return;
  }
  const header = req.get('x-orchestrator-secret') || req.get('X-Orchestrator-Secret');
  const bearer = req.get('authorization');
  let provided = header;
  if (!provided && bearer && bearer.startsWith('Bearer ')) {
    provided = bearer.slice('Bearer '.length).trim();
  }
  if (!timingSafeEqualString(provided, expected)) {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
    return;
  }
  next();
}

module.exports = { requireWebhookSecret, timingSafeEqualString };
