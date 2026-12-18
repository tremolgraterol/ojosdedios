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

## Estaciones remotas (Raspberry Pi vía ZeroTier)

El servidor ya está en las redes ZT del operador (ver `zerotier-cli listnetworks`):
`RedPersonal` f7b1058898a63790 (10.243.4.15/16) · `redPersonal` f7b1058898a63790
(10.121.16.100/24) · `colourful-shark` f7b1058898ac3287 (10.121.15.4/24).

Acceso: `ssh -i /root/.ssh/rpi_access <usuario>@<ip-zt>` (pubkey instalada en
cada Pi — está en `/root/.ssh/rpi_access.pub`).

### Pi FR24 — 10.121.16.40 (Raspbian armv7)

- Usuarios: `home` (operador) y `fr24` (servicio). `fr24` no tiene sudo ni
  lectura de `/home/home`.
- Corre `fr24feed.service` + `dump1090-mutability` → JSON en
  `/run/dump1090-mutability/` (aircraft.json, stats.json, history_*.json).
- Stats útiles sin sudo: `stats.json.local` (accepted/bad/signal/noise/peak),
  `decoder.txt` en /dev/shm, journal vía usuario fr24 (grupo systemd-journal).
- Config: `/etc/fr24feed.ini` — receiver="dvbt", host=192.168.110.120 (su
  propia eth0, auto-referencia inofensiva).
- Diagnóstico 2026-12-18: receptor casi sordo (16 msgs/15min, 4.5M bad) +
  `get_throttled=0x50005` undervoltage ACTIVO. Causa: PSU insuficiente
  (brownouts corrompen muestras) + posible antena/ganancia. Pendiente físico.

### Pi MarineT — 10.121.16.190 (Raspbian aarch64, Debian 13)

- Usuarios: `pi` (operador) y `ais` (corre aisdispatcher como servicio de
  usuario `aisdispatcher@rPiAIS001`).
- Cadena AIS: ShipXplorer (RTL2832U/R820T) → `rtl_ais -n -h 127.0.0.1 -P 10110`
  (UDP) → `aisdispatcher -m udp-server` escuchando UDP:10110 → AIShub
  (195.201.71.220:7132, 5.9.207.224:14847). Web `aiscontrol` en :8080/:8081.
- Config dispatcher: `/home/ais/etc/aisdispatcher/aisdispatcher_rPiAIS001.opts`
  (estación `rPiAIS001`). Código rtl_ais compilado en `/home/pi/rtl-ais/`.
- Diagnóstico 2026-12-18: pipeline 100% sano pero **0 sentencias AIS en 38h** —
  la estación está TIERRA ADENTRO, sin línea de vista al mar → no hay tráfico
  AIS que decodificar (física, no falla). También `0x50005` undervoltage.
- PENDIENTE: el operador la reubicará cerca de la costa o la reconvertirá a
  feeder ADS-B 1090MHz (readsb) para alimentar este sistema vía ZT — avisará
  cuando esté en el lugar correcto. Alternativa válida si no hay costa a la
  vista.

### Notas hardware compartidas

- Ambas Pis reportan undervoltage — PSUs insuficientes; verificar
  `vcgencmd get_throttled` = `0x0` tras cambiar fuente (5V/2.5A+ reales).
- El "disconnect" de dmesg ~6s tras attach del RTL2832U es el driver DVB
  cediendo a librtlsdr — comportamiento normal, NO un unplug físico.
- ZT: nuevas Pis se unen con `zerotier-cli join f7b1058898a63790` (o la red
  correspondiente) + autorizar en my.zerotier.com (redes privadas) → IP en ~1min.

## Notas

- adsb.lol rate-limita agresivo (~1 req/3s útil); opendata.adsb.fi es estable.
- api.adsb.one está tras Cloudflare anti-bot → 403 desde datacenters.
- webcams.nyctmc.org: sin key pero geo-bloqueado a IPs de EE.UU.
- AISStream prohíbe conexión desde navegador → el conector Go actúa de proxy.
