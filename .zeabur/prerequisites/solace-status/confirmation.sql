-- Keep the first failure's event ID after Gatus rotates the individual samples.
CREATE TABLE IF NOT EXISTS solace_confirmed_events (
    event_id INTEGER PRIMARY KEY REFERENCES endpoint_events(endpoint_event_id) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS solace_confirm_second_failure
AFTER INSERT ON endpoint_results WHEN NEW.success = 0 AND NEW.suite_result_id IS NULL
BEGIN
    INSERT OR IGNORE INTO solace_confirmed_events (event_id)
    SELECT endpoint_event_id
    FROM endpoint_events
    WHERE endpoint_id = NEW.endpoint_id AND event_type = 'UNHEALTHY'
      AND event_timestamp = (
          SELECT timestamp FROM endpoint_results
          WHERE endpoint_id = NEW.endpoint_id AND endpoint_result_id < NEW.endpoint_result_id
            AND suite_result_id IS NULL
          ORDER BY endpoint_result_id DESC LIMIT 1
      );
END;
