-- SafePoint database schema
-- PostgreSQL (Neon-compatible)
--
-- Object types:
--   shelter  — укриття: id, type, trust_level, coordinates
--   sign     — знак: id, type, coordinates
--   obstacle — перешкода: id, type, coordinates, city, street
--
-- trust_level values: low, medium, high (for shelters)

CREATE TABLE IF NOT EXISTS map_objects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    type VARCHAR(16) NOT NULL
        CHECK (type IN ('shelter', 'sign', 'obstacle')),

    trust_level VARCHAR(8)
        CHECK (trust_level IN ('low', 'medium', 'high')),

    latitude  NUMERIC(10, 7) NOT NULL
        CHECK (latitude BETWEEN -90 AND 90),

    longitude NUMERIC(10, 7) NOT NULL
        CHECK (longitude BETWEEN -180 AND 180),

    city   TEXT,
    street TEXT,

    CONSTRAINT map_objects_type_fields_check CHECK (
        -- Signs: only ID, type and coordinates.
        (type = 'sign'
            AND trust_level IS NULL
            AND city IS NULL
            AND street IS NULL)
        OR
        -- Shelters: ID, type, trust level and coordinates.
        (type = 'shelter'
            AND trust_level IS NOT NULL
            AND city IS NULL
            AND street IS NULL)
        OR
        -- Obstacles: ID, type, coordinates, city and street.
        (type = 'obstacle'
            AND trust_level IS NULL
            AND city IS NOT NULL
            AND length(trim(city)) > 0
            AND street IS NOT NULL
            AND length(trim(street)) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_map_objects_type
    ON map_objects (type);

CREATE INDEX IF NOT EXISTS idx_map_objects_coordinates
    ON map_objects (latitude, longitude);
