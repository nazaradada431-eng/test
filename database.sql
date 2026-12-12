-- SafePoint PostgreSQL schema (Neon-compatible)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS app_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'resident' CHECK (role IN ('resident', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS map_objects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(16) NOT NULL CHECK (type IN ('shelter', 'sign', 'obstacle')),
    trust_level VARCHAR(8) CHECK (trust_level IN ('low', 'medium', 'high')),
    latitude NUMERIC(10, 7) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude NUMERIC(10, 7) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    city TEXT,
    street TEXT,
    approved BOOLEAN NOT NULL DEFAULT FALSE,
    rejected BOOLEAN NOT NULL DEFAULT FALSE,
    submitted_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT map_objects_type_fields_check CHECK (
        (type = 'sign' AND trust_level IS NULL AND city IS NULL AND street IS NULL)
        OR
        (type = 'shelter' AND trust_level IS NOT NULL AND city IS NULL AND street IS NULL)
        OR
        (type = 'obstacle' AND trust_level IS NULL AND city IS NOT NULL AND length(trim(city)) > 0
         AND street IS NOT NULL AND length(trim(street)) > 0)
    )
);

-- Safe migration for an existing map_objects table.
ALTER TABLE map_objects ADD COLUMN IF NOT EXISTS approved BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE map_objects ADD COLUMN IF NOT EXISTS rejected BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE map_objects ADD COLUMN IF NOT EXISTS submitted_by UUID REFERENCES app_users(id) ON DELETE SET NULL;
ALTER TABLE map_objects ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Existing administrator-created records are visible; newly submitted obstacles stay pending.
UPDATE map_objects SET approved = TRUE WHERE type IN ('shelter', 'sign') AND approved = FALSE;

CREATE INDEX IF NOT EXISTS idx_map_objects_type ON map_objects(type);
CREATE INDEX IF NOT EXISTS idx_map_objects_coordinates ON map_objects(latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_map_objects_visibility ON map_objects(type, approved, rejected, submitted_by);

-- Anonymous obstacle submissions: browser-specific token, no user registration required.
ALTER TABLE map_objects ADD COLUMN IF NOT EXISTS reporter_token_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_map_objects_reporter_token ON map_objects(reporter_token_hash);
