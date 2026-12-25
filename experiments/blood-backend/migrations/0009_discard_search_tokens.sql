CREATE FUNCTION solace_discard_search_tokens() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.blind_index_tokens := NULL;
    RETURN NEW;
END;
$$;
CREATE TRIGGER discard_search_tokens BEFORE INSERT OR UPDATE OF blind_index_tokens ON calendar_event
FOR EACH ROW EXECUTE FUNCTION solace_discard_search_tokens();
CREATE TRIGGER discard_search_tokens BEFORE INSERT OR UPDATE OF blind_index_tokens ON calendar
FOR EACH ROW EXECUTE FUNCTION solace_discard_search_tokens();
CREATE TRIGGER discard_search_tokens BEFORE INSERT OR UPDATE OF blind_index_tokens ON event_category
FOR EACH ROW EXECUTE FUNCTION solace_discard_search_tokens();
UPDATE calendar_event SET blind_index_tokens = NULL WHERE blind_index_tokens IS NOT NULL;
UPDATE calendar SET blind_index_tokens = NULL WHERE blind_index_tokens IS NOT NULL;
UPDATE event_category SET blind_index_tokens = NULL WHERE blind_index_tokens IS NOT NULL;
