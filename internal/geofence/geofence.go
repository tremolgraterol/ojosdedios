package geofence

import (
	"math"
	"sync"

	"ojo/internal/geo"
	"ojo/internal/model"
)

const cellDeg = 0.5 // ~55 km — los radios típicos (1-50 km) tocan pocas celdas

func cellOf(lat, lon float64) int64 {
	la := int32(math.Floor(lat / cellDeg))
	lo := int32(math.Floor(lon / cellDeg))
	return int64(la)<<32 | (int64(lo) & 0xffffffff)
}

// Watcher mantiene un índice espacial de cámaras y detecta cuándo
// un track entra o sale del radio de asociación de cada una.
type Watcher struct {
	mu       sync.RWMutex
	radiusM  float64
	cells    map[int64][]*model.Camera
	inside   map[string]map[string]*model.Camera // trackID -> camID -> cam
	lastSeen map[string]int64                    // trackID -> unix de último check
}

func New(radiusM float64) *Watcher {
	if radiusM <= 0 {
		radiusM = 5000
	}
	return &Watcher{
		radiusM:  radiusM,
		cells:    make(map[int64][]*model.Camera),
		inside:   make(map[string]map[string]*model.Camera),
		lastSeen: make(map[string]int64),
	}
}

func (w *Watcher) RadiusM() float64 { return w.radiusM }

// Rebuild reconstruye el índice de cámaras (barato; llamar al refrescar feeds).
func (w *Watcher) Rebuild(cams []*model.Camera) {
	cells := make(map[int64][]*model.Camera, len(cams))
	for _, c := range cams {
		k := cellOf(c.Lat, c.Lon)
		cells[k] = append(cells[k], c)
	}
	w.mu.Lock()
	w.cells = cells
	w.mu.Unlock()
}

// nearby devuelve las cámaras candidatas dentro del radio (filtro exacto).
func (w *Watcher) nearby(lat, lon float64) []*model.Camera {
	dLat := geo.DegLatSpan(w.radiusM)
	dLon := geo.DegLonSpan(w.radiusM, lat)
	minLa := int32(math.Floor((lat - dLat) / cellDeg))
	maxLa := int32(math.Floor((lat + dLat) / cellDeg))
	minLo := int32(math.Floor((lon - dLon) / cellDeg))
	maxLo := int32(math.Floor((lon + dLon) / cellDeg))

	w.mu.RLock()
	defer w.mu.RUnlock()
	var out []*model.Camera
	for la := minLa; la <= maxLa; la++ {
		for lo := minLo; lo <= maxLo; lo++ {
			key := int64(la)<<32 | (int64(lo) & 0xffffffff)
			for _, c := range w.cells[key] {
				if geo.HaversineM(lat, lon, c.Lat, c.Lon) <= w.radiusM {
					out = append(out, c)
				}
			}
		}
	}
	return out
}

// Check compara la posición actual del track con su membresía previa
// y devuelve eventos enter/leave.
func (w *Watcher) Check(t *model.Track) []model.GeofenceHit {
	now := w.nearby(t.Lat, t.Lon)
	nowSet := make(map[string]*model.Camera, len(now))
	for _, c := range now {
		nowSet[c.ID] = c
	}

	w.mu.Lock()
	prev := w.inside[t.ID]
	w.mu.Unlock()

	var hits []model.GeofenceHit
	for id, cam := range nowSet {
		if prev == nil || prev[id] == nil {
			hits = append(hits, model.GeofenceHit{
				Action: "enter",
				Track:  t,
				Camera: cam,
				DistM:  geo.HaversineM(t.Lat, t.Lon, cam.Lat, cam.Lon),
			})
		}
	}
	for id, cam := range prev {
		if nowSet[id] == nil {
			hits = append(hits, model.GeofenceHit{
				Action: "leave",
				Track:  t,
				Camera: cam,
				DistM:  geo.HaversineM(t.Lat, t.Lon, cam.Lat, cam.Lon),
			})
		}
	}

	w.mu.Lock()
	w.inside[t.ID] = nowSet
	w.lastSeen[t.ID] = t.UpdatedAt.Unix()
	w.mu.Unlock()
	return hits
}

// SweepStale olvida membresías de tracks que no se actualizan (evita fugas).
func (w *Watcher) SweepStale(olderThanUnix int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for id, ts := range w.lastSeen {
		if ts < olderThanUnix {
			delete(w.lastSeen, id)
			delete(w.inside, id)
		}
	}
}
