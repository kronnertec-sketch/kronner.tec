'use client';

import { useEffect } from 'react';
import { createClient } from '@supabase/supabase-js';

const REF_RE = /^[a-zA-Z0-9_-]{2,40}$/;

export function ReferralTracker() {
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get('ref')?.trim() || '';
      if (!raw || !REF_RE.test(raw)) return;

      const code = raw.toLowerCase();
      localStorage.setItem('kroner:ref', code);
      localStorage.setItem('kroner:ref_ts', String(Date.now()));

      const pingKey = `kroner:ref_ping:${code}`;
      if (sessionStorage.getItem(pingKey)) return;
      sessionStorage.setItem(pingKey, '1');

      const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
      const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
      if (!url || !key) return;

      const sb = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      void sb.rpc('kroner_track_referral_click', { p_code: code });
    } catch {
      // Non-blocking telemetry
    }
  }, []);

  return null;
}
