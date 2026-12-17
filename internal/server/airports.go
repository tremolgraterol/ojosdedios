package server

// Capa de aeropuertos — dataset OpenFlights embebido (airports.dat,
// ~7700 filas; solo type=airport con IATA → ~3400 reales).
// GET /api/airports → FeatureCollection de puntos.

import (
	_ "embed"
	"encoding/csv"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

//go:embed airports.dat
var airportsCSV []byte

var airportsOnce struct {
	sync.Once
	fc map[string]any
}

func airportCollection() map[string]any {
	airportsOnce.Do(func() {
		rd := csv.NewReader(strings.NewReader(string(airportsCSV)))
		rd.LazyQuotes = true
		recs, err := rd.ReadAll()
		if err != nil {
			log.Printf("[airports] parse: %v", err)
			airportsOnce.fc = map[string]any{"type": "FeatureCollection", "features": []any{}}
			return
		}
		feats := make([]map[string]any, 0, 3400)
		for _, r := range recs {
			// id,name,city,country,iata,icao,lat,lon,alt_ft,tz,dst,tzdb,type,src
			if len(r) < 14 || r[12] != "airport" || r[4] == "" || r[4] == `\N` {
				continue
			}
			lat, e1 := strconv.ParseFloat(r[6], 64)
			lon, e2 := strconv.ParseFloat(r[7], 64)
			if e1 != nil || e2 != nil {
				continue
			}
			feats = append(feats, map[string]any{
				"type": "Feature",
				"geometry": map[string]any{
					"type": "Point", "coordinates": []float64{lon, lat},
				},
				"properties": map[string]any{
					"id": "ap:" + r[4], "name": r[1], "city": r[2],
					"country": r[3], "iata": r[4], "icao": r[5],
					"kind": "airport",
				},
			})
		}
		airportsOnce.fc = map[string]any{"type": "FeatureCollection", "features": feats}
		log.Printf("[airports] %d aeropuertos con IATA", len(feats))
	})
	return airportsOnce.fc
}

// GET /api/airports → FeatureCollection (estático — cacheable).
func (s *Server) handleAirports(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=86400")
	writeJSON(w, 200, airportCollection())
}
