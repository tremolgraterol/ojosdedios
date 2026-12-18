package store

import (
	"context"
	_ "embed"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ojo/internal/model"
)

//go:embed schema.plain.sql
var schemaPlainDDL string

// Postgres persiste tracks y cámaras sin la extensión PostGIS:
// lat/lon como columnas numéricas y cercanía por Haversine en SQL.
// Es el store usado cuando el servidor Postgres no tiene PostGIS instalado.
type Postgres struct {
	pool *pgxpool.Pool
}

func NewPostgres(ctx context.Context, dsn string) (*Postgres, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	if _, err := pool.Exec(ctx, schemaPlainDDL); err != nil {
		pool.Close()
		return nil, err
	}
	return &Postgres{pool: pool}, nil
}

func (p *Postgres) Name() string { return "postgres" }

func (p *Postgres) PutTrack(ctx context.Context, t *model.Track) error {
	meta, err := json.Marshal(t.Meta)
	if err != nil {
		meta = nil
	}
	_, err = p.pool.Exec(ctx, `
		INSERT INTO tracks (id, source, kind, callsign, lat, lon, alt_m, heading_deg, speed_ms, meta, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
		ON CONFLICT (id) DO UPDATE SET
			callsign    = COALESCE(EXCLUDED.callsign, tracks.callsign),
			lat         = EXCLUDED.lat,
			lon         = EXCLUDED.lon,
			alt_m       = EXCLUDED.alt_m,
			heading_deg = EXCLUDED.heading_deg,
			speed_ms    = EXCLUDED.speed_ms,
			meta        = COALESCE(tracks.meta,'{}'::jsonb) || COALESCE(EXCLUDED.meta,'{}'::jsonb),
			updated_at  = EXCLUDED.updated_at`,
		t.ID, t.Source, string(t.Kind), nullStr(t.Callsign), t.Lat, t.Lon,
		t.AltM, t.Heading, t.SpeedMS, meta, t.UpdatedAt)
	return err
}

func (p *Postgres) AppendHistory(ctx context.Context, trackID string, pt model.TrackPoint) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO track_history (track_id, ts, lat, lon, alt_m, heading_deg, speed_ms)
		VALUES ($1,$2,$3,$4,$5,$6,$7)
		ON CONFLICT (track_id, ts) DO NOTHING`,
		trackID, pt.TS, pt.Lat, pt.Lon, pt.AltM, pt.Heading, pt.SpeedMS)
	return err
}

func (p *Postgres) MergeMeta(ctx context.Context, trackID string, meta map[string]any) (*model.Track, error) {
	b, err := json.Marshal(meta)
	if err != nil {
		return nil, err
	}
	_, err = p.pool.Exec(ctx,
		`UPDATE tracks SET meta = COALESCE(meta,'{}'::jsonb) || $2 WHERE id = $1`, trackID, b)
	if err != nil {
		return nil, err
	}
	return p.Track(ctx, trackID)
}

const plainTrackCols = `id, source, kind, COALESCE(callsign,''), lat, lon,
	COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0), meta, updated_at`

func (p *Postgres) scanTrack(rows pgx.Rows) (*model.Track, error) {
	var t model.Track
	var kind string
	var meta []byte
	if err := rows.Scan(&t.ID, &t.Source, &kind, &t.Callsign,
		&t.Lat, &t.Lon, &t.AltM, &t.Heading, &t.SpeedMS, &meta, &t.UpdatedAt); err != nil {
		return nil, err
	}
	t.Kind = model.Kind(kind)
	if len(meta) > 0 {
		_ = json.Unmarshal(meta, &t.Meta)
	}
	return &t, nil
}

// DeleteStale borra filas cuyo updated_at ya excedió el TTL de su kind.
func (p *Postgres) DeleteStale(ctx context.Context) (int64, error) {
	tag, err := p.pool.Exec(ctx, `
		DELETE FROM tracks
		WHERE updated_at < NOW() - CASE
			WHEN kind IN ('quake','volcano','news') THEN interval '26 hours'
			WHEN kind = 'threat' THEN interval '3 hours'
			WHEN kind = 'attack' THEN interval '30 minutes'
			WHEN kind = 'event' THEN interval '45 minutes'
			ELSE interval '6 minutes' END`)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (p *Postgres) Tracks(ctx context.Context) ([]*model.Track, error) {
	// Solo tracks vivos (TTL por kind — ver model.LiveTTL).
	rows, err := p.pool.Query(ctx, `SELECT `+plainTrackCols+` FROM tracks
		WHERE updated_at > NOW() - CASE
			WHEN kind IN ('quake','volcano','news') THEN interval '26 hours'
			WHEN kind = 'threat' THEN interval '3 hours'
			WHEN kind = 'attack' THEN interval '30 minutes'
			WHEN kind = 'event' THEN interval '45 minutes'
			ELSE interval '6 minutes' END`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*model.Track
	for rows.Next() {
		t, err := p.scanTrack(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (p *Postgres) Track(ctx context.Context, id string) (*model.Track, error) {
	rows, err := p.pool.Query(ctx, `SELECT `+plainTrackCols+` FROM tracks WHERE id = $1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, rows.Err()
	}
	return p.scanTrack(rows)
}

func (p *Postgres) History(ctx context.Context, trackID string, limit int) ([]model.TrackPoint, error) {
	if limit <= 0 {
		limit = 500
	}
	rows, err := p.pool.Query(ctx, `
		SELECT ts, lat, lon, COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0)
		FROM (
			SELECT ts, lat, lon, alt_m, heading_deg, speed_ms
			FROM track_history WHERE track_id = $1
			ORDER BY ts DESC LIMIT $2
		) sub ORDER BY ts ASC`, trackID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanPoints(rows)
}

func (p *Postgres) Trails(ctx context.Context, maxAge time.Duration, perTrack int) (map[string][]model.TrackPoint, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT track_id, ts, lat, lon, COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0)
		FROM track_history
		WHERE ts > $1
		ORDER BY track_id, ts`, time.Now().Add(-maxAge))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string][]model.TrackPoint)
	for rows.Next() {
		var id string
		var pt model.TrackPoint
		if err := rows.Scan(&id, &pt.TS, &pt.Lat, &pt.Lon, &pt.AltM, &pt.Heading, &pt.SpeedMS); err != nil {
			return nil, err
		}
		out[id] = append(out[id], pt)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for id, pts := range out {
		if perTrack > 0 && len(pts) > perTrack {
			out[id] = pts[len(pts)-perTrack:]
		}
		if len(out[id]) < 2 {
			delete(out, id)
		}
	}
	return out, nil
}

func scanPoints(rows pgx.Rows) ([]model.TrackPoint, error) {
	var out []model.TrackPoint
	for rows.Next() {
		var pt model.TrackPoint
		if err := rows.Scan(&pt.TS, &pt.Lat, &pt.Lon, &pt.AltM, &pt.Heading, &pt.SpeedMS); err != nil {
			return nil, err
		}
		out = append(out, pt)
	}
	return out, rows.Err()
}

// Activity — idéntica a la de PostGIS; el esquema plain tiene la misma
// tabla track_history (sin geom, pero la query no la toca).
func (p *Postgres) Activity(ctx context.Context, since time.Time) ([]ActivityRow, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT date_trunc('hour', ts) AS h, split_part(track_id, ':', 1) AS src, count(*)
		FROM track_history
		WHERE ts > $1
		GROUP BY 1, 2 ORDER BY 1`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ActivityRow
	for rows.Next() {
		var r ActivityRow
		if err := rows.Scan(&r.H, &r.Src, &r.N); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (p *Postgres) PutCameras(ctx context.Context, cams []*model.Camera) error {
	batch := &pgx.Batch{}
	for _, c := range cams {
		meta, err := json.Marshal(c.Meta)
		if err != nil {
			meta = nil
		}
		batch.Queue(`
			INSERT INTO cameras (id, source, name, lat, lon, image_url, stream_url, meta, updated_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
			ON CONFLICT (id) DO UPDATE SET
				name       = EXCLUDED.name,
				lat        = EXCLUDED.lat,
				lon        = EXCLUDED.lon,
				image_url  = EXCLUDED.image_url,
				stream_url = EXCLUDED.stream_url,
				meta       = COALESCE(cameras.meta,'{}'::jsonb) || COALESCE(EXCLUDED.meta,'{}'::jsonb),
				updated_at = EXCLUDED.updated_at`,
			c.ID, c.Source, c.Name, c.Lat, c.Lon,
			nullStr(c.ImageURL), nullStr(c.StreamURL), meta, c.UpdatedAt)
	}
	br := p.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range cams {
		if _, err := br.Exec(); err != nil {
			return err
		}
	}
	return nil
}

const plainCamCols = `id, source, COALESCE(name,''), lat, lon,
	COALESCE(image_url,''), COALESCE(stream_url,''), meta, updated_at`

func (p *Postgres) scanCameras(ctx context.Context, query string, args ...any) ([]*model.Camera, error) {
	rows, err := p.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*model.Camera
	for rows.Next() {
		var c model.Camera
		var meta []byte
		if err := rows.Scan(&c.ID, &c.Source, &c.Name, &c.Lat, &c.Lon,
			&c.ImageURL, &c.StreamURL, &meta, &c.UpdatedAt); err != nil {
			return nil, err
		}
		if len(meta) > 0 {
			_ = json.Unmarshal(meta, &c.Meta)
		}
		out = append(out, &c)
	}
	return out, rows.Err()
}

func (p *Postgres) Cameras(ctx context.Context) ([]*model.Camera, error) {
	return p.scanCameras(ctx, `SELECT `+plainCamCols+` FROM cameras`)
}

// CamerasNear con Haversine en SQL (el papel de ST_DWithin en la versión PostGIS).
// Bbox prefilter usa el índice (lat,lon) antes del cálculo exacto.
func (p *Postgres) CamerasNear(ctx context.Context, lat, lon, radiusM float64) ([]*model.Camera, error) {
	deg := radiusM / 111320.0 // ~m por grado de latitud
	return p.scanCameras(ctx, `
		SELECT `+plainCamCols+` FROM cameras
		WHERE lat BETWEEN $2 - $3 AND $2 + $3
		  AND lon BETWEEN $1 - $3 AND $1 + $3
		  AND 6371000 * acos(LEAST(1, GREATEST(-1,
			cos(radians($2)) * cos(radians(lat)) * cos(radians(lon) - radians($1))
			+ sin(radians($2)) * sin(radians(lat))
		  ))) < $4`,
		lon, lat, deg, radiusM)
}

func (p *Postgres) Close() error {
	p.pool.Close()
	return nil
}
