-- Invoke with an explicitly selected trusted operator connection and psql -X.
-- Values are psql literal parameters, including the external mandate reference.
\set ON_ERROR_STOP on
BEGIN;
\if :{?revoke_association}
SELECT founder_decision.revoke_appointment(:'revoke_association'::uuid, :'mandate');
\else
SELECT founder_decision.appoint(
  ARRAY[:'person_one'::uuid, :'person_two'::uuid],
  ARRAY[:'association_one'::uuid, :'association_two'::uuid], :'mandate');
\endif
COMMIT;
