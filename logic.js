// Lógica de negocio pura (sin DOM ni IndexedDB). Coste medio ponderado con comisiones.
const EPS = 1e-9;
export const RETENCION_DEFECTO = 0.19;

const orden = (a, b) => a.fecha.localeCompare(b.fecha) || (a.id || 0) - (b.id || 0);

/** Calcula posición a partir de las operaciones de un activo. Lanza error si alguna venta excede la posición. */
export function posicion(ops) {
  let titulos = 0, coste = 0, realizado = 0;
  for (const o of [...ops].sort(orden)) {
    const com = o.comisiones || 0;
    if (o.tipo === 'compra') {
      titulos += o.titulos;
      coste += o.titulos * o.precio + com;
    } else if (o.tipo === 'venta') {
      if (o.titulos > titulos + EPS) throw new Error(`Venta superior a la posición (${o.fecha}: tienes ${titulos}, vendes ${o.titulos})`);
      const medio = titulos ? coste / titulos : 0;
      realizado += o.titulos * (o.precio - medio) - com;
      coste -= medio * o.titulos;
      titulos -= o.titulos;
    } else throw new Error('Tipo de operación no válido');
  }
  if (titulos < EPS) { titulos = 0; coste = 0; }
  return { titulos, coste, costeMedio: titulos ? coste / titulos : 0, realizado };
}

/** Comprueba que añadir/editar una operación deja un histórico coherente. Devuelve null si es válida, o el mensaje de error. */
export function validarOperacion(opsExistentes, nueva) {
  if (!(nueva.titulos > 0)) return 'Los títulos deben ser mayores que 0';
  if (!(nueva.precio >= 0)) return 'El precio no puede ser negativo';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nueva.fecha || '')) return 'Fecha no válida';
  const resto = opsExistentes.filter(o => o.id == null || o.id !== nueva.id);
  try { posicion([...resto, nueva]); return null; } catch (e) { return e.message; }
}

/** Valor actual y P/L latente de una posición dada la última cotización. */
export function valoracion(pos, precio) {
  if (precio == null) return { valor: null, pl: null, plPct: null };
  const valor = pos.titulos * precio;
  const pl = valor - pos.coste;
  return { valor, pl, plPct: pos.coste ? (pl / pos.coste) * 100 : null };
}

export const dividendoNeto = d => d.importeBruto - d.retencion;
export const retencionPorDefecto = bruto => Math.round(bruto * RETENCION_DEFECTO * 100) / 100;

/** Totales de cartera a partir de filas {pos, val}. Los activos sin cotización no suman valor (se cuentan aparte). */
export function totales(filas) {
  const t = { coste: 0, valor: 0, pl: 0, sinPrecio: 0 };
  for (const { pos, val } of filas) {
    if (!pos.titulos) continue;
    t.coste += pos.coste;
    if (val.valor == null) { t.sinPrecio++; continue; }
    t.valor += val.valor;
    t.pl += val.pl;
  }
  return t;
}
