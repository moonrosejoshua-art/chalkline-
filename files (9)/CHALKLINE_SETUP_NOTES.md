# Chalkline: setup notes

## Order of operations
1. Supabase > SQL Editor: run `chalkline_supabase_setup.sql` (safe to re-run).
2. Make yourself admin (STEP A at the top of the SQL file).
3. Replace `index.html` in your repo with the new one and push.
4. Dashboard settings below.

## Dashboard settings (cannot be done in SQL)
- Authentication > Providers > Email: turn **Confirm email** ON (email verification).
- Authentication > URL Configuration: Site URL = your live URL; add it, plus your future
  custom domain, to **Redirect URLs** (needed for password reset and email confirmation links).
- Storage: confirm `verification-docs` shows as **Private**.
- Database > Backups: enable daily backups (Pro plan) or run `pg_dump` weekly.
- Optional: deploy `supabase/functions/purge-verification-docs` to auto-delete ID documents after 30 days.
- Official account: sign up normally, then add its email to `admin_users`.

## Not done / needs you
- "Remaining universities": I don't have your list. Template is in section 11 of the SQL.
- Optional hardening (section 12 of the SQL) hides date of birth from other users. Enable after testing.
- The feed views/RPCs (`feed_posts`, `feed_for_you`...) weren't visible to me. If videos don't
  show in the feed after posting, the view's `media` column probably filters to images only.
- Test with several real accounts: Following, My Campus, notification dedupe.
