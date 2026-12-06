import { createClient } from '@supabase/supabase-js';
import { getSupabaseEnv } from '@/lib/server-origin';

export const dynamic = 'force-dynamic';

const REF_RE = /^[a-zA-Z0-9_-]{2,40}$/;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const raw = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!raw || !REF_RE.test(raw)) {
      return Response.json({ valid: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }

    const env = getSupabaseEnv();
    if (!env) {
      return Response.json({ valid: false }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }

    const sb = createClient(env.url, env.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data, error } = await sb.rpc('kroner_track_referral_click', {
      p_code: raw.toLowerCase(),
    });

    if (error) {
      return Response.json({ valid: false }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
    }

    return Response.json(
      { valid: Boolean((data as { valid?: boolean } | null)?.valid) },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return Response.json({ valid: false }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
