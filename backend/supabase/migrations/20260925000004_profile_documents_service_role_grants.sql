-- Lead Pipeline fase 2: the agents read profile_documents with the service_role key.
-- The table created in step 2 only had REFERENCES/TRIGGER/TRUNCATE for service_role,
-- so every read failed with "permission denied". Same grants as sales_leads for that role;
-- anon and authenticated stay without access (RLS is on, no policies).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profile_documents TO service_role;
