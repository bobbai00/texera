-- A search finds a word in any of its forms: "brain" finds a description that says "brains", and
-- "image" one that says "imaging". The search column was made with the simple configuration, which
-- matches a word only as written; English stems each word, here and in the query.
DROP INDEX IF EXISTS resource_search_idx;
ALTER TABLE resource DROP COLUMN search;
ALTER TABLE resource ADD COLUMN search tsvector GENERATED ALWAYS AS (
    to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))
) STORED;
CREATE INDEX resource_search_idx ON resource USING gin (search);
