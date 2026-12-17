package server

// Fotos de aeronaves/barcos para las fichas del mapa.
//
// Fuentes gratuitas sin API key:
//  - aeronaves: api.planespotters.net (requiere User-Agent con contacto —
//    los navegadores no pueden fijarlo, así que resolvemos aquí y hacemos
//    302 al CDN t.plnspttrs.net, que sí permite hotlink)
//  - barcos: Wikimedia Commons (solo los que tienen artículo propio;
//    el grueso de la flota mercante no tiene foto pública indexada)
//
// Cache en memoria (hit 6h / miss 30min): planespotters pide no abusar.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const photoUA = "OjoDeDios/1.0 (+https://localhost/ojo-de-dios; educational)"

var photoHTTP = &http.Client{Timeout: 6 * time.Second}

var photoCache = struct {
	sync.Mutex
	m map[string]photoEnt
}{m: map[string]photoEnt{}}

type photoEnt struct {
	url    string
	credit string
	at     time.Time
}

func cachedPhoto(key string) (string, string, bool) {
	photoCache.Lock()
	defer photoCache.Unlock()
	e, ok := photoCache.m[key]
	if !ok {
		return "", "", false
	}
	ttl := 6 * time.Hour
	if e.url == "" {
		ttl = 30 * time.Minute
	}
	if time.Since(e.at) > ttl {
		return "", "", false
	}
	return e.url, e.credit, true
}

func putPhoto(key, u, credit string) {
	photoCache.Lock()
	defer photoCache.Unlock()
	if len(photoCache.m) > 4000 {
		photoCache.m = map[string]photoEnt{} // flush simple — no LRU
	}
	photoCache.m[key] = photoEnt{url: u, credit: credit, at: time.Now()}
}

// GET /api/photo?icao=hex[&reg=X&type=B738] | ?vessel=SHIPNAME
// → JSON {url, credit} o 204. La cadena de fallback:
//
//	hex → reg → foto genérica del MODELO (Wikimedia, via specs ninjas).
func (s *Server) handlePhoto(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var key, u, credit string
	ctx := r.Context()
	switch {
	case q.Get("icao") != "":
		icao := strings.ToLower(strings.TrimSpace(q.Get("icao")))
		key = "ps:" + icao + ":" + q.Get("reg") + ":" + q.Get("type")
		v, cr, ok := cachedPhoto(key)
		if ok {
			u, credit = v, cr
			break
		}
		u = planespottersPhoto(ctx, "hex/"+url.PathEscape(icao))
		if u == "" && q.Get("reg") != "" {
			u = planespottersPhoto(ctx, "reg/"+url.PathEscape(strings.ToUpper(q.Get("reg"))))
		}
		credit = "planespotters.net"
		if u == "" {
			// sin foto del tail → foto genérica del modelo (commons)
			if m := s.aircraftModelName(ctx, q.Get("type")); m != "" {
				if u = commonsPhoto(ctx, m); u != "" {
					credit = "wikimedia · modelo"
				}
			}
		}
		putPhoto(key, u, credit)
	case q.Get("mmsi") != "" || q.Get("imo") != "":
		// Identidad verificada: Wikidata mantiene MMSI (P587) e IMO (P458)
		// como propiedades — el match es por identificador, no por nombre.
		mmsi := strings.TrimSpace(q.Get("mmsi"))
		imo := strings.TrimSpace(q.Get("imo"))
		key = "wd:" + mmsi + ":" + imo
		if v, cr, ok := cachedPhoto(key); ok {
			u, credit = v, cr
		} else {
			u = wikidataPhoto(ctx, "P587", mmsi)
			if u == "" && imo != "" {
				u = wikidataPhoto(ctx, "P458", imo)
			}
			credit = "wikimedia"
			putPhoto(key, u, credit)
		}
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if u == "" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, 200, map[string]string{"url": u, "credit": credit})
}

// aircraftModelName resuelve "B738" → "Boeing 737-800" via api-ninjas.
func (s *Server) aircraftModelName(ctx context.Context, icaoType string) string {
	if s.cfg.NinjasKey == "" || icaoType == "" {
		return ""
	}
	params := url.Values{"icao": {strings.ToUpper(icaoType)}}
	v, err := ninjasGet(ctx, s.cfg.NinjasKey, "aircraft", params)
	if err != nil {
		return ""
	}
	arr, ok := v.([]any)
	if !ok || len(arr) == 0 {
		return ""
	}
	m, _ := arr[0].(map[string]any)
	man, _ := m["manufacturer"].(string)
	mod, _ := m["model"].(string)
	return strings.TrimSpace(man + " " + mod)
}

func fetchJSON(ctx context.Context, u string, v any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", photoUA)
	resp, err := photoHTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return errStatus(resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}

type errStatus int

func (e errStatus) Error() string { return "upstream " + http.StatusText(int(e)) }

func planespottersPhoto(ctx context.Context, path string) string {
	var out struct {
		Photos []struct {
			ThumbnailLarge struct {
				Src string `json:"src"`
			} `json:"thumbnail_large"`
			Thumbnail struct {
				Src string `json:"src"`
			} `json:"thumbnail"`
		} `json:"photos"`
	}
	if fetchJSON(ctx, "https://api.planespotters.net/pub/photos/"+path, &out) != nil ||
		len(out.Photos) == 0 {
		return ""
	}
	if u := out.Photos[0].ThumbnailLarge.Src; u != "" {
		return u
	}
	return out.Photos[0].Thumbnail.Src
}

// wikidataPhoto resuelve foto de barco por identificador verificado:
// MMSI → haswbstatement:P587 (o IMO → P458) → entidad → P18 → FilePath.
// A diferencia de buscar por nombre, el resultado ES el barco exacto.
func wikidataPhoto(ctx context.Context, prop, value string) string {
	if value == "" {
		return ""
	}
	var srch struct {
		Query struct {
			Search []struct {
				Title string `json:"title"`
			} `json:"search"`
		} `json:"query"`
	}
	u := "https://www.wikidata.org/w/api.php?action=query&list=search&srlimit=1" +
		"&format=json&srsearch=" + url.QueryEscape("haswbstatement:"+prop+"="+value)
	if fetchJSON(ctx, u, &srch) != nil || len(srch.Query.Search) == 0 {
		return ""
	}
	var claims struct {
		Claims map[string][]struct {
			Mainsnak struct {
				Datavalue struct {
					Value string `json:"value"`
				} `json:"datavalue"`
			} `json:"mainsnak"`
		} `json:"claims"`
	}
	u = "https://www.wikidata.org/w/api.php?action=wbgetclaims&property=P18&format=json&entity=" +
		url.QueryEscape(srch.Query.Search[0].Title)
	if fetchJSON(ctx, u, &claims) != nil {
		return ""
	}
	for _, cl := range claims.Claims["P18"] {
		if f := cl.Mainsnak.Datavalue.Value; f != "" {
			return "https://commons.wikimedia.org/wiki/Special:FilePath/" +
				url.PathEscape(f) + "?width=640"
		}
	}
	return ""
}

// commonsPhoto busca la imagen principal del artículo del barco en
// Wikimedia Commons (File: namespace).
func commonsPhoto(ctx context.Context, name string) string {
	// 1) artículo de Wikipedia con el nombre exacto → pageimage
	var wp struct {
		Query struct {
			Pages map[string]struct {
				Thumbnail struct {
					Source string `json:"source"`
				} `json:"thumbnail"`
			} `json:"pages"`
		} `json:"query"`
	}
	u := "https://en.wikipedia.org/w/api.php?action=query&prop=pageimages" +
		"&piprop=thumbnail&pithumbsize=500&redirects=1&format=json&titles=" +
		url.QueryEscape(name)
	if fetchJSON(ctx, u, &wp) == nil {
		for _, pg := range wp.Query.Pages {
			if pg.Thumbnail.Source != "" {
				return pg.Thumbnail.Source
			}
		}
	}
	// 2) búsqueda en File: de Commons
	var cm struct {
		Query struct {
			Pages map[string]struct {
				ImageInfo []struct {
					ThumbURL string `json:"thumburl"`
					URL      string `json:"url"`
				} `json:"imageinfo"`
			} `json:"pages"`
		} `json:"query"`
	}
	u = "https://commons.wikimedia.org/w/api.php?action=query&generator=search" +
		"&gsrnamespace=6&gsrlimit=1&prop=imageinfo&iiprop=url&iiurlwidth=500" +
		"&format=json&gsrsearch=" + url.QueryEscape(name+" ship")
	if fetchJSON(ctx, u, &cm) == nil {
		for _, pg := range cm.Query.Pages {
			if len(pg.ImageInfo) > 0 {
				if pg.ImageInfo[0].ThumbURL != "" {
					return pg.ImageInfo[0].ThumbURL
				}
				return pg.ImageInfo[0].URL
			}
		}
	}
	return ""
}
