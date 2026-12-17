package store

import (
	"context"
	"time"

	"ojo/internal/model"
)

// Store abstrae el estado vivo y el histórico de tracks + cámaras.
type Store interface {
	// PutTrack hace upsert del estado actual de un track.
	PutTrack(ctx context.Context, t *model.Track) error
	// AppendHistory añade un punto al rastro histórico.
	AppendHistory(ctx context.Context, trackID string, p model.TrackPoint) error
	// MergeMeta fusiona metadatos en el track existente (si existe).
	MergeMeta(ctx context.Context, trackID string, meta map[string]any) (*model.Track, error)
	Tracks(ctx context.Context) ([]*model.Track, error)
	Track(ctx context.Context, id string) (*model.Track, error)
	History(ctx context.Context, trackID string, limit int) ([]model.TrackPoint, error)
	// Trails devuelve los rastros recientes de TODOS los tracks (para seed del mapa).
	Trails(ctx context.Context, maxAge time.Duration, perTrack int) (map[string][]model.TrackPoint, error)
	// PutCameras hace upsert en lote de cámaras.
	PutCameras(ctx context.Context, cams []*model.Camera) error
	Cameras(ctx context.Context) ([]*model.Camera, error)
	Name() string
	Close() error
}

// Pruner es opcional: stores que lo implementan permiten borrar filas
// muertas (Tracks() ya las filtra, pero sin delete la tabla crece sin tope).
type Pruner interface {
	// DeleteStale borra tracks cuyo updated_at excede su TTL (model.LiveTTL).
	DeleteStale(ctx context.Context) (int64, error)
}
