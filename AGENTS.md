# Ojo de Dios — plataforma de telemetría OSINT/C4I

Plataforma en Go de agregación en tiempo real: aeronaves (ADS-B), marítimo (AIS),
cámaras públicas y OSINT (Shodan/Censys), con geo-fencing track↔cámara y
frontend 2D (MapLibre) + 3D (Cesium) servido por el mismo binario.

## Build / Run

```powershell
go build -o ojo.exe ./cmd/ojo
.\ojo.exe          # lee .env automáticamente
# UI: http://localhost:8080
```

Windows: matar el proceso `ojo.exe` antes de rebuild (`Get-Process ojo | Stop-Process -Force`),
el exe queda bloqueado si sigue corriendo.

## Estructura

- `cmd/ojo/main.go` — wiring: store, hub, pipeline, conectores, HTTP
- `internal/model` — Track/Camera/Event + GeoJSON
- `internal/ingest/{adsb,ais,opensky,cctv,osint}` — conectores (interfaz `Connector`/`Sink`)
- `internal/pipeline` — orquesta: store + history + geofence + hub
- `internal/geofence` — índice de rejilla de cámaras, eventos enter/leave
- `internal/store` — `Store` interface; `memory` y `postgis` (schema embebido)
- `internal/server` — REST + WS + web embebido (`//go:embed web`)
- `internal/server/web` — frontend estático vanilla JS (sin build)
- `internal/server/web/js` — módulos ES nativos: `state` (estado+enrich),
  `motion` (interpolación RENDER_DELAY + arco de giro, port de GEV),
  `icons` (sprites canvas + atlas deck.gl + clasificación ICAO),
  `popup`, `map2d` (MapLibre + deck.gl interleaved), `view3d` (Cesium
  primitives + trails geodésicos + arcos de ataque + governor),
  `net` (WS + fetch), `ui`, `main` (orquestador)

## Config (.env)

Todo por variables de entorno; conectores sin key arrancan deshabilitados.
ADSB funciona sin keys (mirrors adsb.lol / opendata.adsb.fi con rotación;
los paths aceptan placeholders `{lat} {lon} {r}`).

## Endpoints

`GET /api/tracks` GeoJSON · `/api/cameras` · `/api/tracks/{id}/history` ·
`/api/osint/cameras?lat&lon&radius_km` · `/api/config` · `/api/status` · `WS /ws`

Auth premium (`OJO_USERS`): `POST /api/login` · `POST /api/logout` ·
`GET /api/session` — cookie HMAC `ojo_sess` (12h). Endpoints gated usan
`auth.requireAuth`: `GET /api/replay?at=<ms>&span_m=<min>` interpola
posiciones históricas de todos los tracks · `GET /api/analytics?h=<horas≤168>`
(actividad hora×fuente vía `store.ActivitySource` + desglose vivo kind/país/
militar). Público = visor; autenticado = filtros avanzados + histórico +
METEO + analítica.

Frontend = consola docked (topbar/dock-l/stage/dock-r/statusbar — nada
flota): secciones `.rsec` colapsables (CAPAS+LEYENDA izq, SELECCIÓN+ALERTAS
der), ficha de selección docked en `#selbox` (`selectInDock` en popup.js),
búsqueda tipada con resultados `.fhit` (propFilter.q sobre `p._search`),
statusbar (WS/feeds/coords/reloj UTC), vista ANALÍTICA con ECharts
(`js/analytics.js`). Iconos: Lucide vendored (`/vendor/lucide.min.js`,
`createIcons()` tras inyectar HTML); gráficos: ECharts vendored.

Frontend premium (gated a sesión): grupo FILTROS (propFilter: military/naval/
país/fuente + preset DEFENSA-NAVAL), barra de replay temporal (`js/replay.js`),
capa METEO (`js/meteo.js` — campos bilineales sobre Open-Meteo forecast+marine
sin key: grilla mundial 32×16 fija + local 12×9 del viewport → canvas con blur
gaussiano → deck.BitmapLayer; click = muestra interpolada).

Eventos WS: `snapshot`, `track`, `track-remove`, `cameras`, `geofence`.

## Notas

- adsb.lol rate-limita agresivo (~1 req/3s útil); opendata.adsb.fi es estable.
- api.adsb.one está tras Cloudflare anti-bot → 403 desde datacenters.
- webcams.nyctmc.org: sin key pero geo-bloqueado a IPs de EE.UU.
- AISStream prohíbe conexión desde navegador → el conector Go actúa de proxy.
