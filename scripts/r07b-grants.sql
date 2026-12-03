\set ON_ERROR_STOP on
BEGIN;
GRANT EXECUTE ON FUNCTION founder_decision.depart(uuid,text,text),
  founder_decision.replace_founder(uuid,uuid,text) TO :"appointment_operator";
GRANT EXECUTE ON FUNCTION founder_decision.request_sensitive(text,uuid,text,text,text,text,text,text,text,text),
  founder_decision.inspect_sensitive(text,uuid),
  founder_decision.review_sensitive(text,uuid,text,text,text,bigint),
  founder_decision.demonstrate_sensitive(text,uuid) TO :"review_service";
COMMIT;
