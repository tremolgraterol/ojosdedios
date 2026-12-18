package store

import (
	"context"
	"maps"
	"sort"
	"strings"
	"sync"
	"time"

	"ojo/internal/model"
)

const maxHistoryPerTrack = 2000

// Memory es un Store volátil en RAM — ideal para desarrollo sin Postgres.
type Memory struct {
	mu      sync.RWMutex
	tracks  map[string]*model.Track
	history map[string][]model.TrackPoint
	cameras map[string]*model.Camera
}

func NewMemory() *Memory {
	return &Memory{
		tracks:  make(map[string]*model.Track),
		history: make(map[string][]model.TrackPoint),
		cameras: make(map[string]*model.Camera),
	}
}

func (m *Memory) Name() string { return "memory" }

func (m *Memory) PutTrack(_ context.Context, t *model.Track) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *t
	if prev, ok := m.tracks[t.ID]; ok && len(prev.Meta) > 0 {
		merged := maps.Clone(prev.Meta)
		maps.Copy(merged, t.Meta)
		cp.Meta = merged
	} else {
		cp.Meta = maps.Clone(t.Meta)
	}
	m.tracks[t.ID] = &cp
	return nil
}

func (m *Memory) AppendHistory(_ context.Context, trackID string, p model.TrackPoint) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	pts := append(m.history[trackID], p)
	if len(pts) > maxHistoryPerTrack {
		pts = pts[len(pts)-maxHistoryPerTrack:]
	}
	m.history[trackID] = pts
	return nil
}

func (m *Memory) MergeMeta(_ context.Context, trackID string, meta map[string]any) (*model.Track, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tracks[trackID]
	if !ok {
		return nil, nil
	}
	if t.Meta == nil {
		t.Meta = map[string]any{}
	}
	maps.Copy(t.Meta, meta)
	cp := *t
	cp.Meta = maps.Clone(t.Meta)
	return &cp, nil
}

func (m *Memory) Tracks(_ context.Context) ([]*model.Track, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	now := time.Now()
	out := make([]*model.Track, 0, len(m.tracks))
	for _, t := range m.tracks {
		if !t.Fresh(now) {
			continue // muerto sin señal — no republicar en snapshots
		}
		cp := *t
		cp.Meta = maps.Clone(t.Meta)
		out = append(out, &cp)
	}
	return out, nil
}

// DeleteStale saca del mapa los tracks que excedieron su TTL.
func (m *Memory) DeleteStale(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	var n int64
	for id, t := range m.tracks {
		if !t.Fresh(now) {
			delete(m.tracks, id)
			delete(m.history, id)
			n++
		}
	}
	return n, nil
}

func (m *Memory) Track(_ context.Context, id string) (*model.Track, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	t, ok := m.tracks[id]
	if !ok {
		return nil, nil
	}
	cp := *t
	cp.Meta = maps.Clone(t.Meta)
	return &cp, nil
}

func (m *Memory) History(_ context.Context, trackID string, limit int) ([]model.TrackPoint, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	pts := m.history[trackID]
	if limit > 0 && len(pts) > limit {
		pts = pts[len(pts)-limit:]
	}
	out := make([]model.TrackPoint, len(pts))
	copy(out, pts)
	return out, nil
}

func (m *Memory) Trails(_ context.Context, maxAge time.Duration, perTrack int) (map[string][]model.TrackPoint, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	cutoff := time.Now().Add(-maxAge)
	out := make(map[string][]model.TrackPoint, len(m.history))
	for id, pts := range m.history {
		if perTrack > 0 && len(pts) > perTrack {
			pts = pts[len(pts)-perTrack:]
		}
		i := 0
		for i < len(pts) && pts[i].TS.Before(cutoff) {
			i++
		}
		if len(pts)-i >= 2 {
			cp := make([]model.TrackPoint, len(pts)-i)
			copy(cp, pts[i:])
			out[id] = cp
		}
	}
	return out, nil
}

func (m *Memory) PutCameras(_ context.Context, cams []*model.Camera) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, c := range cams {
		cp := *c
		cp.Meta = maps.Clone(c.Meta)
		m.cameras[c.ID] = &cp
	}
	return nil
}

func (m *Memory) Cameras(_ context.Context) ([]*model.Camera, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]*model.Camera, 0, len(m.cameras))
	for _, c := range m.cameras {
		cp := *c
		cp.Meta = maps.Clone(c.Meta)
		out = append(out, &cp)
	}
	return out, nil
}

// Activity agrega la historia en RAM: fixes por hora × fuente (para
// /api/analytics). La ventana efectiva es lo que vive desde el arranque.
func (m *Memory) Activity(_ context.Context, since time.Time) ([]ActivityRow, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	type key struct {
		h, src string
	}
	agg := map[key]int{}
	for id, pts := range m.history {
		src, _, _ := strings.Cut(id, ":")
		for _, p := range pts {
			if !p.TS.Before(since) {
				agg[key{p.TS.UTC().Truncate(time.Hour).Format(time.RFC3339), src}]++
			}
		}
	}
	out := make([]ActivityRow, 0, len(agg))
	for k, n := range agg {
		h, _ := time.Parse(time.RFC3339, k.h)
		out = append(out, ActivityRow{H: h, Src: k.src, N: n})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].H.Before(out[j].H) })
	return out, nil
}

func (m *Memory) Close() error { return nil }
