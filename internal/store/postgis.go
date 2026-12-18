package store

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ojo/internal/model"
)

//go:embed schema.sql
var schemaDDL string

// PostGIS persiste tracks y cámaras con indexación espacial real.
type PostGIS struct {
	pool *pgxpool.Pool
}

func NewPostGIS(ctx context.Context, dsn string) (*PostGIS, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("pgxpool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}
	if _, err := pool.Exec(ctx, schemaDDL); err != nil {
		pool.Close()
		return nil, fmt.Errorf("schema: %w", err)
	}
	return &PostGIS{pool: pool}, nil
}

func (p *PostGIS) Name() string { return "postgis" }

func (p *PostGIS) PutTrack(ctx context.Context, t *model.Track) error {
	meta, err := json.Marshal(t.Meta)
	if err != nil {
		meta = nil
	}
	_, err = p.pool.Exec(ctx, `
		INSERT INTO tracks (id, source, kind, callsign, geom, alt_m, heading_deg, speed_ms, meta, updated_at)
		VALUES ($1,$2,$3,$4, ST_SetSRID(ST_MakePoint($5,$6),4326)::geography, $7,$8,$9,$10,$11)
		ON CONFLICT (id) DO UPDATE SET
			callsign    = COALESCE(EXCLUDED.callsign, tracks.callsign),
			geom        = EXCLUDED.geom,
			alt_m       = EXCLUDED.alt_m,
			heading_deg = EXCLUDED.heading_deg,
			speed_ms    = EXCLUDED.speed_ms,
			meta        = COALESCE(tracks.meta,'{}'::jsonb) || COALESCE(EXCLUDED.meta,'{}'::jsonb),
			updated_at  = EXCLUDED.updated_at`,
		t.ID, t.Source, string(t.Kind), nullStr(t.Callsign), t.Lon, t.Lat,
		t.AltM, t.Heading, t.SpeedMS, meta, t.UpdatedAt)
	return err
}

func (p *PostGIS) AppendHistory(ctx context.Context, trackID string, pt model.TrackPoint) error {
	_, err := p.pool.Exec(ctx, `
		INSERT INTO track_history (track_id, ts, geom, alt_m, heading_deg, speed_ms)
		VALUES ($1,$2, ST_SetSRID(ST_MakePoint($3,$4),4326)::geography, $5,$6,$7)
		ON CONFLICT (track_id, ts) DO NOTHING`,
		trackID, pt.TS, pt.Lon, pt.Lat, pt.AltM, pt.Heading, pt.SpeedMS)
	return err
}

func (p *PostGIS) MergeMeta(ctx context.Context, trackID string, meta map[string]any) (*model.Track, error) {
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

func (p *PostGIS) Tracks(ctx context.Context) ([]*model.Track, error) {
	// Solo tracks vivos (TTL por kind — ver model.LiveTTL): sin esto las
	// filas viejas reaparecían en cada snapshot como objetos "congelados".
	rows, err := p.pool.Query(ctx, `
		SELECT id, source, kind, COALESCE(callsign,''),
		       ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0),
		       meta, updated_at
		FROM tracks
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
		out = append(out, &t)
	}
	return out, rows.Err()
}

// DeleteStale borra filas cuyo updated_at ya excedió el TTL de su kind.
func (p *PostGIS) DeleteStale(ctx context.Context) (int64, error) {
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

func (p *PostGIS) Track(ctx context.Context, id string) (*model.Track, error) {
	var t model.Track
	var kind string
	var meta []byte
	err := p.pool.QueryRow(ctx, `
		SELECT id, source, kind, COALESCE(callsign,''),
		       ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0),
		       meta, updated_at
		FROM tracks WHERE id = $1`, id).
		Scan(&t.ID, &t.Source, &kind, &t.Callsign,
			&t.Lat, &t.Lon, &t.AltM, &t.Heading, &t.SpeedMS, &meta, &t.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	t.Kind = model.Kind(kind)
	if len(meta) > 0 {
		_ = json.Unmarshal(meta, &t.Meta)
	}
	return &t, nil
}

func (p *PostGIS) History(ctx context.Context, trackID string, limit int) ([]model.TrackPoint, error) {
	if limit <= 0 {
		limit = 500
	}
	rows, err := p.pool.Query(ctx, `
		SELECT ts, ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0)
		FROM (
			SELECT ts, geom, alt_m, heading_deg, speed_ms
			FROM track_history WHERE track_id = $1
			ORDER BY ts DESC LIMIT $2
		) sub ORDER BY ts ASC`, trackID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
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

func (p *PostGIS) Trails(ctx context.Context, maxAge time.Duration, perTrack int) (map[string][]model.TrackPoint, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT track_id, ts, ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(alt_m,0), COALESCE(heading_deg,0), COALESCE(speed_ms,0)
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

// Activity agrega track_history en SQL: fixes por hora × fuente del id.
// Sirve la serie temporal de /api/analytics sin traer las filas crudas.
func (p *PostGIS) Activity(ctx context.Context, since time.Time) ([]ActivityRow, error) {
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

func (p *PostGIS) PutCameras(ctx context.Context, cams []*model.Camera) error {
	batch := &pgx.Batch{}
	for _, c := range cams {
		meta, err := json.Marshal(c.Meta)
		if err != nil {
			meta = nil
		}
		batch.Queue(`
			INSERT INTO cameras (id, source, name, geom, image_url, stream_url, meta, updated_at)
			VALUES ($1,$2,$3, ST_SetSRID(ST_MakePoint($4,$5),4326)::geography, $6,$7,$8,$9)
			ON CONFLICT (id) DO UPDATE SET
				name       = EXCLUDED.name,
				geom       = EXCLUDED.geom,
				image_url  = EXCLUDED.image_url,
				stream_url = EXCLUDED.stream_url,
				meta       = COALESCE(cameras.meta,'{}'::jsonb) || COALESCE(EXCLUDED.meta,'{}'::jsonb),
				updated_at = EXCLUDED.updated_at`,
			c.ID, c.Source, c.Name, c.Lon, c.Lat,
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

func (p *PostGIS) Cameras(ctx context.Context) ([]*model.Camera, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id, source, COALESCE(name,''),
		       ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(image_url,''), COALESCE(stream_url,''), meta, updated_at
		FROM cameras`)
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

// CamerasNear usa ST_DWithin sobre geography — el caso de uso estrella de PostGIS.
func (p *PostGIS) CamerasNear(ctx context.Context, lat, lon, radiusM float64) ([]*model.Camera, error) {
	rows, err := p.pool.Query(ctx, `
		SELECT id, source, COALESCE(name,''),
		       ST_Y(geom::geometry), ST_X(geom::geometry),
		       COALESCE(image_url,''), COALESCE(stream_url,''), meta, updated_at
		FROM cameras
		WHERE ST_DWithin(geom, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)`,
		lon, lat, radiusM)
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

func (p *PostGIS) Close() error {
	p.pool.Close()
	return nil
}

func nullStr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
