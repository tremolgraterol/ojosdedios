package geo

import "math"

const earthRadiusM = 6371000.0

// HaversineM devuelve la distancia de gran círculo en metros.
func HaversineM(lat1, lon1, lat2, lon2 float64) float64 {
	p1 := lat1 * math.Pi / 180
	p2 := lat2 * math.Pi / 180
	dphi := (lat2 - lat1) * math.Pi / 180
	dlam := (lon2 - lon1) * math.Pi / 180
	s := math.Sin(dphi/2)
	s2 := math.Sin(dlam/2)
	a := s*s + math.Cos(p1)*math.Cos(p2)*s2*s2
	return 2 * earthRadiusM * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

// DegLatSpan convierte metros a delta de grados de latitud.
func DegLatSpan(m float64) float64 {
	return m / 111320.0
}

// DegLonSpan convierte metros a delta de grados de longitud a una latitud dada.
func DegLonSpan(m, lat float64) float64 {
	c := math.Cos(lat * math.Pi / 180)
	if c < 0.01 {
		c = 0.01
	}
	return m / (111320.0 * c)
}
