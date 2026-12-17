package server

// Proxy a api-ninjas.com para enriquecer fichas del frontend.
// Una sola key (APININJAS_API_KEY) habilita:
//   GET /api/ninjas/aircraft?icao=B738  → specs del tipo de avión
//   GET /api/ninjas/airport?icao=LEMD   → nombre/ciudad del aeropuerto
//   GET /api/ninjas/whois?domain=x.com  → registrar/fechas del dominio
// Datos estáticos → cache 24h (miss 5min). Sin key: 204 siempre.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const ninjasBase = "https://api.api-ninjas.com/v1/"

var ninjasHTTP = &http.Client{Timeout: 8 * time.Second}

var ninjasCache = struct {
	sync.Mutex
	m map[string]ninjasEnt
}{m: map[string]ninjasEnt{}}

type ninjasEnt struct {
	data any
	at   time.Time
}

func cachedNinjas(key string) (any, bool) {
	ninjasCache.Lock()
	defer ninjasCache.Unlock()
	e, ok := ninjasCache.m[key]
	if !ok {
		return nil, false
	}
	ttl := 24 * time.Hour
	if e.data == nil {
		ttl = 5 * time.Minute
	}
	if time.Since(e.at) > ttl {
		return nil, false
	}
	return e.data, true
}

func putNinjas(key string, data any) {
	ninjasCache.Lock()
	defer ninjasCache.Unlock()
	if len(ninjasCache.m) > 2000 {
		ninjasCache.m = map[string]ninjasEnt{}
	}
	ninjasCache.m[key] = ninjasEnt{data: data, at: time.Now()}
}

func ninjasGet(ctx context.Context, key, path string, params url.Values) (any, error) {
	u := ninjasBase + path + "?" + params.Encode()
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Api-Key", key)
	resp, err := ninjasHTTP.Do(req)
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

// GET /api/ninjas/logo?name=Iberia → proxy de imagen (el endpoint de
// ninjas devuelve binario PNG/JPG, no JSON). Cache de bytes 24h.
var logoCache = struct {
	sync.Mutex
	m map[string]logoEnt
}{m: map[string]logoEnt{}}

type logoEnt struct {
	data []byte
	ct   string
	at   time.Time
}

func (s *Server) handleLogo(w http.ResponseWriter, r *http.Request) {
	if s.cfg.NinjasKey == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" || len(name) > 80 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	key := "logo:" + strings.ToLower(name)
	logoCache.Lock()
	if e, ok := logoCache.m[key]; ok && time.Since(e.at) < 24*time.Hour {
		logoCache.Unlock()
		if e.data == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Header().Set("Content-Type", e.ct)
		w.Write(e.data)
		return
	}
	logoCache.Unlock()
	req, err := http.NewRequestWithContext(r.Context(), "GET",
		ninjasBase+"logo?name="+url.QueryEscape(name), nil)
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	req.Header.Set("X-Api-Key", s.cfg.NinjasKey)
	resp, err := ninjasHTTP.Do(req)
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	defer resp.Body.Close()
	ct := resp.Header.Get("Content-Type")
	if resp.StatusCode != 200 || !strings.HasPrefix(ct, "image/") {
		logoCache.Lock()
		logoCache.m[key] = logoEnt{at: time.Now()}
		logoCache.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	buf := make([]byte, 0, 64<<10)
	tmp := make([]byte, 32<<10)
	for {
		n, e := resp.Body.Read(tmp)
		buf = append(buf, tmp[:n]...)
		if len(buf) > 2<<20 || e != nil {
			break
		}
	}
	logoCache.Lock()
	if len(logoCache.m) > 500 {
		logoCache.m = map[string]logoEnt{}
	}
	logoCache.m[key] = logoEnt{data: buf, ct: ct, at: time.Now()}
	logoCache.Unlock()
	w.Header().Set("Content-Type", ct)
	w.Write(buf)
}

// GET /api/ninjas/{aircraft|airport|whois}?icao=..|domain=..
func (s *Server) handleNinjas(w http.ResponseWriter, r *http.Request) {
	if s.cfg.NinjasKey == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	what := r.PathValue("what")
	q := r.URL.Query()
	var path, cacheKey string
	params := url.Values{}
	switch what {
	case "aircraft":
		icao := strings.ToUpper(strings.TrimSpace(q.Get("icao")))
		if len(icao) < 3 || len(icao) > 4 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "aircraft", "ac:"+icao
		params.Set("icao", icao)
	case "airport":
		icao := strings.ToUpper(strings.TrimSpace(q.Get("icao")))
		if len(icao) != 4 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "airports", "ap:"+icao
		params.Set("icao", icao)
	case "airline":
		icao := strings.ToUpper(strings.TrimSpace(q.Get("icao")))
		if len(icao) != 3 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "airlines", "al:"+icao
		params.Set("icao", icao)
	case "weather":
		lat, err1 := strconv.ParseFloat(q.Get("lat"), 64)
		lon, err2 := strconv.ParseFloat(q.Get("lon"), 64)
		if err1 != nil || err2 != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		// redondea a ~1km: evita infinitas variantes de cache
		key := fmt.Sprintf("%.2f,%.2f", lat, lon)
		path, cacheKey = "weather", "wx:"+key
		params.Set("lat", strconv.FormatFloat(lat, 'f', -1, 64))
		params.Set("lon", strconv.FormatFloat(lon, 'f', -1, 64))
	case "sentiment":
		txt := strings.TrimSpace(q.Get("text"))
		if txt == "" || len(txt) > 1000 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "sentiment", "sent:"+txt
		params.Set("text", txt)
	case "dns":
		dom := strings.ToLower(strings.TrimSpace(q.Get("domain")))
		if dom == "" || len(dom) > 253 || strings.ContainsAny(dom, " /@:") {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "dnslookup", "dns:"+dom
		params.Set("domain", dom)
	case "whois":
		dom := strings.ToLower(strings.TrimSpace(q.Get("domain")))
		if dom == "" || len(dom) > 253 || strings.ContainsAny(dom, " /@:") {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		path, cacheKey = "whois", "whois:"+dom
		params.Set("domain", dom)
	default:
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if v, ok := cachedNinjas(cacheKey); ok {
		if v == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		writeJSON(w, 200, v)
		return
	}
	v, err := ninjasGet(r.Context(), s.cfg.NinjasKey, path, params)
	if err != nil {
		putNinjas(cacheKey, nil)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	putNinjas(cacheKey, v)
	writeJSON(w, 200, v)
}
