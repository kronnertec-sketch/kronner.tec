'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

const REF_RE = /^[a-zA-Z0-9_-]{2,40}$/;

export function ReferralTracker() {
  const pathname = usePathname();

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = params.get('ref')?.trim() || '';
      if (!raw || !REF_RE.test(raw)) return;

      const code = raw.toLowerCase();
      const pingKey = `kroner:ref_ping:${code}`;

      // Save immediately only if there isn't already a stored code, otherwise wait for validation
      if (!localStorage.getItem('kroner:ref')) {
        localStorage.setItem('kroner:ref', code);
        localStorage.setItem('kroner:ref_ts', String(Date.now()));
      }

      if (sessionStorage.getItem(pingKey)) return;

      void fetch('/api/ref', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        keepalive: true,
      })
        .then(async (res) => {
          if (!res.ok) return;
          const body = (await res.json().catch(() => null)) as { valid?: boolean } | null;
          if (body?.valid) {
            localStorage.setItem('kroner:ref', code);
            localStorage.setItem('kroner:ref_ts', String(Date.now()));
          }
          try {
            sessionStorage.setItem(pingKey, '1');
          } catch {}
        })
        .catch(() => {
          // Non-blocking telemetry: will retry on next load if offline
        });
    } catch {
      // Non-blocking telemetry
    }
  }, [pathname]);

  return null;
}
