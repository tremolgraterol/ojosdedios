package server

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"ojo/internal/geo"
	"ojo/internal/hub"
	"ojo/internal/ingest/opensky"
	"ojo/internal/ingest/osint"
	"ojo/internal/model"
	"ojo/internal/store"
)

//go:embed all:web
var webFS embed.FS

// Config expone al frontend solo los tokens públicos necesarios.
type Config struct {
	MapboxToken    string  `json:"mapboxToken"`
	CesiumIonToken string  `json:"cesiumIonToken"`
	MapStyleURL    string  `json:"mapStyleUrl"`
	GeofenceM      float64 `json:"geofenceM"`
	NinjasKey      string  `json:"-"` // solo backend — nunca al frontend
	VesselAPIKey   string  `json:"-"` // solo backend — nunca al frontend
}

type Server struct {
	st          store.Store
	h           *hub.Hub
	cfg         Config
	searchers   []osint.Searcher
	routeLookup *opensky.RouteLookup
	feedAges    func() map[string]int64 // heartbeat por fuente (pipeline)
	auth        *Auth
	upgrader    websocket.Upgrader
	mux         *http.ServeMux
	tracksMu    sync.Mutex
	tracksCache any
	tracksAt    time.Time
}

func New(st store.Store, h *hub.Hub, cfg Config, searchers []osint.Searcher, rl *opensky.RouteLookup,
	feedAges func() map[string]int64, auth *Auth) *Server {
	s := &Server{
		st: st, h: h, cfg: cfg, searchers: searchers, routeLookup: rl, feedAges: feedAges, auth: auth,
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool { return true },
		},
		mux: http.NewServeMux(),
	}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler { return s.mux }

// Delegación auth (nil-safe: los métodos de *Auth toleran receptor nil).
func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request)   { s.auth.handleLogin(w, r) }
func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request)  { s.auth.handleLogout(w, r) }
func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) { s.auth.handleSession(w, r) }

func (s *Server) routes() {
	sub, err := fs.Sub(webFS, "web")
	if err != nil {
		log.Fatalf("embed web: %v", err)
	}
	var root http.FileSystem = http.FS(sub)
	// OJO_WEB_DIR=path sirve el frontend desde disco (iteración sin rebuild).
	if dir := os.Getenv("OJO_WEB_DIR"); dir != "" {
		root = http.Dir(dir)
		log.Printf("[web] sirviendo frontend desde disco: %s", dir)
	}
	// no-cache en TODO lo estático: sin él el navegador aplica caché
	// heurística y sirve style.css/js viejos tras cada deploy (los
	// assets embebidos no llevan hash en la URL). El FS embebido no
	// tiene Last-Modified → ETag = mtime del binario: mismo binario,
	// 304 barato; binario nuevo, todo fresco.
	etag := `"dev"`
	if exe, err := os.Executable(); err == nil {
		if st, err := os.Stat(exe); err == nil {
			etag = fmt.Sprintf(`"b%x"`, st.ModTime().UnixNano())
		}
	}
	s.mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", etag)
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		http.FileServer(root).ServeHTTP(w, r)
	}))
	s.mux.HandleFunc("GET /api/config", s.handleConfig)
	s.mux.HandleFunc("GET /api/tracks", s.handleTracks)
	s.mux.HandleFunc("GET /api/tracks/{id}/history", s.handleHistory)
	s.mux.HandleFunc("GET /api/aircraft/{icao}/route", s.handleRoute)
	s.mux.HandleFunc("GET /api/trails", s.handleTrails)
	s.mux.HandleFunc("GET /api/cameras", s.handleCameras)
	s.mux.HandleFunc("GET /api/osint/cameras", s.handleOSINTCameras)
	s.mux.HandleFunc("GET /api/photo", s.handlePhoto)
	s.mux.HandleFunc("GET /api/airports", s.handleAirports)
	s.mux.HandleFunc("GET /api/vessel/{id}", s.handleVesselAPI)
	s.mux.HandleFunc("GET /api/vessel/{id}/{sub}", s.handleVesselAPI)
	s.mux.HandleFunc("GET /api/ninjas/{what}", s.handleNinjas)
	s.mux.HandleFunc("GET /api/ninjas/logo", s.handleLogo)
	s.mux.HandleFunc("GET /api/status", s.handleStatus)
	s.mux.HandleFunc("GET /api/replay", s.auth.requireAuth(s.handleReplay))
	s.mux.HandleFunc("GET /api/analytics", s.auth.requireAuth(s.handleAnalytics))
	s.mux.HandleFunc("GET /api/radar/{rest...}", s.auth.requireAuth(s.handleRadarTile))
	s.mux.HandleFunc("POST /api/login", s.handleLogin)
	s.mux.HandleFunc("POST /api/logout", s.handleLogout)
	s.mux.HandleFunc("GET /api/session", s.handleSession)
	s.mux.HandleFunc("/ws", s.handleWS)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	cfg := s.cfg
	// Expuesto por port-forward: los tokens son crédito real (Mapbox/Cesium
	// billing) — solo los recibe un cliente en loopback. Público usa los
	// basemaps/ion gratuitos de respaldo.
	if !isLoopback(r) {
		cfg.MapboxToken = ""
		cfg.CesiumIonToken = ""
	}
	writeJSON(w, 200, cfg)
}

// isLoopback: true si el peer es localhost (127.x, ::1) — detecta port-forward
// de router (que conserva la IP pública del visitante como peer).
func isLoopback(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s *Server) handleTracks(w http.ResponseWriter, r *http.Request) {
	// cache 3s: serializar ~30k features por request es el costo #1 del API.
	// Solo sin query — max_age_s cambia el resultado.
	if r.URL.RawQuery == "" {
		s.tracksMu.Lock()
		if s.tracksCache != nil && time.Since(s.tracksAt) < 3*time.Second {
			out := s.tracksCache
			s.tracksMu.Unlock()
			writeJSON(w, 200, out)
			return
		}
		s.tracksMu.Unlock()
	}
	ctx := r.Context()
	tracks, err := s.st.Tracks(ctx)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	maxAge := int64(0) // segundos; 0 = sin filtro
	if v := r.URL.Query().Get("max_age_s"); v != "" {
		maxAge, _ = strconv.ParseInt(v, 10, 64)
	}
	cutoff := time.Now().Add(-time.Duration(maxAge) * time.Second)
	feats := make([]map[string]any, 0, len(tracks))
	for _, t := range tracks {
		if maxAge > 0 && t.UpdatedAt.Before(cutoff) {
			continue
		}
		feats = append(feats, t.GeoJSON())
	}
	fc := model.FeatureCollection(feats)
	if r.URL.RawQuery == "" {
		s.tracksMu.Lock()
		s.tracksCache = fc
		s.tracksAt = time.Now()
		s.tracksMu.Unlock()
	}
	writeJSON(w, 200, fc)
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	pts, err := s.st.History(r.Context(), id, limit)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	// filtrar saltos imposibles — un fix corrupto (AIS/ADS-B decoding) dibuja
	// una línea recta imposible. Vessel: max ~60km entre puntos (~35kn sostenido);
	// aircraft: max ~800km (trayectoria con gaps puede saltar lejos).
	maxM := 800e3
	if strings.HasPrefix(id, "ais:") {
		maxM = 60e3
	}
	coords := make([][]float64, 0, len(pts))
	var prevLat, prevLon float64
	have := false
	for _, p := range pts {
		if have && geo.HaversineM(prevLat, prevLon, p.Lat, p.Lon) > maxM {
			continue // punto corrupto — no rompe la línea de las siguientes buenas
		}
		coords = append(coords, []float64{p.Lon, p.Lat, p.AltM})
		prevLat, prevLon = p.Lat, p.Lon
		have = true
	}
	writeJSON(w, 200, map[string]any{
		"type": "Feature",
		"geometry": map[string]any{
			"type":        "LineString",
			"coordinates": coords,
		},
		"properties": map[string]any{"id": id, "points": len(coords)},
	})
}

// handleReplay — GET /api/replay?at=<ms>&span_m=<min>
// Snapshot INTERPOLADO de todos los tracks en un instante pasado.
// Requiere sesión (requireAuth). Los tracks aportan kind/meta/callsign;
// track_history aporta la posición en `at`. Un track sin puntos que
// cubran `at` (±3min) no aparece — mejor ausente que posición inventada.
func (s *Server) handleReplay(w http.ResponseWriter, r *http.Request) {
	atMs, err := strconv.ParseInt(r.URL.Query().Get("at"), 10, 64)
	if err != nil || atMs <= 0 {
		writeJSON(w, 400, map[string]string{"error": "at requerido (unix ms)"})
		return
	}
	at := time.UnixMilli(atMs)
	if at.After(time.Now().Add(2 * time.Minute)) {
		writeJSON(w, 400, map[string]string{"error": "at en el futuro"})
		return
	}
	spanM, _ := strconv.Atoi(r.URL.Query().Get("span_m"))
	if spanM <= 0 || spanM > 24*60 {
		spanM = 180 // 3h por defecto
	}
	// La ventana debe cubrir puntos ANTERIORES a `at` (bracket inferior):
	// [at-15m .. ahora], topada por el span pedido.
	window := time.Since(at) + 15*time.Minute
	if max := time.Duration(spanM) * time.Minute; window > max {
		window = max
	}
	ctx := r.Context()
	trails, err := s.st.Trails(ctx, window, 0)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	tracks, err := s.st.Tracks(ctx)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	feats := make([]map[string]any, 0, len(tracks))
	for _, t := range tracks {
		pts := trails[t.ID]
		if len(pts) == 0 {
			continue
		}
		pos, ok := interpAt(pts, at, 3*time.Minute)
		if !ok {
			continue
		}
		tt := *t
		tt.Lat, tt.Lon = pos.Lat, pos.Lon
		tt.AltM, tt.Heading, tt.SpeedMS = pos.AltM, pos.Heading, pos.SpeedMS
		tt.UpdatedAt = at
		feats = append(feats, tt.GeoJSON())
	}
	writeJSON(w, 200, model.FeatureCollection(feats))
}

// handleAnalytics — /api/analytics?h=24 (requireAuth).
// Serie temporal: ActivitySource agrega track_history (hora×fuente);
// el desglose vivo (kind/país/militar) sale de Tracks() — siempre honesto.
func (s *Server) handleAnalytics(w http.ResponseWriter, r *http.Request) {
	h, _ := strconv.Atoi(r.URL.Query().Get("h"))
	if h <= 0 || h > 168 {
		h = 24
	}
	ctx := r.Context()
	var act []store.ActivityRow
	if as, ok := s.st.(store.ActivitySource); ok {
		rows, err := as.Activity(ctx, time.Now().Add(-time.Duration(h)*time.Hour))
		if err != nil {
			log.Printf("[analytics] activity: %v", err)
		} else {
			act = rows
		}
	}
	tracks, err := s.st.Tracks(ctx)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	byKind := map[string]int{}
	countries := map[string]int{}
	military, naval := 0, 0
	for _, t := range tracks {
		byKind[string(t.Kind)]++
		if c, _ := t.Meta["country"].(string); c != "" {
			countries[c]++
		}
		if m, _ := t.Meta["military"].(bool); m {
			military++
		}
		if st, _ := t.Meta["shipType"].(float64); st == 35 || st == 55 {
			naval++
		}
	}
	cams, _ := s.st.Cameras(ctx)
	writeJSON(w, 200, map[string]any{
		"hours":    h,
		"at":       time.Now().UTC(),
		"activity": act,
		"live": map[string]any{
			"total":     len(tracks),
			"by_kind":   byKind,
			"countries": countries,
			"military":  military,
			"naval":     naval,
		},
		"cameras": len(cams),
	})
}

// handleRadarTile — GET /api/radar/{rest...} (requireAuth): proxy a
// tilecache.rainviewer.com. El CDN no envía CORS → MapLibre (fetch) no puede
// cargar tiles directos; del mismo origen no hace falta CORS. Solo permite
// rutas v<N>/radar/… — no es un proxy abierto.
var radarHTTP = &http.Client{Timeout: 10 * time.Second}

// caché de tiles: son inmutables → upstream solo se toca una vez por tile.
// Sin esto el burst de ~50 tiles por frame dispara el rate-limit del CDN.
var radarCache = struct {
	sync.Mutex
	m map[string][]byte
}{m: map[string][]byte{}}

func (s *Server) handleRadarTile(w http.ResponseWriter, r *http.Request) {
	rest := r.PathValue("rest")
	if len(rest) > 120 || strings.Contains(rest, "..") ||
		!strings.HasPrefix(rest, "v") || !strings.Contains(rest, "/radar/") {
		http.Error(w, "bad path", http.StatusBadRequest)
		return
	}
	radarCache.Lock()
	body, ok := radarCache.m[rest]
	radarCache.Unlock()
	if !ok {
		resp, err := radarHTTP.Get("https://tilecache.rainviewer.com/" + rest)
		if err == nil && resp.StatusCode == 429 {
			resp.Body.Close()
			time.Sleep(400 * time.Millisecond) // rate-limit: un retry medido
			resp, err = radarHTTP.Get("https://tilecache.rainviewer.com/" + rest)
		}
		if err != nil {
			http.Error(w, "upstream", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			http.Error(w, "upstream "+resp.Status, resp.StatusCode)
			return
		}
		body, err = io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if err != nil {
			http.Error(w, "upstream", http.StatusBadGateway)
			return
		}
		radarCache.Lock()
		if len(radarCache.m) > 600 { // ~15MB tope; FIFO tosco pero suficiente
			for k := range radarCache.m {
				delete(radarCache.m, k)
				break
			}
		}
		radarCache.m[rest] = body
		radarCache.Unlock()
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=1800")
	w.Write(body)
}

// interpAt interpola la posición en `at` sobre puntos cronológicos.
// Dentro del rango: lerp entre puntos bracket (gap >15min → punto previo,
// interpolar a través de un hueco de feed sería inventar trayectoria).
// Fuera del rango: endpoint más cercano si queda a ≤grace.
func interpAt(pts []model.TrackPoint, at time.Time, grace time.Duration) (model.TrackPoint, bool) {
	i := sort.Search(len(pts), func(i int) bool { return !pts[i].TS.Before(at) })
	switch {
	case i == 0:
		if pts[0].TS.Sub(at) <= grace {
			return pts[0], true
		}
		return model.TrackPoint{}, false
	case i == len(pts):
		last := pts[len(pts)-1]
		if at.Sub(last.TS) <= grace {
			return last, true
		}
		return model.TrackPoint{}, false
	}
	a, b := pts[i-1], pts[i]
	span := b.TS.Sub(a.TS)
	if span <= 0 || span > 15*time.Minute {
		return a, true
	}
	f := float64(at.Sub(a.TS)) / float64(span)
	return model.TrackPoint{
		TS:      at,
		Lat:     a.Lat + (b.Lat-a.Lat)*f,
		Lon:     a.Lon + (b.Lon-a.Lon)*f,
		AltM:    a.AltM + (b.AltM-a.AltM)*f,
		Heading: a.Heading + (b.Heading-a.Heading)*f,
		SpeedMS: a.SpeedMS + (b.SpeedMS-a.SpeedMS)*f,
	}, true
}

// handleRoute resuelve origen→destino de un vuelo por ICAO24 vía OpenSky.
func (s *Server) handleRoute(w http.ResponseWriter, r *http.Request) {
	if s.routeLookup == nil {
		writeJSON(w, 404, map[string]string{"error": "lookup no disponible"})
		return
	}
	icao := strings.TrimPrefix(r.PathValue("icao"), "icao:")
	out, found, err := s.routeLookup.Route(r.Context(), icao)
	if err != nil || !found {
		// 204: upstream OpenSky rate-limita/falla seguido; un 502/404 pinta
		// error rojo en la consola del navegador aunque el frontend lo ignora.
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, 200, out)
}

// trailJumpMax: salto máximo legítimo entre puntos consecutivos de rastro.
// Superado = fix corrupto (decoding ADS-B/AIS), no un vuelo real —
// evita las líneas horizontales intercontinentales.
func trailJumpMax(id string) float64 {
	switch {
	case strings.HasPrefix(id, "ais:"):
		return 60e3 // ~35kn sostenido entre puntos
	case strings.HasPrefix(id, "sat:"):
		return 900e3 // LEO a 7.5km/s con puntos espaciados
	default:
		return 300e3 // aeronave: cubre gaps de cobertura ~20min a 900km/h
	}
}

// handleTrails devuelve los rastros recientes de todos los tracks como
// FeatureCollection de LineStrings — el seed de rutas del mapa.
func (s *Server) handleTrails(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	maxAgeM, _ := strconv.Atoi(q.Get("max_age_m"))
	if maxAgeM <= 0 {
		maxAgeM = 60
	}
	perTrack, _ := strconv.Atoi(q.Get("per_track"))
	if perTrack <= 0 {
		perTrack = 80
	}
	trails, err := s.st.Trails(r.Context(), time.Duration(maxAgeM)*time.Minute, perTrack)
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	// kinds=aircraft,vessel,satellite → filtra por prefijo de ID. Evita
	// serializar rastros que el frontend no dibuja (respuesta más chica).
	kindPrefix := map[string][]string{
		"aircraft":  {"icao:", "mil:"},
		"vessel":    {"ais:"},
		"satellite": {"sat:"},
	}
	want := map[string][]string{}
	if kv := q.Get("kinds"); kv != "" {
		for _, k := range strings.Split(kv, ",") {
			if pfx, ok := kindPrefix[strings.TrimSpace(k)]; ok {
				want[k] = pfx
			}
		}
	}
	feats := make([]map[string]any, 0, len(trails))
	for id, pts := range trails {
		if len(want) > 0 {
			ok := false
			for _, pfxs := range want {
				for _, pfx := range pfxs {
					if strings.HasPrefix(id, pfx) {
						ok = true
						break
					}
				}
			}
			if !ok {
				continue
			}
		}
		// MultiLineString: parte el rastro en cada salto >maxM — un fix
		// corrupto o gap de cobertura corta el segmento en vez de dibujar
		// una línea recta falsa entre continentes.
		maxM := trailJumpMax(id)
		segs := [][][]float64{{}}
		var prevLat, prevLon float64
		have := false
		for _, p := range pts {
			if have && geo.HaversineM(prevLat, prevLon, p.Lat, p.Lon) > maxM {
				segs = append(segs, [][]float64{}) // nuevo segmento — el gap no se une
			}
			segs[len(segs)-1] = append(segs[len(segs)-1], []float64{p.Lon, p.Lat, p.AltM})
			prevLat, prevLon = p.Lat, p.Lon
			have = true
		}
		feats = append(feats, map[string]any{
			"type": "Feature",
			"geometry": map[string]any{
				"type": "MultiLineString", "coordinates": segs},
			"properties": map[string]any{"id": id, "points": len(pts)},
		})
	}
	writeJSON(w, 200, model.FeatureCollection(feats))
}

func (s *Server) handleCameras(w http.ResponseWriter, r *http.Request) {
	cams, err := s.st.Cameras(r.Context())
	if err != nil {
		writeJSON(w, 500, map[string]string{"error": err.Error()})
		return
	}
	feats := make([]map[string]any, 0, len(cams))
	for _, c := range cams {
		feats = append(feats, c.GeoJSON())
	}
	writeJSON(w, 200, model.FeatureCollection(feats))
}

func (s *Server) handleOSINTCameras(w http.ResponseWriter, r *http.Request) {
	// Cada llamada dispara consultas Shodan/Censys (créditos de pago):
	// solo desde loopback — público no puede quemar la cuota del operador.
	if !isLoopback(r) {
		writeJSON(w, 403, map[string]string{"error": "OSINT solo disponible localmente"})
		return
	}
	q := r.URL.Query()
	lat, err1 := strconv.ParseFloat(q.Get("lat"), 64)
	lon, err2 := strconv.ParseFloat(q.Get("lon"), 64)
	radiusKm, _ := strconv.ParseFloat(q.Get("radius_km"), 64)
	if err1 != nil || err2 != nil {
		writeJSON(w, 400, map[string]string{"error": "parámetros lat y lon requeridos"})
		return
	}
	if len(s.searchers) == 0 {
		writeJSON(w, 503, map[string]string{"error": "sin buscadores OSINT configurados (SHODAN_API_KEY / CENSYS_*)"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	var all []*model.Camera
	var errs []string
	for _, sch := range s.searchers {
		cams, err := sch.CamerasNear(ctx, lat, lon, radiusKm)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		all = append(all, cams...)
	}
	feats := make([]map[string]any, 0, len(all))
	for _, c := range all {
		feats = append(feats, c.GeoJSON())
	}
	resp := model.FeatureCollection(feats)
	if len(errs) > 0 {
		resp["errors"] = errs
	}
	writeJSON(w, 200, resp)
}

func (s *Server) handleStatus(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{
		"store":       s.st.Name(),
		"subscribers": s.h.Subscribers(),
		"searchers":   len(s.searchers),
		"time":        time.Now().UTC(),
	}
	// heartbeat por fuente (pipeline) + conteos por kind del store —
	// honesto: fresh_s = segundos desde la última entrega del conector.
	if s.feedAges != nil {
		feeds := map[string]map[string]any{}
		for src, age := range s.feedAges() {
			feeds[src] = map[string]any{"fresh_s": age}
		}
		if tracks, err := s.st.Tracks(r.Context()); err == nil {
			for _, t := range tracks {
				f := feeds[t.Source]
				if f == nil {
					f = map[string]any{"fresh_s": int64(-1), "count": 0}
					feeds[t.Source] = f
				}
				if f["count"] == nil {
					f["count"] = 0
				}
				f["count"] = f["count"].(int) + 1
			}
		}
		out["feeds"] = feeds
	}
	writeJSON(w, 200, out)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	// Snapshot inicial con estado actual.
	if tracks, err := s.st.Tracks(r.Context()); err == nil {
		feats := make([]map[string]any, 0, len(tracks))
		for _, t := range tracks {
			feats = append(feats, t.GeoJSON())
		}
		_ = conn.WriteJSON(model.Event{
			Type: "snapshot",
			Data: map[string]any{"tracks": model.FeatureCollection(feats)},
		})
	}
	if cams, err := s.st.Cameras(r.Context()); err == nil {
		feats := make([]map[string]any, 0, len(cams))
		for _, c := range cams {
			feats = append(feats, c.GeoJSON())
		}
		_ = conn.WriteJSON(model.Event{
			Type: "cameras",
			Data: model.FeatureCollection(feats),
		})
	}

	ch, unsub := s.h.Subscribe()
	defer unsub()

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-done:
			return
		case ev, ok := <-ch:
			if !ok {
				return
			}
			conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := conn.WriteJSON(ev); err != nil {
				return
			}
		}
	}
}
