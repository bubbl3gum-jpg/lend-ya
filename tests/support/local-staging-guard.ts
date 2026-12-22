// Only for local SQL proposals in the disposable staging database.
export const onlyFixture = `
  DO $guard$
  BEGIN
    IF current_database() <> 'hustlen_test_railway_staging'
       OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
       OR session_user <> 'postgres' OR current_user <> session_user
       OR NOT EXISTS (
         SELECT FROM pg_database d JOIN pg_roles r ON r.rolname='lendya_staging_app'
         WHERE d.datname=current_database()
           AND shobj_description(r.oid,'pg_authid') LIKE 'lendya-staging-v1:%'
           AND shobj_description(d.oid,'pg_database')='hustlen-mrt-test:' ||
               left(encode(sha256(convert_to(shobj_description(r.oid,'pg_authid'),'UTF8')),'hex'),24)
       ) OR NOT EXISTS (
         SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'
           AND classid=82399 AND objid=1 AND objsubid=2 AND granted
       )
    THEN RAISE EXCEPTION 'Owned loopback fixture required'; END IF;
  END $guard$;
`;
