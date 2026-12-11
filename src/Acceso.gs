var MAX_INTENTOS = 5;
var MINUTOS_BLOQUEO = 15;
var MAX_LARGO_USUARIO = 64;

function _debeBloquear(intentos) {
  return intentos >= MAX_INTENTOS;
}

// Los celulares ponen mayúscula inicial y a veces un espacio al final. Una
// persona también entra con su alias de CURP (gago99); el usuario manda si
// ambos coinciden, y lo que se devuelve es siempre la fila con su usuario.
function _buscarUsuario(filas, nombreUsuario) {
  var buscado = String(nombreUsuario || '').trim().toLowerCase();
  if (!buscado) return null;
  for (var i = 0; i < filas.length; i++) {
    if (String(filas[i].usuario).trim().toLowerCase() === buscado) return filas[i];
  }
  for (var j = 0; j < filas.length; j++) {
    if (String(filas[j].alias || '').trim().toLowerCase() === buscado) return filas[j];
  }
  return null;
}

// Lo que sale al navegador: nunca sal ni huella.
function _cuentaPublica(fila) {
  return { usuario: fila.usuario, nombre: fila.nombre, coordinacion_id: fila.coordinacion_id,
           rol: rolDeCuenta(fila), unidad_id: String(fila.unidad_id || '') };
}

// Devuelve siempre el mismo error, sin distinguir entre usuario inexistente,
// inactivo y contraseña equivocada: distinguirlos permitiría averiguar qué
// cuentas existen probando nombres.
function _resultadoAcceso(fila, contrasena) {
  var generico = { ok: false, code: 'CREDENCIALES_INVALIDAS',
                   message: 'Usuario o contraseña incorrectos.' };
  if (!fila) return generico;
  if (!esVerdadero(fila.activo)) return generico;
  if (!cuentaConRolValido(fila)) return generico;
  if (!verificarContrasena(contrasena, fila.sal, fila.huella)) return generico;
  return { ok: true, usuario: _cuentaPublica(fila) };
}

// --- Cierre de sesiones por cuenta ------------------------------------------
// El boleto del portal no guarda estado en el servidor, así que no se puede
// anular uno solo. Sí se puede anular TODOS los de una cuenta: la columna
// `sesiones_desde` de USUARIOS (milisegundos) dice desde cuándo valen sus
// boletos. Uno emitido antes deja de entrar aunque su firma sea buena y le
// falten días para vencer. Sin columna o con la celda vacía no cambia nada.
//
// Las sesiones v2 guardan emisión explícita. La deducción se conserva solo
// para los consumidores puros de este helper; la frontera criptográfica no
// admite boletos antiguos.

function emisionDeBoletoPortal(verificado) {
  if (verificado && typeof verificado.emitido === 'number') return verificado.emitido;
  return Number(verificado && verificado.vence) - VIDA_BOLETO_PORTAL_DIAS * 86400000;
}

function sesionesDesde(fila) {
  var n = Number(fila && fila.sesiones_desde);
  return n > 0 ? n : 0;
}

// Ante la duda se rechaza: un boleto sin vencimiento legible no entra a una
// cuenta que tiene cierre.
function sesionRevocada(verificado, fila) {
  var desde = sesionesDesde(fila);
  if (!desde) return false;
  // También invalida una sesión emitida en el mismo milisegundo del cierre.
  return !(emisionDeBoletoPortal(verificado) > desde);
}

function marcarCierreDeSesiones(fila, ahora) {
  fila.sesiones_desde = Number(ahora);
  return fila;
}

// Un boleto bien firmado no basta: la cuenta tiene que seguir activa y seguir
// siendo de la misma coordinación. Es la forma de dejar fuera a alguien sin
// esperar a que venza su boleto de 30 días.
// Ojo: USUARIOS se lee con la caché de leerCatalogo (30 min). Una baja surte
// efecto al vencer la caché, o de inmediato con invalidarCatalogo('USUARIOS')
// desde el editor.
function _cuentaDelBoleto(verificado, filas) {
  if (!verificado.ok) return verificado;
  var invalido = { ok: false, code: 'BOLETO_INVALIDO',
                   message: 'El acceso no es válido. Vuelva a entrar.' };
  var fila = _buscarUsuario(filas, verificado.usuario);
  if (!fila || !esVerdadero(fila.activo) || !cuentaConRolValido(fila)) return invalido;
  if (fila.coordinacion_id !== verificado.coordinacion_id) return invalido;
  if (sesionRevocada(verificado, fila)) return invalido;
  return { ok: true, usuario: _cuentaPublica(fila) };
}

function _claveIntentos(usuario) {
  return 'intentos:' + String(usuario || '').trim().toLowerCase();
}

function iniciarSesion(nombreUsuario, contrasena) {
  var secreto;
  try { secreto = secretoDeSesion(); } catch (e) { return _errorConfiguracionSesion(); }
  // CacheService no acepta claves de más de 250 caracteres; ningún usuario
  // real pasa de 30.
  if (String(nombreUsuario || '').length > MAX_LARGO_USUARIO) return _resultadoAcceso(null, '');
  var cache = CacheService.getScriptCache();
  var fila = _buscarUsuario(leerCatalogo(HOJAS.USUARIOS), nombreUsuario);
  // Los intentos se cuentan por cuenta, no por lo tecleado: alternar alias y
  // usuario no debe duplicar los intentos permitidos.
  var claveIntentos = _claveIntentos(fila ? fila.usuario : nombreUsuario);
  var intentos = parseInt(cache.get(claveIntentos) || '0', 10);

  if (_debeBloquear(intentos)) {
    return { ok: false, code: 'USUARIO_BLOQUEADO',
             message: 'Demasiados intentos. Espere ' + MINUTOS_BLOQUEO + ' minutos.' };
  }

  var r = _resultadoAcceso(fila, contrasena);
  if (!r.ok) {
    cache.put(claveIntentos, String(intentos + 1), MINUTOS_BLOQUEO * 60);
    // Solo cuentas que existen: lo que teclea un desconocido no llega a la hoja
    // ni puede llenarla.
    if (fila && _debeBloquear(intentos + 1)) registrarEvento(fila.usuario, 'BLOQUEO', '');
    return r;
  }

  cache.remove(claveIntentos);
  var ahora = Date.now();
  if (sesionesDesde(fila) && ahora <= sesionesDesde(fila)) {
    return { ok: false, code: 'BOLETO_INVALIDO', message: 'Vuelva a iniciar sesión.' };
  }
  var boleto = emitirSesionPortal(r.usuario.usuario, r.usuario.coordinacion_id, ahora, secreto);
  registrarEvento(r.usuario.usuario, 'INGRESO', r.usuario.coordinacion_id);
  return { ok: true, boleto: boleto, usuario: r.usuario };
}

function usuarioDeBoleto(boleto) {
  var verificado = autenticarSesionPortal(boleto);
  if (!verificado.ok) return verificado;
  return _cuentaDelBoleto(verificado, leerCatalogo(HOJAS.USUARIOS));
}

function _errorConfiguracionSesion() {
  return { ok: false, code: 'CONFIGURACION_CRIPTOGRAFICA_INVALIDA',
           message: 'El acceso no está disponible. Contacte a la administración.' };
}

function autenticarSesionPortal(boleto) {
  var secreto;
  try { secreto = secretoDeSesion(); } catch (e) { return _errorConfiguracionSesion(); }
  return verificarSesionPortal(boleto, secreto, Date.now());
}
