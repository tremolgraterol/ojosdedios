package ingest

import (
	"context"

	"ojo/internal/model"
)

// Sink recibe las actualizaciones normalizadas de cualquier conector.
type Sink interface {
	Track(t *model.Track)
	Cameras(cams []*model.Camera)
	Meta(trackID string, meta map[string]any)
}

// Connector es una fuente de datos que corre hasta que el contexto se cancela.
// Debe reintentar internamente ante errores transitorios y devolver nil al
// cerrarse por contexto.
type Connector interface {
	Name() string
	Run(ctx context.Context, sink Sink) error
}
