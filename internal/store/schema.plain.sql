-- Schema Postgres puro para Ojo de Dios (sin extensión PostGIS).
-- lat/lon como DOUBLE PRECISION; consultas espaciales con Haversine en SQL.
CREATE TABLE IF NOT EXISTS tracks (
    id          TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    kind        TEXT NOT NULL,
    callsign    TEXT,
    lat         DOUBLE PRECISION NOT NULL,
    lon         DOUBLE PRECISION NOT NULL,
    alt_m       DOUBLE PRECISION,
    heading_deg DOUBLE PRECISION,
    speed_ms    DOUBLE PRECISION,
    meta        JSONB,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS tracks_kind_idx ON tracks (kind);
CREATE INDEX IF NOT EXISTS tracks_latlon_idx ON tracks (lat, lon);
CREATE INDEX IF NOT EXISTS tracks_updated_idx ON tracks (updated_at);

CREATE TABLE IF NOT EXISTS track_history (
    track_id    TEXT NOT NULL,
    ts          TIMESTAMPTZ NOT NULL,
    lat         DOUBLE PRECISION NOT NULL,
    lon         DOUBLE PRECISION NOT NULL,
    alt_m       DOUBLE PRECISION,
    heading_deg DOUBLE PRECISION,
    speed_ms    DOUBLE PRECISION,
    PRIMARY KEY (track_id, ts)
);
CREATE INDEX IF NOT EXISTS track_history_ts_idx ON track_history (ts);

CREATE TABLE IF NOT EXISTS cameras (
    id         TEXT PRIMARY KEY,
    source     TEXT NOT NULL,
    name       TEXT,
    lat        DOUBLE PRECISION NOT NULL,
    lon        DOUBLE PRECISION NOT NULL,
    image_url  TEXT,
    stream_url TEXT,
    meta       JSONB,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS cameras_latlon_idx ON cameras (lat, lon);
