// Deletes identity documents older than RETENTION_DAYS from the private
// "verification-docs" bucket. Deploy: supabase functions deploy purge-verification-docs
// Schedule it daily (Dashboard > Edge Functions > Schedule, or pg_cron + pg_net).
// Protect it: call it only with the service-role key (verify_jwt stays ON).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const RETENTION_DAYS = 30;

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cutoff = Date.now() - RETENTION_DAYS * 864e5;
  const bucket = sb.storage.from("verification-docs");
  let removed = 0;
  const { data: users } = await bucket.list("", { limit: 1000 });
  for (const u of users ?? []) {
    const { data: subs } = await bucket.list(u.name, { limit: 1000 });
    for (const s of subs ?? []) {
      const { data: files } = await bucket.list(`${u.name}/${s.name}`, { limit: 100 });
      const old = (files ?? []).filter((f) => new Date(f.created_at ?? 0).getTime() < cutoff)
                               .map((f) => `${u.name}/${s.name}/${f.name}`);
      if (old.length) { await bucket.remove(old); removed += old.length; }
    }
  }
  return new Response(JSON.stringify({ removed }), { headers: { "Content-Type": "application/json" } });
});
