package server

// Proxy a vesselapi.com — perfil de registro del barco por MMSI/IMO.
// Una sola key (VESSELAPI_KEY, Bearer) habilita:
//   GET /api/vessel/{id}         → perfil: tonelaje, año, puerto base, TEU…
//   GET /api/vessel/{id}/events  → últimos eventos de puerto (arrival/departure)
// Datos de registro → cache 24h (miss 10min). Sin key: 204 siempre.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const vesselapiBase = "https://api.vesselapi.com/v1/"

var vaHTTP = &http.Client{Timeout: 8 * time.Second}

var vaCache = struct {
	sync.Mutex
	m map[string]vaEnt
}{m: map[string]vaEnt{}}

type vaEnt struct {
	data any
	at   time.Time
}

func cachedVA(key string) (any, bool) {
	vaCache.Lock()
	defer vaCache.Unlock()
	e, ok := vaCache.m[key]
	if !ok {
		return nil, false
	}
	ttl := 24 * time.Hour
	if e.data == nil {
		ttl = 10 * time.Minute
	}
	if time.Since(e.at) > ttl {
		return nil, false
	}
	return e.data, true
}

func putVA(key string, data any) {
	vaCache.Lock()
	defer vaCache.Unlock()
	if len(vaCache.m) > 2000 {
		vaCache.m = map[string]vaEnt{}
	}
	vaCache.m[key] = vaEnt{data: data, at: time.Now()}
}

func vaGet(ctx context.Context, key, path string, params url.Values) (any, error) {
	u := vesselapiBase + path
	if len(params) > 0 {
		u += "?" + params.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := vaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errStatus(resp.StatusCode)
	}
	var v any
	if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

// GET /api/vessel/{id}[/{sub}] — id es MMSI (por defecto) o IMO con ?type=imo.
// sub: "" perfil | "events" últimos eventos de puerto.
func (s *Server) handleVesselAPI(w http.ResponseWriter, r *http.Request) {
	if s.cfg.VesselAPIKey == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if len(id) < 5 || len(id) > 15 || strings.ContainsAny(id, " /\\?#") {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	sub := r.PathValue("sub")
	var path, cacheKey string
	params := url.Values{}
	switch sub {
	case "":
		path = "vessel/" + url.PathEscape(id)
		cacheKey = "vp:" + id + ":" + r.URL.Query().Get("type")
		if r.URL.Query().Get("type") == "imo" {
			params.Set("filter.idType", "imo")
		} else {
			// idType es OBLIGATORIO en la API — sin él errora siempre (bug:
			// antes solo se mandaba para imo → MMSI devolvía 204)
			params.Set("filter.idType", "mmsi")
		}
	case "events":
		path = "portevents/vessel/" + url.PathEscape(id) + "/last"
		cacheKey = "ve:" + id + ":" + r.URL.Query().Get("type")
		if r.URL.Query().Get("type") == "imo" {
			params.Set("filter.idType", "imo")
		} else {
			params.Set("filter.idType", "mmsi")
		}
	default:
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if v, ok := cachedVA(cacheKey); ok {
		if v == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, 200, v)
		return
	}
	v, err := vaGet(r.Context(), s.cfg.VesselAPIKey, path, params)
	if err != nil {
		putVA(cacheKey, nil)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	putVA(cacheKey, v)
	writeJSON(w, 200, v)
}
