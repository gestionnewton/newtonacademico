// app.js - Protección de Ruta

    async function checkSession() {
        // Verificamos si hay un usuario conectado
        const { data: { session } } = await supabaseClient.auth.getSession();

        if (!session) {
            // Si no hay sesión, lo mandamos al login inmediatamente
            window.location.href = 'login.html';
        } else {
            // Si hay sesión, cargamos los datos del usuario
            cargarDatosUsuario(session.user);
        }
    }

    //==============================================================
    

    // Función extra para que el usuario sepa en qué pestaña está (UI/UX)
    function actualizarEstadoSidebar(sectionId) {
        document.querySelectorAll('.nav-links a').forEach(link => {
            link.classList.remove('active');
            // Si el onclick contiene el ID de la sección, le ponemos la clase active
            if (link.getAttribute('onclick')?.includes(sectionId)) {
                link.classList.add('active');
            }
        });
    }


//=======================================================================
function inicializarFechaReporte() {
    const inputFecha = document.getElementById('rep-fecha-busqueda');
    if (inputFecha && !inputFecha.value) {
        const hoy = new Date();
        const offset = hoy.getTimezoneOffset();
        const hoyLocal = new Date(hoy.getTime() - (offset * 60 * 1000));
        inputFecha.value = hoyLocal.toISOString().split('T')[0];
    }
}


    //================================================================
    let html5QrCode;

    // --- CONFIGURACIÓN DE AUDIO (Videojuego Style) ---
    // Éxito: Sonido de moneda/punto ganado
    const soundSuccess = new Audio('./assets/sounds/beep-registrado.mp3'); 
    // Error: Sonido de "Buzzer" o error clásico
    const soundError = new Audio('./assets/sounds/Sonido-ErrorDeRegistro.mp3');

    function playSuccessSound() {
        soundSuccess.currentTime = 0;
        soundSuccess.volume = 0.6;
        // Las políticas de los navegadores requieren un catch para el método play()
        soundSuccess.play().catch(e => console.warn("Audio bloqueado o no disponible"));
    }

    function playErrorSound() {
        soundError.currentTime = 0;
        soundError.volume = 0.6;
        soundError.play().catch(e => console.warn("Audio bloqueado o no disponible"));
    }


    async function iniciarEscaneo() {
        html5QrCode = new Html5Qrcode("reader");
        const config = { fps: 10, qrbox: { width: 250, height: 250 } };

        try {
            await html5QrCode.start({ facingMode: "environment" }, config, onScanSuccess);
            document.getElementById('asistencia-resultado').style.display = "none";
        } catch (err) {
            alert("Error al abrir cámara: " + err);
        }
    }

    async function onScanSuccess(decodedText) {
        // decodedText contiene el auth_id (UUID)
        detenerEscaneo(); // Pausamos para procesar
        await procesarAsistencia(decodedText);
    }

    function detenerEscaneo() {
        if (html5QrCode) {
            html5QrCode.stop().catch(err => console.error(err));
        }
    }

    async function procesarAsistencia(uuid) {
        const resDiv = document.getElementById('asistencia-resultado');
        
        try {
            // 1. CONSULTA UNIFICADA: Traemos todo en un solo viaje a la DB
            // Traemos usuario + su id_est + su nivel/grado actual de la matrícula
            const { data: u, error: errU } = await supabaseClient
                .from('usuarios')
                .select(`
                    id_usu, nombre_completo, usuario, id_rol, activo,
                    estudiantes (
                        id_est,
                        matriculas (
                            secciones ( nivel, grado )
                        )
                    )
                `)
                .eq('auth_id', uuid)
                .single();

            if (errU || !u) throw new Error("Usuario no reconocido.");
            if (!u.activo) throw new Error("Usuario inactivo.");

            const ahora = new Date();
            const hoy = ahora.toISOString().split('T')[0];
            const horaActualStr = ahora.toLocaleTimeString('it-IT');

            // 2. Verificar asistencia del día
            const { data: asistenciaExistente } = await supabaseClient
                .from('asistencia')
                .select('*')
                .eq('user_auth_id', uuid)
                .eq('fecha', hoy)
                .maybeSingle();

            if (asistenciaExistente && asistenciaExistente.hora_salida) {
                throw new Error("Ya registró ingreso y salida por hoy.");
            }

            // Extraemos la info académica de la consulta unificada para evitar más await
            const infoAcademica = u.estudiantes?.[0]?.matriculas?.[0]?.secciones || null;

            if (!asistenciaExistente) {
                // Buscamos horario (Ahora esta función será más rápida porque ya tenemos la info)
                const horario = await obtenerHorarioOptimizado(u.id_rol, infoAcademica);
                
                let estadoAsis = 'PRESENTE';
                let minutosRetraso = 0;

                if (horario) {
                    const [hEntrada, mEntrada] = horario.hora_entrada.split(':').map(Number);
                    const limiteEntrada = new Date(ahora);
                    limiteEntrada.setHours(hEntrada, mEntrada + horario.tolerancia_minutos, 0);

                    if (ahora > limiteEntrada) {
                        estadoAsis = 'TARDANZA';
                        const horaBase = new Date(ahora);
                        horaBase.setHours(hEntrada, mEntrada, 0);
                        minutosRetraso = Math.floor((ahora - horaBase) / (1000 * 60));
                    }
                }

                // REGISTRO DE INGRESO
                const { error: errIns } = await supabaseClient
                    .from('asistencia')
                    .insert([{
                        user_auth_id: uuid,
                        fecha: hoy,
                        hora_ingreso: horaActualStr,
                        estado: estadoAsis,
                        minutos_tardanza: minutosRetraso,
                        id_usu_registro: (await supabaseClient.auth.getUser()).data.user.id
                    }]);

                if (errIns) throw errIns;

                // --- FEEDBACK INSTANTÁNEO ---
                playSuccessSound(); 
                const msg = estadoAsis === 'TARDANZA' ? `TARDANZA (${minutosRetraso} min)` : "¡A TIEMPO!";
                mostrarFeedback(u.nombre_completo, `INGRESO: ${horaActualStr} - ${msg}`, "green");

            } else {
                // REGISTRO DE SALIDA
                const { error: errUpd } = await supabaseClient
                    .from('asistencia')
                    .update({ hora_salida: horaActualStr })
                    .eq('id_asistencia', asistenciaExistente.id_asistencia);

                if (errUpd) throw errUpd;

                // --- FEEDBACK INSTANTÁNEO ---
                playSuccessSound();
                mostrarFeedback(u.nombre_completo, `SALIDA: ${horaActualStr}`, "blue");
            }

            // Tareas en segundo plano (No bloquean el sonido ni el mensaje)
            cargarAsistenciasRecientes();

        } catch (err) {
            playErrorSound();
            console.error("Error:", err.message);
            mostrarFeedback("Error", err.message, "red");
        } finally {
            setTimeout(iniciarEscaneo, 3000);
        }
    }

    // Función auxiliar rápida que ya no consulta la base de datos de estudiantes
    async function obtenerHorarioOptimizado(idRol, infoAcademica) {
        const hoy = new Date().toISOString().split('T')[0];
        const { data: horarios } = await supabaseClient
            .from('config_horarios')
            .select('*')
            .eq('activo', true)
            .lte('fecha_inicio', hoy)
            .order('fecha_inicio', { ascending: false });

        if (!horarios) return null;

        return horarios.find(h => {
            if (h.tipo_grupo === 'ROL') return h.valor_grupo.roles.includes(idRol);
            if (h.tipo_grupo === 'GRADO_NIVEL' && infoAcademica) {
                return h.valor_grupo.nivel === infoAcademica.nivel && 
                    h.valor_grupo.grados.includes(infoAcademica.grado);
            }
            return false;
        });
    }

    function mostrarFeedback(nombre, mensaje, color) {
        const resDiv = document.getElementById('asistencia-resultado');
        resDiv.style.display = "block";
        resDiv.style.backgroundColor = color === "green" ? "#d4edda" : (color === "red" ? "#f8d7da" : "#fff3cd");
        resDiv.style.color = color === "green" ? "#155724" : (color === "red" ? "#721c24" : "#856404");
        document.getElementById('asig-res-nombre').innerText = nombre;
        document.getElementById('asig-res-msg').innerText = mensaje;
    }

    async function cargarAsistenciasRecientes() {
        const tbody = document.getElementById('tbody-asistencias-recientes');
        if (!tbody) return;

        const hoy = new Date().toISOString().split('T')[0];

        try {
            const { data: asistencias, error } = await supabaseClient
                .from('asistencia')
                .select(`
                    id_asistencia,
                    hora_ingreso,
                    hora_salida,
                    estado,
                    usuarios!user_auth_id ( nombre_completo )
                `)
                .eq('fecha', hoy)
                .order('id_asistencia', { ascending: false })
                .limit(10); // Mostramos los últimos 10

            if (error) throw error;

            let html = '';
            asistencias.forEach(a => {
                const nombre = a.usuarios?.nombre_completo || 'Desconocido';
                const salida = a.hora_salida || '---';
                
                html += `
                    <tr>
                        <td><strong>${nombre}</strong></td>
                        <td>${a.hora_ingreso}</td>
                        <td>${salida}</td>
                        <td><span class="badge-success" style="padding: 2px 6px; font-size: 0.75rem;">${a.estado}</span></td>
                    </tr>`;
            });

            tbody.innerHTML = html || '<tr><td colspan="4" style="text-align:center;">No hay registros hoy.</td></tr>';

        } catch (err) {
            console.error("Error al cargar asistencias recientes:", err.message);
        }
        actualizarContadoresAsistencia();
    }

    async function actualizarContadoresAsistencia() {
        const hoy = new Date().toISOString().split('T')[0];

        try {
            // Consultamos las asistencias de hoy junto con el rol del usuario
            const { data, error } = await supabaseClient
                .from('asistencia')
                .select(`
                    user_auth_id,
                    usuarios!user_auth_id ( id_rol )
                `)
                .eq('fecha', hoy);

            if (error) throw error;

            // Contamos según el id_rol (4 para Docentes, 6 para Estudiantes)
            let totalEstudiantes = 0;
            let totalDocentes = 0;

            data.forEach(asig => {
                const rol = asig.usuarios?.id_rol;
                if (rol === 6) totalEstudiantes++;
                if (rol === 4) totalDocentes++;
            });

            // Actualizamos los números en la interfaz con una pequeña animación (opcional)
            document.getElementById('count-estudiantes').innerText = totalEstudiantes;
            document.getElementById('count-docentes').innerText = totalDocentes;

        } catch (err) {
            console.error("Error en contadores:", err.message);
        }
    }





    //====================================================================
    async function cargarAniosMigracion() {
        // Identificamos ambos selectores
        const selectReg = document.getElementById('select-anio-migrar');
        const selectLista = document.getElementById('select-anio-migrar-lista');
        
        // Creamos un array con los que existan en el DOM para procesarlos
        const selects = [selectReg, selectLista].filter(s => s !== null);
        
        if (selects.length === 0) return;

        // Traemos los años ordenados por creación
        const { data, error } = await supabaseClient
            .from('anio_academico')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            console.error("Error al cargar años académicos:", error.message);
            return;
        }

        // Llenamos cada selector encontrado
        selects.forEach(select => {
            select.innerHTML = '<option value="">Seleccionar Año...</option>';
            
            data.forEach(anio => {
                const option = document.createElement('option');
                option.value = anio.id_anio;
                option.textContent = anio.nombre;
                
                if (anio.estado === 'ACTIVO') {
                    option.selected = true;
                }
                
                select.appendChild(option);
            });
        });
    }

    // Mantener el listener para la carga inicial
    document.addEventListener('DOMContentLoaded', cargarAniosMigracion);



    //JUSTIFICACIONES=====================================0
    // 1. Manejo de Pestañas internas de Asistencia
    function openAsistenciaTab(tabId) {
        document.querySelectorAll('.asis-tab-content').forEach(t => t.style.display = 'none');
        document.querySelectorAll('.tab-btn-asis').forEach(b => b.classList.remove('active'));
        
        document.getElementById('asis-' + tabId).style.display = 'block';
        event.currentTarget.classList.add('active');
    }

    

    // 3. Guardar Justificación y Actualizar Asistencia
    async function guardarJustificacion() {
        const idEst = document.getElementById('just-id-est-hidden').value;
        if (!idEst) return alert("Por favor, selecciona un estudiante de la lista.");

        const fecha = document.getElementById('just-fecha').value;
        const tipo = document.getElementById('just-tipo').value;
        const motivo = document.getElementById('just-motivo').value;

        try {
            // A. Insertar en tabla de justificaciones
            const { error: errJust } = await supabaseClient
                .from('justificaciones')
                .insert([{ id_est: idEst, fecha: fecha, tipo: tipo, motivo: motivo }]);

            if (errJust) throw errJust;

            // B. Actualizar la tabla de asistencia (Importante para que salga en el reporte)
            // Buscamos el auth_id del estudiante para poder marcar su asistencia como JUSTIFICADO
            const { data: estData } = await supabaseClient.from('estudiantes').select('dni').eq('id_est', idEst).single();
            const { data: usuData } = await supabaseClient.from('usuarios').select('auth_id').eq('usuario', estData.dni).single();

            if (usuData && usuData.auth_id) {
                // Upsert: Si ya existe la falta la actualiza, si no, la crea como justificativa
                await supabaseClient
                    .from('asistencia')
                    .upsert({ 
                        user_auth_id: usuData.auth_id, 
                        fecha: fecha, 
                        estado: 'JUSTIFICADO',
                        observacion: motivo 
                    }, { onConflict: 'user_auth_id, fecha' });
            }

            alert("Justificación registrada y asistencia actualizada.");
            document.getElementById('form-justificacion').reset();

        } catch (err) {
            alert("Error: " + err.message);
        }
    }


    let listaEstudiantesActivos = []; // Variable global para el buscador

    // 1. Cargar la lista en memoria al abrir la pestaña
    async function cargarEstudiantesActivosJust() {
        const input = document.getElementById('just-search-input');
        input.value = ''; // Limpiar búsqueda previa
        document.getElementById('just-id-est-hidden').value = '';

        try {
            const { data, error } = await supabaseClient
                .from('matriculas')
                .select('estudiantes(id_est, apellido_paterno, apellido_materno, nombres)')
                .eq('estado', 'ACTIVO');

            if (error) throw error;

            // Guardar y formatear
            listaEstudiantesActivos = data.map(m => ({
                id: m.estudiantes.id_est,
                nombre: `${m.estudiantes.apellido_paterno} ${m.estudiantes.apellido_materno}, ${m.estudiantes.nombres}`.toUpperCase()
            })).sort((a, b) => a.nombre.localeCompare(b.nombre));

        } catch (err) {
            console.error("Error cargando estudiantes:", err);
        }
    }

    
    function filtrarEstudiantesJust(busqueda) {
        const listaHtml = document.getElementById('just-results-list');
        const btnClear = document.getElementById('btn-clear-just');
        
        // Muestra la X solo si hay texto
        if (busqueda.length > 0) {
            btnClear.style.display = 'flex'; // Usamos flex para centrar el icono
        } else {
            btnClear.style.display = 'none';
            listaHtml.style.display = 'none';
            return;
        }

        if (busqueda.length < 2) {
            listaHtml.style.display = 'none';
            return;
        }

        // Filtrado en la variable global listaEstudiantesActivos
        const filtrados = listaEstudiantesActivos.filter(e => 
            e.nombre.includes(busqueda.toUpperCase())
        );

        if (filtrados.length > 0) {
            listaHtml.innerHTML = filtrados.map(e => `
                <div class="search-item" onclick="seleccionarEstudianteJust(${e.id}, '${e.nombre}')">
                    ${e.nombre}
                </div>
            `).join('');
            listaHtml.style.display = 'block';
        } else {
            listaHtml.innerHTML = '<div class="search-item" style="color:#94a3b8;">No se encontraron resultados</div>';
            listaHtml.style.display = 'block';
        }
    }

    function limpiarBuscadorJust() {
        document.getElementById('just-search-input').value = '';
        document.getElementById('just-id-est-hidden').value = '';
        document.getElementById('just-results-list').style.display = 'none';
        document.getElementById('btn-clear-just').style.display = 'none';
        document.getElementById('just-search-input').focus();
    }

    function seleccionarEstudianteJust(id, nombre) {
        document.getElementById('just-search-input').value = nombre;
        document.getElementById('just-id-est-hidden').value = id;
        document.getElementById('just-results-list').style.display = 'none';
        // Mantenemos la X visible por si quiere cambiar de opinión
        document.getElementById('btn-clear-just').style.display = 'flex'; 
    }







    // Esta función se ejecuta apenas carga la página
    checkSession();

    // Vincular el botón de cerrar sesión
    document.getElementById('btn-logout').addEventListener('click', (e) => {
        e.preventDefault();
        logout(); // Función que definimos en auth.js
    });



    //============================================
    //NAVEGACIÓN DE SUB-PESTAÑAS
    function openSubTab(subTabName) {
        document.querySelectorAll('.sub-config-content').forEach(c => c.style.display = 'none');
        document.querySelectorAll('.sub-tab-btn').forEach(b => b.classList.remove('active'));
        
        document.getElementById('sub-tab-' + subTabName).style.display = 'block';
        event.currentTarget.classList.add('active');
    }

    //============================================
    async function cargarVistaSecciones() {
        const container = document.getElementById('container-vista-secciones');
        const idAnio = document.getElementById('asig-anio').value;

        if (!idAnio) {
            container.innerHTML = '<p style="color:orange;">Seleccione un Año Académico en la pestaña "Nueva Asignación".</p>';
            return;
        }

        container.innerHTML = 'Cargando asignaciones...';

        try {
            const { data: asignaciones, error } = await supabaseClient
                .from('cursos_asignados')
                .select(`
                    id_asignacion,
                    cursos (nombre_curso),
                    usuarios!cursos_asignados_id_docente_fkey (nombre_completo), 
                    secciones!inner (id_sec, nivel, grado, nombre_sec, id_anio)
                `)
                .eq('secciones.id_anio', idAnio);

            if (error) throw error;

            const agrupado = {};
            asignaciones.forEach(asig => {
                const { nivel, grado, nombre_sec } = asig.secciones;
                if (!agrupado[nivel]) agrupado[nivel] = {};
                if (!agrupado[nivel][grado]) agrupado[nivel][grado] = {};
                if (!agrupado[nivel][grado][nombre_sec]) agrupado[nivel][grado][nombre_sec] = [];
                agrupado[nivel][grado][nombre_sec].push(asig);
            });

            let html = '';
            for (const nivel in agrupado) {
                html += `<h5 style="background:var(--azul-oscuro); color:white; padding:8px; margin-top:15px; border-radius:4px;">${nivel}</h5>`;
                for (const grado in agrupado[nivel]) {
                    html += `
                    <div class="acordeon-item" style="margin-top:5px; border:1px solid #ddd;">
                        <div class="acordeon-header" style="padding:10px; background:#f0f0f0; cursor:pointer; font-weight:bold;" 
                            onclick="const body = this.nextElementSibling; body.style.display = body.style.display === 'block' ? 'none' : 'block'">
                            ${grado} <span style="float:right;">▼</span>
                        </div>
                        <div class="acordeon-body" style="display:none; padding:10px;">`;
                    
                    for (const sec in agrupado[nivel][grado]) {
                        html += `
                        <div style="margin-bottom:12px; padding-left:10px; border-left:3px solid #007bff;">
                            <strong style="color:#333;">Sección: ${sec}</strong>
                            <ul style="margin: 5px 0 0 15px; font-size:0.9rem;">
                                ${agrupado[nivel][grado][sec].map(a => `
                                    <li style="margin-bottom:3px;">
                                        <b>${a.cursos.nombre_curso}</b> - <span style="color:#555;">${a.usuarios.nombre_completo}</span>
                                    </li>
                                `).join('')}
                            </ul>
                        </div>`;
                    }
                    html += `</div></div>`;
                }
            }
            container.innerHTML = html || '<p>No hay cursos asignados para este año.</p>';
        } catch (err) {
            container.innerHTML = '<p style="color:red;">Error: ' + err.message + '</p>';
        }
    }

    async function cargarVistaDocentes() {
        const container = document.getElementById('container-vista-docentes');
        const idAnio = document.getElementById('asig-anio').value;

        if (!idAnio) {
            container.innerHTML = '<p style="color:orange;">Seleccione un Año Académico en la pestaña "Nueva Asignación".</p>';
            return;
        }

        container.innerHTML = 'Cargando carga horaria por docente...';

        try {
            // Consultamos directamente las asignaciones filtradas por año
            // Usamos el nombre de la relación que descubriste: cursos_asignados_id_docente_fkey
            const { data: asignaciones, error } = await supabaseClient
                .from('cursos_asignados')
                .select(`
                    id_asignacion,
                    cursos (nombre_curso),
                    secciones (nivel, grado, nombre_sec),
                    usuarios!cursos_asignados_id_docente_fkey (id_usu, nombre_completo)
                `)
                .eq('id_anio', idAnio);

            if (error) throw error;

            // Agrupamos los datos por Docente en memoria
            const docentesAgrupados = {};

            asignaciones.forEach(asig => {
                const docente = asig.usuarios;
                if (!docente) return; // Por si hay basura en la BD

                if (!docentesAgrupados[docente.id_usu]) {
                    docentesAgrupados[docente.id_usu] = {
                        nombre: docente.nombre_completo,
                        listaAsignaciones: []
                    };
                }
                docentesAgrupados[docente.id_usu].listaAsignaciones.push(asig);
            });

            // Convertimos el objeto en HTML
            let html = '';
            const idsDocentes = Object.keys(docentesAgrupados);

            idsDocentes.forEach(id => {
                const doc = docentesAgrupados[id];
                html += `
                <div class="acordeon-item" style="margin-bottom:10px; border:1px solid #ddd; border-radius:5px;">
                    <div class="acordeon-header" style="padding:12px; background:#f9f9f9; cursor:pointer; display:flex; justify-content:space-between; align-items:center;"
                        onclick="const body = this.nextElementSibling; body.style.display = body.style.display === 'block' ? 'none' : 'block'">
                        <strong>${doc.nombre}</strong>
                        <span style="background:var(--azul-primario); color:white; padding:2px 8px; border-radius:10px; font-size:0.8rem;">
                            ${doc.listaAsignaciones.length} cursos
                        </span>
                    </div>
                    <div class="acordeon-body" style="display:none; padding:15px; background:white;">
                        <table style="width:100%; border-collapse:collapse; font-size:0.85rem;">
                            <thead style="background:#f0f0f0; text-align:left;">
                                <tr>
                                    <th style="padding:8px; border:1px solid #eee;">Curso</th>
                                    <th style="padding:8px; border:1px solid #eee;">Nivel</th>
                                    <th style="padding:8px; border:1px solid #eee;">Grado / Sec</th>
                                    <th style="padding:8px; border:1px solid #eee; text-align:center;">Borrar</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${doc.listaAsignaciones.map(a => `
                                    <tr>
                                        <td style="padding:8px; border:1px solid #eee;">${a.cursos?.nombre_curso || 'N/A'}</td>
                                        <td style="padding:8px; border:1px solid #eee;">${a.secciones?.nivel || 'N/A'}</td>
                                        <td style="padding:8px; border:1px solid #eee;">${a.secciones?.grado || 'N/A'} - ${a.secciones?.nombre_sec || 'N/A'}</td>
                                        <td style="padding:8px; border:1px solid #eee; text-align:center;">
                                            <button class="btn-error btn-sm" onclick="eliminarAsignacion('${a.id_asignacion}')">
                                                <span class="material-symbols-outlined" style="font-size:16px;">delete</span>
                                            </button>
                                        </td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>`;
            });

            container.innerHTML = html || '<p>No se encontraron asignaciones para el año seleccionado.</p>';

        } catch (err) {
            console.error("Error en cargarVistaDocentes:", err);
            container.innerHTML = '<p style="color:red;">Error al procesar la vista: ' + err.message + '</p>';
        }
    }

    //============================================
    // --- FUNCIONES DE CARGA INICIAL PARA SELECTS ---
    // --- CARGA INICIAL DE SELECTS ---
    async function cargarSelectsAsignacion() {
        try {
            // 1. Cargar Años Académicos ACTIVOS
            // Usamos { data, error } para que 'error' sí esté definido
            const { data: anos, error: errAnio } = await supabaseClient
                .from('anio_academico')
                .select('id_anio, nombre')
                .or('estado.eq.ACTIVO,estado.eq.activo');

            if (errAnio) throw errAnio;

            const selAnio = document.getElementById('asig-anio');
            if (selAnio) {
                selAnio.innerHTML = '<option value="">Seleccionar Año Académico</option>' + 
                    (anos || []).map(a => `<option value="${a.id_anio}">${a.nombre}</option>`).join('');
            }

            // 2. Cargar Docentes (Rol 4)
            const { data: docentes, error: errDoc } = await supabaseClient
                .from('usuarios')
                .select('id_usu, nombre_completo')
                .eq('id_rol', 4);

            if (errDoc) throw errDoc;

            const selDoc = document.getElementById('asig-docente');
            if (selDoc) {
                selDoc.innerHTML = '<option value="">Seleccionar Docente</option>' + 
                    (docentes || []).map(d => `<option value="${d.id_usu}">${d.nombre_completo}</option>`).join('');
            }

            // 3. Cargar Cursos
            const { data: cursos, error: errCur } = await supabaseClient
                .from('cursos')
                .select('id_curso, nombre_curso');

            if (errCur) throw errCur;

            const selCur = document.getElementById('asig-curso');
            if (selCur) {
                selCur.innerHTML = '<option value="">Seleccionar Curso</option>' + 
                    (cursos || []).map(c => `<option value="${c.id_curso}">${c.nombre_curso}</option>`).join('');
            }

        } catch (err) {
            // Aquí 'err' siempre estará definido por el catch
            console.error("Error al cargar selects:", err.message || err);
        }
    }


    async function eliminarAsignacion(idAsignacion) {
        if (!confirm("¿Seguro que desea eliminar esta asignación?")) return;

        try {
            const { error } = await supabaseClient
                .from('cursos_asignados')
                .delete()
                .eq('id_asignacion', idAsignacion); // Usando id_asignacion correctamente

            if (error) throw error;

            // Recargamos la vista actual
            cargarVistaDocentes();
            cargarVistaSecciones();
        } catch (err) {
            alert("Error al eliminar: " + err.message);
        }
    }

    // --- FILTROS DINÁMICOS DE SECCIÓN ---

    // Al cambiar el Año -> Cargar Niveles
    document.getElementById('asig-anio').addEventListener('change', async (e) => {
        const idAnio = e.target.value;
        const selNivel = document.getElementById('asig-nivel');
        const wrapper = document.getElementById('wrapper-secciones');

        // Limpiamos la vista si se cambia el año
        if (wrapper) wrapper.style.display = 'none';

        if (!idAnio) {
            if (selNivel) {
                selNivel.value = "";
                selNivel.disabled = true;
            }
            return;
        }

        try {
            // Obtenemos niveles únicos para el año seleccionado
            const { data: secciones, error } = await supabaseClient
                .from('secciones')
                .select('nivel')
                .eq('id_anio', idAnio);

            if (error) throw error;

            const nivelesUnicos = [...new Set(secciones.map(s => s.nivel))];

            if (selNivel) {
                selNivel.innerHTML = '<option value="">Seleccionar Nivel</option>' + 
                    nivelesUnicos.map(n => `<option value="${n}">${n}</option>`).join('');
                selNivel.disabled = false;
            }
        } catch (err) {
            console.error("Error al cargar niveles:", err.message);
        }
    });

    document.getElementById('asig-nivel').addEventListener('change', async (e) => {
        const nivel = e.target.value;
        const idAnio = document.getElementById('asig-anio').value;
        const wrapper = document.getElementById('wrapper-secciones');
        const contenedor = document.getElementById('contenedor-secciones-check');
        const btn = document.getElementById('btn-realizar-asig');

        if (!nivel) {
            wrapper.style.display = 'none';
            btn.disabled = true;
            return;
        }

        // Traemos todas las secciones del nivel y año seleccionado
        const { data: secciones, error } = await supabaseClient
            .from('secciones')
            .select('id_sec, grado, nombre_sec')
            .eq('id_anio', idAnio)
            .eq('nivel', nivel)
            .order('grado', { ascending: true })
            .order('nombre_sec', { ascending: true });

        if (error) {
            console.error("Error al cargar secciones:", error.message);
            return;
        }

        // Agrupar por grado para una mejor visualización
        let html = '';
        let ultimoGrado = '';

        secciones.forEach(s => {
            if (s.grado !== ultimoGrado) {
                html += `<div style="grid-column: 1 / -1; font-weight: bold; color: var(--azul-oscuro); margin-top: 10px; border-bottom: 1px solid #ccc;">${s.grado}</div>`;
                ultimoGrado = s.grado;
            }
            html += `
                <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; background: white; padding: 5px 10px; border-radius: 4px; border: 1px solid #eee;">
                    <input type="checkbox" class="check-asig-sec" value="${s.id_sec}">
                    <span>${s.nombre_sec}</span>
                </label>`;
        });

        contenedor.innerHTML = html || '<p>No hay secciones creadas en este nivel.</p>';
        wrapper.style.display = 'block';
        btn.disabled = false;
    });

    // --- REALIZAR ASIGNACIÓN ---ACTUALIZADO ---
    document.getElementById('form-asignacion')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('btn-realizar-asig');
        
        // Obtener todas las secciones marcadas
        const checkboxes = document.querySelectorAll('.check-asig-sec:checked');
        if (checkboxes.length === 0) {
            alert("Por favor, seleccione al menos una sección.");
            return;
        }

        const idAnio = document.getElementById('asig-anio').value;
        const idUsu = document.getElementById('asig-docente').value;
        const idCurso = document.getElementById('asig-curso').value;
        const seccionesIds = Array.from(checkboxes).map(cb => cb.value);

        btn.disabled = true;
        btn.innerText = "Procesando...";

        try {
            // Preparamos el array de objetos para una inserción masiva (Bulk Insert)
            const asignaciones = seccionesIds.map(idSec => ({
                id_usu: idUsu,
                id_curso: idCurso,
                id_sec: idSec,
                id_anio: idAnio
            }));

            const { error } = await supabaseClient
                .from('cursos_asignados')
                .insert(asignaciones);

            if (error) throw error;

            alert(`¡Éxito! Se han realizado ${asignaciones.length} asignaciones correctamente.`);
            
            // Limpiar formulario
            e.target.reset();
            document.getElementById('wrapper-secciones').style.display = 'none';
            document.querySelectorAll('#asig-nivel').forEach(s => s.disabled = true);
            btn.disabled = true;

        } catch (err) {
            console.error("Error en asignación masiva:", err.message);
            alert("Error: " + err.message);
        } finally {
            btn.disabled = false;
            btn.innerText = "Realizar Asignación Masiva";
        }
    });





    

    //============================================

    // --- CREAR CURSO ---
    document.getElementById('form-curso')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        const nombre = document.getElementById('cur-nombre').value;
        const abre = document.getElementById('cur-abre').value;
        const inputsComp = document.querySelectorAll('.comp-input');
        
        try {
            // 1. Insertar el Curso
            const { data: cursoInsertado, error: errorCurso } = await supabaseClient
                .from('cursos')
                .insert([{ nombre_curso: nombre, abreviatura: abre }])
                .select()
                .single();

            if (errorCurso) throw errorCurso;

            // 2. Preparar las competencias para insertar
            const competencias = Array.from(inputsComp).map(input => ({
                id_curso: cursoInsertado.id_curso,
                descripcion_competencia: input.value
            }));

            // 3. Insertar Competencias en lote
            const { error: errorComp } = await supabaseClient
                .from('competencias')
                .insert(competencias);

            if (errorComp) throw errorComp;

            alert("¡Éxito! Curso y competencias creados correctamente.");
            e.target.reset();
            // Limpiar filas extra de competencias
            document.getElementById('contenedor-competencias').innerHTML = `
                <label style="font-weight: bold; font-size: 0.9rem;">Competencias del Curso:</label>
                <div class="fila-competencia" style="display: flex; gap: 10px; margin-top: 5px;">
                    <input type="text" class="input-style comp-input" placeholder="Descripción de la competencia" required style="flex-grow: 1;">
                    <button type="button" class="btn-primary" onclick="agregarFilaCompetencia()" style="padding: 5px 15px;">+</button>
                </div>
            `;
            
            // Actualizar los selects de la pestaña de asignación si es necesario
            if (typeof cargarSelectsAsignacion === 'function') cargarSelectsAsignacion();

        } catch (err) {
            console.error("Error al crear curso:", err.message);
            alert("Error al guardar: " + err.message);
        }
    });

    // Función para añadir más campos de competencia en el formulario
    function agregarFilaCompetencia() {
        const container = document.getElementById('contenedor-competencias');
        const div = document.createElement('div');
        div.className = 'fila-competencia';
        div.style = 'display: flex; gap: 10px; margin-top: 5px;';
        div.innerHTML = `
            <input type="text" class="input-style comp-input" placeholder="Otra competencia" required style="flex-grow: 1;">
            <button type="button" class="btn-danger" onclick="this.parentElement.remove()" style="padding: 5px 15px;">-</button>
        `;
        container.appendChild(div);
    }

    async function listarCursos() {
        const container = document.getElementById('lista-cursos-container');
        if (!container) return;
        
        container.innerHTML = '<p style="color: blue;">Cargando cursos y competencias...</p>';

        try {
            // Ajuste de nombres de columnas según tu esquema
            const { data: cursos, error } = await supabaseClient
                .from('cursos')
                .select(`
                    id_curso, 
                    nombre_curso, 
                    abreviatura, 
                    competencias (id_competencia, descripcion_competencia)
                `)
                .order('nombre_curso', { ascending: true });

            if (error) throw error;

            let html = '';
            cursos.forEach(c => {
                html += `
                    <div class="curso-item" style="border: 1px solid #ddd; border-radius: 8px; margin-bottom: 10px; overflow: hidden;">
                        <div class="curso-header" onclick="toggleDetalleCurso('${c.id_curso}')" style="display: flex; justify-content: space-between; align-items: center; padding: 12px 15px; background: #f8f9fa; cursor: pointer;">
                            <div>
                                <strong>${c.nombre_curso}</strong> <small style="color:gray;">(${c.abreviatura})</small>
                            </div>
                            <div style="display:flex; gap:10px; align-items:center;">
                                <span class="material-symbols-outlined">expand_more</span>
                                <button class="btn-primary btn-sm" onclick="event.stopPropagation(); abrirModalEditarCurso('${c.id_curso}')" style="padding: 4px 8px;">
                                    <span class="material-symbols-outlined" style="font-size:18px;">edit</span>
                                </button>
                            </div>
                        </div>
                        <div id="detalle-${c.id_curso}" class="competencias-detalle" style="padding: 15px; background: white; border-top: 1px solid #eee; display: none;">
                            <p style="font-weight:bold; font-size:0.8rem; color:#666; margin-bottom: 8px;">COMPETENCIAS:</p>
                            ${c.competencias.length > 0 
                                ? c.competencias.map(comp => `<div style="font-size: 0.9rem; padding: 4px 0; border-bottom: 1px solid #fafafa;">• ${comp.descripcion_competencia}</div>`).join('')
                                : '<p style="color:gray; font-size:0.8rem;">Sin competencias registradas.</p>'}
                        </div>
                    </div>`;
            });
            container.innerHTML = html || '<p>No hay cursos registrados todavía.</p>';
        } catch (err) {
            console.error("Error en listarCursos:", err.message);
            container.innerHTML = '<p style="color:red">Error al cargar cursos. Verifica la consola.</p>';
        }
    }

    function toggleDetalleCurso(id) {
        const el = document.getElementById('detalle-' + id);
        if (el) {
            el.style.display = el.style.display === 'block' ? 'none' : 'block';
        }
    }
    

    
    
    async function abrirModalEditarCurso(idCurso) {
        const modal = document.getElementById('modal-editar-curso');
        modal.style.display = 'flex';

        try {
            const { data: curso, error } = await supabaseClient
                .from('cursos')
                .select(`*, competencias (*)`)
                .eq('id_curso', idCurso)
                .single();

            if (error) throw error;

            document.getElementById('edit-cur-id').value = curso.id_curso;
            document.getElementById('edit-cur-nombre').value = curso.nombre_curso;
            document.getElementById('edit-cur-abre').value = curso.abreviatura;
            
            const cont = document.getElementById('contenedor-edit-competencias');
            cont.innerHTML = '<label style="font-weight: bold; font-size: 0.9rem;">Competencias:</label>';
            
            curso.competencias.forEach(comp => {
                cont.innerHTML += `
                    <div class="fila-edit-comp" style="display:flex; gap:5px; margin-top:5px;">
                        <input type="text" class="input-style edit-comp-input" value="${comp.descripcion_competencia}" style="flex:1;">
                        <button type="button" class="btn-error" onclick="this.parentElement.remove()" style="padding: 0 10px;">X</button>
                    </div>`;
            });
        } catch (err) {
            alert("Error al cargar datos del curso: " + err.message);
        }
    }

    function agregarFilaEditComp() {
        const cont = document.getElementById('contenedor-edit-competencias');
        cont.insertAdjacentHTML('beforeend', `
            <div class="fila-edit-comp" style="display:flex; gap:5px; margin-bottom:5px;">
                <input type="text" class="input-style edit-comp-input" placeholder="Nueva competencia" style="flex:1;">
                <button type="button" class="btn-error" onclick="this.parentElement.remove()">X</button>
            </div>`);
    }

    document.getElementById('form-edit-curso').addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('edit-cur-id').value;
        const nombre = document.getElementById('edit-cur-nombre').value;
        const abre = document.getElementById('edit-cur-abre').value;
        const comps = Array.from(document.querySelectorAll('.edit-comp-input'))
                        .map(i => i.value.trim())
                        .filter(v => v !== "");

        try {
            // 1. Actualizar datos básicos del curso
            const { error: errCurso } = await supabaseClient
                .from('cursos')
                .update({ 
                    nombre_curso: nombre, 
                    abreviatura: abre 
                })
                .eq('id_curso', id);

            if (errCurso) throw errCurso;

            // 2. Sincronizar competencias: Borramos las actuales y subimos las nuevas
            await supabaseClient.from('competencias').delete().eq('id_curso', id);
            
            if (comps.length > 0) {
                const nuevasComps = comps.map(c => ({ 
                    id_curso: id, 
                    descripcion_competencia: c 
                }));
                const { error: errComp } = await supabaseClient.from('competencias').insert(nuevasComps);
                if (errComp) throw errComp;
            }

            alert("Curso y competencias actualizados correctamente.");
            cerrarModalCurso();
            listarCursos(); // Recargar la lista
        } catch (err) {
            alert("Error al guardar cambios: " + err.message);
        }
    });

    function cerrarModalCurso() {
        document.getElementById('modal-editar-curso').style.display = 'none';
    }



    // --- CARGAR AÑOS ACADÉMICOS Y LISTAR PERIODOS DEL AÑO SELECCIONADO ---
    async function inicializarTabPeriodos() {
        const selectAnio = document.getElementById('per-filtro-anio');
        if (!selectAnio) return;

        const valorPrevio = selectAnio.value;

        try {
            const { data: anios, error } = await supabaseClient
                .from('anio_academico')
                .select('*')
                .order('created_at', { ascending: false });

            if (error) throw error;

            if (!anios || anios.length === 0) {
                selectAnio.innerHTML = '<option value="">Sin años registrados</option>';
                await cargarListaPeriodos();
                return;
            }

            const anioActivo = anios.find(a => String(a.estado || '').trim().toUpperCase() === 'ACTIVO');

            selectAnio.innerHTML = '<option value="">Seleccionar Año...</option>' +
                anios.map(a => {
                    const etiqueta = a.nombre || a.nombre_anio || `Año ${a.id_anio}`;
                    const esActivo = anioActivo && String(a.id_anio) === String(anioActivo.id_anio);
                    return `<option value="${a.id_anio}">${escaparHtmlDash(etiqueta)}${esActivo ? ' (Activo)' : ''}</option>`;
                }).join('');

            if (valorPrevio && anios.some(a => String(a.id_anio) === String(valorPrevio))) {
                selectAnio.value = valorPrevio;
            } else if (anioActivo) {
                selectAnio.value = String(anioActivo.id_anio);
            } else {
                selectAnio.value = String(anios[0].id_anio);
            }

            await cargarListaPeriodos();

        } catch (err) {
            console.error("Error al cargar años académicos en Periodos:", err.message);
            selectAnio.innerHTML = '<option value="">Error al cargar años</option>';
        }
    }

    // --- GUARDAR PERIODO (Bimestre/Trimestre) ---
    const formPeriodo = document.getElementById('form-periodo');

    if (formPeriodo) {
        formPeriodo.addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const nombre = document.getElementById('per-nombre').value.trim();
            const inicio = document.getElementById('per-inicio').value;
            const fin = document.getElementById('per-fin').value;
            let idAnioSeleccionado = document.getElementById('per-filtro-anio')?.value;

            if (inicio > fin) {
                return alert("La fecha de inicio no puede ser posterior a la fecha de fin.");
            }

            try {
                // Si no hay un año elegido en el desplegable, usamos el año ACTIVO más reciente como respaldo
                if (!idAnioSeleccionado) {
                    const { data: anio, error: errorAnio } = await supabaseClient
                        .from('anio_academico')
                        .select('id_anio')
                        .eq('estado', 'ACTIVO')
                        .order('created_at', { ascending: false })
                        .limit(1)
                        .single();

                    if (errorAnio || !anio) {
                        throw new Error("Seleccione un año académico o configure uno con estado 'ACTIVO' en la base de datos.");
                    }
                    idAnioSeleccionado = anio.id_anio;
                }

                // Insertamos el periodo vinculado al año académico seleccionado
                const { error: errorInsert } = await supabaseClient
                    .from('periodos_evaluacion')
                    .insert([{
                        nombre_periodo: nombre,
                        fecha_inicio: inicio,
                        fecha_fin: fin,
                        id_anio: idAnioSeleccionado,
                        activo: false 
                    }]);

                if (errorInsert) throw errorInsert;

                alert("Periodo guardado correctamente.");
                formPeriodo.reset();
                await cargarListaPeriodos(); 

            } catch (err) {
                console.error("Error al guardar periodo:", err.message);
                alert("Atención: " + err.message);
            }
        });
    }

    // --- FUNCIÓN PARA MOSTRAR PERIODOS FILTRADOS POR AÑO ACADÉMICO ---
    async function cargarListaPeriodos() {
        const listaDiv = document.getElementById('lista-periodos');
        if (!listaDiv) return;

        const idAnio = document.getElementById('per-filtro-anio')?.value;
        if (!idAnio) {
            listaDiv.innerHTML = '<p style="color:#64748b; text-align:center; padding:15px;">Seleccione un año académico para visualizar sus periodos.</p>';
            return;
        }

        listaDiv.innerHTML = '<p style="color:#64748b; text-align:center; padding:10px;">Cargando periodos...</p>';

        const { data: periodos, error } = await supabaseClient
            .from('periodos_evaluacion')
            .select('*')
            .eq('id_anio', idAnio)
            .order('fecha_inicio', { ascending: true });

        if (error) {
            console.error("Error al cargar periodos:", error.message);
            listaDiv.innerHTML = `<p style="color:red;">Error al cargar los periodos: ${escaparHtmlDash(error.message)}</p>`;
            return;
        }

        if (!periodos || periodos.length === 0) {
            listaDiv.innerHTML = '<p style="color:#64748b; text-align:center; padding:15px; background:#f8fafc; border-radius:8px; border:1px dashed #cbd5e1;">No hay periodos registrados para el año académico seleccionado.</p>';
            return;
        }

        let html = `
            <table class="tabla-app" style="width:100%; margin-top:10px;">
                <thead>
                    <tr>
                        <th>Nombre</th>
                        <th>Inicio / Fin</th>
                        <th>Estado</th>
                        <th>Acción</th>
                    </tr>
                </thead>
                <tbody>
        `;

        periodos.forEach(p => {
            const nombreSeguroHtml = escaparHtmlDash(p.nombre_periodo);
            const nombreSeguroJs = String(p.nombre_periodo || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

            const estadoLabel = p.activo 
                ? '<span class="badge bg-success">ACTIVO</span>' 
                : '<span class="badge bg-danger">CERRADO</span>';
            
            const botonAccion = p.activo 
                ? `<button type="button" class="btn-error btn-sm" onclick="confirmarCierrePeriodo('${p.id_periodo}', '${nombreSeguroJs}')">Cerrar periodo</button>` 
                : `<button type="button" class="btn-primary-sm" onclick="confirmarActivacion('${p.id_periodo}', '${nombreSeguroJs}')">Activar</button>`;

            html += `
                <tr>
                    <td><strong>${nombreSeguroHtml}</strong></td>
                    <td>${p.fecha_inicio} a ${p.fecha_fin}</td>
                    <td>${estadoLabel}</td>
                    <td>${botonAccion}</td>
                </tr>
            `;
        });

        html += '</tbody></table>';
        listaDiv.innerHTML = html;
    }

    // Llamar a la carga inicial del selector y la lista
    inicializarTabPeriodos();



    // =================================================================
    // PANEL DE DASHBOARD: CONTROL DE REGISTRO DE CALIFICATIVOS
    // Solo visible para roles con permiso 'evaluacion-ver-auxiliares' o Admin
    // =================================================================
    window.dashSupState = {
        cargando: false,
        idPeriodoSeleccionado: '',
        periodos: [],
        seccionesOrdenadas: [],
        asignaciones: [],
        docentesMap: new Map(),
        alumnosPorSeccion: new Map(),
        competenciasPorCurso: new Map(),
        cursosEvaluados: []
    };

    /**
     * Descarga todos los registros en bloques de 1,000 para evitar el límite de Supabase
     */
    async function obtenerTodosRegistrosPaginados(crearConsulta, paso = 1000) {
        let resultados = [];
        let desde = 0;

        while (true) {
            const { data, error } = await crearConsulta().range(desde, desde + paso - 1);
            if (error) throw error;
            if (!data || data.length === 0) break;

            resultados = resultados.concat(data);
            if (data.length < paso) break;
            desde += paso;
        }

        return resultados;
    }

    /**
     * Evita problemas visuales si un nombre tiene comillas o símbolos especiales
     */
    function escaparHtmlDash(texto) {
        return String(texto ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Ordena secciones por nivel, grado (numérico) y nombre de sección
     */
    function ordenarSeccionesDash(a, b) {
        const compNivel = String(a.nivel || '').localeCompare(String(b.nivel || ''), 'es');
        if (compNivel !== 0) return compNivel;

        const compGrado = String(a.grado || '').localeCompare(String(b.grado || ''), 'es', { numeric: true });
        if (compGrado !== 0) return compGrado;

        return String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es');
    }

    /**
     * Función principal: valida permiso, descarga metadatos y arma el panel
     */
    async function cargarDashboardSupervisionNotas(forzarRecarga = false) {
        const contenedor = document.getElementById('dashboard-supervision-notas');
        if (!contenedor) return;

        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const puedeVisualizar = esAdmin || (window.misPermisosUsuario || []).includes('evaluacion-ver-auxiliares');

        // Si el rol no tiene permiso, el panel no se muestra
        if (!puedeVisualizar) {
            contenedor.innerHTML = '';
            contenedor.style.display = 'none';
            return;
        }

        if (window.dashSupState.cargando && !forzarRecarga) return;
        window.dashSupState.cargando = true;
        contenedor.style.display = 'block';

        // Conservar los filtros elegidos si el usuario pulsa "Actualizar"
        const periodoPrevio = document.getElementById('dash-sup-periodo')?.value || window.dashSupState.idPeriodoSeleccionado || '';
        const nivelPrevio = document.getElementById('dash-sup-nivel')?.value || '';
        const seccionPrevia = document.getElementById('dash-sup-seccion')?.value || '';
        const estadoPrevio = document.getElementById('dash-sup-estado')?.value || '';

        contenedor.innerHTML = `
            <div class="card shadow-soft" style="padding: 24px; text-align: center; color: #475569; font-weight: 600;">
                Cargando avance de registro de calificativos...
            </div>
        `;

        try {
            // 1. Obtener Año Académico Vigente (si aún no está en memoria)
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errAnio } = await supabaseClient
                    .from('anio_academico')
                    .select('*')
                    .eq('estado', 'ACTIVO')
                    .single();
                if (errAnio) throw errAnio;
                window.evalAnioActivo = anioReg;
            }

            const anioActivo = window.evalAnioActivo;

            // 2. Descargar Periodos y todos los Cursos Asignados del año
            const [resPeriodos, asignaciones] = await Promise.all([
                supabaseClient
                    .from('periodos_evaluacion')
                    .select('id_periodo, nombre_periodo, activo, fecha_inicio')
                    .eq('id_anio', anioActivo.id_anio)
                    .order('fecha_inicio', { ascending: true }),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('cursos_asignados')
                        .select(`
                            id_asignacion, id_curso, id_sec, id_usu, id_anio,
                            cursos (nombre_curso, abreviatura),
                            secciones (id_sec, nivel, grado, nombre_sec, id_anio)
                        `)
                        .eq('id_anio', anioActivo.id_anio)
                        .order('id_asignacion', { ascending: true })
                )
            ]);

            if (resPeriodos.error) throw resPeriodos.error;

            const periodos = resPeriodos.data || [];
            if (periodos.length === 0) {
                contenedor.innerHTML = `
                    <div class="card shadow-soft" style="padding: 24px; text-align: center; color: #64748b;">
                        No hay periodos de evaluación configurados para el año lectivo ${escaparHtmlDash(anioActivo.nombre_anio || '')}.
                    </div>
                `;
                return;
            }

            if (!asignaciones || asignaciones.length === 0) {
                contenedor.innerHTML = `
                    <div class="card shadow-soft" style="padding: 24px; text-align: center; color: #64748b;">
                        No se encontraron cursos asignados a secciones en el año lectivo ${escaparHtmlDash(anioActivo.nombre_anio || '')}.
                    </div>
                `;
                return;
            }

            // Extraer listas únicas de secciones, cursos y docentes
            const mapaSecciones = new Map();
            const setCursos = new Set();
            const setDocentes = new Set();

            asignaciones.forEach(a => {
                if (a.secciones && a.id_sec != null) {
                    mapaSecciones.set(String(a.id_sec), {
                        id_sec: String(a.id_sec),
                        nivel: a.secciones.nivel || 'Sin nivel',
                        grado: a.secciones.grado || '',
                        nombre_sec: a.secciones.nombre_sec || ''
                    });
                }
                if (a.id_curso != null) setCursos.add(a.id_curso);
                if (a.id_usu != null) setDocentes.add(a.id_usu);
            });

            const seccionesOrdenadas = Array.from(mapaSecciones.values()).sort(ordenarSeccionesDash);
            const idsSecciones = Array.from(mapaSecciones.keys());
            const idsCursos = Array.from(setCursos);
            const idsDocentes = Array.from(setDocentes);

            // 3. Descargar matrículas activas, competencias y nombres de docentes
            const [matriculas, competencias] = await Promise.all([
                idsSecciones.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('matriculas')
                            .select('id_est, id_sec')
                            .eq('estado', 'ACTIVO')
                            .in('id_sec', idsSecciones)
                            .order('id_est', { ascending: true })
                            .order('id_sec', { ascending: true })
                    )
                    : Promise.resolve([]),
                idsCursos.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('competencias')
                            .select('id_competencia, id_curso')
                            .in('id_curso', idsCursos)
                            .order('id_competencia', { ascending: true })
                    )
                    : Promise.resolve([])
            ]);

            // Los nombres de docentes se cargan aparte para no bloquear el panel si alguna regla de lectura restringe 'usuarios'
            const docentesMap = new Map();
            if (idsDocentes.length > 0) {
                try {
                    const { data: docsData, error: errDocs } = await supabaseClient
                        .from('usuarios')
                        .select('id_usu, nombre_completo')
                        .in('id_usu', idsDocentes);
                    if (!errDocs && docsData) {
                        docsData.forEach(d => docentesMap.set(String(d.id_usu), d.nombre_completo || ''));
                    } else if (errDocs) {
                        console.warn("No se pudieron obtener los nombres de docentes:", errDocs.message);
                    }
                } catch (eDoc) {
                    console.warn("Aviso al leer docentes:", eDoc.message);
                }
            }

            // Agrupar estudiantes activos por sección
            const alumnosPorSeccion = new Map();
            matriculas.forEach(m => {
                const kSec = String(m.id_sec);
                if (!alumnosPorSeccion.has(kSec)) alumnosPorSeccion.set(kSec, new Set());
                alumnosPorSeccion.get(kSec).add(String(m.id_est));
            });

            // Agrupar competencias por curso
            const competenciasPorCurso = new Map();
            competencias.forEach(c => {
                const kCurso = String(c.id_curso);
                if (!competenciasPorCurso.has(kCurso)) competenciasPorCurso.set(kCurso, new Set());
                competenciasPorCurso.get(kCurso).add(String(c.id_competencia));
            });

            // Guardar en memoria global del panel
            window.dashSupState.periodos = periodos;
            window.dashSupState.seccionesOrdenadas = seccionesOrdenadas;
            window.dashSupState.asignaciones = asignaciones;
            window.dashSupState.docentesMap = docentesMap;
            window.dashSupState.alumnosPorSeccion = alumnosPorSeccion;
            window.dashSupState.competenciasPorCurso = competenciasPorCurso;

            // Elegir el periodo: conservar previo si existe; si no, el activo; si no, el primero
            let idPeriodoInicial = '';
            if (periodoPrevio && periodos.some(p => String(p.id_periodo) === String(periodoPrevio))) {
                idPeriodoInicial = String(periodoPrevio);
            } else {
                const periodoActivo = periodos.find(p => p.activo === true) || periodos[0];
                idPeriodoInicial = String(periodoActivo.id_periodo);
            }
            window.dashSupState.idPeriodoSeleccionado = idPeriodoInicial;

            // Niveles únicos para el filtro
            const nivelesUnicos = [...new Set(seccionesOrdenadas.map(s => s.nivel))].sort((a, b) => a.localeCompare(b, 'es'));

            // 4. Construir la estructura fija del panel con los filtros
            contenedor.innerHTML = `
                <div class="card shadow-soft" style="padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; box-sizing: border-box;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 16px;">
                        <div style="display: flex; align-items: center; gap: 10px;">
                            <span class="material-symbols-outlined" style="font-size: 26px; color: #29438F;">fact_check</span>
                            <div>
                                <h3 style="margin: 0; font-size: 1.08rem; color: #1e293b; text-transform: uppercase; font-weight: 700;">
                                    Control de Registro de Calificativos (${escaparHtmlDash(anioActivo.nombre_anio || '')})
                                </h3>
                                <p style="margin: 2px 0 0 0; font-size: 0.82rem; color: #64748b;">
                                    Cursos con notas al 100% y cursos pendientes por periodo y sección
                                </p>
                            </div>
                        </div>
                        <button type="button" id="btn-actualizar-dash-sup" class="btn-primary" onclick="cargarDashboardSupervisionNotas(true)" style="height: 36px; padding: 0 14px; font-size: 0.82rem; font-weight: 600; background: #29438F; border-color: #29438F; display: inline-flex; align-items: center; gap: 6px;">
                            <span class="material-symbols-outlined" style="font-size: 18px;">refresh</span> Actualizar
                        </button>
                    </div>

                    <!-- Filtros -->
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; background: #f8fafc; padding: 14px; border-radius: 10px; border: 1px solid #e2e8f0; margin-bottom: 18px;">
                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <label style="font-size: 0.72rem; font-weight: 700; color: #475569; text-transform: uppercase;">Periodo</label>
                            <select id="dash-sup-periodo" class="input-style" onchange="cargarNotasPeriodoDashboard(this.value)" style="height: 38px; font-weight: 600;">
                                ${periodos.map(p => `
                                    <option value="${escaparHtmlDash(p.id_periodo)}" ${String(p.id_periodo) === idPeriodoInicial ? 'selected' : ''}>
                                        ${escaparHtmlDash(p.nombre_periodo)}${p.activo ? ' (Activo)' : ''}
                                    </option>
                                `).join('')}
                            </select>
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <label style="font-size: 0.72rem; font-weight: 700; color: #475569; text-transform: uppercase;">Nivel</label>
                            <select id="dash-sup-nivel" class="input-style" onchange="onCambiarNivelDashSup()" style="height: 38px; font-weight: 600;">
                                <option value="">Todos los niveles</option>
                                ${nivelesUnicos.map(n => `
                                    <option value="${escaparHtmlDash(n)}" ${n === nivelPrevio ? 'selected' : ''}>${escaparHtmlDash(n)}</option>
                                `).join('')}
                            </select>
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <label style="font-size: 0.72rem; font-weight: 700; color: #475569; text-transform: uppercase;">Sección</label>
                            <select id="dash-sup-seccion" class="input-style" onchange="renderizarDashboardSupervisionNotas()" style="height: 38px; font-weight: 600;"></select>
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <label style="font-size: 0.72rem; font-weight: 700; color: #475569; text-transform: uppercase;">Mostrar</label>
                            <select id="dash-sup-estado" class="input-style" onchange="renderizarDashboardSupervisionNotas()" style="height: 38px; font-weight: 600;">
                                <option value="" ${estadoPrevio === '' ? 'selected' : ''}>Todos los cursos</option>
                                <option value="PENDIENTES" ${estadoPrevio === 'PENDIENTES' ? 'selected' : ''}>Solo faltan registrar</option>
                                <option value="COMPLETOS" ${estadoPrevio === 'COMPLETOS' ? 'selected' : ''}>Solo 100% completos</option>
                            </select>
                        </div>
                    </div>

                    <!-- Tarjetas de resumen global -->
                    <div id="dash-sup-kpis" style="margin-bottom: 18px;"></div>

                    <!-- Lista detallada por sección -->
                    <div id="dash-sup-lista"></div>
                </div>
            `;

            poblarSelectSeccionesDashSup(nivelPrevio, seccionPrevia);

            // 5. Descargar calificaciones del periodo elegido y calcular avance
            await cargarNotasPeriodoDashboard(idPeriodoInicial);

        } catch (err) {
            console.error("Error en cargarDashboardSupervisionNotas:", err);
            contenedor.innerHTML = `
                <div class="card shadow-soft" style="padding: 20px; border: 1px solid #fecaca; background: #fef2f2; color: #b91c1c; border-radius: 10px;">
                    <strong>Error al cargar el control de registro de notas:</strong> ${escaparHtmlDash(err.message)}
                </div>
            `;
        } finally {
            window.dashSupState.cargando = false;
        }
    }

    /**
     * Actualiza el desplegable de secciones según el nivel elegido
     */
    function poblarSelectSeccionesDashSup(nivelFiltro = '', valorConservar = '') {
        const selectSec = document.getElementById('dash-sup-seccion');
        if (!selectSec) return;

        const filtradas = window.dashSupState.seccionesOrdenadas.filter(s => !nivelFiltro || s.nivel === nivelFiltro);
        const existePrevio = valorConservar && filtradas.some(s => s.id_sec === valorConservar);

        selectSec.innerHTML = '<option value="">Todas las secciones</option>' +
            filtradas.map(s => `
                <option value="${escaparHtmlDash(s.id_sec)}" ${existePrevio && s.id_sec === valorConservar ? 'selected' : ''}>
                    ${escaparHtmlDash(s.nivel)} · ${escaparHtmlDash(s.grado)} "${escaparHtmlDash(s.nombre_sec)}"
                </option>
            `).join('');
    }

    function onCambiarNivelDashSup() {
        const nivel = document.getElementById('dash-sup-nivel')?.value || '';
        poblarSelectSeccionesDashSup(nivel, '');
        renderizarDashboardSupervisionNotas();
    }

    /**
     * Descarga (paginado) las calificaciones del periodo elegido y evalúa qué cursos están al 100%
     */
    async function cargarNotasPeriodoDashboard(idPeriodo) {
        const elPeriodo = document.getElementById('dash-sup-periodo');
        const btnAct = document.getElementById('btn-actualizar-dash-sup');
        const elLista = document.getElementById('dash-sup-lista');
        const elKpis = document.getElementById('dash-sup-kpis');

        if (!idPeriodo || !elLista) return;
        window.dashSupState.idPeriodoSeleccionado = String(idPeriodo);

        if (elPeriodo) elPeriodo.disabled = true;
        if (btnAct) btnAct.disabled = true;
        if (elKpis) elKpis.innerHTML = '';
        elLista.innerHTML = `
            <div style="padding: 24px; text-align: center; color: #475569; font-weight: 600; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0;">
                Calculando el avance del periodo seleccionado...
            </div>
        `;

        try {
            const calificaciones = await obtenerTodosRegistrosPaginados(() =>
                supabaseClient
                    .from('calificaciones')
                    .select('id_asignacion, id_est, id_competencia, id_escala')
                    .eq('id_periodo', idPeriodo)
                    .order('id_nota', { ascending: true })
            );

            // Índice rápido de asignaciones para validar estudiante activo y competencia vigente
            const asigMap = new Map();
            window.dashSupState.asignaciones.forEach(a => asigMap.set(String(a.id_asignacion), a));

            // Estructura: id_asignacion -> (id_competencia -> Set de id_est calificados)
            const notasPorAsigYComp = new Map();

            calificaciones.forEach(n => {
                if (!n.id_escala || String(n.id_escala).trim() === '') return;

                const idAsig = String(n.id_asignacion);
                const asig = asigMap.get(idAsig);
                if (!asig) return;

                const alumnosSet = window.dashSupState.alumnosPorSeccion.get(String(asig.id_sec));
                const compsSet = window.dashSupState.competenciasPorCurso.get(String(asig.id_curso));
                const idEst = String(n.id_est);
                const idComp = String(n.id_competencia);

                if (!alumnosSet || !alumnosSet.has(idEst)) return;
                if (!compsSet || !compsSet.has(idComp)) return;

                if (!notasPorAsigYComp.has(idAsig)) notasPorAsigYComp.set(idAsig, new Map());
                const mapComps = notasPorAsigYComp.get(idAsig);
                if (!mapComps.has(idComp)) mapComps.set(idComp, new Set());
                mapComps.get(idComp).add(idEst);
            });

            // Evaluar cada curso asignado
            const cursosEvaluados = window.dashSupState.asignaciones.map(asig => {
                const idAsig = String(asig.id_asignacion);
                const idSec = String(asig.id_sec);
                const idCurso = String(asig.id_curso);
                const sec = asig.secciones || {};

                const alumnosSet = window.dashSupState.alumnosPorSeccion.get(idSec) || new Set();
                const compsSet = window.dashSupState.competenciasPorCurso.get(idCurso) || new Set();
                const totalAlumnos = alumnosSet.size;
                const totalCompetencias = compsSet.size;
                const totalEsperado = totalAlumnos * totalCompetencias;

                let notasRegistradas = 0;
                let competenciasCompletas = 0;

                if (totalEsperado > 0) {
                    const mapComps = notasPorAsigYComp.get(idAsig) || new Map();
                    compsSet.forEach(idComp => {
                        const alumnosCalificados = mapComps.get(idComp)?.size || 0;
                        notasRegistradas += alumnosCalificados;
                        if (alumnosCalificados >= totalAlumnos) competenciasCompletas++;
                    });
                }

                let estado = 'SIN_INICIAR';
                let porcentaje = 0;

                if (totalAlumnos === 0) {
                    estado = 'SIN_ALUMNOS';
                } else if (totalCompetencias === 0) {
                    estado = 'SIN_COMPETENCIAS';
                } else if (notasRegistradas >= totalEsperado) {
                    estado = 'COMPLETO';
                    porcentaje = 100;
                } else if (notasRegistradas > 0) {
                    estado = 'EN_PROGRESO';
                    // Evita mostrar 100% por redondeo si todavía falta alguna nota
                    porcentaje = Math.min(99.9, Math.floor((notasRegistradas / totalEsperado) * 1000) / 10);
                }

                const docenteNombre = window.dashSupState.docentesMap.get(String(asig.id_usu)) || 'Docente no disponible';

                return {
                    idAsig,
                    idSec,
                    nivel: sec.nivel || 'Sin nivel',
                    grado: sec.grado || '',
                    nombreSec: sec.nombre_sec || '',
                    nombreCurso: asig.cursos?.nombre_curso || `Curso #${idCurso}`,
                    docenteNombre,
                    totalAlumnos,
                    totalCompetencias,
                    competenciasCompletas,
                    totalEsperado,
                    notasRegistradas,
                    faltantes: Math.max(0, totalEsperado - notasRegistradas),
                    porcentaje,
                    estado
                };
            });

            window.dashSupState.cursosEvaluados = cursosEvaluados;
            renderizarDashboardSupervisionNotas();

        } catch (err) {
            console.error("Error al cargar calificaciones del periodo en Dashboard:", err);
            elLista.innerHTML = `
                <div style="padding: 16px; border: 1px solid #fecaca; background: #fef2f2; color: #b91c1c; border-radius: 8px; font-size: 0.88rem;">
                    No se pudieron calcular los calificativos de este periodo: ${escaparHtmlDash(err.message)}
                </div>
            `;
        } finally {
            if (elPeriodo) elPeriodo.disabled = false;
            if (btnAct) btnAct.disabled = false;
        }
    }

    /**
     * Dibuja los indicadores globales y las tarjetas por sección
     */
    function renderizarDashboardSupervisionNotas() {
        const elKpis = document.getElementById('dash-sup-kpis');
        const elLista = document.getElementById('dash-sup-lista');
        if (!elKpis || !elLista) return;

        const nivelFiltro = document.getElementById('dash-sup-nivel')?.value || '';
        const seccionFiltro = document.getElementById('dash-sup-seccion')?.value || '';
        const estadoFiltro = document.getElementById('dash-sup-estado')?.value || '';

        // 1. Filtrar por Nivel y Sección para los totales de los KPIs
        const cursosAmbito = window.dashSupState.cursosEvaluados.filter(c => {
            if (nivelFiltro && c.nivel !== nivelFiltro) return false;
            if (seccionFiltro && c.idSec !== seccionFiltro) return false;
            return true;
        });

        const evaluables = cursosAmbito.filter(c => c.estado !== 'SIN_ALUMNOS' && c.estado !== 'SIN_COMPETENCIAS');
        const totalCursos = evaluables.length;
        const totalCompletos = evaluables.filter(c => c.estado === 'COMPLETO').length;
        const totalEnProgreso = evaluables.filter(c => c.estado === 'EN_PROGRESO').length;
        const totalSinIniciar = evaluables.filter(c => c.estado === 'SIN_INICIAR').length;
        const totalPendientes = totalEnProgreso + totalSinIniciar;

        const sumEsperado = evaluables.reduce((acc, c) => acc + c.totalEsperado, 0);
        const sumRegistrado = evaluables.reduce((acc, c) => acc + c.notasRegistradas, 0);

        const pctCursosCompletos = totalCursos > 0
            ? (totalCompletos === totalCursos ? 100 : Math.min(99.9, Math.floor((totalCompletos / totalCursos) * 1000) / 10))
            : 0;
        const pctNotasGlobal = sumEsperado > 0
            ? (sumRegistrado >= sumEsperado ? 100 : Math.min(99.9, Math.floor((sumRegistrado / sumEsperado) * 1000) / 10))
            : 0;

        elKpis.innerHTML = `
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 12px;">
                <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; padding: 12px; text-align: center;">
                    <div style="font-size: 0.7rem; font-weight: 700; color: #1e3a8a; text-transform: uppercase;">Cursos Evaluables</div>
                    <div style="font-size: 1.55rem; font-weight: 800; color: #1e3a8a; margin: 2px 0;">${totalCursos}</div>
                    <div style="font-size: 0.74rem; color: #3b82f6; font-weight: 600;">En la selección actual</div>
                </div>
                <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px; padding: 12px; text-align: center;">
                    <div style="font-size: 0.7rem; font-weight: 700; color: #15803d; text-transform: uppercase;">100% Registrados</div>
                    <div style="font-size: 1.55rem; font-weight: 800; color: #15803d; margin: 2px 0;">${totalCompletos}</div>
                    <div style="font-size: 0.74rem; color: #16a34a; font-weight: 600;">${pctCursosCompletos}% de los cursos</div>
                </div>
                <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 10px; padding: 12px; text-align: center;">
                    <div style="font-size: 0.7rem; font-weight: 700; color: #b91c1c; text-transform: uppercase;">Faltan Registrar</div>
                    <div style="font-size: 1.55rem; font-weight: 800; color: #b91c1c; margin: 2px 0;">${totalPendientes}</div>
                    <div style="font-size: 0.74rem; color: #991b1b; font-weight: 600;">${totalEnProgreso} en progreso · ${totalSinIniciar} sin iniciar</div>
                </div>
                <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px; text-align: center;">
                    <div style="font-size: 0.7rem; font-weight: 700; color: #334155; text-transform: uppercase;">Avance Total Notas</div>
                    <div style="font-size: 1.55rem; font-weight: 800; color: #0f172a; margin: 2px 0;">${pctNotasGlobal}%</div>
                    <div style="font-size: 0.74rem; color: #64748b; font-weight: 600;">${sumRegistrado} / ${sumEsperado} calificativos</div>
                </div>
            </div>
            <div style="width: 100%; height: 8px; background: #e2e8f0; border-radius: 999px; overflow: hidden;">
                <div style="width: ${pctNotasGlobal}%; height: 100%; background: ${pctNotasGlobal === 100 ? '#16a34a' : '#29438F'}; transition: width 0.3s ease;"></div>
            </div>
        `;

        // 2. Agrupar cursos por sección
        const gruposPorSeccion = new Map();
        cursosAmbito.forEach(c => {
            if (!gruposPorSeccion.has(c.idSec)) {
                gruposPorSeccion.set(c.idSec, {
                    idSec: c.idSec,
                    nivel: c.nivel,
                    grado: c.grado,
                    nombre_sec: c.nombreSec,
                    totalAlumnos: c.totalAlumnos,
                    cursos: []
                });
            }
            gruposPorSeccion.get(c.idSec).cursos.push(c);
        });

        const seccionesArray = Array.from(gruposPorSeccion.values()).sort(ordenarSeccionesDash);

        // 3. Construir tarjetas por sección
        let htmlSecciones = '';

        seccionesArray.forEach(sec => {
            const completos = sec.cursos
                .filter(c => c.estado === 'COMPLETO')
                .sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es'));

            const pendientes = sec.cursos
                .filter(c => c.estado === 'EN_PROGRESO' || c.estado === 'SIN_INICIAR')
                .sort((a, b) => a.porcentaje - b.porcentaje || a.nombreCurso.localeCompare(b.nombreCurso, 'es'));

            const sinConfigurar = sec.cursos
                .filter(c => c.estado === 'SIN_ALUMNOS' || c.estado === 'SIN_COMPETENCIAS')
                .sort((a, b) => a.nombreCurso.localeCompare(b.nombreCurso, 'es'));

            // Aplicar el filtro "Mostrar"
            if (estadoFiltro === 'PENDIENTES' && pendientes.length === 0) return;
            if (estadoFiltro === 'COMPLETOS' && completos.length === 0) return;

            const secEsperado = sec.cursos.reduce((acc, c) => acc + c.totalEsperado, 0);
            const secRegistrado = sec.cursos.reduce((acc, c) => acc + c.notasRegistradas, 0);
            const secPct = secEsperado > 0
                ? (secRegistrado >= secEsperado ? 100 : Math.min(99.9, Math.floor((secRegistrado / secEsperado) * 1000) / 10))
                : 0;

            const mostrarCompletos = (estadoFiltro === '' || estadoFiltro === 'COMPLETOS') && completos.length > 0;
            const mostrarPendientes = (estadoFiltro === '' || estadoFiltro === 'PENDIENTES') && pendientes.length > 0;
            const mostrarSinConfig = estadoFiltro === '' && sinConfigurar.length > 0;

            const bloqueCompletosHtml = mostrarCompletos ? `
                <div style="margin-top: 12px;">
                    <div style="font-size: 0.76rem; font-weight: 700; color: #15803d; text-transform: uppercase; margin-bottom: 6px; display: flex; align-items: center; gap: 5px;">
                        <span class="material-symbols-outlined" style="font-size: 16px;">check_circle</span>
                        Cursos completos al 100% (${completos.length})
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px;">
                        ${completos.map(c => `
                            <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                                <div style="min-width: 0;">
                                    <div style="font-size: 0.83rem; font-weight: 700; color: #14532d; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escaparHtmlDash(c.nombreCurso)}">
                                        ${escaparHtmlDash(c.nombreCurso)}
                                    </div>
                                    <div style="font-size: 0.71rem; color: #166534; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escaparHtmlDash(c.docenteNombre)}">
                                        ${escaparHtmlDash(c.docenteNombre)}
                                    </div>
                                </div>
                                <span style="background: #16a34a; color: #ffffff; font-size: 0.7rem; font-weight: 700; padding: 2px 7px; border-radius: 999px; white-space: nowrap;">
                                    100%
                                </span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            ` : '';

            const bloquePendientesHtml = mostrarPendientes ? `
                <div style="margin-top: 12px;">
                    <div style="font-size: 0.76rem; font-weight: 700; color: #b91c1c; text-transform: uppercase; margin-bottom: 6px; display: flex; align-items: center; gap: 5px;">
                        <span class="material-symbols-outlined" style="font-size: 16px;">pending_actions</span>
                        Cursos que faltan registrar (${pendientes.length})
                    </div>
                    <div style="display: flex; flex-direction: column; gap: 7px;">
                        ${pendientes.map(c => {
                            const esSinIniciar = c.estado === 'SIN_INICIAR';
                            const fondo = esSinIniciar ? '#fef2f2' : '#fffbeb';
                            const borde = esSinIniciar ? '#fecaca' : '#fde68a';
                            const colorBadge = esSinIniciar ? '#dc2626' : '#d97706';
                            const textoBadge = esSinIniciar ? 'Sin iniciar' : 'En progreso';

                            return `
                                <div style="background: ${fondo}; border: 1px solid ${borde}; border-radius: 8px; padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                                    <div style="flex: 1; min-width: 190px;">
                                        <div style="font-size: 0.85rem; font-weight: 700; color: #1e293b;">
                                            ${escaparHtmlDash(c.nombreCurso)}
                                        </div>
                                        <div style="font-size: 0.73rem; color: #475569;">
                                            ${escaparHtmlDash(c.docenteNombre)} · Comp. completas: ${c.competenciasCompletas}/${c.totalCompetencias}
                                        </div>
                                    </div>
                                    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                                        <div style="width: 110px;">
                                            <div style="display: flex; justify-content: space-between; font-size: 0.72rem; font-weight: 700; color: #334155; margin-bottom: 2px;">
                                                <span>${c.porcentaje}%</span>
                                                <span>${c.notasRegistradas}/${c.totalEsperado}</span>
                                            </div>
                                            <div style="width: 100%; height: 6px; background: #e2e8f0; border-radius: 999px; overflow: hidden;">
                                                <div style="width: ${c.porcentaje}%; height: 100%; background: ${colorBadge};"></div>
                                            </div>
                                        </div>
                                        <span style="font-size: 0.74rem; font-weight: 700; color: ${colorBadge}; white-space: nowrap;">
                                            Faltan ${c.faltantes} ${c.faltantes === 1 ? 'nota' : 'notas'}
                                        </span>
                                        <span style="background: ${colorBadge}; color: #ffffff; font-size: 0.68rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; white-space: nowrap;">
                                            ${textoBadge}
                                        </span>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            ` : '';

            const bloqueSinConfigHtml = mostrarSinConfig ? `
                <div style="margin-top: 10px; font-size: 0.76rem; color: #64748b; background: #f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px; padding: 6px 10px;">
                    <strong>Sin evaluar aún (${sinConfigurar.length}):</strong>
                    ${sinConfigurar.map(c => `${escaparHtmlDash(c.nombreCurso)} (${c.estado === 'SIN_ALUMNOS' ? 'sin alumnos activos' : 'sin competencias'})`).join(', ')}
                </div>
            ` : '';

            htmlSecciones += `
                <div style="border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin-bottom: 12px; background: #ffffff;">
                    <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid #f1f5f9;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <span class="material-symbols-outlined" style="font-size: 20px; color: #29438F;">school</span>
                            <span style="font-size: 0.95rem; font-weight: 700; color: #0f172a;">
                                ${escaparHtmlDash(sec.nivel)} · ${escaparHtmlDash(sec.grado)} "${escaparHtmlDash(sec.nombre_sec)}"
                            </span>
                            <span style="font-size: 0.76rem; color: #64748b; font-weight: 600;">
                                (${sec.totalAlumnos} ${sec.totalAlumnos === 1 ? 'estudiante' : 'estudiantes'})
                            </span>
                        </div>
                        <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                            <span style="background: #dcfce7; color: #15803d; font-size: 0.72rem; font-weight: 700; padding: 3px 9px; border-radius: 999px;">
                                ✓ ${completos.length} completos
                            </span>
                            <span style="background: ${pendientes.length > 0 ? '#fee2e2' : '#f1f5f9'}; color: ${pendientes.length > 0 ? '#b91c1c' : '#475569'}; font-size: 0.72rem; font-weight: 700; padding: 3px 9px; border-radius: 999px;">
                                ${pendientes.length > 0 ? `Faltan ${pendientes.length}` : 'Al día'}
                            </span>
                            <span style="font-size: 0.76rem; font-weight: 700; color: #29438F; margin-left: 4px;">
                                ${secPct}%
                            </span>
                        </div>
                    </div>
                    ${bloqueCompletosHtml}
                    ${bloquePendientesHtml}
                    ${bloqueSinConfigHtml}
                </div>
            `;
        });

        if (!htmlSecciones) {
            let mensajeVacio = 'No se encontraron cursos para los filtros seleccionados.';
            if (estadoFiltro === 'PENDIENTES') {
                mensajeVacio = '¡Excelente! Todos los cursos de esta selección ya registraron sus notas al 100%.';
            } else if (estadoFiltro === 'COMPLETOS') {
                mensajeVacio = 'Todavía no hay cursos con el 100% de calificativos registrados en esta selección.';
            }
            htmlSecciones = `
                <div style="padding: 24px; text-align: center; color: #64748b; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; font-weight: 600;">
                    ${mensajeVacio}
                </div>
            `;
        }

        elLista.innerHTML = htmlSecciones;
    }


    //============================================
    // app.js - Cargar info del usuario

    async function cargarDatosUsuario(authUser) {
        try {
            const { data: usuario, error } = await supabaseClient
                .from('usuarios')
                .select('nombre_completo, id_rol, id_usu, roles(nombre_rol)')
                .eq('auth_id', authUser.id)
                .single();

            if (error) throw error;

            // 1. Obtener el nombre del rol en mayúsculas para la lógica interna de seguridad
            const nombreRol = usuario.roles?.nombre_rol ? usuario.roles.nombre_rol.toUpperCase() : '';
            
            // =================================================================
            // CORREGIDO: Formatear el Rol para el saludo (Solo primera letra en Mayúscula)
            // =================================================================
            const rolFormateado = nombreRol 
                ? nombreRol.charAt(0).toUpperCase() + nombreRol.slice(1).toLowerCase() 
                : '';

            // Saludo personalizado estético (Ej: "¡Hola, Docente RICARDO ALONSO...!")
            document.getElementById('user-welcome').innerText = `¡Hola, ${rolFormateado} ${usuario.nombre_completo}!`;

            // GUARDAR EL ROL GLOBALMENTE EN MAYÚSCULAS PARA RESPALDO DE SEGURIDAD INTERNA
            window.miRolUsuario = nombreRol;
            window.miIdRolUsuario = usuario.id_rol; 
            // =================================================================

            // Consulta dinámica de permisos por tabla
            const { data: rpData, error: rpError } = await supabaseClient
                .from('rol_permisos')
                .select('permisos!inner(slug)')
                .eq('id_rol', usuario.id_rol);

            if (rpError) throw rpError;

            const listaSlugs = rpData.map(item => item.permisos.slug);
            window.misPermisosUsuario = listaSlugs;


            //===========================================================
            // --- DENTRO DE TU FUNCIÓN cargarDatosUsuario(authUser) ---
            // Coloca este bloque justo antes de: configurarMenuPorRol(usuario.id_rol, listaSlugs);

                    // Inicializamos el contenedor global de secciones de tutoría
                    window.misSeccionesTutoria = [];

                    // Si el usuario es un Docente (id_rol === 4), buscamos si tiene el curso de Tutoría (id_curso = 14)
                    if (usuario.id_rol === 4) {
                        try {
                            const { data: tutorias, error: errTuto } = await supabaseClient
                                .from('cursos_asignados')
                                .select('id_sec')
                                .eq('id_usu', usuario.id_usu)
                                .eq('id_curso', 14); // 14 = ID del curso de Tutoría

                            if (!errTuto && tutorias) {
                                // Guardamos un arreglo plano de IDs de secciones: [1, 5, 12...]
                                window.misSeccionesTutoria = tutorias.map(t => t.id_sec);
                            }
                        } catch (tutoErr) {
                            console.error("Error al mapear asignación de tutoría:", tutoErr);
                        }
                    }


            configurarMenuPorRol(usuario.id_rol, listaSlugs);
            aplicarVisibilidadMenuSidebar();

            // Mostrar pestaña de permisos de rol si es Administrador
            const btnTabPermisos = document.getElementById('btn-tab-permisos');
            if (btnTabPermisos) {
                if (nombreRol === 'ADMINISTRADOR' || nombreRol === 'ADMIN') {
                    btnTabPermisos.style.display = 'block';
                } else {
                    btnTabPermisos.style.display = 'none';
                }
            }

            if (usuario.id_rol === 4) {
                cargarDashboardDocente(usuario.id_usu);
            } else if (usuario.id_rol === 5) {
                cargarDashboardPadre(usuario.id_usu);
            }

            // NUEVO: Carga el control de notas en el Dashboard si el rol tiene permiso
            cargarDashboardSupervisionNotas();

        } catch (error) {
            console.error("Error al cargar perfil y permisos:", error.message);
        }
    }


    async function cargarDashboardDocente(idUsu) {
        const dashboardContainer = document.getElementById('dashboard-content');
        if (!dashboardContainer) return;

        dashboardContainer.innerHTML = '<p style="text-align:center; padding:30px; color:#64748b; font-weight:600;">Sincronizando asignaciones académicas...</p>';

        try {
            // CORREGIDO: Añadimos id_curso e id_curso dentro del join de la relación fk_cursos
            const { data: asignaciones, error } = await supabaseClient
                .from('cursos_asignados')
                .select(`
                    id_asignacion,
                    id_sec,
                    id_curso,
                    cursos!fk_cursos(id_curso, nombre_curso),
                    secciones!fk_secciones(nombre_sec, grado, nivel)
                `)
                .eq('id_usu', idUsu);

            if (error) throw error;

            if (!asignaciones || asignaciones.length === 0) {
                dashboardContainer.innerHTML = `
                    <div class="card shadow-soft" style="text-align:center; padding: 40px 20px;">
                        <span class="material-symbols-outlined" style="font-size:48px; color:#94a3b8; margin-bottom:10px;">info</span>
                        <p style="color:#475569; font-weight:600; margin:0;">Aún no cuenta con cargas horarias asignadas para el año lectivo en curso.</p>
                        <small style="color:#94a3b8;">Por favor, contacte con la Dirección del plantel para su vinculación.</small>
                    </div>`;
                return;
            }

            // Agrupar asignaciones por combinación única de Grado + Nivel
            const gruposGrado = {};

            asignaciones.forEach(item => {
                if (!item.secciones) return;
                const grado = item.secciones.grado;
                const nivel = item.secciones.nivel;
                const key = `${grado}-${nivel}`.toUpperCase();

                if (!gruposGrado[key]) {
                    gruposGrado[key] = {
                        grado: grado,
                        nivel: nivel,
                        lista: []
                    };
                }
                gruposGrado[key].lista.push(item);
            });

            // Ordenar los bloques de grados de forma ascendente
            const clavesOrdenadas = Object.keys(gruposGrado).sort((a, b) => a.localeCompare(b));

            let html = '<div class="grid-cards-docente">';

            clavesOrdenadas.forEach(key => {
                const grupo = gruposGrado[key];
                
                html += `
                    <div class="card-grado-docente">
                        <div class="card-header-main">
                            <span class="material-symbols-outlined header-icon">school</span>
                            <div class="card-header-info">
                                <h3>${grupo.grado} Grado</h3>
                                <p>${grupo.nivel}</p>
                            </div>
                        </div>
                        
                        <button type="button" class="btn-card-toggle" onclick="toggleCardAccordion(this)">
                            <span>Ver Secciones y Cursos</span>
                            <span class="material-symbols-outlined toggle-icon">expand_more</span>
                        </button>
                        
                        <div class="card-accordion-content" style="display: none;">
                            <ul class="lista-asignaciones-card">`;

                grupo.lista.forEach(asig => {
                    const nombreCurso = asig.cursos?.nombre_curso || 'Curso no definido';
                    const nombreSec = asig.secciones?.nombre_sec || '-';
                    const idCurso = asig.id_curso || asig.cursos?.id_curso || 0;
                    
                    const detalleAula = `${grupo.grado} ${nombreSec} ${grupo.nivel}`;

                    const nombreCursoEscapado = nombreCurso.replace(/'/g, "\\'");
                    const detalleAulaEscapado = detalleAula.replace(/'/g, "\\'");

                    // CORREGIDO: Ahora pasamos idCurso de manera explícita como tercer parámetro
                    html += `
                        <li onclick="abrirModalVisualizacionNotas(${asig.id_asignacion}, ${asig.id_sec}, ${idCurso}, '${nombreCursoEscapado}', '${detalleAulaEscapado}')">
                            <div class="asig-item-left">
                                <span class="material-symbols-outlined item-icon">menu_book</span>
                                <span class="asig-name">${nombreCurso}</span>
                            </div>
                            <span class="badge-seccion"> "${nombreSec}"</span>
                        </li>`;
                });

                html += `
                            </ul>
                        </div>
                    </div>`;
            });

            html += '</div>';
            dashboardContainer.innerHTML = html;

        } catch (err) {
            console.error("Error estructurando el Dashboard del Docente:", err.message);
            dashboardContainer.innerHTML = '<p style="color:red; font-weight:600; text-align:center;">Fallo de enlace al procesar el dashboard.</p>';
        }
    }

    /**
     * Abre una ventana modal dinámica en MODO LECTURA con la sábana completa de notas.
     */
    async function abrirModalVisualizacionNotas(idAsignacion, idSec, idCurso, nombreCurso, detalleAula) {
        // 1. Construcción del esqueleto del Modal en el DOM
        const modalOverlay = document.createElement('div');
        modalOverlay.className = 'modal-view-overlay';
        
        modalOverlay.innerHTML = `
            <div class="modal-view-box" style="max-width: 950px;">
                <div class="modal-view-header">
                    <div class="modal-view-title">
                        <h3>Registro Histórico de Calificaciones</h3>
                        <p>${nombreCurso} - ${detalleAula}</p>
                    </div>
                    <button class="btn-modal-view-close" title="Cerrar ventana">
                        <span class="material-symbols-outlined">close</span>
                    </button>
                </div>
                <div class="modal-view-body">
                    <div style="text-align:center; padding:30px; color:#64748b;" id="modal-view-loading">
                        Sincronizando registros y competencias evaluativas...
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(modalOverlay);
        setTimeout(() => modalOverlay.classList.add('modal-open'), 10);

        const modalBody = modalOverlay.querySelector('.modal-view-body');

        const cerrarModal = () => {
            modalOverlay.classList.remove('modal-open');
            setTimeout(() => modalOverlay.remove(), 220);
        };

        modalOverlay.querySelector('.btn-modal-view-close').addEventListener('click', cerrarModal);
        modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) cerrarModal(); });

        // 2. Consulta transaccional de 4 fuentes de datos en paralelo
        try {
            const [resMatriculas, resNotas, resPeriodos, resCompetencias] = await Promise.all([
                // CORREGIDO: Aseguramos la selección de id_est tanto en la matrícula como en el objeto interno del estudiante
                supabaseClient.from('matriculas').select('id_est, estudiantes(id_est, apellido_paterno, apellido_materno, nombres)').eq('id_sec', idSec).eq('estado', 'ACTIVO'),
                supabaseClient.from('calificaciones').select('id_est, id_escala, id_periodo, id_competencia').eq('id_asignacion', idAsignacion),
                supabaseClient.from('periodos_evaluacion').select('id_periodo, nombre_periodo').order('fecha_inicio', { ascending: true }),
                supabaseClient.from('competencias').select('id_competencia, descripcion_competencia').eq('id_curso', idCurso).order('id_competencia', { ascending: true })
            ]);

            if (resMatriculas.error) throw resMatriculas.error;
            if (resNotas.error) throw resNotas.error;
            if (resPeriodos.error) throw resPeriodos.error;
            if (resCompetencias.error) throw resCompetencias.error;

            // CORREGIDO: Mapeo seguro utilizando un operador lógico de respaldo para el id_est
            const listaAlumnos = (resMatriculas.data || []).map(m => ({
                id_est: m.id_est || m.estudiantes?.id_est, 
                nombre_completo: `${m.estudiantes?.apellido_paterno || ''} ${m.estudiantes?.apellido_materno || ''}, ${m.estudiantes?.nombres || ''}`.toUpperCase()
            })).sort((a, b) => a.nombre_completo.localeCompare(b.nombre_completo));

            const periodos = resPeriodos.data || [];
            const notas = resNotas.data || [];
            const competencias = resCompetencias.data || [];

            if (listaAlumnos.length === 0) {
                modalBody.innerHTML = '<p style="text-align:center; color:#64748b;">No existen estudiantes matriculados en esta sección.</p>';
                return;
            }

            if (competencias.length === 0) {
                modalBody.innerHTML = '<p style="text-align:center; color:#64748b; padding:20px;">No se han configurado las competencias curriculares para este curso en la base de datos.</p>';
                return;
            }

            // 3. Renderizar la Sábana de Notas con cabecera de doble nivel (Matriz)
            let tableHtml = `
                <div style="overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 10px; box-shadow: inset 0 2px 4px rgba(0,0,0,0.01);">
                    <table style="width:100%; border-collapse:collapse; text-align:left; font-size:0.85rem;">
                        <thead>
                            <tr style="background:#f8fafc; border-bottom:1px solid #e2e8f0; color:#475569;">
                                <th rowspan="2" style="padding:12px; width:45px; text-align:center; border-right:1px solid #e2e8f0; font-weight:700;">N°</th>
                                <th rowspan="2" style="padding:12px; min-width:240px; border-right:1px solid #e2e8f0; font-weight:700;">Apellidos y Nombres</th>`;
            
            periodos.forEach(p => {
                tableHtml += `<th colspan="${competencias.length}" style="padding:10px; text-align:center; border-right:1px solid #e2e8f0; background:#f1f5f9; color:#0284c7; font-weight:700; font-size:0.8rem;">${p.nombre_periodo}</th>`;
            });

            tableHtml += `
                            </tr>
                            <tr style="background:#f8fafc; border-bottom:2px solid #e2e8f0; color:#64748b;">`;
            
            periodos.forEach(p => {
                competencias.forEach((comp, cIdx) => {
                    tableHtml += `<th style="padding:6px 4px; text-align:center; font-weight:700; font-size:0.72rem; border-right:1px solid #e2e8f0; background:#fafafa;" title="${comp.descripcion_competencia}">C${cIdx + 1}</th>`;
                });
            });

            tableHtml += `
                            </tr>
                        </thead>
                        <tbody>`;

            // Construcción de filas por estudiante
            listaAlumnos.forEach((alumno, index) => {
                tableHtml += `
                    <tr style="border-bottom:1px solid #f1f5f9; transition: background 0.15s;">
                        <td style="padding:8px; text-align:center; font-weight:bold; color:#94a3b8; border-right:1px solid #f1f5f9;">${index + 1}</td>
                        <td style="padding:8px; font-weight:600; color:#334155; border-right:1px solid #f1f5f9;">${alumno.nombre_completo}</td>`;

                // Mapeo cruzado exacto: Periodo ──> Competencia ──> Nota Alumno
                periodos.forEach(p => {
                    competencias.forEach(comp => {
                        // CORREGIDO: Se cambia '===' por '==' para evitar fallos de tipo String/Number
                        const notaReg = notas.find(n => 
                            n.id_est == alumno.id_est && 
                            n.id_periodo == p.id_periodo && 
                            n.id_competencia == comp.id_competencia
                        );
                        
                        tableHtml += `<td style="padding:6px 4px; text-align:center; vertical-align:middle; border-right:1px solid #f1f5f9;">`;
                        
                        if (notaReg && notaReg.id_escala) {
                            tableHtml += `<span class="badge-nota-view nota-${notaReg.id_escala.toLowerCase()}">${notaReg.id_escala}</span>`;
                        } else {
                            tableHtml += `<span class="sin-nota">─</span>`;
                        }
                        
                        tableHtml += `</td>`;
                    });
                });

                tableHtml += `</tr>`;
            });

            tableHtml += `
                        </tbody>
                    </table>
                </div>`;

            // 4. Inyección dinámica de Leyenda informativa de Competencias
            let leyendaHtml = `
                <div style="margin-top:20px; padding:15px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px;">
                    <h4 style="margin:0 0 10px 0; font-size:0.8rem; color:#475569; text-transform:uppercase; letter-spacing:0.5px; font-weight:700; display:flex; align-items:center; gap:6px;">
                        <span class="material-symbols-outlined" style="font-size:18px; color:#007bff;">info</span> Leyenda de Competencias del Curso
                    </h4>
                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:10px; font-size:0.8rem; color:#475569;">`;

            competencias.forEach((comp, cIdx) => {
                leyendaHtml += `<div style="line-height:1.4;"><strong style="color:#0284c7;">C${cIdx + 1}:</strong> ${comp.descripcion_competencia}</div>`;
            });

            leyendaHtml += `
                    </div>
                </div>
                <div style="margin-top:15px; display:flex; align-items:center; gap:6px; color:#94a3b8; font-size:0.78rem; font-weight:600; justify-content: flex-end;">
                    <span class="material-symbols-outlined" style="font-size:15px;">lock</span> Cuadro oficial sincronizado en modo de solo lectura.
                </div>`;

            modalBody.innerHTML = tableHtml + leyendaHtml;

        } catch (err) {
            console.error("Error en modal de visualización:", err);
            modalBody.innerHTML = `<p style="color:red; text-align:center; font-weight:600; padding:20px;">Error al compilar la sábana histórica: ${err.message}</p>`;
        }
    }



    async function cargarDashboardPadre(idUsu) {
        const dashboardContainer = document.getElementById('dashboard-content');
        dashboardContainer.innerHTML = '<p>Consultando información de tus hijos...</p>';

        try {
            // 1. Buscamos a los hijos vinculados a este responsable
            const { data: hijos, error } = await supabaseClient
                .from('usuarios')
                .select(`
                    id_usu,
                    responsables!inner(
                        id_res,
                        estudiantes_responsables(
                            estudiantes(id_est, nombres, apellido_paterno)
                        )
                    )
                `)
                .eq('id_usu', idUsu)
                .single();

            if (error) throw error;

            const listaHijos = hijos.responsables[0].estudiantes_responsables;

            let html = '<div class="grid-cards">';
            
            // Para cada hijo, generamos una tarjeta de resumen
            for (let item of listaHijos) {
                const est = item.estudiantes;
                
                // Verificamos deuda usando la función RPC que creamos en SQL
                const { data: tieneDeuda } = await supabaseClient.rpc('fn_estudiante_tiene_deuda', { p_id_est: est.id_est });

                html += `
                    <div class="card shadow">
                        <div style="display:flex; justify-content:between; align-items:center;">
                            <h3>${est.nombres}</h3>
                            <span class="badge ${tieneDeuda ? 'bg-danger' : 'bg-success'}">
                                ${tieneDeuda ? 'Pago Pendiente' : 'Al día'}
                            </span>
                        </div>
                        <p>Resumen académico del mes</p>
                        <button class="btn-primary" style="width:100%; margin-top:10px;" onclick="verProgreso('${est.id_est}')">
                            Ver Libreta / Notas
                        </button>
                    </div>
                `;
            }
            
            html += '</div>';
            dashboardContainer.innerHTML = html;

        } catch (err) {
            dashboardContainer.innerHTML = '<p>Bienvenido. Selecciona una opción del menú para comenzar.</p>';
            console.error(err);
        }
    }

    function configurarMenuPorRol(idRol, permisosSlugs = []) {
        // 1. Restablecer y aplicar lógica estática heredada por roles generales
        if (idRol == 5) { // Responsable / Padre
            document.querySelectorAll('.role-docente').forEach(el => el.style.display = 'none');
            document.querySelectorAll('.role-admin').forEach(el => el.style.display = 'none');
            document.querySelectorAll('.role-estudiante').forEach(el => el.style.display = 'block');
        } else if (idRol == 4) { // Docente
            document.querySelectorAll('.role-estudiante').forEach(el => el.style.display = 'none');
            document.querySelectorAll('.role-admin').forEach(el => el.style.display = 'none');
            document.querySelectorAll('.role-docente').forEach(el => el.style.display = 'block');
        }

        // Identificar si es Administrador para el Bypass de seguridad
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        
        if (esAdmin) {
            document.querySelectorAll('.role-admin').forEach(el => el.style.display = 'block');
            document.querySelectorAll('.role-docente').forEach(el => el.style.display = 'block');
            document.querySelectorAll('.role-estudiante').forEach(el => el.style.display = 'none');
        }

        // -----------------------------------------------------------------
        // CONTROL DINÁMICO POR ACCESOS DE TABLA DE PERMISOS
        // -----------------------------------------------------------------
        const modulosProtegidos = ['marcar-asistencia', 'configuracion', 'evaluacion'];

        modulosProtegidos.forEach(slug => {
            const enlaceMenu = document.querySelector(`.nav-links a[onclick*="${slug}"]`);
            if (enlaceMenu) {
                const itemLista = enlaceMenu.closest('li');
                if (itemLista) {
                    if (permisosSlugs.includes(slug) || (esAdmin && slug === 'configuracion')) {
                        itemLista.style.display = ''; 
                    } else {
                        itemLista.style.display = 'none'; 
                    }
                }
            }
        });

        // =================================================================
        // CONTROL EXCLUSIVO PARA EL MÓDULO "VER SECCIÓN" (TUTORÍA)
        // =================================================================
        const enlaceVerSeccion = document.querySelector(`.nav-links a[onclick*="ver-seccion"]`);
        if (enlaceVerSeccion) {
            const itemListaVerSeccion = enlaceVerSeccion.closest('li');
            if (itemListaVerSeccion) {
                const tieneTutoriaAsignada = window.misSeccionesTutoria && window.misSeccionesTutoria.length > 0;

                if (esAdmin || tieneTutoriaAsignada) {
                    itemListaVerSeccion.style.display = '';
                } else {
                    itemListaVerSeccion.style.display = 'none';
                }
            }
        }

        // =================================================================
        // CONTROL PARA EL MÓDULO "MI PROGRESO" (ADMIN / ESTUDIANTE / PERMISOS)
        // =================================================================
        const enlaceProgreso = document.querySelector(`.nav-links a[onclick*="mi-progreso"]`);
        if (enlaceProgreso) {
            const itemListaProgreso = enlaceProgreso.closest('li');
            if (itemListaProgreso) {
                const permisosProgreso = ['progreso_individual', 'progreso_seccion', 'progreso_consolidado'];
                const tieneAccesoProgreso = Array.isArray(permisosSlugs) && permisosSlugs.some(slug => permisosProgreso.includes(slug));

                if (esAdmin || idRol == 5 || tieneAccesoProgreso) {
                    itemListaProgreso.style.display = 'block';
                } else {
                    itemListaProgreso.style.display = 'none';
                }
            }
        }
    }


    //===========================================================
    // Función para manejar las pestañas internas de Configuración
    async function openConfigTab(tabName) {
        // 1. Lógica visual: Ocultar contenidos y limpiar botones
        document.querySelectorAll('.config-tab-content').forEach(t => t.style.display = 'none');
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        
        // 2. Mostrar el contenedor correspondiente (tab-nombre)
        const targetTab = document.getElementById('tab-' + tabName);
        if (targetTab) {
            targetTab.style.display = 'block';
        }
        
        // 3. Marcar botón como activo
        if (event && event.currentTarget) {
            event.currentTarget.classList.add('active');
        }

        // ==========================================
        // LÓGICA ESPECÍFICA POR PESTAÑA
        // ==========================================

        // --- NUEVO: Interceptor de Seguridad y Carga de Permisos por Rol ---
        // --- CORREGIDO: Validación directa usando la variable global ya verificada ---
        if (tabName === 'permisos-man') {
            const rolActual = window.miRolUsuario || '';
            
            // Si no es administrador, bloqueamos el acceso de inmediato
            if (rolActual !== 'ADMINISTRADOR' && rolActual !== 'ADMIN') {
                alert("Acceso denegado: Esta sección requiere privilegios de Administrador.");
                return; // Corta la ejecución
            }

            // Si es administrador, cargamos la matriz de permisos directamente
            await inicializarModuloPermisos();
        }

    
        // --- CORRECCIÓN: Cargar selectores de asignación de cursos ---
        if (tabName === 'asignacion-man') {
            await cargarSelectsAsignacion();
        }

        // --- Gestión de Feriados ---
        if (tabName === 'feriados-man') {
            await cargarFeriados();
        }

        // --- Gestión de Horarios ---
        if (tabName === 'horarios') {
            listarHorarios();
        }

        // --- Gestión de Periodos ---
        if (tabName === 'periodos') {
            await inicializarTabPeriodos();
        }

        // --- Usuarios: Listado ---
        if (tabName === 'usuarios-lista') {
            const selectRol = document.getElementById('filtro-user-rol');
            if (selectRol && selectRol.options.length <= 1) {
                await cargarRolesFiltro();
            }
            const selectAnioLista = document.getElementById('select-anio-migrar-lista');
            if (selectAnioLista && selectAnioLista.options.length <= 1) {
                await cargarAniosMigracion();
            }
            listarUsuarios();
        }
        
        // --- Usuarios: Registro Masivo ---
        if (tabName === 'usuarios-reg') {
            const selectAnioReg = document.getElementById('select-anio-migrar');
            if (selectAnioReg && selectAnioReg.options.length <= 1) {
                await cargarAniosMigracion();
            }
        }

        // --- Cursos ---
        if (tabName === 'cursos-man') {
            listarCursos();
        }
    }

    let personasPendientes = [];

    async function buscarPendientes() {
        const idAnio = document.getElementById('select-anio-migrar').value;
        const nivelSeleccionado = document.getElementById('select-nivel-migrar').value; // Capturamos el nivel
        const listaDiv = document.getElementById('lista-pendientes');
        const btnMigrar = document.getElementById('btn-migrar-todo');

        // Validación: Ahora pedimos ambos filtros
        if (!idAnio || !nivelSeleccionado) {
            alert("Por favor, seleccione el Año Académico y el Nivel.");
            return;
        }

        listaDiv.innerHTML = `<p style="color: blue;">Buscando alumnos de ${nivelSeleccionado}...</p>`;
        btnMigrar.style.display = 'none';

        try {
            const { data: usuariosExistentes } = await supabaseClient.from('usuarios').select('usuario');
            const dnisExistentes = new Set(usuariosExistentes.map(u => u.usuario));

            // Consulta con el nuevo filtro de Nivel aplicado a la tabla 'secciones'
            const { data, error } = await supabaseClient
                .from('matriculas')
                .select(`
                    id_est,
                    estudiantes (
                        dni, nombres, apellido_paterno, apellido_materno,
                        estudiantes_responsables!inner (
                            responsables (dni, nombres, apellido_paterno, apellido_materno)
                        )
                    ),
                    secciones!inner (
                        grado,
                        nombre_sec,
                        id_anio,
                        nivel
                    )
                `)
                .eq('secciones.id_anio', idAnio)
                .eq('secciones.nivel', nivelSeleccionado); // <-- FILTRO DE NIVEL AÑADIDO

            if (error) throw error;

            personasPendientes = data.map(m => {
                const est = m.estudiantes;
                const res = est?.estudiantes_responsables?.[0]?.responsables;
                const grado = m.secciones?.grado || 'N/A';
                const seccion = m.secciones?.nombre_sec || 'N/A';

                if (!est || !res) return null;

                const estValido = est.dni?.length >= 8 && !dnisExistentes.has(est.dni);
                const resValido = res.dni?.length >= 8;

                if (estValido && resValido) {
                    return {
                        est_dni: est.dni,
                        est_nombre: `${est.apellido_paterno} ${est.apellido_materno}, ${est.nombres}`,
                        res_dni: res.dni,
                        res_nombre: `${res.apellido_paterno} ${res.apellido_materno}, ${res.nombres}`,
                        res_tiene_cuenta: dnisExistentes.has(res.dni),
                        salon: `${grado} - ${seccion}`
                    };
                }
                return null;
            }).filter(item => item !== null);

            if (personasPendientes.length === 0) {
                listaDiv.innerHTML = `<div class="card" style="background:#fff3cd; padding:10px;">
                    No se encontraron registros pendientes en ${nivelSeleccionado} para este año.
                </div>`;
                return;
            }

            // 4. Dibujar la tabla
            let html = `
                <table class="tabla-app">
                    <thead>
                        <tr>
                            <th><input type="checkbox" id="check-all" onclick="toggleTodos(this)"></th>
                            <th>Grado/Sección</th>
                            <th>Estudiante (DNI)</th>
                            <th>Responsable (DNI)</th>
                            <th>Estado Responsable</th>
                        </tr>
                    </thead>
                    <tbody>
            `;

            personasPendientes.forEach((p, i) => {
                html += `
                    <tr>
                        <td><input type="checkbox" class="check-persona" value="${i}"></td>
                        <td><small>${p.salon}</small></td>
                        <td><b>${p.est_nombre}</b><br><small>${p.est_dni}</small></td>
                        <td>${p.res_nombre}<br><small>${p.res_dni}</small></td>
                        <td>${p.res_tiene_cuenta ? 
                            '<span style="color:green; font-weight:bold;">Cuenta Activa</span>' : 
                            '<span style="color:orange;">Pendiente de cuenta</span>'}</td>
                    </tr>
                `;
            });

            html += '</tbody></table>';
            listaDiv.innerHTML = html;
            btnMigrar.style.display = 'block';

            // Re-asignar eventos a los checkboxes
            document.querySelectorAll('.check-persona').forEach(cb => {
                cb.addEventListener('change', actualizarContadorSeleccionados);
            });
            
            actualizarContadorSeleccionados();

        } catch (err) {
            console.error("Error en buscarPendientes:", err.message);
            listaDiv.innerHTML = `<p style="color:red">Error: ${err.message}</p>`;
        }
    }

    // Función auxiliar para el checkbox maestro
    function toggleTodos(source) {
        const checkboxes = document.querySelectorAll('.check-persona');
        checkboxes.forEach(cb => {
            cb.checked = source.checked;
        });
        
        // Actualizar el contador después de marcar/desmarcar todos
        actualizarContadorSeleccionados();
    }

    function actualizarContadorSeleccionados() {
        const seleccionados = document.querySelectorAll('.check-persona:checked').length;
        const btnMigrar = document.getElementById('btn-migrar-todo');
        
        if (btnMigrar) {
            btnMigrar.innerHTML = `<span class="material-symbols-outlined">group_add</span> Registrar Seleccionados (${seleccionados})`;
            
            // Opcional: Deshabilitar el botón si no hay nadie seleccionado
            btnMigrar.disabled = (seleccionados === 0);
        }
    }

    async function ejecutarMigracionMasiva() {
        const seleccionados = document.querySelectorAll('.check-persona:checked');
        if (seleccionados.length === 0) {
            alert("Seleccione al menos un registro.");
            return;
        }

        const btn = document.getElementById('btn-migrar-todo');
        btn.disabled = true;
        btn.innerText = "Procesando registros...";

        let exitos = 0;
        let errores = 0;

        // Usamos un Set para no intentar registrar al mismo padre dos veces en el mismo bucle
        const padresProcesados = new Set();

        for (let cb of seleccionados) {
            const data = personasPendientes[cb.value];

            try {
                // 1. REGISTRAR AL RESPONSABLE (Si no tiene cuenta y no lo hemos procesado ya)
                if (!data.res_tiene_cuenta && !padresProcesados.has(data.res_dni)) {
                    await supabaseClient.functions.invoke('registro-masivo', {
                        body: { 
                            action: 'create', // <--- NUEVO
                            dni: data.res_dni, 
                            nombre: data.res_nombre, 
                            id_rol: 5 
                        }
                    });
                    padresProcesados.add(data.res_dni);
                }

                // 2. REGISTRAR AL ESTUDIANTE
                const { error: errorEst } = await supabaseClient.functions.invoke('registro-masivo', {
                    body: { 
                        action: 'create', // <--- NUEVO
                        dni: data.est_dni, 
                        nombre: data.est_nombre, 
                        id_rol: 6 
                    }
                });

                if (errorEst) throw errorEst;
                exitos++;

            } catch (err) {
                console.error(`Error en DNI ${data.est_dni}:`, err.message);
                errores++;
            }
        }

        alert(`Sincronización terminada.\nEstudiantes creados: ${exitos}\nErrores: ${errores}`);
        btn.disabled = false;
        btn.innerText = "Registrar Seleccionados";
        
        if (typeof buscarPendientes === 'function') {
            buscarPendientes(); // Recargar lista para que los que ya tienen cuenta desaparezcan
        }
    }


    //=====================================================================
    // Registro Manual

    // Registro Manual
    const formManual = document.getElementById('form-registro-manual');

    if (formManual) {
        formManual.addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const dni = document.getElementById('reg-dni').value.trim();
            const nombre = document.getElementById('reg-nombre').value.trim();
            const rol = document.getElementById('reg-rol').value;
            const msgDiv = document.getElementById('reg-manual-msg');

            if (dni.length < 8) {
                msgDiv.innerText = "El DNI debe tener al menos 8 dígitos.";
                msgDiv.style.color = "red";
                return;
            }

            msgDiv.innerText = "Procesando registro...";
            msgDiv.style.color = "blue";

            try {
                // Invocamos la Edge Function con el campo 'action'
                const { data, error } = await supabaseClient.functions.invoke('registro-masivo', {
                    body: { 
                        action: 'create', // <--- ESTA ES LA LÍNEA CLAVE
                        dni: dni, 
                        nombre: nombre, 
                        id_rol: parseInt(rol) 
                    }
                });

                if (error) throw error;

                msgDiv.innerText = "¡Usuario registrado con éxito! Contraseña: " + dni;
                msgDiv.style.color = "green";
                formManual.reset();

                // Opcional: Si tienes abierta la pestaña de listado, actualízala
                if (typeof listarUsuarios === 'function') {
                    listarUsuarios();
                }

            } catch (error) {
                console.error("Error en registro manual:", error.message);
                msgDiv.innerText = "Error: " + error.message;
                msgDiv.style.color = "red";
            }
        });
    }
    
    
    
    //=====================================================================

    async function confirmarActivacion(idPeriodo, nombre) {
        if (confirm(`¿Estás seguro de activar el ${nombre}? Esto cerrará cualquier otro periodo abierto.`)) {
            try {
                const { error } = await supabaseClient.rpc('fn_activar_periodo', { 
                    p_id_periodo: idPeriodo 
                });

                if (error) throw error;

                alert("¡Periodo activado con éxito!");
                await cargarListaPeriodos(); // Refrescamos la tabla

            } catch (err) {
                alert("Error al activar: " + err.message);
            }
        }
    }

    async function confirmarCierrePeriodo(idPeriodo, nombre) {
        if (confirm(`¿Estás seguro de cerrar el periodo "${nombre}"? Una vez cerrado, no se podrán registrar ni modificar calificaciones en este periodo.`)) {
            try {
                const { error } = await supabaseClient
                    .from('periodos_evaluacion')
                    .update({ activo: false })
                    .eq('id_periodo', idPeriodo);

                if (error) throw error;

                alert("¡Periodo cerrado con éxito!");
                await cargarListaPeriodos(); // Refrescamos la tabla

            } catch (err) {
                alert("Error al cerrar el periodo: " + err.message);
            }
        }
    }


    //=====================================================================
    async function cargarRolesFiltro() {
        const select = document.getElementById('filtro-user-rol');
        if (!select) return;

        try {
            const { data: roles, error } = await supabaseClient
                .from('roles')
                .select('*')
                .order('nombre_rol', { ascending: true });

            if (error) throw error;

            select.innerHTML = '<option value="">Todos los Roles</option>';
            roles.forEach(rol => {
                const opt = document.createElement('option');
                opt.value = rol.id_rol;
                opt.textContent = rol.nombre_rol;
                select.appendChild(opt);
            });
        } catch (err) {
            console.error("Error al cargar roles:", err.message);
        }
    }
    
    async function listarUsuarios() {
        const container = document.getElementById('tabla-usuarios-container');
        const idAnio = document.getElementById('select-anio-migrar-lista').value;
        const rolFiltro = document.getElementById('filtro-user-rol').value;
        const nivelFiltro = document.getElementById('filtro-user-nivel').value;
        const gradoFiltro = document.getElementById('filtro-user-grado').value;
        const busqueda = document.getElementById('buscar-usuario').value.toLowerCase().trim();

        container.innerHTML = '<p>Cruzando datos de familia y academia...</p>';

        try {
            // 1. Mapeo Académico Complejo (Estudiantes y sus Padres)
            let mapaAcademico = {}; // Estructura: { "DNI": [ {nivel, grado}, ... ] }

            if (idAnio) {
                const { data: matData } = await supabaseClient
                    .from('matriculas')
                    .select(`
                        estudiantes (
                            dni,
                            estudiantes_responsables ( responsables (dni) )
                        ),
                        secciones!inner ( nivel, grado, id_anio, nombre_sec )
                    `)
                    .eq('secciones.id_anio', idAnio);

                matData?.forEach(m => {
                    const info = {
                        nivel: m.secciones.nivel,
                        grado: m.secciones.grado.replace('°', '').trim(),
                        seccion: m.secciones.nombre_sec
                    };

                    // Vincular al Estudiante
                    const sDni = m.estudiantes.dni.toString().trim();
                    if (!mapaAcademico[sDni]) mapaAcademico[sDni] = [];
                    mapaAcademico[sDni].push(info);

                    // Vincular a sus Responsables
                    m.estudiantes.estudiantes_responsables?.forEach(rel => {
                        const rDni = rel.responsables.dni.toString().trim();
                        if (!mapaAcademico[rDni]) mapaAcademico[rDni] = [];
                        // Evitamos duplicar el mismo salón para el padre si ya se agregó por un hermano en el mismo salón
                        const yaExiste = mapaAcademico[rDni].some(x => x.nivel === info.nivel && x.grado === info.grado);
                        if (!yaExiste) mapaAcademico[rDni].push(info);
                    });
                });
            }

            // 2. Obtener Usuarios
            const { data: usuarios, error } = await supabaseClient
                .from('usuarios')
                .select(`*, roles:id_rol(nombre_rol)`)
                .order('nombre_completo', { ascending: true });

            if (error) throw error;

            // 3. Aplicar Filtros
            const usuariosFiltrados = usuarios.filter(u => {
                const dniU = u.usuario.toString().trim();
                const salones = mapaAcademico[dniU] || []; // Array de salones vinculados

                const coincideBusqueda = u.nombre_completo.toLowerCase().includes(busqueda) || dniU.includes(busqueda);
                const coincideRol = rolFiltro === "" || u.id_rol.toString() === rolFiltro;
                
                // Un usuario coincide con nivel/grado si AL MENOS UNO de sus salones vinculados coincide
                const coincideNivel = nivelFiltro === "" || salones.some(s => s.nivel === nivelFiltro);
                const coincideGrado = gradoFiltro === "" || salones.some(s => s.grado === gradoFiltro);

                return coincideBusqueda && coincideRol && coincideNivel && coincideGrado;
            });

            // 4. Dibujar Tabla
            dibujarTablaFinal(usuariosFiltrados, mapaAcademico, container);

        } catch (err) {
            console.error(err);
            container.innerHTML = '<p style="color:red">Error al cargar listado.</p>';
        }
    }

    function dibujarTablaFinal(usuarios, mapa, container) {
        if (usuarios.length === 0) {
            container.innerHTML = '<p>No se encontraron resultados.</p>';
            return;
        }

        let html = `<table class="tabla-app"><thead><tr>
            <th>DNI / Usuario</th>
            <th>Nombre Completo</th>
            <th>Rol</th>
            <th>Ubicación (Hijos/Propio)</th>
            <th>Estado</th>
            <th>Acciones</th>
        </tr></thead><tbody>`;

        usuarios.forEach(u => {
            const dniU = u.usuario.toString().trim();
            const salones = mapa[dniU] || [];
            
            const btnColor = u.activo ? 'btn-warning' : 'btn-success';
            const btnText = u.activo ? 'Deshabilitar' : 'Habilitar';
            const statusLabel = u.activo ? '<span class="badge-success">Activo</span>' : '<span class="badge-error">Inactivo</span>';

            const nombreLimpio = u.nombre_completo.replace(/'/g, "\\'");
            const rolNombre = u.roles?.nombre_rol || 'N/A';
            
            let infoAcadQR = "";
            if (u.id_rol === 6 && salones.length > 0) {
                const s = salones[0];
                infoAcadQR = `${s.nivel} - ${s.grado}° ${s.seccion}`;
            }

            let ubicacionHtml = salones.length > 0 
                ? salones.map(s => `<div class="badge-info">${s.nivel} ${s.grado}°</div>`).join('')
                : '<span style="color:gray">Personal / Externo</span>';

            html += `
                <tr>
                    <td><b>${dniU}</b></td>
                    <td>${u.nombre_completo}</td>
                    <td><small>${u.roles?.nombre_rol || 'N/A'}</small></td>
                    <td>${ubicacionHtml}</td>
                    <td>${statusLabel}</td>
                    <td style="display:flex; gap:5px;">
                        <button class="btn-primary btn-sm" 
                            onclick="verQRUsuario('${u.auth_id}', '${nombreLimpio}', '${rolNombre}', '${infoAcadQR}')" 
                            title="Ver QR">
                            <span class="material-symbols-outlined" style="font-size:16px;">qr_code_2</span>
                        </button>

                        <button class="btn-sm ${btnColor}" 
                            onclick="cambiarEstadoUsuario('${u.auth_id}', ${!u.activo})">
                            ${btnText}
                        </button>

                        <button class="btn-primary btn-sm" style="background-color: #64748b; border-color: #64748b;"
                            onclick="modificarPasswordUsuario('${u.auth_id}', '${dniU}', '${nombreLimpio}')" 
                            title="Modificar Contraseña">
                            <span class="material-symbols-outlined" style="font-size:16px;">lock_reset</span>
                        </button>

                        <button class="btn-error btn-sm" onclick="eliminarUsuario('${u.auth_id}', '${u.nombre_completo}')">
                            <span class="material-symbols-outlined" style="font-size:16px;">delete</span>
                        </button>
                    </td>
                </tr>`;
        });

        html += '</tbody></table>';
        container.innerHTML = html;
    }

    

    // FUNCIONES DE ACCIÓN
    async function cambiarEstadoUsuario(authId, nuevoEstado) {
        if (!confirm(`¿Desea ${nuevoEstado ? 'habilitar' : 'deshabilitar'} este usuario?`)) return;

        const { error } = await supabaseClient.functions.invoke('registro-masivo', {
            body: { action: 'toggle_status', auth_id: authId, activo: nuevoEstado }
        });

        if (error) alert("Error: " + error.message);
        else listarUsuarios();
    }

    async function eliminarUsuario(authId, nombre) {
        if (!confirm(`¿Está seguro de ELIMINAR permanentemente a ${nombre}? Esta acción no se puede deshacer.`)) return;

        const { error } = await supabaseClient.functions.invoke('registro-masivo', {
            body: { action: 'delete', auth_id: authId }
        });

        if (error) alert("Error: " + error.message);
        else listarUsuarios();
    }





    //============================================================================
    function verQRUsuario(authId, nombre, rol, infoAcad) {
        const modal = document.getElementById('modal-qr');
        const container = document.getElementById('qrcode-container');
        
        container.innerHTML = "";
        document.getElementById('qr-nombre').innerText = nombre;
        document.getElementById('qr-rol').innerText = rol;

        // Si hay info académica (es estudiante), le damos formato bonito
        if (infoAcad) {
            // Separamos el nivel/grado de la sección para ponerle comillas solo a la letra
            const partes = infoAcad.split(' '); 
            const seccion = partes.pop(); // La última palabra (la letra)
            const resto = partes.join(' '); // El resto (Nivel - Grado°)
            document.getElementById('qr-info-acad').innerText = `${resto} "${seccion}"`;
        } else {
            document.getElementById('qr-info-acad').innerText = "";
        }

        new QRCode(container, {
            text: authId,
            width: 180,
            height: 180,
            correctLevel : QRCode.CorrectLevel.H
        });

        modal.style.display = "flex";
    }

    function cerrarModalQR() {
        document.getElementById('modal-qr').style.display = "none";
    }


    //===================================================================================
    // Mostrar u ocultar campos según el tipo de grupo
    function toggleInputsGrupo() {
        const tipo = document.getElementById('hor-tipo-grupo').value;
        document.getElementById('group-rol').style.display = tipo === 'ROL' ? 'block' : 'none';
        document.getElementById('group-grado').style.display = tipo === 'GRADO_NIVEL' ? 'block' : 'none';
        
        if (tipo === 'GRADO_NIVEL') {
            const div = document.getElementById('checks-grados');
            const grados = ['1°', '2°', '3°', '4°', '5°', '6°'];
            div.innerHTML = grados.map(g => `<label><input type="checkbox" value="${g}"> ${g}</label>`).join('');
        }
    }

    // Guardar Horario
    document.getElementById('form-nuevo-horario')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tipo = document.getElementById('hor-tipo-grupo').value;
        let valorGrupo = {};

        if (tipo === 'ROL') {
            const roles = Array.from(document.querySelectorAll('#group-rol input:checked')).map(i => parseInt(i.value));
            // Mapeo especial para el grupo unificado (4,7,3)
            if (roles.includes(4)) roles.push(7, 3);
            valorGrupo = { roles: [...new Set(roles)] };
        } else {
            const grados = Array.from(document.querySelectorAll('#checks-grados input:checked')).map(i => i.value);
            valorGrupo = { nivel: document.getElementById('hor-nivel').value, grados: grados };
        }

        const nuevoHorario = {
            nombre_horario: document.getElementById('hor-nombre').value,
            tipo_grupo: tipo,
            valor_grupo: valorGrupo,
            hora_entrada: document.getElementById('hor-entrada').value,
            tolerancia_minutos: parseInt(document.getElementById('hor-tolerancia').value),
            hora_salida: document.getElementById('hor-salida').value,
            fecha_inicio: document.getElementById('hor-fecha-inicio').value
        };

        const { error } = await supabaseClient.from('config_horarios').insert([nuevoHorario]);

        if (error) alert("Error: " + error.message);
        else {
            alert("Horario guardado correctamente");
            listarHorarios();
            e.target.reset();
        }
    });

    // Listar Horarios
    async function listarHorarios() {
        const container = document.getElementById('lista-horarios-vigentes');
        const { data: horarios, error } = await supabaseClient
            .from('config_horarios')
            .select('*')
            .order('fecha_inicio', { ascending: false });

        if (error) return;

        container.innerHTML = horarios.map(h => `
            <div class="item-horario" style="padding: 10px; border: 1px solid #eee; margin-bottom: 8px; border-radius: 5px;">
                <div style="display: flex; justify-content: space-between;">
                    <strong>${h.nombre_horario}</strong>
                    <span class="badge-info">${h.fecha_inicio}</span>
                </div>
                <p style="font-size: 0.85rem; margin: 5px 0;">
                    Entrada: <b>${h.hora_entrada}</b> (Tol: ${h.tolerancia_minutos}m) | Salida: <b>${h.hora_salida}</b>
                </p>
                <small style="color: #666;">Grupo: ${h.tipo_grupo === 'ROL' ? 'Roles: ' + h.valor_grupo.roles.join(',') : h.valor_grupo.nivel + ' (' + h.valor_grupo.grados.join(',') + ')'}</small>
            </div>
        `).join('') || '<p>No hay horarios configurados.</p>';
    }

    async function obtenerHorarioAplicable(idUsu, idRol, dni) {
        const hoy = new Date().toISOString().split('T')[0];
        
        // 1. Obtener todos los horarios activos para la fecha actual
        const { data: horarios } = await supabaseClient
            .from('config_horarios')
            .select('*')
            .eq('activo', true)
            .lte('fecha_inicio', hoy)
            .order('fecha_inicio', { ascending: false });

        if (!horarios || horarios.length === 0) return null;

        // 2. Si es Estudiante (Rol 6), buscar su grado/nivel actual
        let infoEstudiante = null;
        if (idRol === 6) {
            const { data: mat } = await supabaseClient
                .from('matriculas')
                .select('secciones(nivel, grado)')
                .eq('id_est', (await supabaseClient.from('estudiantes').select('id_est').eq('dni', dni).single()).data?.id_est)
                .single();
            infoEstudiante = mat?.secciones;
        }

        // 3. Filtrar el horario que coincida con el usuario
        return horarios.find(h => {
            if (h.tipo_grupo === 'ROL') {
                return h.valor_grupo.roles.includes(idRol);
            } else if (h.tipo_grupo === 'GRADO_NIVEL' && infoEstudiante) {
                return h.valor_grupo.nivel === infoEstudiante.nivel && 
                    h.valor_grupo.grados.includes(infoEstudiante.grado);
            }
            return false;
        });
    }


    //==========VER ASISTENCIA POR SECCIÓN=========================================================
    // 1. Manejo de Filtros Encadenados
    // CORREGIDO: Se transforma en ASYNC para consultar los grados asignados en la BD
    async function cargarGradosReporte() {
        const nivel = document.getElementById('rep-nivel').value;
        const gradoSelect = document.getElementById('rep-grado');
        gradoSelect.innerHTML = '<option value="">Seleccione...</option>';
        
        if (!nivel) return;

        // Detectar si el usuario tiene rol de Administrador
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        let gradosToShow = [];

        if (esAdmin) {
            // Si es Administrador, cargamos todos los grados por defecto de la institución
            gradosToShow = nivel === 'Primaria' ? ['1°', '2°', '3°', '4°', '5°', '6°'] : ['1°', '2°', '3°', '4°', '5°'];
        } else {
            try {
                // Si es Docente, consultamos a Supabase qué grados de ese nivel pertenecen a sus secciones de tutoría
                const { data, error } = await supabaseClient
                    .from('secciones')
                    .select('grado')
                    .eq('nivel', nivel)
                    .in('id_sec', window.misSeccionesTutoria || []);

                if (error) throw error;

                if (data) {
                    // Filtramos para obtener una lista de grados únicos asignados (Ej: ['3°', '5°'])
                    gradosToShow = [...new Set(data.map(s => s.grado))].sort();
                }
            } catch (err) {
                console.error("Error al filtrar grados por tutoría:", err.message);
                return;
            }
        }

        // Poblar el selector de grados con el lote filtrado
        gradosToShow.forEach(g => {
            const opt = document.createElement('option');
            opt.value = g;
            opt.textContent = g;
            gradoSelect.appendChild(opt);
        });
    }

    // CORREGIDO: Filtra las secciones en la consulta de Supabase si no es Admin
    async function cargarSeccionesReporte() {
        const nivel = document.getElementById('rep-nivel').value;
        const grado = document.getElementById('rep-grado').value;
        const secSelect = document.getElementById('rep-seccion');
        
        if (!nivel || !grado) {
            secSelect.innerHTML = '<option value="">Seleccione...</option>';
            return;
        }

        // Detectar si el usuario tiene rol de Administrador
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';

        // Construimos la consulta base filtrando por nivel y grado
        let query = supabaseClient
            .from('secciones')
            .select('id_sec, nombre_sec')
            .eq('nivel', nivel)
            .eq('grado', grado);

        // RESTICCIÓN CRÍTICA: Si NO es administrador, filtramos estrictamente por sus IDs de sección asignados
        if (!esAdmin) {
            query = query.in('id_sec', window.misSeccionesTutoria || []);
        }

        const { data, error } = await query;

        if (error) {
            console.error("Error al cargar secciones filtradas:", error.message);
            return;
        }

        secSelect.innerHTML = '<option value="">Seleccione...</option>';
        data?.forEach(s => {
            const opt = document.createElement('option');
            opt.value = s.id_sec;
            opt.textContent = s.nombre_sec;
            secSelect.appendChild(opt);
        });
    }

    function toggleFechaFiltro() {
        const vista = document.getElementById('rep-vista').value;
        const colFecha = document.getElementById('col-fecha');
        const labelFecha = colFecha.querySelector('label');

        // Aseguramos que la opacidad sea siempre 1 (Eliminamos el efecto de "deshabilitado")
        colFecha.style.opacity = '1';
        colFecha.style.pointerEvents = 'auto'; // Garantiza que los clics funcionen

        // Opcional: Cambiar el texto para que el usuario sepa qué está navegando
        if (vista === 'dia') {
            labelFecha.innerHTML = '<span class="material-symbols-outlined">calendar_today</span> Fecha Exacta';
        } else if (vista === 'semana') {
            labelFecha.innerHTML = '<span class="material-symbols-outlined">date_range</span> Navegar por Semanas';
        } else {
            labelFecha.innerHTML = '<span class="material-symbols-outlined">calendar_month</span> Navegar por Meses';
        }
    }

    //VARIABLE GLOBAL
    let datosReporteActual = null; // Guardará estudiantes, asistencias y fechas
        
    // 2. Generación del Reporte Matrix
    async function generarReporteAsistencia() {
        const idSec = document.getElementById('rep-seccion').value;
        const vista = document.getElementById('rep-vista').value;
        const fechaBase = document.getElementById('rep-fecha-busqueda').value;
        const container = document.getElementById('reporte-asistencia-container');
        const btnImprimir = document.getElementById('cont-boton-imprimir'); // Capturamos el botón

        if (!idSec || !fechaBase) return alert("Seleccione sección y período");
        
        container.innerHTML = "<div class='loader'>Procesando reporte...</div>";
        btnImprimir.style.display = 'none'; // Lo ocultamos al empezar

        try {
            // ... (Lógica de fechas que ya tienes) ...
            const d = new Date(fechaBase + "T00:00:00");
            let fechaInicio, fechaFin;
            if (vista === 'dia') { fechaInicio = fechaFin = fechaBase; }
            else if (vista === 'semana') {
                const day = d.getDay();
                const diff = d.getDate() - (day === 0 ? 6 : day - 1);
                fechaInicio = new Date(d.setDate(diff)).toISOString().split('T')[0];
                fechaFin = new Date(d.setDate(diff + 6)).toISOString().split('T')[0];
            } else {
                fechaInicio = new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
                fechaFin = new Date(d.getFullYear(), d.getMonth() + 1, 0).toISOString().split('T')[0];
            }

            // 1. Obtener Estudiantes ACTIVOS y Ordenados
            const { data: matriculados } = await supabaseClient
                .from('matriculas').select('estudiantes(id_est, dni, apellido_paterno, apellido_materno, nombres)')
                .eq('id_sec', idSec).eq('estado', 'ACTIVO');

            let estudiantes = matriculados.map(m => ({
                id_est: m.estudiantes.id_est,
                dni: m.estudiantes.dni,
                nombre_completo: `${m.estudiantes.apellido_paterno} ${m.estudiantes.apellido_materno}, ${m.estudiantes.nombres}`
            })).sort((a,b) => a.nombre_completo.localeCompare(b.nombre_completo));

            // 2. Obtener Auth IDs y Feriados
            const dnis = estudiantes.map(e => e.dni.toString());
            const [resUsu, resFer] = await Promise.all([
                supabaseClient.from('usuarios').select('usuario, auth_id').in('usuario', dnis),
                supabaseClient.from('feriados').select('fecha, descripcion').gte('fecha', fechaInicio).lte('fecha', fechaFin)
            ]);

            estudiantes.forEach(e => e.auth_id = resUsu.data.find(u => u.usuario == e.dni)?.auth_id);
            const listaFeriados = resFer.data || [];

            // 3. Obtener Asistencias
            const ids = estudiantes.map(e => e.auth_id).filter(i => i);
            const { data: asistencias } = await supabaseClient.from('asistencia')
                .select('user_auth_id, fecha, estado').in('user_auth_id', ids)
                .gte('fecha', fechaInicio).lte('fecha', fechaFin);

            // 4. Guardar datos en la variable global para imprimir
            datosReporteActual = { 
                estudiantes, 
                asistencias, 
                feriados: listaFeriados, 
                fechaInicio, 
                fechaFin, 
                filtros: { 
                    nivel: document.getElementById('rep-nivel').value,
                    grado: document.getElementById('rep-grado').value,
                    seccion: document.getElementById('rep-seccion').options[document.getElementById('rep-seccion').selectedIndex].text
                }
            };

            // 5. MOSTRAR BOTÓN Y DIBUJAR TABLA
            btnImprimir.style.display = 'block'; 
            dibujarTablaReporte(estudiantes, asistencias, fechaInicio, fechaFin, listaFeriados);

        } catch (err) {
            console.error("Error:", err);
            container.innerHTML = "<p style='color:red;'>Error al cargar los datos.</p>";
            btnImprimir.style.display = 'none';
        }
    }


    // IMPRIMIR REPORTE ============================
    function imprimirReporte() {
        if (!datosReporteActual) return alert("No hay datos");

        const { estudiantes, asistencias, feriados, fechaInicio, fechaFin, filtros } = datosReporteActual;
        const fechasFeriados = feriados.map(f => f.fecha);
        const meses = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
        const diasLetra = ["D", "L", "M", "M", "J", "V", "S"];

        const fechas = [];
        let actual = new Date(fechaInicio + "T00:00:00");
        const tope = new Date(fechaFin + "T00:00:00");
        while (actual <= tope) {
            if (actual.getDay() !== 0 && actual.getDay() !== 6) fechas.push(new Date(actual));
            actual.setDate(actual.getDate() + 1);
        }

        const nombreMes = meses[new Date(fechaInicio + "T00:00:00").getMonth()];
        const anio = new Date(fechaInicio + "T00:00:00").getFullYear();

        let globalP = 0, globalT = 0, globalF = 0;

        let htmlPrint = `
        <html>
        <head>
            <style>
                @page { size: A4 landscape; margin: 1.5cm 1.5cm 0.5cm 1.5cm; }
                body { font-family: sans-serif; font-size: 7.5pt; color: #333; margin: 0; }
                
                /* Títulos y Metadatos */
                .header-container { text-align: center; margin-bottom: 11px; }
                .header-container h2 { margin: 0; font-size: 9pt; color: #0056b3; text-transform: uppercase; }
                
                .info-bar { 
                    display: flex; justify-content: space-between; 
                    background: #f0f7ff; border-bottom: 2px solid #007bff;
                    padding: 4px 10px; margin-bottom: 10px; font-weight: bold; font-size: 8pt;
                }

                table { width: 100%; border-collapse: collapse; table-layout: fixed; }
                th, td { border: 1px solid #b3d7ff; text-align: center; padding: 2px 1px; line-height: 0.8; }
                
                .header-row { background: #007bff; color: white; font-size: 10pt;}
                
                /* Nombre Estudiante: Mayúsculas y Corte */
                .col-nombre { 
                    width: 200px; text-align: left; padding-left: 5px;
                    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                    text-transform: uppercase; font-weight: 400; font-size: 8pt;
                }
                
                .col-fecha { width: 16px; font-size: 9pt;}
                /* Clase para los números de las fechas en el encabezado */
                .col-numero-fecha { 
                    font-size: 9pt !important; 
                    font-weight: bold;
                    color: #0056b3; 
                }
                .col-sum { width: 16px; font-weight: bold; background: #8dbae7; font-size: 9pt;}
                .valor-sum {font-size: 10pt !important; font-weight: bold;}

                /* Estados con ajuste de impresión */
                .feriado { background: #eee !important; color: #999; -webkit-print-color-adjust: exact; }
                .total-row { background: #1e293b !important; color: white !important; -webkit-print-color-adjust: exact; font-weight: bold; font-size: 9pt;}
                .P { background: #d4edda !important; -webkit-print-color-adjust: exact; font-weight: bold; font-size: 9pt;}
                .T { background: #fff3cd !important; -webkit-print-color-adjust: exact; font-weight: bold; font-size: 9pt;}
                .F { background: #f8d7da !important; -webkit-print-color-adjust: exact; font-weight: bold; font-size: 9pt;}
                
                tr:nth-child(even):not(.total-row) { background: #fafafa; }
            </style>
        </head>
        <body>
            <div class="header-container">
                <h2>REGISTRO AUXILIAR DE ASISTENCIA - ${nombreMes} ${anio}</h2>
            </div>
            
            <div class="info-bar">
                <span>NIVEL: ${filtros.nivel}</span>
                <span>GRADO: ${filtros.grado}</span>
                <span>SECCIÓN: ${filtros.seccion}</span>
            </div>

            <table>
                <thead>
                    <tr class="header-row">
                        <th rowspan="2" class="col-nombre">ESTUDIANTE</th>
                        ${fechas.map(f => `<th class="col-fecha">${diasLetra[f.getDay()]}</th>`).join('')}
                        <th rowspan="2" class="col-sum">P</th>
                        <th rowspan="2" class="col-sum">T</th>
                        <th rowspan="2" class="col-sum">F</th>
                    </tr>
                    <tr style="background:#e7f1ff; color:#0056b3;">
                        ${fechas.map(f => `<th class="col-numero-fecha">${f.getDate()}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
                    ${estudiantes.map(est => {
                        let pR=0, tR=0, fR=0;
                        const celdas = fechas.map(f => {
                            const fStr = f.toISOString().split('T')[0];
                            const esFer = fechasFeriados.includes(fStr);
                            const reg = asistencias.find(a => a.user_auth_id === est.auth_id && a.fecha === fStr);
                            
                            if (esFer) return `<td class="feriado">H</td>`;
                            if (reg) {
                                const l = reg.estado.charAt(0);
                                if(l==='P') { pR++; globalP++; }
                                if(l==='T') { tR++; globalT++; }
                                if(l==='F') { fR++; globalF++; }
                                return `<td class="${l}">${l}</td>`;
                            }
                            return `<td>-</td>`;
                        }).join('');

                        return `
                        <tr>
                            <td class="col-nombre">${est.nombre_completo}</td>
                            ${celdas}
                            <td class="valor-sum" style="background:#f0fdf4;">${pR}</td>
                            <td class="valor-sum" style="background:#fffbeb;">${tR}</td>
                            <td class="valor-sum" style="background:#fef2f2;">${fR}</td>
                        </tr>`;
                    }).join('')}
                    
                    <tr class="total-row">
                        <td class="col-nombre" style="text-align: right; padding-right:10px;">TOTAL GENERAL</td>
                        ${fechas.map(f => {
                            const fStr = f.toISOString().split('T')[0];
                            if (fechasFeriados.includes(fStr)) return `<td>-</td>`;
                            const totalDia = asistencias.filter(a => a.fecha === fStr && (a.estado === 'PRESENTE' || a.estado === 'TARDANZA')).length;
                            return `<td style="color:#38bdf8;">${totalDia}</td>`;
                        }).join('')}
                        <td style="color:#4ade80;">${globalP}</td>
                        <td style="color:#fbbf24;">${globalT}</td>
                        <td style="color:#f87171;">${globalF}</td>
                    </tr>
                </tbody>
            </table>
        </body>
        </html>`;

        const v = window.open('', '_blank');
        v.document.write(htmlPrint);
        v.document.close();
        v.onload = () => v.print();
    }


    // --- FUNCION DE NAVEGACIÓN ---
    function navegarPeriodo(direccion) {
        const inputFecha = document.getElementById('rep-fecha-busqueda');
        const vista = document.getElementById('rep-vista').value;
        let fecha = new Date(inputFecha.value + "T00:00:00");

        if (isNaN(fecha.getTime())) fecha = new Date();

        if (vista === 'dia') {
            fecha.setDate(fecha.getDate() + direccion);
        } else if (vista === 'semana') {
            fecha.setDate(fecha.getDate() + (direccion * 7));
        } else if (vista === 'mes') {
            fecha.setMonth(fecha.getMonth() + direccion);
        }

        inputFecha.value = fecha.toISOString().split('T')[0];
        generarReporteAsistencia(); // Recargar reporte automáticamente
    }

    // --- DIBUJAR TABLA (VERSION L-V CON DOBLE CABECERA) ---
    function dibujarTablaReporte(estudiantes, asistencias, inicio, fin, feriados = []) {
        const container = document.getElementById('reporte-asistencia-container');
        const meses = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
        const diasLetra = ["D", "L", "M", "M", "J", "V", "S"];
        
        const fechas = [];
        let actual = new Date(inicio + "T00:00:00");
        const tope = new Date(fin + "T00:00:00");
        while(actual <= tope) {
            if (actual.getDay() !== 0 && actual.getDay() !== 6) fechas.push(new Date(actual));
            actual.setDate(actual.getDate() + 1);
        }

        const dRef = new Date(inicio + "T00:00:00");
        const headerTitle = `${meses[dRef.getMonth()]} ${dRef.getFullYear()}`;
        
        // Si feriados es undefined, el "[]" evita que el código falle
        const fechasFeriados = feriados ? feriados.map(f => f.fecha) : [];

        let globalP = 0, globalT = 0, globalF = 0;

        let html = `
            <div class="report-month-header">${headerTitle}</div>
            <div class="matrix-scroll">
            <table class="tabla-app reporte-matrix">
                <thead>
                    <tr>
                        <th rowspan="2" class="sticky-col">ESTUDIANTE</th>
                        ${fechas.map(f => {
                            const fStr = f.toISOString().split('T')[0];
                            const esFeriado = fechasFeriados.includes(fStr);
                            return `<th class="header-day-letter ${esFeriado ? 'col-feriado' : ''}">${diasLetra[f.getDay()]}</th>`;
                        }).join('')}
                        <th rowspan="2" class="header-summary">P</th>
                        <th rowspan="2" class="header-summary">T</th>
                        <th rowspan="2" class="header-summary">F</th>
                    </tr>
                    <tr>
                        ${fechas.map(f => {
                            const fStr = f.toISOString().split('T')[0];
                            const esFeriado = fechasFeriados.includes(fStr);
                            return `<th class="header-day-number ${esFeriado ? 'col-feriado' : ''}">${f.getDate()}</th>`;
                        }).join('')}
                    </tr>
                </thead>
                <tbody>`;

        estudiantes.forEach(est => {
            let pC = 0, tC = 0, fC = 0;
            html += `<tr><td class="sticky-col name-cell">${est.nombre_completo}</td>`;

            fechas.forEach(f => {
                const fStr = f.toISOString().split('T')[0];
                const esFer = fechasFeriados.includes(fStr);
                const reg = asistencias.find(a => a.user_auth_id === est.auth_id && a.fecha === fStr);
                
                let letra = '-', cl = 'cell-empty';
                if (esFer) { letra = 'H'; cl = 'cell-feriado'; }
                else if (reg) {
                    if (reg.estado === 'PRESENTE') { letra = 'P'; cl = 'cell-presente'; pC++; globalP++; }
                    else if (reg.estado === 'TARDANZA') { letra = 'T'; cl = 'cell-tardanza'; tC++; globalT++; }
                    else if (reg.estado === 'FALTA') { letra = 'F'; cl = 'cell-falta'; fC++; globalF++; }
                }
                html += `<td class="matrix-cell ${cl}">${letra}</td>`;
            });

            html += `<td class="summary-cell col-p">${pC}</td>
                    <td class="summary-cell col-t">${tC}</td>
                    <td class="summary-cell col-f">${fC}</td></tr>`;
        });

        // Fila Totales
        html += `<tr class="total-row"><td class="sticky-col name-cell">TOTAL GENERAL</td>`;
        fechas.forEach(f => {
            const fStr = f.toISOString().split('T')[0];
            const esFer = fechasFeriados.includes(fStr);
            const total = esFer ? '-' : asistencias.filter(a => a.fecha === fStr && (a.estado === 'PRESENTE' || a.estado === 'TARDANZA')).length;
            html += `<td class="matrix-cell">${total}</td>`;
        });
        html += `<td class="summary-total tot-p">${globalP}</td>
                <td class="summary-total tot-t">${globalT}</td>
                <td class="summary-total tot-f">${globalF}</td></tr></tbody></table></div>`;
        
        container.innerHTML = html;
    }




//FERIADOS================================================
// 1. Cargar la lista de feriados desde Supabase
async function cargarFeriados() {
    const tbody = document.getElementById('lista-feriados-body');
    tbody.innerHTML = '<tr><td colspan="3" class="text-center">Cargando feriados...</td></tr>';

    try {
        const { data, error } = await supabaseClient
            .from('feriados')
            .select('*')
            .order('fecha', { ascending: true });

        if (error) throw error;

        if (data.length === 0) {
            tbody.innerHTML = '<tr><td colspan="3" class="text-center">No hay feriados registrados.</td></tr>';
            return;
        }

        tbody.innerHTML = data.map(f => `
            <tr>
                <td style="font-weight: bold;">${f.fecha.split('-').reverse().join('/')}</td>
                <td>${f.descripcion}</td>
                <td>
                    <button class="btn-icon" onclick="eliminarFeriado(${f.id_feriado})" style="color: #ef4444;" title="Eliminar Feriado">
                        <span class="material-symbols-outlined">delete</span>
                    </button>
                </td>
            </tr>
        `).join('');

    } catch (err) {
        console.error("Error al cargar feriados:", err);
        tbody.innerHTML = '<tr><td colspan="3" style="color:red;">Error al cargar datos.</td></tr>';
    }
}

// 2. Guardar un nuevo feriado
async function guardarFeriado() {
    const fecha = document.getElementById('fer-fecha').value;
    const desc = document.getElementById('fer-desc').value;

    if (!fecha || !desc) return alert("Complete todos los campos.");

    try {
        const { error } = await supabaseClient
            .from('feriados')
            .insert([{ fecha: fecha, descripcion: desc }]);

        if (error) {
            if (error.code === '23505') throw new Error("Esta fecha ya está registrada como feriado.");
            throw error;
        }

        // Limpiar campos y recargar
        document.getElementById('fer-fecha').value = '';
        document.getElementById('fer-desc').value = '';
        alert("Feriado registrado correctamente.");
        cargarFeriados();

    } catch (err) {
        alert(err.message);
    }
}

// 3. Eliminar un feriado
async function eliminarFeriado(id) {
    if (!confirm("¿Está seguro de eliminar este feriado? El cambio afectará los reportes de asistencia inmediatamente.")) return;

    try {
        const { error } = await supabaseClient
            .from('feriados')
            .delete()
            .eq('id_feriado', id);

        if (error) throw error;

        cargarFeriados();
    } catch (err) {
        alert("Error al eliminar: " + err.message);
    }
}





    //============= Botón de hamburguesa Universal
    document.addEventListener('DOMContentLoaded', () => {
        const menuToggle = document.getElementById('menu-toggle');
        const sidebar = document.getElementById('sidebar');
        const content = document.querySelector('.main-content') || document.querySelector('.content');

        if (menuToggle && sidebar) {
            menuToggle.addEventListener('click', (e) => {
                e.stopPropagation(); // Evita que el clic se pierda
                
                if (window.innerWidth <= 768) {
                    // MÓVIL: Añadimos o quitamos la clase 'open'
                    sidebar.classList.toggle('open');
                    console.log("Menú móvil toggle"); // Para que veas en consola si funciona
                } else {
                    // ESCRITORIO
                    sidebar.classList.toggle('collapsed');
                    if (content) content.classList.toggle('expanded');
                }
            });
        }

        // CERRAR SI HACES CLIC FUERA (Muy importante en móvil)
        document.addEventListener('click', (e) => {
            if (window.innerWidth <= 768 && 
                sidebar.classList.contains('open') && 
                !sidebar.contains(e.target) && 
                e.target !== menuToggle) {
                sidebar.classList.remove('open');
            }
        });
    });

    

    function showSection(sectionId) {
        const esAdministradorGlobal = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const permisosUsuario = window.misPermisosUsuario || [];

        // =================================================================
        // INTERCEPTOR DE SEGURIDAD CON BYPASS PARA ADMINISTRADORES
        // =================================================================
        const seccionesProtegidas = ['marcar-asistencia', 'configuracion', 'estudiantes-gestion'];

        if (seccionesProtegidas.includes(sectionId)) {
            if (!esAdministradorGlobal) {
                if (!window.misPermisosUsuario || !window.misPermisosUsuario.includes(sectionId)) {
                    alert("Acceso Restringido: Su rol de usuario no cuenta con autorización para ingresar a este módulo.");
                    return;
                }
            }
        }

        if (sectionId === 'configuracion') { inicializarTabPeriodos(); }

        // "Evaluación" permite entrar si tiene permiso para REGISTRAR o para VISUALIZAR
        if (sectionId === 'evaluacion' && !esAdministradorGlobal) {
            const puedeEntrarEvaluacion = permisosUsuario.includes('evaluacion') ||
                                        permisosUsuario.includes('evaluacion-ver-auxiliares');
            if (!puedeEntrarEvaluacion) {
                alert("Acceso Restringido: Su rol de usuario no cuenta con autorización para ingresar a este módulo.");
                return;
            }
        }

        // =================================================================
        // BLINDAJE ESPECÍFICO PARA EL ACCESO A "VER SECCIÓN"
        // =================================================================
        if (sectionId === 'ver-seccion' && !esAdministradorGlobal) {
            const tieneTutoriaAsignada = window.misSeccionesTutoria && window.misSeccionesTutoria.length > 0;
            if (!tieneTutoriaAsignada) {
                alert("Acceso Restringido: Este módulo está disponible únicamente para Docentes con carga de Tutoría.");
                return;
            }
        }

        // =================================================================
        // BLINDAJE DE ACCESO PARA EL MÓDULO "MI PROGRESO"
        // =================================================================
        if (sectionId === 'mi-progreso' && !esAdministradorGlobal) {
            const permisosProgreso = ['progreso_individual', 'progreso_seccion', 'progreso_consolidado'];
            const tieneAccesoProgreso = permisosUsuario.some(slug => permisosProgreso.includes(slug));
            const rolActual = String(window.miRolUsuario || '').trim().toUpperCase();
            const esEstudianteOPadre = ['ESTUDIANTE', 'PADRE', 'RESPONSABLE'].includes(rolActual) || window.miIdRolUsuario == 5;

            if (!esEstudianteOPadre && !tieneAccesoProgreso) {
                alert("Acceso Restringido: Su rol de usuario no cuenta con autorización para ingresar a Mi Progreso.");
                return;
            }
        }

        // =================================================================
        // ACTUALIZACIÓN DINÁMICA DEL TÍTULO DE LA TOP-BAR
        // =================================================================
        const titulosModulos = {
            'dashboard': 'Dashboard',
            'marcar-asistencia': 'Marcar Asistencia',
            'evaluacion': 'Evaluación',
            'mi-asistencia': 'Mi Asistencia',
            'ver-seccion': 'Ver Sección',
            'mi-progreso': 'Mi Progreso',
            'configuracion': 'Configuración',
            'estudiantes-gestion': 'Gestión de Estudiantes'
        };

        const elTituloTopBar = document.getElementById('section-title');
        if (elTituloTopBar && titulosModulos[sectionId]) {
            elTituloTopBar.innerText = titulosModulos[sectionId];
        }

        // 1. Ocultar todas las secciones
        document.querySelectorAll('.app-section').forEach(section => {
            section.style.display = 'none';
        });

        // 2. Mostrar la sección seleccionada
        const targetSection = document.getElementById(sectionId);
        if (targetSection) {
            targetSection.style.display = 'block';
        }

        const sidebar = document.getElementById('sidebar');
        if (window.innerWidth <= 768) {
            sidebar.classList.remove('open');
        }

        // Lógicas específicas de carga por sección
        if (sectionId === 'ver-seccion') { 
            inicializarFechaReporte(); 
        }
        if (sectionId === 'marcar-asistencia') { cargarAsistenciasRecientes(); }
        if (sectionId === 'evaluacion') { inicializarSeccionEvaluacion(); }
        if (sectionId === 'mi-progreso') { inicializarSeccionProgreso(); }
        if (sectionId === 'estudiantes-gestion') { resetearFiltrosEstudiantes(); }

        actualizarEstadoSidebar(sectionId);
    }

    
    
    //============================================================
    
    
    
    // Variables Globales del Módulo de Evaluación
    let evalAsignacionesDocente = [];
    let evalEscalasCalificacion = [];
    let evalAnioActivo = null;
    let evalUsuarioDocente = null;

    // 1. Inicialización de Entorno y Variables Críticas
    async function inicializarSeccionEvaluacion() {
        const nivelSelect = document.getElementById('eval-nivel');
        nivelSelect.innerHTML = '<option value="">Cargando...</option>';
        limpiarTablaEval();

        // NUEVO: Evaluar permisos del usuario conectado
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const permisosUsuario = window.misPermisosUsuario || [];
        const puedeRegistrar = esAdmin || permisosUsuario.includes('evaluacion');
        const puedeVisualizar = esAdmin || permisosUsuario.includes('evaluacion-ver-auxiliares');

        // Guardamos los permisos en memoria global para usarlos al cargar o guardar notas
        window.evalPuedeRegistrar = puedeRegistrar;
        window.evalPuedeVisualizar = puedeVisualizar;

        // Si por algún motivo entra sin ninguno de los dos permisos, se detiene
        if (!puedeRegistrar && !puedeVisualizar) {
            nivelSelect.innerHTML = '<option value="">Sin permisos de acceso</option>';
            return;
        }

        // NUEVO: Ajustar título, aviso y botón Guardar según los permisos
        const esSoloLectura = !puedeRegistrar && puedeVisualizar;
        const elTitulo = document.getElementById('eval-titulo-seccion');
        const elAviso = document.getElementById('eval-modo-lectura-aviso');
        const btnGuardar = document.getElementById('btn-guardar-eval');

        if (elTitulo) {
            elTitulo.innerText = esSoloLectura
                ? 'Consulta de Calificativos Auxiliares'
                : 'Registro Auxiliar de Calificativos';
        }
        if (elAviso) {
            elAviso.style.display = esSoloLectura ? 'flex' : 'none';
        }
        if (btnGuardar) {
            // '' devuelve su diseño original; 'none' lo oculta
            btnGuardar.style.display = puedeRegistrar ? '' : 'none';
        }

        try {
            // A. Validar la sesión del usuario autenticado
            const { data: { session } } = await supabaseClient.auth.getSession();
            if (!session) return;

            // B. Resolver el id_usu del usuario conectado
            const { data: userReg, error: errU } = await supabaseClient
                .from('usuarios')
                .select('*')
                .eq('auth_id', session.user.id)
                .single();
            if (errU) throw errU;
            evalUsuarioDocente = userReg;

            // C. Obtener el Año Académico Vigente
            const { data: anioReg, error: errA } = await supabaseClient
                .from('anio_academico')
                .select('*')
                .eq('estado', 'ACTIVO')
                .single();
            if (errA) throw errA;
            evalAnioActivo = anioReg;

            // D. Cargar las Escalas Oficiales de Calificación ordenadas de mayor a menor
            const { data: escalas, error: errE } = await supabaseClient
                .from('escalas_calificacion')
                .select('*')
                .order('valor_decimal', { ascending: false });
            if (errE) throw errE;
            evalEscalasCalificacion = escalas;

            // E. Obtener Periodos ordenados cronológicamente
            const { data: periodos, error: errP } = await supabaseClient
                .from('periodos_evaluacion')
                .select('*')
                .eq('id_anio', evalAnioActivo.id_anio)
                .order('fecha_inicio', { ascending: true });
            if (errP) throw errP;

            const pSelect = document.getElementById('eval-periodo');
            pSelect.innerHTML = periodos.map(p => 
                `<option value="${p.id_periodo}" ${p.activo ? 'selected' : ''}>${p.nombre_periodo}</option>`
            ).join('');

            // F. MODIFICADO: Cargar Cursos Asignados
            // Si tiene permiso de visualizar (o es Admin), ve todos los cursos del año.
            // Si solo tiene permiso de registrar, ve únicamente SUS cursos asignados.
            let consultaAsignaciones = supabaseClient
                .from('cursos_asignados')
                .select(`
                    id_asignacion, id_curso, id_sec, id_usu, id_anio,
                    cursos (nombre_curso, abreviatura),
                    secciones (id_sec, nivel, grado, nombre_sec, id_anio)
                `)
                .eq('id_anio', evalAnioActivo.id_anio);

            if (!puedeVisualizar) {
                consultaAsignaciones = consultaAsignaciones.eq('id_usu', evalUsuarioDocente.id_usu);
            }

            const { data: asignaciones, error: errAsig } = await consultaAsignaciones;
            if (errAsig) throw errAsig;

            evalAsignacionesDocente = asignaciones || [];

            // G. Extraer y poblar Niveles asignados únicos
            const nivelesUnicos = [...new Set(evalAsignacionesDocente.map(a => a.secciones?.nivel).filter(Boolean))];
            if (nivelesUnicos.length === 0) {
                nivelSelect.innerHTML = '<option value="">Sin cursos asignados</option>';
                return;
            }

            nivelSelect.innerHTML = '<option value="">Seleccione Nivel...</option>' + 
                nivelesUnicos.map(n => `<option value="${n}">${n}</option>`).join('');

            // Restablecer estados de control
            document.getElementById('eval-grado').disabled = true;
            document.getElementById('eval-seccion').disabled = true;
            document.getElementById('eval-curso').disabled = true;
            document.getElementById('eval-competencia').disabled = true;

        } catch (err) {
            console.error("Error en inicializarSeccionEvaluacion:", err);
            nivelSelect.innerHTML = '<option value="">Error de conexión</option>';
        }
    }

    // 2. Controladores de Filtros en Cascada Estrictos
    function filtrarGradosEval() {
        const nivel = document.getElementById('eval-nivel').value;
        const gradoSelect = document.getElementById('eval-grado');
        
        gradoSelect.innerHTML = '<option value="">Seleccione Grado...</option>';
        document.getElementById('eval-seccion').innerHTML = '<option value="">Seleccione Sección...</option>';
        document.getElementById('eval-curso').innerHTML = '<option value="">Seleccione Curso...</option>';
        document.getElementById('eval-competencia').innerHTML = '<option value="">Seleccione Competencia...</option>';
        
        gradoSelect.disabled = !nivel;
        document.getElementById('eval-seccion').disabled = true;
        document.getElementById('eval-curso').disabled = true;
        document.getElementById('eval-competencia').disabled = true;
        limpiarTablaEval();

        if (!nivel) return;

        const grados = evalAsignacionesDocente
            .filter(a => a.secciones?.nivel === nivel)
            .map(a => a.secciones?.grado);
        const gradosUnicos = [...new Set(grados)].sort();

        gradoSelect.innerHTML += gradosUnicos.map(g => `<option value="${g}">${g}</option>`).join('');
    }

    function filtrarSeccionesEval() {
        const nivel = document.getElementById('eval-nivel').value;
        const grado = document.getElementById('eval-grado').value;
        const secSelect = document.getElementById('eval-seccion');

        secSelect.innerHTML = '<option value="">Seleccione Sección...</option>';
        document.getElementById('eval-curso').innerHTML = '<option value="">Seleccione Curso...</option>';
        document.getElementById('eval-competencia').innerHTML = '<option value="">Seleccione Competencia...</option>';

        secSelect.disabled = !grado;
        document.getElementById('eval-curso').disabled = true;
        document.getElementById('eval-competencia').disabled = true;
        limpiarTablaEval();

        if (!grado) return;

        const filtradas = evalAsignacionesDocente.filter(a => 
            a.secciones?.nivel === nivel && a.secciones?.grado === grado
        );
        
        const mapasSec = new Map();
        filtradas.forEach(a => { if (a.secciones) mapasSec.set(a.secciones.id_sec, a.secciones.nombre_sec); });

        mapasSec.forEach((nombre, id) => {
            secSelect.innerHTML += `<option value="${id}">${nombre}</option>`;
        });
    }

    function cargarCursosEval() {
        const idSec = document.getElementById('eval-seccion').value;
        const cursoSelect = document.getElementById('eval-curso');

        cursoSelect.innerHTML = '<option value="">Seleccione Curso...</option>';
        document.getElementById('eval-competencia').innerHTML = '<option value="">Seleccione Competencia...</option>';

        cursoSelect.disabled = !idSec;
        document.getElementById('eval-competencia').disabled = true;
        limpiarTablaEval();

        if (!idSec) return;

        const filtrados = evalAsignacionesDocente.filter(a => a.id_sec == idSec);
        filtrados.forEach(a => {
            if (a.cursos) {
                cursoSelect.innerHTML += `<option value="${a.id_asignacion}" data-curso="${a.id_curso}">${a.cursos.nombre_curso}</option>`;
            }
        });
    }

    async function cargarCompetenciasEval() {
        const cursoSelect = document.getElementById('eval-curso');
        const idAsignacion = cursoSelect.value;
        const compSelect = document.getElementById('eval-competencia');

        compSelect.innerHTML = '<option value="">Seleccione Competencia...</option>';
        compSelect.disabled = !idAsignacion;
        limpiarTablaEval();

        if (!idAsignacion) return;

        const opcion = cursoSelect.options[cursoSelect.selectedIndex];
        const idCurso = opcion.getAttribute('data-curso');

        compSelect.innerHTML = '<option value="">Cargando competencias...</option>';

        try {
            const { data: competencias, error } = await supabaseClient
                .from('competencias')
                .select('*')
                .eq('id_curso', idCurso);

            if (error) throw error;

            compSelect.innerHTML = '<option value="">Seleccione Competencia...</option>' +
                competencias.map(c => `<option value="${c.id_competencia}">${c.descripcion_competencia}</option>`).join('');

        } catch (err) {
            console.error("Error al cargar competencias:", err);
            compSelect.innerHTML = '<option value="">Error al cargar</option>';
        }
    }

    function limpiarTablaEval() {
        document.getElementById('eval-tabla-contenedor').style.display = 'none';
        document.getElementById('eval-empty-state').style.display = 'block';
        document.getElementById('tbody-eval-notas').innerHTML = '';
    }


    /**
 * Dibuja las tarjetas de resumen y el gráfico de barras de calificativos guardados
 */
    function renderizarEstadisticasEval(listaAlumnos, notasExistentes) {
        const contenedor = document.getElementById('eval-estadisticas-contenedor');
        if (!contenedor) return;

        const total = listaAlumnos.length;
        if (total === 0) {
            contenedor.innerHTML = '';
            return;
        }

        // Contar estudiantes según su calificativo guardado
        const conteo = { AD: 0, A: 0, B: 0, C: 0, SIN_NOTA: 0 };

        listaAlumnos.forEach(alumno => {
            const notaReg = notasExistentes.find(n => n.id_est === alumno.id_est);
            const escala = notaReg && notaReg.id_escala
                ? String(notaReg.id_escala).trim().toUpperCase()
                : '';

            if (escala === 'AD' || escala === 'A' || escala === 'B' || escala === 'C') {
                conteo[escala]++;
            } else {
                conteo.SIN_NOTA++;
            }
        });

        const totalConNota = conteo.AD + conteo.A + conteo.B + conteo.C;

        // Calcula el porcentaje sobre el total de la sección (máximo 1 decimal)
        const calcPct = (cantidad) => {
            const valor = Math.round(((cantidad / total) * 100) * 10) / 10;
            return `${valor}%`;
        };

        // Configuración de colores y etiquetas (puedes ajustar los códigos hex si deseas)
        const categorias = [
            { clave: 'AD',       titulo: 'AD',       color: '#16a34a', fondo: '#f0fdf4', borde: '#bbf7d0', texto: '#15803d', cantidad: conteo.AD },
            { clave: 'A',        titulo: 'A',        color: '#2563eb', fondo: '#eff6ff', borde: '#bfdbfe', texto: '#1d4ed8', cantidad: conteo.A },
            { clave: 'B',        titulo: 'B',        color: '#d97706', fondo: '#fffbeb', borde: '#fde68a', texto: '#b45309', cantidad: conteo.B },
            { clave: 'C',        titulo: 'C',        color: '#dc2626', fondo: '#fef2f2', borde: '#fecaca', texto: '#b91c1c', cantidad: conteo.C },
            { clave: 'SIN_NOTA', titulo: 'Sin nota', color: '#94a3b8', fondo: '#f8fafc', borde: '#e2e8f0', texto: '#475569', cantidad: conteo.SIN_NOTA }
        ];

        // 1. Tarjetas numéricas (Total + AD, A, B, C, Sin nota)
        const tarjetaTotalHtml = `
            <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 10px 8px; text-align: center;">
                <div style="font-size: 0.72rem; font-weight: 700; color: #1e3a8a; text-transform: uppercase;">Total Sección</div>
                <div style="font-size: 1.45rem; font-weight: 800; color: #1e3a8a; line-height: 1.2; margin: 2px 0;">${total}</div>
                <div style="font-size: 0.75rem; font-weight: 600; color: #3b82f6;">100%</div>
            </div>
        `;

        const tarjetasCategoriasHtml = categorias.map(item => `
            <div style="background: ${item.fondo}; border: 1px solid ${item.borde}; border-radius: 8px; padding: 10px 8px; text-align: center;">
                <div style="font-size: 0.72rem; font-weight: 700; color: ${item.texto}; text-transform: uppercase;">${item.titulo}</div>
                <div style="font-size: 1.45rem; font-weight: 800; color: ${item.texto}; line-height: 1.2; margin: 2px 0;">${item.cantidad}</div>
                <div style="font-size: 0.75rem; font-weight: 600; color: ${item.texto};">${calcPct(item.cantidad)}</div>
            </div>
        `).join('');

        // 2. Barras verticales proporcionales al total de la sección (100% = 100px de alto)
        const barrasHtml = categorias.map(item => {
            const alturaBarra = item.cantidad > 0
                ? Math.max(4, Math.round((item.cantidad / total) * 100))
                : 0;

            return `
                <div style="display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; flex: 1; max-width: 90px;">
                    <div style="font-size: 0.78rem; font-weight: 800; color: ${item.texto}; text-align: center; line-height: 1.15; margin-bottom: 4px;">
                        ${item.cantidad}<br>
                        <span style="font-size: 0.7rem; font-weight: 600; color: #64748b;">${calcPct(item.cantidad)}</span>
                    </div>
                    <div style="width: 40px; max-width: 80%; height: ${alturaBarra}px; background: ${item.color}; border-radius: 6px 6px 0 0; transition: height 0.3s ease;"></div>
                </div>
            `;
        }).join('');

        const etiquetasHtml = categorias.map(item => `
            <div style="flex: 1; max-width: 90px; text-align: center; font-size: 0.76rem; font-weight: 700; color: ${item.texto};">
                ${item.titulo}
            </div>
        `).join('');

        // 3. Pintar todo dentro del contenedor
        contenedor.innerHTML = `
            <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.03);">
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span class="material-symbols-outlined" style="font-size: 22px; color: #29438F;">bar_chart</span>
                        <h4 style="margin: 0; font-size: 0.95rem; color: #1e293b; text-transform: uppercase; font-weight: 700;">Resumen Estadístico de Calificativos</h4>
                    </div>
                    <span style="background: #f1f5f9; color: #334155; font-size: 0.78rem; font-weight: 600; padding: 4px 10px; border-radius: 999px;">
                        Evaluados: ${totalConNota} de ${total} (${calcPct(totalConNota)})
                    </span>
                </div>

                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: 10px; margin-bottom: 16px;">
                    ${tarjetaTotalHtml}
                    ${tarjetasCategoriasHtml}
                </div>

                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 12px 10px 12px; overflow-x: auto;">
                    <div style="display: flex; align-items: flex-end; justify-content: space-around; gap: 8px; min-width: 300px; height: 145px; padding: 0 8px; border-bottom: 2px solid #cbd5e1; background: repeating-linear-gradient(to top, transparent 0, transparent 24px, #e2e8f0 24px, #e2e8f0 25px);">
                        ${barrasHtml}
                    </div>
                    <div style="display: flex; justify-content: space-around; gap: 8px; min-width: 300px; padding: 6px 8px 0 8px;">
                        ${etiquetasHtml}
                    </div>
                </div>
            </div>
        `;
    }


    // 3. Extracción de Alumnos Activos y Mapeo de Notas Existentes
    async function cargarRegistroNotas() {
        const idSec = document.getElementById('eval-seccion').value;
        const idAsignacion = document.getElementById('eval-curso').value;
        const idCompetencia = document.getElementById('eval-competencia').value;
        const idPeriodo = document.getElementById('eval-periodo').value;

        if (!idSec || !idAsignacion || !idCompetencia || !idPeriodo) {
            return alert("Establezca todos los filtros obligatorios.");
        }

        // NUEVO: Revisar qué permisos tiene el usuario conectado
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const permisosUsuario = window.misPermisosUsuario || [];
        const puedeRegistrar = esAdmin || permisosUsuario.includes('evaluacion');
        const puedeVisualizar = esAdmin || permisosUsuario.includes('evaluacion-ver-auxiliares');

        if (!puedeRegistrar && !puedeVisualizar) {
            alert("Acceso Restringido: Su rol no cuenta con permisos para ver ni registrar calificativos.");
            return;
        }

        const tbody = document.getElementById('tbody-eval-notas');
        const statsContenedor = document.getElementById('eval-estadisticas-contenedor');
        if (statsContenedor) statsContenedor.innerHTML = '';

        tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:25px;">Sincronizando estudiantes y calificaciones...</td></tr>';
        document.getElementById('eval-empty-state').style.display = 'none';
        document.getElementById('eval-tabla-contenedor').style.display = 'block';

        try {
            // A. Traer Alumnos Matriculados con Estado Activo
            const { data: matriculados, error: errMat } = await supabaseClient
                .from('matriculas')
                .select('id_est, estudiantes(id_est, apellido_paterno, apellido_materno, nombres)')
                .eq('id_sec', idSec)
                .eq('estado', 'ACTIVO');

            if (errMat) throw errMat;

            if (!matriculados || matriculados.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color: #64748b; padding:25px;">No existen estudiantes con matrícula ACTIVA en el aula seleccionada.</td></tr>';
                return;
            }

            // Ordenar alfabéticamente en mayúsculas
            let listaAlumnos = matriculados.map(m => ({
                id_est: m.estudiantes.id_est,
                nombre_completo: `${m.estudiantes.apellido_paterno} ${m.estudiantes.apellido_materno}, ${m.estudiantes.nombres}`.toUpperCase()
            })).sort((a, b) => a.nombre_completo.localeCompare(b.nombre_completo));

            // B. Consultar calificaciones existentes y si el periodo sigue activo
            const [resNotas, resPeriodo] = await Promise.all([
                supabaseClient.from('calificaciones').select('*').eq('id_asignacion', idAsignacion).eq('id_competencia', idCompetencia).eq('id_periodo', idPeriodo),
                supabaseClient.from('periodos_evaluacion').select('activo').eq('id_periodo', idPeriodo).maybeSingle()
            ]);

            if (resNotas.error) throw resNotas.error;
            
            const notasExistentes = resNotas.data || [];
            // NUEVO: Mostrar el gráfico estadístico con los calificativos guardados
            renderizarEstadisticasEval(listaAlumnos, notasExistentes);
            
            // Si resPeriodo tiene datos y 'activo' es false, el periodo está CERRADO
            const esPeriodoCerrado = resPeriodo.data ? (resPeriodo.data.activo === false) : false;

            // MODIFICADO: Bloquea los desplegables si el periodo está cerrado O si no tiene permiso para registrar
            const bloquearEdicion = esPeriodoCerrado || !puedeRegistrar;

            // C. Construir Filas Dinámicas con Resaltado de Color
            tbody.innerHTML = listaAlumnos.map((alumno, index) => {
                const notaReg = notasExistentes.find(n => n.id_est === alumno.id_est);
                const idNotaActual = notaReg ? notaReg.id_nota : '';
                const idEscalaActual = notaReg ? notaReg.id_escala : '';
                const fechaReg = notaReg ? new Date(notaReg.fecha_registro).toLocaleDateString('es-PE') : '-';

                let claseColorInicial = '';
                if (idEscalaActual === 'AD') claseColorInicial = 'nota-ad';
                else if (idEscalaActual === 'A') claseColorInicial = 'nota-a';
                else if (idEscalaActual === 'B') claseColorInicial = 'nota-b';
                else if (idEscalaActual === 'C') claseColorInicial = 'nota-c';

                const opcionesEscala = evalEscalasCalificacion.map(e => 
                    `<option value="${e.id_escala}" ${e.id_escala == idEscalaActual ? 'selected' : ''}>${e.id_escala}</option>`
                ).join('');

                const selectDisabled = bloquearEdicion ? 'disabled' : '';
                const estiloBloqueado = bloquearEdicion ? 'opacity: 0.85; cursor: not-allowed;' : 'cursor: pointer;';

                return `
                    <tr data-id-est="${alumno.id_est}" data-id-nota="${idNotaActual}" style="border-bottom: 1px solid #f1f5f9;">
                        <td style="text-align: center; padding: 8px; font-weight: bold; color: #94a3b8;">${index + 1}</td>
                        <td style="text-align: left; padding: 8px; font-weight: 600; color: #334155;">${alumno.nombre_completo}</td>
                        <td style="text-align: center; padding: 8px;">
                            <select class="input-style eval-select-nota ${claseColorInicial}" 
                                    onchange="cambiarColorNotaEnVivo(this)"
                                    ${selectDisabled}
                                    style="width: 100%; max-width: 120px; height: 34px; text-align: center; font-weight: bold; margin: 0 auto; padding: 2px; transition: all 0.2s; ${estiloBloqueado}">
                                <option value="">--</option>
                                ${opcionesEscala}
                            </select>
                        </td>
                        <td style="text-align: left; padding: 8px; color: #64748b; font-size: 0.8rem;">${fechaReg}</td>
                    </tr>
                `;
            }).join('');

            // MODIFICADO: Control visual sobre el botón de Guardar Calificaciones
            const btnGuardar = document.getElementById('btn-guardar-eval') || document.querySelector('button[onclick="guardarCalificacionesMasa()"]');
            if (btnGuardar) {
                if (!puedeRegistrar) {
                    // Modo solo lectura: el botón se mantiene oculto y desactivado
                    btnGuardar.style.display = 'none';
                    btnGuardar.disabled = true;
                } else {
                    btnGuardar.style.display = '';
                    if (esPeriodoCerrado) {
                        btnGuardar.disabled = true;
                        btnGuardar.style.backgroundColor = '#94a3b8';
                        btnGuardar.style.borderColor = '#94a3b8';
                        btnGuardar.style.cursor = 'not-allowed';
                        btnGuardar.innerHTML = '<span class="material-symbols-outlined">lock</span> Registro Bloqueado (Periodo Cerrado)';
                    } else {
                        btnGuardar.disabled = false;
                        btnGuardar.style.backgroundColor = '#22c55e';
                        btnGuardar.style.borderColor = '#22c55e';
                        btnGuardar.style.cursor = 'pointer';
                        btnGuardar.innerHTML = '<span class="material-symbols-outlined">save</span> Guardar Calificativos';
                    }
                }
            }

        } catch (err) {
            console.error("Error en cargarRegistroNotas:", err);
            tbody.innerHTML = '<tr><td colspan="4" style="text-align:center; color:red; padding:25px;">Error al estructurar el registro auxiliar.</td></tr>';
        }
    }

    // 4. Procesamiento Transaccional Masivo (Upsert)
    async function guardarCalificacionesMasa() {
        // NUEVO: Candado de seguridad para impedir guardar en modo solo lectura
        const esAdmin = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const tienePermisoRegistrar = esAdmin || (window.misPermisosUsuario || []).includes('evaluacion');
        if (!tienePermisoRegistrar) {
            alert("Solo lectura: Su rol no tiene permiso para registrar ni modificar calificativos.");
            return;
        }
        
        const idAsignacion = document.getElementById('eval-curso').value;
        const idCompetencia = document.getElementById('eval-competencia').value;
        const idPeriodo = document.getElementById('eval-periodo').value;

        if (!idAsignacion || !idCompetencia || !idPeriodo) return;

        // =================================================================
        // CORREGIDO: Validar utilizando el campo booleano 'activo'
        // =================================================================
        try {
            const { data: periodoCheck, error: errCheck } = await supabaseClient
                .from('periodos_evaluacion')
                .select('activo')
                .eq('id_periodo', idPeriodo)
                .maybeSingle();

            if (errCheck) throw errCheck;

            // Si existe el periodo y activo es false, significa que está cerrado
            if (periodoCheck && periodoCheck.activo === false) {
                return alert("Acceso denegado: El periodo académico seleccionado se encuentra CERRADO. No se permiten modificaciones ni registros nuevos en las calificaciones.");
            }
        } catch (segErr) {
            console.error("Error de control de cierre:", segErr);
            return alert("No se pudo verificar el estado de cierre del periodo. Inténtelo más tarde.");
        }
        // =================================================================

        const filas = document.querySelectorAll('#tbody-eval-notas tr');
        
        const registrosNuevos = [];
        const registrosActualizar = [];

        filas.forEach(fila => {
            const idEst = fila.getAttribute('data-id-est');
            const idNota = fila.getAttribute('data-id-nota') || null;
            const idEscala = fila.querySelector('.eval-select-nota').value;

            if (idEscala) {
                const registro = {
                    id_est: parseInt(idEst),
                    id_asignacion: parseInt(idAsignacion),
                    id_competencia: parseInt(idCompetencia),
                    id_periodo: parseInt(idPeriodo),
                    id_escala: idEscala, 
                    id_usu_registro: evalUsuarioDocente.id_usu,
                    fecha_registro: new Date().toISOString()
                };

                if (idNota) {
                    registro.id_nota = parseInt(idNota);
                    registrosActualizar.push(registro);
                } else {
                    registrosNuevos.push(registro); 
                }
            }
        });

        if (registrosNuevos.length === 0 && registrosActualizar.length === 0) {
            return alert("Establezca al menos un calificativo válido antes de guardar.");
        }

        try {
            // Ejecución 1: Guardar notas totalmente nuevas
            if (registrosNuevos.length > 0) {
                const { error: insertError } = await supabaseClient
                    .from('calificaciones')
                    .insert(registrosNuevos);

                if (insertError) throw insertError;
            }

            // Ejecución 2: Modificar de forma segura las notas existentes
            if (registrosActualizar.length > 0) {
                const { error: updateError } = await supabaseClient
                    .from('calificaciones')
                    .upsert(registrosActualizar, { onConflict: 'id_nota' });

                if (updateError) throw updateError;
            }

            alert("¡Calificativos guardados de manera exitosa!");
            cargarRegistroNotas();

        } catch (err) {
            console.error("Error masivo en guardarCalificacionesMasa:", err);
            alert("Fallo transaccional al guardar las notas: " + err.message);
        }
    }

    // Función para cambiar el color del selector de nota en tiempo real
    function cambiarColorNotaEnVivo(selectElement) {
        // 1. Remover cualquier clase de nota previa
        selectElement.classList.remove('nota-ad', 'nota-a', 'nota-b', 'nota-c');
        
        // 2. Obtener el nuevo calificativo seleccionado
        const notaSeleccionada = selectElement.value;
        
        // 3. Aplicar la nueva clase correspondiente
        if (notaSeleccionada === 'AD') selectElement.classList.add('nota-ad');
        else if (notaSeleccionada === 'A') selectElement.classList.add('nota-a');
        else if (notaSeleccionada === 'B') selectElement.classList.add('nota-b');
        else if (notaSeleccionada === 'C') selectElement.classList.add('nota-c');
    }


    //=====================================================
    // Función para generar e imprimir el Registro de Calificaciones en formato VERTICAL (Portrait)
    // Función para generar e imprimir el Registro de Calificaciones en formato VERTICAL (Compacto)
    async function imprimirRegistroNotasPDF() {
        const cursoSelect = document.getElementById('eval-curso');
        const idAsignacion = cursoSelect.value;
        const idSec = document.getElementById('eval-seccion').value;
        const idPeriodo = document.getElementById('eval-periodo').value;

        if (!idSec || !idAsignacion || !idPeriodo) {
            return alert("Por favor, cargue primero los estudiantes para poder exportar.");
        }

        // Obtener metadatos de los selectores para los encabezados
        const idCurso = cursoSelect.options[cursoSelect.selectedIndex].getAttribute('data-curso');
        const nombreCurso = cursoSelect.options[cursoSelect.selectedIndex].text.toUpperCase();
        const nombrePeriodo = document.getElementById('eval-periodo').options[document.getElementById('eval-periodo').selectedIndex].text.toUpperCase();
        
        const filtros = {
            nivel: document.getElementById('eval-nivel').value.toUpperCase(),
            grado: document.getElementById('eval-grado').value.toUpperCase(),
            seccion: document.getElementById('eval-seccion').options[document.getElementById('eval-seccion').selectedIndex].text.toUpperCase()
        };

        try {
            // 1. Consultar en paralelo las competencias, alumnos activos y notas
            const [resComp, resMat, resNotas] = await Promise.all([
                supabaseClient.from('competencias').select('*').eq('id_curso', idCurso).order('id_competencia', { ascending: true }),
                supabaseClient.from('matriculas').select('id_est, estudiantes(id_est, apellido_paterno, apellido_materno, nombres)').eq('id_sec', idSec).eq('estado', 'ACTIVO'),
                supabaseClient.from('calificaciones').select('*').eq('id_asignacion', idAsignacion).eq('id_periodo', idPeriodo)
            ]);

            if (resComp.error) throw resComp.error;
            if (resMat.error) throw resMat.error;
            if (resNotas.error) throw resNotas.error;

            const listaCompetencias = resComp.data || [];
            if (listaCompetencias.length === 0) {
                return alert("Este curso no tiene competencias asociadas registradas en la base de datos.");
            }

            // 2. Formatear y ordenar estudiantes alfabéticamente
            let listaAlumnos = resMat.data.map(m => ({
                id_est: m.estudiantes.id_est,
                nombre_completo: `${m.estudiantes.apellido_paterno} ${m.estudiantes.apellido_materno}, ${m.estudiantes.nombres}`.toUpperCase()
            })).sort((a, b) => a.nombre_completo.localeCompare(b.nombre_completo));

            const todasNotas = resNotas.data || [];

            // 3. Estructura HTML optimizada para formato vertical compacto
            let htmlPrint = `
            <html>
            <head>
                <meta charset="UTF-8">
                <style>
                    @page { 
                        size: A4 portrait; 
                        margin: 1.5cm; 
                    }
                    body { font-family: sans-serif; color: #333; margin: 0; }
                    
                    /* Títulos y Encabezados */
                    .header-container { text-align: center; margin-bottom: 12px; }
                    .header-container h2 { margin: 0; font-size: 11pt; color: #0056b3; text-transform: uppercase; letter-spacing: 0.5px; }
                    .header-container h3 { margin: 4px 0 0 0; font-size: 9pt; color: #475569; }
                    
                    .info-bar { 
                        display: flex; justify-content: space-between; 
                        background: #f0f7ff; border-bottom: 2px solid #007bff;
                        padding: 4px 10px; margin-bottom: 12px; font-weight: bold; font-size: 8pt; color: #1e3a8a;
                    }

                    /* --- AJUSTE GLOBAL DE TABLA Y FILAS --- */
                    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
                    
                    /* Estilos base de celdas */
                    th, td { 
                        border: 1px solid #b3d7ff; 
                        text-align: center; 
                        line-height: 1.0; /* Reducción de interlineado */
                        box-sizing: border-box;
                    }
                    
                    /* Encabezado: Un poco más visible */
                    thead th { 
                        padding: 5px 2px; 
                        font-size: 8pt; 
                        background: #007bff; 
                        color: white;
                    }
                    
                    /* Filas del Cuerpo: Reducción de fuente y altura */
                    tbody td { 
                        padding: 4px 4px; /* Relleno vertical mínimo */
                        font-size: 9pt;      /* Fuente más pequeña para los datos */
                    }
                    
                    /* Configuración de anchos de columnas */
                    .col-num { width: 25px; }
                    
                    .col-nombre { 
                        width: 350px; /* Ancho optimizado para nombres en Portrait */
                        text-align: left; 
                        padding-left: 5px;
                        white-space: nowrap; 
                        overflow: hidden; 
                        text-overflow: ellipsis;
                        font-weight: 600;
                    }
                    
                    .col-comp { 
                        width: 50px; /* Columnas de calificaciones delgadas */
                    }
                    
                    /* Estilos Semánticos Oficiales para Calificativos */
                    .AD { background-color: #e0f2fe !important; color: #0369a1 !important; -webkit-print-color-adjust: exact; font-weight: bold; }
                    .A  { background-color: #dcfce7 !important; color: #15803d !important; -webkit-print-color-adjust: exact; font-weight: bold; }
                    .B  { background-color: #ffedd5 !important; color: #b45309 !important; -webkit-print-color-adjust: exact; font-weight: bold; }
                    .C  { background-color: #fee2e2 !important; color: #b91c1c !important; -webkit-print-color-adjust: exact; font-weight: bold; }
                    
                    tr:nth-child(even) { background: #fdfdfd; }
                    
                    /* Leyenda de Competencias inferior */
                    .legend-container { margin-top: 20px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 8px; border-radius: 6px; }
                    .legend-title { font-weight: bold; color: #334155; margin-bottom: 4px; font-size: 8pt; text-transform: uppercase; }
                    .legend-item { margin-bottom: 3px; color: #475569; line-height: 1.2; text-align: left; font-size: 7.5pt; }
                </style>
            </head>
            <body>
                <div class="header-container">
                    <h2>REGISTRO AUXILIAR DE EVALUACIÓN</h2>
                    <h3>ÁREA / CURSO: ${nombreCurso} — ${nombrePeriodo}</h3>
                </div>
                
                <div class="info-bar">
                    <span>NIVEL: ${filtros.nivel}</span>
                    <span>GRADO: ${filtros.grado}</span>
                    <span>SECCIÓN: ${filtros.seccion}</span>
                </div>

                <table>
                    <thead>
                        <tr>
                            <th class="col-num">N°</th>
                            <th class="col-nombre">APELLIDOS Y NOMBRES</th>
                            ${listaCompetencias.map((c, i) => `<th class="col-comp">C${i + 1}</th>`).join('')}
                        </tr>
                    </thead>
                    <tbody>
                        ${listaAlumnos.map((alumno, index) => {
                            const celdasNotas = listaCompetencias.map(comp => {
                                const nota = todasNotas.find(n => n.id_est === alumno.id_est && n.id_competencia === comp.id_competencia);
                                const notaTexto = nota ? nota.id_escala : '-';
                                return `<td class="${notaTexto}">${notaTexto}</td>`;
                            }).join('');

                            return `
                            <tr>
                                <td style="color: #64748b; font-weight: bold;">${index + 1}</td>
                                <td class="col-nombre">${alumno.nombre_completo}</td>
                                ${celdasNotas}
                            </tr>`;
                        }).join('')}
                    </tbody>
                </table>

                <div class="legend-container">
                    <div class="legend-title">Glosario de Competencias Evaluadas:</div>
                    ${listaCompetencias.map((c, i) => `
                        <div class="legend-item"><strong>C${i + 1}:</strong> ${c.descripcion_competencia}</div>
                    `).join('')}
                </div>
            </body>
            </html>`;

            // 4. Abrir ventana de impresión
            const v = window.open('', '_blank');
            v.document.write(htmlPrint);
            v.document.close();
            v.onload = () => v.print();

        } catch (err) {
            console.error("Error al generar PDF de notas:", err);
            alert("Ocurrió un error al procesar el reporte en PDF: " + err.message);
        }
    }


    //=================================================================
    //Funciones del Motor de Permisos
    let cacheTodosPermisos = []; // Guarda los permisos en memoria para no saturar consultas

    // 1. Cargar el catálogo completo de roles y de permisos del sistema
    async function inicializarModuloPermisos() {
        const selectRol = document.getElementById('perm-select-rol');
        selectRol.innerHTML = '<option value="">Cargando roles...</option>';
        document.getElementById('perm-panel-matriz').style.display = 'none';
        document.getElementById('perm-empty-state').style.display = 'block';

        try {
            // Consultar de forma paralela todas las opciones disponibles
            const [resRoles, resPermisos] = await Promise.all([
                supabaseClient.from('roles').select('*').order('nombre_rol', { ascending: true }),
                supabaseClient.from('permisos').select('*').order('modulo', { ascending: true })
            ]);

            if (resRoles.error) throw resRoles.error;
            if (resPermisos.error) throw resPermisos.error;

            cacheTodosPermisos = resPermisos.data || [];

            // Poblar el selector desplegable de Roles
            selectRol.innerHTML = '<option value="">Seleccione un rol...</option>' +
                resRoles.data.map(r => `<option value="${r.id_rol}">${r.nombre_rol.toUpperCase()}</option>`).join('');

            // Dibujar y agrupar visualmente la matriz por su módulo
            dibujarMatrizPermisosHTML();

        } catch (err) {
            console.error("Error al inicializar permisos:", err);
            selectRol.innerHTML = '<option value="">Error al conectar</option>';
        }
    }

    // 2. Agrupar los permisos por módulos y renderizar las tarjetas con checkboxes
    function dibujarMatrizPermisosHTML() {
        const contenedor = document.getElementById('perm-grid-modulos');
        
        // Organizar permisos en un objeto agrupado por el campo 'modulo'
        const modulosAgrupados = {};
        cacheTodosPermisos.forEach(p => {
            if (!modulosAgrupados[p.modulo]) modulosAgrupados[p.modulo] = [];
            modulosAgrupados[p.modulo].push(p);
        });

        // Inyectar el HTML estructurado
        contenedor.innerHTML = Object.keys(modulosAgrupados).map(modulo => {
            const checkboxesHtml = modulosAgrupados[modulo].map(p => `
                <label class="perm-item-checkbox">
                    <input type="checkbox" class="chk-permiso" value="${p.id_permiso}" id="chk-p-${p.id_permiso}">
                    <div class="perm-info-text">
                        <strong>${p.accion.toUpperCase()}</strong>
                        <span>${p.descripcion || 'Sin descripción asignada.'}</span>
                        <span style="font-size:0.65rem; color:#3b82f6; font-family:monospace; margin-top:2px;">slug: ${p.slug}</span>
                    </div>
                </label>
            `).join('');

            return `
                <div class="perm-modulo-card">
                    <div class="perm-modulo-header">
                        <span class="material-symbols-outlined" style="font-size:18px;">folder_open</span>
                        <span>Módulo: ${modulo}</span>
                    </div>
                    <div class="perm-modulo-body">
                        ${checkboxesHtml}
                    </div>
                </div>
            `;
        }).join('');
    }

    // 3. Sincronizar y marcar los checkboxes que el rol seleccionado ya tiene guardados
    async function cargarPermisosDelRol(idRol) {
        const panelMatriz = document.getElementById('perm-panel-matriz');
        const emptyState = document.getElementById('perm-empty-state');

        // Desmarcar todos los checkboxes por seguridad antes de mapear
        document.querySelectorAll('.chk-permiso').forEach(chk => chk.checked = false);

        if (!idRol) {
            panelMatriz.style.display = 'none';
            emptyState.style.display = 'block';
            return;
        }

        panelMatriz.style.display = 'block';
        emptyState.style.display = 'none';

        try {
            // Traer de Supabase las relaciones existentes para este ID de rol
            const { data: asignados, error } = await supabaseClient
                .from('rol_permisos')
                .select('id_permiso')
                .eq('id_rol', idRol);

            if (error) throw error;

            // Encender los interruptores correspondientes
            asignados.forEach(rp => {
                const chk = document.getElementById(`chk-p-${rp.id_permiso}`);
                if (chk) chk.checked = true;
            });

        } catch (err) {
            console.error("Error al mapear permisos del rol:", err);
            alert("Error al sincronizar los accesos actuales del rol.");
        }
    }

    // 4. Guardar cambios eliminando los permisos anteriores e insertando los nuevos (Guardado Atómico)
    async function guardarPermisosDelRol() {
        const idRol = document.getElementById('perm-select-rol').value;
        if (!idRol) return;

        // Recopilar cuáles checkboxes tienen un 'check' activo
        const seleccionados = document.querySelectorAll('.chk-permiso:checked');
        const loteNuevosPermisos = Array.from(seleccionados).map(chk => ({
            id_rol: parseInt(idRol),
            id_permiso: parseInt(chk.value)
        }));

        try {
            // Paso 1: Eliminar de la tabla rol_permisos todos los accesos actuales de ese rol
            const { error: deleteError } = await supabaseClient
                .from('rol_permisos')
                .delete()
                .eq('id_rol', idRol);

            if (deleteError) throw deleteError;

            // Paso 2: Si marcó casillas, insertar en masa el nuevo lote relacional
            if (loteNuevosPermisos.length > 0) {
                const { error: insertError } = await supabaseClient
                    .from('rol_permisos')
                    .insert(loteNuevosPermisos);

                if (insertError) throw insertError;
            }

            alert("¡Políticas de seguridad y permisos actualizados correctamente!");
            cargarPermisosDelRol(idRol); // Recargar vista para confirmar cambios

        } catch (err) {
            console.error("Error transaccional al guardar permisos:", err);
            alert("No se pudieron guardar los cambios: " + err.message);
        }
    }



    //========================================================================

    // Función Administrativa para cambiar la contraseña de un usuario
    async function modificarPasswordUsuario(authId, dni, nombreCompleto) {
        // Validación de control inicial
        if (!authId || authId === 'null' || authId === 'undefined') {
            return alert("Error: Este usuario no posee un identificador de autenticación activo (auth_id inválido).");
        }

        // Desplegar cuadro interactivo corporativo para ingresar el nuevo password
        const nuevaPassword = prompt(`Modificar contraseña para:\n${nombreCompleto} (DNI: ${dni})\n\nIngrese la nueva contraseña (mínimo 6 caracteres):`);
        
        // Si el usuario canceló el prompt o lo dejó vacío, interrumpimos
        if (nuevaPassword === null) return;
        
        const passwordLimpia = nuevaPassword.trim();
        if (passwordLimpia.length < 6) {
            return alert("La contraseña es demasiado corta. Debe contener al menos 6 caracteres.");
        }

        // Confirmación de seguridad
        if (!confirm(`¿Está seguro de cambiar la contraseña de ${nombreCompleto}? El cambio será inmediato.`)) return;

        try {
            // Invocamos la Edge Function compartiendo el lote relacional
            const { data, error } = await supabaseClient.functions.invoke('registro-masivo', {
                body: { 
                    action: 'updatePassword', // <--- NUEVA ACCIÓN EN EL BACKEND
                    auth_id: authId,
                    password: passwordLimpia 
                }
            });

            if (error) throw error;

            alert(`¡Contraseña actualizada con éxito para el usuario ${nombreCompleto}!`);

        } catch (err) {
            console.error("Error al restablecer contraseña:", err.message);
            alert("Fallo al actualizar la credencial: " + err.message);
        }
    }


    //==========================================================================
    // =================================================================
    // MOTOR GLOBAL DE NOTIFICACIONES Y ALERTAS INTERACTIVAS
    // =================================================================

    /**
     * Renderiza un Pop-up minimalista en el centro de la pantalla.
     * @param {string} mensaje - El texto informativo.
     * @param {string} tipo - Criterio semántico: 'success', 'error', 'warning', 'info'.
     */
    function mostrarAlertaPersonalizada(mensaje, tipo = 'info') {
        return new Promise((resolve) => {
            // 1. Asignar icono correspondiente de Material Symbols
            let icono = 'info';
            if (tipo === 'success') icono = 'check_circle';
            if (tipo === 'error') icono = 'cancel';
            if (tipo === 'warning') icono = 'warning';

            // 2. Construcción e inyección dinámica en el DOM
            const overlay = document.createElement('div');
            overlay.className = `custom-alert-overlay alert-${tipo}`;
            
            overlay.innerHTML = `
                <div class="custom-alert-box">
                    <span class="material-symbols-outlined custom-alert-icon">${icono}</span>
                    <p class="custom-alert-msg">${mensaje}</p>
                    <button class="custom-alert-btn">Aceptar</button>
                </div>
            `;

            document.body.appendChild(overlay);

            // 3. Activar animación de entrada (Zoom + Fade In)
            setTimeout(() => {
                overlay.classList.add('alert-visible');
            }, 10);

            // Auto-enfocar el botón para permitir el cierre rápido presionando la tecla 'Enter'
            const btnAceptar = overlay.querySelector('.custom-alert-btn');
            if (btnAceptar) btnAceptar.focus();

            // 4. Mecanismo de cierre y destrucción del nodo
            const cerrarAlerta = () => {
                overlay.classList.remove('alert-visible');
                setTimeout(() => {
                    overlay.remove();
                    resolve(); // Resuelve la promesa al terminar la animación de salida
                }, 200);
            };

            // Escuchar clics de confirmación
            btnAceptar.addEventListener('click', cerrarAlerta);
            
            // Cerrar opcionalmente si el usuario hace clic en el fondo difuminado externo
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) cerrarAlerta();
            });
        });
    }

    // =================================================================
    // INTEGRADOR AUTOMÁTICO: REEMPLAZO DE WINDOW.ALERT NATIVO
    // =================================================================
    window.alert = function (mensaje) {
        if (!mensaje) return;
        
        const texto = mensaje.toLowerCase();
        let tipoAsignado = 'info';

        // Algoritmo de detección inteligente por palabras clave
        if (texto.includes('éxito') || texto.includes('exitoso') || texto.includes('guardado') || texto.includes('terminada') || texto.includes('bien')) {
            tipoAsignado = 'success';
        } else if (texto.includes('error') || texto.includes('fallo') || texto.includes('denegado') || texto.includes('restringido') || texto.includes('viola')) {
            tipoAsignado = 'error';
        } else if (texto.includes('por favor') || texto.includes('atención') || texto.includes('falta') || texto.includes('seleccione') || texto.includes('corta')) {
            tipoAsignado = 'warning';
        }

        // Ejecutar la ventana flotante estilizada
        mostrarAlertaPersonalizada(mensaje, tipoAsignado);
    };



    //==================================================================
    // Handler interactivo para expandir y colapsar el acordeón de las tarjetas
    function toggleCardAccordion(button) {
        const content = button.nextElementSibling;
        const isVisible = content.style.display === 'block';
        
        // Cerrar otros acordeones abiertos para mantener el minimalismo visual (opcional)
        document.querySelectorAll('.card-accordion-content').forEach(el => el.style.display = 'none');
        document.querySelectorAll('.btn-card-toggle').forEach(el => el.classList.remove('active'));

        if (isVisible) {
            content.style.display = 'none';
            button.classList.remove('active');
        } else {
            content.style.display = 'block';
            button.classList.add('active');
        }
    }

    //==================================================================
    // =================================================================
    // MOTOR CONSOLIDADO: SECCIÓN MI PROGRESO (BÚSQUEDA + SÁBANA DE NOTAS)
    // =================================================================

    // =================================================================
    // ENGINE DE CALIFICACIONES DE PROGRESO Y AGREGACIONES DE FUSIÓN
    // =================================================================

    window.padronEstudiantesProgreso = [];
    window.alumnoSeleccionadoActual = null; // Almacenará la metadata del estudiante en foco

    // Estructura predeterminada de fusiones (Minedu Estándar) guardada en localStorage
    window.rulesFusionesCursos = JSON.parse(localStorage.getItem('newton_cfg_fusiones')) || [
        { id: 1, nombre: "Ciencia y Tecnología", cursosIds: [], promediar: true }
    ];

    /**
     * Controla el intercambio de pestañas visuales
     */
    function cambiarSubTabProgreso(tabName) {
        document.getElementById('btn-progreso-tab-general').classList.remove('active');
        document.getElementById('btn-progreso-tab-fusionado').classList.remove('active');
        document.getElementById('vista-progreso-general').style.display = 'none';
        document.getElementById('vista-progreso-fusionado').style.display = 'none';

        if (tabName === 'general') {
            document.getElementById('btn-progreso-tab-general').classList.add('active');
            document.getElementById('vista-progreso-general').style.display = 'block';
        } else {
            document.getElementById('btn-progreso-tab-fusionado').classList.add('active');
            document.getElementById('vista-progreso-fusionado').style.display = 'block';
            if (window.alumnoSeleccionadoActual) {
                compilarYRenderizarMatrizFusionada();
            }
        }
    }

    /**
     * Inicializa la sección y cachea la lista global de alumnos activos
     */
    async function inicializarSeccionProgreso() {
        // 1. Ocultar pestañas según los permisos del rol actual
        if (typeof aplicarPermisosPestanasProgreso === 'function') {
            aplicarPermisosPestanasProgreso();
        }
        
        const inputBuscar = document.getElementById('progreso-buscar-input');
        inputBuscar.value = '';
        inputBuscar.disabled = true;
        inputBuscar.placeholder = "Sincronizando padrón institucional...";
        
        document.getElementById('progreso-clear-search').style.display = 'none';
        document.getElementById('progreso-resultados-flotantes').style.display = 'none';
        document.getElementById('progreso-tabla-contenedor').style.display = 'none';
        document.getElementById('progreso-empty-state').style.display = 'block';
        window.alumnoSeleccionadoActual = null;

        try {
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errA } = await supabaseClient.from('anio_academico').select('*').eq('estado', 'ACTIVO').single();
                if (errA) throw errA;
                window.evalAnioActivo = anioReg;
                await cargarFusionesDesdeSupabase();
            }

            const { data: padron, error: errP } = await supabaseClient
                .from('matriculas')
                .select(`
                    id_est, id_sec,
                    secciones!inner(id_sec, grado, nombre_sec, nivel, id_anio),
                    estudiantes!inner(id_est, apellido_paterno, apellido_materno, nombres, dni)
                `)
                .eq('estado', 'ACTIVO')
                .eq('secciones.id_anio', window.evalAnioActivo.id_anio);

            if (errP) throw errP;

            window.padronEstudiantesProgreso = (padron || []).map(item => ({
                id_est: item.id_est,
                id_sec: item.id_sec,
                dni: item.estudiantes?.dni ? item.estudiantes.dni.trim() : '',
                aula_detalle: `${item.secciones.grado} ${item.secciones.nombre_sec} - ${item.secciones.nivel}`,
                nombre_completo: `${item.estudiantes?.apellido_paterno || ''} ${item.estudiantes?.apellido_materno || ''}, ${item.estudiantes?.nombres || ''}`.toUpperCase().trim()
            })).sort((a, b) => a.nombre_completo.localeCompare(b.nombre_completo));

            inputBuscar.disabled = false;
            inputBuscar.placeholder = "Escriba DNI, apellidos o nombres...";

        } catch (err) {
            console.error("Error cargando progreso:", err.message);
            inputBuscar.placeholder = "Fallo al conectar con el servidor.";
        }
    }

    function filtrarEstudiantesProgreso() {
        const input = document.getElementById('progreso-buscar-input');
        const valorBusqueda = input.value.trim().toUpperCase();
        const panelResultados = document.getElementById('progreso-resultados-flotantes');
        const btnClear = document.getElementById('progreso-clear-search');

        btnClear.style.display = valorBusqueda.length > 0 ? 'block' : 'none';
        if (valorBusqueda.length < 2) { panelResultados.style.display = 'none'; return; }

        const filtrados = window.padronEstudiantesProgreso.filter(al => 
            al.dni.includes(valorBusqueda) || al.nombre_completo.includes(valorBusqueda)
        );

        if (filtrados.length === 0) {
            panelResultados.innerHTML = `<div style="padding:12px; text-align:center; font-size:0.8rem; color:#94a3b8;">Sin resultados.</div>`;
            panelResultados.style.display = 'block';
            return;
        }

        panelResultados.innerHTML = filtrados.slice(0, 6).map(al => {
            const nomEscapado = al.nombre_completo.replace(/'/g, "\\'");
            const aulaEscapada = al.aula_detalle.replace(/'/g, "\\'");
            return `
                <div class="search-result-item" onclick="seleccionarEstudianteProgreso(${al.id_est}, ${al.id_sec}, '${nomEscapado}', '${aulaEscapada}')">
                    <div class="student-name">${al.nombre_completo}</div>
                    <div class="student-meta"><span>DNI: ${al.dni}</span> <span>Aula: ${al.aula_detalle}</span></div>
                </div>`;
        }).join('');
        panelResultados.style.display = 'block';
    }

    function seleccionarEstudianteProgreso(idEst, idSec, nombreCompleto, aulaDetalle) {
        document.getElementById('progreso-resultados-flotantes').style.display = 'none';
        document.getElementById('progreso-buscar-input').value = nombreCompleto;

        // Resguardar metadatos en caché de foco
        window.alumnoSeleccionadoActual = { id_est: idEst, id_sec: idSec, nombre: nombreCompleto, aula: aulaDetalle };
        
        // Forzar siempre el reinicio a la primera subpestaña por usabilidad
        cambiarSubTabProgreso('general');
        cargarProgresoEstudiante(idEst, nombreCompleto, aulaDetalle);
    }

    /**
     * Carga la matriz de notas detallada (General)
     */
    async function cargarProgresoEstudiante(idEst, nombreCompleto, aulaDetalle) {
        const tbody = document.getElementById('tbody-progreso-notas');
        document.getElementById('progreso-empty-state').style.display = 'none';
        document.getElementById('progreso-tabla-contenedor').style.display = 'block';
        tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; padding:30px; color:#64748b; font-weight:600;">Estructurando sábanas...</td></tr>';

        document.getElementById('progreso-txt-alumno').innerText = nombreCompleto;
        document.getElementById('progreso-txt-aula').innerText = aulaDetalle;

        try {
            const idSec = window.alumnoSeleccionadoActual.id_sec;

            const [resAsignaciones, resPeriodos, resNotas] = await Promise.all([
                supabaseClient.from('cursos_asignados').select('id_asignacion, id_curso, cursos!fk_cursos(nombre_curso)').eq('id_sec', idSec).eq('id_anio', window.evalAnioActivo.id_anio),
                supabaseClient.from('periodos_evaluacion').select('id_periodo, nombre_periodo').eq('id_anio', window.evalAnioActivo.id_anio).order('fecha_inicio', { ascending: true }),
                supabaseClient.from('calificaciones').select('id_asignacion, id_periodo, id_competencia, id_escala').eq('id_est', idEst)
            ]);

            if (resAsignaciones.error) throw resAsignaciones.error;
            
            // Guardar las colecciones en el contexto de foco para el renderizador cruzado B
            window.alumnoSeleccionadoActual.asignaciones = resAsignaciones.data || [];
            window.alumnoSeleccionadoActual.periodos = resPeriodos.data || [];
            window.alumnoSeleccionadoActual.calificaciones = resNotas.data || [];

            const { data: competencies, error: errC } = await supabaseClient
                .from('competencias')
                .select('id_competencia, id_curso, descripcion_competencia')
                .in('id_curso', window.alumnoSeleccionadoActual.asignaciones.map(a => a.id_curso))
                .order('id_competencia', { ascending: true });

            if (errC) throw errC;
            window.alumnoSeleccionadoActual.competencias = competencies || [];

            // Rediseñar cabeceras dinámicas de la vista General
            const theadRow = document.querySelector('#vista-progreso-general table thead tr');
            theadRow.innerHTML = `<th style="padding:14px 12px; text-align:left; width:240px; font-weight:700;">Curso / Área Curricular</th><th style="padding:14px 12px; text-align:left; min-width:300px; font-weight:700;">Competencias Curriculares</th>`;
            
            window.alumnoSeleccionadoActual.periodos.forEach(p => {
                const th = document.createElement('th');
                th.className = 'th-periodo-dinamico';
                th.innerText = p.nombre_periodo;
                theadRow.appendChild(th);
            });

            // Inyección de filas del reporte detallado
            let matrixHtml = '';
            window.alumnoSeleccionadoActual.asignaciones.sort((a,b)=> (a.cursos?.nombre_curso||'').localeCompare(b.cursos?.nombre_curso||'')).forEach(asig => {
                const nombreCurso = asig.cursos?.nombre_curso || 'Curso';
                const compsDelCurso = window.alumnoSeleccionadoActual.competencias.filter(c => c.id_curso == asig.id_curso);

                if (compsDelCurso.length === 0) {
                    matrixHtml += `<tr style="border-bottom:1px solid #e2e8f0;"><td style="padding:12px; font-weight:700;">${nombreCurso}</td><td style="padding:12px; color:#94a3b8; font-style:italic;">Sin competencias definidas</td>${window.alumnoSeleccionadoActual.periodos.map(() => `<td style="text-align:center; color:#cbd5e1;">─</td>`).join('')}</tr>`;
                    return;
                }

                compsDelCurso.forEach((comp, idx) => {
                    matrixHtml += `<tr style="border-bottom:1px solid #f1f5f9; background:#fff;">`;
                    if (idx === 0) matrixHtml += `<td rowspan="${compsDelCurso.length}" style="padding:12px; font-weight:700; color:#0f172a; border-right:1px solid #e2e8f0; vertical-align:middle; background:#fafafa;">${nombreCurso}</td>`;
                    
                    matrixHtml += `<td style="padding:10px 12px; color:#475569; font-weight:500; border-right:1px solid #f1f5f9;"><strong style="color:#0284c7;">C${idx+1}:</strong> ${comp.descripcion_competencia}</td>`;

                    window.alumnoSeleccionadoActual.periodos.forEach(p => {
                        const nota = window.alumnoSeleccionadoActual.calificaciones.find(n => n.id_asignacion == asig.id_asignacion && n.id_periodo == p.id_periodo && n.id_competencia == comp.id_competencia);
                        matrixHtml += `<td style="padding:6px; text-align:center; border-right:1px solid #f1f5f9;">${nota ? `<span class="badge-nota-view nota-${nota.id_escala.toLowerCase()}">${nota.id_escala}</span>` : '<span class="sin-nota">─</span>'}</td>`;
                    });
                    matrixHtml += `</tr>`;
                });
            });
            tbody.innerHTML = matrixHtml;

        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="10" style="color:red; text-align:center; padding:20px;">Fallo analítico: ${err.message}</td></tr>`;
        }
    }

    // =================================================================
    // SISTEMA MATEMÁTICO DE CONSOLIDACIÓN Y PROMEDIOS (VISTA B)
    // =================================================================

    /**
     * Traduce un valor promedio decimal al literal oficial del MINEDU
     * según las reglas exactas proporcionadas por la institución
     */
    function calcularEscalaPorPromedioDecimal(valor) {
        if (valor === null || isNaN(valor)) return '─';
        if (valor >= 3.6) return 'AD';
        if (valor >= 2.7) return 'A';
        if (valor >= 1.5) return 'B';
        return 'C';
    }

    /**
     * Compila, unifica y calcula las sábanas de notas agrupadas
     */
    function compilarYRenderizarMatrizFusionada() {
        const tbody = document.getElementById('tbody-progreso-fusionado');
        const theadRow = document.getElementById('thead-fusionado-row');
        
        // 1. Re-armar cabeceras de bimestres para la vista combinada
        theadRow.innerHTML = `<th style="padding:14px 12px; text-align:left; width:240px; font-weight:700;">Área Unificada</th><th style="padding:14px 12px; text-align:left; min-width:300px; font-weight:700;">Competencias Consolidadas</th>`;
        window.alumnoSeleccionadoActual.periodos.forEach(p => {
            const th = document.createElement('th');
            th.style.padding = '14px 12px'; th.style.textAlign = 'center'; th.style.background = '#e2e8f0'; th.style.color = '#0f172a'; th.style.width = '110px';
            th.innerText = p.nombre_periodo;
            theadRow.appendChild(th);
        });

        let htmlHtml = '';
        
        // Identificar los cursos que NO entran en ninguna fusión para listarlos de forma independiente
        let cursosEnFusiones = [];
        window.rulesFusionesCursos.forEach(r => { cursosEnFusiones = cursosEnFusiones.concat(r.cursosIds); });

        // --- PROCESAR BLOQUE 1: ÁREAS CONFIGURADAS POR EL ADMIN ---
        window.rulesFusionesCursos.forEach(regla => {
            // Filtrar las asignaciones del salón que corresponden a los cursos de esta regla
            const asignacionesArea = window.alumnoSeleccionadoActual.asignaciones.filter(a => regla.cursosIds.includes(Number(a.id_curso)));
            if (asignacionesArea.length === 0) return; // Si el grado no lleva estos cursos, saltar

            // Mapear todas las competencias de todos los cursos vinculados a esta área
            let competenciasArea = [];
            asignacionesArea.forEach(asig => {
                const comps = window.alumnoSeleccionadoActual.competencias.filter(c => c.id_curso == asig.id_curso);
                competenciasArea.push({ id_asignacion: asig.id_asignacion, id_curso: asig.id_curso, listaComps: comps });
            });

            if (regla.promediar) {
                // METODOLOGÍA A: PROMEDIAR COMPETENCIAS HOMÓLOGAS POR ORDEN DE ÍNDICE
                // Buscamos el número máximo de competencias de entre los cursos a promediar
                const maxCompetencias = Math.max(...competenciasArea.map(c => c.listaComps.length), 0);

                for (let i = 0; i < maxCompetencias; i++) {
                    htmlHtml += `<tr style="border-bottom:1px solid #e2e8f0; background:#fff;">`;
                    if (i === 0) htmlHtml += `<td rowspan="${maxCompetencias}" style="padding:12px; font-weight:700; color:#0f172a; border-right:1px solid #e2e8f0; background:#f8fafc; vertical-align:middle;">${regla.nombre} <br><small style="color:#22c55e; font-weight:bold;">[Promediado]</small></td>`;

                    htmlHtml += `<td style="padding:10px 12px; color:#334155; font-weight:600; border-right:1px solid #f1f5f9;">Competencia Consolidada N° ${i + 1}</td>`;

                    // Calcular promedio decimal para cada periodo académico
                    window.alumnoSeleccionadoActual.periodos.forEach(p => {
                        let sumaDecimales = 0;
                        let contadorNotasValidas = 0;

                        competenciasArea.forEach(cArea => {
                            const compEspecifica = cArea.listaComps[i];
                            if (compEspecifica) {
                                const notaReg = window.alumnoSeleccionadoActual.calificaciones.find(n => n.id_asignacion == cArea.id_asignacion && n.id_periodo == p.id_periodo && n.id_competencia == compEspecifica.id_competencia);
                                if (notaReg && notaReg.id_escala) {
                                    // Buscar el valor decimal correspondiente de la escala cargada de la BD
                                    const escalaObj = window.evalEscalasCalificacion.find(e => e.id_escala == notaReg.id_escala);
                                    if (escalaObj && escalaObj.valor_decimal !== undefined) {
                                        sumaDecimales += Number(escalaObj.valor_decimal);
                                        contadorNotasValidas++;
                                    }
                                }
                            }
                        });

                        htmlHtml += `<td style="padding:6px; text-align:center; border-right:1px solid #f1f5f9;">`;
                        if (contadorNotasValidas > 0) {
                            const promedioFinal = sumaDecimales / contadorNotasValidas;
                            const letraEquivalente = calcularEscalaPorPromedioDecimal(promedioFinal);
                            htmlHtml += `<span class="badge-nota-view nota-${letraEquivalente.toLowerCase()}" title="Promedio decimal: ${promedioFinal.toFixed(2)}">${letraEquivalente}</span>`;
                        } else {
                            htmlHtml += `<span class="sin-nota">─</span>`;
                        }
                        htmlHtml += `</td>`;
                    });
                    htmlHtml += `</tr>`;
                }

            } else {
                // METODOLOGÍA B: UNIFICAR BAJO EL MISMO CURSO PERO MOSTRAR CADA COMPETENCIA INDEPENDIENTE
                // Contamos el total de competencias sumadas de todos los cursos del área
                const totalCompsUnificadas = competenciasArea.reduce((acc, current) => acc + current.listaComps.length, 0);
                let compContadorGlobal = 0;

                competenciasArea.forEach(cArea => {
                    cArea.listaComps.forEach(comp => {
                        htmlHtml += `<tr style="border-bottom:1px solid #f1f5f9; background:#fff;">`;
                        if (compContadorGlobal === 0) htmlHtml += `<td rowspan="${totalCompsUnificadas}" style="padding:12px; font-weight:700; color:#0f172a; border-right:1px solid #e2e8f0; background:#f8fafc; vertical-align:middle;">${regla.nombre} <br><small style="color:#0284c7; font-weight:bold;">[Unificado]</small></td>`;

                        htmlHtml += `<td style="padding:10px 12px; color:#475569; border-right:1px solid #f1f5f9; font-size:0.82rem;"><strong style="color:#64748b;">C${compContadorGlobal + 1}:</strong> ${comp.descripcion_competencia}</td>`;

                        window.alumnoSeleccionadoActual.periodos.forEach(p => {
                            const notaReg = window.alumnoSeleccionadoActual.calificaciones.find(n => n.id_asignacion == cArea.id_asignacion && n.id_periodo == p.id_periodo && n.id_competencia == comp.id_competencia);
                            matrixHtml = `<td style="padding:6px; text-align:center; border-right:1px solid #f1f5f9;">${notaReg ? `<span class="badge-nota-view nota-${notaReg.id_escala.toLowerCase()}">${notaReg.id_escala}</span>` : '<span class="sin-nota">─</span>'}</td>`;
                            htmlHtml += matrixHtml;
                        });

                        compContadorGlobal++;
                        htmlHtml += `</tr>`;
                    });
                });
            }
        });

        // --- PROCESAR BLOQUE 2: CURSOS INDEPENDIENTES (FUERA DE FUSIONES) ---
        window.alumnoSeleccionadoActual.asignaciones.forEach(asig => {
            if (cursosEnFusiones.includes(Number(asig.id_curso))) return; // Omitir si ya está mapeado arriba

            const nombreCurso = asig.cursos?.nombre_curso || 'Curso';
            const compsDelCurso = window.alumnoSeleccionadoActual.competencias.filter(c => c.id_curso == asig.id_curso);

            compsDelCurso.forEach((comp, idx) => {
                htmlHtml += `<tr style="border-bottom:1px solid #f1f5f9; background:#fff;">`;
                if (idx === 0) htmlHtml += `<td rowspan="${compsDelCurso.length}" style="padding:12px; font-weight:600; color:#475569; border-right:1px solid #e2e8f0; vertical-align:middle; background:#fafafa;">${nombreCurso}</td>`;
                
                htmlHtml += `<td style="padding:10px 12px; color:#475569; border-right:1px solid #f1f5f9; font-size:0.82rem;"><strong style="color:#64748b;">C${idx+1}:</strong> ${comp.descripcion_competencia}</td>`;

                window.alumnoSeleccionadoActual.periodos.forEach(p => {
                    const nota = window.alumnoSeleccionadoActual.calificaciones.find(n => n.id_asignacion == asig.id_asignacion && n.id_periodo == p.id_periodo && n.id_competencia == comp.id_competencia);
                    htmlHtml += `<td style="padding:6px; text-align:center; border-right:1px solid #f1f5f9;">${nota ? `<span class="badge-nota-view nota-${nota.id_escala.toLowerCase()}">${nota.id_escala}</span>` : '<span class="sin-nota">─</span>'}</td>`;
                });
                htmlHtml += `</tr>`;
            });
        });

        tbody.innerHTML = htmlHtml || '<tr><td colspan="10" style="text-align:center; padding:20px; color:#64748b;">No hay asignaciones para estructurar.</td></tr>';
    }

    
    /**
     * 5. Restablece el buscador y la vista.
     */
    function limpiarBusquedaProgreso() {
        const input = document.getElementById('progreso-buscar-input');
        input.value = '';
        input.focus();
        
        document.getElementById('progreso-clear-search').style.display = 'none';
        document.getElementById('progreso-resultados-flotantes').style.display = 'none';
        document.getElementById('progreso-tabla-contenedor').style.display = 'none';
        document.getElementById('progreso-empty-state').style.display = 'block';
    }

    // Cerrar sugerencias al dar clic en la periferia externa
    document.addEventListener('click', function(e) {
        const panel = document.getElementById('progreso-resultados-flotantes');
        const input = document.getElementById('progreso-buscar-input');
        if (panel && e.target !== panel && e.target !== input) {
            panel.style.display = 'none';
        }
    });


    //====================================================================================//
    // =================================================================
    // ADICIÓN: EMISIÓN MASIVA DE INFORMES DE PROGRESO POR SECCIÓN (A4)
    // =================================================================

    // Variable global para almacenar la cola ordenada de cursos antes de guardar la regla
    window.tmpCursosIdsOrdenados = [];


    // =================================================================
    // ENGINE GESTOR DE TRIPLE PESTAÑA PRINCIPAL (PERSISTENCIA SUPABASE)
    // =================================================================

    window.padronEstudiantesProgreso = [];
    window.alumnoSeleccionadoActual = null;
    window.rulesFusionesCursos = [];     // Ahora se poblará dinámicamente desde Supabase
    window.catalogoCursosCache = [];     // Caché global para traducción veloz de nombres
    window.idRuleFusionEditando = null;  // Almacena el ID del registro que se está editando

    /**
     * Gobierna el intercambio de entornos principales de jerarquía superior
     */
    /**
     * Verifica si el usuario actual es Administrador o tiene habilitado un permiso específico
     */
    function tienePermisoProgreso(permisoRequerido) {
        const rolActual = String(window.miRolUsuario || '').trim().toUpperCase();
        
        // El administrador siempre tiene acceso total
        if (rolActual === 'ADMINISTRADOR' || rolActual === 'ADMIN') {
            return true;
        }

        // La configuración sigue siendo exclusiva para administradores
        if (permisoRequerido === 'progreso_config') {
            return false;
        }

        const listaPermisos = Array.isArray(window.misPermisosUsuario) ? window.misPermisosUsuario : [];
        return listaPermisos.includes(permisoRequerido);
    }

    /**
     * Oculta las pestañas de Mi Progreso que el rol actual no tiene permitidas
     * y activa automáticamente la primera pestaña disponible.
     */
    async function aplicarPermisosPestanasProgreso() {
        const pestanas = [
            { tipo: 'individual', btnId: 'btn-main-tab-individual', divId: 'entorno-progreso-individual', permiso: 'progreso_individual' },
            { tipo: 'seccion',     btnId: 'btn-main-tab-seccion',     divId: 'entorno-progreso-seccion',     permiso: 'progreso_seccion' },
            { tipo: 'consolidado', btnId: 'btn-main-tab-consolidado', divId: 'entorno-progreso-consolidado', permiso: 'progreso_consolidado' },
            { tipo: 'config',      btnId: 'btn-main-tab-config',      divId: 'entorno-progreso-config',      permiso: 'progreso_config' }
        ];

        let primeraPermitida = null;

        pestanas.forEach(p => {
            const btn = document.getElementById(p.btnId);
            const contenedor = document.getElementById(p.divId);
            const autorizado = tienePermisoProgreso(p.permiso);

            if (btn) {
                btn.style.display = autorizado ? '' : 'none';
            }
            if (!autorizado && contenedor) {
                contenedor.style.display = 'none';
            }
            if (autorizado && !primeraPermitida) {
                primeraPermitida = p.tipo;
            }
        });

        // Si el usuario tiene al menos una pestaña permitida, abrimos la primera disponible
        if (primeraPermitida) {
            await cambiarMainTabProgreso(primeraPermitida);
        }
    }

    /**
     * Cambia entre pestañas de Mi Progreso validando antes los permisos del rol
     */
    async function cambiarMainTabProgreso(tipoEntorno) {
        const mapaPermisos = {
            individual: 'progreso_individual',
            seccion: 'progreso_seccion',
            consolidado: 'progreso_consolidado',
            config: 'progreso_config'
        };

        const permisoNecesario = mapaPermisos[tipoEntorno];
        if (permisoNecesario && !tienePermisoProgreso(permisoNecesario)) {
            alert("No tienes permisos de rol para acceder a esta pestaña.");
            return;
        }

        document.getElementById('btn-main-tab-individual')?.classList.remove('active');
        document.getElementById('btn-main-tab-seccion')?.classList.remove('active');
        document.getElementById('btn-main-tab-consolidado')?.classList.remove('active');
        document.getElementById('btn-main-tab-config')?.classList.remove('active');
        
        const elInd = document.getElementById('entorno-progreso-individual');
        const elSec = document.getElementById('entorno-progreso-seccion');
        const elCons = document.getElementById('entorno-progreso-consolidado');
        const elCfg = document.getElementById('entorno-progreso-config');

        if (elInd) elInd.style.display = 'none';
        if (elSec) elSec.style.display = 'none';
        if (elCons) elCons.style.display = 'none';
        if (elCfg) elCfg.style.display = 'none';

        if (tipoEntorno === 'individual') {
            document.getElementById('btn-main-tab-individual')?.classList.add('active');
            if (elInd) elInd.style.display = 'block';
        } else if (tipoEntorno === 'seccion') {
            document.getElementById('btn-main-tab-seccion')?.classList.add('active');
            if (elSec) elSec.style.display = 'block';
            const panelSit = document.getElementById('subpanel-sec-situacion');
            if (panelSit && panelSit.style.display === 'block') {
                await inicializarSubTabSituacionFinal();
            }
        } else if (tipoEntorno === 'consolidado') {
            document.getElementById('btn-main-tab-consolidado')?.classList.add('active');
            if (elCons) elCons.style.display = 'block';
            await inicializarTabConsolidado();
        } else if (tipoEntorno === 'config') {
            document.getElementById('btn-main-tab-config')?.classList.add('active');
            if (elCfg) elCfg.style.display = 'block';
            inicializarTabConfigFusiones();
        }
    }

    /**
     * Carga el catálogo base de Supabase e inicializa el entorno de configuración
     */
    async function inicializarTabConfigFusiones() {
        const selectCursos = document.getElementById('cfg-fusion-cursos-select');
        if (!selectCursos) return;

        selectCursos.innerHTML = '<option value="">Sincronizando catálogo completo de cursos...</option>';
        resetearFormularioFusion();

        try {
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errA } = await supabaseClient.from('anio_academico').select('*').eq('estado', 'ACTIVO').single();
                if (errA) throw errA;
                window.evalAnioActivo = anioReg;
            }

            // 1. Descargar catálogo maestro de cursos para el año lectivo
            const { data: catalogoCursos, error: errC } = await supabaseClient
                .from('cursos')
                .select('id_curso, nombre_curso')
                .order('nombre_curso', { ascending: true });

            if (errC) throw errC;
            window.catalogoCursosCache = catalogoCursos || [];

            let optionsHtml = '<option value="">Elija un curso de la lista...</option>';
            window.catalogoCursosCache.forEach(c => {
                optionsHtml += `<option value="${c.id_curso}">${c.nombre_curso.toUpperCase()}</option>`;
            });
            selectCursos.innerHTML = optionsHtml;

            // 2. Descargar de forma reactiva las reglas de la base de datos
            await cargarFusionesDesdeSupabase();

        } catch (err) {
            console.error("Error al poblar catálogo global de fusiones:", err.message);
            selectCursos.innerHTML = '<option value="">Error al sincronizar cursos.</option>';
        }
    }

    /**
     * Descarga las fusiones de Supabase y las mapea al formato de la app
     */
    async function cargarFusionesDesdeSupabase() {
        try {
            const { data, error } = await supabaseClient
                .from('config_fusiones')
                .select('*')
                .eq('id_anio', window.evalAnioActivo.id_anio)
                .order('id_fusion', { ascending: true });

            if (error) throw error;

            // Mapeo seguro al formato existente para mantener intactos los motores de PDF e individual
            window.rulesFusionesCursos = (data || []).map(item => ({
                id: item.id_fusion,
                nombre: item.nombre_fusion,
                cursosIds: item.cursos_ids || [],
                promediar: item.promediar
            }));

            renderizarListadoReglasConfig();
        } catch (err) {
            console.error("Error cargando fusiones desde Supabase:", err.message);
        }
    }

    /**
     * Renderiza el listado de reglas activas e integra los disparadores CRUD
     */
    function renderizarListadoReglasConfig() {
        const contenedor = document.getElementById('lista-reglas-fusion-contenedor');
        if (!contenedor) return;

        if (window.rulesFusionesCursos.length === 0) {
            contenedor.innerHTML = `
                <div style="text-align:center; padding:20px; background:#ffffff; border:1px dashed #cbd5e1; border-radius:8px; color:#94a3b8; font-size:0.85rem; font-weight:600;">
                    No se registran reglas de unificación en el año actual. Todo se procesará por asignaturas independientes.
                </div>`;
            return;
        }

        contenedor.innerHTML = window.rulesFusionesCursos.map(r => `
            <div class="fusion-rule-item" style="background:#ffffff; border:1px solid #cbd5e1; box-shadow:0 1px 3px rgba(0,0,0,0.02); padding: 12px; display: flex; justify-content: space-between; align-items: center; border-radius: 8px; margin-bottom: 8px;">
                <div class="rule-info-left">
                    <h5 style="color:#0f172a; font-weight:700; margin:0; font-size:0.9rem;">${r.nombre}</h5>
                    <p style="color:#64748b; font-weight:600; margin:2px 0 0 0; font-size:0.78rem;">Estrategia: <span style="color:#0284c7;">${r.promediar ? 'Promediar Competencias' : 'Mantener Separadas'}</span> | Cursos en regla: ${r.cursosIds.length}</p>
                </div>
                <div style="display: flex; gap: 6px;">
                    <button type="button" onclick="editarReglaFusion(${r.id})" style="color:#0284c7; background:#e0f2fe; border:none; border-radius:6px; width:34px; height:34px; display:flex; align-items:center; justify-content:center; cursor:pointer;" title="Editar regla">
                        <span class="material-symbols-outlined" style="font-size:18px;">edit</span>
                    </button>
                    <button type="button" onclick="eliminarReglaFusion(${r.id})" style="color:#ef4444; background:#fee2e2; border:none; border-radius:6px; width:34px; height:34px; display:flex; align-items:center; justify-content:center; cursor:pointer;" title="Eliminar regla">
                        <span class="material-symbols-outlined" style="font-size:18px;">delete</span>
                    </button>
                </div>
            </div>
        `).join('');
    }

    /**
     * NUEVO: Extrae los datos de la regla y monta el estado de edición en el formulario
     */
    function editarReglaFusion(idRegla) {
        const regla = window.rulesFusionesCursos.find(r => r.id === idRegla);
        if (!regla) return;

        window.idRuleFusionEditando = idRegla;

        // Cargar campos primarios
        document.getElementById('cfg-fusion-nombre').value = regla.nombre;
        document.getElementById('cfg-fusion-metodo').value = regla.promediar ? 'promediar' : 'separar';

        // Reconstruir la cola temporal cruzando contra el caché global
        window.tmpCursosIdsOrdenados = regla.cursosIds.map(cId => {
            const cursoObj = window.catalogoCursosCache.find(c => c.id_curso == cId);
            return {
                id: cId,
                nombre: cursoObj ? cursoObj.nombre_curso.toUpperCase() : `CURSO ASIGNADO ID: ${cId}`
            };
        });

        renderizerCursosTemporalesOrden();

        // Cambiar estilización del botón de acción principal para indicar actualización
        const btnGuardar = document.querySelector('#entorno-progreso-config button[onclick="guardarReglaFusion()"]');
        if (btnGuardar) {
            btnGuardar.innerHTML = `<span class="material-symbols-outlined" style="font-size:18px;">published_with_changes</span> Actualizar Fusión Curricular`;
            btnGuardar.style.background = '#0284c7';
            btnGuardar.style.borderColor = '#0284c7';
        }
    }

    /**
     * Procesa de forma inteligente inserciones (Insert) o modificaciones (Update) en Supabase
     */
    async function guardarReglaFusion() {
        const nombre = document.getElementById('cfg-fusion-nombre').value.trim();
        const metodo = document.getElementById('cfg-fusion-metodo').value;

        if (!nombre || window.tmpCursosIdsOrdenados.length === 0) {
            return alert("Por favor, estipule un nombre para el área y asocie al menos una asignatura en la cola.");
        }

        const cursosIds = window.tmpCursosIdsOrdenados.map(c => c.id);
        const promediar = (metodo === 'promediar');

        try {
            if (window.idRuleFusionEditando) {
                // OPERACIÓN A: ACTUALIZAR REGISTRO EXISTENTE (UPDATE)
                const { error } = await supabaseClient
                    .from('config_fusiones')
                    .update({
                        nombre_fusion: nombre,
                        cursos_ids: cursosIds,
                        promediar: promediar
                    })
                    .eq('id_fusion', window.idRuleFusionEditando);

                if (error) throw error;
                alert("Estructura de unificación actualizada exitosamente en el servidor.");
            } else {
                // OPERACIÓN B: INSERTAR NUEVO REGISTRO (INSERT)
                const { error } = await supabaseClient
                    .from('config_fusiones')
                    .insert([{
                        nombre_fusion: nombre,
                        cursos_ids: cursosIds,
                        promediar: promediar,
                        id_anio: window.evalAnioActivo.id_anio
                    }]);

                if (error) throw error;
                alert("Estructura de unificación añadida exitosamente al sistema.");
            }

            // Restablecer entorno y refrescar datos desde la BD
            resetearFormularioFusion();
            await cargarFusionesDesdeSupabase();
            await cargarOrdenGlobalDesdeSupabase();

        } catch (err) {
            console.error("Error al guardar la fusión en Supabase:", err.message);
            alert("No se pudo guardar la regla en el servidor: " + err.message);
        }
    }

    /**
     * Elimina de forma definitiva la regla de la base de datos
     */
    async function eliminarReglaFusion(idRegla) {
        if (!confirm("¿Está seguro de que desea eliminar esta regla de unificación? Esto afectará los reportes consolidados.")) return;

        try {
            const { error } = await supabaseClient
                .from('config_fusiones')
                .delete()
                .eq('id_fusion', idRegla);

            if (error) throw error;

            alert("Regla eliminada del servidor.");
            if (window.idRuleFusionEditando === idRegla) resetearFormularioFusion();
            await cargarFusionesDesdeSupabase();
            await cargarOrdenGlobalDesdeSupabase();
        } catch (err) {
            console.error("Error al eliminar fusión de Supabase:", err.message);
            alert("No se pudo eliminar el registro: " + err.message);
        }
    }

    /**
     * Restablece los campos de control del formulario y limpia estados de edición
     */
    function resetearFormularioFusion() {
        window.idRuleFusionEditando = null;
        window.tmpCursosIdsOrdenados = [];
        
        document.getElementById('cfg-fusion-nombre').value = '';
        const selectMetodo = document.getElementById('cfg-fusion-metodo');
        if (selectMetodo) selectMetodo.value = 'promediar';

        renderizerCursosTemporalesOrden();

        const btnGuardar = document.querySelector('#entorno-progreso-config button[onclick="guardarReglaFusion()"]');
        if (btnGuardar) {
            btnGuardar.innerHTML = `<span class="material-symbols-outlined" style="font-size:18px;">add_box</span> Registrar Fusión Curricular`;
            btnGuardar.style.background = '#22c55e';
            btnGuardar.style.borderColor = '#22c55e';
        }
    }

    //==========================================================================================
    /**
     * Añade un elemento a la cola y renderiza sus controles jerárquicos
     */
    function agregarCursoAreglaTemporal() {
        const select = document.getElementById('cfg-fusion-cursos-select');
        const idCurso = Number(select.value);
        const nombreCurso = select.options[select.selectedIndex]?.text;

        if (!idCurso) return alert("Por favor, seleccione un curso válido del desplegable.");

        // Evitar duplicaciones en el mismo bloque
        if (window.tmpCursosIdsOrdenados.some(c => c.id == idCurso)) {
            return alert("Esta asignatura ya forma parte de la regla en construcción.");
        }

        window.tmpCursosIdsOrdenados.push({ id: idCurso, nombre: nombreCurso });
        renderizerCursosTemporalesOrden();
        select.value = ''; // Resetear selector
    }

    /**
     * Renderiza la lista con botones de desplazamiento de prioridad
     */
    function renderizerCursosTemporalesOrden() {
        const contenedor = document.getElementById('cfg-cursos-seleccionados-orden');
        if (!contenedor) return;

        if (window.tmpCursosIdsOrdenados.length === 0) {
            contenedor.innerHTML = '<span style="color:#94a3b8; font-size:0.8rem; font-style:italic; text-align:center; padding:10px 0;">No hay asignaturas encoladas. Use el control superior para definir la secuencia.</span>';
            return;
        }

        contenedor.innerHTML = window.tmpCursosIdsOrdenados.map((c, idx) => `
            <div style="display:flex; justify-content:space-between; align-items:center; background:#ffffff; padding:8px 12px; border:1px solid #cbd5e1; border-radius:6px; font-size:0.82rem; font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,0.01);">
                <span style="color:#0f172a;"><strong style="color:#0284c7;">Prioridad ${idx + 1}:</strong> ${c.nombre}</span>
                <div style="display:flex; gap:3px;">
                    <button type="button" onclick="moverCursoTemporal(${idx}, -1)" style="padding:3px 8px; cursor:pointer; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; font-weight:700;" ${idx === 0 ? 'disabled style="opacity:0.4; cursor:default;"' : ''}>↑</button>
                    <button type="button" onclick="moverCursoTemporal(${idx}, 1)" style="padding:3px 8px; cursor:pointer; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; font-weight:700;" ${idx === window.tmpCursosIdsOrdenados.length - 1 ? 'disabled style="opacity:0.4; cursor:default;"' : ''}>↓</button>
                    <button type="button" onclick="eliminarCursoTemporal(${idx})" style="padding:3px 8px; cursor:pointer; background:#fee2e2; border:1px solid #fca5a5; color:#ef4444; border-radius:4px; font-weight:700; margin-left:4px;">✕</button>
                </div>
            </div>
        `).join('');
    }

    function moverCursoTemporal(index, direccion) {
        const nuevoIndex = index + direccion;
        if (nuevoIndex < 0 || nuevoIndex >= window.tmpCursosIdsOrdenados.length) return;
        
        // Intercambio de posiciones posicionales
        const temp = window.tmpCursosIdsOrdenados[index];
        window.tmpCursosIdsOrdenados[index] = window.tmpCursosIdsOrdenados[nuevoIndex];
        window.tmpCursosIdsOrdenados[nuevoIndex] = temp;
        
        renderizerCursosTemporalesOrden();
    }

    function eliminarCursoTemporal(index) {
        window.tmpCursosIdsOrdenados.splice(index, 1);
        renderizerCursosTemporalesOrden();
    }
 

    function cambiarSubTabProgreso(tabName) {
        document.getElementById('btn-progreso-tab-general').classList.remove('active');
        document.getElementById('btn-progreso-tab-fusionado').classList.remove('active');
        document.getElementById('vista-progreso-general').style.display = 'none';
        document.getElementById('vista-progreso-fusionado').style.display = 'none';

        if (tabName === 'general') {
            document.getElementById('btn-progreso-tab-general').classList.add('active');
            document.getElementById('vista-progreso-general').style.display = 'block';
        } else {
            document.getElementById('btn-progreso-tab-fusionado').classList.add('active');
            document.getElementById('vista-progreso-fusionado').style.display = 'block';
            if (window.alumnoSeleccionadoActual) {
                compilarYRenderizarMatrizFusionada();
            }
        }
    }


    /**
     * Carga los grados del nivel seleccionado en la pestaña Sección
     */
    function cargarGradosProgresoSec() {
        const nivel = document.getElementById('progreso-sec-nivel').value;
        const gradoSelect = document.getElementById('progreso-sec-grado');
        const secSelect = document.getElementById('progreso-sec-seccion');
        
        gradoSelect.innerHTML = '<option value="">Seleccione...</option>';
        secSelect.innerHTML = '<option value="">Seleccione...</option>';
        secSelect.disabled = true;

        if (!nivel) {
            gradoSelect.disabled = true;
            return;
        }

        const grados = nivel === 'Primaria' ? ['1°', '2°', '3°', '4°', '5°', '6°'] : ['1°', '2°', '3°', '4°', '5°'];
        grados.forEach(g => {
            const opt = document.createElement('option');
            opt.value = g; opt.textContent = g;
            gradoSelect.appendChild(opt);
        });
        gradoSelect.disabled = false;
    }

    /**
     * Consulta a Supabase las secciones existentes para poblar el combo
     */
    async function cargarSeccionesProgresoSec() {
        const nivel = document.getElementById('progreso-sec-nivel').value;
        const grado = document.getElementById('progreso-sec-grado').value;
        const secSelect = document.getElementById('progreso-sec-seccion');

        secSelect.innerHTML = '<option value="">Seleccione...</option>';

        if (!nivel || !grado) {
            secSelect.disabled = true;
            return;
        }

        try {
            const { data, error } = await supabaseClient
                .from('secciones')
                .select('id_sec, nombre_sec')
                .eq('nivel', nivel)
                .eq('grado', grado)
                .eq('id_anio', window.evalAnioActivo.id_anio);

            if (error) throw error;

            data?.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.id_sec; opt.textContent = `Sección "${s.nombre_sec}"`;
                secSelect.appendChild(opt);
            });
            secSelect.disabled = false;

        } catch (err) {
            console.error("Error al cargar secciones de progreso:", err.message);
        }
    }


    /**
     * MOTOR CORE OPTIMIZADO: Genera el PDF masivo en formato A4 vertical
     * Ajustes estructurales: Título arriba de todo, insignia a la izquierda con datos de la IE al lado, 
     * cuadro de estudiante sin línea divisoria horizontal y sello de Dirección por encima de la línea inferior.
     */

    /**
     * Determina la Situación Final del estudiante al cierre del año (IV Bimestre)
     * según RVM N.° 094-2020-MINEDU y RVM N.° 048-2024-MINEDU (EBR).
     * @param {Array} areasIVBimestre - [{ nombreArea, competencias: [{ descripcion, nota }] }]
     * @param {string} nivel - 'Inicial', 'Primaria' o 'Secundaria'
     * @param {string} grado - Ej: '1°', '2°', '3°', '4°', '5°', '6°'
     */
    function calcularSituacionFinalMinedu(areasIVBimestre, nivel, grado) {
        const nivelNorm = String(nivel || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toUpperCase();

        const matchGrado = String(grado || '').match(/\d+/);
        const gradoNum = matchGrado ? parseInt(matchGrado[0], 10) : 0;

        // 1. Educación Inicial y 1.° Grado de Primaria: Promoción automática
        if (nivelNorm === 'INICIAL' || (nivelNorm === 'PRIMARIA' && gradoNum === 1)) {
            return {
                estado: 'PROMOVIDO DE GRADO',
                tipo: 'PROMOVIDO',
                mensaje: '¡Felicitaciones!',
                areasRecuperar: []
            };
        }

        // 2. Excluir Competencias Transversales (y Tutoría sin notas curriculares)
        const escalasValidas = new Set(['AD', 'A', 'B', 'C']);
        const areasEvaluadas = [];

        (areasIVBimestre || []).forEach(area => {
            const nombreArea = String(area.nombreArea || '').trim();
            if (/transversal|tutor[ií]a/i.test(nombreArea)) return;

            const notasComp = (area.competencias || [])
                .filter(c => !/transversal|se desenvuelve en entornos virtuales|gestiona su aprendizaje de manera aut[oó]noma/i.test(String(c.descripcion || '')))
                .map(c => String(c.nota || '').trim().toUpperCase())
                .filter(nota => escalasValidas.has(nota));

            if (notasComp.length === 0) return;

            const total = notasComp.length;
            const cantADoA = notasComp.filter(n => n === 'AD' || n === 'A').length;
            const cantMinB = notasComp.filter(n => n === 'AD' || n === 'A' || n === 'B').length;
            const cantC = notasComp.filter(n => n === 'C').length;

            // Regla de redondeo MINEDU para competencias impares
            const mitadOMas = Math.ceil(total / 2);          // Ej: 3 -> 2, 5 -> 3
            const masDeLaMitad = Math.floor(total / 2) + 1;  // Ej: 3 -> 2, 4 -> 3, 5 -> 3

            areasEvaluadas.push({
                nombreArea,
                total,
                cantADoA,
                cantMinB,
                cantC,
                cumpleMitadADoA: cantADoA >= mitadOMas,
                cumpleMitadMinB: cantMinB >= mitadOMas,
                cEnMasDeLaMitad: cantC >= masDeLaMitad,
                cEnMitadOMas: cantC >= mitadOMas
            });
        });

        // Respaldo si aún no hay calificativos registrados en el IV Bimestre
        if (areasEvaluadas.length === 0) {
            return {
                estado: 'PENDIENTE DE EVALUACIÓN',
                tipo: 'PENDIENTE',
                mensaje: 'Sin calificativos registrados en el IV Bimestre.',
                areasRecuperar: []
            };
        }

        // 3. Evaluación por Nivel y Grado (Cierre de diciembre)
        if (nivelNorm === 'PRIMARIA') {
            // Causal de permanencia en Primaria (2.° a 6.°): 'C' en más de la mitad en 4 o más áreas
            const areasPermanencia = areasEvaluadas.filter(a => a.cEnMasDeLaMitad).length;

            // Grados intermedios de ciclo: 3.° y 5.° grado
            if (gradoNum === 3 || gradoNum === 5) {
                const cumplePromocion = areasEvaluadas.every(a => a.cumpleMitadMinB);
                if (cumplePromocion) {
                    return {
                        estado: 'PROMOVIDO DE GRADO',
                        tipo: 'PROMOVIDO',
                        mensaje: '¡Felicitaciones!',
                        areasRecuperar: []
                    };
                }
                if (areasPermanencia >= 4) {
                    return {
                        estado: 'PERMANECE EN EL GRADO',
                        tipo: 'PERMANECE',
                        mensaje: '',
                        areasRecuperar: []
                    };
                }
                const areasRecuperar = areasEvaluadas
                    .filter(a => a.cantC > 0)
                    .map(a => a.nombreArea);

                return {
                    estado: 'REQUIERE RECUPERACIÓN',
                    tipo: 'RECUPERACION',
                    mensaje: '',
                    areasRecuperar
                };
            }

            // Grados de fin de ciclo: 2.°, 4.° y 6.° grado
            if (gradoNum === 2 || gradoNum === 4 || gradoNum === 6) {
                const areasConADoA = areasEvaluadas.filter(a => a.cumpleMitadADoA).length;
                const sinNingunaC = areasEvaluadas.every(a => a.cantC === 0);

                if (areasConADoA >= 4 && sinNingunaC) {
                    return {
                        estado: 'PROMOVIDO DE GRADO',
                        tipo: 'PROMOVIDO',
                        mensaje: '¡Felicitaciones!',
                        areasRecuperar: []
                    };
                }
                if (areasPermanencia >= 4) {
                    return {
                        estado: 'PERMANECE EN EL GRADO',
                        tipo: 'PERMANECE',
                        mensaje: '',
                        areasRecuperar: []
                    };
                }

                // Áreas a recuperar: las que tienen 'C' y, si no alcanza las 4 áreas con AD/A, las que impidieron llegar al mínimo
                const areasRecuperar = areasEvaluadas
                    .filter(a => a.cantC > 0 || (areasConADoA < 4 && !a.cumpleMitadADoA))
                    .map(a => a.nombreArea);

                return {
                    estado: 'REQUIERE RECUPERACIÓN',
                    tipo: 'RECUPERACION',
                    mensaje: '',
                    areasRecuperar
                };
            }
        }

        if (nivelNorm === 'SECUNDARIA') {
            // Grados intermedios de ciclo VI y VII: 1.°, 3.° y 4.° grado
            if (gradoNum === 1 || gradoNum === 3 || gradoNum === 4) {
                const cumplePromocion = areasEvaluadas.every(a => a.cumpleMitadMinB);
                const areasPermanencia = areasEvaluadas.filter(a => a.cEnMasDeLaMitad).length;

                if (cumplePromocion) {
                    return {
                        estado: 'PROMOVIDO DE GRADO',
                        tipo: 'PROMOVIDO',
                        mensaje: '¡Felicitaciones!',
                        areasRecuperar: []
                    };
                }
                if (areasPermanencia >= 4) {
                    return {
                        estado: 'PERMANECE EN EL GRADO',
                        tipo: 'PERMANECE',
                        mensaje: '',
                        areasRecuperar: []
                    };
                }
                const areasRecuperar = areasEvaluadas
                    .filter(a => a.cantC > 0)
                    .map(a => a.nombreArea);

                return {
                    estado: 'REQUIERE RECUPERACIÓN',
                    tipo: 'RECUPERACION',
                    mensaje: '',
                    areasRecuperar
                };
            }

            // Grados de fin de ciclo VI y VII: 2.° y 5.° grado (RVM N.° 048-2024-MINEDU)
            if (gradoNum === 2 || gradoNum === 5) {
                const areasConADoA = areasEvaluadas.filter(a => a.cumpleMitadADoA).length;
                const sinNingunaC = areasEvaluadas.every(a => a.cantC === 0);
                // En 2.° y 5.° de Secundaria (diciembre): 'C' en la mitad o más de las competencias en 4 o más áreas
                const areasPermanencia = areasEvaluadas.filter(a => a.cEnMitadOMas).length;

                if (areasConADoA >= 3 && sinNingunaC) {
                    return {
                        estado: 'PROMOVIDO DE GRADO',
                        tipo: 'PROMOVIDO',
                        mensaje: '¡Felicitaciones!',
                        areasRecuperar: []
                    };
                }
                if (areasPermanencia >= 4) {
                    return {
                        estado: 'PERMANECE EN EL GRADO',
                        tipo: 'PERMANECE',
                        mensaje: '',
                        areasRecuperar: []
                    };
                }

                // Áreas a recuperar: las que tienen 'C' y, si no alcanza las 3 áreas con AD/A, las que impidieron llegar al mínimo
                const areasRecuperar = areasEvaluadas
                    .filter(a => a.cantC > 0 || (areasConADoA < 3 && !a.cumpleMitadADoA))
                    .map(a => a.nombreArea);

                return {
                    estado: 'REQUIERE RECUPERACIÓN',
                    tipo: 'RECUPERACION',
                    mensaje: '',
                    areasRecuperar
                };
            }
        }

        return {
            estado: 'PENDIENTE DE EVALUACIÓN',
            tipo: 'PENDIENTE',
            mensaje: 'Grado o nivel no parametrizado.',
            areasRecuperar: []
        };
    }

    async function generarInformeProgresoSeccionPDF() {
        const idSec = document.getElementById('progreso-sec-seccion').value;
        const nivel = document.getElementById('progreso-sec-nivel').value;
        const grado = document.getElementById('progreso-sec-grado').value;

        if (!idSec || !nivel || !grado) {
            return alert("Por favor, establezca todos los filtros obligatorios de la sección antes de compilar.");
        }

        window.alert("Iniciando compilación masiva del aula. El proceso puede tomar unos segundos debido al cruce analítico de calificaciones. Presione aceptar para comenzar.");

        try {
            const anioLectivo = window.evalAnioActivo?.nombre_anio || '2026';
            const codigoModular = (nivel === 'Primaria') ? '1662360' : '1518554';

            // 1. Descarga inicial de metadatos del aula y reglas de fusión en paralelo
            const [resMatriculas, resAsignaciones, resPeriodos, resEscalas, resOrdenPDF, resFusiones] = await Promise.all([
                supabaseClient.from('matriculas').select('id_est, estudiantes(id_est, apellido_paterno, apellido_materno, nombres, dni)').eq('id_sec', idSec).eq('estado', 'ACTIVO'),
                supabaseClient.from('cursos_asignados').select('id_asignacion, id_curso, cursos!fk_cursos(nombre_curso)').eq('id_sec', idSec).eq('id_anio', window.evalAnioActivo.id_anio),
                supabaseClient.from('periodos_evaluacion').select('id_periodo, nombre_periodo').eq('id_anio', window.evalAnioActivo.id_anio).order('fecha_inicio', { ascending: true }),
                window.evalEscalasCalificacion ? Promise.resolve({ data: window.evalEscalasCalificacion }) : supabaseClient.from('escalas_calificacion').select('*'),
                supabaseClient.from('config_orden_pdf').select('orden_elementos, elementos_ocultos').eq('id_anio', window.evalAnioActivo.id_anio).maybeSingle(),
                supabaseClient.from('config_fusiones').select('*').eq('id_anio', window.evalAnioActivo.id_anio).order('id_fusion', { ascending: true })
            ]);

            if (resMatriculas.error) throw resMatriculas.error;
            if (resAsignaciones.error) throw resAsignaciones.error;
            if (resPeriodos.error) throw resPeriodos.error;
            if (resEscalas.error) throw resEscalas.error;
            if (resOrdenPDF.error) throw resOrdenPDF.error;
            if (resFusiones.error) throw resFusiones.error;

            // Sincronizar reglas de fusión del año lectivo activo
            window.rulesFusionesCursos = (resFusiones.data || []).map(item => ({
                id: item.id_fusion,
                nombre: item.nombre_fusion,
                cursosIds: item.cursos_ids || [],
                promediar: item.promediar
            }));

            const alumnos = (resMatriculas.data || []).map(m => ({
                id_est: m.id_est || m.estudiantes?.id_est,
                dni: m.estudiantes?.dni || '────────',
                nombre_completo: `${m.estudiantes?.apellido_paterno || ''} ${m.estudiantes?.apellido_materno || ''}, ${m.estudiantes?.nombres || ''}`.toUpperCase().trim()
            })).sort((a, b) => a.nombre_completo.localeCompare(b.nombre_completo));

            if (alumnos.length === 0) return alert("El aula seleccionada no registra estudiantes con matrícula ACTIVA.");

            const asignaciones = resAsignaciones.data || [];
            const periodos = resPeriodos.data || [];
            window.evalEscalasCalificacion = resEscalas.data || [];
            const dbOrdenPDF = resOrdenPDF.data ? (resOrdenPDF.data.orden_elementos || []) : [];
            const dbOcultosPDF = resOrdenPDF.data ? (resOrdenPDF.data.elementos_ocultos || []) : [];

            // Identificar el IV Bimestre (cierre del periodo lectivo)
            let periodoIV = periodos.find(p => /(\biv\b|\b4\b|cuarto)/i.test(String(p.nombre_periodo || '')));
            if (!periodoIV && periodos.length > 0) {
                periodoIV = periodos[periodos.length - 1];
            }
            const idPeriodoIV = periodoIV ? periodoIV.id_periodo : null;

            const idsAsignaciones = asignaciones.map(a => a.id_asignacion);
            const idsEstudiantes = alumnos.map(a => a.id_est);

            // 2. DESCARGA PAGINADA EN BLOQUES: Garantiza traer más de 1,000 filas sin omisiones
            let calificacionesTodas = [];
            if (idsAsignaciones.length > 0 && idsEstudiantes.length > 0) {
                let desde = 0;
                const paso = 1000;
                let continuar = true;

                while (continuar) {
                    const { data: chunkNotas, error: errNotas } = await supabaseClient
                        .from('calificaciones')
                        .select('id_est, id_asignacion, id_periodo, id_competencia, id_escala')
                        .in('id_asignacion', idsAsignaciones)
                        .in('id_est', idsEstudiantes)
                        .range(desde, desde + paso - 1);

                    if (errNotas) throw errNotas;

                    if (chunkNotas && chunkNotas.length > 0) {
                        calificacionesTodas = calificacionesTodas.concat(chunkNotas);
                        desde += paso;
                        if (chunkNotas.length < paso) continuar = false;
                    } else {
                        continuar = false;
                    }
                }
            }

            // 3. Descarga de competencias para las asignaciones del aula
            const { data: competencias, error: errC } = await supabaseClient
                .from('competencias')
                .select('id_competencia, id_curso, descripcion_competencia')
                .in('id_curso', asignaciones.map(a => a.id_curso))
                .order('id_competencia', { ascending: true });

            if (errC) throw errC;

            let printWindow = window.open('', '_blank');
            let htmlPrint = `
                <html>
                <head>
                    <title>Informes Consolidados - Sección ${grado}</title>
                    <style>
                        @import url('https://fonts.googleapis.com/css2?family=Anek+Latin:wght@400;500;600;700&display=swap');
                        body { font-family: 'Anek Latin', sans-serif; margin: 0; padding: 0; background: #ffffff; color: #1e293b; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                        .report-page { width: 210mm; min-height: 296mm; padding: 5mm 10mm; margin: 0 auto; box-sizing: border-box; background: #ffffff; border-bottom: 2px dashed #cbd5e1; position: relative; }
                        @media print { .report-page { border-bottom: none; page-break-after: always; break-after: page; } }
                        
                        .ie-header-row { display: flex; gap: 15px; align-items: center; margin-bottom: 12px; width: 100%; }
                        .institution-title h2 { margin: 0; font-size: 1.1rem; color: #29438F; font-weight: 700; text-transform: uppercase; }
                        .institution-title p { margin: 1px 0 0 0; font-size: 0.75rem; color: #64748b; font-weight: 600; }
                        .doc-title { text-align: center; font-size: 0.95rem; font-weight: 700; color: #ffffff; background: #29438F; padding: 6px; border-radius: 6px; margin-bottom: 12px; text-transform: uppercase; letter-spacing: 0.5px; }
                        
                        .student-meta-grid { display: grid; grid-template-columns: 2fr 1fr; gap: 6px 15px; background: #f8fafc; padding: 8px 12px; border-radius: 10px; border: 1px solid #e2e8f0; margin-bottom: 14px; box-sizing: border-box; }
                        .meta-label { color: #64748b; font-weight: 600; text-transform: uppercase; font-size: 0.68rem; letter-spacing: 0.5px; }
                        .meta-value { color: #29438F; font-weight: 700; margin-top: 1px; }
                        
                        .header-insignia { width: 70px; height: 70px; object-fit: contain; mix-blend-mode: multiply; }
                        
                        table.table-pdf { width: 100%; border-collapse: separate; border-spacing: 0; margin-bottom: 6px; font-size: 0.78rem; border: 1px solid #29438F; border-radius: 10px; overflow: hidden; }
                        table.table-pdf th { background: #29438F; color: #ffffff; padding: 6px 4px; font-weight: 700; text-align: center; border: none; font-size: 0.75rem; text-transform: uppercase; border-bottom: 1px solid #29438F; }
                        table.table-pdf td { padding: 2px 6px; border-bottom: 1px solid #e2e8f0; border-right: 1px solid #e2e8f0; color: #334155; line-height: 1.25; vertical-align: middle; }
                        table.table-pdf td:last-child { border-right: none; }
                        
                        .badge-pdf-nota { display: inline-block; font-weight: 800; font-size: 0.85rem; color: #0f172a; text-align: center; }
                        
                        .legend-container { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 6px 12px; margin-bottom: 8px; font-size: 0.7rem; color: #475569; font-weight: 600; display: flex; gap: 15px; align-items: center; }
                        .legend-title { color: #29438F; font-weight: 700; text-transform: uppercase; font-size: 0.68rem; }

                        .situacion-final-box { margin-right: 185px; border-radius: 8px; padding: 8px 12px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 0.75rem; line-height: 1.35; }
                        .situacion-final-box.sf-promovido { background: #f0fdf4; border-color: #86efac; }
                        .situacion-final-box.sf-recuperacion { background: #fffbeb; border-color: #fcd34d; }
                        .situacion-final-box.sf-permanece { background: #fef2f2; border-color: #fca5a5; }
                        .sf-header { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
                        .sf-label { font-weight: 700; text-transform: uppercase; color: #334155; font-size: 0.72rem; }
                        .sf-estado { font-weight: 800; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.3px; }
                        .sf-promovido .sf-estado { color: #15803d; }
                        .sf-recuperacion .sf-estado { color: #b45309; }
                        .sf-permanece .sf-estado { color: #b91c1c; }
                        .sf-detalle { margin-top: 3px; font-size: 0.73rem; color: #1e293b; font-weight: 600; }
                        .sf-promovido .sf-detalle { color: #166534; font-weight: 700; }
                        
                        .seal-floating-wrapper { position: absolute; bottom: 14mm; right: 10mm; display: flex; flex-direction: column; align-items: center; text-align: center; width: 170px; }
                        .seal-img { width: 145px; height: auto; margin-bottom: -2px; mix-blend-mode: multiply; }
                        .seal-label { font-size: 0.68rem; color: #475569; font-weight: 700; border-top: 1px solid #cbd5e1; width: 100%; padding-top: 2px; text-transform: uppercase; letter-spacing: 0.3px; }
                        
                        .footer-pdf-bar { position: absolute; bottom: 6mm; left: 10mm; right: 10mm; border-top: 1px solid #e2e8f0; padding-top: 6px; display: flex; justify-content: space-between; font-size: 0.7rem; color: #94a3b8; font-weight: 600; }
                    </style>
                </head>
                <body>
            `;

            let cursosEnFusiones = [];
            window.rulesFusionesCursos.forEach(r => { cursosEnFusiones = cursosEnFusiones.concat(r.cursosIds); });

            // 4. CICLO DE COMPILACIÓN: Generar un folio A4 independiente por estudiante
            alumnos.forEach(alumno => {
                const notasAlumno = calificacionesTodas.filter(n => n.id_est == alumno.id_est);
                const areasIVBimestre = [];

                htmlPrint += `
                    <div class="report-page">
                        <div class="doc-title">
                            Informe de Progreso del Aprendizaje del Estudiante ${anioLectivo}
                        </div>

                        <div class="ie-header-row">
                            <img src="https://i.postimg.cc/Z5zvmYcM/logo-Newton-ticket-PDF.jpg" class="header-insignia" alt="Insignia Corp">
                            <div style="flex: 1; display: flex; justify-content: space-between; align-items: center;">
                                <div class="institution-title">
                                    <h2>I.E.P. Ciencias Aplicadas Sir Isaac Newton</h2>
                                    <p>Mollendo • Islay • Arequipa</p>
                                </div>
                                <div style="text-align: right; font-size: 0.75rem; color: #475569; font-weight: 700; line-height: 1.3;">
                                    Código Modular: ${codigoModular}<br>Año Lectivo: ${anioLectivo}
                                </div>
                            </div>
                        </div>

                        <div class="student-meta-grid">
                            <div>
                                <div class="meta-label">Estudiante</div>
                                <div class="meta-value" style="font-size: 0.95rem;">${alumno.nombre_completo}</div>
                            </div>
                            <div>
                                <div class="meta-label">DNI / Código</div>
                                <div class="meta-value">${alumno.dni}</div>
                            </div>
                            <div>
                                <div class="meta-label">Grado y Sección</div>
                                <div class="meta-value">${grado} "${document.getElementById('progreso-sec-seccion').options[document.getElementById('progreso-sec-seccion').selectedIndex].text.replace('Sección ', '').replace(/"/g, '')}"</div>
                            </div>
                            <div>
                                <div class="meta-label">Nivel Educativo</div>
                                <div class="meta-value">${nivel}</div>
                            </div>
                        </div>

                        <table class="table-pdf">
                            <thead>
                                <tr>
                                    <th style="width: 130px; background: #29438F; text-align: center;">ÁREA</th>
                                    <th style="background: #29438F; text-align: center;">Competencias Oficiales del CNEB</th>`;
                
                periodos.forEach(p => {
                    htmlPrint += `<th style="text-align:center; width: 30px; background: #29438F;">${p.nombre_periodo.replace('Bimestre', 'Bim')}</th>`;
                });

                htmlPrint += `
                                </tr>
                            </thead>
                            <tbody>`;

                let fusionesDisponibles = [];
                window.rulesFusionesCursos.forEach(regla => {
                    const tieneAsig = asignaciones.some(a => regla.cursosIds.includes(Number(a.id_curso)));
                    if (tieneAsig) fusionesDisponibles.push({ tipo: 'FUSION', id: regla.id, raw: regla });
                });

                let cursosLibresDisponibles = [];
                asignaciones.forEach(asig => {
                    if (!cursosEnFusiones.includes(Number(asig.id_curso))) {
                        cursosLibresDisponibles.push({ tipo: 'CURSO', id: asig.id_curso, raw: asig });
                    }
                });

                let itemsPlanificadosReporte = [];
                dbOrdenPDF.forEach(key => {
                    const [tipo, idStr] = key.split(':');
                    if (tipo === 'FUSION') {
                        const idx = fusionesDisponibles.findIndex(f => f.id == idStr);
                        if (idx !== -1) { itemsPlanificadosReporte.push(fusionesDisponibles[idx]); fusionesDisponibles.splice(idx, 1); }
                    } else if (tipo === 'CURSO') {
                        const idx = cursosLibresDisponibles.findIndex(c => c.id == idStr);
                        if (idx !== -1) { itemsPlanificadosReporte.push(cursosLibresDisponibles[idx]); cursosLibresDisponibles.splice(idx, 1); }
                    }
                });
                
                let ordenFinalReporte = itemsPlanificadosReporte.concat(fusionesDisponibles).concat(cursosLibresDisponibles);

                ordenFinalReporte.forEach(item => {
                    const llaveVisibilidad = `${item.tipo}:${item.id}`;
                    if (dbOcultosPDF.includes(llaveVisibilidad)) return;

                    if (item.tipo === 'FUSION') {
                        const regla = item.raw;
                        let asignacionesArea = [];
                        regla.cursosIds.forEach(cId => {
                            const found = asignaciones.find(a => Number(a.id_curso) == cId);
                            if (found) asignacionesArea.push(found);
                        });
                        if (asignacionesArea.length === 0) return;

                        let competenciasArea = [];
                        asignacionesArea.forEach(asig => {
                            const comps = competencias.filter(c => c.id_curso == asig.id_curso);
                            competenciasArea.push({ id_asignacion: asig.id_asignacion, id_curso: asig.id_curso, listaComps: comps });
                        });

                        const registroAreaIV = { nombreArea: regla.nombre, competencias: [] };

                        if (regla.promediar) {
                            const maxCompetencias = Math.max(...competenciasArea.map(c => c.listaComps.length), 0);
                            const idPrimerCurso = regla.cursosIds[0];
                            const compsPrimerCurso = competencias.filter(c => c.id_curso == idPrimerCurso);

                            for (let i = 0; i < maxCompetencias; i++) {
                                const isLastRow = (i === maxCompetencias - 1);
                                const thickBorderStyle = isLastRow ? 'border-bottom: 2px solid #94a3b8 !important;' : '';

                                htmlPrint += `<tr>`;
                                if (i === 0) htmlPrint += `<td rowspan="${maxCompetencias}" style="font-weight: 700; background:#f8fafc; vertical-align:middle; border-right:2px solid #cbd5e1; border-bottom: 2px solid #94a3b8 !important;"><strong>${regla.nombre}</strong></td>`;
                                
                                let descripcionMostrar = "";
                                if (compsPrimerCurso[i]) {
                                    descripcionMostrar = compsPrimerCurso[i].descripcion_competencia;
                                } else {
                                    for (let cArea of competenciasArea) {
                                        if (cArea.listaComps[i]) { descripcionMostrar = cArea.listaComps[i].descripcion_competencia; break; }
                                    }
                                    if (!descripcionMostrar) descripcionMostrar = `Competencia de Área N° ${i + 1}`;
                                }
                                htmlPrint += `<td style="color:#000000; ${thickBorderStyle}">${descripcionMostrar}</td>`;

                                periodos.forEach(p => {
                                    let sumaDecimales = 0, contador = 0;
                                    competenciasArea.forEach(cArea => {
                                        const compEspecifica = cArea.listaComps[i];
                                        if (compEspecifica) {
                                            const nota = shortcutBuscarNota(notasAlumno, cArea.id_asignacion, p.id_periodo, compEspecifica.id_competencia);
                                            if (nota) {
                                                const escalaObj = window.evalEscalasCalificacion.find(e => e.id_escala == nota);
                                                if (escalaObj) { sumaDecimales += Number(escalaObj.valor_decimal); contador++; }
                                            }
                                        }
                                    });
                                    htmlPrint += `<td style="text-align:center; ${thickBorderStyle}">`;
                                    if (contador > 0) {
                                        const lit = calcularEscalaPorPromedioDecimal(sumaDecimales / contador);
                                        htmlPrint += `<span class="badge-pdf-nota">${lit}</span>`;
                                        if (idPeriodoIV && String(p.id_periodo) === String(idPeriodoIV)) {
                                            registroAreaIV.competencias.push({ descripcion: descripcionMostrar, nota: lit });
                                        }
                                    } else { htmlPrint += '─'; }
                                    htmlPrint += `</td>`;
                                });
                                htmlPrint += `</tr>`;
                            }
                        } else {
                            const totalComps = competenciasArea.reduce((acc, curr) => acc + curr.listaComps.length, 0);
                            let contadorGlobal = 0;
                            competenciasArea.forEach(cArea => {
                                cArea.listaComps.forEach(comp => {
                                    const isLastRow = (contadorGlobal === totalComps - 1);
                                    const thickBorderStyle = isLastRow ? 'border-bottom: 2px solid #94a3b8 !important;' : '';

                                    htmlPrint += `<tr>`;
                                    if (contadorGlobal === 0) htmlPrint += `<td rowspan="${totalComps}" style="font-weight: 700; background:#f8fafc; vertical-align:middle; border-right:2px solid #cbd5e1; border-bottom: 2px solid #94a3b8 !important;"><strong>${regla.nombre}</strong></td>`;
                                    htmlPrint += `<td style="color:#000000; ${thickBorderStyle}">${comp.descripcion_competencia}</td>`;
                                    periodos.forEach(p => {
                                        const nota = shortcutBuscarNota(notasAlumno, cArea.id_asignacion, p.id_periodo, comp.id_competencia);
                                        htmlPrint += `<td style="text-align:center; ${thickBorderStyle}">${nota ? `<span class="badge-pdf-nota">${nota}</span>` : '─'}</td>`;
                                        if (nota && idPeriodoIV && String(p.id_periodo) === String(idPeriodoIV)) {
                                            registroAreaIV.competencias.push({ descripcion: comp.descripcion_competencia, nota });
                                        }
                                    });
                                    contadorGlobal++; htmlPrint += `</tr>`;
                                });
                            });
                        }

                        areasIVBimestre.push(registroAreaIV);

                    } else if (item.tipo === 'CURSO') {
                        const asig = item.raw;
                        const nombreCurso = asig.cursos?.nombre_curso || 'Curso';
                        const compsDelCurso = competencias.filter(c => c.id_curso == asig.id_curso);
                        const registroAreaIV = { nombreArea: nombreCurso, competencias: [] };

                        compsDelCurso.forEach((comp, idx) => {
                            const isLastRow = (idx === compsDelCurso.length - 1);
                            const thickBorderStyle = isLastRow ? 'border-bottom: 2px solid #94a3b8 !important;' : '';

                            htmlPrint += `<tr>`;
                            if (idx === 0) htmlPrint += `<td rowspan="${compsDelCurso.length}" style="font-weight: 700; color:#334155; background:#fafafa; vertical-align:middle; border-bottom: 2px solid #94a3b8 !important;"><strong>${nombreCurso}</strong></td>`;
                            htmlPrint += `<td style="color:#000000; ${thickBorderStyle}">${comp.descripcion_competencia}</td>`;
                            periodos.forEach(p => {
                                const nota = shortcutBuscarNota(notasAlumno, asig.id_asignacion, p.id_periodo, comp.id_competencia);
                                htmlPrint += `<td style="text-align:center; ${thickBorderStyle}">${nota ? `<span class="badge-pdf-nota">${nota}</span>` : '─'}</td>`;
                                if (nota && idPeriodoIV && String(p.id_periodo) === String(idPeriodoIV)) {
                                    registroAreaIV.competencias.push({ descripcion: comp.descripcion_competencia, nota });
                                }
                            });
                            htmlPrint += `</tr>`;
                        });

                        areasIVBimestre.push(registroAreaIV);
                    }
                });

                // Calcular Situación Final según normativa MINEDU (IV Bimestre)
                const sitFinal = calcularSituacionFinalMinedu(areasIVBimestre, nivel, grado);
                let claseSf = '';
                let detalleSfHtml = '';

                if (sitFinal.tipo === 'PROMOVIDO') {
                    claseSf = 'sf-promovido';
                    detalleSfHtml = `<div class="sf-detalle">${sitFinal.mensaje}</div>`;
                } else if (sitFinal.tipo === 'RECUPERACION') {
                    claseSf = 'sf-recuperacion';
                    const listaAreas = sitFinal.areasRecuperar.length > 0
                        ? sitFinal.areasRecuperar.join(', ')
                        : 'Por definir';
                    detalleSfHtml = `<div class="sf-detalle"><strong>Áreas a recuperar:</strong> ${listaAreas}</div>`;
                } else if (sitFinal.tipo === 'PERMANECE') {
                    claseSf = 'sf-permanece';
                } else if (sitFinal.mensaje) {
                    detalleSfHtml = `<div class="sf-detalle">${sitFinal.mensaje}</div>`;
                }

                htmlPrint += `
                            </tbody>
                        </table>

                        <div class="legend-container">
                            <span class="legend-title">Escala de Calificación:</span>
                            <span><strong>AD</strong>: Logro Destacado</span>
                            <span><strong>A</strong>: Logro Esperado</span>
                            <span><strong>B</strong>: En Proceso</span>
                            <span><strong>C</strong>: En Inicio</span>
                        </div>

                        <div class="situacion-final-box ${claseSf}">
                            <div class="sf-header">
                                <span class="sf-label">Situación Final:</span>
                                <span class="sf-estado">${sitFinal.estado}</span>
                            </div>
                            ${detalleSfHtml}
                        </div>

                        <div class="seal-floating-wrapper">
                            <img src="https://i.postimg.cc/nz5Tbf91/firma-y-sello-direccion.jpg" class="seal-img" alt="Sello Dirección">
                        </div>

                        <div class="footer-pdf-bar">
                            <span>Newton Académico • Sistema Integrado de Gestión Escolar</span>
                        </div>
                    </div>
                `;
            });

            htmlPrint += `</body></html>`;
            printWindow.document.write(htmlPrint);
            printWindow.document.close();

            printWindow.setTimeout(() => { printWindow.print(); }, 600);

        } catch (err) {
            console.error("Fallo general emitiendo PDF masivo:", err);
            alert("Ocurrió un error transaccional al procesar los documentos: " + err.message);
        }
    }

    function shortcutBuscarNota(coleccionNotas, idAsignacion, idPeriodo, idCompetencia) {
        if (!Array.isArray(coleccionNotas)) return null;
        const r = coleccionNotas.find(n => n.id_asignacion == idAsignacion && n.id_periodo == idPeriodo && n.id_competencia == idCompetencia);
        return r ? r.id_escala : null;
    }


    //==============================================================================
    //variables globales y funciones de sincronización
    // para controlar la mezcla ordenada en la memoria activa del navegador
    window.ordenGlobalElementosPDF = []; // Cache dinámico de mezcla ordenada

    /**
     * Modificación en el inicializador del Tab para orquestar la carga del orden global
     */
    async function inicializarTabConfigFusiones() {
        const selectCursos = document.getElementById('cfg-fusion-cursos-select');
        if (!selectCursos) return;

        selectCursos.innerHTML = '<option value="">Sincronizando catálogo completo de cursos...</option>';
        resetearFormularioFusion();

        try {
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errA } = await supabaseClient.from('anio_academico').select('*').eq('estado', 'ACTIVO').single();
                if (errA) throw errA;
                window.evalAnioActivo = anioReg;
            }

            const { data: catalogoCursos, error: errC } = await supabaseClient
                .from('cursos')
                .select('id_curso, nombre_curso')
                .order('nombre_curso', { ascending: true });

            if (errC) throw errC;
            window.catalogoCursosCache = catalogoCursos || [];

            let optionsHtml = '<option value="">Elija un curso de la lista...</option>';
            window.catalogoCursosCache.forEach(c => {
                optionsHtml += `<option value="${c.id_curso}">${c.nombre_curso.toUpperCase()}</option>`;
            });
            selectCursos.innerHTML = optionsHtml;

            // Cargar fusiones y posteriormente enlazar el orden unificado
            await cargarFusionesDesdeSupabase();
            await cargarOrdenGlobalDesdeSupabase();

        } catch (err) {
            console.error("Error al poblar catálogo global de fusiones:", err.message);
            selectCursos.innerHTML = '<option value="">Error al sincronizar cursos.</option>';
        }
    }

    /**
     * CORREGIDO: Trae el orden y la visibilidad desde Supabase y procesa el estado 'oculto'
     */
    async function cargarOrdenGlobalDesdeSupabase() {
        try {
            const { data: dbOrden, error } = await supabaseClient
                .from('config_orden_pdf')
                .select('orden_elementos, elementos_ocultos')
                .eq('id_anio', window.evalAnioActivo.id_anio)
                .maybeSingle();

            if (error) throw error;
            let listaGuardada = dbOrden ? (dbOrden.orden_elementos || []) : [];
            let listaOcultos = dbOrden ? (dbOrden.elementos_ocultos || []) : [];

            let cursosEnFusiones = [];
            window.rulesFusionesCursos.forEach(r => { cursosEnFusiones = cursosEnFusiones.concat(r.cursosIds); });

            let elementosDisponibles = [];

            // 1. Inyectar fusiones evaluando si están ocultas
            window.rulesFusionesCursos.forEach(r => {
                const key = `FUSION:${r.id}`;
                elementosDisponibles.push({ 
                    tipo: 'FUSION', 
                    id: r.id, 
                    nombre: r.nombre.toUpperCase(),
                    oculto: listaOcultos.includes(key)
                });
            });

            // 2. Inyectar cursos libres evaluando si están ocultos
            window.catalogoCursosCache.forEach(c => {
                if (!cursosEnFusiones.includes(Number(c.id_curso))) {
                    const key = `CURSO:${c.id_curso}`;
                    elementosDisponibles.push({ 
                        tipo: 'CURSO', 
                        id: c.id_curso, 
                        nombre: c.nombre_curso.toUpperCase(),
                        oculto: listaOcultos.includes(key)
                    });
                }
            });

            // 3. Reordenar el lote basándose en la secuencia oficial
            let elementosOrdenados = [];
            listaGuardada.forEach(key => {
                const [tipo, idStr] = key.split(':');
                const index = elementosDisponibles.findIndex(e => e.tipo === tipo && e.id == idStr);
                if (index !== -1) {
                    elementosOrdenados.push(elementosDisponibles[index]);
                    elementosDisponibles.splice(index, 1);
                }
            });

            window.ordenGlobalElementosPDF = elementosOrdenados.concat(elementosDisponibles);
            renderizarPanelOrdenGlobal();

        } catch (err) {
            console.error("Error estructurando el orden analítico del PDF:", err.message);
        }
    }

    /**
     * CORREGIDO: Renderiza las filas incluyendo el botón de mostrar/ocultar y feedback visual
     */
    function renderizarPanelOrdenGlobal() {
        const contenedor = document.getElementById('panel-orden-global-contenedor');
        if (!contenedor) return;

        if (window.ordenGlobalElementosPDF.length === 0) {
            contenedor.innerHTML = '<p style="font-size:0.8rem; color:#64748b; font-style:italic; text-align:center;">No existen registros para ordenar en el año vigente.</p>';
            return;
        }

        contenedor.innerHTML = window.ordenGlobalElementosPDF.map((item, idx) => `
            <div style="display:flex; justify-content:space-between; align-items:center; background:#ffffff; padding:6px 12px; border:1px solid #cbd5e1; border-radius:6px; font-size:0.82rem; font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,0.01); ${item.oculto ? 'opacity: 0.6; background: #f8fafc;' : ''}">
                <span style="color:#0f172a; ${item.oculto ? 'text-decoration: line-through; color: #94a3b8;' : ''}">
                    <span style="background:${item.tipo === 'FUSION' ? '#e0f2fe' : '#f1f5f9'}; color:${item.tipo === 'FUSION' ? '#0369a1' : '#475569'}; padding:2px 6px; border-radius:4px; font-size:0.68rem; margin-right:8px; font-weight:700;">${item.tipo}</span>
                    <strong>Posición ${idx + 1}:</strong> ${item.nombre}
                </span>
                <div style="display:flex; gap:4px; align-items:center;">
                    <button type="button" onclick="toggleVisibilidadElemento(${idx})" style="padding:4px; cursor:pointer; background:${item.oculto ? '#fee2e2' : '#f1f5f9'}; border:1px solid ${item.oculto ? '#fca5a5' : '#cbd5e1'}; color:${item.oculto ? '#ef4444' : '#475569'}; border-radius:4px; display:flex; align-items:center; justify-content:center;" title="${item.oculto ? 'Mostrar en PDF' : 'Ocultar en PDF'}">
                        <span class="material-symbols-outlined" style="font-size:16px;">${item.oculto ? 'visibility_off' : 'visibility'}</span>
                    </button>
                    <button type="button" onclick="moverElementoOrdenGlobal(${idx}, -1)" style="padding:2px 6px; cursor:pointer; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; font-weight:700;" ${idx === 0 ? 'disabled style="opacity:0.4; cursor:default;"' : ''}>↑</button>
                    <button type="button" onclick="moverElementoOrdenGlobal(${idx}, 1)" style="padding:2px 6px; cursor:pointer; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; font-weight:700;" ${idx === window.ordenGlobalElementosPDF.length - 1 ? 'disabled style="opacity:0.4; cursor:default;"' : ''}>↓</button>
                </div>
            </div>
        `).join('');
    }

    /**
     * NUEVO: Conmuta el estado de visibilidad del elemento seleccionado
     */
    function toggleVisibilidadElemento(index) {
        window.ordenGlobalElementosPDF[index].oculto = !window.ordenGlobalElementosPDF[index].oculto;
        renderizarPanelOrdenGlobal();
    }

    /**
     * CORREGIDO: Almacena de forma unificada el orden secuencial y los elementos excluidos
     */
    async function guardarOrdenGlobalPDF() {
        const stringsOrden = window.ordenGlobalElementosPDF.map(e => `${e.tipo}:${e.id}`);
        const stringsOcultos = window.ordenGlobalElementosPDF.filter(e => e.oculto).map(e => `${e.tipo}:${e.id}`);
        
        try {
            const { error } = await supabaseClient
                .from('config_orden_pdf')
                .upsert({
                    id_anio: window.evalAnioActivo.id_anio,
                    orden_elementos: stringsOrden,
                    elementos_ocultos: stringsOcultos
                }, { onConflict: 'id_anio' });

            if (error) throw error;
            alert("El orden y los criterios de visibilidad del PDF se han guardado exitosamente.");
        } catch (err) {
            console.error("Fallo guardando orden en Supabase:", err.message);
            alert("Error transaccional al salvar el ordenamiento: " + err.message);
        }
    }

    

    function moverElementoOrdenGlobal(index, direccion) {
        const nuevoIndex = index + direccion;
        if (nuevoIndex < 0 || nuevoIndex >= window.ordenGlobalElementosPDF.length) return;
        
        const temp = window.ordenGlobalElementosPDF[index];
        window.ordenGlobalElementosPDF[index] = window.ordenGlobalElementosPDF[nuevoIndex];
        window.ordenGlobalElementosPDF[nuevoIndex] = temp;
        
        renderizarPanelOrdenGlobal();
    }

    //=============================================================================================
    //Sección ESTUDIANTES
    window.cacheEstudiantesSeccionActual = [];
    window.alumnoTrasladoSeleccionado = null;

    function resetearFiltrosEstudiantes() {
        document.getElementById('gest-est-nivel').value = '';
        document.getElementById('gest-est-grado').innerHTML = '<option value="">Seleccione...</option>';
        document.getElementById('gest-est-seccion').innerHTML = '<option value="">Seleccione...</option>';
        document.getElementById('gest-est-grado').disabled = true;
        document.getElementById('gest-est-seccion').disabled = true;
        document.getElementById('lista-estudiantes-gestion-tbody').innerHTML = `
            <tr>
                <td colspan="4" style="padding: 24px; text-align: center; color: #94a3b8; font-weight: 500; font-style: italic; background: #ffffff;">
                    Establezca los filtros superiores para auditar la nómina de estudiantes.
                </td>
            </tr>`;
    }

    function cargarGradosEstudiantes() {
        const nivel = document.getElementById('gest-est-nivel').value;
        const gradoSelect = document.getElementById('gest-est-grado');
        const secSelect = document.getElementById('gest-est-seccion');
        
        gradoSelect.innerHTML = '<option value="">Seleccione...</option>';
        secSelect.innerHTML = '<option value="">Seleccione...</option>';
        secSelect.disabled = true;

        if (!nivel) { gradoSelect.disabled = true; return; }

        const grados = nivel === 'Primaria' ? ['1°', '2°', '3°', '4°', '5°', '6°'] : ['1°', '2°', '3°', '4°', '5°'];
        grados.forEach(g => {
            const opt = document.createElement('option');
            opt.value = g; opt.textContent = g;
            gradoSelect.appendChild(opt);
        });
        gradoSelect.disabled = false;
    }

    async function cargarSeccionesEstudiantes() {
        const nivel = document.getElementById('gest-est-nivel').value;
        const grado = document.getElementById('gest-est-grado').value;
        const secSelect = document.getElementById('gest-est-seccion');
        secSelect.innerHTML = '<option value="">Seleccione...</option>';

        if (!nivel || !grado) { secSelect.disabled = true; return; }

        try {
            // BLINDAJE: Si el año lectivo no está en caché, lo consulta directamente en Supabase
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errA } = await supabaseClient
                    .from('anio_academico')
                    .select('*')
                    .eq('estado', 'ACTIVO')
                    .single();
                if (errA) throw errA;
                window.evalAnioActivo = anioReg;
            }

            const { data, error } = await supabaseClient
                .from('secciones')
                .select('id_sec, nombre_sec')
                .eq('nivel', nivel)
                .eq('grado', grado)
                .eq('id_anio', window.evalAnioActivo.id_anio);

            if (error) throw error;
            data?.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.id_sec; opt.textContent = `Sección "${s.nombre_sec}"`;
                secSelect.appendChild(opt);
            });
            secSelect.disabled = false;
        } catch (err) {
            console.error("Error cargando combinaciones de aulas:", err.message);
        }
    }

    async function abrirModalTraslado(idEst, nombreCompleto) {
        window.alumnoTrasladoSeleccionado = idEst;
        document.getElementById('modal-traslado-alumno-nombre').innerText = nombreCompleto;

        const nivel = document.getElementById('gest-est-nivel').value;
        const grado = document.getElementById('gest-est-grado').value;
        const currentSecId = document.getElementById('gest-est-seccion').value;
        const modalSelect = document.getElementById('modal-traslado-destino-select');

        modalSelect.innerHTML = '<option value="">Cargando aulas paralelas...</option>';

        try {
            // BLINDAJE: Sincronización analítica del año activo
            if (!window.evalAnioActivo) {
                const { data: anioReg, error: errA } = await supabaseClient
                    .from('anio_academico')
                    .select('*')
                    .eq('estado', 'ACTIVO')
                    .single();
                if (errA) throw errA;
                window.evalAnioActivo = anioReg;
            }

            const { data, error } = await supabaseClient
                .from('secciones')
                .select('id_sec, nombre_sec')
                .eq('nivel', nivel)
                .eq('grado', grado)
                .eq('id_anio', window.evalAnioActivo.id_anio)
                .neq('id_sec', currentSecId); // Excluye el aula de origen actual

            if (error) throw error;

            if (!data || data.length === 0) {
                modalSelect.innerHTML = '<option value="">No hay secciones paralelas creadas</option>';
            } else {
                modalSelect.innerHTML = '<option value="">Seleccione aula destino...</option>' + 
                    data.map(s => `<option value="${s.id_sec}">Sección "${s.nombre_sec}"</option>`).join('');
            }

            document.getElementById('modal-traslado-estudiante').style.display = 'flex';
        } catch (err) {
            console.error("Fallo abriendo modal de traslado:", err.message);
        }
    }

    async function listarEstudiantesPorSeccion() {
        const idSec = document.getElementById('gest-est-seccion').value;
        const tbody = document.getElementById('lista-estudiantes-gestion-tbody');

        if (!idSec) return alert("Por favor, seleccione el Nivel, Grado y Sección.");
        tbody.innerHTML = '<tr><td colspan="4" style="padding: 20px; text-align: center; font-weight: 600; color: #475569;">Buscando registros en Supabase...</td></tr>';

        try {
            const { data, error } = await supabaseClient
                .from('matriculas')
                .select('id_est, siagie_verificado, estudiantes(id_est, apellido_paterno, apellido_materno, nombres, dni)')
                .eq('id_sec', idSec)
                .eq('estado', 'ACTIVO');

            if (error) throw error;
            window.cacheEstudiantesSeccionActual = data || [];

            if (window.cacheEstudiantesSeccionActual.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" style="padding: 24px; text-align: center; color: #64748b; font-weight: 500;">No se encontraron estudiantes activos matriculados en esta sección.</td></tr>';
                return;
            }

            // Ordenar alfabéticamente
            window.cacheEstudiantesSeccionActual.sort((a, b) => {
                const nomA = `${a.estudiantes?.apellido_paterno} ${a.estudiantes?.apellido_materno}`.trim();
                const nomB = `${b.estudiantes?.apellido_paterno} ${b.estudiantes?.apellido_materno}`.trim();
                return nomA.localeCompare(nomB);
            });

            tbody.innerHTML = window.cacheEstudiantesSeccionActual.map(m => {
                const nombre = `${m.estudiantes?.apellido_paterno || ''} ${m.estudiantes?.apellido_materno || ''}, ${m.estudiantes?.nombres || ''}`.toUpperCase().trim();
                return `
                    <tr style="border-bottom: 1px solid #e2e8f0; background: #ffffff;">
                        <td style="padding: 10px 16px; font-weight: 700; color: #1e293b;">${nombre}</td>
                        <td style="padding: 10px 16px; color: #475569; font-weight: 600;">${m.estudiantes?.dni || '────────'}</td>
                        <td style="padding: 10px 16px; text-align: center;">
                            <input type="checkbox" ${m.siagie_verificado ? 'checked' : ''} onchange="toggleVerificacionSiagie('${m.id_est}', ${idSec}, this.checked)" style="width: 16px; height: 16px; cursor: pointer;">
                        </td>
                        <td style="padding: 10px 16px; text-align: center;">
                            <button type="button" onclick="abrirModalTraslado('${m.id_est}', '${nombre}')" style="background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; font-size: 0.78rem; font-weight: 700; padding: 4px 10px; border-radius: 6px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;">
                                <span class="material-symbols-outlined" style="font-size:14px;">sync_alt</span> Trasladar
                            </button>
                        </td>
                    </tr>`;
            }).join('');

        } catch (err) {
            console.error("Error listando nómina:", err.message);
            tbody.innerHTML = '<tr><td colspan="4" style="padding: 20px; text-align: center; color: #ef4444;">Fallo al procesar la nómina escolar.</td></tr>';
        }
    }

    async function toggleVerificacionSiagie(idEst, idSec, checkedEstado) {
        try {
            const { error } = await supabaseClient
                .from('matriculas')
                .update({ siagie_verificado: checkedEstado })
                .eq('id_est', idEst)
                .eq('id_sec', idSec)
                .eq('estado', 'ACTIVO');

            if (error) throw error;
        } catch (err) {
            console.error("Error actualizando flag SIAGIE:", err.message);
            alert("Error de red: No se pudo sincronizar la validación con el servidor.");
        }
    }

    

    function cerrarModalTraslado() {
        window.alumnoTrasladoSeleccionado = null;
        document.getElementById('modal-traslado-estudiante').style.display = 'none';
    }

    async function procesarCambioSeccion() {
        const idNuevaSec = document.getElementById('modal-traslado-destino-select').value;
        const idSecActual = document.getElementById('gest-est-seccion').value;

        if (!idNuevaSec) return alert("Por favor, elija una sección de destino válida.");

        try {
            const { error } = await supabaseClient
                .from('matriculas')
                .update({ id_sec: idNuevaSec })
                .eq('id_est', window.alumnoTrasladoSeleccionado)
                .eq('id_sec', idSecActual)
                .eq('estado', 'ACTIVO');

            if (error) throw error;

            alert("Estudiante reasignado de sección de manera exitosa.");
            cerrarModalTraslado();
            await listarEstudiantesPorSeccion(); // Refrescar la tabla actual
        } catch (err) {
            console.error("Error al trasladar estudiante:", err.message);
            alert("Fallo transaccional al procesar el traslado: " + err.message);
        }
    }

    //========================================================================
    /**
     * REGLA DE SEGURIDAD VISUAL: Evalúa la matriz de permisos cargada en la sesión
     * y muestra u oculta físicamente las opciones del menú lateral (Sidebar).
     
    function aplicarPermisosMenuSidebar() {
        const esAdministradorGlobal = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const permisosUsuario = window.misPermisosUsuario || [];

        // Diccionario relacional: Mapea el ID de la etiqueta HTML con el SLUG del permiso oficial de Supabase
        const mapeoModulosProtegidos = {
            'menu-marcar-asistencia': 'marcar-asistencia',
            'menu-evaluacion': 'evaluacion',
            'menu-estudiantes-gestion': 'estudiantes-gestion',
            'menu-configuracion': 'configuracion'
        };

        // Recorrer la matriz de módulos configurados
        Object.keys(mapeoModulosProtegidos).forEach(idMenuHTML => {
            const elementoLI = document.getElementById(idMenuHTML);
            
            if (elementoLI) {
                const slugRequerido = mapeoModulosProtegidos[idMenuHTML];

                // Condición: Si el usuario es administrador global o posee el slug de acceso en su rol, se muestra
                if (esAdministradorGlobal || permisosUsuario.includes(slugRequerido)) {
                    elementoLI.style.display = 'block';
                } else {
                    elementoLI.style.display = 'none'; // Se oculta por completo de la vista
                }
            }
        });
    }
    */


    //==================================================================================
    /**
     * SISTEMA DINÁMICO DE SEGURIDAD UI: Oculta o muestra las opciones 
     * del menú lateral basándose en el rol y matriz de permisos del usuario conectado.
     */
    function aplicarVisibilidadMenuSidebar() {
        const esAdministradorGlobal = window.miRolUsuario === 'ADMINISTRADOR' || window.miRolUsuario === 'ADMIN';
        const permisosAsignados = window.misPermisosUsuario || [];
        const tieneTutoriaAsignada = window.misSeccionesTutoria && window.misSeccionesTutoria.length > 0;

        // 1. Módulos estándar con un único permiso
        const mapeoModulosProtegidos = {
            'marcar-asistencia': 'menu-marcar-asistencia',
            'estudiantes-gestion': 'menu-estudiantes-gestion',
            'configuracion': 'menu-configuracion'
        };

        Object.keys(mapeoModulosProtegidos).forEach(slug => {
            const elementoLi = document.getElementById(mapeoModulosProtegidos[slug]);
            if (elementoLi) {
                if (esAdministradorGlobal || permisosAsignados.includes(slug)) {
                    elementoLi.style.display = 'block';
                } else {
                    elementoLi.style.display = 'none';
                }
            }
        });

        // 2. "Evaluación" se muestra en el menú si tiene permiso de REGISTRAR o de VISUALIZAR
        const elementoEvaluacion = document.getElementById('menu-evaluacion');
        if (elementoEvaluacion) {
            const puedeEvaluacion = permisosAsignados.includes('evaluacion') ||
                                    permisosAsignados.includes('evaluacion-ver-auxiliares');
            if (esAdministradorGlobal || puedeEvaluacion) {
                elementoEvaluacion.style.display = 'block';
            } else {
                elementoEvaluacion.style.display = 'none';
            }
        }

        // 3. Blindaje específico para "Ver Sección" (Tutoría escolar)
        const elementoVerSeccion = document.getElementById('menu-ver-seccion');
        if (elementoVerSeccion) {
            if (esAdministradorGlobal || tieneTutoriaAsignada) {
                elementoVerSeccion.style.display = 'block';
            } else {
                elementoVerSeccion.style.display = 'none';
            }
        }

        // 4. Control de visibilidad para "Mi Progreso"
        const elementoProgreso = document.getElementById('menu-mi-progreso') ||
                                 document.querySelector(`.nav-links a[onclick*="mi-progreso"]`)?.closest('li');
        if (elementoProgreso) {
            const permisosProgreso = ['progreso_individual', 'progreso_seccion', 'progreso_consolidado'];
            const tieneAccesoProgreso = permisosAsignados.some(slug => permisosProgreso.includes(slug));
            const rolActual = String(window.miRolUsuario || '').trim().toUpperCase();
            const esEstudianteOPadre = ['ESTUDIANTE', 'PADRE', 'RESPONSABLE'].includes(rolActual) || window.miIdRolUsuario == 5;

            if (esAdministradorGlobal || esEstudianteOPadre || tieneAccesoProgreso) {
                elementoProgreso.style.display = 'block';
            } else {
                elementoProgreso.style.display = 'none';
            }
        }
    }



    //==========================================================================================
    // =================================================================
    // MOTOR PESTAÑA CONSOLIDADO (MI PROGRESO)
    // Filtra por Año, Periodo, Nivel, Grado y Sección (o Todas)
    // =================================================================
    window.consProgresoState = {
        inicializado: false,
        seccionesAnio: [],
        ultimoHtmlPrint: '',
        ultimoDatosExcel: null
    };

    function limpiarTablaConsolidado() {
        const cont = document.getElementById('progreso-cons-tabla-contenedor');
        const empty = document.getElementById('progreso-cons-empty-state');
        const btnPrint = document.getElementById('btn-imprimir-consolidado');
        const btnExcel = document.getElementById('btn-exportar-consolidado-excel');
        if (cont) cont.style.display = 'none';
        if (empty) empty.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        if (btnExcel) btnExcel.style.display = 'none';
        window.consProgresoState.ultimoDatosExcel = null;
    }

    /**
     * Inicializa el selector de Años Académicos seleccionando por defecto el estado 'ACTIVO'
     */
    async function inicializarTabConsolidado() {
        const selAnio = document.getElementById('progreso-cons-anio');
        if (!selAnio) return;

        selAnio.innerHTML = '<option value="">Cargando años...</option>';
        limpiarTablaConsolidado();

        try {
            const [resAnios, resEscalas] = await Promise.all([
                supabaseClient
                    .from('anio_academico')
                    .select('*')
                    .order('created_at', { ascending: false }),
                window.evalEscalasCalificacion && window.evalEscalasCalificacion.length > 0
                    ? Promise.resolve({ data: window.evalEscalasCalificacion })
                    : supabaseClient.from('escalas_calificacion').select('*').order('valor_decimal', { ascending: false })
            ]);

            if (resAnios.error) throw resAnios.error;
            if (resEscalas.error) throw resEscalas.error;

            window.evalEscalasCalificacion = resEscalas.data || [];
            const anios = resAnios.data || [];

            if (anios.length === 0) {
                selAnio.innerHTML = '<option value="">Sin años registrados</option>';
                return;
            }

            // Buscar el año académico con estado 'ACTIVO'
            const anioActivo = anios.find(a => String(a.estado || '').trim().toUpperCase() === 'ACTIVO');

            selAnio.innerHTML = '<option value="">Seleccione Año...</option>' +
                anios.map(a => {
                    const etiqueta = a.nombre || a.nombre_anio || `Año ${a.id_anio}`;
                    const esActivo = anioActivo && String(a.id_anio) === String(anioActivo.id_anio);
                    return `<option value="${a.id_anio}" ${esActivo ? 'selected' : ''}>${escaparHtmlDash(etiqueta)}${esActivo ? ' (Activo)' : ''}</option>`;
                }).join('');

            window.consProgresoState.inicializado = true;

            // Seleccionar explícitamente el año activo y cargar sus periodos y niveles
            if (anioActivo) {
                selAnio.value = String(anioActivo.id_anio);
                await onCambiarAnioConsolidado();
            }
        } catch (err) {
            console.error("Error inicializando pestaña Consolidado:", err);
            selAnio.innerHTML = '<option value="">Error al cargar años</option>';
        }
    }

    /**
     * Al cambiar el Año Académico: carga Periodos (seleccionando activo === true) y Niveles
     */
    async function onCambiarAnioConsolidado() {
        const idAnio = document.getElementById('progreso-cons-anio')?.value;
        const selPeriodo = document.getElementById('progreso-cons-periodo');
        const selNivel = document.getElementById('progreso-cons-nivel');
        const selGrado = document.getElementById('progreso-cons-grado');
        const selSeccion = document.getElementById('progreso-cons-seccion');

        limpiarTablaConsolidado();

        selPeriodo.innerHTML = '<option value="">Seleccione...</option>';
        selNivel.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';

        selPeriodo.disabled = true;
        selNivel.disabled = true;
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!idAnio) return;

        selPeriodo.innerHTML = '<option value="">Cargando...</option>';
        selNivel.innerHTML = '<option value="">Cargando...</option>';

        try {
            const [resPeriodos, resSecciones] = await Promise.all([
                supabaseClient
                    .from('periodos_evaluacion')
                    .select('id_periodo, nombre_periodo, activo, fecha_inicio')
                    .eq('id_anio', idAnio)
                    .order('fecha_inicio', { ascending: true }),
                supabaseClient
                    .from('secciones')
                    .select('id_sec, nivel, grado, nombre_sec')
                    .eq('id_anio', idAnio)
            ]);

            if (resPeriodos.error) throw resPeriodos.error;
            if (resSecciones.error) throw resSecciones.error;

            const periodos = resPeriodos.data || [];
            window.consProgresoState.seccionesAnio = resSecciones.data || [];

            // Buscar el periodo con activo === true en Supabase
            const periodoActivo = periodos.find(p => p.activo === true || p.activo === 'true' || p.activo === 1);

            selPeriodo.innerHTML = '<option value="">Seleccione Periodo...</option>' +
                periodos.map(p => {
                    const esPeriodoActivo = periodoActivo && String(p.id_periodo) === String(periodoActivo.id_periodo);
                    return `<option value="${p.id_periodo}" ${esPeriodoActivo ? 'selected' : ''}>${escaparHtmlDash(p.nombre_periodo)}${esPeriodoActivo ? ' (Activo)' : ''}</option>`;
                }).join('');
            selPeriodo.disabled = false;

            if (periodoActivo) {
                selPeriodo.value = String(periodoActivo.id_periodo);
            }

            const nivelesUnicos = [...new Set(window.consProgresoState.seccionesAnio.map(s => s.nivel).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b, 'es'));

            selNivel.innerHTML = '<option value="">Seleccione Nivel...</option>' +
                nivelesUnicos.map(n => `<option value="${escaparHtmlDash(n)}">${escaparHtmlDash(n)}</option>`).join('');
            selNivel.disabled = false;

        } catch (err) {
            console.error("Error cargando periodos/niveles del año:", err);
            selPeriodo.innerHTML = '<option value="">Error al cargar</option>';
            selNivel.innerHTML = '<option value="">Error al cargar</option>';
        }
    }

    /**
     * Al cambiar el Nivel: carga los Grados disponibles en ese año y nivel
     */
    function onCambiarNivelConsolidado() {
        const nivel = document.getElementById('progreso-cons-nivel')?.value;
        const selGrado = document.getElementById('progreso-cons-grado');
        const selSeccion = document.getElementById('progreso-cons-seccion');

        limpiarTablaConsolidado();
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!nivel) return;

        const gradosUnicos = [...new Set(
            window.consProgresoState.seccionesAnio
                .filter(s => s.nivel === nivel)
                .map(s => s.grado)
                .filter(Boolean)
        )].sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true }));

        selGrado.innerHTML = '<option value="">Seleccione Grado...</option>' +
            gradosUnicos.map(g => `<option value="${escaparHtmlDash(g)}">${escaparHtmlDash(g)}</option>`).join('');
        selGrado.disabled = false;
    }

    /**
     * Al cambiar el Grado: carga las Secciones + la opción "Todas las secciones"
     */
    function onCambiarGradoConsolidado() {
        const nivel = document.getElementById('progreso-cons-nivel')?.value;
        const grado = document.getElementById('progreso-cons-grado')?.value;
        const selSeccion = document.getElementById('progreso-cons-seccion');

        limpiarTablaConsolidado();
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.disabled = true;

        if (!nivel || !grado) return;

        const seccionesFiltradas = window.consProgresoState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado)
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesFiltradas.length === 0) {
            selSeccion.innerHTML = '<option value="">Sin secciones</option>';
            return;
        }

        selSeccion.innerHTML = `
            <option value="TODAS">Todas las secciones (${seccionesFiltradas.length})</option>
            ${seccionesFiltradas.map(s => `<option value="${s.id_sec}">Sección "${escaparHtmlDash(s.nombre_sec)}"</option>`).join('')}
        `;
        selSeccion.disabled = false;
    }

    /**
     * Genera la tabla consolidada aplicando las reglas de fusión del año seleccionado
     */
    async function generarTablaConsolidado() {
        const selAnio = document.getElementById('progreso-cons-anio');
        const selPeriodo = document.getElementById('progreso-cons-periodo');
        const selNivel = document.getElementById('progreso-cons-nivel');
        const selGrado = document.getElementById('progreso-cons-grado');
        const selSeccion = document.getElementById('progreso-cons-seccion');

        const idAnio = selAnio?.value;
        const idPeriodo = selPeriodo?.value;
        const nivel = selNivel?.value;
        const grado = selGrado?.value;
        const idSecSeleccionada = selSeccion?.value;

        if (!idAnio || !idPeriodo || !nivel || !grado || !idSecSeleccionada) {
            return alert("Por favor, seleccione Año Académico, Periodo, Nivel, Grado y Sección.");
        }

        const esTodasSecciones = (idSecSeleccionada === 'TODAS');
        const seccionesObjetivo = window.consProgresoState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado && (esTodasSecciones || String(s.id_sec) === String(idSecSeleccionada)))
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesObjetivo.length === 0) {
            return alert("No se encontraron secciones válidas para los filtros seleccionados.");
        }

        const idsSecciones = seccionesObjetivo.map(s => s.id_sec);
        const mapaNombreSec = new Map(seccionesObjetivo.map(s => [String(s.id_sec), s.nombre_sec || '']));

        const contTabla = document.getElementById('progreso-cons-tabla-contenedor');
        const emptyState = document.getElementById('progreso-cons-empty-state');
        const thead = document.getElementById('thead-progreso-consolidado');
        const tbody = document.getElementById('tbody-progreso-consolidado');
        const elResumen = document.getElementById('progreso-cons-resumen-bar');
        const elLeyenda = document.getElementById('progreso-cons-leyenda');
        const btnPrint = document.getElementById('btn-imprimir-consolidado');
        const btnExcel = document.getElementById('btn-exportar-consolidado-excel');
        if (btnExcel) btnExcel.style.display = 'none';
        window.consProgresoState.ultimoDatosExcel = null;

        emptyState.style.display = 'none';
        contTabla.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        elResumen.innerHTML = '';
        elLeyenda.innerHTML = '';
        thead.innerHTML = '';
        tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #475569; font-weight: 600;">Compilando áreas fusionadas y calificativos de los estudiantes...</td></tr>';

        try {
            // 1. Descargar en paralelo: reglas de fusión del año, orden PDF, matrículas activas y asignaciones
            const [resFusiones, resOrdenPDF, matriculas, asignaciones, resEscalas] = await Promise.all([
                supabaseClient
                    .from('config_fusiones')
                    .select('*')
                    .eq('id_anio', idAnio)
                    .order('id_fusion', { ascending: true }),
                supabaseClient
                    .from('config_orden_pdf')
                    .select('orden_elementos, elementos_ocultos')
                    .eq('id_anio', idAnio)
                    .maybeSingle(),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('matriculas')
                        .select('id_est, id_sec, estudiantes(id_est, apellido_paterno, apellido_materno, nombres, dni)')
                        .in('id_sec', idsSecciones)
                        .eq('estado', 'ACTIVO')
                        .order('id_est', { ascending: true })
                ),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('cursos_asignados')
                        .select('id_asignacion, id_curso, id_sec, cursos(id_curso, nombre_curso)')
                        .in('id_sec', idsSecciones)
                        .eq('id_anio', idAnio)
                        .order('id_asignacion', { ascending: true })
                ),
                window.evalEscalasCalificacion && window.evalEscalasCalificacion.length > 0
                    ? Promise.resolve({ data: window.evalEscalasCalificacion })
                    : supabaseClient.from('escalas_calificacion').select('*').order('valor_decimal', { ascending: false })
            ]);

            if (resFusiones.error) throw resFusiones.error;
            if (resOrdenPDF.error) throw resOrdenPDF.error;
            if (resEscalas.error) throw resEscalas.error;

            window.evalEscalasCalificacion = resEscalas.data || [];

            // Mapear estudiantes activos y ordenarlos por Sección y luego alfabéticamente
            const alumnos = (matriculas || []).map(m => {
                const est = m.estudiantes || {};
                const idEst = m.id_est || est.id_est;
                return {
                    id_est: String(idEst),
                    id_sec: String(m.id_sec),
                    nombre_sec: mapaNombreSec.get(String(m.id_sec)) || '',
                    dni: est.dni || '',
                    nombre_completo: `${est.apellido_paterno || ''} ${est.apellido_materno || ''}, ${est.nombres || ''}`.toUpperCase().trim()
                };
            }).sort((a, b) => {
                if (esTodasSecciones) {
                    const compSec = a.nombre_sec.localeCompare(b.nombre_sec, 'es');
                    if (compSec !== 0) return compSec;
                }
                return a.nombre_completo.localeCompare(b.nombre_completo, 'es');
            });

            if (alumnos.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay estudiantes con matrícula ACTIVA en la selección elegida.</td></tr>';
                return;
            }

            if (!asignaciones || asignaciones.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay cursos asignados para las secciones seleccionadas.</td></tr>';
                return;
            }

            // 2. Descargar competencias y calificaciones del periodo (paginado)
            const idsCursosUnicos = [...new Set(asignaciones.map(a => a.id_curso).filter(Boolean))];
            const idsAsignaciones = asignaciones.map(a => a.id_asignacion);
            const idsEstudiantes = alumnos.map(a => a.id_est);

            const [competencias, calificaciones] = await Promise.all([
                idsCursosUnicos.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('competencias')
                            .select('id_competencia, id_curso, descripcion_competencia')
                            .in('id_curso', idsCursosUnicos)
                            .order('id_competencia', { ascending: true })
                    )
                    : Promise.resolve([]),
                idsAsignaciones.length > 0 && idsEstudiantes.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('calificaciones')
                            .select('id_est, id_asignacion, id_competencia, id_escala')
                            .eq('id_periodo', idPeriodo)
                            .in('id_asignacion', idsAsignaciones)
                            .in('id_est', idsEstudiantes)
                            .order('id_nota', { ascending: true })
                    )
                    : Promise.resolve([])
            ]);

            // 3. Construir índices rápidos en memoria
            // Mapa: "id_sec:id_curso" -> id_asignacion
            const asigPorSecYCurso = new Map();
            const cursosCatalogo = new Map();
            asignaciones.forEach(a => {
                asigPorSecYCurso.set(`${a.id_sec}:${a.id_curso}`, String(a.id_asignacion));
                if (!cursosCatalogo.has(String(a.id_curso))) {
                    cursosCatalogo.set(String(a.id_curso), a.cursos?.nombre_curso || `Curso #${a.id_curso}`);
                }
            });

            // Mapa: id_curso -> Array ordenado de competencias
            const compsPorCurso = new Map();
            competencias.forEach(c => {
                const k = String(c.id_curso);
                if (!compsPorCurso.has(k)) compsPorCurso.set(k, []);
                compsPorCurso.get(k).push(c);
            });

            // Mapa: "id_est:id_asignacion:id_competencia" -> id_escala
            const notasIndex = new Map();
            calificaciones.forEach(n => {
                if (n.id_escala && String(n.id_escala).trim() !== '') {
                    notasIndex.set(`${n.id_est}:${n.id_asignacion}:${n.id_competencia}`, String(n.id_escala).trim().toUpperCase());
                }
            });

            // 4. Aplicar reglas de fusión y orden oficial del Año Académico
            const reglasFusion = (resFusiones.data || []).map(item => ({
                id: item.id_fusion,
                nombre: item.nombre_fusion,
                cursosIds: (item.cursos_ids || []).map(Number),
                promediar: Boolean(item.promediar)
            }));

            const dbOrdenPDF = resOrdenPDF.data ? (resOrdenPDF.data.orden_elementos || []) : [];
            const dbOcultosPDF = resOrdenPDF.data ? (resOrdenPDF.data.elementos_ocultos || []) : [];

            const cursosEnFusiones = new Set();
            reglasFusion.forEach(r => r.cursosIds.forEach(cid => cursosEnFusiones.add(Number(cid))));

            const fusionesDisponibles = [];
            reglasFusion.forEach(regla => {
                const tieneAlgunCurso = regla.cursosIds.some(cid => cursosCatalogo.has(String(cid)));
                if (tieneAlgunCurso) {
                    fusionesDisponibles.push({ tipo: 'FUSION', id: regla.id, raw: regla });
                }
            });

            const cursosLibresDisponibles = [];
            cursosCatalogo.forEach((nombreCurso, idCursoStr) => {
                const idCursoNum = Number(idCursoStr);
                if (!cursosEnFusiones.has(idCursoNum)) {
                    cursosLibresDisponibles.push({
                        tipo: 'CURSO',
                        id: idCursoNum,
                        raw: { id_curso: idCursoNum, nombre_curso: nombreCurso }
                    });
                }
            });
            cursosLibresDisponibles.sort((a, b) => a.raw.nombre_curso.localeCompare(b.raw.nombre_curso, 'es'));

            const itemsPlanificados = [];
            dbOrdenPDF.forEach(key => {
                const [tipo, idStr] = String(key).split(':');
                if (tipo === 'FUSION') {
                    const idx = fusionesDisponibles.findIndex(f => String(f.id) === idStr);
                    if (idx !== -1) {
                        itemsPlanificados.push(fusionesDisponibles[idx]);
                        fusionesDisponibles.splice(idx, 1);
                    }
                } else if (tipo === 'CURSO') {
                    const idx = cursosLibresDisponibles.findIndex(c => String(c.id) === idStr);
                    if (idx !== -1) {
                        itemsPlanificados.push(cursosLibresDisponibles[idx]);
                        cursosLibresDisponibles.splice(idx, 1);
                    }
                }
            });

            const ordenFinalAreas = itemsPlanificados.concat(fusionesDisponibles).concat(cursosLibresDisponibles);

            // 5. Estructurar la definición de columnas por Área y Competencia
            const estructuraAreas = [];

            ordenFinalAreas.forEach(item => {
                const llaveVisibilidad = `${item.tipo}:${item.id}`;
                if (dbOcultosPDF.includes(llaveVisibilidad)) return;

                if (item.tipo === 'FUSION') {
                    const regla = item.raw;
                    const cursosPresentes = regla.cursosIds.filter(cid => cursosCatalogo.has(String(cid)));
                    if (cursosPresentes.length === 0) return;

                    const columnas = [];

                    if (regla.promediar) {
                        const maxCompetencias = Math.max(
                            ...cursosPresentes.map(cid => (compsPorCurso.get(String(cid)) || []).length),
                            0
                        );
                        if (maxCompetencias === 0) return;

                        const compsPrioridad1 = compsPorCurso.get(String(regla.cursosIds[0])) || [];

                        for (let i = 0; i < maxCompetencias; i++) {
                            let descripcion = '';
                            if (compsPrioridad1[i]) {
                                descripcion = compsPrioridad1[i].descripcion_competencia;
                            } else {
                                for (const cid of cursosPresentes) {
                                    const listaC = compsPorCurso.get(String(cid)) || [];
                                    if (listaC[i]) {
                                        descripcion = listaC[i].descripcion_competencia;
                                        break;
                                    }
                                }
                                if (!descripcion) descripcion = `Competencia Consolidada N° ${i + 1}`;
                            }

                            columnas.push({
                                modo: 'PROMEDIO',
                                indiceComp: i,
                                cursosIds: cursosPresentes,
                                descripcion
                            });
                        }

                        estructuraAreas.push({
                            nombre: regla.nombre,
                            etiquetaTipo: 'Promediado',
                            columnas
                        });
                    } else {
                        // Unificado manteniendo competencias separadas por curso
                        cursosPresentes.forEach(cid => {
                            const listaC = compsPorCurso.get(String(cid)) || [];
                            const nomSubcurso = cursosCatalogo.get(String(cid)) || '';
                            listaC.forEach(comp => {
                                columnas.push({
                                    modo: 'DIRECTO',
                                    idCurso: cid,
                                    idCompetencia: comp.id_competencia,
                                    descripcion: `${comp.descripcion_competencia} (${nomSubcurso})`
                                });
                            });
                        });

                        if (columnas.length > 0) {
                            estructuraAreas.push({
                                nombre: regla.nombre,
                                etiquetaTipo: 'Unificado',
                                columnas
                            });
                        }
                    }
                } else if (item.tipo === 'CURSO') {
                    const cid = item.raw.id_curso;
                    const listaC = compsPorCurso.get(String(cid)) || [];
                    if (listaC.length === 0) return;

                    const columnas = listaC.map(comp => ({
                        modo: 'DIRECTO',
                        idCurso: cid,
                        idCompetencia: comp.id_competencia,
                        descripcion: comp.descripcion_competencia
                    }));

                    estructuraAreas.push({
                        nombre: item.raw.nombre_curso,
                        etiquetaTipo: '',
                        columnas
                    });
                }
            });

            if (estructuraAreas.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay competencias configuradas para las áreas de esta selección.</td></tr>';
                return;
            }

            // 6. Construir cabecera doble de la tabla (Fila 1: Áreas, Fila 2: C1, C2...)
            const stickySecHeader = esTodasSecciones
                ? `<th rowspan="2" style="position: sticky; left: 42px; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 8px; width: 55px; min-width: 55px; text-align: center; border-right: 1px solid #3b82f6; border-bottom: 2px solid #1e3a8a;">Sec.</th>`
                : '';

            const leftAlumnoSticky = esTodasSecciones ? '97px' : '42px';

            let row1Areas = `
                <tr>
                    <th rowspan="2" style="position: sticky; left: 0; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 6px; width: 42px; min-width: 42px; text-align: center; border-right: 1px solid #3b82f6; border-bottom: 2px solid #1e3a8a;">N°</th>
                    ${stickySecHeader}
                    <th rowspan="2" style="position: sticky; left: ${leftAlumnoSticky}; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 12px; min-width: 240px; text-align: left; border-right: 2px solid #93c5fd; border-bottom: 2px solid #1e3a8a;">Apellidos y Nombres</th>
            `;

            let row2Comps = '<tr>';

            estructuraAreas.forEach(area => {
                const subBadge = area.etiquetaTipo
                    ? `<div style="font-size: 0.62rem; font-weight: 600; color: #bfdbfe; text-transform: none; margin-top: 2px;">[${area.etiquetaTipo}]</div>`
                    : '';

                row1Areas += `
                    <th colspan="${area.columnas.length}" style="background: #29438F; color: #ffffff; padding: 8px 6px; text-align: center; font-size: 0.74rem; font-weight: 700; text-transform: uppercase; border-right: 2px solid #93c5fd; border-bottom: 1px solid #3b82f6; min-width: ${area.columnas.length * 42}px;">
                        ${escaparHtmlDash(area.nombre)}
                        ${subBadge}
                    </th>
                `;

                area.columnas.forEach((col, cIdx) => {
                    const esUltimaColArea = (cIdx === area.columnas.length - 1);
                    const bordeDerecho = esUltimaColArea ? '2px solid #cbd5e1' : '1px solid #e2e8f0';
                    row2Comps += `
                        <th title="${escaparHtmlDash(col.descripcion)}" style="background: #f1f5f9; color: #1e293b; padding: 6px 4px; text-align: center; font-size: 0.72rem; font-weight: 700; width: 42px; min-width: 42px; border-right: ${bordeDerecho}; border-bottom: 2px solid #cbd5e1; cursor: help;">
                            C${cIdx + 1}
                        </th>
                    `;
                });
            });

            row1Areas += '</tr>';
            row2Comps += '</tr>';
            thead.innerHTML = row1Areas + row2Comps;

            // 7. Construir filas de estudiantes calculando sus notas consolidadas
            let filasHtml = '';
            const filasExcel = [];

            alumnos.forEach((alumno, idx) => {
                const bgFila = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
                const celdaSec = esTodasSecciones
                    ? `<td style="position: sticky; left: 42px; z-index: 2; background: ${bgFila}; padding: 7px 6px; text-align: center; font-weight: 700; color: #0284c7; border-right: 1px solid #e2e8f0; border-bottom: 1px solid #f1f5f9;">"${escaparHtmlDash(alumno.nombre_sec)}"</td>`
                    : '';
                const notasFilaExcel = [];

                filasHtml += `
                    <tr style="background: ${bgFila};">
                        <td style="position: sticky; left: 0; z-index: 2; background: ${bgFila}; padding: 7px 6px; text-align: center; font-weight: 700; color: #64748b; border-right: 1px solid #e2e8f0; border-bottom: 1px solid #f1f5f9;">${idx + 1}</td>
                        ${celdaSec}
                        <td style="position: sticky; left: ${leftAlumnoSticky}; z-index: 2; background: ${bgFila}; padding: 7px 12px; font-weight: 600; color: #1e293b; white-space: nowrap; border-right: 2px solid #cbd5e1; border-bottom: 1px solid #f1f5f9;">${escaparHtmlDash(alumno.nombre_completo)}</td>
                `;

                estructuraAreas.forEach(area => {
                    area.columnas.forEach((col, cIdx) => {
                        const esUltimaColArea = (cIdx === area.columnas.length - 1);
                        const bordeDerecho = esUltimaColArea ? '2px solid #cbd5e1' : '1px solid #f1f5f9';

                        let celdaContenido = '<span class="sin-nota">─</span>';
                        let notaParaExcel = '-';

                        if (col.modo === 'PROMEDIO') {
                            let sumaDecimales = 0;
                            let contadorValidas = 0;

                            col.cursosIds.forEach(cid => {
                                const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${cid}`);
                                if (!idAsig) return;

                                const compEspecifica = (compsPorCurso.get(String(cid)) || [])[col.indiceComp];
                                if (!compEspecifica) return;

                                const escalaLetra = notasIndex.get(`${alumno.id_est}:${idAsig}:${compEspecifica.id_competencia}`);
                                if (escalaLetra) {
                                    const escalaObj = window.evalEscalasCalificacion.find(e => String(e.id_escala).toUpperCase() === escalaLetra);
                                    if (escalaObj && escalaObj.valor_decimal !== undefined && escalaObj.valor_decimal !== null) {
                                        sumaDecimales += Number(escalaObj.valor_decimal);
                                        contadorValidas++;
                                    }
                                }
                            });

                            if (contadorValidas > 0) {
                                const promedioFinal = sumaDecimales / contadorValidas;
                                const letraFinal = calcularEscalaPorPromedioDecimal(promedioFinal);
                                notaParaExcel = letraFinal;
                                celdaContenido = `<span class="badge-nota-view nota-${letraFinal.toLowerCase()}" title="Promedio decimal: ${promedioFinal.toFixed(2)}">${letraFinal}</span>`;
                            }
                        } else {
                            // Modo DIRECTO (Curso independiente o área unificada sin promediar)
                            const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${col.idCurso}`);
                            if (idAsig) {
                                const escalaLetra = notasIndex.get(`${alumno.id_est}:${idAsig}:${col.idCompetencia}`);
                                if (escalaLetra) {
                                    notaParaExcel = escalaLetra;
                                    celdaContenido = `<span class="badge-nota-view nota-${escalaLetra.toLowerCase()}">${escalaLetra}</span>`;
                                }
                            }
                        }

                        notasFilaExcel.push(notaParaExcel);

                        filasHtml += `
                            <td style="padding: 6px 4px; text-align: center; vertical-align: middle; border-right: ${bordeDerecho}; border-bottom: 1px solid #f1f5f9;">
                                ${celdaContenido}
                            </td>
                        `;
                    });
                });

                filasHtml += '</tr>';

                filasExcel.push({
                    numero: idx + 1,
                    seccion: alumno.nombre_sec,
                    dni: alumno.dni,
                    nombre_completo: alumno.nombre_completo,
                    notas: notasFilaExcel
                });
            });

            tbody.innerHTML = filasHtml;

            // 8. Barra de resumen superior y glosario de competencias por Área
            const textoAnio = selAnio.options[selAnio.selectedIndex]?.text || '';
            const textoPeriodo = selPeriodo.options[selPeriodo.selectedIndex]?.text || '';
            const textoSeccion = selSeccion.options[selSeccion.selectedIndex]?.text || '';
            const totalColumnasComp = estructuraAreas.reduce((acc, a) => acc + a.columnas.length, 0);

            elResumen.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 10px 14px; font-size: 0.82rem; color: #1e3a8a;">
                    <div>
                        <strong>${escaparHtmlDash(textoAnio)}</strong> · <strong>${escaparHtmlDash(textoPeriodo)}</strong> · ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)} — <strong>${escaparHtmlDash(textoSeccion)}</strong>
                    </div>
                    <div style="display: flex; gap: 12px; font-weight: 700;">
                        <span>Estudiantes: ${alumnos.length}</span>
                        <span>Áreas: ${estructuraAreas.length}</span>
                        <span>Competencias: ${totalColumnasComp}</span>
                    </div>
                </div>
            `;

            elLeyenda.innerHTML = `
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px;">
                    <div style="font-size: 0.78rem; font-weight: 700; color: #29438F; text-transform: uppercase; margin-bottom: 10px; display: flex; align-items: center; gap: 6px;">
                        <span class="material-symbols-outlined" style="font-size: 18px;">info</span>
                        Leyenda de Competencias por Área
                    </div>
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 10px; font-size: 0.78rem; color: #475569;">
                        ${estructuraAreas.map(area => `
                            <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px;">
                                <div style="font-weight: 700; color: #0f172a; margin-bottom: 4px;">
                                    ${escaparHtmlDash(area.nombre)}
                                    ${area.etiquetaTipo ? `<span style="font-size: 0.7rem; color: #0284c7;">(${area.etiquetaTipo})</span>` : ''}
                                </div>
                                ${area.columnas.map((col, idx) => `
                                    <div style="line-height: 1.35; margin-bottom: 2px;">
                                        <strong style="color: #29438F;">C${idx + 1}:</strong> ${escaparHtmlDash(col.descripcion)}
                                    </div>
                                `).join('')}
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;

            // 9. Guardar versión limpia para impresión A4 Horizontal
            window.consProgresoState.ultimoHtmlPrint = `
                <html>
                <head>
                    <meta charset="UTF-8">
                    <title>Consolidado - ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)}</title>
                    <style>
                        @page { size: A4 landscape; margin: 1cm; }
                        body { font-family: sans-serif; color: #1e293b; margin: 0; font-size: 7.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                        h2 { margin: 0 0 4px 0; font-size: 11pt; color: #29438F; text-align: center; text-transform: uppercase; }
                        .sub { text-align: center; font-size: 8.5pt; color: #475569; font-weight: bold; margin-bottom: 10px; }
                        table { width: 100%; border-collapse: collapse; }
                        th, td { border: 1px solid #cbd5e1; padding: 3px 4px; text-align: center; }
                        .nombre { text-align: left; white-space: nowrap; font-weight: 600; }
                        .nota-ad { background: #dcfce7; color: #15803d; font-weight: bold; padding: 1px 4px; border-radius: 3px; }
                        .nota-a  { background: #dbeafe; color: #1d4ed8; font-weight: bold; padding: 1px 4px; border-radius: 3px; }
                        .nota-b  { background: #fef3c7; color: #b45309; font-weight: bold; padding: 1px 4px; border-radius: 3px; }
                        .nota-c  { background: #fee2e2; color: #b91c1c; font-weight: bold; padding: 1px 4px; border-radius: 3px; }
                    </style>
                </head>
                <body>
                    <h2>Sábana Consolidada de Calificativos por Áreas</h2>
                    <div class="sub">${escaparHtmlDash(textoAnio)} | ${escaparHtmlDash(textoPeriodo)} | ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)} — ${escaparHtmlDash(textoSeccion)}</div>
                    <table>
                        <thead>${thead.innerHTML.replace(/position:\s*sticky;?/g, '')}</thead>
                        <tbody>${tbody.innerHTML.replace(/position:\s*sticky;?/g, '')}</tbody>
                    </table>
                    <div style="margin-top: 12px;">${elLeyenda.innerHTML}</div>
                </body>
                </html>
            `;

            window.consProgresoState.ultimoDatosExcel = {
            anio: textoAnio,
            periodo: textoPeriodo,
            nivel,
            grado,
            seccion: textoSeccion,
            esTodasSecciones,
            estructuraAreas,
            filas: filasExcel
        };

        if (btnPrint) btnPrint.style.display = 'inline-flex';
        if (btnExcel) btnExcel.style.display = 'inline-flex';

        } catch (err) {
            console.error("Error generando tabla consolidada:", err);
            tbody.innerHTML = `<tr><td style="padding: 24px; text-align: center; color: #dc2626; font-weight: 600;">Error al generar el consolidado: ${escaparHtmlDash(err.message)}</td></tr>`;
        }
    }

    function imprimirConsolidadoPDF() {
        if (!window.consProgresoState.ultimoHtmlPrint) {
            return alert("Primero genere la tabla consolidada.");
        }
        const v = window.open('', '_blank');
        v.document.write(window.consProgresoState.ultimoHtmlPrint);
        v.document.close();
        v.onload = () => v.print();
    }

    async function exportarConsolidadoExcel() {
    const datos = window.consProgresoState.ultimoDatosExcel;
    if (!datos || !datos.filas || datos.filas.length === 0) {
        return alert("Primero genere la tabla consolidada.");
    }

    // Respaldo dinámico por si SheetJS aún no está cargado en el HTML
    if (typeof XLSX === 'undefined') {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
            script.onload = resolve;
            script.onerror = () => reject(new Error('No se pudo cargar la librería de Excel.'));
            document.head.appendChild(script);
        });
    }

    const { anio, periodo, nivel, grado, seccion, esTodasSecciones, estructuraAreas, filas } = datos;

    // --- HOJA 1: SÁBANA CONSOLIDADA ---
    const aoa = [];
    const merges = [];

    // Fila 0 y 1: Título y subtítulo
    aoa.push(['SÁBANA CONSOLIDADA DE CALIFICATIVOS POR ÁREAS']);
    aoa.push([`${anio} | ${periodo} | ${nivel} ${grado} — ${seccion}`]);
    aoa.push([]); // Fila 2 vacía

    // Filas 3 y 4: Cabecera doble (Áreas combinadas + C1, C2...)
    const filaAreas = ['N°'];
    const filaComps = [''];
    if (esTodasSecciones) {
        filaAreas.push('Sección');
        filaComps.push('');
    }
    filaAreas.push('DNI', 'Apellidos y Nombres');
    filaComps.push('', '');

    const colsFijas = esTodasSecciones ? 4 : 3;
    for (let c = 0; c < colsFijas; c++) {
        merges.push({ s: { r: 3, c }, e: { r: 4, c } }); // rowspan="2"
    }

    let colActual = colsFijas;
    estructuraAreas.forEach(area => {
        const cantCols = area.columnas.length;
        const tituloArea = area.etiquetaTipo ? `${area.nombre} [${area.etiquetaTipo}]` : area.nombre;

        filaAreas.push(tituloArea);
        for (let k = 1; k < cantCols; k++) filaAreas.push('');

        if (cantCols > 1) {
            merges.push({
                s: { r: 3, c: colActual },
                e: { r: 3, c: colActual + cantCols - 1 }
            });
        }

        area.columnas.forEach((_, idx) => {
            filaComps.push(`C${idx + 1}`);
        });

        colActual += cantCols;
    });

    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(colActual - 1, 3) } });
    merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: Math.max(colActual - 1, 3) } });

    aoa.push(filaAreas);
    aoa.push(filaComps);

    // Filas de estudiantes
    filas.forEach(f => {
        const row = [f.numero];
        if (esTodasSecciones) row.push(f.seccion);
        row.push(f.dni, f.nombre_completo, ...f.notas);
        aoa.push(row);
    });

    const wsConsolidado = XLSX.utils.aoa_to_sheet(aoa);
    wsConsolidado['!merges'] = merges;

    // Anchos de columna automáticos
    const anchosCols = [{ wch: 5 }];
    if (esTodasSecciones) anchosCols.push({ wch: 10 });
    anchosCols.push({ wch: 12 }, { wch: 38 });
    for (let i = colsFijas; i < colActual; i++) {
        anchosCols.push({ wch: 7 });
    }
    wsConsolidado['!cols'] = anchosCols;

    // --- HOJA 2: LEYENDA DE COMPETENCIAS ---
    const aoaLeyenda = [['Área', 'Tipo', 'Código', 'Descripción de la Competencia']];
    estructuraAreas.forEach(area => {
        area.columnas.forEach((col, idx) => {
            aoaLeyenda.push([
                area.nombre,
                area.etiquetaTipo || 'Regular',
                `C${idx + 1}`,
                col.descripcion
            ]);
        });
    });

    const wsLeyenda = XLSX.utils.aoa_to_sheet(aoaLeyenda);
    wsLeyenda['!cols'] = [{ wch: 28 }, { wch: 14 }, { wch: 10 }, { wch: 85 }];

    // Construir y descargar libro .xlsx
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, wsConsolidado, 'Consolidado');
    XLSX.utils.book_append_sheet(wb, wsLeyenda, 'Leyenda Competencias');

    const slugArchivo = `Consolidado_${nivel}_${grado}_${seccion}`
        .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_')
        .replace(/_+/g, '_');

    XLSX.writeFile(wb, `${slugArchivo}.xlsx`);
}

//===========================================================================================
// =================================================================
    // SUB-PESTAÑA: ORDEN DE MÉRITO (IV BIMESTRE - NORMATIVA MINEDU)
    // =================================================================
    window.meritoProgresoState = {
        seccionesAnio: [],
        periodoIV: null,
        ultimoHtmlPrint: '',
        ultimoDatosExcel: null
    };

    const ESCALA_MINEDU_NUM = {
        AD: 4,
        A: 3,
        B: 2.5,
        C: 1
    };

    function convertirPromedioNumericoALetraMinedu(valor) {
        if (valor === null || valor === undefined || isNaN(valor)) return null;
        if (valor >= 3.5) return 'AD';
        if (valor >= 2.75) return 'A';
        if (valor >= 1.75) return 'B';
        return 'C';
    }

    function truncarAlMilesimo(valor) {
        if (valor === null || valor === undefined || isNaN(valor)) return 0;
        return Math.floor((Number(valor) + 1e-9) * 1000) / 1000;
    }

    function cambiarSubTabConsolidado(subTab) {
        const btnSabana = document.getElementById('btn-subtab-cons-sabana');
        const btnMerito = document.getElementById('btn-subtab-cons-merito');
        const panelSabana = document.getElementById('subpanel-cons-sabana');
        const panelMerito = document.getElementById('subpanel-cons-merito');

        if (subTab === 'merito') {
            if (btnSabana) { btnSabana.style.background = '#f1f5f9'; btnSabana.style.color = '#475569'; }
            if (btnMerito) { btnMerito.style.background = '#29438F'; btnMerito.style.color = '#ffffff'; }
            if (panelSabana) panelSabana.style.display = 'none';
            if (panelMerito) panelMerito.style.display = 'block';
            inicializarSubTabOrdenMerito();
        } else {
            if (btnSabana) { btnSabana.style.background = '#29438F'; btnSabana.style.color = '#ffffff'; }
            if (btnMerito) { btnMerito.style.background = '#f1f5f9'; btnMerito.style.color = '#475569'; }
            if (panelSabana) panelSabana.style.display = 'block';
            if (panelMerito) panelMerito.style.display = 'none';
        }
    }

    function limpiarTablaOrdenMerito() {
        const cont = document.getElementById('merito-cons-tabla-contenedor');
        const empty = document.getElementById('merito-cons-empty-state');
        const btnPrint = document.getElementById('btn-imprimir-merito');
        const btnExcel = document.getElementById('btn-exportar-merito-excel');
        if (cont) cont.style.display = 'none';
        if (empty) empty.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        if (btnExcel) btnExcel.style.display = 'none';
        window.meritoProgresoState.ultimoDatosExcel = null;
    }

    async function inicializarSubTabOrdenMerito() {
        const selAnio = document.getElementById('merito-cons-anio');
        if (!selAnio) return;

        selAnio.innerHTML = '<option value="">Cargando años...</option>';
        limpiarTablaOrdenMerito();

        try {
            const { data: anios, error } = await supabaseClient
                .from('anio_academico')
                .select('*')
                .order('created_at', { ascending: false });

            if (error) throw error;

            if (!anios || anios.length === 0) {
                selAnio.innerHTML = '<option value="">Sin años registrados</option>';
                return;
            }

            const anioActivo = anios.find(a => String(a.estado || '').trim().toUpperCase() === 'ACTIVO');

            selAnio.innerHTML = '<option value="">Seleccione Año...</option>' +
                anios.map(a => {
                    const etiqueta = a.nombre || a.nombre_anio || `Año ${a.id_anio}`;
                    const esActivo = anioActivo && String(a.id_anio) === String(anioActivo.id_anio);
                    return `<option value="${a.id_anio}" ${esActivo ? 'selected' : ''}>${escaparHtmlDash(etiqueta)}${esActivo ? ' (Activo)' : ''}</option>`;
                }).join('');

            if (anioActivo) {
                selAnio.value = String(anioActivo.id_anio);
                await onCambiarAnioOrdenMerito();
            }
        } catch (err) {
            console.error("Error inicializando Orden de Mérito:", err);
            selAnio.innerHTML = '<option value="">Error al cargar años</option>';
        }
    }

    async function onCambiarAnioOrdenMerito() {
        const idAnio = document.getElementById('merito-cons-anio')?.value;
        const selNivel = document.getElementById('merito-cons-nivel');
        const selGrado = document.getElementById('merito-cons-grado');
        const selSeccion = document.getElementById('merito-cons-seccion');
        const badgePeriodo = document.getElementById('merito-cons-periodo-badge');

        limpiarTablaOrdenMerito();
        window.meritoProgresoState.periodoIV = null;

        selNivel.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selNivel.disabled = true;
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!idAnio) return;

        try {
            const [resPeriodos, resSecciones] = await Promise.all([
                supabaseClient
                    .from('periodos_evaluacion')
                    .select('id_periodo, nombre_periodo, fecha_inicio')
                    .eq('id_anio', idAnio)
                    .order('fecha_inicio', { ascending: true }),
                supabaseClient
                    .from('secciones')
                    .select('id_sec, nivel, grado, nombre_sec')
                    .eq('id_anio', idAnio)
            ]);

            if (resPeriodos.error) throw resPeriodos.error;
            if (resSecciones.error) throw resSecciones.error;

            const periodos = resPeriodos.data || [];
            window.meritoProgresoState.seccionesAnio = resSecciones.data || [];

            // Identificar automáticamente el IV Bimestre (cierre del periodo lectivo)
            let periodoIV = periodos.find(p => /(\biv\b|\b4\b|cuarto)/i.test(String(p.nombre_periodo || '')));
            if (!periodoIV && periodos.length > 0) {
                periodoIV = periodos[periodos.length - 1];
            }
            window.meritoProgresoState.periodoIV = periodoIV || null;

            if (badgePeriodo) {
                badgePeriodo.textContent = periodoIV
                    ? `Periodo evaluado: ${periodoIV.nombre_periodo}`
                    : 'Periodo: Sin IV Bimestre configurado';
            }

            const nivelesUnicos = [...new Set(window.meritoProgresoState.seccionesAnio.map(s => s.nivel).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b, 'es'));

            selNivel.innerHTML = '<option value="">Seleccione Nivel...</option>' +
                nivelesUnicos.map(n => `<option value="${escaparHtmlDash(n)}">${escaparHtmlDash(n)}</option>`).join('');
            selNivel.disabled = false;
        } catch (err) {
            console.error("Error cargando datos del año en Orden de Mérito:", err);
        }
    }

    function onCambiarNivelOrdenMerito() {
        const nivel = document.getElementById('merito-cons-nivel')?.value;
        const selGrado = document.getElementById('merito-cons-grado');
        const selSeccion = document.getElementById('merito-cons-seccion');

        limpiarTablaOrdenMerito();
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!nivel) return;

        const gradosUnicos = [...new Set(
            window.meritoProgresoState.seccionesAnio
                .filter(s => s.nivel === nivel)
                .map(s => s.grado)
                .filter(Boolean)
        )].sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true }));

        selGrado.innerHTML = '<option value="">Seleccione Grado...</option>' +
            gradosUnicos.map(g => `<option value="${escaparHtmlDash(g)}">${escaparHtmlDash(g)}</option>`).join('');
        selGrado.disabled = false;
    }

    function onCambiarGradoOrdenMerito() {
        const nivel = document.getElementById('merito-cons-nivel')?.value;
        const grado = document.getElementById('merito-cons-grado')?.value;
        const selSeccion = document.getElementById('merito-cons-seccion');

        limpiarTablaOrdenMerito();
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.disabled = true;

        if (!nivel || !grado) return;

        const seccionesFiltradas = window.meritoProgresoState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado)
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesFiltradas.length === 0) {
            selSeccion.innerHTML = '<option value="">Sin secciones</option>';
            return;
        }

        // Por defecto "TODAS" porque MINEDU calcula el orden de mérito por grado completo
        selSeccion.innerHTML = `
            <option value="TODAS" selected>Todas las secciones — Grado completo (${seccionesFiltradas.length})</option>
            ${seccionesFiltradas.map(s => `<option value="${s.id_sec}">Solo Sección "${escaparHtmlDash(s.nombre_sec)}"</option>`).join('')}
        `;
        selSeccion.disabled = false;
    }

    async function generarOrdenMeritoConsolidado() {
        const selAnio = document.getElementById('merito-cons-anio');
        const selNivel = document.getElementById('merito-cons-nivel');
        const selGrado = document.getElementById('merito-cons-grado');
        const selSeccion = document.getElementById('merito-cons-seccion');

        const idAnio = selAnio?.value;
        const nivel = selNivel?.value;
        const grado = selGrado?.value;
        const filtroSeccion = selSeccion?.value || 'TODAS';
        const periodoIV = window.meritoProgresoState.periodoIV;

        if (!idAnio || !nivel || !grado) {
            return alert("Por favor, seleccione Año Académico, Nivel y Grado.");
        }
        if (!periodoIV || !periodoIV.id_periodo) {
            return alert("No se encontró el IV Bimestre registrado para el año académico seleccionado.");
        }

        // Siempre obtenemos TODAS las secciones del grado para calcular el puesto oficial del grado
        const seccionesGrado = window.meritoProgresoState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado)
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesGrado.length === 0) {
            return alert("No se encontraron secciones para el grado seleccionado.");
        }

        const idsSeccionesGrado = seccionesGrado.map(s => s.id_sec);
        const mapaNombreSec = new Map(seccionesGrado.map(s => [String(s.id_sec), s.nombre_sec || '']));

        const contTabla = document.getElementById('merito-cons-tabla-contenedor');
        const emptyState = document.getElementById('merito-cons-empty-state');
        const thead = document.getElementById('thead-progreso-merito');
        const tbody = document.getElementById('tbody-progreso-merito');
        const elResumen = document.getElementById('merito-cons-resumen-bar');
        const btnPrint = document.getElementById('btn-imprimir-merito');
        const btnExcel = document.getElementById('btn-exportar-merito-excel');

        emptyState.style.display = 'none';
        contTabla.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        if (btnExcel) btnExcel.style.display = 'none';
        elResumen.innerHTML = '';
        thead.innerHTML = '';
        tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #475569; font-weight: 600;">Calculando orden de mérito del IV Bimestre según normativa MINEDU...</td></tr>';

        try {
            const [resFusiones, resOrdenPDF, matriculas, asignaciones] = await Promise.all([
                supabaseClient
                    .from('config_fusiones')
                    .select('*')
                    .eq('id_anio', idAnio)
                    .order('id_fusion', { ascending: true }),
                supabaseClient
                    .from('config_orden_pdf')
                    .select('orden_elementos, elementos_ocultos')
                    .eq('id_anio', idAnio)
                    .maybeSingle(),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('matriculas')
                        .select('id_est, id_sec, estudiantes(id_est, apellido_paterno, apellido_materno, nombres, dni)')
                        .in('id_sec', idsSeccionesGrado)
                        .eq('estado', 'ACTIVO')
                        .order('id_est', { ascending: true })
                ),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('cursos_asignados')
                        .select('id_asignacion, id_curso, id_sec, cursos(id_curso, nombre_curso)')
                        .in('id_sec', idsSeccionesGrado)
                        .eq('id_anio', idAnio)
                        .order('id_asignacion', { ascending: true })
                )
            ]);

            if (resFusiones.error) throw resFusiones.error;
            if (resOrdenPDF.error) throw resOrdenPDF.error;

            const alumnosGrado = (matriculas || []).map(m => {
                const est = m.estudiantes || {};
                const idEst = m.id_est || est.id_est;
                return {
                    id_est: String(idEst),
                    id_sec: String(m.id_sec),
                    nombre_sec: mapaNombreSec.get(String(m.id_sec)) || '',
                    dni: est.dni || '',
                    nombre_completo: `${est.apellido_paterno || ''} ${est.apellido_materno || ''}, ${est.nombres || ''}`.toUpperCase().trim()
                };
            });

            if (alumnosGrado.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay estudiantes con matrícula ACTIVA en este grado.</td></tr>';
                return;
            }

            const idsCursosUnicos = [...new Set(asignaciones.map(a => a.id_curso).filter(Boolean))];
            const idsAsignaciones = asignaciones.map(a => a.id_asignacion);
            const idsEstudiantes = alumnosGrado.map(a => a.id_est);

            const [competencias, calificaciones] = await Promise.all([
                idsCursosUnicos.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('competencias')
                            .select('id_competencia, id_curso, descripcion_competencia')
                            .in('id_curso', idsCursosUnicos)
                            .order('id_competencia', { ascending: true })
                    )
                    : Promise.resolve([]),
                idsAsignaciones.length > 0 && idsEstudiantes.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('calificaciones')
                            .select('id_est, id_asignacion, id_competencia, id_escala')
                            .eq('id_periodo', periodoIV.id_periodo)
                            .in('id_asignacion', idsAsignaciones)
                            .in('id_est', idsEstudiantes)
                            .order('id_nota', { ascending: true })
                    )
                    : Promise.resolve([])
            ]);

            // Índices en memoria
            const asigPorSecYCurso = new Map();
            const cursosCatalogo = new Map();
            asignaciones.forEach(a => {
                asigPorSecYCurso.set(`${a.id_sec}:${a.id_curso}`, String(a.id_asignacion));
                if (!cursosCatalogo.has(String(a.id_curso))) {
                    cursosCatalogo.set(String(a.id_curso), a.cursos?.nombre_curso || `Curso #${a.id_curso}`);
                }
            });

            const compsPorCurso = new Map();
            competencias.forEach(c => {
                const k = String(c.id_curso);
                if (!compsPorCurso.has(k)) compsPorCurso.set(k, []);
                compsPorCurso.get(k).push(c);
            });

            const notasIndex = new Map();
            calificaciones.forEach(n => {
                if (n.id_escala && String(n.id_escala).trim() !== '') {
                    notasIndex.set(`${n.id_est}:${n.id_asignacion}:${n.id_competencia}`, String(n.id_escala).trim().toUpperCase());
                }
            });

            // Aplicar reglas de fusión y orden del año
            const reglasFusion = (resFusiones.data || []).map(item => ({
                id: item.id_fusion,
                nombre: item.nombre_fusion,
                cursosIds: (item.cursos_ids || []).map(Number),
                promediar: Boolean(item.promediar)
            }));

            const dbOrdenPDF = resOrdenPDF.data ? (resOrdenPDF.data.orden_elementos || []) : [];
            const dbOcultosPDF = resOrdenPDF.data ? (resOrdenPDF.data.elementos_ocultos || []) : [];

            const cursosEnFusiones = new Set();
            reglasFusion.forEach(r => r.cursosIds.forEach(cid => cursosEnFusiones.add(Number(cid))));

            const fusionesDisponibles = [];
            reglasFusion.forEach(regla => {
                if (regla.cursosIds.some(cid => cursosCatalogo.has(String(cid)))) {
                    fusionesDisponibles.push({ tipo: 'FUSION', id: regla.id, raw: regla });
                }
            });

            const cursosLibresDisponibles = [];
            cursosCatalogo.forEach((nombreCurso, idCursoStr) => {
                const idCursoNum = Number(idCursoStr);
                if (!cursosEnFusiones.has(idCursoNum)) {
                    cursosLibresDisponibles.push({
                        tipo: 'CURSO',
                        id: idCursoNum,
                        raw: { id_curso: idCursoNum, nombre_curso: nombreCurso }
                    });
                }
            });
            cursosLibresDisponibles.sort((a, b) => a.raw.nombre_curso.localeCompare(b.raw.nombre_curso, 'es'));

            const itemsPlanificados = [];
            dbOrdenPDF.forEach(key => {
                const [tipo, idStr] = String(key).split(':');
                if (tipo === 'FUSION') {
                    const idx = fusionesDisponibles.findIndex(f => String(f.id) === idStr);
                    if (idx !== -1) { itemsPlanificados.push(fusionesDisponibles[idx]); fusionesDisponibles.splice(idx, 1); }
                } else if (tipo === 'CURSO') {
                    const idx = cursosLibresDisponibles.findIndex(c => String(c.id) === idStr);
                    if (idx !== -1) { itemsPlanificados.push(cursosLibresDisponibles[idx]); cursosLibresDisponibles.splice(idx, 1); }
                }
            });

            const ordenFinalAreas = itemsPlanificados.concat(fusionesDisponibles).concat(cursosLibresDisponibles);

            // Estructurar Áreas Evaluables (según fusión + desdoblamiento de competencias transversales)
            const areasMerito = [];

            ordenFinalAreas.forEach(item => {
                if (dbOcultosPDF.includes(`${item.tipo}:${item.id}`)) return;

                if (item.tipo === 'FUSION') {
                    const regla = item.raw;
                    const cursosPresentes = regla.cursosIds.filter(cid => cursosCatalogo.has(String(cid)));
                    if (cursosPresentes.length === 0) return;

                    const nombresCursos = cursosPresentes.map(cid => cursosCatalogo.get(String(cid)) || '');
                    const esReligion = /religi[oó]n|educaci[oó]n\s+religiosa/i.test(regla.nombre) ||
                        nombresCursos.some(nc => /religi[oó]n|educaci[oó]n\s+religiosa/i.test(nc));

                    const columnas = [];
                    if (regla.promediar) {
                        const maxComps = Math.max(...cursosPresentes.map(cid => (compsPorCurso.get(String(cid)) || []).length), 0);
                        if (maxComps === 0) return;
                        for (let i = 0; i < maxComps; i++) {
                            columnas.push({ modo: 'PROMEDIO', indiceComp: i, cursosIds: cursosPresentes });
                        }
                    } else {
                        cursosPresentes.forEach(cid => {
                            const listaC = compsPorCurso.get(String(cid)) || [];
                            listaC.forEach(comp => {
                                columnas.push({ modo: 'DIRECTO', idCurso: cid, idCompetencia: comp.id_competencia });
                            });
                        });
                    }

                    if (columnas.length > 0) {
                        areasMerito.push({
                            nombre: regla.nombre,
                            esReligion,
                            esTransversal: false,
                            columnas
                        });
                    }
                } else if (item.tipo === 'CURSO') {
                    const cid = item.raw.id_curso;
                    const nombreCurso = item.raw.nombre_curso;
                    const listaC = compsPorCurso.get(String(cid)) || [];
                    if (listaC.length === 0) return;

                    const esReligion = /religi[oó]n|educaci[oó]n\s+religiosa/i.test(nombreCurso);
                    const esTransversal = /transversal/i.test(nombreCurso);

                    // Normativa MINEDU: En orden de mérito por grado, cada competencia transversal se computa como área independiente
                    if (esTransversal && listaC.length > 1) {
                        listaC.forEach((comp, idxC) => {
                            const etiquetaCorto = comp.descripcion_competencia
                                ? comp.descripcion_competencia.slice(0, 32) + (comp.descripcion_competencia.length > 32 ? '…' : '')
                                : `Comp. Transversal ${idxC + 1}`;
                            areasMerito.push({
                                nombre: etiquetaCorto,
                                nombreCompleto: `${nombreCurso}: ${comp.descripcion_competencia}`,
                                esReligion: false,
                                esTransversal: true,
                                columnas: [{ modo: 'DIRECTO', idCurso: cid, idCompetencia: comp.id_competencia }]
                            });
                        });
                    } else {
                        areasMerito.push({
                            nombre: nombreCurso,
                            esReligion,
                            esTransversal,
                            columnas: listaC.map(comp => ({ modo: 'DIRECTO', idCurso: cid, idCompetencia: comp.id_competencia }))
                        });
                    }
                }
            });

            if (areasMerito.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay áreas ni competencias configuradas para este grado.</td></tr>';
                return;
            }

            // Calcular puntajes MINEDU por estudiante
            const resultadosGrado = alumnosGrado.map(alumno => {
                let sumaPuntajesAreas = 0;
                let totalAreasEvaluadas = 0;
                const detalleAreas = [];

                areasMerito.forEach(area => {
                    let sumaValoresComp = 0;
                    let cantCompsEvaluadas = 0;
                    const letrasDetalle = [];

                    area.columnas.forEach(col => {
                        if (col.modo === 'PROMEDIO') {
                            let sumaSub = 0;
                            let contSub = 0;
                            col.cursosIds.forEach(cid => {
                                const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${cid}`);
                                if (!idAsig) return;
                                const compEsp = (compsPorCurso.get(String(cid)) || [])[col.indiceComp];
                                if (!compEsp) return;
                                const letra = notasIndex.get(`${alumno.id_est}:${idAsig}:${compEsp.id_competencia}`);
                                if (letra && ESCALA_MINEDU_NUM[letra] !== undefined) {
                                    sumaSub += ESCALA_MINEDU_NUM[letra];
                                    contSub++;
                                }
                            });
                            if (contSub > 0) {
                                const letraConsolidada = convertirPromedioNumericoALetraMinedu(sumaSub / contSub);
                                const valMinedu = ESCALA_MINEDU_NUM[letraConsolidada];
                                sumaValoresComp += valMinedu;
                                cantCompsEvaluadas++;
                                letrasDetalle.push(letraConsolidada);
                            }
                        } else {
                            const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${col.idCurso}`);
                            if (idAsig) {
                                const letra = notasIndex.get(`${alumno.id_est}:${idAsig}:${col.idCompetencia}`);
                                if (letra && ESCALA_MINEDU_NUM[letra] !== undefined) {
                                    sumaValoresComp += ESCALA_MINEDU_NUM[letra];
                                    cantCompsEvaluadas++;
                                    letrasDetalle.push(letra);
                                }
                            }
                        }
                    });

                    // Si no tiene calificativos en Educación Religiosa -> EXONERADO (no entra en suma ni divisor)
                    if (cantCompsEvaluadas === 0) {
                        detalleAreas.push({
                            estado: area.esReligion ? 'EXONERADO' : 'SIN_NOTA',
                            puntaje: null,
                            letras: []
                        });
                    } else {
                        // Fórmula oficial MINEDU: (Σ Valores de competencias / (N° competencias × 4)) × 10
                        const puntajeArea = (sumaValoresComp / (cantCompsEvaluadas * 4)) * 10;
                        sumaPuntajesAreas += puntajeArea;
                        totalAreasEvaluadas++;
                        detalleAreas.push({
                            estado: 'EVALUADO',
                            puntaje: puntajeArea,
                            letras: letrasDetalle
                        });
                    }
                });

                const tieneNotas = totalAreasEvaluadas > 0;
                const promedioBruto = tieneNotas ? (sumaPuntajesAreas / totalAreasEvaluadas) : null;
                const puntajeGrado = tieneNotas ? truncarAlMilesimo(promedioBruto) : null;

                return {
                    ...alumno,
                    puntajeGrado,
                    totalAreasEvaluadas,
                    detalleAreas
                };
            });

            // Ordenar por puntaje de grado (mayor a menor) y desempate alfabético por apellidos
            resultadosGrado.sort((a, b) => {
                if (a.puntajeGrado === null && b.puntajeGrado === null) {
                    return a.nombre_completo.localeCompare(b.nombre_completo, 'es');
                }
                if (a.puntajeGrado === null) return 1;
                if (b.puntajeGrado === null) return -1;

                const diff = Math.round(b.puntajeGrado * 1000) - Math.round(a.puntajeGrado * 1000);
                if (diff !== 0) return diff;

                return a.nombre_completo.localeCompare(b.nombre_completo, 'es');
            });

            // Asignar puestos correlativos en el grado y categoría de mérito
            const totalConNotas = resultadosGrado.filter(r => r.puntajeGrado !== null).length;
            const corteDecimo = Math.ceil(totalConNotas * 0.10);
            const corteQuinto = Math.ceil(totalConNotas * 0.20);
            const corteTercio = Math.ceil(totalConNotas / 3);

            resultadosGrado.forEach((r, index) => {
                if (r.puntajeGrado === null) {
                    r.puestoGrado = null;
                    r.categoriaMerito = 'Sin notas IV Bim.';
                } else {
                    const puesto = index + 1;
                    r.puestoGrado = puesto;
                    if (puesto === 1) r.categoriaMerito = '1° Puesto';
                    else if (puesto === 2) r.categoriaMerito = '2° Puesto';
                    else if (puesto === 3) r.categoriaMerito = '3° Puesto';
                    else if (puesto <= corteDecimo) r.categoriaMerito = 'Décimo Superior';
                    else if (puesto <= corteQuinto) r.categoriaMerito = 'Quinto Superior';
                    else if (puesto <= corteTercio) r.categoriaMerito = 'Tercio Superior';
                    else r.categoriaMerito = 'Regular';
                }
            });

            // Filtrar vista si se eligió una sección puntual, manteniendo su puesto oficial del grado
            const resultadosVisibles = (filtroSeccion === 'TODAS')
                ? resultadosGrado
                : resultadosGrado.filter(r => String(r.id_sec) === String(filtroSeccion));

            // Renderizar cabecera
            thead.innerHTML = `
                <tr>
                    <th style="position: sticky; left: 0; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 8px; min-width: 64px; text-align: center; border-right: 1px solid #3b82f6;">Puesto</th>
                    <th style="position: sticky; left: 64px; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 6px; min-width: 52px; text-align: center; border-right: 1px solid #3b82f6;">Sec.</th>
                    <th style="position: sticky; left: 116px; z-index: 4; background: #1e3a8a; color: #ffffff; padding: 10px 12px; min-width: 240px; text-align: left; border-right: 2px solid #93c5fd;">Apellidos y Nombres</th>
                    <th style="background: #0f172a; color: #fde047; padding: 10px 8px; min-width: 92px; text-align: center; border-right: 1px solid #334155;">Puntaje Grado</th>
                    <th style="background: #1e3a8a; color: #ffffff; padding: 10px 6px; min-width: 64px; text-align: center; border-right: 1px solid #3b82f6;">Áreas</th>
                    <th style="background: #1e3a8a; color: #ffffff; padding: 10px 8px; min-width: 115px; text-align: center; border-right: 2px solid #93c5fd;">Mérito</th>
                    ${areasMerito.map(a => `
                        <th title="${escaparHtmlDash(a.nombreCompleto || a.nombre)}" style="background: #29438F; color: #ffffff; padding: 8px 6px; min-width: 82px; text-align: center; font-size: 0.72rem; text-transform: uppercase; border-right: 1px solid #3b82f6;">
                            ${escaparHtmlDash(a.nombre)}
                        </th>
                    `).join('')}
                </tr>
            `;

            // Renderizar filas
            let filasHtml = '';
            resultadosVisibles.forEach((r, idx) => {
                const esTop3 = r.puestoGrado && r.puestoGrado <= 3;
                const bgFila = esTop3 ? '#fefce8' : (idx % 2 === 0 ? '#ffffff' : '#f8fafc');

                let badgePuesto = '<span style="color:#94a3b8;">─</span>';
                if (r.puestoGrado === 1) badgePuesto = '<span style="background:#eab308; color:#ffffff; font-weight:800; padding:2px 8px; border-radius:999px;">1°</span>';
                else if (r.puestoGrado === 2) badgePuesto = '<span style="background:#64748b; color:#ffffff; font-weight:800; padding:2px 8px; border-radius:999px;">2°</span>';
                else if (r.puestoGrado === 3) badgePuesto = '<span style="background:#b45309; color:#ffffff; font-weight:800; padding:2px 8px; border-radius:999px;">3°</span>';
                else if (r.puestoGrado) badgePuesto = `<strong style="color:#1e293b;">${r.puestoGrado}°</strong>`;

                const textoPuntaje = r.puntajeGrado !== null ? r.puntajeGrado.toFixed(3) : '─';

                let colorMerito = '#64748b';
                let bgMerito = '#f1f5f9';
                if (r.puestoGrado && r.puestoGrado <= 3) { colorMerito = '#854d0e'; bgMerito = '#fef08a'; }
                else if (r.categoriaMerito === 'Décimo Superior') { colorMerito = '#15803d'; bgMerito = '#dcfce7'; }
                else if (r.categoriaMerito === 'Quinto Superior') { colorMerito = '#1d4ed8'; bgMerito = '#dbeafe'; }
                else if (r.categoriaMerito === 'Tercio Superior') { colorMerito = '#0369a1'; bgMerito = '#e0f2fe'; }

                filasHtml += `
                    <tr style="background: ${bgFila}; border-bottom: 1px solid #e2e8f0;">
                        <td style="position: sticky; left: 0; z-index: 2; background: ${bgFila}; padding: 7px 6px; text-align: center; border-right: 1px solid #e2e8f0;">${badgePuesto}</td>
                        <td style="position: sticky; left: 64px; z-index: 2; background: ${bgFila}; padding: 7px 6px; text-align: center; font-weight: 700; color: #0284c7; border-right: 1px solid #e2e8f0;">"${escaparHtmlDash(r.nombre_sec)}"</td>
                        <td style="position: sticky; left: 116px; z-index: 2; background: ${bgFila}; padding: 7px 12px; font-weight: 600; color: #0f172a; white-space: nowrap; border-right: 2px solid #cbd5e1;">${escaparHtmlDash(r.nombre_completo)}</td>
                        <td style="padding: 7px 8px; text-align: center; font-weight: 800; font-size: 0.86rem; color: #1e3a8a; background: #eff6ff; border-right: 1px solid #cbd5e1;">${textoPuntaje}</td>
                        <td style="padding: 7px 6px; text-align: center; font-weight: 600; color: #475569; border-right: 1px solid #e2e8f0;">${r.totalAreasEvaluadas}</td>
                        <td style="padding: 7px 8px; text-align: center; border-right: 2px solid #cbd5e1;">
                            <span style="background: ${bgMerito}; color: ${colorMerito}; font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; white-space: nowrap;">
                                ${escaparHtmlDash(r.categoriaMerito)}
                            </span>
                        </td>
                        ${r.detalleAreas.map(det => {
                            if (det.estado === 'EXONERADO') {
                                return `<td title="Exonerado de Educación Religiosa (no entra en suma ni divisor)" style="padding: 6px 4px; text-align: center; border-right: 1px solid #f1f5f9;">
                                    <span style="background: #fef3c7; color: #92400e; font-size: 0.7rem; font-weight: 700; padding: 2px 6px; border-radius: 4px;">EXO</span>
                                </td>`;
                            }
                            if (det.estado === 'SIN_NOTA') {
                                return `<td style="padding: 6px 4px; text-align: center; color: #94a3b8; border-right: 1px solid #f1f5f9;">─</td>`;
                            }
                            return `<td title="Competencias: ${det.letras.join(', ')}" style="padding: 6px 4px; text-align: center; font-weight: 600; color: #1e293b; border-right: 1px solid #f1f5f9;">
                                ${det.puntaje.toFixed(2)}
                            </td>`;
                        }).join('')}
                    </tr>
                `;
            });

            tbody.innerHTML = filasHtml;

            const textoAnio = selAnio.options[selAnio.selectedIndex]?.text || '';
            const textoFiltroSec = selSeccion.options[selSeccion.selectedIndex]?.text || '';

            elResumen.innerHTML = `
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 10px 14px; font-size: 0.82rem; color: #1e3a8a;">
                    <div>
                        <strong>${escaparHtmlDash(textoAnio)}</strong> · <strong>${escaparHtmlDash(periodoIV.nombre_periodo)}</strong> · ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)} (${escaparHtmlDash(textoFiltroSec)})
                    </div>
                    <div style="display: flex; gap: 14px; font-weight: 700;">
                        <span>Evaluados en grado: ${totalConNotas}</span>
                        <span>Décimo Sup.: Top ${corteDecimo}</span>
                        <span>Quinto Sup.: Top ${corteQuinto}</span>
                        <span>Tercio Sup.: Top ${corteTercio}</span>
                    </div>
                </div>
            `;

            // Guardar datos para PDF y Excel
            window.meritoProgresoState.ultimoHtmlPrint = `
                <html>
                <head>
                    <meta charset="UTF-8">
                    <title>Orden de Mérito - ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)}</title>
                    <style>
                        @page { size: A4 landscape; margin: 1cm; }
                        body { font-family: sans-serif; color: #1e293b; margin: 0; font-size: 7.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                        h2 { margin: 0 0 4px 0; font-size: 11pt; color: #1e3a8a; text-align: center; text-transform: uppercase; }
                        .sub { text-align: center; font-size: 8.5pt; color: #475569; font-weight: bold; margin-bottom: 10px; }
                        table { width: 100%; border-collapse: collapse; }
                        th, td { border: 1px solid #cbd5e1; padding: 3px 5px; text-align: center; }
                        th { background: #1e3a8a; color: #ffffff; }
                    </style>
                </head>
                <body>
                    <h2>Cuadro Oficial de Orden de Mérito por Grado (Normativa MINEDU)</h2>
                    <div class="sub">${escaparHtmlDash(textoAnio)} | ${escaparHtmlDash(periodoIV.nombre_periodo)} | ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)} — ${escaparHtmlDash(textoFiltroSec)}</div>
                    <table>
                        <thead>${thead.innerHTML.replace(/position:\s*sticky;?/g, '')}</thead>
                        <tbody>${tbody.innerHTML.replace(/position:\s*sticky;?/g, '')}</tbody>
                    </table>
                </body>
                </html>
            `;

            window.meritoProgresoState.ultimoDatosExcel = {
                anio: textoAnio,
                periodo: periodoIV.nombre_periodo,
                nivel,
                grado,
                filtroSeccion: textoFiltroSec,
                areasMerito,
                resultadosVisibles
            };

            if (btnPrint) btnPrint.style.display = 'inline-flex';
            if (btnExcel) btnExcel.style.display = 'inline-flex';

        } catch (err) {
            console.error("Error calculando Orden de Mérito:", err);
            tbody.innerHTML = `<tr><td style="padding: 24px; text-align: center; color: #dc2626; font-weight: 600;">Error al calcular el orden de mérito: ${escaparHtmlDash(err.message)}</td></tr>`;
        }
    }

    function imprimirOrdenMeritoPDF() {
        if (!window.meritoProgresoState.ultimoHtmlPrint) {
            return alert("Primero calcule el orden de mérito.");
        }
        const v = window.open('', '_blank');
        v.document.write(window.meritoProgresoState.ultimoHtmlPrint);
        v.document.close();
        v.onload = () => v.print();
    }

    async function exportarOrdenMeritoExcel() {
        const datos = window.meritoProgresoState.ultimoDatosExcel;
        if (!datos || !datos.resultadosVisibles || datos.resultadosVisibles.length === 0) {
            return alert("Primero calcule el orden de mérito.");
        }

        if (typeof XLSX === 'undefined') {
            await new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
                script.onload = resolve;
                script.onerror = () => reject(new Error('No se pudo cargar la librería de Excel.'));
                document.head.appendChild(script);
            });
        }

        const { anio, periodo, nivel, grado, filtroSeccion, areasMerito, resultadosVisibles } = datos;
        const aoa = [
            ['CUADRO DE ORDEN DE MÉRITO POR GRADO (NORMATIVA MINEDU)'],
            [`${anio} | ${periodo} | ${nivel} ${grado} — ${filtroSeccion}`],
            [],
            [
                'Puesto Grado',
                'Sección',
                'DNI',
                'Apellidos y Nombres',
                'Puntaje Grado (Milésimo)',
                'Áreas Evaluadas',
                'Categoría Mérito',
                ...areasMerito.map(a => a.nombre)
            ]
        ];

        resultadosVisibles.forEach(r => {
            aoa.push([
                r.puestoGrado ?? '─',
                r.nombre_sec,
                r.dni,
                r.nombre_completo,
                r.puntajeGrado !== null ? Number(r.puntajeGrado.toFixed(3)) : '─',
                r.totalAreasEvaluadas,
                r.categoriaMerito,
                ...r.detalleAreas.map(det => {
                    if (det.estado === 'EXONERADO') return 'EXO';
                    if (det.estado === 'SIN_NOTA') return '─';
                    return Number(det.puntaje.toFixed(2));
                })
            ]);
        });

        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 6 + areasMerito.length } },
            { s: { r: 1, c: 0 }, e: { r: 1, c: 6 + areasMerito.length } }
        ];
        ws['!cols'] = [
            { wch: 13 }, { wch: 9 }, { wch: 12 }, { wch: 38 }, { wch: 20 }, { wch: 15 }, { wch: 18 },
            ...areasMerito.map(() => ({ wch: 16 }))
        ];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Orden de Mérito');

        const slug = `Orden_Merito_${nivel}_${grado}`.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_-]+/g, '_');
        XLSX.writeFile(wb, `${slug}.xlsx`);
    }

    //================================================================================================
    // =================================================================
    // SUB-PESTAÑA: SITUACIÓN FINAL (INFORMES POR SECCIÓN)
    // =================================================================
    window.situacionFinalSecState = {
        seccionesAnio: [],
        periodoIV: null,
        ultimoHtmlPrint: ''
    };

    function cambiarSubTabSeccion(subTab) {
        const btnBoletas = document.getElementById('btn-subtab-sec-boletas');
        const btnSituacion = document.getElementById('btn-subtab-sec-situacion');
        const panelBoletas = document.getElementById('subpanel-sec-boletas');
        const panelSituacion = document.getElementById('subpanel-sec-situacion');

        if (subTab === 'situacion') {
            if (btnBoletas) { btnBoletas.style.background = '#f1f5f9'; btnBoletas.style.color = '#475569'; }
            if (btnSituacion) { btnSituacion.style.background = '#29438F'; btnSituacion.style.color = '#ffffff'; }
            if (panelBoletas) panelBoletas.style.display = 'none';
            if (panelSituacion) panelSituacion.style.display = 'block';
            inicializarSubTabSituacionFinal();
        } else {
            if (btnBoletas) { btnBoletas.style.background = '#29438F'; btnBoletas.style.color = '#ffffff'; }
            if (btnSituacion) { btnSituacion.style.background = '#f1f5f9'; btnSituacion.style.color = '#475569'; }
            if (panelBoletas) panelBoletas.style.display = 'block';
            if (panelSituacion) panelSituacion.style.display = 'none';
        }
    }

    function limpiarTablaSituacionFinal() {
        const cont = document.getElementById('sit-sec-tabla-contenedor');
        const empty = document.getElementById('sit-sec-empty-state');
        const btnPrint = document.getElementById('btn-imprimir-situacion-final');
        if (cont) cont.style.display = 'none';
        if (empty) empty.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        window.situacionFinalSecState.ultimoHtmlPrint = '';
    }

    async function inicializarSubTabSituacionFinal() {
        const selAnio = document.getElementById('sit-sec-anio');
        if (!selAnio) return;

        selAnio.innerHTML = '<option value="">Cargando años...</option>';
        limpiarTablaSituacionFinal();

        try {
            const [resAnios, resEscalas] = await Promise.all([
                supabaseClient
                    .from('anio_academico')
                    .select('*')
                    .order('created_at', { ascending: false }),
                window.evalEscalasCalificacion && window.evalEscalasCalificacion.length > 0
                    ? Promise.resolve({ data: window.evalEscalasCalificacion })
                    : supabaseClient.from('escalas_calificacion').select('*').order('valor_decimal', { ascending: false })
            ]);

            if (resAnios.error) throw resAnios.error;
            if (resEscalas.error) throw resEscalas.error;

            window.evalEscalasCalificacion = resEscalas.data || [];
            const anios = resAnios.data || [];

            if (anios.length === 0) {
                selAnio.innerHTML = '<option value="">Sin años registrados</option>';
                return;
            }

            const anioActivo = anios.find(a => String(a.estado || '').trim().toUpperCase() === 'ACTIVO');

            selAnio.innerHTML = '<option value="">Seleccione Año...</option>' +
                anios.map(a => {
                    const etiqueta = a.nombre || a.nombre_anio || `Año ${a.id_anio}`;
                    const esActivo = anioActivo && String(a.id_anio) === String(anioActivo.id_anio);
                    return `<option value="${a.id_anio}" ${esActivo ? 'selected' : ''}>${escaparHtmlDash(etiqueta)}${esActivo ? ' (Activo)' : ''}</option>`;
                }).join('');

            if (anioActivo) {
                selAnio.value = String(anioActivo.id_anio);
                await onCambiarAnioSituacionFinal();
            }
        } catch (err) {
            console.error("Error inicializando Situación Final:", err);
            selAnio.innerHTML = '<option value="">Error al cargar años</option>';
        }
    }

    async function onCambiarAnioSituacionFinal() {
        const idAnio = document.getElementById('sit-sec-anio')?.value;
        const selNivel = document.getElementById('sit-sec-nivel');
        const selGrado = document.getElementById('sit-sec-grado');
        const selSeccion = document.getElementById('sit-sec-seccion');
        const badgePeriodo = document.getElementById('sit-sec-periodo-badge');

        limpiarTablaSituacionFinal();
        window.situacionFinalSecState.periodoIV = null;

        selNivel.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selNivel.disabled = true;
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!idAnio) return;

        try {
            const [resPeriodos, resSecciones] = await Promise.all([
                supabaseClient
                    .from('periodos_evaluacion')
                    .select('id_periodo, nombre_periodo, fecha_inicio')
                    .eq('id_anio', idAnio)
                    .order('fecha_inicio', { ascending: true }),
                supabaseClient
                    .from('secciones')
                    .select('id_sec, nivel, grado, nombre_sec')
                    .eq('id_anio', idAnio)
            ]);

            if (resPeriodos.error) throw resPeriodos.error;
            if (resSecciones.error) throw resSecciones.error;

            const periodos = resPeriodos.data || [];
            window.situacionFinalSecState.seccionesAnio = resSecciones.data || [];

            let periodoIV = periodos.find(p => /(\biv\b|\b4\b|cuarto)/i.test(String(p.nombre_periodo || '')));
            if (!periodoIV && periodos.length > 0) {
                periodoIV = periodos[periodos.length - 1];
            }
            window.situacionFinalSecState.periodoIV = periodoIV || null;

            if (badgePeriodo) {
                badgePeriodo.textContent = periodoIV
                    ? `Periodo evaluado: ${periodoIV.nombre_periodo}`
                    : 'Periodo: Sin IV Bimestre configurado';
            }

            const nivelesUnicos = [...new Set(window.situacionFinalSecState.seccionesAnio.map(s => s.nivel).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b, 'es'));

            selNivel.innerHTML = '<option value="">Seleccione Nivel...</option>' +
                nivelesUnicos.map(n => `<option value="${escaparHtmlDash(n)}">${escaparHtmlDash(n)}</option>`).join('');
            selNivel.disabled = false;
        } catch (err) {
            console.error("Error cargando niveles/periodos en Situación Final:", err);
        }
    }

    function onCambiarNivelSituacionFinal() {
        const nivel = document.getElementById('sit-sec-nivel')?.value;
        const selGrado = document.getElementById('sit-sec-grado');
        const selSeccion = document.getElementById('sit-sec-seccion');

        limpiarTablaSituacionFinal();
        selGrado.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selGrado.disabled = true;
        selSeccion.disabled = true;

        if (!nivel) return;

        const gradosUnicos = [...new Set(
            window.situacionFinalSecState.seccionesAnio
                .filter(s => s.nivel === nivel)
                .map(s => s.grado)
                .filter(Boolean)
        )].sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true }));

        selGrado.innerHTML = '<option value="">Seleccione Grado...</option>' +
            gradosUnicos.map(g => `<option value="${escaparHtmlDash(g)}">${escaparHtmlDash(g)}</option>`).join('');
        selGrado.disabled = false;
    }

    function onCambiarGradoSituacionFinal() {
        const nivel = document.getElementById('sit-sec-nivel')?.value;
        const grado = document.getElementById('sit-sec-grado')?.value;
        const selSeccion = document.getElementById('sit-sec-seccion');

        limpiarTablaSituacionFinal();
        selSeccion.innerHTML = '<option value="">Seleccione...</option>';
        selSeccion.disabled = true;

        if (!nivel || !grado) return;

        const seccionesFiltradas = window.situacionFinalSecState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado)
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesFiltradas.length === 0) {
            selSeccion.innerHTML = '<option value="">Sin secciones</option>';
            return;
        }

        selSeccion.innerHTML = `
            <option value="TODAS">Todas las secciones (${seccionesFiltradas.length})</option>
            ${seccionesFiltradas.map(s => `<option value="${s.id_sec}">Sección "${escaparHtmlDash(s.nombre_sec)}"</option>`).join('')}
        `;
        selSeccion.disabled = false;
    }

    async function generarTablaSituacionFinal() {
        const selAnio = document.getElementById('sit-sec-anio');
        const selNivel = document.getElementById('sit-sec-nivel');
        const selGrado = document.getElementById('sit-sec-grado');
        const selSeccion = document.getElementById('sit-sec-seccion');

        const idAnio = selAnio?.value;
        const nivel = selNivel?.value;
        const grado = selGrado?.value;
        const idSecSeleccionada = selSeccion?.value;

        if (!idAnio || !nivel || !grado || !idSecSeleccionada) {
            return alert("Por favor, seleccione Año Académico, Nivel, Grado y Sección.");
        }

        const periodoIV = window.situacionFinalSecState.periodoIV;
        if (!periodoIV) {
            return alert("No se encontró un IV Bimestre configurado para el año académico seleccionado.");
        }

        const esTodasSecciones = (idSecSeleccionada === 'TODAS');
        const seccionesObjetivo = window.situacionFinalSecState.seccionesAnio
            .filter(s => s.nivel === nivel && s.grado === grado && (esTodasSecciones || String(s.id_sec) === String(idSecSeleccionada)))
            .sort((a, b) => String(a.nombre_sec || '').localeCompare(String(b.nombre_sec || ''), 'es'));

        if (seccionesObjetivo.length === 0) {
            return alert("No se encontraron secciones válidas para los filtros seleccionados.");
        }

        const idsSecciones = seccionesObjetivo.map(s => s.id_sec);
        const mapaNombreSec = new Map(seccionesObjetivo.map(s => [String(s.id_sec), s.nombre_sec || '']));

        const contTabla = document.getElementById('sit-sec-tabla-contenedor');
        const emptyState = document.getElementById('sit-sec-empty-state');
        const thead = document.getElementById('thead-sit-sec');
        const tbody = document.getElementById('tbody-sit-sec');
        const elResumen = document.getElementById('sit-sec-resumen-bar');
        const btnPrint = document.getElementById('btn-imprimir-situacion-final');

        emptyState.style.display = 'none';
        contTabla.style.display = 'block';
        if (btnPrint) btnPrint.style.display = 'none';
        elResumen.innerHTML = '';
        thead.innerHTML = '';
        tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #475569; font-weight: 600;">Calculando Situación Final de los estudiantes...</td></tr>';

        try {
            const [resFusiones, resOrdenPDF, matriculas, asignaciones, resEscalas] = await Promise.all([
                supabaseClient
                    .from('config_fusiones')
                    .select('*')
                    .eq('id_anio', idAnio)
                    .order('id_fusion', { ascending: true }),
                supabaseClient
                    .from('config_orden_pdf')
                    .select('orden_elementos, elementos_ocultos')
                    .eq('id_anio', idAnio)
                    .maybeSingle(),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('matriculas')
                        .select('id_est, id_sec, estudiantes(id_est, apellido_paterno, apellido_materno, nombres, dni)')
                        .in('id_sec', idsSecciones)
                        .eq('estado', 'ACTIVO')
                        .order('id_est', { ascending: true })
                ),
                obtenerTodosRegistrosPaginados(() =>
                    supabaseClient
                        .from('cursos_asignados')
                        .select('id_asignacion, id_curso, id_sec, cursos(id_curso, nombre_curso)')
                        .in('id_sec', idsSecciones)
                        .eq('id_anio', idAnio)
                        .order('id_asignacion', { ascending: true })
                ),
                window.evalEscalasCalificacion && window.evalEscalasCalificacion.length > 0
                    ? Promise.resolve({ data: window.evalEscalasCalificacion })
                    : supabaseClient.from('escalas_calificacion').select('*').order('valor_decimal', { ascending: false })
            ]);

            if (resFusiones.error) throw resFusiones.error;
            if (resOrdenPDF.error) throw resOrdenPDF.error;
            if (resEscalas.error) throw resEscalas.error;

            window.evalEscalasCalificacion = resEscalas.data || [];

            const alumnos = (matriculas || []).map(m => {
                const est = m.estudiantes || {};
                const idEst = m.id_est || est.id_est;
                return {
                    id_est: String(idEst),
                    id_sec: String(m.id_sec),
                    nombre_sec: mapaNombreSec.get(String(m.id_sec)) || '',
                    dni: est.dni || '────────',
                    nombre_completo: `${est.apellido_paterno || ''} ${est.apellido_materno || ''}, ${est.nombres || ''}`.toUpperCase().trim()
                };
            }).sort((a, b) => {
                if (esTodasSecciones) {
                    const compSec = a.nombre_sec.localeCompare(b.nombre_sec, 'es');
                    if (compSec !== 0) return compSec;
                }
                return a.nombre_completo.localeCompare(b.nombre_completo, 'es');
            });

            if (alumnos.length === 0) {
                tbody.innerHTML = '<tr><td style="padding: 28px; text-align: center; color: #64748b; font-weight: 600;">No hay estudiantes con matrícula ACTIVA en la selección elegida.</td></tr>';
                return;
            }

            const idsCursosUnicos = [...new Set((asignaciones || []).map(a => a.id_curso).filter(Boolean))];
            const idsAsignaciones = (asignaciones || []).map(a => a.id_asignacion);
            const idsEstudiantes = alumnos.map(a => a.id_est);

            const [competencias, calificaciones] = await Promise.all([
                idsCursosUnicos.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('competencias')
                            .select('id_competencia, id_curso, descripcion_competencia')
                            .in('id_curso', idsCursosUnicos)
                            .order('id_competencia', { ascending: true })
                    )
                    : Promise.resolve([]),
                idsAsignaciones.length > 0 && idsEstudiantes.length > 0
                    ? obtenerTodosRegistrosPaginados(() =>
                        supabaseClient
                            .from('calificaciones')
                            .select('id_est, id_asignacion, id_competencia, id_escala')
                            .eq('id_periodo', periodoIV.id_periodo)
                            .in('id_asignacion', idsAsignaciones)
                            .in('id_est', idsEstudiantes)
                            .order('id_nota', { ascending: true })
                    )
                    : Promise.resolve([])
            ]);

            // Índices rápidos en memoria
            const asigPorSecYCurso = new Map();
            const cursosCatalogo = new Map();
            (asignaciones || []).forEach(a => {
                asigPorSecYCurso.set(`${a.id_sec}:${a.id_curso}`, String(a.id_asignacion));
                if (!cursosCatalogo.has(String(a.id_curso))) {
                    cursosCatalogo.set(String(a.id_curso), a.cursos?.nombre_curso || `Curso #${a.id_curso}`);
                }
            });

            const compsPorCurso = new Map();
            (competencias || []).forEach(c => {
                const k = String(c.id_curso);
                if (!compsPorCurso.has(k)) compsPorCurso.set(k, []);
                compsPorCurso.get(k).push(c);
            });

            const notasIndex = new Map();
            (calificaciones || []).forEach(n => {
                if (n.id_escala && String(n.id_escala).trim() !== '') {
                    notasIndex.set(`${n.id_est}:${n.id_asignacion}:${n.id_competencia}`, String(n.id_escala).trim().toUpperCase());
                }
            });

            // Reglas de fusión y orden/visibilidad del año seleccionado
            const reglasFusion = (resFusiones.data || []).map(item => ({
                id: item.id_fusion,
                nombre: item.nombre_fusion,
                cursosIds: (item.cursos_ids || []).map(Number),
                promediar: Boolean(item.promediar)
            }));

            const dbOrdenPDF = resOrdenPDF.data ? (resOrdenPDF.data.orden_elementos || []) : [];
            const dbOcultosPDF = resOrdenPDF.data ? (resOrdenPDF.data.elementos_ocultos || []) : [];

            const cursosEnFusiones = new Set();
            reglasFusion.forEach(r => r.cursosIds.forEach(cid => cursosEnFusiones.add(Number(cid))));

            const fusionesDisponibles = [];
            reglasFusion.forEach(regla => {
                if (regla.cursosIds.some(cid => cursosCatalogo.has(String(cid)))) {
                    fusionesDisponibles.push({ tipo: 'FUSION', id: regla.id, raw: regla });
                }
            });

            const cursosLibresDisponibles = [];
            cursosCatalogo.forEach((nombreCurso, idCursoStr) => {
                const idCursoNum = Number(idCursoStr);
                if (!cursosEnFusiones.has(idCursoNum)) {
                    cursosLibresDisponibles.push({
                        tipo: 'CURSO',
                        id: idCursoNum,
                        raw: { id_curso: idCursoNum, nombre_curso: nombreCurso }
                    });
                }
            });

            const itemsPlanificados = [];
            dbOrdenPDF.forEach(key => {
                const [tipo, idStr] = String(key).split(':');
                if (tipo === 'FUSION') {
                    const idx = fusionesDisponibles.findIndex(f => String(f.id) === idStr);
                    if (idx !== -1) { itemsPlanificados.push(fusionesDisponibles[idx]); fusionesDisponibles.splice(idx, 1); }
                } else if (tipo === 'CURSO') {
                    const idx = cursosLibresDisponibles.findIndex(c => String(c.id) === idStr);
                    if (idx !== -1) { itemsPlanificados.push(cursosLibresDisponibles[idx]); cursosLibresDisponibles.splice(idx, 1); }
                }
            });

            const ordenFinalAreas = itemsPlanificados.concat(fusionesDisponibles).concat(cursosLibresDisponibles);

            // Cabecera de tabla
            thead.innerHTML = `
                <tr style="background: #29438F; color: #ffffff; font-size: 0.76rem; text-transform: uppercase;">
                    <th style="padding: 10px 8px; width: 45px; text-align: center; border-right: 1px solid #3b82f6;">N°</th>
                    ${esTodasSecciones ? '<th style="padding: 10px 8px; width: 65px; text-align: center; border-right: 1px solid #3b82f6;">Sec.</th>' : ''}
                    <th style="padding: 10px 10px; width: 100px; text-align: center; border-right: 1px solid #3b82f6;">DNI</th>
                    <th style="padding: 10px 12px; min-width: 240px; text-align: left; border-right: 1px solid #3b82f6;">Apellidos y Nombres</th>
                    <th style="padding: 10px 12px; width: 210px; text-align: center; border-right: 1px solid #3b82f6;">Situación Final</th>
                    <th style="padding: 10px 12px; text-align: left;">Observación / Áreas a Recuperar</th>
                </tr>
            `;

            // Evaluar a cada estudiante
            let countPromovidos = 0;
            let countRecuperacion = 0;
            let countPermanece = 0;
            let countPendiente = 0;
            let filasHtml = '';

            alumnos.forEach((alumno, idx) => {
                const areasIVBimestre = [];

                ordenFinalAreas.forEach(item => {
                    const llaveVisibilidad = `${item.tipo}:${item.id}`;
                    if (dbOcultosPDF.includes(llaveVisibilidad)) return;

                    if (item.tipo === 'FUSION') {
                        const regla = item.raw;
                        const cursosPresentes = regla.cursosIds.filter(cid => asigPorSecYCurso.has(`${alumno.id_sec}:${cid}`));
                        if (cursosPresentes.length === 0) return;

                        const registroAreaIV = { nombreArea: regla.nombre, competencias: [] };

                        if (regla.promediar) {
                            const maxCompetencias = Math.max(
                                ...cursosPresentes.map(cid => (compsPorCurso.get(String(cid)) || []).length),
                                0
                            );
                            const compsPrioridad1 = compsPorCurso.get(String(regla.cursosIds[0])) || [];

                            for (let i = 0; i < maxCompetencias; i++) {
                                let descripcion = '';
                                if (compsPrioridad1[i]) {
                                    descripcion = compsPrioridad1[i].descripcion_competencia;
                                } else {
                                    for (const cid of cursosPresentes) {
                                        const listaC = compsPorCurso.get(String(cid)) || [];
                                        if (listaC[i]) { descripcion = listaC[i].descripcion_competencia; break; }
                                    }
                                    if (!descripcion) descripcion = `Competencia Consolidada N° ${i + 1}`;
                                }

                                let sumaDecimales = 0;
                                let contadorValidas = 0;

                                cursosPresentes.forEach(cid => {
                                    const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${cid}`);
                                    if (!idAsig) return;
                                    const compEspecifica = (compsPorCurso.get(String(cid)) || [])[i];
                                    if (!compEspecifica) return;

                                    const escalaLetra = notasIndex.get(`${alumno.id_est}:${idAsig}:${compEspecifica.id_competencia}`);
                                    if (escalaLetra) {
                                        const escalaObj = window.evalEscalasCalificacion.find(e => String(e.id_escala).toUpperCase() === escalaLetra);
                                        if (escalaObj && escalaObj.valor_decimal !== undefined && escalaObj.valor_decimal !== null) {
                                            sumaDecimales += Number(escalaObj.valor_decimal);
                                            contadorValidas++;
                                        }
                                    }
                                });

                                if (contadorValidas > 0) {
                                    const lit = calcularEscalaPorPromedioDecimal(sumaDecimales / contadorValidas);
                                    registroAreaIV.competencias.push({ descripcion, nota: lit });
                                }
                            }
                        } else {
                            cursosPresentes.forEach(cid => {
                                const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${cid}`);
                                const listaC = compsPorCurso.get(String(cid)) || [];
                                listaC.forEach(comp => {
                                    const nota = notasIndex.get(`${alumno.id_est}:${idAsig}:${comp.id_competencia}`);
                                    if (nota) {
                                        registroAreaIV.competencias.push({ descripcion: comp.descripcion_competencia, nota });
                                    }
                                });
                            });
                        }

                        areasIVBimestre.push(registroAreaIV);

                    } else if (item.tipo === 'CURSO') {
                        const cid = item.raw.id_curso;
                        const idAsig = asigPorSecYCurso.get(`${alumno.id_sec}:${cid}`);
                        if (!idAsig) return;

                        const listaC = compsPorCurso.get(String(cid)) || [];
                        const registroAreaIV = { nombreArea: item.raw.nombre_curso, competencias: [] };

                        listaC.forEach(comp => {
                            const nota = notasIndex.get(`${alumno.id_est}:${idAsig}:${comp.id_competencia}`);
                            if (nota) {
                                registroAreaIV.competencias.push({ descripcion: comp.descripcion_competencia, nota });
                            }
                        });

                        areasIVBimestre.push(registroAreaIV);
                    }
                });

                const sitFinal = calcularSituacionFinalMinedu(areasIVBimestre, nivel, grado);

                let badgeStyle = 'background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;';
                let clasePdfBadge = 'badge-pendiente';
                let observacionHtml = '—';

                if (sitFinal.tipo === 'PROMOVIDO') {
                    countPromovidos++;
                    badgeStyle = 'background: #dcfce7; color: #15803d; border: 1px solid #86efac;';
                    clasePdfBadge = 'badge-promovido';
                    observacionHtml = `<span style="color: #15803d; font-weight: 700;">${escaparHtmlDash(sitFinal.mensaje)}</span>`;
                } else if (sitFinal.tipo === 'RECUPERACION') {
                    countRecuperacion++;
                    badgeStyle = 'background: #fef3c7; color: #b45309; border: 1px solid #fcd34d;';
                    clasePdfBadge = 'badge-recuperacion';
                    const areasTxt = sitFinal.areasRecuperar.length > 0
                        ? sitFinal.areasRecuperar.map(a => escaparHtmlDash(a)).join(', ')
                        : 'Por definir';
                    observacionHtml = `<span style="color: #92400e;"><strong>Áreas a recuperar:</strong> ${areasTxt}</span>`;
                } else if (sitFinal.tipo === 'PERMANECE') {
                    countPermanece++;
                    badgeStyle = 'background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5;';
                    clasePdfBadge = 'badge-permanece';
                    observacionHtml = `<span style="color: #991b1b; font-weight: 600;">Repitencia de grado (Art. 5.1.3 / RVM 048-2024)</span>`;
                } else {
                    countPendiente++;
                    observacionHtml = `<span style="color: #64748b; font-style: italic;">${escaparHtmlDash(sitFinal.mensaje || 'Sin notas en IV Bimestre')}</span>`;
                }

                const bgFila = idx % 2 === 0 ? '#ffffff' : '#f8fafc';

                filasHtml += `
                    <tr style="background: ${bgFila}; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 8px 6px; text-align: center; font-weight: 700; color: #64748b; border-right: 1px solid #f1f5f9;">${idx + 1}</td>
                        ${esTodasSecciones ? `<td style="padding: 8px 6px; text-align: center; font-weight: 700; color: #0284c7; border-right: 1px solid #f1f5f9;">"${escaparHtmlDash(alumno.nombre_sec)}"</td>` : ''}
                        <td style="padding: 8px 10px; text-align: center; color: #475569; font-weight: 600; border-right: 1px solid #f1f5f9;">${escaparHtmlDash(alumno.dni)}</td>
                        <td style="padding: 8px 12px; font-weight: 600; color: #1e293b; border-right: 1px solid #f1f5f9;">${escaparHtmlDash(alumno.nombre_completo)}</td>
                        <td style="padding: 8px 10px; text-align: center; border-right: 1px solid #f1f5f9;">
                            <span class="${clasePdfBadge}" style="${badgeStyle} display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 0.72rem; font-weight: 800; letter-spacing: 0.3px;">
                                ${escaparHtmlDash(sitFinal.estado)}
                            </span>
                        </td>
                        <td style="padding: 8px 12px; font-size: 0.8rem; line-height: 1.35;">${observacionHtml}</td>
                    </tr>
                `;
            });

            tbody.innerHTML = filasHtml;

            // Barra de resumen estadístico
            const textoAnio = selAnio.options[selAnio.selectedIndex]?.text || '';
            const textoSeccion = selSeccion.options[selSeccion.selectedIndex]?.text || '';
            const codigoModular = (nivel === 'Primaria') ? '1662360' : '1518554';

            elResumen.innerHTML = `
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 10px;">
                    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 10px; text-align: center;">
                        <div style="font-size: 0.7rem; font-weight: 700; color: #1e3a8a; text-transform: uppercase;">Total Estudiantes</div>
                        <div style="font-size: 1.35rem; font-weight: 800; color: #1e3a8a;">${alumnos.length}</div>
                    </div>
                    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 10px; text-align: center;">
                        <div style="font-size: 0.7rem; font-weight: 700; color: #15803d; text-transform: uppercase;">Promovidos</div>
                        <div style="font-size: 1.35rem; font-weight: 800; color: #15803d;">${countPromovidos}</div>
                    </div>
                    <div style="background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px; text-align: center;">
                        <div style="font-size: 0.7rem; font-weight: 700; color: #b45309; text-transform: uppercase;">Requieren Recuperación</div>
                        <div style="font-size: 1.35rem; font-weight: 800; color: #b45309;">${countRecuperacion}</div>
                    </div>
                    <div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 10px; text-align: center;">
                        <div style="font-size: 0.7rem; font-weight: 700; color: #b91c1c; text-transform: uppercase;">Permanecen en el Grado</div>
                        <div style="font-size: 1.35rem; font-weight: 800; color: #b91c1c;">${countPermanece}</div>
                    </div>
                </div>
            `;

            // Plantilla lista para descarga/impresión en PDF (A4 Vertical)
            window.situacionFinalSecState.ultimoHtmlPrint = `
                <html>
                <head>
                    <meta charset="UTF-8">
                    <title>Situación Final - ${escaparHtmlDash(nivel)} ${escaparHtmlDash(grado)}</title>
                    <style>
                        @import url('https://fonts.googleapis.com/css2?family=Anek+Latin:wght@400;600;700;800&display=swap');
                        @page { size: A4 portrait; margin: 12mm; }
                        body { font-family: 'Anek Latin', sans-serif; color: #1e293b; margin: 0; font-size: 8.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                        .ie-header { display: flex; align-items: center; gap: 14px; margin-bottom: 10px; }
                        .ie-logo { width: 62px; height: 62px; object-fit: contain; mix-blend-mode: multiply; }
                        .ie-title h2 { margin: 0; font-size: 11.5pt; color: #29438F; text-transform: uppercase; }
                        .ie-title p { margin: 2px 0 0 0; font-size: 8pt; color: #64748b; font-weight: 600; }
                        .doc-banner { background: #29438F; color: #ffffff; text-align: center; font-weight: 700; font-size: 10pt; padding: 6px; border-radius: 6px; text-transform: uppercase; margin-bottom: 10px; }
                        .meta-bar { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 7px 12px; font-size: 8pt; font-weight: 700; color: #1e3a8a; margin-bottom: 10px; }
                        .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
                        .kpi-box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px; text-align: center; background: #f8fafc; }
                        .kpi-box strong { display: block; font-size: 11pt; }
                        table { width: 100%; border-collapse: collapse; font-size: 7.8pt; }
                        th { background: #29438F !important; color: #ffffff !important; padding: 6px 5px; border: 1px solid #1e3a8a; text-transform: uppercase; }
                        td { padding: 4px 6px; border: 1px solid #cbd5e1; vertical-align: middle; }
                        .badge-promovido { background: #dcfce7 !important; color: #15803d !important; border: 1px solid #86efac; padding: 2px 7px; border-radius: 999px; font-weight: 800; font-size: 7pt; }
                        .badge-recuperacion { background: #fef3c7 !important; color: #b45309 !important; border: 1px solid #fcd34d; padding: 2px 7px; border-radius: 999px; font-weight: 800; font-size: 7pt; }
                        .badge-permanece { background: #fee2e2 !important; color: #b91c1c !important; border: 1px solid #fca5a5; padding: 2px 7px; border-radius: 999px; font-weight: 800; font-size: 7pt; }
                        .badge-pendiente { background: #f1f5f9 !important; color: #475569 !important; border: 1px solid #cbd5e1; padding: 2px 7px; border-radius: 999px; font-weight: 800; font-size: 7pt; }
                        .seal-box { margin-top: 24px; display: flex; justify-content: flex-end; }
                        .seal-box img { width: 145px; height: auto; mix-blend-mode: multiply; }
                    </style>
                </head>
                <body>
                    <div class="ie-header">
                        <img src="https://i.postimg.cc/Z5zvmYcM/logo-Newton-ticket-PDF.jpg" class="ie-logo" alt="Insignia">
                        <div class="ie-title" style="flex: 1;">
                            <h2>I.E.P. Ciencias Aplicadas Sir Isaac Newton</h2>
                            <p>Mollendo • Islay • Arequipa — Código Modular: ${codigoModular}</p>
                        </div>
                    </div>
                    <div class="doc-banner">Cuadro Oficial de Situación Final de los Estudiantes</div>
                    <div class="meta-bar">
                        <span>AÑO ACADÉMICO: ${escaparHtmlDash(textoAnio)}</span>
                        <span>NIVEL: ${escaparHtmlDash(nivel.toUpperCase())}</span>
                        <span>GRADO: ${escaparHtmlDash(grado.toUpperCase())}</span>
                        <span>${escaparHtmlDash(textoSeccion.toUpperCase())}</span>
                    </div>
                    <div class="kpi-row">
                        <div class="kpi-box"><span>TOTAL</span><strong>${alumnos.length}</strong></div>
                        <div class="kpi-box" style="background:#f0fdf4; border-color:#bbf7d0; color:#15803d;"><span>PROMOVIDOS</span><strong>${countPromovidos}</strong></div>
                        <div class="kpi-box" style="background:#fffbeb; border-color:#fde68a; color:#b45309;"><span>RECUPERACIÓN</span><strong>${countRecuperacion}</strong></div>
                        <div class="kpi-box" style="background:#fef2f2; border-color:#fecaca; color:#b91c1c;"><span>PERMANECEN</span><strong>${countPermanece}</strong></div>
                    </div>
                    <table>
                        <thead>${thead.innerHTML}</thead>
                        <tbody>${tbody.innerHTML}</tbody>
                    </table>
                    <div class="seal-box">
                        <img src="https://i.postimg.cc/nz5Tbf91/firma-y-sello-direccion.jpg" alt="Sello Dirección">
                    </div>
                </body>
                </html>
            `;

            if (btnPrint) btnPrint.style.display = 'inline-flex';

        } catch (err) {
            console.error("Error generando tabla de Situación Final:", err);
            tbody.innerHTML = `<tr><td style="padding: 24px; text-align: center; color: #dc2626; font-weight: 600;">Error al calcular la Situación Final: ${escaparHtmlDash(err.message)}</td></tr>`;
        }
    }

    function imprimirSituacionFinalPDF() {
        if (!window.situacionFinalSecState.ultimoHtmlPrint) {
            return alert("Primero genere el cuadro de Situación Final.");
        }
        const v = window.open('', '_blank');
        v.document.write(window.situacionFinalSecState.ultimoHtmlPrint);
        v.document.close();
        v.onload = () => v.print();
    }