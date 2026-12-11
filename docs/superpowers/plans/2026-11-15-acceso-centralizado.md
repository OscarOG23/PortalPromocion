# Acceso institucional centralizado — auditoría y plan para Codex

Fecha: 15/11/2026. Repo: PortalPromocion (PÚBLICO). Sin push ni despliegue hasta que el usuario lo autorice.

## Reglas para quien ejecute
- Solo este repositorio. No tocar hermanos, hojas reales, secretos ni despliegues. No `clasp push/deploy`, no `git push`.
- Nunca escribir IDs, contraseñas, CURP ni el secreto en el repo.
- TDD con datos sintéticos. Suites que deben quedar en verde:
  `node tools/run-tests.js` (107) y `node --test tools/sesiones.test.cjs tools/concurrency-tests.js tools/runtime-tests.js tools/acceso-hojas.test.cjs tools/seguimiento-api.test.cjs tools/seguimiento-modelo.test.cjs`.
- `src/Boleto.gs` es contrato con los hermanos (copia idéntica en cada uno): no cambiar su formato; solo campos opcionales al final, como ya hace con `n`, `r`, `x`.
- Un commit local por tarea. Código legible, comentarios en español como el resto.

## Riesgos comprobados (función y archivo)
1. **Identidad compartida.** `crearCuentasDeCoordinaciones` (Setup.gs) crea una cuenta por coordinación; todos sus integrantes entran con ella y la bitácora solo dice la coordinación. La contraseña es deducible: `contrasenaDeUsuario` = usuario + `26` (Usuarios.gs); las personas usan su fecha de nacimiento (`planDeContrasenasPorFecha`). `Credenciales.gs` usa SHA-256 simple y su propio comentario lo acepta solo para contraseñas con entropía, que ya no es el caso.
2. **Sesión sin estado ni revocación individual.** `iniciarSesion` (Acceso.gs) emite un boleto de 30 días que el navegador guarda en `localStorage` (`web/app.js`, `CLAVE_BOLETO`). El boleto no lleva identificador de sesión; antes de hoy solo se anulaba dando de baja la cuenta, y cambiar la contraseña no sacaba a nadie.
3. **Un solo secreto para todo.** `SECRETO_BOLETOS` firma el boleto del portal y los de todos los destinos, y cada hermano lo tiene (Atención, Actividad Física, Determinantes, SSOP, JS19, Mensual, SIPS, Adicciones). Quien pueda leer las propiedades de cualquier hermano puede fabricar un boleto `portal` de la cuenta ADMIN, porque `_cuentaDelBoleto` solo comprueba que la cuenta exista y coincida la coordinación.
4. **Suplantación invisible.** `contextoComo` (Admin.gs) entrega boletos a nombre de la cuenta vista (`boletoParaDestino`). El hermano no distingue al admin del titular: lo que capture queda atribuido al titular. Solo el portal anota `VER_COMO`.
5. **Bitácora incompleta.** `registrarEvento` (Auditoria.gs) descarta el asiento de `INGRESO` si no obtiene el candado en 100 ms; no se registraban bloqueos ni cierres.
6. **Bloqueo usable como denegación.** `iniciarSesion` cuenta intentos por cuenta en caché; como los usuarios son deducibles, cualquiera puede bloquear a una coordinación 15 minutos con 5 intentos. La lectura y escritura del contador no es atómica.
7. **Acceso directo a la API.** El `/exec` es público por diseño (`doPost`, Api.gs). Comprobado que cada acción vuelve a validar el boleto en el servidor (`usuarioDeBoleto`, `_adminDeBoleto`, `identidadSeguimiento_`); no hay acción que confíe en la cuenta que manda el cliente. Este punto está bien.
8. **Boleto de destino en la URL.** `enlaceDeDestino` lo pone en el enlace; vale 8 horas y se puede reusar desde el historial. Cada hermano crea su propia sesión al recibirlo (p. ej. `entrar` en Atención), así que no hay sesión compartida entre dispositivos; la saturación observada viene de candados (`LockService`) y sondas, ya mitigada en `consultarSondasDeCuentas_`.

## Ya implementado localmente (sin commit, sin despliegue)
- `Acceso.gs`: `emisionDeBoletoPortal`, `sesionesDesde`, `sesionRevocada`, `marcarCierreDeSesiones`; `_cuentaDelBoleto` rechaza boletos emitidos antes de `USUARIOS.sesiones_desde`. Sin columna, nada cambia. Asiento `BLOQUEO` al llegar al límite de intentos (solo cuentas existentes).
- `Auditoria.gs`: acciones `BLOQUEO` y `CERRAR_SESIONES`; `ACCIONES_SIN_ESPERA`.
- `Setup.gs`: `agregarColumnaSesionesDesde()`, `cerrarSesionesDeCuenta(usuario)`; `restablecerContrasena` y `asignarContrasenasPorFechaNacimiento` cierran las sesiones de la cuenta; esquema con `sesiones_desde`.
- `tools/sesiones.test.cjs`: 10 pruebas. Todas las suites en verde.
- Para activarlo en producción (lo decide el usuario): desplegar y correr `agregarColumnaSesionesDesde()` en el editor.

## Arquitectura recomendada (compatible con lo actual)
- **Identidad:** cada persona con cuenta propia (ya existe para nutrición, psicología y promotores). La cuenta de coordinación queda para quien coordina; a mediano plazo, cuentas de persona con rol `COORDINADOR` ligadas a la coordinación.
- **Permisos:** siguen en la hoja DESTINOS (`aplica_a` por coordinación o `ROL:`). El boleto dice quién y para qué destino; cada hermano resuelve el ámbito en su servidor, como hoy.
- **Sesión:** boleto firmado + estado mínimo en servidor: `sesiones_desde` por cuenta (hecho) y, después, identificador de sesión `s` con hoja SESIONES para cerrar un solo dispositivo y ver sesiones abiertas.
- **Secretos:** uno para la sesión del portal (solo en el portal) y otro para los destinos. Así un hermano comprometido no puede fabricar sesiones de admin.
- **Bitácora:** ingresos, bloqueos, cierres, ver-como y emisión de boletos de destino; el boleto de ver-como lleva el campo opcional `a` (admin que actúa) para que el hermano lo registre.

## Tareas priorizadas

### Tarea 1 — Secreto propio para la sesión del portal (fase 2A local)
- Contrato y transición definitivos en «Fase 2A» al final. Sustituye la propuesta anterior de aceptar sesiones heredadas durante 30 días.
- `SECRETO_SESION` exclusivo del portal, sin fallback. `ACEPTAR_SESION_ANTERIOR` no se consulta ni habilita compatibilidad.
- `generarSecretoDeSesion(forzar)` permite crear o rotar sin publicar la clave; la rotación registra `ROTAR_SECRETO`.
- Destinos y sondas conservan `SECRETO_BOLETOS` y el cuerpo de boleto existente byte a byte.

### Tarea 2 — Ver-como identificable y bitácora de emisión
- `Boleto.gs`: admitir `a` como campo opcional más (igual que `r` y `x`) en `emitirBoleto` y devolverlo en `verificarBoleto` como `actor`. Los verificadores viejos lo ignoran.
- `Destinos.gs` / `Admin.gs`: en `contextoComo`, los boletos de destino llevan `a` = usuario del admin.
- `Auditoria.gs`: acción `EMITIR_DESTINO` sin espera, un asiento por `contexto` con la lista de destinos (no uno por destino).
- Entregar en `docs/contrato-boleto-actor.md` el contrato para los hermanos: si llega `actor`, registrar la captura como «admin X a nombre de Y». No modificar los hermanos.
- Pruebas: boleto sin `a` idéntico al actual; con `a`, el verificador viejo lo acepta; `contextoDeCuenta_` normal no lo incluye.

### Tarea 3 — Sesión individual y cierre desde la pantalla
- `Boleto.gs`: campo opcional `s` (identificador de sesión) solo en el boleto `portal`.
- Hoja `SESIONES` (`sesion_id, usuario, creada, ultimo_uso, revocada`); `iniciarSesion` la registra; `_cuentaDelBoleto` rechaza una sesión revocada (lectura con caché corta, 5 min, e invalidación al revocar).
- Acciones nuevas en `ACCIONES_API`: `cerrarSesion` (la propia) y, para ADMIN, `cerrarSesionesDe` (usa `cerrarSesionesDeCuenta`). Botón «Salir» en `web/app.js` que llama a `cerrarSesion` antes de borrar `localStorage`.
- Mitigar la denegación por bloqueo: retardo creciente por cuenta en lugar de bloqueo total, y contador bajo `LockService` con espera de 100 ms.
- Pruebas futuras: tres dispositivos, se cierra uno y los otros dos siguen. Solo se considerarán sesiones v2 sin `s`; la fase 2A rechaza todo boleto anterior al contrato v2.

## Integraciones pendientes (requieren al usuario o a otros repos)
- Desplegar lo ya implementado y agregar la columna en la hoja real.
- Instalar `SECRETO_SESION` en las propiedades del portal (Tarea 1).
- Adoptar el campo `actor` en Atención, SSOP, JS19, Determinantes, Mensual, Actividad Física, SIPS y Adicciones (Tarea 2).
- Decidir si las contraseñas deducibles se sustituyen (decisión explícita del usuario del 21/09 y 26/09); mientras sigan, la revocación ayuda poco contra quien conoce el patrón.

## Fase 2A — contrato y operación posterior autorizada

Esta sección prevalece sobre las instrucciones históricas de transición del documento. El trabajo de esta fase queda local, sin commit, despliegue ni operaciones conectadas. «Ver como» y sesiones individuales quedan fuera de esta fase.

### Contrato final de sesión

La sesión usa `base64url(JSON) + '.' + base64url(HMAC-SHA256(cuerpo, SECRETO_SESION))`, sin relleno. El JSON admite exactamente siete campos:

| Campo | Contrato |
| --- | --- |
| `tipo` | Cadena exacta `sesion_portal` |
| `aud` | Cadena exacta `portalpromocion` |
| `version` | Número entero `2` |
| `usuario` | Identificador de cuenta, cadena no vacía |
| `coordinacion_id` | Identificador de coordinación, cadena no vacía |
| `emitido` | Milisegundos enteros, finitos, no negativos y no futuros |
| `vence` | Milisegundos enteros y finitos; mayor que emisión y hora actual; duración máxima de 30 días |

La firma se comprueba antes de interpretar el cuerpo. Se rechazan campos adicionales (incluidos `rol` y `r`), audiencias o versiones distintas, cuerpos incompletos y firmas incorrectas. No hay claves anteriores admitidas. No se usan los campos `c/u/d/v` de los destinos: aun ante reutilización de claves, los verificadores heredados de destinos rechazan la estructura de sesión.

`usuarioDeBoleto` y `cuentaActualSeguimiento_` usan la misma autenticación criptográfica. Después consultan la cuenta en servidor: activa, rol válido, coordinación coincidente y emisión estrictamente posterior a `sesiones_desde` cuando existe un corte. El rol actual procede exclusivamente del servidor. El cierre también invalida una emisión del mismo milisegundo; un ingreso en ese mismo instante debe reintentarse después.

Se conserva la revocación de Fable y `cerrarSesionesDeCuenta(usuario)`. Los restablecimientos individual, masivo y de una cuenta administrativa existente guardan el corte e invalidan el catálogo. Sin columna se rechaza la operación antes de cambiar contraseñas o declarar sesiones cerradas. La autenticación puede funcionar sin columna, pero la revocación por cuenta **no está activa**. Las peticiones ya autorizadas y en curso no se cancelan retroactivamente. Cambios manuales en la hoja requieren invalidar el catálogo de usuarios; seguimiento lee la cuenta sin caché.

### Propiedades requeridas

- `SECRETO_SESION`: exclusiva del portal, nueva y nunca compartida ni usada históricamente en destinos.
- `SECRETO_BOLETOS`: firma exclusiva de boletos de destinos y sondas; permanece compartida con los ocho destinos existentes.

Ambas deben ser cadenas de 64 caracteres hexadecimales y distintas. Se conserva el formato producido por el generador existente. Ausencia, formato inválido o igualdad de claves bloquean inicio y validación de sesión con `CONFIGURACION_CRIPTOGRAFICA_INVALIDA`, sin divulgar valores ni consultar cuentas. No existe fallback, plazo de gracia ni propiedad que habilite sesiones antiguas. Una clave de destinos histórica con otro formato exigirá migración coordinada antes de habilitar esta versión; no se debe reformatear ni truncar una clave existente.

### Procedimiento de transición

Todas las sesiones anteriores de hasta 30 días, incluidas las administrativas, dejan de autenticar al activar este código, aunque la firma y vencimiento antiguos sean correctos. El navegador recibe un acceso inválido y debe iniciar sesión otra vez. No se espera a su vencimiento y no se vuelve a aceptar la clave compartida para autenticar el portal.

La nueva clave de sesión debe generarse mediante `generarSecretoDeSesion()` en una operación posterior autorizada del editor. Si hay una propiedad previa de origen incierto, usar `generarSecretoDeSesion(true)` para reemplazarla con una clave nueva. El valor no se devuelve, registra ni copia a otros proyectos. La aplicación no puede detectar reutilizaciones históricas de claves que ya no estén en propiedades: generar una nueva es requisito operativo.

`agregarColumnaSesionesDesde()` se ejecutará posteriormente en el editor, solo con autorización para modificar la hoja real. Agrega la columna al final sin desplazar datos. Confirmar el encabezado y la persistencia antes de considerar activa la revocación. No ejecutar el instalador general del proyecto para esta migración. Los restablecimientos y cierres fallarán con una indicación de este paso mientras falte la columna.

### Impacto sobre los ocho destinos

Atención, Actividad Física, Determinantes, SSOP, JS19, Mensual, SIPS y Adicciones no requieren cambios para separar las sesiones del portal. Se conserva byte a byte el contrato heredado de destinos (versión 1 por contrato, sin campo de versión nuevo): `c/u/d/v` y opcionales `n/r/x`; audiencia explícita en `d`, vencimiento en `v`. La clase de boleto se distingue por audiencia: destino concreto o `sonda:<destino>`. La sesión v2 lleva tipo y versión explícitos en un esquema independiente.

Se mantiene la validación local por audiencia exacta; un boleto de un destino no abre otro ni una sonda. Los boletos de destino duran 8 horas y los hermanos administran sus propias sesiones. Revocar una cuenta o rotar la clave del portal no revoca boletos o sesiones ya creados en los hermanos. La clave compartida aún permite falsificar identidades dentro de los destinos si se compromete uno de ellos; esta fase aísla el portal y no elimina ese riesgo entre hermanos.

### Pasos de rotación

- **Portal:** operación autorizada `generarSecretoDeSesion(true)`. Se invalida de inmediato la firma de todas las sesiones anteriores, sin caché de secretos ni aceptación de la clave previa. Los usuarios vuelven a autenticarse; destinos y sondas conservan su clave y sus boletos.
- **Destinos:** operación autorizada y coordinada `generarSecretoDeBoletos(true)` y distribución segura de esa clave únicamente a los ocho verificadores de destinos. No rotar `SECRETO_SESION` como consecuencia automática. Los boletos firmados con la clave anterior dejan de validar al actualizar cada verificador; las sesiones internas ya creadas requieren revocación propia en cada hermano.
- **Compromiso:** retirar o reemplazar inmediatamente la clave afectada; aceptar indisponibilidad antes que mantener una clave comprometida como alternativa. Para destinos, restringir acceso durante la actualización coordinada y revocar sus sesiones internas según su mecanismo. Nunca reutilizar ni restaurar una clave comprometida.

### Orden de despliegue recomendado

1. Autorizar por separado el mantenimiento del portal, propiedades y esquema. Preparar el código de fase 2A en el editor, sin activar aún el nuevo despliegue público.
2. Comprobar de forma privada el formato de `SECRETO_BOLETOS`, sin imprimirla ni copiarla a documentación. Si requiere migración o está comprometida, coordinar la rotación de destinos antes de la activación; esta fase no la ejecuta.
3. Ejecutar `agregarColumnaSesionesDesde()` e invalidar el catálogo de usuarios. Confirmar que la columna se guarda; no presentar revocación activa antes de este paso.
4. Crear una `SECRETO_SESION` nueva con el generador, exclusiva del portal. Prepararla en propiedades no protege el despliegue anterior: mantener la ventana de mantenimiento hasta activar la versión nueva.
5. Activar el despliegue con ambas fronteras (`usuarioDeBoleto` y seguimiento) actualizadas conjuntamente. Retirar accesos a versiones públicas anteriores que aún admitan el secreto compartido. Exigir reautenticación a todos.
6. Con comprobaciones posteriores autorizadas, confirmar inicio nuevo, rechazo de sesión antigua y cierre por cuenta. No se requiere desplegar cambios en los destinos si su clave actual cumple el contrato y no está comprometida.

### Condiciones de reversión segura

Conservar `sesiones_desde`, los cortes y una clave exclusiva válida. Solo regresar a una versión que mantenga la separación, el rechazo de sesiones antiguas y la validación de audiencia/versiones. No volver al despliegue anterior que autentica con `SECRETO_BOLETOS`, no habilitar aceptación heredada y no borrar cortes para recuperar accesos. Si no existe una versión segura, suspender el acceso y corregir hacia adelante. Tras compromiso nunca restaurar claves previas; generar otra nueva y volver a exigir autenticación. La reversión de una rotación de destinos exige coordinación independiente y tampoco puede restaurar una clave comprometida.
