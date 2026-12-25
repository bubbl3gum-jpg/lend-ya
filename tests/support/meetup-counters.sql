-- Local review proposal only. Installed by the isolated test after ownership checks.
DO $$
BEGIN
  IF NOT (current_database() ~ '^hustlen_test_[a-z0-9_]+$' AND
    coalesce((SELECT shobj_description(oid, 'pg_database') FROM pg_database
      WHERE datname=current_database()), '') ~ '^hustlen-mrt-test:[a-f0-9]{24}$')
  THEN RAISE EXCEPTION 'Owned test database required'; END IF;
END $$;
CREATE SCHEMA meetup_guide;
REVOKE ALL ON SCHEMA meetup_guide FROM PUBLIC;
CREATE TABLE meetup_guide.counter (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  station_id int NOT NULL REFERENCES public."MrtStation"(id),
  code text NOT NULL CHECK(code ~ '^[a-z0-9-]{1,30}$'),
  previous int UNIQUE REFERENCES meetup_guide.counter(id),
  active boolean NOT NULL,
  details jsonb NOT NULL,
  actor int NOT NULL REFERENCES public."User"(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(station_id,code,id),
  FOREIGN KEY(station_id,code,previous) REFERENCES meetup_guide.counter(station_id,code,id)
);
CREATE UNIQUE INDEX counter_start ON meetup_guide.counter(station_id,code) WHERE previous IS NULL;
CREATE VIEW meetup_guide.latest AS SELECT DISTINCT ON (station_id,code) *
  FROM meetup_guide.counter ORDER BY station_id,code,id DESC;
CREATE TABLE meetup_guide.selection (
  booking_id int PRIMARY KEY REFERENCES public."Booking"(id),
  revision int NOT NULL REFERENCES meetup_guide.counter(id)
);
CREATE FUNCTION meetup_guide.immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Append a new revision instead'; END $$;
CREATE TRIGGER protect_points BEFORE UPDATE OR DELETE ON meetup_guide.counter
  FOR EACH ROW EXECUTE FUNCTION meetup_guide.immutable();
CREATE TRIGGER protect_selection BEFORE UPDATE OR DELETE ON meetup_guide.selection
  FOR EACH ROW EXECUTE FUNCTION meetup_guide.immutable();
