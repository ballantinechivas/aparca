{
const $ = id => document.getElementById(id);
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const POR_PAGINA = 25;

/* ---------- Plazas en directo: Ayuntamiento de Alicante ---------- */
const ALICANTE = { url: 'https://movilidad.alicante.es/parkings', caja: [38.30, -0.56, 38.42, -0.40], centro: { lat: 38.3452, lon: -0.4870 } };
/* La web municipal no da coordenadas: cada parking se reconoce por su nombre y se sitúa aquí. */
const SITIOS = [
  { clave: /ALFONSO/, nombre: 'Parking Alfonso el Sabio', lat: 38.3471902, lon: -0.4874597 },
  { clave: /MONTANETA/, nombre: 'Parking Plaza de la Montañeta', lat: 38.3443871, lon: -0.4880974 },
  { clave: /CRISTOBAL/, nombre: 'Parking Plaza de San Cristóbal', lat: 38.3469228, lon: -0.4838819 },
  { clave: /SOLER/, nombre: 'Parking Catedrático Soler', lat: 38.3397628, lon: -0.495859 },
  { clave: /OSABA/, nombre: 'Parking Hermanos López de Osaba', lat: 38.3530, lon: -0.4757, nota: 'entrada por la calle Palacio Valdés' },
  { clave: /ESTACION/, nombre: 'Parking Avenida de la Estación', lat: 38.3452121, lon: -0.4928297 },
  { clave: /AMERICA/, nombre: 'Parking Plaza de América', lat: 38.3588732, lon: -0.4849266 }
];
const enAlicante = p => p.lat > ALICANTE.caja[0] && p.lon > ALICANTE.caja[1] && p.lat < ALICANTE.caja[2] && p.lon < ALICANTE.caja[3];

async function pedirPlazas() {
  const web = new DOMParser().parseFromString(await pedir(ALICANTE.url, { credentials: 'omit', cache: 'no-store' }, 12000, 'text'), 'text/html');
  const numero = (caja, clase) => { const m = caja.querySelector(clase)?.textContent.match(/\d[\d.]*/); return m ? parseInt(m[0].replace(/\./g, ''), 10) : null; };
  const salida = [];
  for (const caja of web.querySelectorAll('.accordion-item')) {
    const titulo = (caja.querySelector('.title-parking')?.textContent || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    const sitio = SITIOS.find(x => x.clave.test(titulo)), libres = numero(caja, '.free'), total = numero(caja, '.spots');
    if (sitio && libres !== null && total && libres <= total) salida.push({ ...sitio, libres, total });
  }
  if (!salida.length) throw new Error('La web de Alicante ha cambiado o no trae datos');
  return salida;
}

/* ---------- Red ---------- */
async function pedir(url, opciones = {}, ms = 25000, formato = 'json') {
  const corte = new AbortController(), reloj = setTimeout(() => corte.abort(), ms);
  try {
    const r = await fetch(url, { ...opciones, signal: corte.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r[formato]();
  } finally { clearTimeout(reloj); }
}

async function pedirOSM(lat, lon, radio) {
  const c = `(around:${radio},${lat.toFixed(6)},${lon.toFixed(6)})`;
  const q = `[out:json][timeout:20];nwr["amenity"="parking"]${c};out tags center 400;` +
            `way["highway"][~"^parking:(lane:)?(both|left|right)$"~"."]${c};out geom 500;`;
  /* Son servidores gratuitos que a veces se saturan: cada 3 s sin respuesta, o al fallar uno, se prueba el siguiente. */
  const intento = async url => {
    const r = await pedir(url, { method: 'POST', body: new URLSearchParams({ data: q }) });
    if (r.remark && !r.elements.length) throw new Error(r.remark);
    return r.elements;
  };
  return new Promise((ok, mal) => {
    const cola = [OVERPASS[0], OVERPASS[1], OVERPASS[1], OVERPASS[0], OVERPASS[1]];
    let i = 0, activos = 0, hecho = false, reloj;
    const programar = ms => { clearTimeout(reloj); if (!hecho && i < cola.length) reloj = setTimeout(lanzar, ms); };
    function lanzar() {
      activos++;
      intento(cola[i++]).then(r => { hecho = true; clearTimeout(reloj); ok(r); }, e => {
        activos--;
        if (i < cola.length) programar(i < 2 ? 0 : 2000); else if (!activos) mal(e);
      });
      programar(3000);
    }
    lanzar();
  });
}

/* ---------- Interpretar los datos ---------- */
const TIPOS = { underground: 'Subterráneo', 'multi-storey': 'Edificio', surface: 'En superficie', rooftop: 'En azotea',
  street_side: 'En la calle', lane: 'En la calle', on_kerb: 'En la calle', half_on_kerb: 'En la calle', layby: 'En la calle' };
const VETADOS = new Set(['private', 'no', 'permit', 'residents', 'employees', 'delivery', 'military']);

function leerParking(e) {
  const t = e.tags || {}, p = e.center || e;
  if (VETADOS.has(t.access) || p.lat == null) return null;
  const tipo = TIPOS[t.parking] || 'Aparcamiento';
  return { id: e.type + e.id, nombre: t.name || (TIPOS[t.parking] === 'En la calle' ? 'Plazas en la calle' : 'Aparcamiento'),
    tipo, lat: p.lat, lon: p.lon,
    total: parseInt(t.capacity, 10) || null,
    pago: t.fee === 'no' ? 'Gratis' : t.fee && t.fee !== 'unknown' ? 'De pago' : 'Precio sin confirmar',
    clientes: t.access === 'customers', altura: t.maxheight && /^\d/.test(t.maxheight) ? t.maxheight : null,
    cubierto: t.parking === 'underground' || t.parking === 'multi-storey' || t.covered === 'yes',
    pmr: parseInt(t['capacity:disabled'], 10) > 0 || t['capacity:disabled'] === 'yes', vivo: null };
}

const SE_PUEDE = /^(yes|lane|street_side|on_kerb|half_on_kerb|shoulder|parallel|diagonal|perpendicular|marked)$/;
function leerCalle(e) {
  const t = e.tags || {};
  if (!e.geometry) return null;
  const lados = ['both', 'left', 'right'].filter(l => SE_PUEDE.test(t['parking:' + l] || t['parking:lane:' + l] || ''));
  if (!lados.length) return null;
  const tarifas = lados.map(l => t[`parking:${l}:fee`] || t['parking:both:fee']);
  const accesos = lados.map(l => t[`parking:${l}:access`] || t['parking:both:access']);
  if (accesos.every(a => VETADOS.has(a))) return null;
  return { nombre: t.name || 'Calle sin nombre', linea: e.geometry.map(g => [g.lat, g.lon]),
    pago: tarifas.some(f => f && f !== 'no') ? 'De pago' : tarifas.every(f => f === 'no') ? 'Gratis' : 'Mira la señal: tarifa sin confirmar' };
}

function metros(a, b) {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos((a.lat + b.lat) / 2 * r), y = (b.lat - a.lat) * r;
  return Math.hypot(x, y) * 6371000;
}

/* Cada dato en directo se une al parking que ya está en el mapa en ese punto; si no hay ninguno, se añade. */
function unirDirecto(parkings, plazas) {
  for (const d of plazas) {
    let p = parkings.filter(x => !x.vivo && x.tipo !== 'En la calle')
      .map(x => [metros(x, d), x]).filter(x => x[0] < 60).sort((a, b) => a[0] - b[0])[0]?.[1];
    if (!p) parkings.push(p = { id: 'vivo' + d.nombre, tipo: 'Subterráneo', lat: d.lat, lon: d.lon, pago: 'De pago', altura: null, cubierto: true, pmr: false });
    Object.assign(p, { vivo: d, nombre: d.nombre, total: d.total, clientes: false, nota: d.nota });
  }
}
/* Los que están dentro de la distancia elegida; si ninguno tiene sitio, también el más cercano que sí tenga. */
function plazasCerca(plazas, centro, radio) {
  const conM = plazas.map(d => [metros(centro, d), d]).sort((a, b) => a[0] - b[0]);
  const cerca = conM.filter(x => x[0] <= radio);
  if (!cerca.some(x => x[1].libres > 0)) { const otro = conM.find(x => x[0] > radio && x[0] < 5000 && x[1].libres > 0); if (otro) cerca.push(otro); }
  return cerca.map(x => x[1]);
}

function estado(p) {
  if (!p.vivo) return null;
  const n = p.vivo.libres;
  return { n, clase: n === 0 ? 'no' : n < 15 ? 'poco' : 'si', texto: n === 0 ? 'Completo' : n === 1 ? '1 plaza libre' : `${n} plazas libres` };
}
const conSitio = p => !!p.vivo && p.vivo.libres > 0;

/* ---------- Memoria del navegador ---------- */
const leer = k => { try { return JSON.parse(localStorage.getItem('aparca.' + k)); } catch { return null; } };
const guardar = (k, v) => { try { v === null ? localStorage.removeItem('aparca.' + k) : localStorage.setItem('aparca.' + k, JSON.stringify(v)); } catch {} };

/* ---------- Mapa ---------- */
const ultimo = leer('centro');
const mapa = L.map('mapa', { zoomControl: false }).setView(ultimo ? [ultimo.lat, ultimo.lon] : [ALICANTE.centro.lat, ALICANTE.centro.lon], 15);
L.control.zoom({ position: 'bottomright', zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(mapa);
const ign = (capa, servicio, tipo) => `https://www.ign.es/wmts/${servicio}?service=WMTS&request=GetTile&version=1.0.0&layer=${capa}&style=default&format=${tipo}&tilematrixset=GoogleMapsCompatible&TileMatrix={z}&TileRow={y}&TileCol={x}`;
const capaOSM = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' });
const capaIGN = L.tileLayer(ign('IGNBaseTodo', 'ign-base', 'image/jpeg'), { maxZoom: 19, attribution: '© IGN España · datos © OpenStreetMap' });
const capaFoto = L.tileLayer(ign('OI.OrthoimageCoverage', 'pnoa-ma', 'image/jpeg'), { maxZoom: 19, attribution: 'Foto aérea PNOA © IGN España · datos © OpenStreetMap' });
/* OpenStreetMap rechaza las páginas abiertas como archivo suelto: ahí se usa el mapa del IGN. */
const mapaBase = /^https?:$/.test(location.protocol) ? capaOSM : capaIGN;
mapaBase.addTo(mapa);
const capaCalles = L.layerGroup().addTo(mapa), capaPines = L.layerGroup().addTo(mapa), capaCoche = L.layerGroup().addTo(mapa);
L.control.layers({ 'Mapa': mapaBase, 'Foto aérea': capaFoto }, { 'Calles donde se aparca': capaCalles }, { position: 'topright' }).addTo(mapa);

/* ---------- Estado y pintado ---------- */
let centro = null, etiqueta = '', parkings = [], calles = [], elegido = null, visibles = POR_PAGINA, turno = 0, moviendo = false;
const filtros = new Set(), pines = new Map();
const dist = m => m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km';
const crear = (tag, clase, texto) => { const n = document.createElement(tag); if (clase) n.className = clase; if (texto != null) n.textContent = texto; return n; };
const ruta = (p, modo) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}&travelmode=${modo}`;

function avisar(titulo, texto, fallo) { $('resumen').textContent = titulo; $('detalle').textContent = texto; $('detalle').classList.toggle('fallo', !!fallo); }

function filtrados() {
  return parkings.filter(p => {
    return (!filtros.has('libres') || conSitio(p)) && (!filtros.has('gratis') || p.pago === 'Gratis') &&
      (!filtros.has('cubierto') || p.cubierto) && (!filtros.has('pmr') || p.pmr);
  });
}

function pintar() {
  const lista = $('lista'), ps = filtrados();
  lista.replaceChildren(); capaPines.clearLayers(); capaCalles.clearLayers(); pines.clear();
  for (const c of calles) {
    const l = L.polyline(c.linea, { color: '#1c7be0', weight: 6, opacity: .65 }).addTo(capaCalles);
    const caja = crear('div'); caja.append(crear('strong', '', c.nombre), crear('br'), 'Se puede aparcar. ' + c.pago + '.'); l.bindPopup(caja);
  }
  for (const p of ps) {
    const e = estado(p), icono = crear('span', 'pin' + (e ? ' vivo ' + e.clase : '') + (p.id === elegido ? ' activo' : ''), e ? e.n : 'P');
    const m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: icono, iconSize: e ? [40, 30] : [26, 26] }), title: p.nombre, alt: p.nombre, zIndexOffset: e ? 500 : 0 });
    m.on('click', () => elegir(p, true)); m.addTo(capaPines); pines.set(p.id, icono);
  }
  if (!centro) return;
  if (elegido) { const i = ps.findIndex(p => p.id === elegido); if (i >= visibles) visibles = i + 1; }
  for (const p of ps.slice(0, visibles)) {
    const li = crear('li', p.id === elegido ? 'elegido' : ''), e = estado(p); li.dataset.id = p.id;
    const b = crear('button', 'nombre', p.nombre); b.type = 'button'; b.onclick = () => elegir(p, false);
    const datos = [p.tipo === 'Aparcamiento' || p.nombre === 'Plazas en la calle' ? null : p.tipo, p.pago, p.total ? `${p.total} plazas en total` : null,
      p.clientes ? 'solo clientes' : null, p.nota, p.altura ? `altura máx. ${p.altura.replace('.', ',')}${/^[\d.,]+$/.test(p.altura) ? ' m' : ''}` : null].filter(Boolean).map((x, i) => i ? x[0].toLowerCase() + x.slice(1) : x).join(', ').replace(/ m$/, '\u00a0m');
    const a = crear('a', 'ir', 'Ir'); a.href = ruta(p, 'driving'); a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('aria-label', 'Cómo llegar a ' + p.nombre);
    li.append(b, crear('span', 'dist', `${dist(p.m)}, ${Math.max(1, Math.round(p.m / 75))} min a pie`));
    if (e) li.append(crear('span', 'libres ' + e.clase, e.texto));
    li.append(crear('span', 'datos', datos), a); lista.append(li);
  }
  if (ps.length > visibles) {
    const li = crear('li'), b = crear('button', '', `Ver ${Math.min(POR_PAGINA, ps.length - visibles)} más`); b.id = 'mas'; b.type = 'button';
    li.style.display = 'block'; b.onclick = () => { visibles += POR_PAGINA; pintar(); }; li.append(b); lista.append(li);
  }
}

function resumir() {
  const ps = filtrados(), vivos = ps.filter(conSitio), donde = etiqueta ? ` cerca de ${etiqueta}`.replace(' de el ', ' del ') : '';
  const hora = consultado ? ` Consultado a las ${consultado.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}.` : '';
  const radio = +$('radio').value, dentro = vivos.filter(p => p.m <= radio);
  if (dentro.length) avisar(`${dentro.reduce((n, p) => n + p.vivo.libres, 0)} plazas libres ahora`, `En ${dentro.length} de ${ps.length} aparcamientos${donde}.${hora}${aviso}`);
  else if (vivos.length) avisar(`Lo más cercano con sitio, a ${dist(vivos[0].m)}`, `${vivos[0].nombre}: ${estado(vivos[0]).texto}.${hora}${aviso}`);
  else if (ps.length) avisar(ps.length === 1 ? '1 aparcamiento' : `${ps.length} aparcamientos`, `Ordenados por distancia${donde}.` + (aviso || (enAlicante(centro) ? '' : ' Fuera de Alicante no hay plazas libres en directo.')));
  else if (parkings.length) avisar('Nada con esos filtros', `Hay ${parkings.length} aparcamientos en la zona. Quita algún filtro para verlos.`);
  else avisar('No hay aparcamientos en el mapa', (calles.length ? 'Mira las calles marcadas en azul: ahí se permite aparcar.' : 'Prueba con más distancia o con otra zona.') + aviso);
}

function elegir(p, desdeMapa) {
  elegido = p.id; pintar();
  if (desdeMapa) document.querySelector('.elegido')?.scrollIntoView({ block: 'nearest' });
  else { moviendo = true; mapa.setView([p.lat, p.lon], Math.max(mapa.getZoom(), 17), { animate: false }); moviendo = false; $('zona-mapa').scrollIntoView({ block: 'nearest' }); }
}

let aviso = '', consultado = null, osmActual = [];
function componer(plazas) {
  parkings = osmActual.filter(e => e.tags?.amenity === 'parking').map(leerParking).filter(Boolean);
  calles = osmActual.filter(e => e.tags?.highway).map(leerCalle).filter(Boolean);
  unirDirecto(parkings, plazasCerca(plazas, centro, +$('radio').value));
  parkings.forEach(p => { p.m = metros(centro, p); });
  parkings.sort((a, b) => conSitio(b) - conSitio(a) || a.m - b.m);  // primero los que tienen plazas confirmadas
  pintar();
}

async function buscarEn(lat, lon, nombre) {
  const yo = ++turno, radio = +$('radio').value;
  centro = { lat, lon }; etiqueta = nombre || ''; elegido = null; visibles = POR_PAGINA; parkings = []; calles = []; osmActual = []; aviso = ''; consultado = null;
  guardar('centro', centro); $('esta-zona').hidden = true; pintar();
  moviendo = true; mapa.fitBounds(L.latLng(lat, lon).toBounds(radio * 2), { animate: false }); moviendo = false;
  avisar('Buscando aparcamiento…', 'Suele tardar unos segundos.');
  let plazas = [], mapaListo = false;
  const directo = !enAlicante(centro) ? Promise.resolve() : pedirPlazas().then(r => {
    if (yo !== turno) return;
    plazas = r; consultado = new Date();
    if (!mapaListo) { aviso = ' Cargando el resto…'; componer(plazas); if (parkings.length) resumir(); }  // lo urgente primero
  });
  const [osm, vivo] = await Promise.allSettled([pedirOSM(lat, lon, radio).finally(() => { mapaListo = true; }), directo]);
  if (yo !== turno) return;
  aviso = vivo.status === 'rejected' ? ' Las plazas libres del Ayuntamiento no responden ahora mismo.' : '';
  if (osm.status === 'fulfilled') osmActual = osm.value;
  componer(plazas);
  if (osm.status === 'rejected') {
    $('esta-zona').hidden = false;
    if (!parkings.length) return avisar('No he podido cargar los aparcamientos', 'El servicio de mapas no responde. Espera un momento y vuelve a buscar.', true);
    aviso += ' Faltan los demás: el servicio de mapas no responde. Vuelve a buscar en un momento.';
  }
  resumir();
}

/* Con la app a la vista, las plazas se vuelven a consultar cada dos minutos y al volver a ella. */
async function refrescar() {
  if (document.hidden || !consultado || Date.now() - consultado < 110000) return;
  const yo = turno;
  try { const plazas = await pedirPlazas(); if (yo !== turno) return; consultado = new Date(); componer(plazas); resumir(); } catch { /* se queda la última consulta, con su hora */ }
}
setInterval(refrescar, 30000);
document.addEventListener('visibilitychange', refrescar);

/* ---------- Ubicación, dirección y coche ---------- */
function ubicar() {
  return new Promise((ok, mal) => {
    if (!navigator.geolocation || !isSecureContext) return mal(new Error('Aquí el navegador no da la ubicación. Escribe la dirección o mueve el mapa.'));
    navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lon: p.coords.longitude }),
      e => mal(new Error(e.code === 1 ? 'No hay permiso de ubicación. Actívalo en el navegador, o escribe la dirección.' : 'No encuentro tu ubicación. Escribe la dirección o mueve el mapa.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
  });
}
$('aqui').onclick = async () => {
  avisar('Buscando dónde estás…', 'Acepta el permiso de ubicación si aparece.');
  try { const u = await ubicar(); buscarEn(u.lat, u.lon, 'ti'); } catch (e) { avisar('Sin ubicación', e.message, true); }
};
$('buscador').onsubmit = async ev => {
  ev.preventDefault();
  const q = $('destino').value.trim(); if (!q) return $('destino').focus();
  $('destino').blur(); avisar('Buscando la dirección…', q);
  try {
    const r = await pedir(`${NOMINATIM}?${new URLSearchParams({ q, format: 'jsonv2', limit: '1', 'accept-language': 'es', countrycodes: 'es', viewbox: '-0.56,38.42,-0.40,38.30' })}`);
    if (!r.length) return avisar('No encuentro esa dirección', 'Prueba con la calle y la ciudad, por ejemplo «Calle San Francisco, Alicante».', true);
    buscarEn(+r[0].lat, +r[0].lon, r[0].name || q);
  } catch { avisar('No he podido buscar la dirección', /^https?:$/.test(location.protocol) ? 'Comprueba la conexión, o mueve el mapa y pulsa «Buscar en esta zona».' : 'Esto solo funciona con la app publicada. Mueve el mapa y pulsa «Buscar en esta zona».', true); }
};
$('esta-zona').onclick = () => { const c = mapa.getCenter(); buscarEn(c.lat, c.lng, ''); };
mapa.on('moveend', () => { if (moviendo) return; if (mapa.getZoom() >= 13) $('esta-zona').hidden = false; });
$('radio').onchange = () => { guardar('radio', $('radio').value); if (centro) buscarEn(centro.lat, centro.lon, etiqueta); };
document.querySelectorAll('[data-filtro]').forEach(b => b.onclick = () => {
  const f = b.dataset.filtro, activo = !filtros.has(f); activo ? filtros.add(f) : filtros.delete(f);
  b.setAttribute('aria-pressed', activo); visibles = POR_PAGINA; pintar(); if (parkings.length) resumir();
});

function pintarCoche(mensaje) {
  const c = leer('coche'), caja = $('coche'); caja.replaceChildren(); capaCoche.clearLayers();
  const b = crear('button', '', c ? 'Borrar' : 'Guardar dónde dejo el coche'); b.type = 'button';
  if (c) {
    L.marker([c.lat, c.lon], { icon: L.divIcon({ className: '', html: crear('span', 'pin coche', 'Mi coche'), iconSize: [80, 30] }), zIndexOffset: 900 }).addTo(capaCoche);
    const a = crear('a', '', 'Volver al coche'); a.href = ruta(c, 'walking'); a.target = '_blank'; a.rel = 'noopener';
    caja.append(crear('p', '', 'Coche guardado el ' + new Date(c.hora).toLocaleString('es-ES', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) + '.'), a);
    b.onclick = () => { guardar('coche', null); pintarCoche(); };
  } else b.onclick = async () => {
    b.disabled = true; b.textContent = 'Guardando…';
    try { const u = await ubicar(); guardar('coche', { ...u, hora: Date.now() }); pintarCoche(); } catch (e) { pintarCoche(e.message); }
  };
  caja.append(b); if (mensaje) caja.append(crear('p', '', mensaje));
}

const radioGuardado = leer('radio'); if (radioGuardado) $('radio').value = radioGuardado;
if (!$('radio').value) $('radio').value = '600';
pintarCoche();
/* Al abrir: si ya diste permiso de ubicación, busca donde estás; si no, en la última zona o en el centro de Alicante. */
(async () => {
  let permiso; try { permiso = (await navigator.permissions.query({ name: 'geolocation' })).state; } catch {}
  if (turno) return;
  if (permiso === 'granted' && isSecureContext) $('aqui').click();
  else if (ultimo) buscarEn(ultimo.lat, ultimo.lon, '');
  else buscarEn(ALICANTE.centro.lat, ALICANTE.centro.lon, 'el centro de Alicante');
})();
}
