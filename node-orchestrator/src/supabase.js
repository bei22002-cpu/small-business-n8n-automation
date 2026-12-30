// Copyright (c) 2026 John Beimfohr. All rights reserved.
const { createClient } = require('@supabase/supabase-js');

function createSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let singleton;
function getSupabase() {
  if (!singleton) singleton = createSupabase();
  return singleton;
}

module.exports = { getSupabase };
