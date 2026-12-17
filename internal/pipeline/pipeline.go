package pipeline

import (
	"context"
	"log"
	"sync"
	"time"

	"ojo/internal/geo"
	"ojo/internal/geofence"
	"ojo/internal/hub"
	"ojo/internal/model"
	"ojo/internal/store"
)

// Pipeline implementa ingest.Sink y centraliza el flujo:
// track -> store + histórico + geofence -> hub; cameras -> store + reindex.
type Pipeline struct {
	st    store.Store
	h     *hub.Hub
	fence *geofence.Watcher

	mu       sync.Mutex
	lastHist map[string]histRef // trackID -> último punto guardado en history
	live     map[string]liveRef // trackID -> último update + kind
	ingestAt map[string]int64   // source -> unix de la última entrega (heartbeat)
}

type histRef struct {
	lat, lon float64
	ts       int64
}

type liveRef struct {
	ts   int64
	kind model.Kind
}

// TTL por kind: un avión muere en 3min sin señal, pero una noticia GDELT o un
// volcán solo se re-publican cada 15-30min — deben sobrevivir entre polls.
func kindTTL(kind model.Kind) time.Duration { return model.LiveTTL(kind) }

func New(st store.Store, h *hub.Hub, fence *geofence.Watcher) *Pipeline {
	return &Pipeline{
		st:       st,
		h:        h,
		fence:    fence,
		lastHist: make(map[string]histRef),
		live:     make(map[string]liveRef),
		ingestAt: make(map[string]int64),
	}
}

// FeedAges devuelce source -> segundos desde su última entrega real.
// Mide vida del conector (heartbeat), no la edad del dato — USGS pone
// UpdatedAt = origen del sismo, que no dice si el poll sigue vivo.
func (p *Pipeline) FeedAges() map[string]int64 {
	now := time.Now().Unix()
	p.mu.Lock()
	out := make(map[string]int64, len(p.ingestAt))
	for src, ts := range p.ingestAt {
		out[src] = now - ts
	}
	p.mu.Unlock()
	return out
}

func (p *Pipeline) Track(t *model.Track) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	if err := p.st.PutTrack(ctx, t); err != nil {
		log.Printf("[pipeline] PutTrack %s: %v", t.ID, err)
	}

	p.mu.Lock()
	p.ingestAt[t.Source] = time.Now().Unix()
	lr, ok := p.lastHist[t.ID]
	p.live[t.ID] = liveRef{ts: t.UpdatedAt.Unix(), kind: t.Kind}
	moved := !ok || geo.HaversineM(lr.lat, lr.lon, t.Lat, t.Lon) > 200
	aged := !ok || t.UpdatedAt.Unix()-lr.ts > 60
	if moved || aged {
		p.lastHist[t.ID] = histRef{lat: t.Lat, lon: t.Lon, ts: t.UpdatedAt.Unix()}
	}
	p.mu.Unlock()

	if moved || aged {
		if err := p.st.AppendHistory(ctx, t.ID, model.TrackPoint{
			TS: t.UpdatedAt, Lat: t.Lat, Lon: t.Lon,
			AltM: t.AltM, Heading: t.Heading, SpeedMS: t.SpeedMS,
		}); err != nil {
			log.Printf("[pipeline] history %s: %v", t.ID, err)
		}
	}

	for _, hit := range p.fence.Check(t) {
		p.h.Publish(model.Event{Type: "geofence", Data: hit})
		log.Printf("[geofence] %s %s cam %s (%s @ %.0fm)",
			hit.Track.ID, hit.Action, hit.Camera.ID, hit.Camera.Name, hit.DistM)
	}

	// publicar la copia fusionada del store (meta acumulada de todas las
	// fuentes: country de opensky + reg/tipo de adsb) — no la cruda del emisor
	pub := t
	if merged, err := p.st.Track(ctx, t.ID); err == nil && merged != nil {
		pub = merged
	}
	p.h.Publish(model.Event{Type: "track", Data: pub.GeoJSON()})
}

func (p *Pipeline) Cameras(cams []*model.Camera) {
	if len(cams) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := p.st.PutCameras(ctx, cams); err != nil {
		log.Printf("[pipeline] PutCameras: %v", err)
	}
	p.mu.Lock()
	for _, c := range cams {
		p.ingestAt["cam:"+c.Source] = time.Now().Unix()
	}
	p.mu.Unlock()
	all, err := p.st.Cameras(ctx)
	if err == nil {
		p.fence.Rebuild(all)
	}
	feats := make([]map[string]any, 0, len(cams))
	for _, c := range cams {
		feats = append(feats, c.GeoJSON())
	}
	p.h.Publish(model.Event{Type: "cameras", Data: model.FeatureCollection(feats)})
}

func (p *Pipeline) Meta(trackID string, meta map[string]any) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	t, err := p.st.MergeMeta(ctx, trackID, meta)
	if err != nil {
		log.Printf("[pipeline] MergeMeta %s: %v", trackID, err)
		return
	}
	if t != nil {
		p.h.Publish(model.Event{Type: "track", Data: t.GeoJSON()})
	}
}

// Sweep publica track-remove para entidades sin actualización reciente.
// maxAge es el piso; los kinds estáticos (quake/volcano/news/event) usan TTL
// propio mayor porque sus fuentes re-publican a intervalos largos.
func (p *Pipeline) Sweep(maxAge time.Duration) {
	now := time.Now().Unix()
	p.mu.Lock()
	var stale []string
	for id, ref := range p.live {
		ttl := maxAge
		if kttl := kindTTL(ref.kind); kttl > ttl {
			ttl = kttl
		}
		if now-ref.ts > int64(ttl.Seconds()) {
			stale = append(stale, id)
			delete(p.live, id)
			delete(p.lastHist, id)
		}
	}
	p.mu.Unlock()
	for _, id := range stale {
		p.h.Publish(model.Event{Type: "track-remove", Data: map[string]string{"id": id}})
	}
	p.fence.SweepStale(now - int64(maxAge.Seconds()))

	// Borrado real de filas muertas — sin esto la tabla tracks crece sin
	// tope y los objetos caducados reaparecen tras cada restart.
	if pr, ok := p.st.(store.Pruner); ok {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		if n, err := pr.DeleteStale(ctx); err == nil && n > 0 {
			log.Printf("[pipeline] pruned %d tracks muertos", n)
		}
		cancel()
	}
}
