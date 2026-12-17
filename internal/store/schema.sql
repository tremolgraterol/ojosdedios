-- Schema PostGIS para Ojo de Dios
CREATE EXTENSION IF NOT EXISTS postgis;

-- Estado vivo de cada track (upsert por id).
CREATE TABLE IF NOT EXISTS tracks (
    id          TEXT PRIMARY KEY,
    source      TEXT NOT NULL,
    kind        TEXT NOT NULL,
    callsign    TEXT,
    geom        geography(Point, 4326) NOT NULL,
    alt_m       DOUBLE PRECISION,
    heading_deg DOUBLE PRECISION,
    speed_ms    DOUBLE PRECISION,
    meta        JSONB,
    updated_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS tracks_geom_idx ON tracks USING gist (geom);
CREATE INDEX IF NOT EXISTS tracks_kind_idx ON tracks (kind);
CREATE INDEX IF NOT EXISTS tracks_updated_idx ON tracks (updated_at);

-- Rastro histórico para replay / análisis de trayectorias.
CREATE TABLE IF NOT EXISTS track_history (
    track_id    TEXT NOT NULL,
    ts          TIMESTAMPTZ NOT NULL,
    geom        geography(Point, 4326) NOT NULL,
    alt_m       DOUBLE PRECISION,
    heading_deg DOUBLE PRECISION,
    speed_ms    DOUBLE PRECISION,
    PRIMARY KEY (track_id, ts)
);
CREATE INDEX IF NOT EXISTS track_history_geom_idx ON track_history USING gist (geom);
CREATE INDEX IF NOT EXISTS track_history_ts_idx ON track_history (ts);

-- Cámaras geolocalizadas (DOT, Windy, OSINT).
CREATE TABLE IF NOT EXISTS cameras (
    id         TEXT PRIMARY KEY,
    source     TEXT NOT NULL,
    name       TEXT,
    geom       geography(Point, 4326) NOT NULL,
    image_url  TEXT,
    stream_url TEXT,
    meta       JSONB,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS cameras_geom_idx ON cameras USING gist (geom);
