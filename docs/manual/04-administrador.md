# 4. Guía del administrador

[← Volver al índice](README.md)

Un **administrador** es un miembro del equipo de NEONS RUNNING que modera la
plataforma: revisa los pagos de ATH Móvil de todos los eventos, gestiona las
cuentas de ATH Móvil, puede editar, retirar o restaurar cualquier evento y
consulta las cuentas de los usuarios.

El rol de administrador es independiente del de organizador y se suma a lo que
la cuenta ya tenía: un administrador sigue siendo corredor y puede ser también
organizador.

**¿Cómo se obtiene?** Lo asigna el equipo técnico directamente en la base de
datos (ver [4.8](#48-tareas-fuera-de-la-app-equipo-técnico)). No hay forma de
pedirlo desde la app.

## Resumen: qué puede hacer un administrador

| Tarea | Dónde |
| --- | --- |
| [Revisar pagos de ATH Móvil de todos los eventos](#42-revisión-de-pagos) | **Revisión de Pagos** (`/admin/payments`) |
| [Consultar todos los pagos del sitio](#todos-los-pagos) | **Ver Todos los Pagos** (`/admin/payments/history`) |
| [Gestionar las cuentas de ATH Móvil](#43-cuentas-de-ath-móvil) | **Administrar cuentas de ATH Móvil** (`/admin/payments/accounts`) |
| [Editar, retirar o restaurar eventos](#44-moderación-de-eventos) | **Moderación de Eventos** (`/admin/events`) |
| [Gestionar cualquier evento como su organizador](#45-gestionar-cualquier-evento) | Página del evento |
| [Restablecer un resultado descalificado](#46-restablecer-un-resultado-descalificado) | Página del evento → **Resultados revisados** |
| [Corregir un resultado (tiempo, distancia o captura)](#47-corregir-un-resultado) | Perfil del corredor → **Historial de carreras**, o página del evento → **Resultados revisados** |
| [Eliminar un resultado](#eliminar-un-resultado) | Página del evento → **Resultados por revisar** o **Resultados revisados**, o perfil del corredor → **Historial de carreras** |
| [Consultar los usuarios y sus perfiles](#usuarios) | **Usuarios** (`/admin/users`) |
| [Tareas fuera de la app](#48-tareas-fuera-de-la-app-equipo-técnico) | Base de datos, Stripe, correo del equipo |

> **🛠 Nota técnica:** ser administrador es tener una fila en
> `public.platform_admins`. La base de datos lo comprueba con
> `public.is_platform_admin()` y la app con `isPlatformAdmin()` /
> `requireAdmin()` (`lib/auth/session.ts`). Para quien no es administrador,
> las páginas `/admin/*` responden **404**: no revelan que existen.

---

## 4.1 Menú de administración

Con una cuenta de administrador, el menú de la cuenta tiene tres opciones
más: **Revisión de Pagos**, **Moderación de Eventos** y **Usuarios**.

![Menú de la cuenta de un administrador](img/administrador/menu-admin.png)

En **Ajustes** → **Tipo de cuenta** aparece además la tarjeta **Admin**.

![Tipo de cuenta con el rol de administrador](img/administrador/tipo-de-cuenta-admin.png)

### Usuarios

**Para qué sirve:** ver quién tiene cuenta y abrir su perfil.

**Dónde:** menú → **Usuarios** (`/admin/users`).

La tabla muestra, de la cuenta más nueva a la más antigua, el nombre y usuario,
el correo, el teléfono, el contacto de emergencia, el rol, la ciudad y el club, si el perfil es público o privado, la
fecha de registro y el último acceso. El buscador encuentra por nombre, correo,
usuario, ciudad o club, y la lista muestra 50 cuentas por página.

Pulsa un nombre para abrir el perfil. Un administrador puede ver también los
perfiles **privados**, que avisan de ello en la parte superior.

Usa los teléfonos y contactos de emergencia solo para ayudar con una carrera o
una cuenta. Las fechas de nacimiento y las direcciones siguen siendo visibles
solo para su dueño.

> **🛠 Nota técnica:** la lista viene de `admin_list_users()`, que comprueba el
> rol, lee el correo de `auth.users` y solo esas tres columnas de
> `profile_private`, cuyas políticas siguen limitadas a su dueño. Los perfiles privados se abren por la
> política *Platform admins read every profile* de `public.profiles`.

## 4.2 Revisión de pagos

**Para qué sirve:** verificar los pagos de ATH Móvil de **todos** los eventos
en una sola cola. Es imprescindible para los pagos que llegan a cuentas **sin
dueño** (por ejemplo, la de NEONS RUNNING), que los organizadores no pueden
aprobar. También sirve de respaldo si un organizador no revisa sus pagos.

**Dónde:** menú → **Revisión de Pagos** (`/admin/payments`).

![Cola de pagos por ATH Móvil](img/administrador/pagos.png)

Cada pago muestra el evento, el corredor, el monto, la cuenta a la que se
envió (**Enviado a**), la **Referencia**, el **Código en el mensaje** y la
fecha.

1. En la app **ATH Móvil Business** de esa cuenta, busca el pago por su
   referencia, por el código del mensaje o por el monto y el nombre.
2. Si aparece y el monto es correcto, pulsa **Aprobar**. La inscripción se
   confirma y el corredor recibe su número por correo.
3. Si no aparece, pulsa **Rechazar** y confirma con **Rechazar Pago**. El cupo
   se libera y el corredor recibe un correo para pagar de nuevo.

![Confirmación para rechazar un pago](img/administrador/pagos-rechazar.png)

Cuando no queda nada pendiente, la página dice *"No hay pagos pendientes de
revisión"*. Si otra persona ya revisó el pago (por ejemplo, el organizador),
verás *"Alguien ya revisó este pago"*.

> **🛠 Nota técnica:** misma acción que la del organizador,
> `reviewAthMovilPaymentAction` (`lib/ath-movil/review.ts`). Los
> administradores **no** reciben el correo *Pago por ATH Móvil por revisar*;
> revisan desde esta cola.

### Todos los pagos

**Para qué sirve:** comprobar cualquier pago hecho en el sitio, por ejemplo
cuando un corredor pregunta si su pago se recibió.

**Dónde:** **Revisión de Pagos** → **Ver Todos los Pagos**
(`/admin/payments/history`).

La tabla muestra cada inscripción pagada, con tarjeta o ATH Móvil, incluso
las que luego se reembolsaron, se disputaron o se cancelaron. Las
inscripciones que nunca se pagaron no aparecen. Cada fila tiene la fecha y
hora del pago, el corredor, el evento y su número, el método, la referencia
(la de ATH Móvil o el identificador `pi_…` de Stripe), el monto con lo
reembolsado y el estado: **Pagado**, **Reembolso parcial**, **Reembolsado**,
**Cancelado** o **En disputa**.

- **Fechas:** **Últimos 7 Días**, **Últimos 30 Días**, **Este Mes**, **Mes
  Pasado**, **Este Año** o **Todo**, o un rango propio con **Desde** y
  **Hasta**. Las fechas son de Puerto Rico y ambos días cuentan completos.
- **Buscar:** por nombre o correo del corredor, evento, número, referencia
  de ATH Móvil o identificador de Stripe.
- **Método:** todos, solo **Tarjeta** o solo **ATH Móvil**.
- **Ordenar por:** fecha, monto, corredor o evento, en cualquier sentido.
  También se ordena pulsando el encabezado de la columna.

Sobre la tabla, las cifras del rango y los filtros elegidos:

| Cifra | Qué es |
| --- | --- |
| **Ingreso neto** | Total cobrado menos reembolsos y contracargos perdidos. No descuenta las comisiones de Stripe, que la app no guarda. |
| **Total cobrado** | Todo lo que pagaron los corredores, con el número de pagos y el promedio. |
| **Reembolsado** | Lo devuelto por Stripe, en total o en parte, y qué porcentaje del total es. |
| **Disputas abiertas** | Contracargos aún sin decidir (se responden en Stripe), y lo perdido en los ya decididos. El recuadro se marca en rojo si hay alguna abierta. |
| **Cargos por servicio** | El ingreso de la plataforma, solo en pagos conservados (no reembolsados del todo ni perdidos en una disputa). |
| **IVU** y **Donativos** | Igual, solo en pagos conservados. |
| **Tarjeta · ATH Móvil** | Qué parte del total llegó por cada método, con montos y cantidad. |

Arriba de la tabla aparecen además cuántos pagos coinciden y su total. La lista
muestra 50 pagos por página, y la búsqueda, el filtro y el orden quedan en
la dirección, así que una lista filtrada se puede compartir.

> **🛠 Nota técnica:** la lista viene de `admin_list_payments()` y las
> cifras de `admin_payment_kpis()`; las dos comprueban el rol y filtran con
> `admin_payment_matches()`, así que nunca cubren pagos distintos. Un pago es una fila de `registrations` con `paid_at`;
> cancelar la inscripción lo conserva y devolverla a revisión lo borra.

## 4.3 Cuentas de ATH Móvil

**Para qué sirve:** definir a qué cuentas de **ATH Móvil Business** pueden
pagar los corredores. Cada organizador elige una de estas cuentas en el paso
**Inscripciones** del asistente de su evento.

**Dónde:** **Revisión de Pagos** → **Administrar cuentas de ATH Móvil**
(`/admin/payments/accounts`).

![Lista de cuentas de ATH Móvil](img/administrador/cuentas-despues.png)

### Añadir o editar una cuenta

1. Pulsa **Añadir cuenta** (o **Editar** en una existente).
2. Completa:
   - **Nombre**: lo que ven los organizadores al elegir la cuenta (hasta 80
     caracteres).
   - **Path del negocio**: tal como los corredores lo buscan en ATH Móvil,
     por ejemplo `/NeonsRunning`. No puede repetirse.
   - **Dueño** (opcional): el usuario del organizador que tiene esa app de
     negocio. Escríbelo (por ejemplo `@luis-ortiz`), pulsa **Buscar** y
     comprueba el nombre que aparece (*"Se asignará a …"*). El dueño puede
     aprobar los pagos que entren en esa cuenta **para sus propios eventos**.
     Si lo dejas vacío, solo los administradores revisan esos pagos.
   - **Código QR** (opcional): el QR exportado desde ATH Móvil Business (PNG,
     JPG o WebP, hasta 2 MB). Los corredores lo escanean en el paso de pago;
     sin él, buscan el path.
3. Pulsa **Guardar cuenta**.

![Formulario para una nueva cuenta de ATH Móvil](img/administrador/cuenta-nueva.png)

El dueño tiene que ser una cuenta de **organizador**; si no lo es, verás
*"Esa cuenta no es de organizador"*.

### Pagos automáticos (llaves API)

Con las llaves del **Botón de Pago** de ATH Móvil guardadas, los corredores
aprueban el pago en su app y quedan confirmados al instante, sin revisión.
Sin llaves, la cuenta sigue funcionando como siempre (pago a mano y revisión).

1. En la app **ATH Business** de esa cuenta, ve a **Configuración** y copia el
   **token público** y el **token privado**.
2. En la cuenta, pulsa **Añadir Llaves API**, pega los dos tokens y pulsa
   **Guardar Llaves**. La cuenta muestra **Pagos automáticos activos** y el
   final del token público.
3. Si aparece *"Llaves guardadas, pero ATH Móvil las rechazó"*, revisa los
   tokens y guárdalos otra vez.

**Quitar Llaves** vuelve la cuenta al pago a mano. El token privado puede
hacer reembolsos: se guarda solo en el servidor y no se vuelve a mostrar.

> **🛠 Nota técnica:** tabla `ath_movil_account_keys`, solo para el rol de
> servicio. Al guardar se suscriben los webhooks de la cuenta a
> `/api/ath-movil/webhook`. Ver `docs/ath-movil-payment-button.md`.

### Retirar o restaurar una cuenta

Pulsa **Retirar** para dejar de ofrecer una cuenta. Los eventos que la usaban
pasan a aceptar **solo tarjeta** hasta que su organizador elija otra, y los
pagos ya enviados a ella se pueden seguir revisando. **Restaurar** la vuelve a
ofrecer.

> **🛠 Nota técnica:** tabla `ath_movil_accounts` (`label`, `path`,
> `qr_path`, `active`, `owner_id`). Las escrituras pasan por
> `lib/ath-movil/accounts.ts`, y la seguridad a nivel de fila de la tabla
> rechaza a cualquiera que no sea administrador. El dueño se guarda por **id**,
> no por usuario, para que un cambio de usuario entre la búsqueda y el
> guardado no lo redirija. Los QR van al bucket `ath-movil-qr`.

## 4.4 Moderación de eventos

**Para qué sirve:** editar el evento de cualquier organizador, o **retirar**
uno que su organizador ya no puede eliminar porque hay corredores que pagaron.

**Dónde:** menú → **Moderación de Eventos** (`/admin/events`).

![Moderación de eventos](img/administrador/eventos.png)

Arriba eliges entre **Publicados** y **Retirados**, y puedes buscar por
nombre o slug. Cada evento muestra su fecha, su organizador, los
**Corredores pagados**, los **Resultados aceptados** y los **Pagos en
revisión**.

### Editar un evento

Pulsa **Editar Evento**. Se abre el mismo asistente que usa el organizador
(ver la [guía del organizador](03-organizador.md#32-crear-y-publicar-un-evento)),
marcado como **Editando como admin**. Al guardar, el organizador recibe el
correo *"Actualizamos …"* con los pasos que cambiaron. Si cambias la fecha,
la hora o el lugar, los corredores también reciben su aviso.

![Asistente en modo Editando como admin](img/administrador/editar-como-admin.png)

### Retirar un evento

1. Pulsa **Retirar Evento…**.
2. Escribe el **Motivo** (hasta 500 caracteres). Se envía al organizador y
   queda en el registro de moderación.
3. Escribe el **nombre exacto del evento** para confirmar.
4. Pulsa **Retirar Evento**.

![Formulario para retirar un evento](img/administrador/retirar-evento.png)

Qué pasa al retirar un evento:

- Sale del listado, de la búsqueda y de su página, y deja de aceptar
  inscripciones y resultados.
- Sus inscripciones, pagos y resultados aceptados **se conservan**. Los
  corredores mantienen sus resultados en su perfil.
- El organizador recibe *"… fue retirado de NEONS RUNNING"* con tu motivo.
- **Si la carrera aún no se ha corrido, retirarla equivale a cancelarla:**
  los corredores pagados reciben *"… fue cancelado"*. **Los reembolsos no son
  automáticos**: hazlos en Stripe o en ATH Móvil, o coordínalos con el
  organizador. El formulario te lo recuerda con cuántos corredores pagaron.
- Si la carrera ya pasó, solo se oculta; no se escribe a los corredores.

**No se puede retirar** un evento con pagos de ATH Móvil en revisión. Primero
apruébalos o recházalos (el botón **Revisar Pagos** lleva a la cola).

### Restaurar un evento

1. Cambia a **Retirados**. Cada evento muestra cuándo se retiró y el motivo.
2. Pulsa **Restaurar…** y confirma con **Restaurar Evento**.

![Restaurar un evento retirado](img/administrador/restaurar-evento.png)

El evento se publica de nuevo tal como estaba. El organizador recibe *"…
volvió a NEONS RUNNING"* y, si la carrera aún no ha pasado, los corredores
reciben *"Buenas noticias: … va de nuevo"*.

> **🛠 Nota técnica:** `removeEventAction` y `restoreEventAction`
> (`lib/events/moderation.ts`) llaman a `admin_remove_event()` y
> `admin_restore_event()`, que vuelven a comprobar el rol y escriben en
> `event_moderation_log` (evento, nombre, slug, acción, motivo, quién y
> cuándo). Ese registro sobrevive aunque el evento se borre y solo lo leen
> administradores. Retirar pone `events.status = 'removed'`, un estado que
> `save_event()` nunca permite asignar.

## 4.5 Gestionar cualquier evento

En la página de **cualquier** evento, un administrador ve las mismas
secciones privadas que su organizador y puede usar sus herramientas:
**Pagos pendientes**, **Inscripciones** (eliminar, volver a pendiente, envíos
de kits y medallas, exportar CSV), **Resultados por revisar**, **Resultados
revisados** y el **Registro del día de la carrera**. Todo funciona igual que en
la [guía del organizador](03-organizador.md#35-gestionar-las-inscripciones).

## 4.6 Restablecer un resultado descalificado

Cuando un organizador descalifica un resultado, solo un administrador puede
deshacerlo (por ejemplo, si el corredor demuestra que fue un error).

1. Abre la página del evento y ve a **Resultados revisados**.
2. Busca el resultado marcado **Descalificado**; verás el motivo y la fecha.
3. Pulsa **Restablecer**. El resultado y la medalla vuelven al perfil del
   corredor.

![Resultado descalificado con el botón Restablecer](img/administrador/restablecer-resultado.png)

> **🛠 Nota técnica:** `reinstateRaceResultAction`
> (`lib/results/actions.ts`). El botón solo se muestra cuando el componente
> recibe `isAdmin`.

## 4.7 Corregir un resultado

Si se aceptó un resultado por error (una captura equivocada, un tiempo mal
leído, una distancia mal escrita), un administrador puede corregirlo sin
descalificarlo. El resultado y la medalla se quedan en el perfil.

1. Abre el **Historial de carreras** en el perfil del corredor, o
   **Resultados revisados** en la página del evento. Ahí también aparecen
   los resultados descalificados.
2. Pulsa **Editar resultado** en la carrera que quieres corregir.
3. En **Captura**, elige una opción:
   - **Mantenerla**: no cambia.
   - **Eliminarla**: la captura se borra y el resultado se queda sin
     evidencia.
   - **Subir una nueva**: elige la captura correcta; reemplaza a la actual.
4. Corrige el **Tiempo final** y la **Distancia corrida (km)** si hace falta.
   Si dejas la distancia en blanco, el ritmo se calcula con la distancia de
   la carrera (por ejemplo, 10K).
5. Escribe el **Motivo**. Es obligatorio y queda guardado con la corrección.
   El corredor no lo ve.
6. Pulsa **Guardar corrección**.

El perfil, los récords personales y la tabla de resultados del evento se
actualizan enseguida. **No se le envía correo al corredor.** En **Resultados
revisados**, el resultado muestra *Corregido por un administrador* con la
fecha y, si quitaste la captura, *Captura eliminada por un administrador*.

Si otra persona cambió el resultado mientras lo editabas, la app no guarda
tus cambios: recarga la página y vuelve a intentarlo.

### Mover un resultado a otro corredor

Si un corredor envió su resultado desde la cuenta equivocada (por ejemplo,
la de un amigo inscrito en la misma carrera) y ya se aceptó, puedes moverlo
al corredor que de verdad corrió.

1. Abre **Editar resultado** como arriba.
2. En **Corredor**, pulsa **Mover a otro corredor**.
3. Busca por nombre o dorsal y elige al corredor. Solo aparecen los
   corredores con pago de ese mismo evento que no tienen un resultado
   revisado.
4. Si el corredor se inscribió en otra distancia, verás un aviso: el
   resultado pasará a esa distancia. Revisa el **Tiempo final** y la
   **Distancia corrida (km)**.
5. Escribe el **Motivo** y pulsa **Guardar corrección**.

Al guardar:

- El resultado, la captura y la medalla pasan al corredor elegido.
- Si ese corredor tenía un envío pendiente o rechazado, se reemplaza.
- El primer corredor se queda sin resultado y puede enviar el suyo.
- **No se le envía correo a nadie.**

No se puede mover un resultado si:

- la medalla de ese resultado ya se envió o se recogió;
- el corredor elegido ya tiene un resultado aceptado o descalificado;
- el resultado está descalificado (restablécelo primero).

> **🛠 Nota técnica:** la búsqueda es `searchMoveTargetsAction`, que llama a
> `public.admin_result_move_targets()`. El movimiento es el parámetro
> `p_move_to_registration` de `public.admin_correct_race_result()`; queda en
> `race_result_corrections` con `old_runner_id` y `new_runner_id`. La captura
> se copia a la carpeta del nuevo corredor antes de guardar y la original se
> borra después.

> **🛠 Nota técnica:** `correctRaceResultAction` y
> `prepareEvidenceUploadAction` (`lib/results/corrections.ts`), que llaman a
> `public.admin_correct_race_result()`. Cada corrección queda en
> `public.race_result_corrections` (valores anteriores y nuevos, quién la
> hizo y por qué). La captura reemplazada o eliminada se borra del bucket
> `race-evidence` al guardar; si eso falla, la limpieza diaria
> (`/api/cron/evidence-sweep`) la borra. Una captura nueva se sube con una
> URL firmada a la carpeta del corredor.

### Eliminar un resultado

Si un resultado nunca debió enviarse (una prueba, un duplicado, una carrera
que no es de este evento), puedes eliminarlo del todo, en cualquier estado:
pendiente de revisión, rechazado, aceptado o descalificado. A diferencia de
rechazarlo o descalificarlo, **no se le envía correo a nadie** y el corredor
no queda bloqueado.

Si solo la captura está mal, no elimines el resultado: usa **Editar
resultado** y elige **Eliminarla** o **Subir una nueva**.

1. Busca el resultado en la página del evento (**Resultados por revisar** o
   **Resultados revisados**) o, si está aceptado, en el **Historial de
   carreras** del perfil del corredor.
2. Pulsa **Eliminar resultado**.
3. Escribe el **Motivo**. Es obligatorio y queda en el registro de
   eliminaciones. El corredor no lo ve.
4. Pulsa **Eliminar resultado** para confirmar.

Al eliminar:

- El resultado y su captura se borran. Si estaba aceptado, sale del perfil
  y de la tabla de resultados, y la medalla con él.
- El corredor se queda sin resultado en ese evento y puede enviar uno nuevo,
  aunque el eliminado estuviera descalificado.
- **No se puede deshacer.** Las correcciones que tenía ese resultado también
  se borran.

No se puede eliminar un resultado aceptado si su medalla ya se envió o se
recogió; descalifícalo.

Si otra persona cambió el resultado mientras tenías la ventana abierta, la
app no lo elimina: revisa la página, que se actualiza, y vuelve a intentarlo.

> **🛠 Nota técnica:** `deleteRaceResultAction`
> (`lib/results/corrections.ts`), que llama a
> `public.admin_delete_race_result()`. Cada eliminación queda en
> `public.race_result_deletions` (el resultado como estaba, quién lo eliminó
> y por qué). La captura se borra del bucket `race-evidence` al eliminar; si
> eso falla, la limpieza diaria (`/api/cron/evidence-sweep`) la borra.

## 4.8 Tareas fuera de la app (equipo técnico)

Estas tareas no tienen pantalla en la app. Se hacen en la base de datos
(Supabase → SQL Editor), en Stripe o en la bandeja del equipo. Las consultas
de SQL de abajo usan el **usuario** (`handle`) de la persona, que aparece en
la dirección de su perfil público.

### Activar o quitar el rol de organizador

Cuando alguien pide acceso de organizador (llega por el formulario de
contacto):

```sql
-- Activar
update public.profiles set account_type = 'organizer' where handle = 'luis-ortiz';

-- Quitar
update public.profiles set account_type = 'runner' where handle = 'luis-ortiz';
```

Al quitar el rol, sus eventos siguen publicados, pero el organizador ya no
puede crear ni editar eventos.

### Dar o quitar el rol de administrador

```sql
-- Dar
insert into public.platform_admins (user_id)
select id from public.profiles where handle = 'equipo-neons';

-- Quitar
delete from public.platform_admins
where user_id = (select id from public.profiles where handle = 'equipo-neons');
```

### Solicitudes de borrado de cuenta

Cuando un corredor pide borrar su cuenta desde **Ajustes**, el equipo recibe
el correo *"Solicitud de borrado de cuenta: nombre"*. Si la retira, llega
*"Solicitud de borrado retirada"*. Para ver las pendientes:

```sql
select p.handle, p.full_name, r.requested_at, r.team_notified_at
from public.account_deletion_requests r
join public.profiles p on p.id = r.user_id
order by r.requested_at;
```

El borrado se hace **a mano y a propósito**. Borrar el usuario de
autenticación borraría en cascada sus inscripciones, y una inscripción pagada
es un registro de pago que hay que conservar (y quizá un reembolso
pendiente). Decide por cuenta qué se borra y qué se anonimiza, según la
política de privacidad, y **elimina la fila de `account_deletion_requests`**
al terminar.

### Reembolsos

| Método | Dónde se hace | Qué registra la app |
| --- | --- | --- |
| **Tarjeta** | Panel de **Stripe** | El webhook guarda el monto reembolsado (lo ves en **Corredores removidos**). Un reembolso **total** (o una disputa que gana el corredor) **cancela la inscripción sola**, salvo que ya tenga un resultado aceptado o descalificado. Los parciales no cambian la inscripción. La app **no** escribe al corredor: avísale tú. |
| **PayPal** | Cuenta **PayPal Business** de la plataforma (Actividad → el pago → *Reembolsar*) | Igual que con tarjeta: el webhook de PayPal guarda el monto reembolsado, y un reembolso **total**, una reversión o una disputa que pierde la plataforma **cancela la inscripción sola**. Las disputas se responden en el *Centro de resoluciones* de PayPal. La app **no** escribe al corredor: avísale tú. |
| **ATH Móvil** | App **ATH Móvil Business** | Nada: en **Corredores removidos** aparece como *No registrado*. |

### Mensajes de contacto

El formulario de **Contacto** envía cada mensaje a la bandeja `CONTACT_EMAIL`
(o al remitente de Brevo si no está configurada), con *Reply-To* del
remitente. Los correos del equipo sobre borrado de cuentas van a la misma
bandeja.

### Registro de moderación

```sql
select created_at, action, event_name, reason
from public.event_moderation_log
order by created_at desc;
```

## Correos que recibe el administrador

Como administrador, ninguno. Los avisos para el equipo (contacto y borrado de
cuentas) llegan a la bandeja del equipo, no a la cuenta del administrador.
Como corredor u organizador recibe los correos de esos roles.

---

[← Guía del organizador](03-organizador.md) · [Índice](README.md) · [Guía del visitante →](05-visitante.md)
