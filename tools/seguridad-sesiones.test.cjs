// Solo datos sintéticos y servicios en memoria; nunca ejecuta Apps Script.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const DIA = 86400000;

function entorno() {
  const e = { ahora: 1800000000000, props: { SECRETO_SESION: crypto.randomBytes(32).toString('hex'),
    SECRETO_BOLETOS: crypto.randomBytes(32).toString('hex') }, eventos: [], logs: [], escrituras: 0 };
  class Reloj extends Date { constructor(...args) { super(...(args.length ? args : [e.ahora])); } static now() { return e.ahora; } }
  const cache = new Map();
  const c = vm.createContext({ Date: Reloj, console, Logger: { log: s => e.logs.push(s) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => e.props[k] ?? null,
      setProperty: (k, v) => { e.props[k] = v; } }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'editor@example.test' }) },
    CacheService: { getScriptCache: () => ({ get: k => cache.get(k), put: (k,v) => cache.set(k,v), remove: k => cache.delete(k) }) },
    Utilities: { getUuid: () => crypto.randomUUID(), Charset: { UTF_8: 'utf8' }, DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (_a,s) => [...crypto.createHash('sha256').update(s).digest()],
      computeHmacSha256Signature: (s,k) => [...crypto.createHmac('sha256',k).update(s).digest()],
      base64EncodeWebSafe: s => Buffer.from(s).toString('base64url'),
      base64DecodeWebSafe: s => [...Buffer.from(s,'base64url')],
      newBlob: a => ({ getDataAsString: () => Buffer.from(a).toString('utf8') }) } });
  for (const f of ['Claves.gs','Credenciales.gs','Usuarios.gs','Config.gs','Boleto.gs','Acceso.gs','Destinos.gs','Admin.gs','Setup.gs','SeguimientoApi.gs']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../src',f),'utf8'), c, { filename: f });
  }
  e.filas = [{ usuario: 'prueba', nombre: 'Prueba', coordinacion_id: 'C1', rol: 'COORDINACION',
    activo: true, sal: 'sintetica', huella: c.huellaContrasena('sintetica','clave-sintetica'), sesiones_desde: '' }];
  c.leerCatalogo = c.leerTabla = () => e.filas;
  c.invalidarCatalogo = () => {};
  c.reemplazarFilas = (_h, filas) => { e.escrituras++; e.filas = JSON.parse(JSON.stringify(filas)); };
  c.registrarEvento = (...args) => { e.eventos.push(args); };
  e.c = c;
  e.entrar = () => c.iniciarSesion('prueba','clave-sintetica');
  e.datos = b => JSON.parse(Buffer.from(b.split('.')[0],'base64url').toString());
  e.firmar = (datos, key = e.props.SECRETO_SESION) => { const cuerpo = c._b64(JSON.stringify(datos)); return cuerpo + '.' + c._firma(cuerpo,key); };
  e.rechaza = b => { assert.equal(c.usuarioDeBoleto(b).ok, false); assert.equal(c.cuentaActualSeguimiento_(b).ok, false); };
  return e;
}

test('ingreso válido usa contrato exclusivo, emisión explícita y 30 días', () => {
  const e = entorno(), r = e.entrar();
  assert.equal(r.ok,true); assert.equal(e.c.usuarioDeBoleto(r.boleto).ok,true);
  assert.equal(e.c.cuentaActualSeguimiento_(r.boleto).ok,true);
  assert.deepEqual(e.datos(r.boleto), { tipo:'sesion_portal', aud:'portalpromocion', version:2,
    usuario:'prueba', coordinacion_id:'C1', emitido:e.ahora, vence:e.ahora+30*DIA });
});

test('firma incorrecta no autentica', () => {
  const e=entorno(), d=e.datos(e.entrar().boleto); e.rechaza(e.firmar(d,e.props.SECRETO_BOLETOS));
});
test('boleto de destino y antiguo portal no autentican ni al administrador', () => {
  const e=entorno(); e.filas[0].rol='ADMIN';
  for(const destino of ['atencion','portal']) for(const key of [e.props.SECRETO_BOLETOS,e.props.SECRETO_SESION]) {
    e.rechaza(e.c.emitirBoleto('prueba','C1',destino,e.ahora+30*DIA,key));
  }
  e.props.ACEPTAR_SESION_ANTERIOR='TRUE';
  e.rechaza(e.c.emitirBoleto('prueba','C1','portal',e.ahora+30*DIA,e.props.SECRETO_BOLETOS));
});
test('sesión no sirve en verificador de destinos aun usando la misma clave', () => {
  const e=entorno(), b=e.entrar().boleto;
  for(const destino of ['atencion','portal','sonda:atencion']) {
    assert.equal(e.c.verificarBoleto(b,e.props.SECRETO_SESION,destino,e.ahora).ok,false);
  }
});
test('rotar sesiones revoca inmediatamente y permite reautenticar', () => {
  const e=entorno(), b=e.entrar().boleto;
  const destino=e.c.emitirBoleto('prueba','C1','atencion',e.ahora+60000,e.props.SECRETO_BOLETOS);
  e.c.generarSecretoDeSesion(true); e.rechaza(b);
  assert.equal(e.c.verificarBoleto(destino,e.props.SECRETO_BOLETOS,'atencion',e.ahora).ok,true);
  assert.equal(e.c.usuarioDeBoleto(e.entrar().boleto).ok,true);
  assert.ok(e.eventos.some(x=>x[1]==='ROTAR_SECRETO' && x[2]==='SECRETO_SESION'));
  assert.ok(!e.logs.join('').includes(e.props.SECRETO_SESION));
});
test('boleto de destino conserva audiencia y no abre otro destino ni una sonda', () => {
  const e=entorno(), b=e.c.emitirBoleto('prueba','C1','atencion',e.ahora+60000,e.props.SECRETO_BOLETOS);
  assert.equal(e.c.verificarBoleto(b,e.props.SECRETO_BOLETOS,'atencion',e.ahora).ok,true);
  for(const destino of ['sips','sonda:atencion']) assert.equal(e.c.verificarBoleto(b,e.props.SECRETO_BOLETOS,destino,e.ahora).ok,false);
});
test('firmar nuevo formato con secreto de destino nunca autentica al admin', () => {
  const e=entorno();e.filas[0].rol='ADMIN';const d=e.datos(e.entrar().boleto);
  e.rechaza(e.firmar(d,e.props.SECRETO_BOLETOS));
});
test('faltan campos o el cuerpo no es un objeto de sesión: rechazo seguro', () => {
  const e=entorno(), datos=e.datos(e.entrar().boleto);
  for(const campo of Object.keys(datos)) { const d={...datos}; delete d[campo];e.rechaza(e.firmar(d)); }
  for(const d of [null,[],true,'texto',{}]) e.rechaza(e.firmar(d));
  for(const b of ['',null,'x.y','x.y.z']) e.rechaza(b);
});
test('firma o configuración inválida impiden leer cuentas antes de rechazar', () => {
  const e=entorno();e.c.leerCatalogo=e.c.leerTabla=()=>{throw Error('No debe leer cuentas');};
  e.rechaza('x.y');delete e.props.SECRETO_SESION;e.rechaza('x.y');assert.equal(e.entrar().ok,false);
});
test('restablecimiento masivo persiste cierre de sesiones y exige columna', () => {
  const e=entorno(), b=e.entrar().boleto;
  e.c._leerFechasDeNacimiento=()=>[];
  e.c.planDeContrasenasPorFecha=()=>({cambiar:[{usuario:'prueba',nombre:'Prueba',contrasena:'nueva-sintetica'}],problemas:[]});
  delete e.filas[0].sesiones_desde;
  assert.throws(()=>e.c.asignarContrasenasPorFechaNacimiento(),/agregarColumnaSesionesDesde/);
  assert.equal(e.escrituras,0);e.filas[0].sesiones_desde='';
  e.c.asignarContrasenasPorFechaNacimiento();e.rechaza(b);
  e.ahora++;assert.equal(e.c.iniciarSesion('prueba','nueva-sintetica').ok,true);
});
test('crear secreto de sesión conserva el existente sin forzar', () => {
  const e=entorno(), key=e.props.SECRETO_SESION; e.c.generarSecretoDeSesion(); assert.equal(e.props.SECRETO_SESION,key);
  delete e.props.SECRETO_SESION; e.c.generarSecretoDeSesion(); assert.match(e.props.SECRETO_SESION,/^[a-f0-9]{64}$/);
});
test('rotar destinos no invalida sesiones ni cambia el contrato heredado', () => {
  const e=entorno(), b=e.entrar().boleto, old=e.props.SECRETO_BOLETOS;
  const destino=e.c.emitirBoleto('prueba','C1','atencion',e.ahora+60000,old);
  const body=e.c._b64(JSON.stringify({c:'C1',u:'prueba',d:'atencion',v:e.ahora+60000}));
  assert.equal(destino,body+'.'+e.c._firma(body,old));
  e.c.generarSecretoDeBoletos(true);
  assert.equal(e.c.usuarioDeBoleto(b).ok,true);
  assert.equal(e.c.verificarBoleto(destino,e.props.SECRETO_BOLETOS,'atencion',e.ahora).ok,false);
});

for(const [campo,valor] of [['tipo','destino'],['aud','atencion'],['version',1],['version','2'],['rol','ADMIN'],['r','ADMIN'],
  ['emitido',null],['emitido',1800000000001],['vence',null],['vence','1800000001000'],['vence',Infinity]]) {
  test('rechaza campo alterado incluso con firma válida: '+campo+'='+String(valor), () => {
    const e=entorno(), d=e.datos(e.entrar().boleto); d[campo]=valor; e.rechaza(e.firmar(d));
  });
}
test('manipulación sin nueva firma y duración excesiva se rechazan', () => {
  const e=entorno(), b=e.entrar().boleto, d=e.datos(b); d.usuario='otra';
  e.rechaza(e.c._b64(JSON.stringify(d))+'.'+b.split('.')[1]);
  d.usuario='prueba';d.vence++;e.rechaza(e.firmar(d));
});
test('sesión expirada en el límite se rechaza', () => {
  const e=entorno(), b=e.entrar().boleto;e.ahora+=30*DIA;
  assert.equal(e.c.usuarioDeBoleto(b).code,'BOLETO_VENCIDO'); e.rechaza(b);
});
test('rol y actividad se resuelven con cuenta actual del servidor', () => {
  const e=entorno(), b=e.entrar().boleto;e.filas[0].rol='PROMOTOR';
  assert.equal(e.c.usuarioDeBoleto(b).usuario.rol,'PROMOTOR');e.filas[0].activo=false;e.rechaza(b);
});
test('restablecer contraseña invalida sesiones anteriores, incluso en el mismo milisegundo', () => {
  const e=entorno(), b=e.entrar().boleto;e.c.restablecerContrasena('prueba');e.rechaza(b);
  e.ahora++;assert.equal(e.c.iniciarSesion('prueba',e.c.contrasenaDeUsuario('prueba')).ok,true);
});
test('cierre de cuenta revoca sin afectar otras cuentas y permite nuevo ingreso posterior', () => {
  const e=entorno();e.filas.push({...e.filas[0],usuario:'otra'});
  const b=e.entrar().boleto, otro=e.c.iniciarSesion('otra','clave-sintetica').boleto;
  e.c.cerrarSesionesDeCuenta('prueba');e.rechaza(b);
  assert.equal(e.c.usuarioDeBoleto(otro).ok,true);e.ahora++;
  assert.equal(e.c.usuarioDeBoleto(e.entrar().boleto).ok,true);
});
test('sin columna no se declara cierre ni se restablece contraseña silenciosamente', () => {
  const e=entorno();delete e.filas[0].sesiones_desde;const huella=e.filas[0].huella;
  assert.throws(()=>e.c.restablecerContrasena('prueba'),/agregarColumnaSesionesDesde/);
  assert.throws(()=>e.c.cerrarSesionesDeCuenta('prueba'),/agregarColumnaSesionesDesde/);
  assert.equal(e.escrituras,0);assert.equal(e.filas[0].huella,huella);
});
test('cambio de contraseña administrativa también revoca sesiones', () => {
  const e=entorno();e.filas[0].rol='ADMIN';const b=e.entrar().boleto;
  e.c.crearCuentaAdmin('prueba','otra-sintetica','Prueba');e.rechaza(b);
});
for(const modo of ['sin sesión','sin destinos','corta','espacios','idénticas','no hexadecimal']) {
  test('configuración inválida rechaza ingreso y sesiones: '+modo, () => {
    const e=entorno(), b=e.entrar().boleto;
    if(modo==='sin sesión')delete e.props.SECRETO_SESION;
    if(modo==='sin destinos')delete e.props.SECRETO_BOLETOS;
    if(modo==='corta')e.props.SECRETO_SESION='sintetica';
    if(modo==='espacios')e.props.SECRETO_SESION=' '.repeat(64);
    if(modo==='idénticas')e.props.SECRETO_SESION=e.props.SECRETO_BOLETOS;
    if(modo==='no hexadecimal')e.props.SECRETO_BOLETOS='z'.repeat(64);
    assert.equal(e.entrar().ok,false);e.rechaza(b);
  });
}
