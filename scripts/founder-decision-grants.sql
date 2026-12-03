-- Supply two distinct non-owner login roles. Neither may be inherited by the web runtime.
\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA founder_decision TO :"review_service", :"appointment_operator";
GRANT EXECUTE ON FUNCTION founder_decision.appoint(uuid[],uuid[],text),
  founder_decision.revoke_appointment(uuid,text) TO :"appointment_operator";
GRANT EXECUTE ON FUNCTION founder_decision.inspect(text,integer),
  founder_decision.propose(text,integer,uuid,text,text,text,text),
  founder_decision.review_credential(text),
  founder_decision.review(text,integer,uuid,text,text,text,bigint),
  founder_decision.apply_decision(text,integer,uuid) TO :"review_service";
COMMIT;
