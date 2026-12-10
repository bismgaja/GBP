#!/usr/bin/env python3
"""Genera bme.json (acciones y ETFs de BME) leyendo la web de BME con un navegador headless.

La tabla de BME se carga con JavaScript, así que no basta con descargar el HTML.
Estrategia: abrir la página, capturar las respuestas JSON que usa la propia web y, si no sirven,
leer las tablas del DOM ya renderizado. Si algo no cuadra, NO sobrescribe bme.json y deja
capturas y HTML en debug/ para poder corregir el script.
"""
import json, re, sys, datetime, pathlib, unicodedata

RAIZ = pathlib.Path(__file__).resolve().parent.parent
SALIDA, DEBUG = RAIZ / 'bme.json', RAIZ / 'debug'
FUENTES = [  # (tipo, mínimo de filas esperado, URLs a probar por orden)
    ('acción', 50, ['https://www.bolsasymercados.es/en/bme-exchange/prices-and-markets/shares/listed-companies.html',
                    'https://www.bolsasymercados.es/en/bme-exchange/prices-and-markets/shares/continuous-market.html']),
    ('ETF', 5, ['https://www.bolsasymercados.es/en/bme-exchange/prices-and-markets/etfs/prices.html']),
]
ISIN = re.compile(r'^[A-Z]{2}[A-Z0-9]{9}\d$')
CAMPOS = {  # campo -> fragmentos de cabecera (ES/EN), ya normalizados
    'isin': ('isin',),
    'ticker': ('ticker', 'simbolo', 'symbol', 'mnemo', 'codigo', 'code', 'siglas'),
    'nombre': ('nombre', 'name', 'empresa', 'company', 'sociedad', 'denominacion', 'descripcion', 'description', 'valor'),
}


def norm(s):
    return re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFD', str(s)).encode('ascii', 'ignore').decode().lower())


def clasificar(cabecera):
    n = norm(cabecera)
    for campo, claves in CAMPOS.items():
        if any(n == c or c in n for c in claves):
            return campo
    return None


def limpiar(fila):
    nombre = re.sub(r'\s+', ' ', str(fila.get('nombre') or '')).strip()
    isin = str(fila.get('isin') or '').strip().upper()
    ticker = str(fila.get('ticker') or '').strip().upper()
    if not nombre or not (ISIN.match(isin) or ticker):
        return None
    return {'ticker': ticker, 'isin': isin if ISIN.match(isin) else '', 'nombre': nombre}


def _validas(filas):
    return [f for f in (limpiar(x) for x in filas) if f]


def extraer_tablas(html):
    """Filas de las tablas HTML (o rejillas ARIA) cuyas cabeceras incluyan ISIN o ticker+nombre."""
    from bs4 import BeautifulSoup
    sopa, salida = BeautifulSoup(html, 'html.parser'), []
    bloques = [(t.find_all('tr'), 'th', 'td') for t in sopa.find_all('table')]
    bloques += [(g.select('[role=row]'), '[role=columnheader]', '[role=cell],[role=gridcell]') for g in sopa.select('[role=grid],[role=table]')]
    for filas, h_sel, c_sel in bloques:
        if not filas:
            continue
        sel = lambda el, s: el.select(s) if s.startswith('[') else el.find_all(s)
        cab = [c.get_text(' ', strip=True) for c in sel(filas[0], h_sel)]
        mapa = {i: clasificar(c) for i, c in enumerate(cab) if clasificar(c)}
        campos = set(mapa.values())
        if 'isin' not in campos and not {'ticker', 'nombre'} <= campos:
            continue
        for tr in filas[1:]:
            celdas = [c.get_text(' ', strip=True) for c in sel(tr, c_sel)]
            fila = {}
            for i, campo in mapa.items():
                if i < len(celdas) and campo not in fila:
                    fila[campo] = celdas[i]
            salida.append(fila)
    return _validas(salida)


def extraer_json(obj):
    """Mayor lista de objetos del JSON cuyas claves incluyan ISIN o ticker+nombre."""
    mejor = []

    def visitar(x):
        nonlocal mejor
        if isinstance(x, list):
            dicts = [d for d in x if isinstance(d, dict)]
            if dicts:
                mapa = {}
                for k in dicts[0]:
                    c = clasificar(k)
                    if c and c not in mapa.values():
                        mapa[k] = c
                campos = set(mapa.values())
                if 'isin' in campos or {'ticker', 'nombre'} <= campos:
                    filas = _validas({mapa[k]: d.get(k) for k in mapa} for d in dicts)
                    if len(filas) > len(mejor):
                        mejor = filas
            for d in x:
                visitar(d)
        elif isinstance(x, dict):
            for v in x.values():
                visitar(v)
    visitar(obj)
    return mejor


def unir(*listas):
    vistos, salida = set(), []
    for lista in listas:
        for f in lista:
            k = f['isin'] or f['ticker']
            if k not in vistos:
                vistos.add(k)
                salida.append(f)
    return salida


def descargar(url, etiqueta):
    """Abre la página, pulsa «ver más/siguiente» mientras exista y devuelve (htmls, jsons)."""
    from playwright.sync_api import sync_playwright
    DEBUG.mkdir(exist_ok=True)
    jsons, htmls = [], []
    mas = re.compile(r'^\s*(ver m[aá]s|mostrar m[aá]s|cargar m[aá]s|show more|load more|view more|siguiente|next)\s*$', re.I)
    with sync_playwright() as p:
        nav = p.chromium.launch()
        pg = nav.new_page(locale='es-ES', viewport={'width': 1280, 'height': 2400})

        def al_responder(r):
            try:
                if 'json' in (r.headers.get('content-type') or ''):
                    jsons.append((r.url, r.json()))
            except Exception:
                pass
        pg.on('response', al_responder)
        pg.goto(url, wait_until='networkidle', timeout=90000)
        for txt in ('Aceptar todas', 'Aceptar', 'Accept all', 'Accept'):
            b = pg.get_by_role('button', name=re.compile(txt, re.I)).first
            if b.count() and b.is_visible():
                b.click()
                break
        pg.wait_for_timeout(4000)
        htmls.append(pg.content())
        for _ in range(80):
            b = pg.locator('button, a').filter(has_text=mas).first
            if not b.count() or not b.is_visible() or not b.is_enabled():
                break
            b.click()
            pg.wait_for_timeout(1500)
            htmls.append(pg.content())
        pg.screenshot(path=str(DEBUG / f'{etiqueta}.png'), full_page=True)
        (DEBUG / f'{etiqueta}.html').write_text(htmls[-1], encoding='utf-8')
        nav.close()
    (DEBUG / f'{etiqueta}-json.txt').write_text(
        '\n'.join(f'{u}  {type(j).__name__}  {len(j) if hasattr(j, "__len__") else ""}' for u, j in jsons), encoding='utf-8')
    return htmls, jsons


def obtener(tipo, minimo, urls):
    for n, url in enumerate(urls):
        etiqueta = f'{norm(tipo)}-{n}'
        try:
            htmls, jsons = descargar(url, etiqueta)
        except Exception as e:  # red, timeout, navegador…
            print(f'[{tipo}] {url}: error {e}')
            continue
        de_json = max((extraer_json(j) for _, j in jsons), key=len, default=[])
        de_html = unir(*(extraer_tablas(h) for h in htmls))
        filas = de_json if len(de_json) >= len(de_html) else de_html
        print(f'[{tipo}] {url}: {len(de_json)} filas por JSON, {len(de_html)} por tabla HTML')
        if len(filas) >= minimo:
            return filas
    return []


def main():
    nuevos, previos = [], 0
    if SALIDA.exists():
        previos = len(json.loads(SALIDA.read_text(encoding='utf-8')).get('valores', []))
    for tipo, minimo, urls in FUENTES:
        filas = obtener(tipo, minimo, urls)
        if len(filas) < minimo:
            if tipo == 'acción':
                print(f'ERROR: solo {len(filas)} acciones (mínimo {minimo}). No se modifica bme.json. Revisa debug/.')
                sys.exit(1)
            print(f'AVISO: solo {len(filas)} {tipo}s; se omiten.')
            continue
        nuevos += [dict(f, tipo=tipo) for f in filas]
    nuevos = sorted(unir(nuevos), key=lambda f: norm(f['nombre']))
    if previos >= 50 and len(nuevos) < previos * 0.7:
        print(f'ERROR: el catálogo pasaría de {previos} a {len(nuevos)} valores; parece una lectura incompleta. No se modifica.')
        sys.exit(1)
    sin_ticker = sum(1 for f in nuevos if not f['ticker'])
    SALIDA.write_text(json.dumps({'generado': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
                                  'fuente': 'bolsasymercados.es', 'valores': nuevos}, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'OK: {len(nuevos)} valores ({sin_ticker} sin ticker) → {SALIDA.name}')


if __name__ == '__main__':
    main()
