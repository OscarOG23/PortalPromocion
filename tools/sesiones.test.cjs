// Revocación de sesiones por cuenta y bitácora de bloqueos.
// Datos sintéticos; no llama servicios reales ni inicia sesiones en producción.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DIA = 86400000;
const SECRETO = 'secreto-prueba';
const utility = {
  getUuid: () => crypto.randomUUID(), Charset: { UTF_8: 'utf8' }, DigestAlgorithm: { SHA_256: 'sha256' },
  computeDigest: (_a, s) => [...crypto.createHash('sha256').update(s).digest()],
  computeHmacSha256Signature: (s, k) => [...crypto.createHmac('sha256', k).update(s).digest()],
  base64EncodeWebSafe: s => Buffer.from(s).toString('base64url'),
  base64DecodeWebSafe: s => [...Buffer.from(s, 'base64url')],
  newBlob: a => ({ getDataAsString: () => Buffer.from(a).toString('utf8') })
};

function entorno() {
  const e = { cache: new Map(), eventos: [], esperas: [], ocupado: false, filas: [] };
  const propiedades = { SECRETO_SESION: crypto.randomBytes(32).toString('hex'),
    SECRETO_BOLETOS: crypto.randomBytes(32).toString('hex') };
  const c = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => propiedades[k] || null }) },
    console: { error() {} }, Utilities: utility,
    Logger: { log() {} },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'editor@prueba' }) },
    CacheService: { getScriptCache: () => ({
      get: k => (e.cache.has(k) ? e.cache.get(k) : null),
      put: (k, v) => e.cache.set(k, v), remove: k => e.cache.delete(k) }) },
    LockService: { getScriptLock: () => ({
      tryLock: ms => { e.esperas.push(ms); return !e.ocupado; }, releaseLock() {} }) }
  });
  ['Claves.gs', 'Credenciales.gs', 'Usuarios.gs', 'Config.gs', 'Boleto.gs', 'Auditoria.gs',
   'Acceso.gs', 'Destinos.gs', 'Admin.gs', 'Setup.gs', 'SeguimientoApi.gs']
    .forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'), c, { filename: f }));
  c.secretoDeBoletos = () => SECRETO;
  c.leerCatalogo = () => e.filas;
  c.leerTabla = () => e.filas;
  c.reemplazarFilas = (_hoja, filas) => { e.filas = filas; return filas.length; };
  c.invalidarCatalogo = () => {};
  c.escribirFilas = (_hoja, filas) => { e.eventos.push(...filas); return filas.length; };
  e.c = c;
  e.cuenta = extra => Object.assign({ usuario: 'cuenta-prueba', nombre: 'PRUEBA', rol: 'COORDINACION',
    coordinacion_id: 'C1', sal: 'sal', huella: c.huellaContrasena('sal', 'clave'), activo: 'TRUE',
    unidad_id: '' }, extra);
  return e;
}

function verificado(emitidoHace) {
  return { ok: true, usuario: 'cuenta-prueba', coordinacion_id: 'C1',
           vence: Date.now() - emitidoHace + 30 * DIA };
}

test('un boleto emitido antes del cierre de sesiones deja de valer; uno posterior sigue valiendo', () => {
  const e = entorno(), c = e.c;
  const fila = e.cuenta({ sesiones_desde: Date.now() - 1000 });
  assert.equal(c._cuentaDelBoleto(verificado(60000), [fila]).code, 'BOLETO_INVALIDO');
  assert.equal(c._cuentaDelBoleto(verificado(0), [fila]).ok, true);
});

test('sin columna o con celda vacía todo sigue como antes (integración gradual)', () => {
  const e = entorno(), c = e.c;
  const sinColumna = e.cuenta();
  delete sinColumna.sesiones_desde;
  assert.equal(c._cuentaDelBoleto(verificado(20 * DIA), [sinColumna]).ok, true);
  for (const vacio of ['', null, 0, 'texto']) {
    assert.equal(c._cuentaDelBoleto(verificado(20 * DIA), [e.cuenta({ sesiones_desde: vacio })]).ok, true);
  }
});

test('si la cuenta tiene cierre y el boleto no trae vencimiento, se rechaza', () => {
  const e = entorno(), c = e.c;
  const sinVence = { ok: true, usuario: 'cuenta-prueba', coordinacion_id: 'C1' };
  assert.equal(c._cuentaDelBoleto(sinVence, [e.cuenta({ sesiones_desde: 1 })]).code, 'BOLETO_INVALIDO');
});

test('ciclo completo: entrar, cerrar sesiones de la cuenta, el boleto viejo ya no entra, volver a entrar', () => {
  const e = entorno(), c = e.c;
  e.filas = [e.cuenta()];
  const sesion = c.iniciarSesion('cuenta-prueba', 'clave');
  assert.equal(c.usuarioDeBoleto(sesion.boleto).ok, true);
  c.marcarCierreDeSesiones(e.filas[0], Date.now() + 1000);
  assert.equal(c.usuarioDeBoleto(sesion.boleto).code, 'BOLETO_INVALIDO');
  assert.equal(c.cuentaActualSeguimiento_(sesion.boleto).code, 'BOLETO_INVALIDO');
  c.marcarCierreDeSesiones(e.filas[0], Date.now() - 1000);
  assert.equal(c.usuarioDeBoleto(c.iniciarSesion('cuenta-prueba', 'clave').boleto).ok, true);
});

test('el cierre de una cuenta no afecta a otra', () => {
  const e = entorno(), c = e.c;
  const otra = e.cuenta({ usuario: 'otra', coordinacion_id: 'C2' });
  e.filas = [e.cuenta(), otra];
  const b = c.iniciarSesion('otra', 'clave').boleto;
  c.marcarCierreDeSesiones(e.filas[0], Date.now() + 1000);
  assert.equal(c.usuarioDeBoleto(b).ok, true);
});

test('restablecer la contraseña cierra las sesiones abiertas de esa cuenta', () => {
  const e = entorno(), c = e.c;
  e.filas = [e.cuenta({ sesiones_desde: '' })];
  const antes = Date.now();
  c.restablecerContrasena('cuenta-prueba');
  assert.ok(Number(e.filas[0].sesiones_desde) >= antes);
  assert.ok(e.eventos.some(f => f.accion === 'RESTABLECER_CONTRASENA'));
});

test('cerrarSesionesDeCuenta marca la cuenta y deja asiento en la bitácora', () => {
  const e = entorno(), c = e.c;
  e.filas = [e.cuenta()];
  assert.throws(() => c.cerrarSesionesDeCuenta('cuenta-prueba'), /agregarColumnaSesionesDesde/);
  e.filas = [e.cuenta({ sesiones_desde: '' })];
  const antes = Date.now();
  c.cerrarSesionesDeCuenta('cuenta-prueba');
  assert.ok(Number(e.filas[0].sesiones_desde) >= antes);
  const asiento = e.eventos.filter(f => f.accion === 'CERRAR_SESIONES');
  assert.equal(asiento.length, 1);
  assert.equal(asiento[0].detalle, 'cuenta-prueba');
  assert.throws(() => c.cerrarSesionesDeCuenta('no-existe'), /No existe/);
});

test('el bloqueo por intentos queda en la bitácora una sola vez y con el usuario de la cuenta', () => {
  const e = entorno(), c = e.c;
  e.filas = [e.cuenta({ alias: 'alia99' })];
  for (let i = 0; i < 4; i++) c.iniciarSesion('ALIA99', 'mala');
  assert.equal(e.eventos.filter(f => f.accion === 'BLOQUEO').length, 0);
  c.iniciarSesion('alia99', 'mala');
  assert.equal(c.iniciarSesion('cuenta-prueba', 'clave').code, 'USUARIO_BLOQUEADO');
  c.iniciarSesion('cuenta-prueba', 'mala');
  const bloqueos = e.eventos.filter(f => f.accion === 'BLOQUEO');
  assert.equal(bloqueos.length, 1);
  assert.equal(bloqueos[0].usuario, 'cuenta-prueba');
});

test('lo que teclea un desconocido nunca llega a la hoja de bitácora', () => {
  const e = entorno(), c = e.c;
  for (let i = 0; i < 5; i++) c.iniciarSesion('=HYPERLINK("x")', 'mala');
  assert.equal(c.iniciarSesion('=HYPERLINK("x")', 'mala').code, 'USUARIO_BLOQUEADO');
  assert.equal(e.eventos.length, 0);
});

test('el asiento de bloqueo no hace esperar al ingreso si la bitácora está ocupada', () => {
  const e = entorno(), c = e.c;
  e.ocupado = true;
  assert.equal(c.registrarEvento('cuenta-prueba', 'BLOQUEO', ''), 0);
  assert.ok(e.esperas[0] <= 100);
});
