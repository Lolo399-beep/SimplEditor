/* ==========================================================================
   ARCHIVO: main.js
   PROPÓSITO: Motor completo del editor de video no lineal (NLE) en el navegador.
   FUNCIONALIDADES PRINCIPALES:
     1. Gestión de proyectos (crear, renombrar, buscar, miniatura, borrar).
     2. Historial completo de Deshacer / Rehacer (Undo / Redo) mediante instantáneas JSON.
     3. Línea de tiempo multipista con jerarquía de capas, bloqueo, silencio y estiramiento.
     4. Importación y renderizado de Video, Imagen, Audio (con oscilograma) y Texto.
     5. Compositor gráfico en Canvas 2D: Chroma Key (verde, azul, cuadros), filtros
        preestablecidos, ajustes avanzados (luz, color, HSL, viñeta, grano, enfoque),
        transformaciones espaciales (mover, escalar, rotar con punto de eje/pivote)
        y animaciones estilo PowerPoint (Entrada, Salida, Énfasis).
     6. Herramientas de edición por selección de área: Modo Recortes, Modo Color
        y Zona de Audio.
     7. Recorte manual de imágenes con herramienta Pluma / Lazo poligonal (normal e invertido).
     8. Procesamiento de audio DSP en tiempo real con Web Audio API (EQ de 3 bandas,
        filtros HPF/LPF, compresor, limitador, puerta de ruido, reverb, delay, pan,
        fundidos fade-in/out/crossfade, velocidad y tono).
     9. Exportación en tiempo real con MediaRecorder + remuxer MP4 propio (fragmentedMp4ToMp4)
        para garantizar duración exacta y compatibilidad en reproductores.
    10. Persistencia automática total en IndexedDB (sobrevive a recargas y cierres).
   ========================================================================== */

// --- Constantes del editor ---
const PX_PER_SEC = 40;          // Escala de la línea de tiempo (px por segundo)
const THUMB_H = 58;             // Alto del filmstrip (alto de la fila - bordes)
const MAX_THUMB_W = 16000;      // Límite de ancho del canvas de miniaturas
const PREVIEW_W = 640;          // Resolución interna de la vista previa
const PREVIEW_H = 360;          // (bájala a 480x270 si va lento)
const DRIFT_TOLERANCE = 0.35;   // Segundos de desfase permitidos antes de re-sincronizar un video
const EPS = 0.001;
// Sincronía audio / imagen: segundos que se retrasa la IMAGEN para igualarla al audio
const AV_DELAY_PREVIEW = 0.2;   // al reproducir en el editor
const AV_DELAY_EXPORT = 0.2;    // en el video exportado
const FRAME_CAPTURE_MS = 30;    // cada cuánto se guarda un cuadro del retraso (~33 fps)

// Velocidad de reproducción (multiplicador que se escribe junto a los botones de reproducción)
const SPEED_MIN = 0.25;         // Más lento: 0.25 = cuatro veces más lento
const SPEED_MAX = 4;            // Más rápido: 4 = cuatro veces más rápido (fuera de 0.25–4 el navegador puede silenciar el audio)

// Audios (oscilogramas)
const AUDIO_DEFAULT_COLOR = '#02f7c2';  // Color inicial del oscilograma (se cambia con clic derecho > Cambiar color)
const PEAKS_PER_SEC = PX_PER_SEC;       // Columnas del oscilograma por segundo de audio
const PEAKS_DECODE_RATE = 8000;         // Hz a los que se decodifica SOLO para dibujar la onda (ahorra RAM)
const AUDIO_EXT = /\.(mp3|wav|wave|ogg|oga|opus|m4a|aac|flac|aif|aiff|amr)$/i;

// Textos (se insertan con el botón "Insertar texto")
const TEXT_SS = 2;                 // El texto se dibuja al doble de resolución y se reduce: se ve nítido al escalarlo
const TEXT_MAX_SURFACE = 4096;     // Límite de tamaño (px) del lienzo de un texto
const TEXT_MIN_SIZE = 8;           // Tamaño de letra mínimo (px, sobre una vista previa de 360 px de alto)
const TEXT_MAX_SIZE = 400;         // Tamaño de letra máximo
const TEXT_DEFAULTS = {
    text: 'Texto', font: 'Arial, Helvetica, sans-serif', size: 48, color: '#ffffff',
    bold: false, italic: false, hl: false, hlColor: '#000000', align: 'center'
};
// [nombre que se ve, valor CSS]. Son tipografías que trae Windows; si falta una, el navegador usa la siguiente de la lista
const TEXT_FONTS = [
    ['Arial', 'Arial, Helvetica, sans-serif'],
    ['Arial Black', '"Arial Black", Arial, sans-serif'],
    ['Impact', 'Impact, "Arial Narrow", sans-serif'],
    ['Verdana', 'Verdana, Geneva, sans-serif'],
    ['Tahoma', 'Tahoma, Geneva, sans-serif'],
    ['Trebuchet MS', '"Trebuchet MS", sans-serif'],
    ['Segoe UI', '"Segoe UI", sans-serif'],
    ['Georgia', 'Georgia, serif'],
    ['Times New Roman', '"Times New Roman", Times, serif'],
    ['Palatino', '"Palatino Linotype", Palatino, serif'],
    ['Courier New', '"Courier New", monospace'],
    ['Lucida Console', '"Lucida Console", monospace'],
    ['Comic Sans MS', '"Comic Sans MS", cursive'],
    ['Brush Script', '"Brush Script MT", cursive']
];

// Ajustes del chroma key
const CHROMA_MIN_DIFF = 20;    // Diferencia mínima entre el canal clave y los demás
const CHROMA_K1 = 0.22;         // Por debajo: opaco. Entre K1 y K2: semitransparente
const CHROMA_K2 = 0.5;          // Por encima: totalmente transparente

// --- Elementos del DOM ---
const grid = document.getElementById('projectGrid');
const addBtn = document.getElementById('addProjectBtn');

const mainView = document.getElementById('mainView');
const projectDetailView = document.getElementById('projectDetailView');
const currentProjectTitle = document.getElementById('currentProjectTitle');
const backBtn = document.getElementById('backBtn');
const addRowBtn = document.getElementById('addRowBtn');
const rowsContainer = document.getElementById('rowsContainer');
const ruler = document.getElementById('ruler');
const playhead = document.getElementById('playhead');
const timeDisplay = document.getElementById('timeDisplay');

const importBtn = document.getElementById('importBtn');
const fileInput = document.getElementById('fileInput');
const addTextBtn = document.getElementById('addTextBtn');

const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');

const previewCanvas = document.getElementById('previewCanvas');
const videoPlayerContainer = document.getElementById('videoPlayerContainer');
const playBtn = document.getElementById('playBtn');
const pauseBtn = document.getElementById('pauseBtn');
const replayBtn = document.getElementById('replayBtn');
const speedBtn = document.getElementById('speedBtn');
const speedInput = document.getElementById('speedInput');
const volumeBtn = document.getElementById('volumeBtn');
const volumeSlider = document.getElementById('volumeSlider');
const fullscreenBtn = document.getElementById('fullscreenBtn');

// Controles extra que solo se ven en pantalla completa
const fsPlayBtn = document.getElementById('fsPlayBtn');
const fsTime = document.getElementById('fsTime');
const fsSeek = document.getElementById('fsSeek');
const fsSeekFill = document.getElementById('fsSeekFill');
const fsSeekThumb = document.getElementById('fsSeekThumb');
const fsSeekTip = document.getElementById('fsSeekTip');
const fsSeekCanvas = document.getElementById('fsSeekCanvas');
const fsSeekCtx = fsSeekCanvas ? fsSeekCanvas.getContext('2d') : null;
const fsSeekTipTime = document.getElementById('fsSeekTipTime');

// --- Estado ---
let projects = {};
let currentProjectId = null;
let projectCount = 0;
let draggedRow = null;
let clipSeq = 0;

const currentProject = () => projects[currentProjectId];

// Reloj de la línea de tiempo
const clock = { t: 0, playing: false, last: 0, raf: 0 };
let masterVolume = 1;
let masterMuted = false;
let playbackSpeed = 1;     // Multiplicador de velocidad (1 = normal). Se guarda en cada proyecto y también se aplica al exportar
let renderQueued = false;

// Modo recortes
let trimMode = false;       // true mientras el modo recortes está activo (la línea de tiempo queda inmóvil)
let filterMode = false;     // true mientras el Modo color está activo
let trimBusy = false;       // true mientras se aplica un corte
let renderFrozen = false;   // true mientras se prepara un corte: la vista previa conserva su último cuadro

// Exportación y audio (Web Audio permite mezclar el sonido de los clips dentro del archivo exportado)
let exporting = false;     // true mientras se graba el video
let audioCtx = null;       // Contexto de audio (se crea al exportar, dentro de un clic del usuario)
let speakerGain = null;    // Salida a los parlantes (volumen general; en 0 mientras se exporta)

// =====================================================================
//  Sistema Undo / Redo
// =====================================================================
let undoStack = [];
let redoStack = [];

// Serializa las filas y los clips que contienen
/**
 * Convierte todas las filas y clips actuales de la línea de tiempo en un arreglo
 * de objetos planos listos para guardarse en el historial Undo/Redo o en IndexedDB.
 */
function serializeRows() {
    return Array.from(rowsContainer.children).map(row => ({
        muted: row.classList.contains('muted'),
        locked: row.classList.contains('locked'),
        movable: row.classList.contains('movable'),
        clips: Array.from(row.children)
            .filter(el => el._clip)
            .map(el => ({
                id: el._clip.id,
                start: el._clip.start,
                type: el._clip.type || 'video',
                chroma: el._clip.chroma || 'none',
                filterType: el._clip.filterType || 'none',     // << NUEVO
                intensity: el._clip.intensity ?? 100,           // Intensidad del filtro preestablecido
                adjustments: getClipAdjustments(el._clip),
                color: el._clip.color,
                srcStart: el._clip.srcStart || 0,
                duration: el._clip.duration,
                muted: !!el._clip.muted,
                volume: el._clip.volume ?? 1,
                locked: !!el._clip.locked,
                tf: el._clip.tf ? { ...el._clip.tf } : null,
                cropMaskSaved: el._clip.cropMaskSaved ? el._clip.cropMaskSaved.map(poly => poly.map(p => ({ ...p }))) : null,
                txt: el._clip.txt ? { ...el._clip.txt } : undefined   // Textos: contenido y formato
            }))
    }));
}

/**
 * Guarda una instantánea del estado actual de la línea de tiempo en la pila de Deshacer (undoStack).
 */
function recordState() {
    if (!currentProjectId || !projects[currentProjectId]) return;

    const state = {
        rowsWidth: rowsContainer.style.width || '500px',
        rows: serializeRows()
    };

    undoStack.push(JSON.stringify(state));
    redoStack = []; // Limpiar rehacer cuando se realiza una nueva acción
}

/**
 * Revierte la última acción realizada en el editor restaurando el estado previo de undoStack.
 */
function undo() {
    if (trimBusy || undoStack.length <= 1) return; // Mantener al menos el estado inicial

    const currentState = undoStack.pop();
    redoStack.push(currentState);

    applyState(JSON.parse(undoStack[undoStack.length - 1]));
}

/**
 * Vuelve a aplicar una acción previamente deshecha desde redoStack.
 */
function redo() {
    if (trimBusy || redoStack.length === 0) return;

    const nextState = redoStack.pop();
    undoStack.push(nextState);

    applyState(JSON.parse(nextState));
}

function applyState(state) {
    setTimelineWidth(parseInt(state.rowsWidth, 10) || 500);
    rowsContainer.innerHTML = '';
    buildRows(state.rows, currentProject());
    saveCurrentProjectRows();
    refreshPreview();
}

// Guarda en el proyecto y registra un paso de historial
function commit() {
    saveCurrentProjectRows();
    recordState();
}

// Atajos de teclado
document.addEventListener('keydown', (e) => {
    if (!currentProjectId || exporting) return; // Solo dentro de un proyecto (y no mientras se exporta)

    // Esc sale del modo recortes o Modo color
    if (e.key === 'Escape' && (trimMode || filterMode)) {
        e.preventDefault();
        exitTrimMode();
        exitFilterMode();
        return;
    }

    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
    } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        redo();
    } else if (e.code === 'Space' && !/INPUT|TEXTAREA|BUTTON/.test(e.target.tagName)) {
        e.preventDefault();
        if (clock.playing) pause(); else play();
    }
});

undoBtn.addEventListener('click', undo);
redoBtn.addEventListener('click', redo);

// =====================================================================
//  Navegación
// =====================================================================
/**
 * Cierra el editor activo, detiene la reproducción, guarda cambios y regresa a la galería de proyectos.
 */
function showMainView(pushToHistory = true) {
    closeTextPopup();
    exitTrimMode();
    exitFilterMode();
    stopPlayback();
    saveCurrentProjectRows();

    currentProjectId = null;
    projectDetailView.classList.add('hidden');
    mainView.classList.remove('hidden');

    if (pushToHistory && location.hash !== '') {
        history.pushState({ view: 'main' }, '', window.location.pathname);
    }
}

/**
 * Abre un proyecto específico en el editor, carga sus pistas/clips y reinicia el reloj y el historial.
 */
function openProjectView(projectId, pushToHistory = true) {
    currentProjectId = projectId;
    const project = projects[projectId];

    currentProjectTitle.textContent = project.name || 'Sin título';

    // Reiniciar historial y reloj para el proyecto actual
    undoStack = [];
    redoStack = [];
    clock.t = 0;
    clock.playing = false;

    loadProjectRows(project);
    recordState(); // Estado inicial
    setPlaybackSpeed(project.speed || 1, false); // Cada proyecto recuerda su propia velocidad

    mainView.classList.add('hidden');
    projectDetailView.classList.remove('hidden');

    refreshPreview();

    if (pushToHistory) {
        history.pushState({ view: 'project', id: projectId }, `#project-${projectId}`);
    }
}

backBtn.addEventListener('click', () => {
    showMainView(true);
});

window.addEventListener('popstate', (e) => {
    if (e.state && e.state.view === 'project') {
        openProjectView(e.state.id, false);
    } else {
        showMainView(false);
    }
});

// =====================================================================
//  Proyectos
// =====================================================================
addBtn.addEventListener('click', () => {
    projectCount++;
    const id = `proj_${Date.now()}`;

    projects[id] = {
        id: id,
        name: `Proyecto ${projectCount}`,
        rowsWidth: '500px',
        rowsData: [],
        clips: {}          // Medios importados (videos e imágenes): id -> clip
    };

    const card = document.createElement('div');
    card.className = 'project-card';

    const box = document.createElement('div');
    box.className = 'project-box';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'project-name';
    input.value = projects[id].name;

    input.addEventListener('input', () => {
        projects[id].name = input.value;
    });

    box.addEventListener('click', () => {
        openProjectView(id, true);
    });

    input.addEventListener('click', (e) => {
        e.stopPropagation();
    });

    box.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showProjectContextMenu(e.clientX, e.clientY, id, card);
    });

    card.appendChild(box);
    card.appendChild(input);
    grid.appendChild(card);
});

// =====================================================================
//  Filas por proyecto
// =====================================================================
function saveCurrentProjectRows() {
    if (!currentProjectId || !projects[currentProjectId]) return;

    projects[currentProjectId].rowsWidth = rowsContainer.style.width || '500px';
    projects[currentProjectId].rowsData = serializeRows();
}

function loadProjectRows(project) {
    rowsContainer.innerHTML = '';
    setTimelineWidth(parseInt(project.rowsWidth, 10) || 500);
    buildRows(project.rowsData, project);
}

// Reconstruye filas y clips a partir de datos guardados
function buildRows(rowsData, project) {
    (rowsData || []).forEach(data => {
        const row = createRowElement();
        if (data.muted) row.classList.add('muted');
        if (data.locked) row.classList.add('locked');
        if (data.movable) row.classList.add('movable');

        (data.clips || []).forEach(c => {
            const clip = project.clips[c.id];
            if (!clip) return;
            clip.start = c.start;
            if (c.chroma != null) clip.chroma = c.chroma;
            if (c.filterType != null) clip.filterType = c.filterType;
            if (c.intensity != null) clip.intensity = c.intensity;
            clip.adjustments = { ...ADJUSTMENT_DEFAULTS, ...(c.adjustments || {}), hslColors: [...((c.adjustments && c.adjustments.hslColors) || [])] };
            if (c.color != null) clip.color = c.color;
            if (c.srcStart != null) clip.srcStart = c.srcStart;
            if (c.duration != null) clip.duration = c.duration;
            clip.muted = !!c.muted;
            if (c.volume != null) clip.volume = c.volume;
            clip.locked = !!c.locked;
            clip.tf = c.tf ? { ...c.tf } : null;
            clip.cropMaskSaved = c.cropMaskSaved ? c.cropMaskSaved.map(poly => poly.map(p => ({ ...p }))) : null;
            if (clip.type === 'image') rebuildImageCropSurface(clip);
            if (c.txt) clip.txt = { ...c.txt };
            placeClip(row, clip);
            drawClipFilmstrip(clip, true);
        });
    });
}

addRowBtn.addEventListener('click', () => {
    if (!currentProjectId) return;
    createRowElement();
    commit();
});

/**
 * Crea una nueva pista (fila) en la línea de tiempo con agarradera de reordenamiento,
 * manillas laterales de estiramiento y menú contextual propio.
 */
function createRowElement(atTop = false) {
    const row = document.createElement('div');
    row.className = 'row-item';

    // Agarradera para reordenar la fila (cambia la jerarquía de capas)
    const grip = document.createElement('div');
    grip.className = 'row-grip';
    grip.title = 'Arrastra para cambiar la jerarquía (arriba = por encima)';
    grip.textContent = '⋮⋮';
    grip.addEventListener('mousedown', () => { if (trimMode || filterMode) return; row.draggable = true; });
    grip.addEventListener('mouseup', () => { row.draggable = false; });

    const handleLeft = document.createElement('div');
    handleLeft.className = 'row-handle left';

    const handleRight = document.createElement('div');
    handleRight.className = 'row-handle right';

    row.appendChild(grip);
    row.appendChild(handleLeft);
    row.appendChild(handleRight);

    row.addEventListener('dragstart', (e) => {
        draggedRow = row;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', 'row');
        setTimeout(() => row.classList.add('dragging'), 0);
    });

    row.addEventListener('dragend', () => {
        row.draggable = false;
        row.classList.remove('dragging');
        draggedRow = null;
        commit();
        refreshPreview();
    });

    row.addEventListener('dragover', (e) => {
        if (!draggedRow) return;
        e.preventDefault();
        const targetRow = e.target.closest('.row-item');
        if (targetRow && targetRow !== draggedRow) {
            const rect = targetRow.getBoundingClientRect();
            const midpoint = rect.top + rect.height / 2;
            if (e.clientY < midpoint) {
                rowsContainer.insertBefore(draggedRow, targetRow);
            } else {
                rowsContainer.insertBefore(draggedRow, targetRow.nextSibling);
            }
        }
    });

    row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showContextMenu(e.clientX, e.clientY, row);
    });

    setupResizeHandlers(handleLeft, handleRight);

    if (atTop) {
        rowsContainer.insertBefore(row, rowsContainer.firstChild);
    } else {
        rowsContainer.appendChild(row);
    }
    return row;
}

// Redimensionamiento de la línea de tiempo (Estiramiento y Acortamiento)
function setupResizeHandlers(leftHandle, rightHandle) {
    const initResize = (e, direction) => {
        if (trimMode || filterMode) return; // En modo recortes o filtros la línea de tiempo no se mueve ni se estira
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = rowsContainer.offsetWidth;

        const onMouseMove = (moveEvent) => {
            const deltaX = moveEvent.clientX - startX;
            const newWidth = direction === 'right' ? startWidth + deltaX : startWidth - deltaX;
            const minWidth = Math.ceil(contentEnd() * PX_PER_SEC) + 20; // No cortar clips

            if (newWidth > 100) {
                setTimelineWidth(Math.max(newWidth, minWidth));
            }
        };

        const onMouseUp = () => {
            commit(); // Registra el cambio de estiramiento/acortamiento en el historial
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    };

    leftHandle.addEventListener('mousedown', (e) => initResize(e, 'left'));
    rightHandle.addEventListener('mousedown', (e) => initResize(e, 'right'));
}

// =====================================================================
//  Ancho de la línea de tiempo y regla
// =====================================================================
let timelineWidthPx = 500; // Ancho actual de la tabla (el cabezal nunca pasa de aquí)

// Segundo máximo al que puede llegar el cabezal = final de la tabla
function timelineSeconds() {
    return timelineWidthPx / PX_PER_SEC;
}

/**
 * Ajusta el ancho total en píxeles de la línea de tiempo y redibuja la regla superior de segundos.
 */
function setTimelineWidth(px) {
    px = Math.max(100, Math.round(px));
    timelineWidthPx = px;
    rowsContainer.style.width = `${px}px`;
    ruler.style.width = `${px}px`;
    renderRuler(px);

    // Si se acortó la tabla y el cabezal quedó afuera, lo trae hasta el nuevo final
    if (clock.t > timelineSeconds()) {
        clock.t = timelineSeconds();
        if (clock.playing) clock.last = performance.now();
        refreshPreview();
    }
}

function renderRuler(px) {
    const secs = Math.ceil(px / PX_PER_SEC);
    let html = '';
    for (let s = 0; s <= secs; s++) {
        const major = s % 5 === 0;
        const label = major ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
        html += `<span class="tick${major ? ' major' : ''}" data-label="${label}" style="left:${s * PX_PER_SEC + 1}px"></span>`;
    }
    ruler.innerHTML = html;
}

// Amplía la línea de tiempo si algún clip se sale por la derecha
function fitTimeline() {
    const needed = Math.ceil(contentEnd() * PX_PER_SEC) + 20;
    if (needed > rowsContainer.offsetWidth) setTimelineWidth(needed);
}

// Click / arrastre sobre la regla para moverse en el tiempo
ruler.addEventListener('pointerdown', (e) => {
    if (!currentProjectId || trimMode || filterMode) return; // En modo recortes o filtros el cabezal no se mueve
    e.preventDefault();

    const seekTo = (ev) => {
        const rect = ruler.getBoundingClientRect();
        seek((ev.clientX - rect.left - 1) / PX_PER_SEC);
    };
    const onUp = () => {
        window.removeEventListener('pointermove', seekTo);
        window.removeEventListener('pointerup', onUp);
    };

    seekTo(e);
    window.addEventListener('pointermove', seekTo);
    window.addEventListener('pointerup', onUp);
});

// =====================================================================
//  Menús contextuales
// =====================================================================
const menus = [];

function createMenu(html) {
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.innerHTML = html;
    document.body.appendChild(menu);
    menus.push(menu);
    return menu;
}

function hideMenus() {
    menus.forEach(m => { m.style.display = 'none'; });
}

function openMenu(menu, x, y) {
    hideMenus();
    menu.style.display = 'block';
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    menu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - w - 4))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - h - 4))}px`;
}

document.addEventListener('click', hideMenus);

// --- Menú de filas ---
const contextMenu = createMenu(`
    <div class="context-menu-item" id="muteRowOption">Silenciar</div>
    <div class="context-menu-item" id="unmuteRowOption">Sonorizar</div>
    <div class="context-menu-item" id="lockRowOption">Bloquear</div>
    <div class="context-menu-item" id="moveRowOption">Habilitar desplazamiento</div>
    <div class="context-menu-item" id="trimModeOption">Modo recortes</div>
    <div class="context-menu-item" id="filterModeOption">Modo color</div>
    <div class="context-menu-item danger" id="deleteRowOption">Borrar</div>
`);

let rowTarget = null;

function showContextMenu(x, y, row) {
    if (trimBusy) return;
    rowTarget = row;

    const muted = row.classList.contains('muted');
    document.getElementById('muteRowOption').style.display = muted ? 'none' : 'block';
    document.getElementById('unmuteRowOption').style.display = muted ? 'block' : 'none';
    document.getElementById('lockRowOption').textContent =
        row.classList.contains('locked') ? 'Desbloquear' : 'Bloquear';
    document.getElementById('moveRowOption').textContent =
        row.classList.contains('movable') ? 'Deshabilitar desplazamiento' : 'Habilitar desplazamiento';
    document.getElementById('trimModeOption').textContent =
        trimMode ? 'Salir del modo recortes' : 'Modo recortes';
    document.getElementById('filterModeOption').textContent =
        filterMode ? 'Salir del modo color' : 'Modo color';

    openMenu(contextMenu, x, y);
}

document.getElementById('muteRowOption').addEventListener('click', () => {
    if (rowTarget) {
        rowTarget.classList.add('muted');
        commit();
        refreshPreview();
    }
});

document.getElementById('unmuteRowOption').addEventListener('click', () => {
    if (rowTarget) {
        rowTarget.classList.remove('muted');
        commit();
        refreshPreview();
    }
});

document.getElementById('lockRowOption').addEventListener('click', () => {
    if (rowTarget) {
        rowTarget.classList.toggle('locked');
        commit();
    }
});

document.getElementById('deleteRowOption').addEventListener('click', () => {
    if (rowTarget) {
        rowTarget.remove();
        rowTarget = null;
        commit(); // Permite recuperar la fila eliminada con Ctrl+Z
        refreshPreview();
    }
});

document.getElementById('trimModeOption').addEventListener('click', () => {
    toggleTrimMode();
});

document.getElementById('filterModeOption').addEventListener('click', () => {
    toggleFilterMode();
});

// "Habilitar / Deshabilitar desplazamiento": las capas de esta fila se pueden mover, escalar y girar
// en la pantalla completa de la vista previa
document.getElementById('moveRowOption').addEventListener('click', () => {
    if (rowTarget) {
        rowTarget.classList.toggle('movable');
        commit();
        updateTransformOverlay();
    }
});

// --- Menú de proyectos ---
const projectContextMenu = createMenu(`
    <div class="context-menu-item" id="setThumbOption">Poner miniatura</div>
    <div class="context-menu-item" id="removeThumbOption">Quitar miniatura</div>
    <div class="context-menu-item danger" id="deleteProjectOption">Borrar proyecto</div>
`);

let projectToDeleteId = null;
let cardToDelete = null;

// Selector de archivos (oculto) para elegir la miniatura
const thumbInput = document.createElement('input');
thumbInput.type = 'file';
thumbInput.accept = 'image/*';
thumbInput.hidden = true;
document.body.appendChild(thumbInput);

let thumbTargetId = null;    // Proyecto al que se le está poniendo la miniatura
let thumbTargetBox = null;   // Su cuadrado en la vista principal

function showProjectContextMenu(x, y, projectId, cardElement) {
    projectToDeleteId = projectId;
    cardToDelete = cardElement;
    // "Quitar miniatura" solo aparece si el proyecto ya tiene una
    document.getElementById('removeThumbOption').style.display =
        projects[projectId].thumbUrl ? 'block' : 'none';
    openMenu(projectContextMenu, x, y);
}

function setProjectThumbnail(projectId, box, file) {
    const project = projects[projectId];
    if (!project || !box) return;

    if (project.thumbUrl) URL.revokeObjectURL(project.thumbUrl); // Libera la anterior
    project.thumbUrl = URL.createObjectURL(file);

    let img = box.querySelector('.project-thumb');
    if (!img) {
        img = document.createElement('img');
        img.className = 'project-thumb';
        img.alt = '';
        img.draggable = false;
        box.appendChild(img);
    }
    img.src = project.thumbUrl;
}

function removeProjectThumbnail(projectId, box) {
    const project = projects[projectId];
    if (!project) return;

    if (project.thumbUrl) URL.revokeObjectURL(project.thumbUrl);
    project.thumbUrl = null;

    const img = box && box.querySelector('.project-thumb');
    if (img) img.remove();
}

// Clic derecho > "Poner miniatura": abre el explorador de archivos
document.getElementById('setThumbOption').addEventListener('click', () => {
    if (!projectToDeleteId || !cardToDelete) return;
    thumbTargetId = projectToDeleteId;
    thumbTargetBox = cardToDelete.querySelector('.project-box');
    thumbInput.click();
});

thumbInput.addEventListener('change', () => {
    const file = thumbInput.files[0];
    thumbInput.value = ''; // Permite volver a elegir el mismo archivo
    if (!file || !thumbTargetId || !projects[thumbTargetId]) return;

    if (!file.type.startsWith('image/')) {
        alert('Elige un archivo de imagen (JPG, PNG, WEBP, GIF...).');
        return;
    }
    setProjectThumbnail(thumbTargetId, thumbTargetBox, file);
});

document.getElementById('removeThumbOption').addEventListener('click', () => {
    if (!projectToDeleteId || !cardToDelete) return;
    removeProjectThumbnail(projectToDeleteId, cardToDelete.querySelector('.project-box'));
});

document.getElementById('deleteProjectOption').addEventListener('click', () => {
    if (projectToDeleteId && cardToDelete) {
        const project = projects[projectToDeleteId];
        if (project.thumbUrl) URL.revokeObjectURL(project.thumbUrl);
        Object.values(project.clips).forEach(disposeClip);
        delete projects[projectToDeleteId];
        cardToDelete.remove();
        projectToDeleteId = null;
        cardToDelete = null;
    }
});

// --- Menú de clips ---
const clipMenu = createMenu(`
    <div class="context-menu-item" data-action="toggle-mute">Silenciar</div>
    <div class="context-menu-item" data-action="volume">Alterar volumen</div>
    <div class="context-menu-item" data-action="copy-clip">Copiar</div>
    <div class="context-menu-item" data-action="manual-crop">Recortar manualmente</div>
    <div class="context-menu-item" data-action="filter-popup">Color</div>
    <div class="context-menu-item" data-action="filter-mode">Modo color</div>
    <div class="context-menu-item" data-action="toggle-lock">Bloquear</div>
    <div class="context-menu-item" data-action="trim-mode">Modo recortes</div>
    <div class="context-menu-separator"></div>
    <div class="context-menu-item" data-chroma="green">Quitar fondo verde</div>
    <div class="context-menu-item" data-chroma="blue">Quitar fondo azul</div>
    <div class="context-menu-item" data-chroma="checker">Quitar fondo a cuadros</div>
    <div class="context-menu-item" data-chroma="none">Quitar transparencia</div>
    <div class="context-menu-item" data-action="reset-transform">Restablecer posición y tamaño</div>
    <div class="context-menu-item" data-action="rethumb">Recargar fotogramas</div>
    <div class="context-menu-item danger" data-action="delete">Eliminar clip</div>
`);

clipMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.context-menu-item');
    if (!item || !clipTarget || item.classList.contains('disabled')) return;

    if (item.dataset.action === 'copy-clip') {
        duplicateClipToNewRow(clipTarget);
    } else if (item.dataset.action === 'manual-crop') {
        openManualCropModal(clipTarget);
    } else if (item.dataset.action === 'filter-popup') {
        openFilterPopup(clipTarget, item);
    } else if (item.dataset.action === 'filter-mode') {
        toggleFilterMode();
    }
    // ... resto de manejadores del clipMenu existentes ...
});
let clipTarget = null;

// --- Menú de audios (en lugar del menú de video: sin opciones de pantalla verde) ---
const audioMenu = createMenu(`
    <div class="context-menu-item" data-action="toggle-mute">Silenciar</div>
    <div class="context-menu-item" data-action="volume">Alterar volumen</div>
    <div class="context-menu-item" data-action="toggle-lock">Bloquear</div>
    <div class="context-menu-item" data-action="trim-mode">Modo recortes</div>
    <div class="context-menu-item" data-action="color">Cambiar color<span class="menu-swatch"></span></div>
    <div class="context-menu-item danger" data-action="delete">Borrar</div>
`);

function showAudioContextMenu(x, y, clip) {
    audioMenu.querySelector('[data-action="toggle-mute"]').textContent = clip.muted ? 'Sonorizar' : 'Silenciar';
    const lockItem = audioMenu.querySelector('[data-action="toggle-lock"]');
    lockItem.textContent = clip.locked ? 'Desbloquear' : 'Bloquear';
    audioMenu.querySelector('[data-action="trim-mode"]').textContent =
        trimMode ? 'Salir del modo recortes' : 'Modo recortes';
    audioMenu.querySelector('.menu-swatch').style.backgroundColor = clip.color || AUDIO_DEFAULT_COLOR;

    // Con el audio bloqueado solo queda disponible "Desbloquear"
    audioMenu.querySelectorAll('.context-menu-item').forEach(item => {
        item.classList.toggle('disabled', !!clip.locked && item !== lockItem);
    });
    openMenu(audioMenu, x, y);
}

audioMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.context-menu-item');
    if (!item || !clipTarget || item.classList.contains('disabled')) return;

    const action = item.dataset.action;
    if (action === 'toggle-mute') setClipMuted(clipTarget, !clipTarget.muted);
    else if (action === 'toggle-lock') setClipLocked(clipTarget, !clipTarget.locked);
    else if (action === 'trim-mode') toggleTrimMode();
    else if (action === 'volume') openVolumePopup(clipTarget, item);
    else if (action === 'color') openAudioColorPicker(clipTarget, item);
    else if (action === 'delete') deleteClip(clipTarget);
});

// Selector de color: un <input type="color"> invisible que se abre junto al menú.
// En Chrome / Edge muestra el selector clásico (cuadro de color, barra de matiz y campo HEX).
const audioColorInput = document.createElement('input');
audioColorInput.type = 'color';
audioColorInput.className = 'audio-color-input';
audioColorInput.tabIndex = -1;
document.body.appendChild(audioColorInput);

let colorTarget = null;   // Audio al que se le está cambiando el color
let colorBefore = null;   // Color que tenía al abrir el selector (para registrar un solo paso de historial)

function openAudioColorPicker(clip, anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    colorTarget = clip;
    colorBefore = clip.color || AUDIO_DEFAULT_COLOR;
    audioColorInput.value = colorBefore;
    audioColorInput.style.left = `${Math.round(r.left)}px`;
    audioColorInput.style.top = `${Math.round(r.bottom)}px`;
    audioColorInput.click();
}

function setAudioColor(clip, color) {
    if (clip.type !== 'audio' || clip.locked) return;
    clip.color = color;
    if (clip.el) clip.el.style.setProperty('--audio-color', color);
    drawClipFilmstrip(clip); // Repinta el oscilograma con el color nuevo
}

audioColorInput.addEventListener('input', () => {
    if (colorTarget) setAudioColor(colorTarget, audioColorInput.value); // Se ve en vivo mientras eliges
});

audioColorInput.addEventListener('change', () => {
    if (!colorTarget) return;
    setAudioColor(colorTarget, audioColorInput.value);
    if (colorTarget.color !== colorBefore) commit(); // Ctrl+Z devuelve el color anterior
    colorBefore = colorTarget.color;
    audioColorInput.blur(); // Que la barra espaciadora vuelva a reproducir / pausar
});

// =====================================================================
//  Textos (clips de texto)
//  - Botón "Insertar texto": crea un texto de 3 s en el cabezal, en una fila nueva ARRIBA de todo
//    (esa fila queda con el desplazamiento habilitado: en pantalla completa se mueve / escala / gira).
//  - Doble clic en el texto (o clic derecho > Editar texto...) abre el cartel de edición: contenido,
//    tipografía, tamaño, color, negrita, cursiva, alineación y resaltado. Cada cambio se ve EN VIVO en la
//    vista previa, sin volver a importar nada.
//  - El texto se dibuja en un lienzo propio (al doble de resolución) y se compone igual que una imagen:
//    por eso usa el mismo desplazamiento y también queda grabado en el video exportado.
// =====================================================================
const textMeasureCtx = document.createElement('canvas').getContext('2d');
let textTargetClip = null;   // Texto que se está editando en el cartel
let textBefore = '';         // Cómo estaba al abrir el cartel (para registrar un solo paso de historial)

function textFontCss(t, px) {
    return `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${px}px ${t.font}`;
}

// Lienzo con el texto ya dibujado (a TEXT_SS veces su tamaño). Solo se vuelve a dibujar si algo cambió.
/**
 * Renderiza un clip de texto en un Canvas fuera de pantalla a doble resolución (supersampling)
 * para que se vea nítido al escalarlo en la vista previa o al exportar.
 */
function textSurface(clip) {
    const t = clip.txt;
    if (!t) return null;
    const key = JSON.stringify(t);
    if (clip.textCanvas && clip.textKey === key) return clip.textCanvas;

    const lines = String(t.text).split('\n');
    const size = Math.min(TEXT_MAX_SIZE, Math.max(TEXT_MIN_SIZE, Number(t.size) || TEXT_DEFAULTS.size));

    const measure = (px) => {
        textMeasureCtx.font = textFontCss(t, px);
        let w = 0;
        for (const line of lines) w = Math.max(w, textMeasureCtx.measureText(line).width);
        const padX = px * 0.3;      // Margen lateral (también es lo que sobresale el resaltado)
        const lineH = px * 1.25;    // Alto de cada línea
        return { px, padX, lineH, w: Math.ceil(w + padX * 2), h: Math.ceil(lines.length * lineH) };
    };

    let ss = TEXT_SS;
    let m = measure(size * ss);
    if (m.w > TEXT_MAX_SURFACE || m.h > TEXT_MAX_SURFACE) {   // Texto enorme: se baja la resolución interna
        ss *= Math.min(TEXT_MAX_SURFACE / m.w, TEXT_MAX_SURFACE / m.h);
        m = measure(size * ss);
    }

    const cv = clip.textCanvas || (clip.textCanvas = document.createElement('canvas'));
    cv.width = Math.max(1, Math.min(TEXT_MAX_SURFACE, m.w));    // (cambiar el tamaño limpia el lienzo)
    cv.height = Math.max(1, Math.min(TEXT_MAX_SURFACE, m.h));
    const ctx = cv.getContext('2d');
    ctx.font = textFontCss(t, m.px);
    ctx.textBaseline = 'middle';
    ctx.textAlign = (t.align === 'left' || t.align === 'right') ? t.align : 'center';
    const x = ctx.textAlign === 'left' ? m.padX : ctx.textAlign === 'right' ? m.w - m.padX : m.w / 2;

    lines.forEach((line, i) => {
        const cy = m.lineH * (i + 0.5);
        if (t.hl && line.length) {   // Resaltado: una caja de color detrás de cada línea
            const lw = ctx.measureText(line).width;
            const bx = ctx.textAlign === 'left' ? x - m.padX
                     : ctx.textAlign === 'right' ? x - lw - m.padX
                     : x - lw / 2 - m.padX;
            ctx.fillStyle = t.hlColor;
            ctx.fillRect(bx, cy - m.lineH / 2, lw + m.padX * 2, m.lineH);
        }
        ctx.fillStyle = t.color;
        ctx.fillText(line, x, cy);
    });

    clip.textKey = key;
    clip.textSS = ss;
    return cv;
}

// Miniatura del texto dentro de la fila (la primera línea, con su color / tipografía / resaltado)
function drawTextStrip(clip, force = false) {
    const cv = clip.thumbs;
    const ctx = clip.thumbCtx;
    const t = clip.txt;
    if (!cv || !ctx || !t) return;

    const w = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(clip.duration * PX_PER_SEC)));
    const key = `${w}|${JSON.stringify(t)}`;
    if (!force && clip.thumbKey === key) return;
    clip.thumbKey = key;

    if (cv.width !== w) cv.width = w;
    if (cv.height !== THUMB_H) cv.height = THUMB_H;
    ctx.fillStyle = '#4a4a4a';   // Gris medio: se lee tanto el texto claro como el oscuro
    ctx.fillRect(0, 0, w, THUMB_H);

    const first = String(t.text).split('\n')[0];
    const cy = 22;
    ctx.font = textFontCss(t, 24);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (t.hl && first.length) {
        ctx.fillStyle = t.hlColor;
        ctx.fillRect(6, cy - 16, ctx.measureText(first).width + 12, 32);
    }
    ctx.fillStyle = t.color;
    ctx.fillText(first, 12, cy);
}

// La etiqueta del clip muestra la primera línea del texto
function syncTextLabel(clip) {
    const first = String((clip.txt && clip.txt.text) || '').split('\n')[0].trim();
    clip.name = first || '(texto vacío)';
    if (clip.label) clip.label.textContent = clip.name;
    if (clip.el) clip.el.title = clip.name;
}

function createTextClip(start) {
    return {
        id: `text_${Date.now()}_${++clipSeq}`, type: 'text', name: TEXT_DEFAULTS.text,
        url: null, image: null, video: null, duration: 3, aspect: 1, source: null,
        srcStart: 0, start, chroma: 'none', chromaManual: true, muted: false, locked: false,
        el: null, thumbs: null, thumbCtx: null, thumbKey: '', disposed: false, badge: null,
        txt: { ...TEXT_DEFAULTS }, textCanvas: null, textKey: '', textSS: TEXT_SS
    };
}

addTextBtn.addEventListener('click', () => {
    if (!currentProjectId || trimBusy || exporting) return;
    closeTextPopup();

    const clip = createTextClip(Math.max(0, clock.t));
    currentProject().clips[clip.id] = clip;

    // Va en la fila de más arriba (así queda por encima de todo). Si esa fila ya tiene algo, se crea otra.
    const top = rowsContainer.firstElementChild;
    const row = (top && !top.classList.contains('locked') && !Array.from(top.children).some(el => el._clip))
        ? top : createRowElement(true);
    row.classList.add('movable');   // Para poder moverlo / escalarlo / girarlo en pantalla completa

    placeClip(row, clip);
    fitTimeline();
    commit();
    refreshPreview();
    openTextPopup(clip);            // Se abre el cartel con el texto seleccionado: escribes y listo
});

// --- Cartel de edición ---------------------------------------------------
const textPopup = document.createElement('div');
textPopup.className = 'text-popup hidden';
textPopup.innerHTML = `
    <div class="text-popup-title">Editar texto</div>
    <textarea id="textContentInput" rows="3" spellcheck="false" placeholder="Escribe tu texto"></textarea>
    <div class="text-popup-row">
        <select id="textFontSelect" class="filter-select" title="Tipografía"></select>
        <label>Tamaño <input type="number" id="textSizeInput" class="text-size-input" min="${TEXT_MIN_SIZE}" max="${TEXT_MAX_SIZE}" step="1"></label>
    </div>
    <div class="text-popup-row">
        <label>Color <input type="color" id="textColorInput"></label>
        <button type="button" id="textBoldBtn" class="text-toggle" title="Negrita"><b>B</b></button>
        <button type="button" id="textItalicBtn" class="text-toggle" title="Cursiva"><i>I</i></button>
        <select id="textAlignSelect" class="filter-select" title="Alineación">
            <option value="left">Izquierda</option>
            <option value="center">Centro</option>
            <option value="right">Derecha</option>
        </select>
    </div>
    <div class="text-popup-row">
        <label><input type="checkbox" id="textHlCheck"> Resaltado</label>
        <input type="color" id="textHlColorInput" title="Color del resaltado">
    </div>
`;
document.body.appendChild(textPopup);

const textContentInput = document.getElementById('textContentInput');
const textFontSelect = document.getElementById('textFontSelect');
const textSizeInput = document.getElementById('textSizeInput');
const textColorInput = document.getElementById('textColorInput');
const textBoldBtn = document.getElementById('textBoldBtn');
const textItalicBtn = document.getElementById('textItalicBtn');
const textAlignSelect = document.getElementById('textAlignSelect');
const textHlCheck = document.getElementById('textHlCheck');
const textHlColorInput = document.getElementById('textHlColorInput');

for (const [name, css] of TEXT_FONTS) {
    const opt = document.createElement('option');
    opt.value = css;
    opt.textContent = name;
    opt.style.fontFamily = css;
    textFontSelect.appendChild(opt);
}

function fillTextControls(t) {
    textContentInput.value = t.text;
    textFontSelect.value = t.font;
    textSizeInput.value = t.size;
    textColorInput.value = t.color;
    textBoldBtn.classList.toggle('active', !!t.bold);
    textItalicBtn.classList.toggle('active', !!t.italic);
    textAlignSelect.value = t.align;
    textHlCheck.checked = !!t.hl;
    textHlColorInput.value = t.hlColor;
    textHlColorInput.disabled = !t.hl;
}

// Repinta todo lo que muestra el texto: etiqueta, miniatura de la fila y vista previa
function applyTextChange(clip) {
    syncTextLabel(clip);
    drawClipFilmstrip(clip);
    refreshPreview();
}

function readTextControls() {
    const clip = textTargetClip;
    if (!clip || clip.locked) return;
    const t = clip.txt;

    t.text = textContentInput.value;
    t.font = textFontSelect.value || t.font;
    const n = parseFloat(textSizeInput.value);   // Mientras escribes el tamaño, lo vacío se ignora
    if (isFinite(n) && n > 0) t.size = Math.min(TEXT_MAX_SIZE, Math.max(TEXT_MIN_SIZE, Math.round(n)));
    t.color = textColorInput.value;
    t.align = textAlignSelect.value;
    t.hl = textHlCheck.checked;
    t.hlColor = textHlColorInput.value;
    textHlColorInput.disabled = !t.hl;

    applyTextChange(clip);
}

function toggleTextStyle(prop, btn) {
    const clip = textTargetClip;
    if (!clip || clip.locked) return;
    clip.txt[prop] = !clip.txt[prop];
    btn.classList.toggle('active', clip.txt[prop]);
    applyTextChange(clip);
}

textPopup.addEventListener('input', readTextControls);
textPopup.addEventListener('change', readTextControls);
textBoldBtn.addEventListener('click', () => toggleTextStyle('bold', textBoldBtn));
textItalicBtn.addEventListener('click', () => toggleTextStyle('italic', textItalicBtn));
textSizeInput.addEventListener('blur', () => {
    if (textTargetClip) textSizeInput.value = textTargetClip.txt.size;
});

// Dentro del cartel el teclado es solo para escribir (Espacio, Ctrl+Z, etc. no actúan sobre el editor)
textPopup.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeTextPopup(); }
});

function openTextPopup(clip) {
    if (!clip || clip.type !== 'text' || clip.locked || !clip.el || !clip.el.isConnected) return;
    const row = clip.el.parentElement;
    if (row && row.classList.contains('locked')) return;
    if (textTargetClip && textTargetClip !== clip) closeTextPopup();

    textTargetClip = clip;
    textBefore = JSON.stringify(clip.txt);
    fillTextControls(clip.txt);

    textPopup.classList.remove('hidden');
    const r = clip.el.getBoundingClientRect();
    const w = textPopup.offsetWidth;
    const h = textPopup.offsetHeight;
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = r.top - h - 8;   // Si no cabe abajo, va arriba del clip
    textPopup.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    textPopup.style.top = `${Math.max(8, Math.min(top, window.innerHeight - h - 8))}px`;

    textContentInput.focus();
    textContentInput.select();
}

function closeTextPopup() {
    if (textPopup.classList.contains('hidden')) return;
    if (document.activeElement && textPopup.contains(document.activeElement)) {
        document.activeElement.blur();   // Que la barra espaciadora vuelva a reproducir / pausar
    }
    textPopup.classList.add('hidden');

    const clip = textTargetClip;
    textTargetClip = null;
    if (clip && JSON.stringify(clip.txt) !== textBefore) commit();   // Ctrl+Z devuelve el texto anterior
}

// Un clic fuera del cartel lo cierra
document.addEventListener('pointerdown', (e) => {
    if (!textPopup.classList.contains('hidden') && !textPopup.contains(e.target) &&
        !e.target.closest('.context-menu')) {
        closeTextPopup();
    }
}, true);

// --- Menú de textos (clic derecho) ----------------------------------------
const textMenu = createMenu(`
    <div class="context-menu-item" data-action="copy-clip">Copiar</div>
    <div class="context-menu-item" data-action="edit-text">Editar texto...</div>
    <div class="context-menu-item" data-action="filter-mode">Modo color</div>
    <div class="context-menu-item" data-action="toggle-lock">Bloquear</div>
    <div class="context-menu-item" data-action="trim-mode">Modo recortes</div>
    <div class="context-menu-item" data-action="reset-transform">Restablecer posición y tamaño</div>
    <div class="context-menu-item danger" data-action="delete">Borrar</div>
`);

function showTextContextMenu(x, y, clip) {
    const lockItem = textMenu.querySelector('[data-action="toggle-lock"]');
    lockItem.textContent = clip.locked ? 'Desbloquear' : 'Bloquear';
    textMenu.querySelector('[data-action="trim-mode"]').textContent =
        trimMode ? 'Salir del modo recortes' : 'Modo recortes';
    textMenu.querySelector('[data-action="filter-mode"]').textContent =
        filterMode ? 'Salir del modo color' : 'Modo color';

    // Con el texto bloqueado solo queda disponible "Desbloquear"
    textMenu.querySelectorAll('.context-menu-item').forEach(item => {
        item.classList.toggle('disabled', !!clip.locked && item !== lockItem);
    });
    openMenu(textMenu, x, y);
}

textMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.context-menu-item');
    if (!item || !clipTarget || item.classList.contains('disabled')) return;

    const action = item.dataset.action;
    if (action === 'copy-clip') duplicateClipToNewRow(clipTarget);
    else if (action === 'edit-text') openTextPopup(clipTarget);
    else if (action === 'filter-mode') toggleFilterMode();
    else if (action === 'toggle-lock') setClipLocked(clipTarget, !clipTarget.locked);
    else if (action === 'trim-mode') toggleTrimMode();
    else if (action === 'reset-transform') resetClipTransform(clipTarget);
    else if (action === 'delete') deleteClip(clipTarget);
});

// =====================================================================
//  Volumen individual de cada clip (clic derecho > Alterar volumen)
// =====================================================================
const volumePopup = document.createElement('div');
// Pop-up flotante para seleccionar filtro e intensidad
const filterPopup = document.createElement('div');
filterPopup.className = 'filter-popup hidden';
filterPopup.innerHTML = `
    <div class="filter-section-title">Filtros preestablecidos</div>
    <select class="filter-select" id="filterTypeSelect">
        <option value="none">Sin filtro</option>
        <option value="letterbox">Barras negras</option>
        <option value="bw">Blanco y negro</option>
        <option value="sepia">Sepia y Polaroid</option>
        <option value="soft_vintage">Soft Vintage</option>
        <option value="orange_teal">Orange & Teal</option>
        <option value="moody_film">Moody Film</option>
        <option value="retro_vhs">Retro y VHS</option>
        <option value="bright">Bright</option>
        <option value="glitch">Glitch</option>
    </select>
    <div class="filter-intensity-wrapper">
        <label for="filterIntensityInput">Intensidad del filtro</label>
        <input type="text" id="filterIntensityInput" class="filter-intensity-input" maxlength="4" value="100%">
    </div>
    <div class="adjustment-divider"></div>
    <div class="filter-section-title">Ajustes de imagen</div>
    <div id="adjustmentPanel" class="adjustment-panel"></div>
`;
document.body.appendChild(filterPopup);

const filterTypeSelect = document.getElementById('filterTypeSelect');
const filterIntensityInput = document.getElementById('filterIntensityInput');
const adjustmentPanel = document.getElementById('adjustmentPanel');

const ADJUSTMENT_DEFAULTS = Object.freeze({
    exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0,
    saturation: 0, vibrance: 0, temperature: 0, tint: 0, sharpness: 0,
    blur: 0, vignette: 0, grain: 0, hslColors: []
});
const ADJUSTMENT_GROUPS = [
    { title: 'Luz', items: [['exposure','Exposición'],['brightness','Brillo'],['contrast','Contraste'],['highlights','Highlights'],['shadows','Sombras']] },
    { title: 'Color', items: [['saturation','Saturación'],['vibrance','Vibrance'],['temperature','Temperatura'],['tint','Tint']] },
    { title: 'Detalle y efectos', items: [['sharpness','Sharpness'],['blur','Desenfoque'],['vignette','Viñeta'],['grain','Grain']] },
    { title: 'HSL · Ajuste selectivo', items: [['hslHue','Tono HSL'],['hslSaturation','Saturación HSL'],['hslLightness','Luminosidad HSL']] }
];
const HSL_COLOR_OPTIONS = [
    ['red','Rojo'],['orange','Naranja'],['yellow','Amarillo'],['green','Verde'],
    ['cyan','Cian'],['blue','Azul'],['purple','Violeta'],['magenta','Magenta']
];
function getClipAdjustments(clip) {
    const a = clip && clip.adjustments ? clip.adjustments : {};
    return { ...ADJUSTMENT_DEFAULTS, ...a, hslColors: Array.isArray(a.hslColors) ? [...a.hslColors] : [] };
}
function buildAdjustmentPanel() {
    adjustmentPanel.innerHTML = ADJUSTMENT_GROUPS.map(group => `
        <section class="adjustment-group">
            <div class="adjustment-heading">${group.title}</div>
            ${group.items.map(([key,label]) => `
                <label class="adjustment-row" for="adj-${key}">
                    <span class="adjustment-name">${label}</span>
                    <input id="adj-${key}" class="adjustment-slider" data-adjustment="${key}" type="range" min="${['sharpness','blur','vignette','grain'].includes(key)?0:-100}" max="100" step="1" value="0">
                    <output class="adjustment-value" data-value-for="${key}">0%</output>
                </label>`).join('')}
        </section>`).join('') + `
        <section class="adjustment-group hsl-group">
            <div class="adjustment-heading">HSL · Seleccionar colores</div>
            <div class="hsl-colors">${HSL_COLOR_OPTIONS.map(([key,label]) => `
                <label class="hsl-color-option"><input type="checkbox" data-hsl-color="${key}"><span>${label}</span></label>`).join('')}
            </div>
            <p class="adjustment-help">La selección activa el ajuste selectivo de esos tonos.</p>
        </section>`;
}
buildAdjustmentPanel();

let filterTargetClip = null;
let filterTargetBatch = null;
let filterBeforeType = 'none';
let filterBeforeIntensity = 100;
let filterBeforeAdjustments = '';

function getFilterTargets() {
    if (filterTargetBatch && filterTargetBatch.length) return filterTargetBatch;
    return filterTargetClip ? [filterTargetClip] : [];
}

function syncAdjustmentControls(clip) {
    const a = getClipAdjustments(clip);
    adjustmentPanel.querySelectorAll('[data-adjustment]').forEach(input => {
        const key = input.dataset.adjustment;
        input.value = a[key] ?? 0;
        const output = adjustmentPanel.querySelector(`[data-value-for="${key}"]`);
        if (output) output.value = `${a[key] ?? 0}%`;
    });
    adjustmentPanel.querySelectorAll('[data-hsl-color]').forEach(input => {
        input.checked = a.hslColors.includes(input.dataset.hslColor);
    });
}

/**
 * Abre el panel flotante 'Color' junto al elemento indicado para modificar filtros
 * preestablecidos y ajustes finos de imagen de uno o varios clips seleccionados.
 */
function openFilterPopup(clip, anchorEl, batchClips = null) {
    if (!clip || clip.locked) return;
    filterTargetClip = clip;
    filterTargetBatch = Array.isArray(batchClips) && batchClips.length ? batchClips : null;
    filterBeforeType = clip.filterType || 'none';
    filterBeforeIntensity = clip.intensity ?? 100;
    clip.adjustments = getClipAdjustments(clip);
    filterBeforeAdjustments = JSON.stringify(clip.adjustments);

    filterTypeSelect.value = filterBeforeType;
    syncAdjustmentControls(clip);
    filterIntensityInput.value = `${filterBeforeIntensity}%`;

    const r = anchorEl.getBoundingClientRect();
    filterPopup.classList.remove('hidden');
    
    const w = filterPopup.offsetWidth;
    const h = filterPopup.offsetHeight;
    filterPopup.style.left = `${Math.max(0, Math.min(r.right + 10, window.innerWidth - w - 10))}px`;
    filterPopup.style.top = `${Math.max(0, Math.min(r.top, window.innerHeight - h - 10))}px`;
}

function closeFilterPopup() {
    if (filterPopup.classList.contains('hidden')) return;
    filterPopup.classList.add('hidden');
    const wasBatch = !!filterTargetBatch;
    if (filterTargetClip) {
        if (wasBatch ||
            (filterTargetClip.filterType || 'none') !== filterBeforeType ||
            (filterTargetClip.intensity ?? 100) !== filterBeforeIntensity ||
            JSON.stringify(getClipAdjustments(filterTargetClip)) !== filterBeforeAdjustments) {
            commit();
        }
    }
    filterTargetClip = null;
    filterTargetBatch = null;
}

// Clic fuera del cartel para cerrarlo
document.addEventListener('pointerdown', (e) => {
    if (!filterPopup.classList.contains('hidden') && 
        !filterPopup.contains(e.target) && 
        !e.target.closest('.context-menu')) {
        closeFilterPopup();
    }
}, true);

filterTypeSelect.addEventListener('change', () => {
    const targets = getFilterTargets();
    if (!targets.length) return;
    targets.forEach(c => {
        c.filterType = filterTypeSelect.value;
        updateClipBadge(c);
        drawClipFilmstrip(c, true);
    });
    requestRender();
});

filterIntensityInput.addEventListener('input', () => {
    const targets = getFilterTargets();
    if (!targets.length) return;
    let val = parseInt(filterIntensityInput.value.replace(/[^0-9]/g, ''), 10);
    if (isNaN(val)) val = 0;
    val = Math.min(100, Math.max(0, val));
    
    targets.forEach(c => {
        c.intensity = val;
        updateClipBadge(c);
        drawClipFilmstrip(c, true);
    });
    requestRender();
});

filterIntensityInput.addEventListener('blur', () => {
    if (!filterTargetClip) return;
    filterIntensityInput.value = `${filterTargetClip.intensity ?? 100}%`;
});

filterIntensityInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') filterIntensityInput.blur();
});
adjustmentPanel.addEventListener('input', (e) => {
    const input = e.target.closest('[data-adjustment]');
    const targets = getFilterTargets();
    if (!input || !targets.length) return;
    const key = input.dataset.adjustment;
    const value = Number(input.value);
    const output = adjustmentPanel.querySelector(`[data-value-for="${key}"]`);
    if (output) output.value = `${value}%`;
    targets.forEach(c => {
        c.adjustments = getClipAdjustments(c);
        c.adjustments[key] = value;
        drawClipFilmstrip(c, true);
    });
    requestRender();
});
adjustmentPanel.addEventListener('change', (e) => {
    const input = e.target.closest('[data-hsl-color]');
    const targets = getFilterTargets();
    if (!input || !targets.length) return;
    targets.forEach(c => {
        c.adjustments = getClipAdjustments(c);
        const colors = new Set(c.adjustments.hslColors);
        if (input.checked) colors.add(input.dataset.hslColor);
        else colors.delete(input.dataset.hslColor);
        c.adjustments.hslColors = [...colors];
        drawClipFilmstrip(c, true);
    });
    requestRender();
});
volumePopup.className = 'volume-popup';
volumePopup.innerHTML = `
    <div class="volume-popup-title">Alterar volumen</div>
    <div class="volume-popup-row">
        <input type="range" class="volume-slider" min="0" max="1" step="0.01" value="1">
        <span class="volume-popup-value">100%</span>
    </div>`;
document.body.appendChild(volumePopup);

const volumeRange = volumePopup.querySelector('input');
const volumeLabel = volumePopup.querySelector('.volume-popup-value');
let volumeTarget = null;   // Clip al que se le está cambiando el volumen
let volumeBefore = 1;      // Volumen al abrir (para registrar un solo paso de historial)

function openVolumePopup(clip, anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    volumeTarget = clip;
    volumeBefore = clip.volume ?? 1;
    volumeRange.value = volumeBefore;
    volumeLabel.textContent = `${Math.round(volumeBefore * 100)}%`;

    volumePopup.style.display = 'block';
    const w = volumePopup.offsetWidth;
    const h = volumePopup.offsetHeight;
    volumePopup.style.left = `${Math.max(0, Math.min(r.left, window.innerWidth - w - 4))}px`;
    volumePopup.style.top = `${Math.max(0, Math.min(r.top, window.innerHeight - h - 4))}px`;
}

function closeVolumePopup() {
    volumePopup.style.display = 'none';
    volumeTarget = null;
    volumeRange.blur(); // Que la barra espaciadora vuelva a reproducir / pausar
}

function setClipVolume(clip, vol) {
    if (clip.locked || clip.type === 'image') return;
    clip.volume = Math.min(1, Math.max(0, vol));
    volumeLabel.textContent = `${Math.round(clip.volume * 100)}%`;
    updateClipBadge(clip);
    syncClips(); // Se oye al instante si se está reproduciendo
}

volumeRange.addEventListener('input', () => {
    if (volumeTarget) setClipVolume(volumeTarget, parseFloat(volumeRange.value));
});

volumeRange.addEventListener('change', () => {
    if (!volumeTarget) return;
    if ((volumeTarget.volume ?? 1) !== volumeBefore) {
        commit(); // Ctrl+Z devuelve el volumen anterior
        volumeBefore = volumeTarget.volume ?? 1;
    }
    volumeRange.blur();
});

// Un clic fuera del medidor lo cierra
document.addEventListener('pointerdown', (e) => {
    if (volumePopup.style.display === 'block' && !volumePopup.contains(e.target)) closeVolumePopup();
}, true);

function showClipContextMenu(x, y, clip) {
    if (trimBusy) return;
    clipTarget = clip;

    // Los audios tienen su propio menú (sin pantalla verde ni fotogramas)
    if (clip.type === 'audio') { showAudioContextMenu(x, y, clip); return; }
    if (clip.type === 'text') { showTextContextMenu(x, y, clip); return; }

    const isImage = clip.type === 'image';
    const manualCropItem = clipMenu.querySelector('[data-action="manual-crop"]');
    if (manualCropItem) manualCropItem.style.display = isImage ? 'block' : 'none';
    const copyItem = clipMenu.querySelector('[data-action="copy-clip"]');
    if (copyItem) copyItem.style.display = isImage ? 'block' : 'none';
    clipMenu.querySelectorAll('[data-action="toggle-mute"], [data-action="volume"], [data-action="toggle-lock"], [data-action="trim-mode"], [data-action="rethumb"]').forEach(item => item.style.display = isImage ? 'none' : 'block');
    const muteItem = clipMenu.querySelector('[data-action="toggle-mute"]');
    const lockItem = clipMenu.querySelector('[data-action="toggle-lock"]');
    muteItem.textContent = clip.muted ? 'Sonorizar' : 'Silenciar';
    lockItem.textContent = clip.locked ? 'Desbloquear' : 'Bloquear';
    clipMenu.querySelector('[data-action="trim-mode"]').textContent =
        trimMode ? 'Salir del modo recortes' : 'Modo recortes';
    clipMenu.querySelector('[data-action="filter-mode"]').textContent =
        filterMode ? 'Salir del Modo color' : 'Modo color';

    // Con el clip bloqueado solo queda disponible "Desbloquear"
    clipMenu.querySelectorAll('.context-menu-item').forEach(item => {
        item.classList.toggle('disabled', !!clip.locked && item !== lockItem);
    });

    clipMenu.querySelectorAll('[data-chroma]').forEach(item => {
        item.classList.toggle('checked', item.dataset.chroma === clip.chroma);
    });
    openMenu(clipMenu, x, y);
}

clipMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.context-menu-item');
    if (!item || !clipTarget || item.classList.contains('disabled')) return;

    if (item.dataset.chroma) {
        setClipChroma(clipTarget, item.dataset.chroma);
    } else if (item.dataset.action === 'toggle-mute') {
        setClipMuted(clipTarget, !clipTarget.muted);
    } else if (item.dataset.action === 'volume') {
        openVolumePopup(clipTarget, item);
    } else if (item.dataset.action === 'toggle-lock') {
        setClipLocked(clipTarget, !clipTarget.locked);
    } else if (item.dataset.action === 'trim-mode') {
        toggleTrimMode();
    } else if (item.dataset.action === 'reset-transform') {
        resetClipTransform(clipTarget);
    } else if (item.dataset.action === 'rethumb') {
        queueThumbnails(clipTarget);
    } else if (item.dataset.action === 'delete') {
        deleteClip(clipTarget);
    }
});

// =====================================================================
//  Clips: importar, crear elemento, miniaturas
// =====================================================================
importBtn.addEventListener('click', () => {
    if (!currentProjectId || trimBusy) return;
    fileInput.click(); // Abre el explorador de archivos
});

fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files);
    fileInput.value = ''; // Permite volver a elegir el mismo archivo

    const failed = [];
    for (const file of files) {
        const ok = file.type.startsWith('image/') ? await importImageFile(file)
                 : isAudioFile(file) ? await importAudioFile(file)
                 : file.type.startsWith('video/') ? await importVideoFile(file) : false;
        if (!ok) failed.push(file.name);
    }
    if (failed.length) {
        alert(`No se pudieron cargar estos archivos. Comprueba que sean imágenes, videos o audios compatibles:\n\n${failed.join('\n')}`);
    }
});

// Primera fila vacía (de arriba hacia abajo) que no esté bloqueada
function findEmptyRow() {
    return Array.from(rowsContainer.children).find(row =>
        !row.classList.contains('locked') &&
        !Array.from(row.children).some(el => el._clip)
    );
}

/**
 * Importa un archivo de video local, crea su fuente compartida, lo coloca en una pista
 * y lanza en segundo plano la extracción progresiva de fotogramas (filmstrip).
 */
async function importVideoFile(file) {
    const projectId = currentProjectId;
    if (!projectId) return false;

    const clip = await loadClip(file);
    if (!clip) return false;

    // Si el usuario salió del proyecto mientras cargaba, se descarta
    if (projectId !== currentProjectId) {
        disposeClip(clip);
        return true;
    }

    currentProject().clips[clip.id] = clip;
    if (audioCtx) ensureAudioGraph(); // Si el audio ya está activo, conecta también el clip nuevo

    // Fila vacía si hay; si no, se crea una nueva ARRIBA (queda por encima de las demás)
    const row = findEmptyRow() || createRowElement(true);
    clip.start = 0;
    placeClip(row, clip);
    fitTimeline();
    commit();

    queueThumbnails(clip);
    refreshPreview();
    return true;
}

// Importa una imagen como un clip estático de la línea de tiempo (duración inicial: 3 s).
/**
 * Importa una imagen local como clip estático de 3 segundos iniciales en la pista superior disponible.
 */
async function importImageFile(file) {
    const projectId = currentProjectId;
    if (!projectId || !file.type.startsWith('image/')) return false;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = 'async';
    const loaded = await new Promise(resolve => {
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
        image.src = url;
    });
    if (!loaded) { URL.revokeObjectURL(url); return false; }
    if (projectId !== currentProjectId) { URL.revokeObjectURL(url); return true; }

    const clip = {
        id: `image_${Date.now()}_${++clipSeq}`, type: 'image', name: file.name, url, image,
        video: null, duration: 3, aspect: image.naturalWidth / image.naturalHeight,
        source: null, srcStart: 0, start: 0, chroma: 'none', chromaManual: true,
        muted: true, locked: false, el: null, thumbs: null, thumbCtx: null,
        thumbKey: '', disposed: false, badge: null
    };
    currentProject().clips[clip.id] = clip;
    const row = findEmptyRow() || createRowElement(true);
    placeClip(row, clip);
    fitTimeline();
    commit();
    refreshPreview();
    return true;
}

// =====================================================================
//  Audios
//  - Se reproducen con su propio <audio> (clip.video guarda ese elemento, así el resto del editor
//    —volumen, silencio, exportación, recortes— lo trata igual que el sonido de un video).
//  - NUNCA se dibujan en la vista previa y la jerarquía de filas no los afecta: suenan siempre,
//    aunque haya imágenes o videos encima.
//  - El oscilograma se calcula UNA vez por archivo, en segundo plano, y lo comparten todos los
//    fragmentos (cortar no recalcula nada). Se decodifica a 8 kHz y el audio decodificado se descarta
//    al terminar: solo queda una lista de picos pequeña.
// =====================================================================
function isAudioFile(file) {
    return file.type.startsWith('audio/') || (!file.type && AUDIO_EXT.test(file.name));
}

/**
 * Importa un archivo de audio, lo coloca en una pista inferior y calcula su oscilograma en segundo plano.
 */
async function importAudioFile(file) {
    const projectId = currentProjectId;
    if (!projectId) return false;

    const clip = await loadAudioClip(file);
    if (!clip) return false;

    // Si el usuario salió del proyecto mientras cargaba, se descarta
    if (projectId !== currentProjectId) {
        disposeClip(clip);
        return true;
    }

    currentProject().clips[clip.id] = clip;
    if (audioCtx) ensureAudioGraph(); // Si el audio ya está activo, conecta también el clip nuevo

    // Fila vacía si hay; si no, se crea una nueva ABAJO (los audios no tapan ni se tapan: no hay capa visual)
    const row = findEmptyRow() || createRowElement(false);
    clip.start = 0;
    placeClip(row, clip);
    fitTimeline();
    commit();

    queueAudioPeaks(clip.source);
    refreshPreview();
    return true;
}

// Carga el archivo en un <audio> y devuelve el objeto clip (o null si falla)
function loadAudioClip(file) {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const audio = document.createElement('audio');
        audio.preload = 'auto';

        let settled = false;
        let timer = 0;
        const cleanup = () => {
            clearTimeout(timer);
            audio.removeEventListener('loadedmetadata', onMeta);
            audio.removeEventListener('error', fail);
        };
        const fail = () => {
            if (settled) return;
            settled = true;
            cleanup();
            audio.removeAttribute('src');
            audio.load();
            URL.revokeObjectURL(url);
            resolve(null);
        };
        const onMeta = () => {
            if (settled) return;
            if (!isFinite(audio.duration) || audio.duration <= 0) { fail(); return; }
            settled = true;
            cleanup();

            const duration = audio.duration;
            // Fuente compartida: los picos del oscilograma del archivo COMPLETO
            const source = {
                url,
                name: file.name,
                duration,
                aspect: 1,
                peaks: null,          // Float32Array [min0, max0, min1, max1, ...] a PEAKS_PER_SEC por segundo
                peakGain: 1,          // Aumento para que el oscilograma se vea aunque el audio sea bajo
                peaksBusy: false,     // Calculando (o en cola para calcular)
                disposed: false,
                clips: new Set()      // Todos los fragmentos que usan este archivo
            };

            resolve({
                id: `audio_${Date.now()}_${++clipSeq}`,
                type: 'audio',
                name: file.name,
                url,
                video: audio,         // El <audio> ocupa el lugar del <video> para compartir toda la lógica de sonido
                duration,
                aspect: 1,
                source,
                srcStart: 0,
                start: 0,
                chroma: 'none',
                chromaManual: true,
                color: AUDIO_DEFAULT_COLOR,
                muted: false,
                locked: false,
                el: null,
                thumbs: null,
                thumbCtx: null,
                thumbKey: '',
                disposed: false,
                badge: null
            });
        };

        timer = setTimeout(fail, 15000);
        audio.addEventListener('loadedmetadata', onMeta);
        audio.addEventListener('error', fail);
        audio.src = url;
    });
}

// --- Oscilograma ---------------------------------------------------------
let peaksQueue = Promise.resolve();

function queueAudioPeaks(source) {
    if (source.peaksBusy || source.peaks) return;
    source.peaksBusy = true;
    peaksQueue = peaksQueue
        .then(() => buildAudioPeaks(source))
        .catch((err) => console.warn('No se pudo generar el oscilograma de', source.name, err))
        .finally(() => { source.peaksBusy = false; });
}

/**
 * Decodifica el archivo de audio a baja frecuencia (8 kHz) para extraer los picos mínimos y máximos
 * por columna y dibujar la forma de onda sin consumir excesiva memoria RAM.
 */
async function buildAudioPeaks(source) {
    if (source.disposed) return;
    await waitUntilIdle(source);                 // No compite con la reproducción ni con la exportación
    if (source.disposed) return;

    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Offline) return;

    let bytes = await (await fetch(source.url)).arrayBuffer();
    if (source.disposed) return;

    // Decodifica a baja frecuencia: para dibujar la onda sobra y gasta mucha menos RAM
    const decoder = new Offline(1, 1, PEAKS_DECODE_RATE);
    let buffer = await new Promise((resolve, reject) => {
        const p = decoder.decodeAudioData(bytes, resolve, reject);
        if (p && p.catch) p.catch(reject);
    });
    bytes = null;
    if (source.disposed) return;

    const channels = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
    const total = buffer.length;
    const perCol = buffer.sampleRate / PEAKS_PER_SEC;     // Muestras que resume cada columna
    const cols = Math.max(1, Math.ceil(total / perCol));
    const peaks = new Float32Array(cols * 2);
    let maxAbs = 0;

    for (let i = 0; i < cols; i++) {
        const a = Math.floor(i * perCol);
        const b = Math.min(total, Math.max(a + 1, Math.floor((i + 1) * perCol)));
        let mn = 0, mx = 0;
        for (let c = 0; c < channels.length; c++) {
            const d = channels[c];
            for (let j = a; j < b; j++) {
                const s = d[j];
                if (s < mn) mn = s;
                if (s > mx) mx = s;
            }
        }
        peaks[i * 2] = mn;
        peaks[i * 2 + 1] = mx;
        if (-mn > maxAbs) maxAbs = -mn;
        if (mx > maxAbs) maxAbs = mx;

        // Cada tanto se cede el control para no congelar la página con archivos largos
        if ((i & 4095) === 4095) {
            await sleep(0);
            if (source.disposed) return;
        }
    }

    buffer = null; // Se suelta el audio decodificado: solo quedan los picos
    source.peaks = peaks;
    source.peakGain = Math.min(8, 0.95 / Math.max(maxAbs, 0.0001));
    refreshFilmstrips(source); // Dibuja el oscilograma en todos los fragmentos de este audio
}

// Dibuja en el clip el tramo [srcStart, srcStart + duration] de los picos del archivo
function drawAudioWaveform(clip, force = false) {
    const cv = clip.thumbs;
    const ctx = clip.thumbCtx;
    const src = clip.source;
    if (!cv || !ctx || !src) return;

    const color = clip.color || AUDIO_DEFAULT_COLOR;
    const key = `${clip.srcStart.toFixed(3)}|${clip.duration.toFixed(3)}|${color}|${src.peaks ? src.peaks.length : 0}`;
    if (!force && clip.thumbKey === key) return;
    clip.thumbKey = key;

    const w = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(clip.duration * PX_PER_SEC)));
    if (cv.width !== w) cv.width = w;           // (cambiar el ancho limpia el canvas)
    if (cv.height !== THUMB_H) cv.height = THUMB_H;

    const H = cv.height;
    const mid = H / 2;
    ctx.fillStyle = '#0b0b0b';
    ctx.fillRect(0, 0, w, H);

    // Línea central (el silencio)
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(0, Math.floor(mid), w, 1);
    ctx.globalAlpha = 1;

    const peaks = src.peaks;
    if (!peaks) return; // Todavía calculando: por ahora solo la línea central

    const n = peaks.length / 2;
    const amp = (mid - 2) * src.peakGain;
    const perCol = clip.duration / w;           // Segundos que abarca cada columna dibujada
    for (let x = 0; x < w; x++) {
        const t0 = clip.srcStart + x * perCol;
        const i0 = Math.floor(t0 * PEAKS_PER_SEC);
        if (i0 >= n) break;
        const i1 = Math.min(n, Math.max(i0 + 1, Math.ceil((t0 + perCol) * PEAKS_PER_SEC)));

        let mn = 0, mx = 0;
        for (let i = i0; i < i1; i++) {
            const lo = peaks[i * 2];
            const hi = peaks[i * 2 + 1];
            if (lo < mn) mn = lo;
            if (hi > mx) mx = hi;
        }
        const top = Math.round(mid - mx * amp);
        const bottom = Math.round(mid - mn * amp);
        ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
}

// Al terminar un salto en el tiempo, repinta la vista previa si está en pausa
function attachSeekedRender(video) {
    video.addEventListener('seeked', () => {
        if (!clock.playing && currentProjectId) requestRender();
    });
}

// Carga el archivo en un <video> y devuelve el objeto clip (o null si falla)
function loadClip(file) {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const video = document.createElement('video');
        video.preload = 'auto';
        video.playsInline = true;

        const fail = () => {
            video.removeAttribute('src');
            URL.revokeObjectURL(url);
            resolve(null);
        };

        video.addEventListener('error', fail, { once: true });
        video.addEventListener('loadeddata', () => {
            if (!isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) {
                fail();
                return;
            }

            attachSeekedRender(video);

            // Fuente compartida: guarda la tira de fotogramas del archivo COMPLETO.
            // Cada fragmento (clip) dibuja su parte desde aquí, así cortar no obliga a recalcular nada.
            const duration = video.duration;
            const aspect = video.videoWidth / video.videoHeight;
            const strip = document.createElement('canvas');
            strip.width = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(duration * PX_PER_SEC)));
            strip.height = THUMB_H;
            const stripCtx = strip.getContext('2d', { alpha: false });
            stripCtx.fillStyle = '#1a1a1a';
            stripCtx.fillRect(0, 0, strip.width, strip.height);
            const source = {
                url,
                duration,
                aspect,
                thumbs: strip,
                thumbCtx: stripCtx,
                thumbBusy: false,        // Generando (o en cola para generar) sus miniaturas
                disposed: false,         // true cuando se libera (detiene las miniaturas)
                clips: new Set()         // Todos los fragmentos que usan este archivo
            };

            resolve({
                id: `clip_${Date.now()}_${++clipSeq}`,
                name: file.name,
                url,
                video,
                duration,                // Duración de ESTE fragmento (cambia al recortar)
                aspect,
                source,
                srcStart: 0,             // Segundo del archivo donde empieza este fragmento
                start: 0,                // Segundo en que aparece en la línea de tiempo
                chroma: 'none',          // 'none' | 'green' | 'blue'
                chromaManual: false,
                muted: false,            // Silenciado individualmente
                locked: false,           // Bloqueado: no se puede configurar ni mover
                el: null,
                thumbs: null,
                thumbCtx: null,
                thumbKey: '',            // Qué tramo de la fuente tiene dibujado la tira
                disposed: false,         // true cuando se libera el clip
                badge: null
            });
        }, { once: true });

        video.src = url;
    });
}

function disposeClip(clip) {
    clip.disposed = true;
    if (clip.source) clip.source.disposed = true; // Corta la generación de miniaturas en curso
    if (clip.type === 'image') { if (clip.url) URL.revokeObjectURL(clip.url); return; }
    if (clip.type === 'text') { clip.textCanvas = null; return; }
    if (clip.gainNode) { try { clip.gainNode.disconnect(); } catch (e) {} }
    if (clip.audioSource) { try { clip.audioSource.disconnect(); } catch (e) {} }
    clip.video.pause();
    clip.video.removeAttribute('src');
    clip.video.load();
    URL.revokeObjectURL(clip.url);
}

function createClipElement(clip) {
    const el = document.createElement('div');
    el.className = 'clip';
    el.title = clip.name;
    el._clip = clip;
    clip.el = el;
    if (clip.source && clip.source.clips) clip.source.clips.add(clip);

    // Las imágenes muestran su propia miniatura; los videos muestran su tira de fotogramas.
    // Canvas con los frames (filmstrip): copia el tramo de la fuente que le toca a este fragmento
    const thumbs = document.createElement('canvas');
    thumbs.width = 1;
    thumbs.height = THUMB_H;
    clip.thumbs = thumbs;
    clip.thumbCtx = thumbs.getContext('2d', { alpha: false });
    clip.thumbKey = '';

    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = clip.name;
    clip.label = label;

    const badge = document.createElement('span');
    badge.className = 'clip-badge';
    clip.badge = badge;

    el.append(thumbs, label, badge);
    if (clip.type === 'image' && clip.image) {
        el.classList.add('image-clip');
        const tctx = thumbs.getContext('2d');
        tctx.clearRect(0, 0, thumbs.width, thumbs.height);
        thumbs.width = Math.max(1, Math.ceil(clip.duration * PX_PER_SEC));
        thumbs.height = THUMB_H;
        const tileW = Math.max(1, Math.round(THUMB_H * clip.aspect));
        for (let x = 0; x < thumbs.width; x += tileW) tctx.drawImage(clip.image, x, 0, Math.min(tileW, thumbs.width-x), THUMB_H);
    }
    updateClipBadge(clip);
    layoutClip(clip);

    setupClipDrag(clip);

    // En las imágenes y los textos, arrastrar el borde derecho cambia su duración exacta.
    if (clip.type === 'image' || clip.type === 'text') {
        const resize = document.createElement('div');
        resize.className = 'image-resize-handle';
        resize.title = 'Arrastra para alargar o acortar la imagen';
        el.appendChild(resize);
        resize.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || clip.locked || el.parentElement?.classList.contains('locked') || trimMode || filterMode) return;
            e.preventDefault(); e.stopPropagation(); hideMenus();
            const startX = e.clientX, startDuration = clip.duration;
            const move = ev => {
                clip.duration = Math.max(0.1, startDuration + (ev.clientX - startX) / PX_PER_SEC);
                layoutClip(clip); fitTimeline(); requestRender();
            };
            const up = () => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', up);
                commit(); refreshPreview();
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up, { once: true });
        });
    }

    if (clip.type === 'text') {
        el.addEventListener('dblclick', (e) => {
            e.preventDefault();
            openTextPopup(clip);
        });
    }

    el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation(); // Evita que se abra el menú de la fila
        showClipContextMenu(e.clientX, e.clientY, clip);
    });

    return el;
}

// Coloca el clip dentro de una fila en su posición de tiempo
function placeClip(row, clip) {
    if (!clip.el) createClipElement(clip);
    refreshClipLook(clip);
    layoutClip(clip);
    row.appendChild(clip.el);
}

// Aspecto del clip según sus datos: color/clase de los audios y etiqueta de estado.
// (Se llama al colocar el clip, también al Deshacer / Rehacer, así todo queda al día.)
function refreshClipLook(clip) {
    if (clip.type === 'text') {
        clip.el.classList.add('text-clip');
        syncTextLabel(clip);
    }
    if (clip.type === 'audio') {
        clip.el.classList.add('audio-clip');
        clip.el.style.setProperty('--audio-color', clip.color || AUDIO_DEFAULT_COLOR);
    }
    updateClipBadge(clip);
}

// Posición y ancho del clip en la línea de tiempo (y su tira de fotogramas)
function layoutClip(clip) {
    clip.el.style.left = `${clip.start * PX_PER_SEC}px`;
    clip.el.style.width = `${clip.duration * PX_PER_SEC}px`;
    drawClipFilmstrip(clip);
}

// Dibuja en la tira del fragmento el tramo [srcStart, srcStart + duration] de la tira completa de la fuente

// Aplica los filtros preestablecidos y ajustes de imagen al canvas de miniaturas de la fila
function applyEffectsToFilmstrip(clip, ctx, w, h) {
    const hasFilter = clip.filterType && clip.filterType !== 'none' && (clip.intensity ?? 100) > 0;
    const adj = getClipAdjustments(clip);
    const hasAdj = Object.keys(ADJUSTMENT_DEFAULTS).some(k => k !== 'hslColors' && Number(adj[k] || 0) !== 0) || adj.hslColors.length > 0;
    if (!hasFilter && !hasAdj) return;

    const fit = { x: 0, y: 0, w, h };
    if (hasFilter) applyVideoFilters(ctx, clip, fit, w, h);
    if (hasAdj) applyClipAdjustments(ctx, clip, fit, w, h);
}

function drawClipFilmstrip(clip, force = false) {
    const cv = clip.thumbs;
    const ctx = clip.thumbCtx;
    if (!cv || !ctx) return;
    if (clip.type === 'audio') { drawAudioWaveform(clip, force); return; }
    if (clip.type === 'text') {
        const fxKey = `${clip.filterType || 'none'}|${clip.intensity ?? 100}|${JSON.stringify(getClipAdjustments(clip))}`;
        drawTextStrip(clip, force || clip._lastTextFx !== fxKey);
        clip._lastTextFx = fxKey;
        applyEffectsToFilmstrip(clip, ctx, cv.width, cv.height);
        return;
    }

    const fxKey = `${clip.filterType || 'none'}|${clip.intensity ?? 100}|${JSON.stringify(getClipAdjustments(clip))}`;

    if (clip.type === 'image') {
        const w = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(clip.duration * PX_PER_SEC)));
        const key = `img|${w}|${fxKey}`;
        if (!force && clip.thumbKey === key) return;
        clip.thumbKey = key;

        if (cv.width !== w) cv.width = w;
        if (cv.height !== THUMB_H) cv.height = THUMB_H;
        ctx.fillStyle = '#202020'; ctx.fillRect(0, 0, cv.width, cv.height);
        const imgSrc = getImageDrawable(clip);
        if (imgSrc) {
            const tileW = Math.max(1, Math.round(THUMB_H * clip.aspect));
            for (let x = 0; x < cv.width; x += tileW) ctx.drawImage(imgSrc, x, 0, Math.min(tileW, cv.width - x), THUMB_H);
            applyEffectsToFilmstrip(clip, ctx, cv.width, cv.height);
        }
        return;
    }
    const strip = clip.source && clip.source.thumbs;
    if (!strip) return;

    const key = `${clip.srcStart.toFixed(3)}|${clip.duration.toFixed(3)}|${fxKey}`;
    if (!force && clip.thumbKey === key) return;
    clip.thumbKey = key;

    const w = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(clip.duration * PX_PER_SEC)));
    if (cv.width !== w) cv.width = w;          // (cambiar el ancho limpia el canvas)
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(0, 0, cv.width, cv.height);

    const k = strip.width / clip.source.duration;   // px de la tira por segundo de video
    const sx = Math.max(0, clip.srcStart * k);
    const sw = Math.min(strip.width - sx, clip.duration * k);
    if (sw > 0) {
        ctx.drawImage(strip, sx, 0, sw, strip.height, 0, 0, cv.width, cv.height);
        applyEffectsToFilmstrip(clip, ctx, cv.width, cv.height);
    }
}

// Cuando la fuente tiene fotogramas nuevos, vuelve a dibujar todos sus fragmentos
function refreshFilmstrips(source) {
    for (const clip of source.clips) {
        if (clip.el && clip.el.isConnected) drawClipFilmstrip(clip, true);
        else clip.thumbKey = ''; // Se redibuja cuando vuelva a la línea de tiempo (Deshacer / Rehacer)
    }
}

function deleteClip(clip) {
    const row = clip.el.parentElement;
    if (clip.locked || (row && row.classList.contains('locked'))) return;
    if (clip.video) clip.video.pause();
    clip.el.remove(); // El clip sigue guardado, así Ctrl+Z puede recuperarlo
    commit();
    refreshPreview();
}

// Actualiza la etiqueta de la esquina del clip y su aspecto de bloqueado
function updateClipBadge(clip) {
    const parts = [];
    if (clip.chroma === 'green') parts.push('Pantalla verde');
    if (clip.chroma === 'blue') parts.push('Pantalla azul');
    if (clip.chroma === 'checker') parts.push('Fondo a cuadros');
    if (clip.cropMaskSaved && clip.cropMaskSaved.length > 0) parts.push('Recortado');
    if (clip.filterType && clip.filterType !== 'none') parts.push(`Filtro: ${clip.filterType} (${clip.intensity ?? 100}%)`);
    if (clip.muted) parts.push('Silenciado');
    if (clip.volume != null && clip.volume < 1) parts.push(`Vol. ${Math.round(clip.volume * 100)}%`);
    if (clip.locked) parts.push('Bloqueado');

    clip.badge.textContent = parts.join(' · ');
    clip.el.classList.toggle('locked', !!clip.locked);
    clip.el.classList.toggle('is-muted', !!clip.muted);
}

function setClipMuted(clip, muted) {
    if (clip.locked) return; // Un clip bloqueado no se puede configurar
    clip.muted = muted;
    updateClipBadge(clip);
    commit();
    syncClips();
}

function setClipLocked(clip, locked) {
    clip.locked = locked;
    updateClipBadge(clip);
    commit();
}

function setClipChroma(clip, mode) {
    if (clip.locked) return; // Un clip bloqueado no se puede configurar
    clip.chroma = mode;
    clip.chromaManual = true; // Desactiva la detección automática
    updateClipBadge(clip);
    requestRender();
}

// --- Miniaturas (fotogramas de la tira de cada clip) ---------------------
// Pensado para PCs con poca RAM / CPU lenta y videos HD largos:
//  - Solo hay UN decodificador extra a la vez, sin precarga, y se cierra al terminar
//    (también se cierra mientras el usuario reproduce o exporta, para no quitarle recursos)
//  - Cada salto tiene tiempo de espera y reintentos; si el decodificador se traba, se abre otro
//  - Se dibuja de grueso a fino (cada 8ª miniatura, luego 4ª, 2ª y todas): la tira se ve
//    completa desde el principio y se va afinando, así nunca queda en gris
//  - Lo que aún no se pudo capturar se rellena con la miniatura real más cercana
//  - Si al final faltan miniaturas se hacen hasta THUMB_ROUNDS vueltas más para completarlas
const THUMB_SEEK_TIMEOUT = 10000;  // ms que se espera un salto (se multiplica en cada reintento)
const THUMB_TRIES = 3;             // Intentos por miniatura antes de darla por fallida
const THUMB_ROUNDS = 3;            // Vueltas completas para completar las que falten
const THUMB_MAX_FAILS = 3;         // Fallos seguidos antes de pasar a la siguiente vuelta
const THUMB_MAX_REOPENS = 12;      // Veces máximas que se vuelve a abrir el decodificador por clip

let thumbQueue = Promise.resolve();

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function queueThumbnails(clip) {
    const source = clip.source;
    if (source.thumbBusy) return; // Ya se está generando (o está esperando su turno)
    source.thumbBusy = true;
    thumbQueue = thumbQueue
        .then(() => buildThumbnails(source))
        .catch((err) => console.warn('No se pudieron generar las miniaturas de', clip.name, err))
        .finally(() => { source.thumbBusy = false; });
}

// Abre un <video> aparte, sin sonido y sin precarga, solo para sacar fotogramas
function openThumbVideo(url) {
    return new Promise((resolve) => {
        const v = document.createElement('video');
        v.muted = true;
        v.preload = 'metadata';          // No guarda en memoria lo que no necesita
        v.playsInline = true;
        v.disablePictureInPicture = true;

        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            v.removeEventListener('loadedmetadata', onMeta);
            v.removeEventListener('error', onError);
            if (ok) {
                resolve(v);
            } else {
                closeThumbVideo(v);
                resolve(null);
            }
        };
        const onMeta = () => finish(!!v.videoWidth);
        const onError = () => finish(false);
        const timer = setTimeout(() => finish(false), 15000);

        v.addEventListener('loadedmetadata', onMeta);
        v.addEventListener('error', onError);
        v.src = url;
    });
}

// Libera el decodificador y la memoria del <video> auxiliar
function closeThumbVideo(v) {
    if (!v) return;
    v.pause();
    v.removeAttribute('src');
    v.load();
}

// Salta a un segundo y espera a que ese fotograma esté realmente listo para dibujarse
function seekVideo(v, t, ms) {
    return new Promise((resolve) => {
        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            v.removeEventListener('seeked', check);
            v.removeEventListener('canplay', check);
            v.removeEventListener('loadeddata', check);
            v.removeEventListener('error', onError);
            resolve(ok);
        };
        const ready = () => !v.seeking && v.readyState >= 2;
        const check = () => { if (ready()) finish(true); };
        const onError = () => finish(false);
        const timer = setTimeout(() => finish(ready()), ms);

        v.addEventListener('seeked', check);
        v.addEventListener('canplay', check);
        v.addEventListener('loadeddata', check);
        v.addEventListener('error', onError);

        if (Math.abs(v.currentTime - t) < 0.001) t += 0.02; // Si ya está ahí, 'seeked' podría no avisar
        v.currentTime = t;
    });
}

// Captura el fotograma de un segundo, con varios intentos (cada uno espera más que el anterior)
async function captureFrame(v, t, source) {
    for (let attempt = 0; attempt < THUMB_TRIES; attempt++) {
        if (v.error || source.disposed) return false;
        const target = Math.max(0.01, Math.min(source.duration - 0.05, t + attempt * 0.3));
        if (await seekVideo(v, target, THUMB_SEEK_TIMEOUT * (attempt + 1))) return true;
    }
    return false;
}

// La generación espera mientras se reproduce o se exporta
async function waitUntilIdle(source) {
    while ((clock.playing || exporting) && !source.disposed) await sleep(300);
}

/**
 * Extrae fotogramas del video en varias pasadas (de grueso a fino) usando un único decodificador
 * auxiliar que se pausa automáticamente si el usuario reproduce o exporta.
 */
async function buildThumbnails(source) {
    if (source.disposed) return;

    const canvas = source.thumbs;
    const ctx = source.thumbCtx || canvas.getContext('2d');
    const H = canvas.height;

    // Medidas "en pantalla": cada miniatura respeta la proporción del video. Si el clip es tan largo
    // que el canvas quedó limitado a MAX_THUMB_W, se dibuja comprimido (k < 1) y el navegador
    // lo estira de vuelta, así que no se deforma ni se pierde ninguna parte del clip.
    const screenW = source.duration * PX_PER_SEC;
    const tileW = Math.max(16, Math.round(H * source.aspect));
    const tiles = Math.max(1, Math.ceil(screenW / tileW));
    const k = canvas.width / screenW;

    const tileRect = (i) => {
        const x0 = Math.round(i * tileW * k);
        return { x: x0, w: Math.max(1, Math.round((i + 1) * tileW * k) - x0) };
    };
    const tileTime = (i) => {
        const frac = Math.min(0.999, (i * tileW + tileW / 2) / screenW);
        return Math.max(0.01, Math.min(source.duration - 0.05, frac * source.duration));
    };

    // Orden de trabajo: de grueso a fino
    const passes = [];
    const seen = new Uint8Array(tiles);
    for (const stride of [8, 4, 2, 1]) {
        const pass = [];
        for (let i = 0; i < tiles; i += stride) {
            if (!seen[i]) { seen[i] = 1; pass.push(i); }
        }
        passes.push(pass);
    }

    const real = new Uint8Array(tiles); // 1 = fotograma real ya dibujado

    // Rellena las miniaturas pendientes copiando la real más cercana hacia la izquierda
    const fillGaps = () => {
        let src = real.indexOf(1);
        if (src < 0) return;
        for (let i = 0; i < tiles; i++) {
            if (real[i]) { src = i; continue; }
            const s = tileRect(src);
            const d = tileRect(i);
            ctx.drawImage(canvas, s.x, 0, s.w, H, d.x, 0, d.w, H);
        }
    };

    let lastRefresh = 0;
    let tv = null;
    let retries = 0;
    const openVideo = async (isRetry) => {
        closeThumbVideo(tv);
        tv = null;
        if (isRetry && ++retries > THUMB_MAX_REOPENS) return false;
        tv = await openThumbVideo(source.url);
        return !!tv;
    };

    try {
        for (let round = 0; round < THUMB_ROUNDS && !source.disposed; round++) {
            if (real.indexOf(0) < 0) break;                      // Ya están todas
            if (round > 0) await sleep(2000 * round);            // Respira antes de reintentar
            if (!(await openVideo(round > 0))) continue;

            let fails = 0;
            outer:
            for (const pass of passes) {
                for (const i of pass) {
                    if (real[i]) continue;
                    if (source.disposed) return;

                    // Mientras el usuario reproduce o exporta, se libera el decodificador y se espera
                    if (clock.playing || exporting) {
                        closeThumbVideo(tv);
                        tv = null;
                        await waitUntilIdle(source);
                        if (source.disposed) return;
                        if (!(await openVideo(false))) break outer;
                    }

                    if (await captureFrame(tv, tileTime(i), source)) {
                        const r = tileRect(i);
                        ctx.drawImage(tv, r.x, 0, r.w, H);
                        real[i] = 1;
                        fails = 0;

                        // Con el primer fotograma se detecta si el video tiene pantalla verde o azul
                        if (i === 0) {
                            const mode = detectChromaBackground(tv);
                            if (mode !== 'none') applyDetectedChroma(source, mode);
                        }

                        // Cada tanto se refrescan las tiras de los fragmentos para verlas llenarse
                        if (performance.now() - lastRefresh > 800) {
                            lastRefresh = performance.now();
                            refreshFilmstrips(source);
                        }
                    } else {
                        // El decodificador quedó trabado: se descarta y se abre uno nuevo
                        if (++fails >= THUMB_MAX_FAILS) break outer;
                        if (!(await openVideo(true))) break outer;
                    }
                }
                fillGaps(); // Al terminar cada pasada la tira ya se ve completa
                refreshFilmstrips(source);
            }
            fillGaps();     // También si la vuelta se cortó por fallos seguidos
            refreshFilmstrips(source);
        }
    } finally {
        fillGaps();
        refreshFilmstrips(source);
        closeThumbVideo(tv);
    }
}

// Aplica el chroma detectado a todos los fragmentos de esa fuente (salvo los que el usuario ya configuró)
function applyDetectedChroma(source, mode) {
    for (const c of source.clips) {
        if (c.chromaManual || c.locked) continue;
        c.chroma = mode;
        if (c.badge) updateClipBadge(c);
    }
    requestRender();
}

// Mira el borde del frame: si es mayormente verde o azul intenso, es una pantalla de chroma
function detectChromaBackground(video) {
    const W = 64, H = 36;
    const probe = document.createElement('canvas');
    probe.width = W;
    probe.height = H;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;

    let green = 0, blue = 0, total = 0;
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            if (!(x < 4 || x >= W - 4 || y < 3 || y >= H - 3)) continue;
            const i = (y * W + x) * 4;
            const r = d[i], g = d[i + 1], b = d[i + 2];
            total++;
            if (g > 80 && g > r * 1.35 && g > b * 1.35) green++;
            else if (b > 80 && b > r * 1.4 && b > g * 1.25) blue++;
        }
    }

    if (green / total > 0.6) return 'green';
    if (blue / total > 0.6) return 'blue';
    return 'none';
}

// =====================================================================
//  Arrastrar clips (vertical = jerarquía, horizontal = tiempo)
// =====================================================================
function clipsInRow(row, except) {
    return Array.from(row.children)
        .filter(el => el._clip && el._clip !== except)
        .map(el => el._clip);
}

function overlapsAny(row, clip, start) {
    const end = start + clip.duration;
    return clipsInRow(row, clip).some(o =>
        start < o.start + o.duration - EPS && end > o.start + EPS
    );
}

// Posición libre más cercana a la deseada (los clips de una misma fila no se pisan)
function findFreeStart(row, clip, desired) {
    desired = Math.max(0, desired);
    if (!overlapsAny(row, clip, desired)) return desired;

    const candidates = [0];
    clipsInRow(row, clip).forEach(o => {
        candidates.push(o.start + o.duration, o.start - clip.duration);
    });

    let best = null;
    for (const c of candidates) {
        if (c < 0 || overlapsAny(row, clip, c)) continue;
        if (best === null || Math.abs(c - desired) < Math.abs(best - desired)) best = c;
    }
    return best === null ? desired : best;
}

function rowFromPoint(y) {
    const rows = Array.from(rowsContainer.children);
    if (!rows.length) return null;
    for (const r of rows) {
        const b = r.getBoundingClientRect();
        if (y >= b.top && y < b.bottom) return r;
    }
    return y < rows[0].getBoundingClientRect().top ? rows[0] : rows[rows.length - 1];
}

/**
 * Configura el arrastre con puntero de un clip: moverlo verticalmente cambia su pista/capa
 * y moverlo horizontalmente ajusta su segundo de inicio evitando solapamientos.
 */
function setupClipDrag(clip) {
    const el = clip.el;

    el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const homeRow = el.parentElement;
        if (!homeRow || homeRow.classList.contains('locked') || clip.locked) return;

        e.preventDefault();
        hideMenus();

        const startX = e.clientX;
        const startY = e.clientY;
        const originStart = clip.start;
        let moved = false;

        const onMove = (ev) => {
            if (!moved) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
                moved = true;
                el.classList.add('dragging');
            }

            // Vertical: cambia de fila (y por lo tanto de capa)
            const target = rowFromPoint(ev.clientY);
            if (target && target !== el.parentElement && !target.classList.contains('locked')) {
                target.appendChild(el);
            }

            // Horizontal: cambia el segundo en el que aparece
            clip.start = Math.max(0, originStart + (ev.clientX - startX) / PX_PER_SEC);
            el.style.left = `${clip.start * PX_PER_SEC}px`;
            el.classList.toggle('invalid', overlapsAny(el.parentElement, clip, clip.start));
        };

        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            el.classList.remove('dragging', 'invalid');
            if (!moved) return;

            const row = el.parentElement;
            clip.start = findFreeStart(row, clip, clip.start);
            el.style.left = `${clip.start * PX_PER_SEC}px`;

            if (row === homeRow && Math.abs(clip.start - originStart) < EPS) return;

            fitTimeline();
            commit();
            refreshPreview();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    });
}

// =====================================================================
//  Reproducción y composición
// =====================================================================
const pctx = previewCanvas.getContext('2d');
const scratch = document.createElement('canvas');
scratch.width = PREVIEW_W;
scratch.height = PREVIEW_H;
const sctx = scratch.getContext('2d', { willReadFrequently: true });

// Recorre los clips de abajo hacia arriba (la fila superior es la última = queda encima)
function forEachClipBottomUp(callback) {
    const rows = Array.from(rowsContainer.children);
    for (let i = rows.length - 1; i >= 0; i--) {
        for (const el of rows[i].children) {
            if (el._clip) callback(el._clip, rows[i]);
        }
    }
}

// Segundo en el que termina el último clip
function contentEnd() {
    let end = 0;
    forEachClipBottomUp(clip => { end = Math.max(end, clip.start + clip.duration); });
    return end;
}

// ¿Hay algún clip activo cuyo video todavía no tiene un frame listo? (está buscando / cargando)
function hasUnreadyActiveClip() {
    let unready = false;
    forEachClipBottomUp((clip) => {
        const local = clock.t - clip.start;
        if (local < 0 || local >= clip.duration) return;
        if (clip.type === 'image' || clip.type === 'audio' || clip.type === 'text') return;
        const v = clip.video;
        if (v.seeking || v.readyState < 2 || !v.videoWidth) unready = true;
    });
    return unready;
}

// Reemplaza la función render() por esta versión que soporta relaciones de aspecto dinámicas:
const frameDelay = { buf: [], pool: [], last: 0 };

// Cuánto hay que retrasar la imagen ahora mismo (0 = nada)
function currentAvDelay() {
    if (!audioCtx || !currentProjectId || !projects[currentProjectId]) return 0;
    const routed = Object.values(currentProject().clips).some(c => c.gainNode);
    if (!routed) return 0; // Sin Web Audio el navegador ya sincroniza solo
    return exporting ? AV_DELAY_EXPORT : AV_DELAY_PREVIEW;
}

function clearFrameDelay() {
    frameDelay.buf.length = 0;
    frameDelay.pool.length = 0;
}

// Dibuja en la vista previa el cuadro de hace "delay" segundos
function showDelayedFrame(now, delay) {
    const buf = frameDelay.buf;
    if (!buf.length) return;

    const limit = now - delay * 1000;
    let idx = 0;
    while (idx + 1 < buf.length && buf[idx + 1].t <= limit) idx++;

    // Los cuadros anteriores al mostrado ya no hacen falta: se reciclan
    for (let i = 0; i < idx; i++) frameDelay.pool.push(buf[i].canvas);
    buf.splice(0, idx);

    pctx.drawImage(buf[0].canvas, 0, 0, previewCanvas.width, previewCanvas.height);
}

function render() {
    renderQueued = false;
    if (renderFrozen) return; // Se está preparando un corte: la vista previa conserva su último cuadro

    const delay = clock.playing ? currentAvDelay() : 0;

    // En pausa (o sin Web Audio) se dibuja directo, sin retraso
    if (delay <= 0) {
        clearFrameDelay();
        renderComposite(pctx);
        return;
    }

    // Reproduciendo: se compone en un lienzo aparte y se muestra el de hace "delay" segundos
    const now = performance.now();
    if (!frameDelay.buf.length || now - frameDelay.last >= FRAME_CAPTURE_MS) {
        const w = previewCanvas.width;
        const h = previewCanvas.height;
        const frame = frameDelay.pool.pop() || document.createElement('canvas');
        if (frame.width !== w) frame.width = w;
        if (frame.height !== h) frame.height = h;
        renderComposite(frame.getContext('2d'));
        frameDelay.buf.push({ t: now, canvas: frame });
        frameDelay.last = now;
    }
    showDelayedFrame(now, delay);
}

// Composición de todas las capas en el contexto que se le pase
/**
 * Dibuja el fotograma completo del segundo actual (clock.t) apilando todas las capas visibles
 * de abajo hacia arriba (la fila superior del timeline queda por encima de las demás).
 */
function renderComposite(ctx) {
    const canvasW = previewCanvas.width;
    const canvasH = previewCanvas.height;

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvasW, canvasH);
    if (!currentProjectId) return;

    forEachClipBottomUp((clip) => {
        const local = clock.t - clip.start;
        if (local < 0 || local >= clip.duration) return;

        // Los audios no se dibujan en la vista previa (solo se oyen); su fila no influye en nada
        if (clip.type === 'audio') return;

        // Fuente a dibujar: la imagen o el cuadro actual del video (si todavía no hay cuadro listo, se omite)
        let source;
        if (clip.type === 'text') {
            source = textSurface(clip);
            if (!source) return;
        } else if (clip.type === 'image') {
            const img = getImageDrawable(clip);
            if (!img) return;
            source = img;
        } else {
            const v = clip.video;
            if (!v || v.readyState < 2 || !v.videoWidth) return;
            source = v;
        }

        const fit = clipFit(clip, canvasW, canvasH);
        if (!fit) return;
        drawClipLayer(ctx, clip, source, fit, canvasW, canvasH);
    });
}

// Rectángulo (centrado y ajustado al lienzo) que ocupa la capa SIN ninguna transformación
function clipFit(clip, canvasW, canvasH) {
    // Texto: se ve a su tamaño de letra real (no se estira para llenar el lienzo como una imagen)
    if (clip.type === 'text') {
        const tc = textSurface(clip);
        if (!tc) return null;
        const k = canvasH / PREVIEW_H;
        const tw = Math.max(1, Math.round(tc.width / clip.textSS * k));
        const th = Math.max(1, Math.round(tc.height / clip.textSS * k));
        return { x: Math.round((canvasW - tw) / 2), y: Math.round((canvasH - th) / 2), w: tw, h: th };
    }
    let sw, sh;
    if (clip.type === 'image') {
        const img = clip.image;
        if (!img || !img.naturalWidth) return null;
        sw = img.naturalWidth; sh = img.naturalHeight;
    } else {
        const v = clip.video;
        if (!v || !v.videoWidth) return null;
        sw = v.videoWidth; sh = v.videoHeight;
    }
    const s = Math.min(canvasW / sw, canvasH / sh);
    const w = Math.max(1, Math.round(sw * s));
    const h = Math.max(1, Math.round(sh * s));
    return { x: Math.round((canvasW - w) / 2), y: Math.round((canvasH - h) / 2), w, h };
}

// ¿La capa tiene posición, escala o rotación distintas a las originales?
function hasTransform(t) {
    return !!t && (t.x !== 0 || t.y !== 0 || t.r !== 0 || t.sx !== 1 || t.sy !== 1);
}

// Dibuja una capa (con su quitar-fondo y su transformación). Esto se usa tanto en la vista previa como
// al exportar, así lo que ves en pantalla completa es exactamente lo que se guarda en el video.
//   tf.x / tf.y  = desplazamiento del centro (fracción del ancho / alto del lienzo)
//   tf.sx / tf.sy = escala horizontal / vertical (1 = tamaño original)
//   tf.r         = rotación en grados
let filterLayerCanvas = document.createElement('canvas');
let filterLayerCtx = filterLayerCanvas.getContext('2d', { willReadFrequently: true });

/**
 * Renderiza una capa individual aplicando Chroma Key, transformaciones espaciales (posición,
 * rotación, escala), filtros preestablecidos y ajustes de color/luz.
 */
function drawClipLayer(ctx, clip, source, fit, canvasW, canvasH) {
    if (!fit || !source) return;
    const { x, y, w, h } = fit;
    const t = clip.tf || { x: 0, y: 0, r: 0, sx: 1, sy: 1 };
    const moved = hasTransform(t);
    const keyed = clip.chroma !== 'none';

    if (filterLayerCanvas.width !== canvasW || filterLayerCanvas.height !== canvasH) {
        filterLayerCanvas.width = canvasW;
        filterLayerCanvas.height = canvasH;
        filterLayerCtx = filterLayerCanvas.getContext('2d', { willReadFrequently: true });
    }
    filterLayerCtx.clearRect(0, 0, canvasW, canvasH);

    let layerSource = source;
    if (keyed) {
        sctx.clearRect(0, 0, canvasW, canvasH);
        sctx.drawImage(source, x, y, w, h);
        applyChromaKey(sctx, x, y, w, h, clip.chroma);
        layerSource = scratch;
    }

    if (!moved) {
        if (keyed) filterLayerCtx.drawImage(layerSource, 0, 0, canvasW, canvasH);
        else filterLayerCtx.drawImage(layerSource, x, y, w, h);
    } else {
        filterLayerCtx.save();
        filterLayerCtx.translate(x + w / 2 + (t.x || 0) * canvasW, y + h / 2 + (t.y || 0) * canvasH);
        filterLayerCtx.rotate((t.r || 0) * Math.PI / 180);
        filterLayerCtx.scale(t.sx ?? 1, t.sy ?? 1);
        if (keyed) filterLayerCtx.drawImage(layerSource, x, y, w, h, -w / 2, -h / 2, w, h);
        else filterLayerCtx.drawImage(layerSource, -w / 2, -h / 2, w, h);
        filterLayerCtx.restore();
    }

    applyVideoFilters(filterLayerCtx, clip, fit, canvasW, canvasH);
    applyClipAdjustments(filterLayerCtx, clip, fit, canvasW, canvasH);
    ctx.drawImage(filterLayerCanvas, 0, 0);
}

function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(render);
}

// Quita el fondo verde o azul volviendo transparentes los píxeles dominados por ese canal
/**
 * Elimina el fondo de color sólido (verde o azul) o cuadrícula gris/blanca volviendo
 * transparentes los píxeles coincidentes en el lienzo temporal.
 */
function applyChromaKey(ctx, x, y, w, h, mode) {
    const img = ctx.getImageData(x, y, w, h);
    const d = img.data;

    if (mode === 'checker') {
        // Detecta y vuelve transparentes los cuadros grises claros y blancos del fondo falso
        for (let i = 0; i < d.length; i += 4) {
            const r = d[i], g = d[i + 1], b = d[i + 2];
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            // Si el color es casi neutro (gris/blanco) y tiene alta luminosidad
            if ((max - min < 15) && (max > 160)) {
                d[i + 3] = 0; // Transparente
            }
        }
    } else {
        const kc = mode === 'green' ? 1 : 2;   
        const o1 = 0;                          
        const o2 = mode === 'green' ? 2 : 1;   

        for (let i = 0; i < d.length; i += 4) {
            const key = d[i + kc];
            const a = d[i + o1];
            const b = d[i + o2];
            const other = a > b ? a : b;
            const diff = key - other;

            if (diff > CHROMA_MIN_DIFF) {
                const k = diff / key;
                if (k >= CHROMA_K2) {
                    d[i + 3] = 0;                                         
                } else {
                    if (k > CHROMA_K1) {
                        d[i + 3] = d[i + 3] * (CHROMA_K2 - k) / (CHROMA_K2 - CHROMA_K1); 
                    }
                    d[i + kc] = other;                                    
                }
            }
        }
    }

    ctx.putImageData(img, x, y);
}

// Pone cada video en el punto correcto: reproduce los activos, pausa el resto
/**
 * Sincroniza el estado de reproducción, tiempo interno, velocidad y volumen de todos los
 * elementos <video> y <audio> activos con el reloj maestro de la línea de tiempo.
 */
function syncClips() {
    if (!currentProjectId) return;

    // Volumen general: solo afecta a los parlantes, nunca a lo que se graba al exportar
    if (speakerGain) speakerGain.gain.value = exporting ? 0 : (masterMuted ? 0 : masterVolume);
    const tolerance = (exporting ? 0.6 : DRIFT_TOLERANCE) * Math.max(1, playbackSpeed); // A más velocidad, el desfase (en segundos del archivo) crece, así que se tolera más // Al exportar se evitan saltos innecesarios

    for (const clip of Object.values(currentProject().clips)) {
        if (clip.type === 'image' || clip.type === 'text') continue;
        const v = clip.video;

        if (!clip.el || !clip.el.isConnected) { // Clip eliminado o fuera de pantalla
            if (!v.paused) v.pause();
            continue;
        }

        const row = clip.el.parentElement;
        const local = clock.t - clip.start;
        const active = local >= 0 && local < clip.duration;
        const srcT = clip.srcStart + local; // Segundo del ARCHIVO que corresponde a este instante

        if (!active) {
            if (!v.paused) v.pause();
            // Deja listo el primer frame del fragmento para cuando llegue su momento
            if (local < 0 && Math.abs(v.currentTime - clip.srcStart) > 0.05 && !v.seeking) {
                v.currentTime = clip.srcStart;
            }
            continue;
        }

        // Velocidad: el video / audio se reproduce al multiplicador elegido (el audio conserva su tono)
        if (v.playbackRate !== playbackSpeed) v.playbackRate = playbackSpeed;

        const silent = clip.muted || row.classList.contains('muted');
        const clipVol = clip.volume ?? 1; // Volumen individual del clip
        if (clip.gainNode) {
            // Con el audio mezclado por Web Audio, el silencio se controla con la ganancia del clip
            const g = silent ? 0 : clipVol;
            if (clip.gainNode.gain.value !== g) clip.gainNode.gain.value = g;
            if (v.muted) v.muted = false;
            if (v.volume !== 1) v.volume = 1;
        } else {
            const wantMuted = masterMuted || silent;
            if (v.muted !== wantMuted) v.muted = wantMuted;
            const vol = masterVolume * clipVol;
            if (v.volume !== vol) v.volume = vol;
        }

        if (clock.playing) {
            if (Math.abs(v.currentTime - srcT) > tolerance) v.currentTime = srcT;
            if (v.paused) v.play().catch(() => {});
        } else {
            if (!v.paused) v.pause();
            if (Math.abs(v.currentTime - srcT) > 0.03) v.currentTime = srcT;
        }
    }
}

function formatTime(t) {
    const tenths = Math.round(Math.max(0, t) * 10);
    const m = Math.floor(tenths / 600);
    const s = Math.floor((tenths % 600) / 10);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths % 10}`;
}

function updatePlayhead() {
    // La línea roja (2px de ancho) nunca se sale del borde derecho de la tabla
    const x = Math.min(clock.t * PX_PER_SEC + 1, timelineWidthPx - 1);
    playhead.style.left = `${x}px`;
    timeDisplay.textContent = `${formatTime(clock.t)} / ${formatTime(contentEnd())}`;
    updateFullscreenUI();
}

function refreshPreview() {
    syncClips();
    render();
    updatePlayhead();
}

function tick(ts) {
    if (!clock.playing) return;

    clock.t += Math.max(0, (ts - clock.last) / 1000) * playbackSpeed; // La línea de tiempo avanza a la velocidad elegida
    clock.last = ts;

    const end = contentEnd();
    if (clock.t >= end) {
        clock.t = Math.max(0, end - 0.001); // Se queda en el último frame
        pause();
        return;
    }

    syncClips();
    render();
    updatePlayhead();
    clock.raf = requestAnimationFrame(tick);
}

function play() {
    if (!currentProjectId || trimMode || filterMode) return;
    const end = contentEnd();
    if (end <= 0 || clock.playing) return;

    if (clock.t >= end - 0.01) clock.t = 0; // Si estaba al final, empieza de nuevo

    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

    clock.playing = true;
    clock.last = performance.now();
    syncClips();
    clock.raf = requestAnimationFrame(tick);
    updateFullscreenUI();
    showFsControls(); // Inicia el conteo para ocultar los controles en pantalla completa
}

function pause() {
    clock.playing = false;
    cancelAnimationFrame(clock.raf);
    videoPlayerContainer.classList.remove('idle'); // En pausa los controles siempre se ven
    refreshPreview();
}

function replay() {
    if (!currentProjectId || trimMode || filterMode) return;
    pause();
    clock.t = 0;
    play();
}

function seek(t) {
    if (trimMode || filterMode) return; // En modo recortes o filtros el cabezal no se mueve
    clock.t = Math.min(Math.max(0, t), timelineSeconds()); // Entre 0 y el final de la tabla
    if (clock.playing) clock.last = performance.now();
    refreshPreview();
}

// Detiene todo (al salir del proyecto)
function stopPlayback() {
    clock.playing = false;
    cancelAnimationFrame(clock.raf);
    if (currentProjectId && projects[currentProjectId]) {
        Object.values(projects[currentProjectId].clips).forEach(c => { if (c.video) c.video.pause(); });
    }
}

playBtn.addEventListener('click', play);
pauseBtn.addEventListener('click', pause);
replayBtn.addEventListener('click', replay);

// --- Volumen ---
volumeSlider.addEventListener('input', (e) => {
    masterVolume = parseFloat(e.target.value);
    masterMuted = masterVolume === 0;
    syncClips();
});

volumeBtn.addEventListener('click', () => {
    masterMuted = !masterMuted;
    if (!masterMuted && masterVolume === 0) masterVolume = 1;
    volumeSlider.value = masterMuted ? 0 : masterVolume;
    syncClips();
});

// --- Pantalla completa ---
fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        if (videoPlayerContainer.requestFullscreen) {
            videoPlayerContainer.requestFullscreen();
        } else if (videoPlayerContainer.webkitRequestFullscreen) { /* Safari */
            videoPlayerContainer.webkitRequestFullscreen();
        } else if (videoPlayerContainer.msRequestFullscreen) { /* IE11 */
            videoPlayerContainer.msRequestFullscreen();
        }
    } else if (document.exitFullscreen) {
        document.exitFullscreen();
    } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
    }
});

// Marca el contenedor cuando entra / sale de pantalla completa (el CSS usa esta clase)
function onFullscreenChange() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    videoPlayerContainer.classList.toggle('is-fullscreen', fsEl === videoPlayerContainer);
    showFsControls();
    updateFullscreenUI();
}
document.addEventListener('fullscreenchange', onFullscreenChange);
document.addEventListener('webkitfullscreenchange', onFullscreenChange);

// =====================================================================
//  Controles de pantalla completa (estilo YouTube)
//  - Botón play / pausa
//  - Barra para ir a un momento exacto (click o arrastre)
//  - Se ocultan solos tras 2,5 s sin mover el mouse (solo mientras se reproduce)
// =====================================================================
const FS_HIDE_MS = 2500;
let scrubbing = false;
let scrubResume = false;
let idleTimer = 0;

// Refresca barra de progreso, tiempo y el icono de play / pausa
function updateFullscreenUI() {
    const end = contentEnd();
    const frac = end > 0 ? Math.min(1, clock.t / end) : 0;
    fsSeekFill.style.width = `${frac * 100}%`;
    fsSeekThumb.style.left = `${frac * 100}%`;
    fsTime.textContent = `${formatTime(clock.t)} / ${formatTime(end)}`;
    fsPlayBtn.textContent = clock.playing ? '❚❚' : '▶';
    updateTransformOverlay(); // Mantiene la caja de selección sobre la capa elegida
}

function showFsControls() {
    videoPlayerContainer.classList.remove('idle');
    clearTimeout(idleTimer);
    if (!videoPlayerContainer.classList.contains('is-fullscreen')) return;

    idleTimer = setTimeout(() => {
        if (clock.playing && !scrubbing) videoPlayerContainer.classList.add('idle');
    }, FS_HIDE_MS);
}

videoPlayerContainer.addEventListener('mousemove', showFsControls);
videoPlayerContainer.addEventListener('pointerdown', showFsControls);

fsPlayBtn.addEventListener('click', () => {
    if (clock.playing) pause(); else play();
});

// Evita que los botones queden con el foco (si no, la barra espaciadora los "vuelve a pulsar")
document.querySelectorAll('.video-btn').forEach(btn => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
});

// Fracción (0..1) de la barra donde está el puntero
function fsFracFromEvent(ev) {
    const rect = fsSeek.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
}

// Etiqueta con el tiempo exacto sobre el puntero
function showSeekTip(ev) {
    const rect = fsSeek.getBoundingClientRect();
    const frac = fsFracFromEvent(ev);
    const targetT = frac * contentEnd();
    
    if (fsSeekTipTime) fsSeekTipTime.textContent = formatTime(targetT);
    renderPreviewAtTime(targetT);

    const half = fsSeekTip.offsetWidth / 2;
    const x = Math.min(rect.width - half, Math.max(half, frac * rect.width));
    fsSeekTip.style.left = `${x}px`;
}

fsSeek.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || trimMode || filterMode) return;
    e.preventDefault();
    fsSeek.setPointerCapture(e.pointerId);

    scrubbing = true;
    scrubResume = clock.playing;
    if (scrubResume) pause();          // Se pausa mientras arrastras y luego continúa

    fsSeek.classList.add('dragging');
    seek(fsFracFromEvent(e) * contentEnd());
    showSeekTip(e);
});

fsSeek.addEventListener('pointermove', (e) => {
    showSeekTip(e);
    if (scrubbing) seek(fsFracFromEvent(e) * contentEnd());
});

function endScrub() {
    if (!scrubbing) return;
    scrubbing = false;
    fsSeek.classList.remove('dragging');
    if (scrubResume && clock.t < contentEnd() - 0.05) play();
    scrubResume = false;
}
fsSeek.addEventListener('pointerup', endScrub);
fsSeek.addEventListener('pointercancel', endScrub);

// =====================================================================
//  La cabecera + vista previa siguen al usuario al desplazarse en horizontal
//  (el CSS usa --view-w como ancho de la ventana visible)
// =====================================================================
function updateViewWidth() {
    const cs = getComputedStyle(document.body);
    const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    document.documentElement.style.setProperty('--view-w', `${document.documentElement.clientWidth - pad}px`);
}
window.addEventListener('resize', updateViewWidth);
if (window.ResizeObserver) new ResizeObserver(updateViewWidth).observe(document.documentElement);
updateViewWidth();
// =====================================================================
//  Sistema de Exportación (video + audio)
//  - Antes de grabar, deja todos los videos listos en el segundo 0 (sin parpadeo)
//  - Mezcla el audio de los clips con Web Audio y lo graba junto con el video
//  - Guarda con el formato real que produce el navegador (MP4 si puede, si no WebM)
// =====================================================================

const exportBtn = document.getElementById('exportBtn');
const exportModal = document.getElementById('exportModal');
const exportProgress = document.getElementById('exportProgress');
const exportQualityModal = document.getElementById('exportQualityModal');
const cancelQualityBtn = document.getElementById('cancelQualityBtn');

// Muestra el selector de calidad (144p..1080p) y devuelve { height, bitrate } o null si cancela
function askExportQuality() {
    return new Promise((resolve) => {
        exportQualityModal.classList.remove('hidden');

        const cleanupModal = () => {
            exportQualityModal.classList.add('hidden');
            exportQualityModal.removeEventListener('click', onSelect);
            cancelQualityBtn.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKey);
        };

        const onSelect = (e) => {
            const btn = e.target.closest('.quality-option-btn');
            if (!btn) return;
            cleanupModal();
            resolve({
                height: parseInt(btn.dataset.height, 10),
                bitrate: parseInt(btn.dataset.bitrate, 10)
            });
        };

        const onCancel = () => {
            cleanupModal();
            resolve(null);
        };

        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                onCancel();
            }
        };

        exportQualityModal.addEventListener('click', onSelect);
        cancelQualityBtn.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKey);
    });
}

// --- Audio -----------------------------------------------------------
// Cada <video> pasa por un nodo de ganancia y de ahí a los parlantes.
// Al exportar, esos mismos nodos se conectan además al destino que se graba.
/**
 * Construye el grafo de Web Audio API conectando cada elemento multimedia a su nodo de ganancia
 * y a la salida maestra para permitir mezcla en vivo y captura de audio al exportar.
 */
function ensureAudioGraph() {
    if (!currentProjectId) return;

    if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
        speakerGain = audioCtx.createGain();
        speakerGain.connect(audioCtx.destination);
    }

    for (const clip of Object.values(currentProject().clips)) {
        if (clip.type === 'image' || !clip.video) continue;
        if (clip.audioSource) continue; // createMediaElementSource solo se puede llamar una vez por <video>
        try {
            clip.audioSource = audioCtx.createMediaElementSource(clip.video);
            clip.gainNode = audioCtx.createGain();
            clip.audioSource.connect(clip.gainNode);
            clip.gainNode.connect(speakerGain);
        } catch (err) {
            console.warn('No se pudo conectar el audio de', clip.name, err);
        }
    }
}

// --- Preparación de los videos ------------------------------------------
// Espera a que un video termine de buscar (seek) y tenga un frame listo para dibujar
function waitVideoReady(v, ms = 4000) {
    return new Promise((resolve) => {
        const ready = () => !v.seeking && v.readyState >= 2;
        if (ready()) { resolve(); return; }

        const finish = () => {
            clearTimeout(timer);
            v.removeEventListener('seeked', check);
            v.removeEventListener('canplay', check);
            resolve();
        };
        const check = () => { if (ready()) finish(); };
        const timer = setTimeout(finish, ms); // Por si algún video nunca avisa

        v.addEventListener('seeked', check);
        v.addEventListener('canplay', check);
    });
}

// Pone todos los videos en su primer frame y espera a que estén listos.
// Sin esto, al empezar a grabar los videos "saltaban" al inicio y se veían frames negros.
async function prepareClipsAtStart(project) {
    clock.t = 0;

    const clips = Object.values(project.clips).filter(c => c.type !== 'image' && c.video && c.el && c.el.isConnected);
    clips.forEach(c => {
        c.video.pause();
        c.video.currentTime = c.srcStart || 0; // Primer frame del FRAGMENTO (no del archivo)
    });
    await Promise.all(clips.map(c => waitVideoReady(c.video)));

    render(); // Pinta el primer frame antes de empezar a grabar
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
}

// --- Formato de salida ----------------------------------------------------
function pickRecorderFormat() {
    const options = [
        { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', type: 'video/mp4', ext: 'mp4' },
        { mime: 'video/mp4;codecs=avc1,mp4a.40.2',        type: 'video/mp4', ext: 'mp4' },
        { mime: 'video/mp4',                              type: 'video/mp4', ext: 'mp4' },
        { mime: 'video/webm;codecs=vp9,opus',             type: 'video/webm', ext: 'webm' },
        { mime: 'video/webm;codecs=vp8,opus',             type: 'video/webm', ext: 'webm' },
        { mime: 'video/webm',                             type: 'video/webm', ext: 'webm' }
    ];
    return options.find(o => MediaRecorder.isTypeSupported(o.mime))
        || { mime: '', type: 'video/webm', ext: 'webm' };
}

// --- Guardado --------------------------------------------------------------
function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }, 100);
}

async function saveBlob(blob, fileHandle, fileName) {
    if (fileHandle) {
        try {
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
            return;
        } catch (err) {
            console.error('Error al guardar con File System Access API:', err);
        }
    }
    downloadBlob(blob, fileName);
}

// =====================================================================
//  MP4 fragmentado (Chrome) -> MP4 normal con la duración exacta
//  El MediaRecorder de Chrome guarda el MP4 "en trozos" (fragmentado) y SIN la duración
//  en el encabezado. Muchos reproductores / editores entonces muestran una duración
//  equivocada (o solo la del primer trozo, de unos pocos segundos) y no dejan avanzar.
//  Esta función NO vuelve a codificar nada: lee la tabla de muestras de cada trozo y escribe
//  un MP4 normal (moov al inicio) con la duración correcta. Los datos de video y audio se
//  reutilizan tal cual (Blob.slice), así que casi no gasta memoria. Si algo falla, el
//  llamador guarda el archivo original sin tocarlo.
// =====================================================================
/**
 * Remuxer MP4 sin recodificación: convierte el MP4 fragmentado generado por Chrome MediaRecorder
 * en un MP4 estándar con cabecera 'moov' al inicio y duración exacta.
 */
async function fragmentedMp4ToMp4(blob) {
    const ascii = (s) => Uint8Array.from(s, c => c.charCodeAt(0));
    const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const readBytes = async (start, len) => new Uint8Array(await blob.slice(start, start + len).arrayBuffer());

    // Lista los "boxes" de un buffer entre start y end
    const parseBoxes = (buf, start, end) => {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const list = [];
        let p = start;
        while (p + 8 <= end) {
            let size = dv.getUint32(p);
            let hdr = 8;
            if (size === 1) {
                if (p + 16 > end) break;
                size = Number(dv.getBigUint64(p + 8));
                hdr = 16;
            } else if (size === 0) {
                size = end - p;
            }
            if (size < hdr || p + size > end) break;
            list.push({ type: fourcc(buf, p + 4), start: p, end: p + size, hdr });
            p += size;
        }
        return list;
    };
    const kids = (buf, box, type) =>
        parseBoxes(buf, box.start + box.hdr, box.end).filter(b => !type || b.type === type);

    // --- 1. Leer el archivo: solo se cargan moov y los moof (son pequeños), nunca los datos ---
    const total = blob.size;
    let moov = null;
    const moofs = [];
    for (let pos = 0; pos + 8 <= total;) {
        const head = await readBytes(pos, 16);
        const hv = new DataView(head.buffer);
        let size = hv.getUint32(0);
        let hdr = 8;
        const type = fourcc(head, 4);
        if (size === 1 && head.length >= 16) { size = Number(hv.getBigUint64(8)); hdr = 16; }
        else if (size === 0) size = total - pos;
        if (size < hdr || pos + size > total) break;
        if (type === 'moov') moov = await readBytes(pos, size);
        else if (type === 'moof') moofs.push({ start: pos, buf: await readBytes(pos, size) });
        pos += size;
    }
    if (!moov || !moofs.length) return blob; // No está fragmentado: no hay nada que arreglar

    const mdv = new DataView(moov.buffer, moov.byteOffset, moov.byteLength);
    const moovBox = parseBoxes(moov, 0, moov.length)[0];
    const mvhd = kids(moov, moovBox, 'mvhd')[0];
    const mvhdV = moov[mvhd.start + mvhd.hdr];
    const movTs = mdv.getUint32(mvhd.start + mvhd.hdr + (mvhdV === 1 ? 20 : 12));

    // Valores por defecto de cada pista (trex)
    const trex = {};
    const mvex = kids(moov, moovBox, 'mvex')[0];
    if (mvex) {
        for (const b of kids(moov, mvex, 'trex')) {
            const o = b.start + b.hdr;
            trex[mdv.getUint32(o + 4)] = { dur: mdv.getUint32(o + 12), size: mdv.getUint32(o + 16), flags: mdv.getUint32(o + 20) };
        }
    }

    // Pistas (video, audio)
    const tracks = {};
    for (const trak of kids(moov, moovBox, 'trak')) {
        const tkhd = kids(moov, trak, 'tkhd')[0];
        const mdia = kids(moov, trak, 'mdia')[0];
        const mdhd = kids(moov, mdia, 'mdhd')[0];
        const hdlr = kids(moov, mdia, 'hdlr')[0];
        const minf = kids(moov, mdia, 'minf')[0];
        const stbl = kids(moov, minf, 'stbl')[0];
        const stsd = kids(moov, stbl, 'stsd')[0];
        const tv = moov[tkhd.start + tkhd.hdr];
        const mv = moov[mdhd.start + mdhd.hdr];
        const id = mdv.getUint32(tkhd.start + tkhd.hdr + (tv === 1 ? 20 : 12));
        tracks[id] = {
            id, trak, tkhd, mdia, mdhd, minf, stsd, tv, mv,
            timescale: mdv.getUint32(mdhd.start + mdhd.hdr + (mv === 1 ? 20 : 12)),
            handler: fourcc(moov, hdlr.start + hdlr.hdr + 8),
            dur: [], size: [], sync: [], cto: [], chunks: [],
            hasCto: false, negCto: false, startTime: null, cum: 0
        };
    }

    // --- 2. Leer las tablas de muestras de cada trozo (moof -> traf -> trun) ---
    const allChunks = []; // En el orden en que aparecen en el archivo original
    for (const mf of moofs) {
        const buf = mf.buf;
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const moofBox = parseBoxes(buf, 0, buf.length)[0];
        if (!moofBox) continue;

        for (const traf of kids(buf, moofBox, 'traf')) {
            const tfhd = kids(buf, traf, 'tfhd')[0];
            if (!tfhd) continue;
            let o = tfhd.start + tfhd.hdr;
            const tfFlags = dv.getUint32(o) & 0xFFFFFF;
            const t = tracks[dv.getUint32(o + 4)];
            o += 8;
            if (!t) continue;

            let base = mf.start; // Sin base explícita, los desplazamientos cuentan desde el inicio del moof
            if (tfFlags & 0x01) { base = Number(dv.getBigUint64(o)); o += 8; }
            if (tfFlags & 0x02) o += 4;
            const def = Object.assign({ dur: 0, size: 0, flags: 0 }, trex[t.id]);
            if (tfFlags & 0x08) { def.dur = dv.getUint32(o); o += 4; }
            if (tfFlags & 0x10) { def.size = dv.getUint32(o); o += 4; }
            if (tfFlags & 0x20) { def.flags = dv.getUint32(o); o += 4; }

            // Hora de inicio del trozo: la duración de la última muestra del trozo anterior no siempre
            // es exacta (el grabador no conoce la siguiente hora todavía), así que se ajusta para que
            // empalme justo con este trozo. Así audio y video nunca se desfasan.
            const tfdt = kids(buf, traf, 'tfdt')[0];
            if (tfdt) {
                const to = tfdt.start + tfdt.hdr;
                const bt = buf[to] === 1 ? Number(dv.getBigUint64(to + 4)) : dv.getUint32(to + 4);
                if (t.startTime === null) {
                    t.startTime = bt;
                } else if (t.dur.length) {
                    const delta = bt - (t.startTime + t.cum);
                    const fixedLast = t.dur[t.dur.length - 1] + delta;
                    if (delta !== 0 && fixedLast > 0) { t.dur[t.dur.length - 1] = fixedLast; t.cum += delta; }
                }
            }
            if (t.startTime === null) t.startTime = 0;

            let next = base;
            for (const trun of kids(buf, traf, 'trun')) {
                let p = trun.start + trun.hdr;
                const ver = buf[p];
                const fl = dv.getUint32(p) & 0xFFFFFF;
                const count = dv.getUint32(p + 4);
                p += 8;

                let dataOff = next;
                if (fl & 0x01) { dataOff = base + dv.getInt32(p); p += 4; }
                let firstFlags = null;
                if (fl & 0x04) { firstFlags = dv.getUint32(p); p += 4; }

                let runSize = 0;
                for (let i = 0; i < count; i++) {
                    let d = def.dur, s = def.size, f = (i === 0 && firstFlags !== null) ? firstFlags : def.flags, c = 0;
                    if (fl & 0x100) { d = dv.getUint32(p); p += 4; }
                    if (fl & 0x200) { s = dv.getUint32(p); p += 4; }
                    if (fl & 0x400) { f = dv.getUint32(p); p += 4; }
                    if (fl & 0x800) { c = ver === 1 ? dv.getInt32(p) : dv.getUint32(p); p += 4; }

                    t.dur.push(d);
                    t.size.push(s);
                    t.cto.push(c);
                    if (c) t.hasCto = true;
                    if (c < 0) t.negCto = true;
                    if (!(f & 0x10000)) t.sync.push(t.dur.length); // Fotograma clave (número de muestra, desde 1)
                    t.cum += d;
                    runSize += s;
                }
                const chunk = { t, src: dataOff, size: runSize, count, dst: 0 };
                if (chunk.src + chunk.size > total) throw new Error('El archivo grabado está incompleto');
                t.chunks.push(chunk);
                allChunks.push(chunk);
                next = dataOff + runSize;
            }
        }
    }

    const outTracks = Object.values(tracks).filter(t => t.dur.length);
    if (!outTracks.length) return blob;

    // --- 3. Duraciones (la del archivo = la de la pista más larga) ---
    const startSec = (t) => t.startTime / t.timescale;
    const minStart = Math.min(...outTracks.map(startSec));
    for (const t of outTracks) {
        t.mediaDur = t.cum; // En la escala de tiempo de la pista
        t.delay = Math.round((startSec(t) - minStart) * movTs); // Si una pista empieza más tarde (en la escala del archivo)
        if (t.delay * 1000 / movTs < 1) t.delay = 0;
        t.trackDur = t.delay + Math.round(t.mediaDur * movTs / t.timescale);
    }
    const movieDur = Math.max(...outTracks.map(t => t.trackDur));

    // --- 4. Escribir el MP4 normal ---
    const mk = (type, ...parts) => {
        const arrs = parts.map(p => p instanceof Uint8Array ? p : Uint8Array.from(p));
        let len = 8;
        for (const a of arrs) len += a.length;
        const out = new Uint8Array(len);
        new DataView(out.buffer).setUint32(0, len);
        out.set(ascii(type), 4);
        let o = 8;
        for (const a of arrs) { out.set(a, o); o += a.length; }
        return out;
    };
    // Box "completo" (con versión y banderas) cuyo contenido son números de 32 bits
    const full = (type, version, flags, words) => {
        const out = new Uint8Array(12 + words.length * 4);
        const dv = new DataView(out.buffer);
        dv.setUint32(0, out.length);
        out.set(ascii(type), 4);
        dv.setUint32(8, ((version << 24) | flags) >>> 0);
        for (let i = 0; i < words.length; i++) dv.setUint32(12 + i * 4, words[i] >>> 0);
        return out;
    };
    // [a,a,a,b] -> [3,a, 1,b]
    const rle = (arr) => {
        const out = [];
        for (let i = 0; i < arr.length;) {
            let j = i + 1;
            while (j < arr.length && arr[j] === arr[i]) j++;
            out.push(j - i, arr[i]);
            i = j;
        }
        return out;
    };
    const setDur = (box, hdr, v1Off, v0Off, version, value) => {
        const dv = new DataView(box.buffer, box.byteOffset, box.byteLength);
        if (version === 1) dv.setBigUint64(hdr + v1Off, BigInt(value)); else dv.setUint32(hdr + v0Off, value);
    };

    const buildMoov = () => {
        const traks = outTracks.map((t) => {
            // Tabla de muestras nueva
            const stts = rle(t.dur);
            const stscWords = [];
            let prevCount = -1;
            t.chunks.forEach((c, i) => {
                if (c.count !== prevCount) { stscWords.push(i + 1, c.count, 1); prevCount = c.count; }
            });
            const stbl = [
                t.stsd ? moov.slice(t.stsd.start, t.stsd.end) : new Uint8Array(0),
                full('stts', 0, 0, [stts.length / 2, ...stts]),
                full('stsc', 0, 0, [stscWords.length / 3, ...stscWords]),
                full('stsz', 0, 0, [0, t.size.length, ...t.size]),
                full('stco', 0, 0, [t.chunks.length, ...t.chunks.map(c => c.dst)])
            ];
            if (t.sync.length && t.sync.length < t.dur.length) stbl.push(full('stss', 0, 0, [t.sync.length, ...t.sync]));
            if (t.hasCto) {
                const ctts = rle(t.cto);
                stbl.push(full('ctts', t.negCto ? 1 : 0, 0, [ctts.length / 2, ...ctts]));
            }

            const minfParts = kids(moov, t.minf).map(b =>
                b.type === 'stbl' ? mk('stbl', ...stbl) : moov.slice(b.start, b.end));
            const mdiaParts = kids(moov, t.mdia).map(b => {
                if (b.type === 'minf') return mk('minf', ...minfParts);
                const copy = moov.slice(b.start, b.end);
                if (b.type === 'mdhd') setDur(copy, b.hdr, 24, 16, t.mv, t.mediaDur);
                return copy;
            });

            const trakParts = [];
            for (const b of kids(moov, t.trak)) {
                if (b.type === 'edts') continue;
                if (b.type === 'mdia') { trakParts.push(mk('mdia', ...mdiaParts)); continue; }
                const copy = moov.slice(b.start, b.end);
                if (b.type === 'tkhd') {
                    setDur(copy, b.hdr, 28, 20, t.tv, t.trackDur);
                    trakParts.push(copy);
                    // Si la pista empieza más tarde que las demás: un tramo vacío al inicio
                    if (t.delay > 0) {
                        const mediaMovDur = t.trackDur - t.delay;
                        trakParts.push(mk('edts', full('elst', 0, 0, [2, t.delay, 0xFFFFFFFF, 0x00010000, mediaMovDur, 0, 0x00010000])));
                    }
                } else {
                    trakParts.push(copy);
                }
            }
            return mk('trak', ...trakParts);
        });

        const mvhdCopy = moov.slice(mvhd.start, mvhd.end);
        setDur(mvhdCopy, mvhd.hdr, 24, 16, mvhdV, movieDur);
        return mk('moov', mvhdCopy, ...traks);
    };

    const ftyp = mk('ftyp', [...ascii('isom'), 0, 0, 2, 0, ...ascii('isom'), ...ascii('iso2'), ...ascii('avc1'), ...ascii('mp41')]);

    // El tamaño del moov no depende de los desplazamientos: se arma una vez para medirlo y otra con los valores finales
    const moovSize = buildMoov().length;
    let cursor = ftyp.length + moovSize + 8;
    for (const c of allChunks) { c.dst = cursor; cursor += c.size; }
    if (cursor > 0xFFFFFFF0) throw new Error('El archivo es demasiado grande para reescribirlo');
    const moovBytes = buildMoov();
    if (moovBytes.length !== moovSize) throw new Error('Error interno al reescribir el MP4');

    const dataSize = cursor - (ftyp.length + moovSize + 8);
    const mdatHead = new Uint8Array(8);
    new DataView(mdatHead.buffer).setUint32(0, 8 + dataSize);
    mdatHead.set(ascii('mdat'), 4);

    const parts = allChunks.map(c => blob.slice(c.src, c.src + c.size));
    return new Blob([ftyp, moovBytes, mdatHead, ...parts], { type: 'video/mp4' });
}

// --- Botón Exportar -----------------------------------------------------------
// La exportación graba la línea de tiempo EN TIEMPO REAL con MediaRecorder, así que el archivo dura
// lo que tarda la grabación. Para que dure EXACTAMENTE lo que dura el proyecto:
//  1. La duración (exportEnd) se fija UNA sola vez, al empezar.
//  2. El bucle de grabación tiene su propia bandera (running): ningún pause() externo puede cortarlo
//     antes de tiempo, y solo termina cuando el reloj llega a exportEnd.
//  3. Si la ventana se oculta o se minimiza, el navegador detiene requestAnimationFrame. Antes el reloj
//     "saltaba" al volver y la exportación terminaba de golpe (archivo cortado). Ahora la grabación y el
//     reloj se ponen en PAUSA juntos y se reanudan al volver.
//  4. Si el grabador se detiene solo o da error, se avisa: no se guarda un archivo corto en silencio.
exportBtn.addEventListener('click', async () => {
    if (!currentProjectId || exporting || trimBusy) return;

    const project = currentProject();
    const exportSpeed = playbackSpeed; // Velocidad del archivo exportado, fijada una sola vez (no se puede cambiar mientras se graba)
    const exportEnd = contentEnd(); // Duración EXACTA del proyecto (segundos), fijada una sola vez
    if (exportEnd <= 0) {
        alert('El proyecto está vacío o no tiene duración.');
        return;
    }

    if (!window.MediaRecorder || !previewCanvas.captureStream) {
        alert('Este navegador no permite exportar video. Usa una versión actual de Chrome o Edge.');
        return;
    }

    exitTrimMode();
    exitFilterMode();
    closeTextPopup();

    // 0. Pedir la calidad de imagen antes de exportar (144p, 240p, 480p, 720p, 1080p)
    const quality = await askExportQuality();
    if (!quality) return; // El usuario canceló

    // Guardar resolución actual de vista previa (360p) para restaurarla al terminar
    const prevW = previewCanvas.width;
    const prevH = previewCanvas.height;

    // Calcular dimensiones de exportación respetando la relación de aspecto actual (16:9, 9:16, 1:1, etc.)
    // Se asegura número par en ancho y alto para evitar errores en codificadores H.264/VP9
    const exportH = quality.height;
    let exportW = Math.round(exportH * (currentAspectW / currentAspectH));
    if (exportW % 2 !== 0) exportW++;

    // 1. El audio se prepara DENTRO del clic / flujo de exportación; si no, el navegador lo deja en silencio
    ensureAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

    const format = pickRecorderFormat();
    const baseName = (project.name || 'video_editado').trim().replace(/[\s]+/g, '_').replace(/[\\/:*?"<>|]+/g, '_');
    const fileName = `${baseName}_${exportH}p.${format.ext}`;

    // 2. Elegir nombre y ubicación (si el navegador lo soporta)
    let fileHandle = null;
    if (window.showSaveFilePicker) {
        try {
            fileHandle = await window.showSaveFilePicker({
                suggestedName: fileName,
                types: [{
                    description: format.ext === 'mp4' ? 'Video MP4' : 'Video WebM',
                    accept: { [format.type]: [`.${format.ext}`] }
                }]
            });
        } catch (err) {
            if (err.name === 'AbortError') return; // El usuario canceló
        }
    }

    // 3. Mostrar el progreso y bloquear la edición mientras se graba
    exporting = true;
    exportProgress.style.whiteSpace = 'pre-line';
    exportProgress.textContent = `Preparando exportación en ${exportH}p (${exportW}x${exportH})...`;
    exportModal.classList.remove('hidden');

    // Escalar los lienzos de renderizado a la resolución elegida
    previewCanvas.width = exportW;
    previewCanvas.height = exportH;
    scratch.width = exportW;
    scratch.height = exportH;
    clearFrameDelay();

    let stream = null;
    let recordDest = null;
    let recorder = null;
    let running = false;   // Controla el bucle de grabación (no depende de clock.playing)
    let held = false;      // true mientras la ventana está oculta (grabación en pausa)
    let heldSince = 0;
    let heldMs = 0;        // Tiempo total que estuvo en pausa por ventana oculta
    let recError = null;   // Error del grabador (si lo hubo)

    const showProgress = () => {
        const t = Math.min(clock.t, exportEnd);
        const pct = Math.min(100, Math.round((t / exportEnd) * 100));
        exportProgress.textContent =
            `Exportando en ${exportH}p · ${formatTime(t)} / ${formatTime(exportEnd)}  (${pct}%)\nMantén esta ventana visible hasta que termine.`;
    };

    // Ventana oculta / minimizada: se pausa TODO junto (grabación, audio, reloj y videos)
    const onVisibility = () => {
        if (!running) return;

        if (document.hidden && !held) {
            held = true;
            heldSince = performance.now();
            clock.playing = false;          // syncClips() pausa los videos
            syncClips();
            try { if (recorder && recorder.state === 'recording') recorder.pause(); } catch (e) {}
            if (audioCtx) audioCtx.suspend().catch(() => {});
        } else if (!document.hidden && held) {
            held = false;
            heldMs += performance.now() - heldSince;
            if (audioCtx) audioCtx.resume().catch(() => {});
            try { if (recorder && recorder.state === 'paused') recorder.resume(); } catch (e) {}
            clock.last = performance.now(); // El tiempo oculto no cuenta
            clock.playing = true;
            syncClips();
        }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const cleanup = () => {
        running = false;
        document.removeEventListener('visibilitychange', onVisibility);
        try { if (recorder && recorder.state !== 'inactive') recorder.stop(); } catch (e) {}
        if (stream) stream.getTracks().forEach(t => t.stop());
        if (recordDest) {
            Object.values(project.clips).forEach(c => {
                if (c.gainNode) { try { c.gainNode.disconnect(recordDest); } catch (e) {} }
            });
        }
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

        // Restaurar la resolución de vista previa para mantener fluidez al editar
        previewCanvas.width = prevW;
        previewCanvas.height = prevH;
        scratch.width = prevW;
        scratch.height = prevH;
        clearFrameDelay();

        exporting = false;
        clock.playing = false;
        cancelAnimationFrame(clock.raf);
        clock.t = 0;
        exportModal.classList.add('hidden');
        if (currentProjectId) refreshPreview(); // Pausa los videos y devuelve el volumen a los parlantes
    };

    let ok = false;
    try {
        pause();
        await prepareClipsAtStart(project);
        if (audioCtx && audioCtx.state === 'suspended') await audioCtx.resume();

        // 4. Flujo grabado = imagen del canvas + audio mezclado de todos los clips
        const tracks = previewCanvas.captureStream(30).getVideoTracks();
        if (audioCtx) {
            recordDest = audioCtx.createMediaStreamDestination();
            Object.values(project.clips).forEach(c => {
                if (c.gainNode) c.gainNode.connect(recordDest);
            });
            tracks.push(...recordDest.stream.getAudioTracks());
        }
        stream = new MediaStream(tracks);

        const recorderOptions = { videoBitsPerSecond: quality.bitrate, audioBitsPerSecond: 192000 };
        if (format.mime) recorderOptions.mimeType = format.mime;

        recorder = new MediaRecorder(stream, recorderOptions);
        const chunks = [];
        recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        recorder.onerror = (e) => {
            recError = (e && e.error) || new Error('Error del grabador de video');
            running = false;
        };
        const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

        // 5. Reproducir la línea de tiempo en tiempo real mientras se graba
        const loopStart = performance.now();
        // WebM: sin "timeslice" Chrome sí escribe la duración en el archivo. MP4: se arregla más abajo.
        if (format.ext === 'webm') recorder.start(); else recorder.start(1000);
        running = true;
        clock.t = 0;
        clock.playing = true;
        clock.last = loopStart;
        syncClips(); // Arranca los videos que empiezan en el segundo 0

        await new Promise((resolve) => {
            const exportTick = () => {
                if (!running) { resolve(); return; }
                const now = performance.now();

                // Ventana oculta: no se avanza el reloj (la grabación está en pausa)
                if (held) {
                    clock.last = now;
                    requestAnimationFrame(exportTick);
                    return;
                }

                // El grabador se detuvo por su cuenta: se avisa en vez de guardar un archivo corto
                if (recorder.state === 'inactive') {
                    recError = recError || new Error('El grabador se detuvo antes de terminar.');
                    running = false;
                    resolve();
                    return;
                }

                clock.t += Math.max(0, (now - clock.last) / 1000) * exportSpeed; // El reloj avanza a la velocidad elegida: el archivo dura exportEnd ÷ exportSpeed
                clock.last = now;
                showProgress();

                // Termina SOLO cuando se alcanzó la duración total del proyecto
                if (clock.t >= exportEnd) {
                    running = false;
                    resolve();
                    return;
                }

                syncClips();
                render();
                requestAnimationFrame(exportTick);
            };
            requestAnimationFrame(exportTick);
        });
        clock.playing = false;
        const loopMs = performance.now() - loopStart - heldMs; // Tiempo realmente grabado
        if (recError) throw recError;

        // Margen final: entra el final del audio y se muestran los últimos cuadros retrasados
        const tailMs = Math.max(250, AV_DELAY_EXPORT * 1000 + 50);
        const tailEnd = performance.now() + tailMs;
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, tailMs + 100); // Por si requestAnimationFrame se detiene
            const tailTick = () => {
                const now = performance.now();
                const d = currentAvDelay();
                if (d > 0) showDelayedFrame(now, d);
                if (now >= tailEnd) { clearTimeout(timer); resolve(); return; }
                requestAnimationFrame(tailTick);
            };
            requestAnimationFrame(tailTick);
        });

        if (recorder.state !== 'inactive') recorder.stop();
        await stopped;

        const blob = new Blob(chunks, { type: (recorder.mimeType || format.type).split(';')[0] });

        // El MP4 de Chrome no trae la duración en el encabezado: se reescribe como MP4 normal.
        // (Si algo falla se guarda el archivo original, igual que antes.)
        let finalBlob = blob;
        if (format.ext === 'mp4') {
            exportProgress.textContent = 'Ajustando la duración del archivo...';
            try {
                finalBlob = await fragmentedMp4ToMp4(blob);
            } catch (err) {
                console.warn('[Exportar] No se pudo reescribir el MP4; se guarda tal como lo entregó el navegador.', err);
            }
        }

        await saveBlob(finalBlob, fileHandle, fileName);
        console.log(
            `[Exportar] ${exportW}x${exportH} (${exportH}p) · proyecto: ${exportEnd.toFixed(2)} s a ${formatSpeed(exportSpeed)} (esperado ${(exportEnd / exportSpeed).toFixed(2)} s) · grabado: ${(loopMs / 1000).toFixed(2)} s · ` +
            `${(finalBlob.size / 1048576).toFixed(1)} MB · ${recorder.mimeType || format.type}` +
            (finalBlob !== blob ? ' · duración corregida' : '')
        );
        ok = true;
    } catch (err) {
        console.error(err);
        alert('Hubo un error al exportar el video.' + (err && err.message ? `\n\n${err.message}` : ''));
    } finally {
        cleanup();
    }

    if (ok) alert(`¡Video exportado con éxito en ${exportH}p!\nDuración: ${formatTime(exportEnd / exportSpeed)} (${formatSpeed(exportSpeed)})`);
});
// --- Control del Menú de Relación de Aspecto ---
const aspectMenuBtn = document.getElementById('aspectMenuBtn');
let currentAspectW = 16;
let currentAspectH = 9;

// Crear el menú usando el sistema global de menús flotantes
const aspectMenu = createMenu(`
    <div class="context-menu-item" style="font-weight:bold; border-bottom:1px solid #444; pointer-events:none; color: #cccccc;">Formato</div>
    <div class="context-menu-item aspect-option checked" data-w="16" data-h="9">Horizontal 16:9</div>
    <div class="context-menu-item aspect-option" data-w="1" data-h="1">Cuadrado 1:1</div>
    <div class="context-menu-item aspect-option" data-w="9" data-h="16">Vertical 9:16</div>
    <div class="context-menu-item aspect-option" data-w="4" data-h="3">Televisión 4:3</div>
    <div class="context-menu-item aspect-option" data-w="21" data-h="9">Panorámico 21:9</div>
    <div class="context-menu-item aspect-option" data-w="2" data-h="1">Cine intermedio 2.0:1</div>
`);

// Abrir menú al hacer clic en los tres puntos
aspectMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const rect = aspectMenuBtn.getBoundingClientRect();
    openMenu(aspectMenu, rect.left, rect.bottom + 4);
});

// Selección de formato
aspectMenu.addEventListener('click', (e) => {
    const item = e.target.closest('.aspect-option');
    if (!item) return;

    const w = parseFloat(item.dataset.w);
    const h = parseFloat(item.dataset.h);

    currentAspectW = w;
    currentAspectH = h;

    // Marcar la opción activa
    aspectMenu.querySelectorAll('.aspect-option').forEach(opt => opt.classList.remove('checked'));
    item.classList.add('checked');

    // Ajustar resolución interna del canvas (manteniendo la altura base de 360px)
    const baseH = 360;
    const newW = Math.round(baseH * (w / h));

    previewCanvas.width = newW;
    previewCanvas.height = baseH;

    scratch.width = newW;
    scratch.height = baseH;

    // Ajustar proporciones del contenedor de previsualización
    videoPlayerContainer.style.aspectRatio = `${w} / ${h}`;
    if (w < h) { // Si es vertical (p. ej. 9:16)
        videoPlayerContainer.style.height = '280px';
        videoPlayerContainer.style.width = 'auto';
    } else {
        videoPlayerContainer.style.width = '320px';
        videoPlayerContainer.style.height = 'auto';
    }

    requestRender();
    hideMenus();
});
function renderPreviewAtTime(targetT) {
    if (!fsSeekCtx || !currentProjectId) return;

    const canvasW = fsSeekCanvas.width;
    const canvasH = fsSeekCanvas.height;

    fsSeekCtx.fillStyle = '#000000';
    fsSeekCtx.fillRect(0, 0, canvasW, canvasH);

    const rows = Array.from(rowsContainer.children);
    for (let i = rows.length - 1; i >= 0; i--) {
        for (const el of rows[i].children) {
            if (el._clip) {
                const clip = el._clip;
                const local = targetT - clip.start;
                if (local >= 0 && local < clip.duration && clip.type === 'text') {
                    const surf = textSurface(clip);
                    const fit = surf && clipFit(clip, canvasW, canvasH);
                    if (fit) drawClipLayer(fsSeekCtx, clip, surf, fit, canvasW, canvasH);
                    continue;
                }
                if (local >= 0 && local < clip.duration && clip.thumbs && clip.type !== 'audio') {
                    const aspect = clip.aspect || (16 / 9);
                    const frameW = clip.thumbs.height * aspect;
                    const thumbX = (local / clip.duration) * Math.max(0, clip.thumbs.width - frameW);

                    try {
                        fsSeekCtx.drawImage(
                            clip.thumbs,
                            Math.max(0, thumbX), 0, Math.min(frameW, clip.thumbs.width - Math.max(0, thumbX)), clip.thumbs.height,
                            0, 0, canvasW, canvasH
                        );
                    } catch (e) {
                        // Fallback silencioso si ocurre algún desajuste de límites
                    }
                }
            }
        }
    }
}
// =====================================================================
//  Modo recortes
//  - Clic derecho → "Modo recortes". Esc para salir.
//  - Con el clic izquierdo se arrastra un cuadro sobre la línea de tiempo. Al soltar se
//    borra ese tramo en las filas que toca el cuadro, y lo que queda a la derecha se corre
//    hacia la izquierda hasta pegarse con lo anterior (se tapa el hueco).
//  - Mientras está activo, la línea de tiempo queda inmóvil: no se mueve el cabezal, no se
//    arrastran clips ni filas, no se reproduce. (La página sí se puede desplazar.)
//
//  Por qué no se traba ni se pone negro:
//   1. Cada fragmento tiene su PROPIO <video>, ya posicionado en su primer frame. Al empalmar
//      dos fragmentos no hay que "saltar" el mismo video, así que no hay tirones.
//   2. El corte se prepara completo ANTES de tocar nada (videos cargados y ubicados en el
//      frame que se verá bajo el cabezal) y la vista previa conserva su último cuadro mientras
//      tanto. Después los datos y la pantalla cambian juntos, de golpe.
//   3. Las miniaturas no se vuelven a generar: cada fragmento copia su tramo de la tira de la fuente.
// =====================================================================
const MIN_TRIM = 0.05;   // Segundos mínimos que debe abarcar el cuadro para contar como corte
const SNAP_PX = 6;       // Los bordes del cuadro se pegan a bordes de clips / cabezal a esta distancia
const TRIM_HINT = 'MODO RECORTES · arrastra un cuadro sobre la línea de tiempo para borrar ese tramo · Esc para salir';

const timelineEl = document.getElementById('timeline');

// Cuadro de selección (vive dentro de la línea de tiempo)
const trimSelection = document.createElement('div');
trimSelection.className = 'trim-selection';
const trimSelectionLabel = document.createElement('span');
trimSelectionLabel.className = 'trim-selection-label';
trimSelection.appendChild(trimSelectionLabel);
timelineEl.appendChild(trimSelection);

// Aviso fijo mientras el modo está activo
const trimBanner = document.createElement('div');
trimBanner.className = 'trim-banner hidden';
document.body.appendChild(trimBanner);

let trimDrag = null; // { x0, y0, lastX, lastY, t0, t1, rows } mientras se arrastra el cuadro

function enterTrimMode() {
    if (!currentProjectId || exporting || trimMode) return;
    exitFilterMode();
    pause();
    hideMenus();
    trimMode = true;
    document.body.classList.add('trim-mode');
    trimBanner.textContent = TRIM_HINT;
    trimBanner.classList.remove('hidden');
}

function exitTrimMode() {
    if (!trimMode) return;
    endTrimDrag();
    trimMode = false;
    document.body.classList.remove('trim-mode');
    trimBanner.classList.add('hidden');
}

function toggleTrimMode() {
    if (trimMode) exitTrimMode(); else enterTrimMode();
}

// --- Selección con el mouse ------------------------------------------------

// Filas que toca el rango vertical [y0, y1] (coordenadas relativas a la línea de tiempo)
function trimRowsBetween(y0, y1, timelineTop) {
    const lo = Math.min(y0, y1);
    const hi = Math.max(y0, y1);
    return Array.from(rowsContainer.children).filter(row => {
        const b = row.getBoundingClientRect();
        return b.bottom - timelineTop > lo && b.top - timelineTop < hi;
    });
}

// Pega el tiempo a bordes de clips, al inicio y al cabezal si están muy cerca
function snapTime(t) {
    const tol = SNAP_PX / PX_PER_SEC;
    let best = t;
    let bestD = tol;
    const consider = (c) => {
        const d = Math.abs(c - t);
        if (d < bestD) { bestD = d; best = c; }
    };
    consider(0);
    consider(clock.t);
    forEachClipBottomUp(clip => {
        consider(clip.start);
        consider(clip.start + clip.duration);
    });
    return best;
}

function updateTrimSelection() {
    const d = trimDrag;
    if (!d) return;

    const tl = timelineEl.getBoundingClientRect();
    const cx = d.lastX - tl.left;
    const cy = d.lastY - tl.top;
    const maxT = timelineSeconds();
    const toTime = (x) => snapTime(Math.min(maxT, Math.max(0, (x - 1) / PX_PER_SEC)));

    const a = toTime(Math.min(d.x0, cx));
    const b = toTime(Math.max(d.x0, cx));
    const rows = trimRowsBetween(d.y0, cy, tl.top);
    d.t0 = a;
    d.t1 = b;
    d.rows = rows;

    if (!rows.length) {
        trimSelection.style.display = 'none';
        return;
    }

    // El cuadro cubre las filas completas que se van a recortar
    const top = rows[0].getBoundingClientRect().top - tl.top;
    const bottom = rows[rows.length - 1].getBoundingClientRect().bottom - tl.top;
    trimSelection.style.display = 'block';
    trimSelection.style.left = `${a * PX_PER_SEC + 1}px`;
    trimSelection.style.width = `${Math.max(0, (b - a) * PX_PER_SEC)}px`;
    trimSelection.style.top = `${top}px`;
    trimSelection.style.height = `${bottom - top}px`;
    trimSelectionLabel.textContent = `${(b - a).toFixed(1)} s`;
}

function onTrimMove(ev) {
    if (!trimDrag) return;
    trimDrag.lastX = ev.clientX;
    trimDrag.lastY = ev.clientY;
    updateTrimSelection();
}

function onTrimScroll() {
    updateTrimSelection(); // Si la página se desplaza con el cuadro en curso, se recalcula
}

function onTrimUp(ev) {
    const d = trimDrag;
    if (!d) return;
    d.lastX = ev.clientX;
    d.lastY = ev.clientY;
    updateTrimSelection();

    const { t0, t1, rows } = d;
    endTrimDrag();
    if (t1 - t0 >= MIN_TRIM && rows.length) applyTrim(t0, t1, rows);
}

function endTrimDrag() {
    window.removeEventListener('pointermove', onTrimMove);
    window.removeEventListener('pointerup', onTrimUp);
    window.removeEventListener('pointercancel', endTrimDrag);
    window.removeEventListener('scroll', onTrimScroll, true);
    trimDrag = null;
    trimSelection.style.display = 'none';
}

timelineEl.addEventListener('pointerdown', (e) => {
    if (!trimMode || trimBusy || exporting || !currentProjectId || e.button !== 0) return;

    const tl = timelineEl.getBoundingClientRect();
    const y0 = e.clientY - tl.top;
    if (!trimRowsBetween(y0, y0, tl.top).length) return; // Solo se empieza a dibujar dentro de las filas

    e.preventDefault();
    hideMenus();
    endTrimDrag();
    trimDrag = { x0: e.clientX - tl.left, y0, lastX: e.clientX, lastY: e.clientY, t0: 0, t1: 0, rows: [] };

    window.addEventListener('pointermove', onTrimMove);
    window.addEventListener('pointerup', onTrimUp);
    window.addEventListener('pointercancel', endTrimDrag);
    window.addEventListener('scroll', onTrimScroll, true);
    updateTrimSelection();
});

// --- El corte ----------------------------------------------------------------

// Calcula (sin tocar nada) qué le pasa a cada clip de una fila al borrar el tramo [t0, t1].
// Cada entrada: { clip, kind, parts }  →  parts[0] es el nuevo estado del clip y, si es un
// 'split', parts[1] es el de la mitad derecha (que será un clip nuevo).
//   remove: el clip cae por completo dentro del tramo
//   trim:   se recorta por la izquierda o por la derecha
//   split:  el tramo cae en el medio: queda una mitad a cada lado
//   shift:  está a la derecha del tramo: se corre hacia la izquierda
function planRowCut(row, t0, t1) {
    const delta = t1 - t0;
    const plan = [];
    let touched = false;

    for (const el of Array.from(row.children)) {
        const clip = el._clip;
        if (!clip) continue;

        const s = clip.start;
        const e = clip.start + clip.duration;

        if (e <= t0 + EPS) continue; // Termina antes del corte: no cambia

        if (s >= t1 - EPS) {         // Empieza después del corte: se corre a la izquierda
            plan.push({
                clip,
                kind: 'shift',
                parts: [{ start: Math.max(0, s - delta), srcStart: clip.srcStart, duration: clip.duration }]
            });
            continue;
        }

        touched = true;
        const hasLeft = s < t0 - EPS;
        const hasRight = e > t1 + EPS;
        const left = { start: s, srcStart: clip.srcStart, duration: t0 - s };
        const right = { start: t0, srcStart: clip.srcStart + (t1 - s), duration: e - t1 };

        if (hasLeft && hasRight) plan.push({ clip, kind: 'split', parts: [left, right] });
        else if (hasLeft) plan.push({ clip, kind: 'trim', parts: [left] });
        else if (hasRight) plan.push({ clip, kind: 'trim', parts: [right] });
        else plan.push({ clip, kind: 'remove', parts: [] });
    }

    return touched ? plan : []; // Si el cuadro no tocó ningún video, la fila no cambia
}

function setClipSpan(clip, part) {
    clip.start = part.start;
    clip.srcStart = part.srcStart;
    clip.duration = part.duration;
}

// <video> nuevo para un fragmento: espera a que tenga datos antes de devolverlo
function openClipVideo(url, isAudio = false) {
    return new Promise((resolve) => {
        const v = document.createElement(isAudio ? 'audio' : 'video');
        v.preload = 'auto';
        v.playsInline = true;

        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            v.removeEventListener('loadeddata', onLoad);
            v.removeEventListener('error', onError);
            if (ok) {
                attachSeekedRender(v);
                resolve(v);
            } else {
                v.removeAttribute('src');
                v.load();
                resolve(null);
            }
        };
        const onLoad = () => finish(isAudio || !!v.videoWidth); // Un audio no tiene videoWidth
        const onError = () => finish(false);
        const timer = setTimeout(() => finish(false), 20000);

        v.addEventListener('loadeddata', onLoad);
        v.addEventListener('error', onError);
        v.src = url;
    });
}

// Nuevo clip que comparte archivo (y tira de fotogramas) con el original
function createFragmentClip(parent, video) {
    return {
        id: `clip_${Date.now()}_${++clipSeq}`,
        name: parent.name,
        type: parent.type,       // 'audio' en los fragmentos de un audio
        color: parent.color,     // Color del oscilograma
        url: parent.url,
        video,
        duration: 0,
        aspect: parent.aspect,
        source: parent.source,
        srcStart: 0,
        start: 0,
        chroma: parent.chroma,
        chromaManual: parent.chromaManual,
        image: parent.image,                       // Imágenes: la misma imagen
        txt: parent.txt ? { ...parent.txt } : undefined,   // Textos: mismo contenido y formato
        filterType: parent.filterType,
        intensity: parent.intensity,
        adjustments: getClipAdjustments(parent),
        tf: parent.tf ? { ...parent.tf } : null,   // Las dos mitades de un corte conservan la posición / tamaño
        cropMaskSaved: parent.cropMaskSaved ? parent.cropMaskSaved.map(poly => poly.map(p => ({ ...p }))) : null,
        croppedCanvas: parent.croppedCanvas || null,
        muted: parent.muted,
        volume: parent.volume ?? 1,   // Las dos mitades de un corte conservan el volumen
        locked: false,
        el: null,
        thumbs: null,
        thumbCtx: null,
        thumbKey: '',
        disposed: false,
        badge: null
    };
}

function discardFragment(clip) {
    if (!clip.video) return;   // Imágenes y textos no tienen <video>
    clip.video.removeAttribute('src');
    clip.video.load();
}

// Deja el video en el segundo pedido y espera a que ese frame esté listo para dibujarse
async function prepareVideoAt(v, t) {
    if (!v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - t) <= 0.03) return true;
    return seekVideo(v, t, 8000);
}

/**
 * Ejecuta el recorte temporal del rango [t0, t1] sobre las filas seleccionadas: elimina los
 * fragmentos internos, divide los clips atravesados y desplaza el resto hacia la izquierda.
 */
async function applyTrim(t0, t1, rows) {
    if (trimBusy || !currentProjectId) return;

    const projectId = currentProjectId;
    const project = currentProject();

    // 1) Qué le pasa a cada clip. Las filas bloqueadas (o con clips bloqueados) no se tocan.
    const plans = [];
    for (const row of rows) {
        if (row.classList.contains('locked')) continue;
        const plan = planRowCut(row, t0, t1);
        if (!plan.length) continue;
        if (plan.some(p => p.clip.locked)) continue;
        plans.push({ row, plan });
    }
    if (!plans.length) return;

    trimBusy = true;
    renderFrozen = true; // La vista previa conserva su último cuadro hasta que todo esté listo
    trimBanner.textContent = 'Recortando… un momento';

    const created = [];
    let applied = false;

    try {
        // 2) Un <video> nuevo por cada mitad derecha (cada fragmento tiene el suyo)
        for (const { plan } of plans) {
            for (const p of plan) {
                if (p.kind !== 'split') continue;
                const hasMedia = p.clip.type !== 'image' && p.clip.type !== 'text';   // Imágenes y textos no tienen <video>
                const video = hasMedia ? await openClipVideo(p.clip.url, p.clip.type === 'audio') : null;
                if (hasMedia && !video) throw new Error('No se pudo abrir el video para el recorte');
                p.newClip = createFragmentClip(p.clip, video);
                created.push(p.newClip);
            }
        }
        if (projectId !== currentProjectId) throw new Error('cancelado'); // Salió del proyecto

        // 3) Deja listos los frames que se verán bajo el cabezal con la nueva disposición,
        //    y cada fragmento nuevo en su primer frame
        const at = clock.t;
        const jobs = [];
        for (const { plan } of plans) {
            for (const p of plan) {
                if (p.kind === 'remove') continue;

                const finals = [{ clip: p.clip, part: p.parts[0], isNew: false }];
                if (p.newClip) finals.push({ clip: p.newClip, part: p.parts[1], isNew: true });

                for (const { clip, part, isNew } of finals) {
                    const local = at - part.start;
                    const v = clip.video;
                    if (!v) continue;   // Imágenes y textos no hay que preparar
                    if (local >= 0 && local < part.duration) {
                        jobs.push(prepareVideoAt(v, part.srcStart + local));
                    } else if (isNew) {
                        jobs.push(prepareVideoAt(v, part.srcStart));
                    } else if (local < 0 && Math.abs(v.currentTime - part.srcStart) > 0.05) {
                        v.currentTime = part.srcStart; // Se va dejando listo, sin esperar
                    }
                }
            }
        }
        await Promise.all(jobs);
        if (projectId !== currentProjectId) throw new Error('cancelado');

        // 4) Aplica todo de una vez (sin esperas): datos y pantalla cambian juntos
        for (const { row, plan } of plans) {
            for (const p of plan) {
                if (p.kind === 'remove') {
                    if (p.clip.video) p.clip.video.pause();
                    p.clip.el.remove(); // El clip sigue guardado: Ctrl+Z lo recupera
                    continue;
                }

                setClipSpan(p.clip, p.parts[0]);
                layoutClip(p.clip);

                if (p.newClip) {
                    project.clips[p.newClip.id] = p.newClip;
                    setClipSpan(p.newClip, p.parts[1]);
                    placeClip(row, p.newClip);
                    row.insertBefore(p.newClip.el, p.clip.el.nextSibling); // Queda justo después de su mitad izquierda
                }
            }
        }
        applied = true;

        if (audioCtx) ensureAudioGraph(); // Conecta el audio de los fragmentos nuevos
        commit();                         // Un solo paso de historial: Ctrl+Z deshace el corte completo
    } catch (err) {
        // Antes del paso 4 no se tocó nada: solo se descartan los <video> que se habían abierto
        if (!applied) created.forEach(discardFragment);
        if (err.message !== 'cancelado') {
            console.error(err);
            alert('No se pudo hacer el recorte. No se modificó nada.');
        }
    } finally {
        renderFrozen = false;
        trimBusy = false;
        if (trimMode) trimBanner.textContent = TRIM_HINT;
        if (currentProjectId) refreshPreview(); // Dibuja el resultado ya con todos los frames listos
    }
}


// =====================================================================
//  Modo color
//  - Clic derecho → "Modo color". Esc para salir.
//  - Con el clic izquierdo se arrastra un cuadro sobre la línea de tiempo. Al soltar se
//    aisla ese tramo [t0, t1] en los clips visuales (video, imagen, texto) que toca el cuadro
//    (dividiéndolos en sus bordes sin borrar nada) y se abre el panel de Filtros y Ajustes
//    para aplicarlo únicamente en esa sección marcada.
// =====================================================================
const FILTER_HINT = 'MODO COLOR · arrastra un cuadro sobre la línea de tiempo para marcar dónde aplicar el filtro · Esc para salir';

const filterSelection = document.createElement('div');
filterSelection.className = 'filter-selection';
const filterSelectionLabel = document.createElement('span');
filterSelectionLabel.className = 'filter-selection-label';
filterSelection.appendChild(filterSelectionLabel);
timelineEl.appendChild(filterSelection);

const filterBanner = document.createElement('div');
filterBanner.className = 'filter-banner hidden';
document.body.appendChild(filterBanner);

let filterDrag = null;

function enterFilterMode() {
    if (!currentProjectId || exporting || filterMode) return;
    exitTrimMode();
    pause();
    hideMenus();
    filterMode = true;
    document.body.classList.add('filter-mode');
    filterBanner.textContent = FILTER_HINT;
    filterBanner.classList.remove('hidden');
}

function exitFilterMode() {
    if (!filterMode) return;
    endFilterDrag();
    filterMode = false;
    document.body.classList.remove('filter-mode');
    filterBanner.classList.add('hidden');
}

function toggleFilterMode() {
    if (filterMode) exitFilterMode(); else enterFilterMode();
}

function updateFilterSelection() {
    const d = filterDrag;
    if (!d) return;

    const tl = timelineEl.getBoundingClientRect();
    const cx = d.lastX - tl.left;
    const cy = d.lastY - tl.top;
    const maxT = timelineSeconds();
    const toTime = (x) => snapTime(Math.min(maxT, Math.max(0, (x - 1) / PX_PER_SEC)));

    const a = toTime(Math.min(d.x0, cx));
    const b = toTime(Math.max(d.x0, cx));
    const rows = trimRowsBetween(d.y0, cy, tl.top);
    d.t0 = a;
    d.t1 = b;
    d.rows = rows;

    if (!rows.length) {
        filterSelection.style.display = 'none';
        return;
    }

    const top = rows[0].getBoundingClientRect().top - tl.top;
    const bottom = rows[rows.length - 1].getBoundingClientRect().bottom - tl.top;
    filterSelection.style.display = 'block';
    filterSelection.style.left = `${a * PX_PER_SEC + 1}px`;
    filterSelection.style.width = `${Math.max(0, (b - a) * PX_PER_SEC)}px`;
    filterSelection.style.top = `${top}px`;
    filterSelection.style.height = `${bottom - top}px`;
    filterSelectionLabel.textContent = `Filtro · ${(b - a).toFixed(1)} s`;
}

function onFilterMove(ev) {
    if (!filterDrag) return;
    filterDrag.lastX = ev.clientX;
    filterDrag.lastY = ev.clientY;
    updateFilterSelection();
}

function onFilterScroll() {
    updateFilterSelection();
}

function onFilterUp(ev) {
    const d = filterDrag;
    if (!d) return;
    d.lastX = ev.clientX;
    d.lastY = ev.clientY;
    updateFilterSelection();

    const { t0, t1, rows } = d;
    endFilterDrag();
    if (t1 - t0 >= MIN_TRIM && rows.length) applyFilterRegion(t0, t1, rows);
}

function endFilterDrag() {
    window.removeEventListener('pointermove', onFilterMove);
    window.removeEventListener('pointerup', onFilterUp);
    window.removeEventListener('pointercancel', endFilterDrag);
    window.removeEventListener('scroll', onFilterScroll, true);
    filterDrag = null;
    filterSelection.style.display = 'none';
}

timelineEl.addEventListener('pointerdown', (e) => {
    if (!filterMode || trimBusy || exporting || !currentProjectId || e.button !== 0) return;

    const tl = timelineEl.getBoundingClientRect();
    const y0 = e.clientY - tl.top;
    if (!trimRowsBetween(y0, y0, tl.top).length) return;

    e.preventDefault();
    hideMenus();
    endFilterDrag();
    filterDrag = { x0: e.clientX - tl.left, y0, lastX: e.clientX, lastY: e.clientY, t0: 0, t1: 0, rows: [] };

    window.addEventListener('pointermove', onFilterMove);
    window.addEventListener('pointerup', onFilterUp);
    window.addEventListener('pointercancel', endFilterDrag);
    window.addEventListener('scroll', onFilterScroll, true);
    updateFilterSelection();
});

// Calcula cómo dividir un clip visual para aislar exactamente la intersección con [t0, t1]
function planRowFilterSplit(row, t0, t1) {
    const plan = [];
    for (const el of Array.from(row.children)) {
        const clip = el._clip;
        if (!clip || clip.type === 'audio') continue;

        const s = clip.start;
        const e = clip.start + clip.duration;
        if (e <= t0 + EPS || s >= t1 - EPS) continue; // No se solapa con la selección

        const cutA = Math.max(s, t0);
        const cutB = Math.min(e, t1);
        if (cutB - cutA < MIN_TRIM - EPS) continue;

        const hasLeft = cutA > s + EPS;
        const hasRight = cutB < e - EPS;

        const segments = [];
        if (hasLeft) {
            segments.push({
                role: 'left',
                part: { start: s, srcStart: clip.srcStart, duration: cutA - s }
            });
        }
        segments.push({
            role: 'target',
            part: { start: cutA, srcStart: clip.srcStart + (cutA - s), duration: cutB - cutA }
        });
        if (hasRight) {
            segments.push({
                role: 'right',
                part: { start: cutB, srcStart: clip.srcStart + (cutB - s), duration: e - cutB }
            });
        }

        plan.push({ clip, segments });
    }
    return plan;
}

/**
 * Aísla el tramo temporal [t0, t1] dividiendo los clips visuales en los bordes de la selección
 * sin borrar contenido y abre el panel de Color sobre los segmentos resultantes.
 */
async function applyFilterRegion(t0, t1, rows) {
    if (trimBusy || !currentProjectId) return;

    const projectId = currentProjectId;
    const project = currentProject();

    const plans = [];
    for (const row of rows) {
        if (row.classList.contains('locked')) continue;
        const plan = planRowFilterSplit(row, t0, t1);
        if (!plan.length) continue;
        if (plan.some(p => p.clip.locked)) continue;
        plans.push({ row, plan });
    }
    if (!plans.length) return;

    trimBusy = true;
    renderFrozen = true;
    filterBanner.textContent = 'Preparando zona de filtro… un momento';

    const created = [];
    const targetClips = [];
    let applied = false;

    try {
        // 1) Abrir nuevos <video> para los sub-segmentos adicionales (cuando se divide un clip)
        for (const { plan } of plans) {
            for (const item of plan) {
                const hasMedia = item.clip.type !== 'image' && item.clip.type !== 'text';
                for (let idx = 0; idx < item.segments.length; idx++) {
                    const seg = item.segments[idx];
                    if (idx === 0) {
                        seg.clipObj = item.clip;
                    } else {
                        const video = hasMedia ? await openClipVideo(item.clip.url, false) : null;
                        if (hasMedia && !video) throw new Error('No se pudo abrir el video para la región de filtro');
                        const frag = createFragmentClip(item.clip, video);
                        seg.clipObj = frag;
                        created.push(frag);
                    }
                    if (seg.role === 'target') {
                        targetClips.push(seg.clipObj);
                    }
                }
            }
        }
        if (projectId !== currentProjectId) throw new Error('cancelado');

        // 2) Preparar los fotogramas de los videos en la posición del cabezal
        const at = clock.t;
        const jobs = [];
        for (const { plan } of plans) {
            for (const item of plan) {
                for (let idx = 0; idx < item.segments.length; idx++) {
                    const seg = item.segments[idx];
                    const clip = seg.clipObj;
                    const part = seg.part;
                    const v = clip.video;
                    if (!v) continue;

                    const local = at - part.start;
                    if (local >= 0 && local < part.duration) {
                        jobs.push(prepareVideoAt(v, part.srcStart + local));
                    } else if (idx > 0) {
                        jobs.push(prepareVideoAt(v, part.srcStart));
                    } else if (local < 0 && Math.abs(v.currentTime - part.srcStart) > 0.05) {
                        v.currentTime = part.srcStart;
                    }
                }
            }
        }
        await Promise.all(jobs);
        if (projectId !== currentProjectId) throw new Error('cancelado');

        // 3) Insertar en la línea de tiempo manteniendo el orden consecutivo exacto
        for (const { row, plan } of plans) {
            for (const item of plan) {
                let anchorEl = item.clip.el;
                for (let idx = 0; idx < item.segments.length; idx++) {
                    const seg = item.segments[idx];
                    const clip = seg.clipObj;
                    setClipSpan(clip, seg.part);
                    if (idx === 0) {
                        layoutClip(clip);
                    } else {
                        project.clips[clip.id] = clip;
                        placeClip(row, clip);
                        row.insertBefore(clip.el, anchorEl.nextSibling);
                        anchorEl = clip.el;
                    }
                }
            }
        }
        applied = true;

        if (audioCtx) ensureAudioGraph();
        commit();
    } catch (err) {
        if (!applied) created.forEach(discardFragment);
        if (err.message !== 'cancelado') {
            console.error(err);
            alert('No se pudo marcar el área de filtro. No se modificó nada.');
        }
    } finally {
        renderFrozen = false;
        trimBusy = false;
        if (filterMode) filterBanner.textContent = FILTER_HINT;
        if (currentProjectId) refreshPreview();
    }

    // 4) Salir del Modo color y abrir el cartel de Filtros y Ajustes sobre la región marcada
    if (applied && targetClips.length) {
        exitFilterMode();
        const primary = targetClips[0];
        if (primary && primary.el && primary.el.isConnected) {
            openFilterPopup(primary, primary.el, targetClips);
        }
    }
}

// =====================================================================
//  Mover, escalar y girar capas en PANTALLA COMPLETA
//  - Fila → clic derecho → "Habilitar desplazamiento": las imágenes y videos de esa fila se pueden transformar.
//  - En pantalla completa: clic sobre una capa para seleccionarla → aparece una caja con manillas:
//      · arrastrar dentro de la caja ............ mover
//      · 8 manillas azules ....................... cambiar el tamaño (las esquinas mantienen la proporción)
//      · manilla ↻ (arriba a la derecha) ......... girar (con Shift: saltos de 15°)
//      · doble clic .............................. volver a la posición / tamaño originales
//  - Cada capa guarda su transformación en clip.tf y renderComposite() la dibuja, por eso lo que ves
//    en pantalla completa es exactamente lo que se guarda en el video exportado.
// =====================================================================
const TF_IDENTITY = { x: 0, y: 0, sx: 1, sy: 1, r: 0 };
const TF_MIN_SIZE = 8;     // Tamaño mínimo (en px del lienzo) al achicar una capa
const TF_ROT_SNAP = 15;    // Grados de cada salto al girar con Shift

let selectedClip = null;   // Capa seleccionada en la pantalla completa
let tfDrag = null;         // Gesto en curso (mover / redimensionar / girar)

// Capa transparente sobre la vista previa (solo se ve en pantalla completa) con la caja de selección
const tfLayer = document.createElement('div');
tfLayer.className = 'tf-layer';
const tfBox = document.createElement('div');
tfBox.className = 'tf-box';

// [nombre, hx, hy, cursor]: hx / hy = lado de la caja donde está la manilla (-1 izquierda/arriba, 0 centro, 1 derecha/abajo)
const TF_HANDLES = [
    ['nw', -1, -1, 'nwse-resize'], ['n', 0, -1, 'ns-resize'], ['ne', 1, -1, 'nesw-resize'],
    ['e', 1, 0, 'ew-resize'], ['se', 1, 1, 'nwse-resize'], ['s', 0, 1, 'ns-resize'],
    ['sw', -1, 1, 'nesw-resize'], ['w', -1, 0, 'ew-resize']
];
for (const [name, hx, hy, cursor] of TF_HANDLES) {
    const h = document.createElement('div');
    h.className = 'tf-handle';
    h.dataset.hx = hx;
    h.dataset.hy = hy;
    h.style.left = `${(hx + 1) * 50}%`;
    h.style.top = `${(hy + 1) * 50}%`;
    h.style.cursor = cursor;
    tfBox.appendChild(h);
}
const tfRotate = document.createElement('div');
tfRotate.className = 'tf-rotate';
tfRotate.textContent = '↻';
tfRotate.title = 'Girar (con Shift: saltos de 15°)';
tfBox.appendChild(tfRotate);
tfLayer.appendChild(tfBox);
videoPlayerContainer.appendChild(tfLayer);

function isClipActive(clip) {
    const local = clock.t - clip.start;
    return local >= 0 && local < clip.duration;
}

// Solo se pueden transformar imágenes / videos desbloqueados que estén en una fila con el desplazamiento habilitado
function isClipEditable(clip) {
    if (!clip || clip.type === 'audio' || clip.locked || !clip.el || !clip.el.isConnected) return false;
    const row = clip.el.parentElement;
    return !!row && row.classList.contains('movable') && !row.classList.contains('locked');
}

// Dónde y a qué escala se ve el lienzo dentro de la pantalla (el canvas se muestra con object-fit: contain)
function previewMetrics() {
    const cr = previewCanvas.getBoundingClientRect();
    const k = Math.min(cr.width / previewCanvas.width, cr.height / previewCanvas.height) || 1;
    return {
        k,                                                        // píxeles de pantalla por píxel del lienzo
        left: cr.left + (cr.width - previewCanvas.width * k) / 2, // esquina del lienzo en la pantalla
        top: cr.top + (cr.height - previewCanvas.height * k) / 2
    };
}

// Centro, medio ancho / medio alto y ángulo de la capa, en píxeles del lienzo
function clipGeometry(clip) {
    const cw = previewCanvas.width;
    const ch = previewCanvas.height;
    const fit = clipFit(clip, cw, ch);
    if (!fit) return null;
    const t = clip.tf || TF_IDENTITY;
    return {
        fit, t, cw, ch,
        cx: fit.x + fit.w / 2 + t.x * cw,
        cy: fit.y + fit.h / 2 + t.y * ch,
        hw: fit.w * t.sx / 2,
        hh: fit.h * t.sy / 2,
        rad: t.r * Math.PI / 180
    };
}

// Coloca (o esconde) la caja de selección sobre la capa elegida
function updateTransformOverlay() {
    const clip = selectedClip;
    const visible = videoPlayerContainer.classList.contains('is-fullscreen') && !exporting && !trimMode && !filterMode &&
        clip && isClipEditable(clip) && isClipActive(clip);
    const g = visible ? clipGeometry(clip) : null;
    if (!g) { tfBox.style.display = 'none'; return; }

    const m = previewMetrics();
    const lr = tfLayer.getBoundingClientRect();
    const w = g.hw * 2 * m.k;
    const h = g.hh * 2 * m.k;
    tfBox.style.display = 'block';
    tfBox.style.width = `${w}px`;
    tfBox.style.height = `${h}px`;
    tfBox.style.left = `${m.left - lr.left + g.cx * m.k - w / 2}px`;
    tfBox.style.top = `${m.top - lr.top + g.cy * m.k - h / 2}px`;
    tfBox.style.transform = `rotate(${g.t.r}deg)`;
}

// Capa transformable que está bajo el puntero (la fila de arriba es la capa de arriba)
function hitTestClip(px, py) {
    for (const row of Array.from(rowsContainer.children)) {
        if (!row.classList.contains('movable') || row.classList.contains('locked')) continue;
        for (const el of row.children) {
            const clip = el._clip;
            if (!clip || clip.type === 'audio' || clip.locked || !isClipActive(clip)) continue;
            const g = clipGeometry(clip);
            if (!g) continue;

            // Se lleva el punto al sistema de la capa (sin rotación) y se compara con su tamaño
            const dx = px - g.cx;
            const dy = py - g.cy;
            const cos = Math.cos(g.rad);
            const sin = Math.sin(g.rad);
            const lx = dx * cos + dy * sin;
            const ly = -dx * sin + dy * cos;
            if (Math.abs(lx) <= g.hw && Math.abs(ly) <= g.hh) return clip;
        }
    }
    return null;
}

function resetClipTransform(clip) {
    if (!clip || clip.locked || !clip.tf) return;
    clip.tf = null;
    commit();
    refreshPreview();
}

// Cambia el tamaño arrastrando una manilla. El lado / esquina opuesto queda fijo.
//   Esquinas (hx y hy ≠ 0): escala proporcional.   Lados (hx o hy = 0): se estira solo en ese eje.
function resizeFromHandle(d, px, py) {
    const g = d.g;
    const t = d.clip.tf;
    const cos = Math.cos(g.rad);
    const sin = Math.sin(g.rad);
    const w0 = g.hw * 2;
    const h0 = g.hh * 2;

    // Ancla (punto opuesto a la manilla) en el lienzo
    const ax = -d.hx * g.hw;
    const ay = -d.hy * g.hh;
    const Ax = g.cx + ax * cos - ay * sin;
    const Ay = g.cy + ax * sin + ay * cos;

    // Puntero respecto al ancla, en el sistema de la capa (con su giro)
    const rx = px - Ax;
    const ry = py - Ay;
    const lx = rx * cos + ry * sin;
    const ly = -rx * sin + ry * cos;

    let W = d.hx ? Math.max(TF_MIN_SIZE, d.hx * lx) : w0;
    let H = d.hy ? Math.max(TF_MIN_SIZE, d.hy * ly) : h0;
    if (d.hx && d.hy) {                       // Esquina: se conserva la proporción
        const f = Math.max(W / w0, H / h0);
        W = w0 * f;
        H = h0 * f;
    }

    // Nuevo centro = ancla + media caja nueva (girada)
    const offX = d.hx * W / 2;
    const offY = d.hy * H / 2;
    const ncx = Ax + offX * cos - offY * sin;
    const ncy = Ay + offX * sin + offY * cos;

    t.sx = W / g.fit.w;
    t.sy = H / g.fit.h;
    t.x = (ncx - (g.fit.x + g.fit.w / 2)) / g.cw;
    t.y = (ncy - (g.fit.y + g.fit.h / 2)) / g.ch;
}

function onTfMove(ev) {
    const d = tfDrag;
    if (!d) return;

    const m = previewMetrics();
    const px = (ev.clientX - m.left) / m.k;
    const py = (ev.clientY - m.top) / m.k;
    const t = d.clip.tf;

    if (d.mode === 'move') {
        t.x = d.start.x + (px - d.px0) / d.g.cw;
        t.y = d.start.y + (py - d.py0) / d.g.ch;
    } else if (d.mode === 'rotate') {
        let r = d.start.r + (Math.atan2(py - d.g.cy, px - d.g.cx) - d.a0) * 180 / Math.PI;
        if (ev.shiftKey) r = Math.round(r / TF_ROT_SNAP) * TF_ROT_SNAP;
        t.r = r;
    } else {
        resizeFromHandle(d, px, py);
    }

    updateTransformOverlay();
    requestRender();
}

function onTfUp() {
    window.removeEventListener('pointermove', onTfMove);
    window.removeEventListener('pointerup', onTfUp);
    window.removeEventListener('pointercancel', onTfUp);

    const d = tfDrag;
    tfDrag = null;
    if (!d) return;

    const clip = d.clip;
    if (clip.tf) {
        // El ángulo queda entre -180° y 180°
        let r = ((clip.tf.r % 360) + 360) % 360;
        if (r > 180) r -= 360;
        clip.tf.r = r;
        if (!hasTransform(clip.tf)) clip.tf = null; // Volvió a su estado original
    }

    // Un solo paso de historial por gesto (Ctrl+Z devuelve la capa a donde estaba)
    if (JSON.stringify(clip.tf) !== JSON.stringify(d.before)) commit();
    refreshPreview();
}

tfLayer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || exporting || trimMode || filterMode || trimBusy || !currentProjectId || tfDrag) return;
    e.preventDefault();

    const m = previewMetrics();
    const px = (e.clientX - m.left) / m.k;
    const py = (e.clientY - m.top) / m.k;

    let mode = 'move';
    let hx = 0;
    let hy = 0;
    const grip = e.target.closest('.tf-handle, .tf-rotate');

    if (grip && isClipEditable(selectedClip)) {
        if (grip.classList.contains('tf-rotate')) {
            mode = 'rotate';
        } else {
            mode = 'resize';
            hx = Number(grip.dataset.hx);
            hy = Number(grip.dataset.hy);
        }
    } else {
        selectedClip = hitTestClip(px, py);   // Clic en un espacio vacío = no hay selección
        if (!selectedClip) { updateTransformOverlay(); return; }
    }

    const clip = selectedClip;
    const g = clipGeometry(clip);
    if (!g) return;

    const before = clip.tf ? { ...clip.tf } : null;
    if (!clip.tf) clip.tf = { ...TF_IDENTITY };

    tfDrag = {
        mode, clip, hx, hy, g, before,
        start: { ...clip.tf },
        px0: px, py0: py,
        a0: Math.atan2(py - g.cy, px - g.cx)
    };
    updateTransformOverlay();

    window.addEventListener('pointermove', onTfMove);
    window.addEventListener('pointerup', onTfUp);
    window.addEventListener('pointercancel', onTfUp);
});

// Doble clic sobre la capa seleccionada: vuelve a su posición y tamaño originales
tfLayer.addEventListener('dblclick', (e) => {
    if (exporting || trimMode || filterMode || !isClipEditable(selectedClip)) return;
    if (e.target.closest('.tf-handle, .tf-rotate')) return;
    resetClipTransform(selectedClip);
});

// Al entrar / salir de pantalla completa o cambiar el tamaño de la ventana, la caja se recoloca
document.addEventListener('fullscreenchange', () => { selectedClip = null; updateTransformOverlay(); });
window.addEventListener('resize', updateTransformOverlay);
if (window.ResizeObserver) new ResizeObserver(updateTransformOverlay).observe(videoPlayerContainer);

// =====================================================================
//  Velocidad de reproducción (multiplicador)
//  - Clic en "x1.0" → se escribe el multiplicador (0.5 = la mitad de rápido, 2 = el doble) → Enter
//    (Esc cancela). Acepta "1.5", "1,5", "x1.5" o "1.5x".
//  - Se aplica a la vista previa y al video exportado: el archivo dura (duración del proyecto ÷ multiplicador).
//  - Cada proyecto recuerda su propia velocidad. No se puede cambiar mientras se exporta.
// =====================================================================
function formatSpeed(s) {
    return 'x' + s.toFixed(2).replace(/0$/, ''); // 1 → x1.0 · 1.5 → x1.5 · 0.25 → x0.25
}

// Lee lo que escribió el usuario; devuelve NaN si no hay un número válido
function parseSpeed(text) {
    return parseFloat(String(text).replace(',', '.').replace(/[^0-9.]/g, ''));
}

function setPlaybackSpeed(value, save = true) {
    if (exporting) return;
    let s = Number(value);
    if (!isFinite(s) || s <= 0) s = playbackSpeed;
    s = Math.min(SPEED_MAX, Math.max(SPEED_MIN, Math.round(s * 100) / 100));

    playbackSpeed = s;
    speedBtn.textContent = formatSpeed(s);
    if (save && currentProjectId && projects[currentProjectId]) projects[currentProjectId].speed = s;
    syncClips(); // Si se está reproduciendo, los videos cambian de ritmo al instante
}

function openSpeedEditor() {
    if (!currentProjectId || exporting) return;
    speedBtn.classList.add('hidden');
    speedInput.classList.remove('hidden');
    speedInput.value = String(playbackSpeed);
    speedInput.focus();
    speedInput.select();
}

// apply = true guarda lo escrito; false (Esc) lo descarta
function closeSpeedEditor(apply) {
    if (speedInput.classList.contains('hidden')) return;
    const n = apply ? parseSpeed(speedInput.value) : NaN;

    speedInput.classList.add('hidden'); // Primero se oculta: así el 'blur' que sigue no vuelve a entrar aquí
    speedBtn.classList.remove('hidden');
    speedInput.blur();

    if (!isNaN(n)) setPlaybackSpeed(n);
}

speedBtn.addEventListener('click', openSpeedEditor);

speedInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Que Espacio, Ctrl+Z, etc. no actúen sobre el editor mientras se escribe
    if (e.key === 'Enter') { e.preventDefault(); closeSpeedEditor(true); }
    else if (e.key === 'Escape') { e.preventDefault(); closeSpeedEditor(false); }
});
speedInput.addEventListener('blur', () => closeSpeedEditor(true));

// =====================================================================
//  Lógica de Búsqueda de Proyectos
// =====================================================================
const searchInput = document.getElementById('searchInput');
const searchResults = document.getElementById('searchResults');

// Filtrar y mostrar los resultados en el cuadrado gris
function updateSearchResults() {
    const query = searchInput.value.trim().toLowerCase();
    searchResults.innerHTML = '';

    if (query === '') {
        searchResults.classList.add('hidden');
        return;
    }

    const matchingProjects = Object.values(projects).filter(p => 
        p.name.toLowerCase().includes(query)
    );

    if (matchingProjects.length === 0) {
        const noRes = document.createElement('div');
        noRes.className = 'no-results';
        noRes.textContent = 'No se encontraron proyectos';
        searchResults.appendChild(noRes);
    } else {
        matchingProjects.forEach(project => {
            const item = document.createElement('div');
            item.className = 'search-result-item';
            item.textContent = `- ${project.name}`;
            
            // Al hacer clic en el resultado del cuadro gris, se abre el proyecto
            item.addEventListener('click', () => {
                openProjectView(project.id, true);
                searchResults.classList.add('hidden');
                searchInput.value = '';
            });

            searchResults.appendChild(item);
        });
    }

    searchResults.classList.remove('hidden');
}

// Eventos del buscador
searchInput.addEventListener('input', updateSearchResults);
searchInput.addEventListener('focus', updateSearchResults);

// Ocultar resultados si se hace clic fuera del contenedor
document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-container')) {
        searchResults.classList.add('hidden');
    }
});
/**
 * Aplica los filtros preestablecidos (Barras negras, B&N, Sepia, Vintage, Orange & Teal,
 * Moody Film, Retro VHS, Bright, Glitch) respetando el porcentaje de intensidad configurado.
 */
function applyVideoFilters(ctx, clip, fit, canvasW, canvasH) {
    const filter = clip.filterType || 'none';
    const intensity = (clip.intensity ?? 100) / 100;

    if (filter === 'none' || intensity <= 0) return;

    const { x, y, w, h } = fit;

    // 1. Barras negras (Letterbox cinematográfico)
    if (filter === 'letterbox') {
        const barHeight = (h * 0.12) * intensity;
        ctx.fillStyle = '#000000';
        ctx.fillRect(x, y, w, barHeight);
        ctx.fillRect(x, y + h - barHeight, w, barHeight);
        return;
    }

    // 2. Filtros nativos mediante CSS Canvas Filter (B&W, Sepia, Bright)
    if (filter === 'bw') {
        ctx.filter = `grayscale(${intensity * 100}%)`;
        ctx.drawImage(ctx.canvas, 0, 0);
        ctx.filter = 'none';
        return;
    }

    if (filter === 'sepia') {
        ctx.filter = `sepia(${intensity * 100}%) contrast(${100 + intensity * 10}%) brightness(${100 + intensity * 5}%)`;
        ctx.drawImage(ctx.canvas, 0, 0);
        ctx.filter = 'none';
        return;
    }

    if (filter === 'bright') {
        ctx.filter = `brightness(${100 + intensity * 60}%) contrast(${100 + intensity * 15}%) saturate(${100 + intensity * 20}%)`;
        ctx.drawImage(ctx.canvas, 0, 0);
        ctx.filter = 'none';
        return;
    }

    // 3. Filtros avanzados mediante manipulación directa de píxeles (Pixel Manipulation)
    const imgData = ctx.getImageData(x, y, w, h);
    const d = imgData.data;

    for (let i = 0; i < d.length; i += 4) {
        let r = d[i], g = d[i + 1], b = d[i + 2];

        if (filter === 'soft_vintage') {
            // Tonalidad cálida, tonos oscuros levantados
            let targetR = r * 0.9 + 40;
            let targetG = g * 0.85 + 20;
            let targetB = b * 0.75 + 50;
            d[i]     = r + (targetR - r) * intensity;
            d[i + 1] = g + (targetG - g) * intensity;
            d[i + 2] = b + (targetB - b) * intensity;
        } 
        else if (filter === 'orange_teal') {
            // Sombras hacia cian (teal) y altas luces hacia naranja
            let lum = (r + g + b) / 3;
            let targetR = r > 128 ? Math.min(255, r + 35) : Math.max(0, r - 20);
            let targetG = g > 128 ? Math.min(255, g + 10) : Math.min(255, g + 15);
            let targetB = b > 128 ? Math.max(0, b - 30) : Math.min(255, b + 35);
            d[i]     = r + (targetR - r) * intensity;
            d[i + 1] = g + (targetG - g) * intensity;
            d[i + 2] = b + (targetB - b) * intensity;
        } 
        else if (filter === 'moody_film') {
            // Sombras frías, desaturado y contraste desvanecido
            let lum = 0.299 * r + 0.587 * g + 0.114 * b;
            let targetR = lum * 0.85 + 10;
            let targetG = lum * 0.9 + 15;
            let targetB = lum * 0.95 + 25;
            d[i]     = r + (targetR - r) * intensity;
            d[i + 1] = g + (targetG - g) * intensity;
            d[i + 2] = b + (targetB - b) * intensity;
        } 
        else if (filter === 'retro_vhs') {
            // Tonalidad magenta/verde con contraste vintage
            let targetR = Math.min(255, r * 1.1 + 15);
            let targetG = Math.max(0, g * 0.9 - 10);
            let targetB = Math.min(255, b * 1.05 + 20);
            d[i]     = r + (targetR - r) * intensity;
            d[i + 1] = g + (targetG - g) * intensity;
            d[i + 2] = b + (targetB - b) * intensity;
        }
    }

    ctx.putImageData(imgData, x, y);

    // 4. Efecto dinámico Glitch (Desplazamiento RGB / Artefactos)
    if (filter === 'glitch') {
        const shift = Math.round(12 * intensity);
        if (shift > 0) {
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            ctx.globalAlpha = 0.6 * intensity;
            ctx.drawImage(ctx.canvas, x + shift, y, w, h, x, y, w, h);
            ctx.drawImage(ctx.canvas, x - shift, y, w, h, x, y, w, h);
            ctx.restore();
        }
    }
}


// Ajustes de imagen por clip. Se ejecutan en el mismo compositor usado por preview y exportación.
const HSL_RANGES = {
    red: [[345, 360], [0, 15]], orange: [[15, 45]], yellow: [[45, 70]],
    green: [[70, 165]], cyan: [[165, 200]], blue: [[200, 255]],
    purple: [[255, 290]], magenta: [[290, 345]]
};
function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0, s = 0, l = (max + min) / 2;
    if (d) {
        s = d / (1 - Math.abs(2 * l - 1));
        switch (max) {
            case r: h = 60 * (((g - b) / d) % 6); break;
            case g: h = 60 * ((b - r) / d + 2); break;
            default: h = 60 * ((r - g) / d + 4); break;
        }
    }
    return [(h + 360) % 360, s, l];
}
function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = l - c / 2;
    let rgb = [0, 0, 0];
    if (h < 60) rgb = [c, x, 0]; else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x]; else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c]; else rgb = [c, 0, x];
    return rgb.map(v => Math.round((v + m) * 255));
}
function selectedHslColor(h, selected) {
    return selected.some(name => HSL_RANGES[name]?.some(([a, b]) => h >= a && h <= b));
}
/**
 * Procesa píxel a píxel los ajustes avanzados de imagen (exposición, brillo, contraste,
 * altas luces, sombras, saturación, vibrance, temperatura, tinte, HSL selectivo, viñeta, grano, desenfoque y enfoque).
 */
function applyClipAdjustments(ctx, clip, fit, canvasW, canvasH) {
    const a = getClipAdjustments(clip);
    if (!Object.keys(ADJUSTMENT_DEFAULTS).some(k => k !== 'hslColors' && Number(a[k] || 0) !== 0) && !a.hslColors.length) return;
    const x = Math.max(0, Math.floor(fit.x)), y = Math.max(0, Math.floor(fit.y));
    const w = Math.max(1, Math.min(canvasW - x, Math.ceil(fit.w)));
    const h = Math.max(1, Math.min(canvasH - y, Math.ceil(fit.h)));
    if (!w || !h) return;
    let image;
    try { image = ctx.getImageData(x, y, w, h); } catch (err) { console.warn('No se pudieron aplicar los ajustes:', err); return; }
    const d = image.data;
    const original = new Uint8ClampedArray(d);
    const exposure = Math.pow(2, (a.exposure || 0) / 100 * 2);
    const brightness = 1 + (a.brightness || 0) / 100;
    const contrast = 1 + (a.contrast || 0) / 100;
    const saturation = 1 + (a.saturation || 0) / 100;
    const vibrance = (a.vibrance || 0) / 100;
    const temp = (a.temperature || 0) * 0.55;
    const tint = (a.tint || 0) * 0.45;
    const highlight = (a.highlights || 0) / 100;
    const shadow = (a.shadows || 0) / 100;
    const selective = a.hslColors || [];

    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 0) continue;
        let r = d[i], g = d[i + 1], b = d[i + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const shadowMask = 1 - Math.min(1, lum / 180);
        const highlightMask = Math.max(0, (lum - 75) / 180);
        r = (r * exposure + highlight * 85 * highlightMask + shadow * 85 * shadowMask + temp) * brightness;
        g = (g * exposure + highlight * 85 * highlightMask + shadow * 85 * shadowMask - tint * 0.15) * brightness;
        b = (b * exposure + highlight * 85 * highlightMask + shadow * 85 * shadowMask - temp + tint) * brightness;
        r = (r - 128) * contrast + 128; g = (g - 128) * contrast + 128; b = (b - 128) * contrast + 128;
        const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const satBoost = saturation + vibrance * (1 - Math.min(1, Math.abs(gray - (r + g + b) / 3) / 100));
        r = gray + (r - gray) * satBoost; g = gray + (g - gray) * satBoost; b = gray + (b - gray) * satBoost;
        if (selective.length) {
            const [hue, sat, light] = rgbToHsl(r, g, b);
            if (selectedHslColor(hue, selective)) {
                const newHue = (hue + (a.hslHue || 0) * 1.8 + 360) % 360;
                const newSat = Math.min(1, Math.max(0, sat * (1 + (a.hslSaturation || 0) / 100)));
                const newLight = Math.min(1, Math.max(0, light + (a.hslLightness || 0) / 200));
                const [nr, ng, nb] = hslToRgb(newHue, newSat, newLight);
                r = nr; g = ng; b = nb;
            }
        }
        const px = (i / 4) % w, py = Math.floor((i / 4) / w);
        const nx = (px - w / 2) / Math.max(1, w / 2), ny = (py - h / 2) / Math.max(1, h / 2);
        const vignette = Math.max(0, Math.min(1, (nx * nx + ny * ny - 0.18) / 1.15)) * (a.vignette || 0) / 100;
        const grain = (a.grain || 0) ? ((((px * 374761393 + py * 668265263) ^ ((px + py) * 2246822519)) >>> 0) / 4294967295 - 0.5) * (a.grain || 0) * 0.8 : 0;
        const factor = 1 - vignette * 0.85;
        d[i] = r * factor + grain; d[i + 1] = g * factor + grain; d[i + 2] = b * factor + grain;
    }
    ctx.putImageData(image, x, y);

    // Desenfoque gaussiano aproximado mediante una capa temporal para evitar auto-dibujado del canvas.
    if (a.blur > 0) {
        const amount = (a.blur / 100) * 8;
        const tempCanvas = document.createElement('canvas'); tempCanvas.width = w; tempCanvas.height = h;
        const tempCtx = tempCanvas.getContext('2d');
        tempCtx.filter = `blur(${amount}px)`;
        tempCtx.drawImage(ctx.canvas, x, y, w, h, 0, 0, w, h);
        tempCtx.filter = 'none';
        ctx.save(); ctx.clearRect(x, y, w, h); ctx.drawImage(tempCanvas, x, y); ctx.restore();
    }
    // Enfoque (unsharp mask) a partir de los píxeles originales.
    if (a.sharpness > 0) {
        const current = ctx.getImageData(x, y, w, h), out = current.data;
        const amount = (a.sharpness / 100) * 1.8;
        for (let py = 1; py < h - 1; py++) for (let px = 1; px < w - 1; px++) {
            const i = (py * w + px) * 4;
            for (let c = 0; c < 3; c++) {
                const avg = (out[i - 4 + c] + out[i + 4 + c] + out[i - w * 4 + c] + out[i + w * 4 + c]) / 4;
                out[i + c] = Math.max(0, Math.min(255, out[i + c] + (out[i + c] - avg) * amount));
            }
        }
        ctx.putImageData(current, x, y);
    }
}

// --- Inicio ---
setTimelineWidth(500);
updatePlayhead();

// =====================================================================
//  Recorte Manual tipo Pluma / Lazo Poligonal (solo imágenes)
//  - Soporta modo normal (conserva lo de adentro y borra lo de afuera) y
//    modo "Invertir área de recorte" (borra lo de adentro del área marcada
//    y conserva el resto, ideal para recortes sucesivos o huecos).
//  - Moverse (pan) con el clic derecho sostenido y arrastrar.
//  - Zoom con la rueda del mouse hacia el cursor.
// =====================================================================
function getImageDrawable(clip) {
    if (!clip || clip.type !== 'image') return null;
    if (clip.croppedCanvas) return clip.croppedCanvas;
    const img = clip.image;
    if (!img || !img.complete || !img.naturalWidth) return null;
    return img;
}

function rebuildImageCropSurface(clip) {
    // Las operaciones de recorte se acumulan directamente en clip.croppedCanvas.
}

const manualCropModal = document.createElement('div');
manualCropModal.className = 'manual-crop-modal hidden';
manualCropModal.innerHTML = `
    <div class="manual-crop-header">
        <h3>Recortar manualmente</h3>
        <span class="manual-crop-hint">Clic izquierdo: poner punto · Clic derecho sostenido: mover imagen · Rueda: zoom</span>
    </div>
    <div class="manual-crop-stage" id="manualCropStage">
        <canvas id="manualCropCanvas"></canvas>
    </div>
    <div class="manual-crop-footer">
        <div class="manual-crop-actions-left">
            <button type="button" id="cropInvertBtn" class="crop-btn invert-toggle">Invertir área de recorte</button>
            <button type="button" id="cropUndoPointBtn" class="crop-btn">Deshacer punto</button>
            <button type="button" id="cropClearPointsBtn" class="crop-btn">Limpiar puntos</button>
            <button type="button" id="cropResetZoomBtn" class="crop-btn">Zoom 100%</button>
            <button type="button" id="cropRestoreOriginalBtn" class="crop-btn danger">Restaurar imagen original</button>
        </div>
        <div class="manual-crop-actions-right">
            <button type="button" id="cropCancelBtn" class="crop-btn danger">Cancelar</button>
            <button type="button" id="cropAcceptBtn" class="crop-btn primary">Aceptar</button>
        </div>
    </div>
`;
document.body.appendChild(manualCropModal);

const manualCropStage = document.getElementById('manualCropStage');
const manualCropCanvas = document.getElementById('manualCropCanvas');
const mcCtx = manualCropCanvas.getContext('2d');
const cropInvertBtn = document.getElementById('cropInvertBtn');
const cropUndoPointBtn = document.getElementById('cropUndoPointBtn');
const cropClearPointsBtn = document.getElementById('cropClearPointsBtn');
const cropResetZoomBtn = document.getElementById('cropResetZoomBtn');
const cropRestoreOriginalBtn = document.getElementById('cropRestoreOriginalBtn');
const cropCancelBtn = document.getElementById('cropCancelBtn');
const cropAcceptBtn = document.getElementById('cropAcceptBtn');

let cropTargetClip = null;
let cropWorkingCanvas = null;
let draftCropPoints = [];
let invertCropArea = false; // false = conserva adentro (recorta afuera); true = recorta adentro (conserva afuera)
let draggingPointIdx = -1;
let hoverPointIdx = -1;
let hoverInsertIdx = -1;
let hoverInsertPt = null;
let pointerNormPos = null;

// Estado de zoom y desplazamiento (pan)
let cropZoom = 1;
let cropPanX = 0;
let cropPanY = 0;
let isPanningCrop = false;
let panStartClientX = 0;
let panStartClientY = 0;
let panOriginX = 0;
let panOriginY = 0;

function applyCropCanvasTransform() {
    manualCropCanvas.style.transform = `translate(${cropPanX}px, ${cropPanY}px) scale(${cropZoom})`;
}

function resetCropView() {
    cropZoom = 1;
    cropPanX = 0;
    cropPanY = 0;
    applyCropCanvasTransform();
}

function syncInvertButtonUI() {
    cropInvertBtn.classList.toggle('active', invertCropArea);
}

cropInvertBtn.addEventListener('click', () => {
    invertCropArea = !invertCropArea;
    syncInvertButtonUI();
    drawManualCropEditor();
});

/**
 * Abre el modal de recorte manual tipo Pluma / Lazo poligonal para recortar imágenes
 * mediante puntos, con soporte para zoom, desplazamiento e inversión del área recortada.
 */
function openManualCropModal(clip) {
    if (!clip || clip.type !== 'image' || clip.locked || !clip.image || !clip.image.complete) return;
    pause();
    hideMenus();
    cropTargetClip = clip;

    const nw = clip.image.naturalWidth;
    const nh = clip.image.naturalHeight;

    cropWorkingCanvas = document.createElement('canvas');
    cropWorkingCanvas.width = nw;
    cropWorkingCanvas.height = nh;
    const wCtx = cropWorkingCanvas.getContext('2d');
    if (clip.croppedCanvas) {
        wCtx.drawImage(clip.croppedCanvas, 0, 0);
    } else {
        wCtx.drawImage(clip.image, 0, 0);
    }

    draftCropPoints = [];
    invertCropArea = false;
    syncInvertButtonUI();
    draggingPointIdx = -1;
    hoverPointIdx = -1;
    hoverInsertIdx = -1;
    hoverInsertPt = null;
    pointerNormPos = null;

    const scale = Math.min(1, 1600 / Math.max(nw, nh));
    manualCropCanvas.width = Math.max(1, Math.round(nw * scale));
    manualCropCanvas.height = Math.max(1, Math.round(nh * scale));

    const hasPreviousCrops = !!clip.croppedCanvas;
    cropRestoreOriginalBtn.style.display = hasPreviousCrops ? 'inline-block' : 'none';

    resetCropView();
    manualCropModal.classList.remove('hidden');
    drawManualCropEditor();
}

function closeManualCropModal() {
    manualCropModal.classList.add('hidden');
    cropTargetClip = null;
    cropWorkingCanvas = null;
    draggingPointIdx = -1;
    isPanningCrop = false;
}

manualCropStage.addEventListener('wheel', (e) => {
    if (manualCropModal.classList.contains('hidden')) return;
    e.preventDefault();

    const rect = manualCropCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const oldZoom = cropZoom;
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const newZoom = Math.min(12, Math.max(0.5, oldZoom * factor));
    if (newZoom === oldZoom) return;

    const stageRect = manualCropStage.getBoundingClientRect();
    const stageCenterX = stageRect.left + stageRect.width / 2;
    const stageCenterY = stageRect.top + stageRect.height / 2;

    const cursorOffsetX = e.clientX - stageCenterX;
    const cursorOffsetY = e.clientY - stageCenterY;

    const ratio = newZoom / oldZoom;
    cropPanX = cursorOffsetX - (cursorOffsetX - cropPanX) * ratio;
    cropPanY = cursorOffsetY - (cursorOffsetY - cropPanY) * ratio;
    cropZoom = newZoom;

    applyCropCanvasTransform();
    drawManualCropEditor();
}, { passive: false });

cropResetZoomBtn.addEventListener('click', () => {
    resetCropView();
    drawManualCropEditor();
});

cropRestoreOriginalBtn.addEventListener('click', () => {
    if (!cropTargetClip || !cropTargetClip.image) return;
    cropTargetClip.croppedCanvas = null;
    const nw = cropTargetClip.image.naturalWidth;
    const nh = cropTargetClip.image.naturalHeight;
    cropWorkingCanvas = document.createElement('canvas');
    cropWorkingCanvas.width = nw;
    cropWorkingCanvas.height = nh;
    cropWorkingCanvas.getContext('2d').drawImage(cropTargetClip.image, 0, 0);
    draftCropPoints = [];
    cropRestoreOriginalBtn.style.display = 'none';
    drawManualCropEditor();
});

function eventToNormCoords(e) {
    const rect = manualCropCanvas.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x, y };
}

function findPointNear(normPt, radiusPx = 10) {
    const rect = manualCropCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return -1;
    let best = -1;
    let bestDist = radiusPx;
    draftCropPoints.forEach((p, idx) => {
        const dx = (p.x - normPt.x) * rect.width;
        const dy = (p.y - normPt.y) * rect.height;
        const d = Math.hypot(dx, dy);
        if (d <= bestDist) {
            bestDist = d;
            best = idx;
        }
    });
    return best;
}

function findSegmentNear(normPt, radiusPx = 7) {
    if (draftCropPoints.length < 2) return null;
    const rect = manualCropCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const px = normPt.x * rect.width;
    const py = normPt.y * rect.height;
    const count = draftCropPoints.length >= 3 ? draftCropPoints.length : draftCropPoints.length - 1;
    let best = null;
    let bestDist = radiusPx;

    for (let i = 0; i < count; i++) {
        const a = draftCropPoints[i];
        const b = draftCropPoints[(i + 1) % draftCropPoints.length];
        const ax = a.x * rect.width, ay = a.y * rect.height;
        const bx = b.x * rect.width, by = b.y * rect.height;
        const abx = bx - ax, aby = by - ay;
        const len2 = abx * abx + aby * aby;
        if (len2 === 0) continue;
        const t = Math.max(0.05, Math.min(0.95, ((px - ax) * abx + (py - ay) * aby) / len2));
        const projX = ax + t * abx;
        const projY = ay + t * aby;
        const d = Math.hypot(px - projX, py - projY);
        if (d <= bestDist) {
            bestDist = d;
            best = { index: i + 1, pt: { x: projX / rect.width, y: projY / rect.height } };
        }
    }
    return best;
}

function drawManualCropEditor() {
    if (!cropTargetClip || !cropWorkingCanvas) return;
    const w = manualCropCanvas.width;
    const h = manualCropCanvas.height;
    const img = cropWorkingCanvas;

    mcCtx.clearRect(0, 0, w, h);

    if (draftCropPoints.length >= 3) {
        if (!invertCropArea) {
            // Modo normal: lo de afuera se atenúa, lo de adentro queda nítido
            mcCtx.save();
            mcCtx.globalAlpha = 0.35;
            mcCtx.drawImage(img, 0, 0, w, h);
            mcCtx.restore();

            mcCtx.save();
            mcCtx.beginPath();
            draftCropPoints.forEach((p, idx) => {
                if (idx === 0) mcCtx.moveTo(p.x * w, p.y * h);
                else mcCtx.lineTo(p.x * w, p.y * h);
            });
            mcCtx.closePath();
            mcCtx.clip();
            mcCtx.drawImage(img, 0, 0, w, h);
            mcCtx.restore();
        } else {
            // Modo invertido: se conserva lo de afuera y se muestra el interior como zona a eliminar
            mcCtx.drawImage(img, 0, 0, w, h);

            mcCtx.save();
            mcCtx.beginPath();
            draftCropPoints.forEach((p, idx) => {
                if (idx === 0) mcCtx.moveTo(p.x * w, p.y * h);
                else mcCtx.lineTo(p.x * w, p.y * h);
            });
            mcCtx.closePath();
            mcCtx.clip();
            mcCtx.clearRect(0, 0, w, h);
            mcCtx.globalAlpha = 0.25;
            mcCtx.drawImage(img, 0, 0, w, h);
            mcCtx.fillStyle = 'rgba(255, 77, 77, 0.22)';
            mcCtx.fillRect(0, 0, w, h);
            mcCtx.restore();
        }
    } else {
        mcCtx.drawImage(img, 0, 0, w, h);
    }

    // Trazado y nodos
    if (draftCropPoints.length > 0) {
        const invZoom = 1 / Math.max(1, cropZoom);
        mcCtx.save();
        mcCtx.strokeStyle = invertCropArea ? '#ff4d4d' : '#38b6ff';
        mcCtx.lineWidth = Math.max(1.5, (w / 450) * invZoom);
        mcCtx.beginPath();
        draftCropPoints.forEach((p, idx) => {
            if (idx === 0) mcCtx.moveTo(p.x * w, p.y * h);
            else mcCtx.lineTo(p.x * w, p.y * h);
        });
        if (draftCropPoints.length >= 3) {
            mcCtx.closePath();
        } else if (pointerNormPos) {
            mcCtx.lineTo(pointerNormPos.x * w, pointerNormPos.y * h);
        }
        mcCtx.stroke();

        if (draftCropPoints.length >= 3 && hoverPointIdx === -1 && hoverInsertIdx !== -1 && hoverInsertPt) {
            const r = Math.max(3, (w / 220) * invZoom);
            mcCtx.fillStyle = invertCropArea ? '#ff4d4d' : '#38b6ff';
            mcCtx.beginPath();
            mcCtx.arc(hoverInsertPt.x * w, hoverInsertPt.y * h, r, 0, Math.PI * 2);
            mcCtx.fill();
        }

        const nodeSize = Math.max(5, Math.round((w / 130) * invZoom));
        draftCropPoints.forEach((p, idx) => {
            const px = p.x * w;
            const py = p.y * h;
            const isFirst = idx === 0;
            const isHovered = idx === hoverPointIdx;
            mcCtx.fillStyle = isHovered ? '#ffffff' : (isFirst ? '#7dff9b' : (invertCropArea ? '#ff4d4d' : '#38b6ff'));
            mcCtx.strokeStyle = '#000000';
            mcCtx.lineWidth = Math.max(1, nodeSize / 5);
            mcCtx.fillRect(px - nodeSize / 2, py - nodeSize / 2, nodeSize, nodeSize);
            mcCtx.strokeRect(px - nodeSize / 2, py - nodeSize / 2, nodeSize, nodeSize);
        });
        mcCtx.restore();
    }
}

manualCropStage.addEventListener('pointerdown', (e) => {
    if (!cropTargetClip) return;

    // Clic derecho (e.button === 2) para mover (pan) la imagen sin hacer zoom ni marcar puntos
    if (e.button === 2) {
        e.preventDefault();
        isPanningCrop = true;
        panStartClientX = e.clientX;
        panStartClientY = e.clientY;
        panOriginX = cropPanX;
        panOriginY = cropPanY;
        manualCropCanvas.style.cursor = 'grabbing';
        manualCropStage.setPointerCapture(e.pointerId);
        return;
    }

    if (e.target !== manualCropCanvas || e.button !== 0) return;
    e.preventDefault();
    const norm = eventToNormCoords(e);
    const hitIdx = findPointNear(norm, 12);

    if (hitIdx !== -1) {
        draggingPointIdx = hitIdx;
        manualCropStage.setPointerCapture(e.pointerId);
    } else if (hoverInsertIdx !== -1 && hoverInsertPt) {
        draftCropPoints.splice(hoverInsertIdx, 0, { ...hoverInsertPt });
        draggingPointIdx = hoverInsertIdx;
        hoverInsertIdx = -1;
        manualCropStage.setPointerCapture(e.pointerId);
    } else {
        draftCropPoints.push(norm);
        draggingPointIdx = draftCropPoints.length - 1;
        manualCropStage.setPointerCapture(e.pointerId);
    }
    drawManualCropEditor();
});

manualCropStage.addEventListener('pointermove', (e) => {
    if (!cropTargetClip) return;

    if (isPanningCrop) {
        cropPanX = panOriginX + (e.clientX - panStartClientX);
        cropPanY = panOriginY + (e.clientY - panStartClientY);
        applyCropCanvasTransform();
        return;
    }

    const norm = eventToNormCoords(e);
    pointerNormPos = norm;

    if (draggingPointIdx !== -1) {
        draftCropPoints[draggingPointIdx] = norm;
        manualCropCanvas.style.cursor = 'grabbing';
        drawManualCropEditor();
        return;
    }

    hoverPointIdx = findPointNear(norm, 12);
    if (hoverPointIdx !== -1) {
        hoverInsertIdx = -1;
        hoverInsertPt = null;
        manualCropCanvas.style.cursor = 'grab';
    } else {
        const seg = findSegmentNear(norm, 8);
        if (seg && draftCropPoints.length >= 3) {
            hoverInsertIdx = seg.index;
            hoverInsertPt = seg.pt;
            manualCropCanvas.style.cursor = 'copy';
        } else {
            hoverInsertIdx = -1;
            hoverInsertPt = null;
            manualCropCanvas.style.cursor = 'crosshair';
        }
    }
    drawManualCropEditor();
});

manualCropStage.addEventListener('pointerup', (e) => {
    if (isPanningCrop) {
        isPanningCrop = false;
        try { manualCropStage.releasePointerCapture(e.pointerId); } catch (_) {}
        manualCropCanvas.style.cursor = 'crosshair';
    }
    if (draggingPointIdx !== -1) {
        draggingPointIdx = -1;
        try { manualCropStage.releasePointerCapture(e.pointerId); } catch (_) {}
        drawManualCropEditor();
    }
});

manualCropStage.addEventListener('contextmenu', (e) => e.preventDefault());

cropUndoPointBtn.addEventListener('click', () => {
    if (draftCropPoints.length > 0) {
        draftCropPoints.pop();
        drawManualCropEditor();
    }
});

cropClearPointsBtn.addEventListener('click', () => {
    draftCropPoints = [];
    drawManualCropEditor();
});

cropCancelBtn.addEventListener('click', closeManualCropModal);

cropAcceptBtn.addEventListener('click', () => {
    if (!cropTargetClip || !cropWorkingCanvas) return;

    const nw = cropTargetClip.image.naturalWidth;
    const nh = cropTargetClip.image.naturalHeight;

    if (draftCropPoints.length >= 3) {
        const newCv = document.createElement('canvas');
        newCv.width = nw;
        newCv.height = nh;
        const ctx = newCv.getContext('2d');
        ctx.clearRect(0, 0, nw, nh);

        if (!invertCropArea) {
            // Normal: conserva lo que está DENTRO del polígono
            ctx.save();
            ctx.beginPath();
            draftCropPoints.forEach((p, idx) => {
                const px = p.x * nw;
                const py = p.y * nh;
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.clip();
            ctx.drawImage(cropWorkingCanvas, 0, 0, nw, nh);
            ctx.restore();
        } else {
            // Invertido: conserva toda la imagen y borra (recorta) lo que está DENTRO del polígono
            ctx.drawImage(cropWorkingCanvas, 0, 0, nw, nh);
            ctx.save();
            ctx.globalCompositeOperation = 'destination-out';
            ctx.beginPath();
            draftCropPoints.forEach((p, idx) => {
                const px = p.x * nw;
                const py = p.y * nh;
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        cropTargetClip.croppedCanvas = newCv;
    } else {
        cropTargetClip.croppedCanvas = cropWorkingCanvas;
    }

    updateClipBadge(cropTargetClip);
    drawClipFilmstrip(cropTargetClip, true);
    commit();
    refreshPreview();
    closeManualCropModal();
});

document.addEventListener('keydown', (e) => {
    if (manualCropModal.classList.contains('hidden')) return;
    e.stopPropagation();
    if (e.key === 'Escape') {
        e.preventDefault();
        closeManualCropModal();
    } else if (e.key === 'Enter') {
        e.preventDefault();
        cropAcceptBtn.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        cropUndoPointBtn.click();
    }
}, true);

// =====================================================================
//  Copiar y pegar imágenes recortadas y textos en una fila nueva
// =====================================================================
function cloneCanvasElement(srcCanvas) {
    if (!srcCanvas) return null;
    const copy = document.createElement('canvas');
    copy.width = srcCanvas.width;
    copy.height = srcCanvas.height;
    copy.getContext('2d').drawImage(srcCanvas, 0, 0);
    return copy;
}

/**
 * Duplica un clip de imagen (conservando su recorte manual y efectos) o de texto
 * en una nueva pista superior en el mismo instante de tiempo.
 */
function duplicateClipToNewRow(clip) {
    if (!clip || !currentProjectId || trimBusy || exporting) return;
    if (clip.type !== 'image' && clip.type !== 'text') return;

    const project = currentProject();
    const isText = clip.type === 'text';

    const copy = {
        id: `${isText ? 'text' : 'image'}_${Date.now()}_${++clipSeq}`,
        type: clip.type,
        name: clip.name,
        url: clip.url,
        image: clip.image || null,
        video: null,
        duration: clip.duration,
        aspect: clip.aspect,
        source: null,
        srcStart: 0,
        start: clip.start,
        chroma: clip.chroma || 'none',
        chromaManual: !!clip.chromaManual,
        filterType: clip.filterType || 'none',
        intensity: clip.intensity ?? 100,
        adjustments: getClipAdjustments(clip),
        tf: clip.tf ? { ...clip.tf } : null,
        cropMaskSaved: clip.cropMaskSaved
            ? clip.cropMaskSaved.map(poly => poly.map(p => ({ ...p })))
            : null,
        croppedCanvas: clip.croppedCanvas ? cloneCanvasElement(clip.croppedCanvas) : null,
        muted: !!clip.muted,
        locked: false,
        el: null,
        thumbs: null,
        thumbCtx: null,
        thumbKey: '',
        disposed: false,
        badge: null
    };

    if (isText && clip.txt) {
        copy.txt = { ...clip.txt };
        copy.textCanvas = null;
        copy.textKey = '';
        copy.textSS = clip.textSS || TEXT_SS;
    }

    project.clips[copy.id] = copy;

    // Crear una fila nueva arriba y heredar si la fila original tenía desplazamiento habilitado
    const newRow = createRowElement(true);
    const sourceRow = clip.el && clip.el.parentElement;
    if (sourceRow && sourceRow.classList.contains('movable')) {
        newRow.classList.add('movable');
    }

    placeClip(newRow, copy);
    drawClipFilmstrip(copy, true);
    fitTimeline();
    commit();
    refreshPreview();
}

// =====================================================================
//  CONFIGURACIÓN AVANZADA DE AUDIO (Menú estilo Color, DSP Web Audio,
//  Fundidos, Velocidad/Tono individual, Zona de audio, Copiar/Pegar y
//  Medidor visual en el oscilograma)
// =====================================================================
let audioZoneMode = false;
let copiedAudioSettings = null;

const AUDIO_FX_DEFAULTS = Object.freeze({
    preset: 'none',
    fadeIn: 0,
    fadeOut: 0,
    fadeCurve: 'smooth',        // 'linear' | 'smooth' | 'sharp'
    crossfade: 0,               // segundos de fundido cruzado con clips adyacentes en la misma fila
    gain: 100,                  // 0% a 200% (+6 dB; se combina con boostDb hasta +12 dB)
    boostDb: 0,                 // 0 a +12 dB extra
    normalizeTarget: 0,         // 0 = apagado, >0 = pico objetivo % (ej. 95%)
    compressorOn: false,
    compThreshold: -18,         // dB (-60..0)
    compRatio: 4,               // 1..20
    limiterOn: true,
    noiseGateThreshold: -60,    // -60 dB = apagado; hasta -10 dB
    eqLow: 0,                   // -18 a +18 dB (200 Hz)
    eqMid: 0,                   // -18 a +18 dB (1200 Hz)
    eqHigh: 0,                  // -18 a +18 dB (4500 Hz)
    highPassFreq: 20,           // 20 Hz = apagado; hasta 1000 Hz
    lowPassFreq: 20000,         // 20000 Hz = apagado; hasta 800 Hz
    reverbMix: 0,               // 0..100%
    reverbSize: 'room',         // 'room' | 'hall' | 'plate'
    delayTime: 0.25,            // 0.05..1.0 s
    delayFeedback: 35,          // 0..85%
    delayMix: 0,                // 0..100%
    pan: 0,                     // -100 (Izq) a +100 (Der)
    clipSpeed: 1,               // 0.25 a 4.0 individual del clip
    pitchSemitones: 0,          // -12 a +12 semitonos
    pitchLinked: false,         // true = afinación ligada a la velocidad (preservesPitch = false)
    showEnvelope: true          // Medidor visual en el oscilograma
});

const AUDIO_PRESET_MAP = {
    none: {},
    clear_voice: {
        highPassFreq: 95,
        lowPassFreq: 16000,
        eqLow: -3,
        eqMid: 4,
        eqHigh: 5,
        compressorOn: true,
        compThreshold: -20,
        compRatio: 4,
        limiterOn: true,
        noiseGateThreshold: -45
    },
    radio_phone: {
        highPassFreq: 380,
        lowPassFreq: 3200,
        eqLow: -12,
        eqMid: 8,
        eqHigh: -10,
        compressorOn: true,
        compThreshold: -24,
        compRatio: 8,
        limiterOn: true
    },
    cinema_bass: {
        highPassFreq: 25,
        lowPassFreq: 18000,
        eqLow: 9,
        eqMid: -2,
        eqHigh: 2,
        compressorOn: true,
        compThreshold: -16,
        compRatio: 3,
        reverbMix: 18,
        reverbSize: 'hall'
    },
    distant_ambient: {
        highPassFreq: 160,
        lowPassFreq: 5500,
        eqLow: -4,
        eqMid: -2,
        eqHigh: -7,
        reverbMix: 55,
        reverbSize: 'hall',
        delayTime: 0.32,
        delayFeedback: 30,
        delayMix: 22
    },
    submarine_muffled: {
        highPassFreq: 30,
        lowPassFreq: 950,
        eqLow: 7,
        eqMid: -6,
        eqHigh: -16,
        reverbMix: 42,
        reverbSize: 'plate',
        delayTime: 0.18,
        delayFeedback: 40,
        delayMix: 20
    }
};

function getClipAudioFx(clip) {
    const raw = (clip && clip.audioFx) ? clip.audioFx : {};
    const baseGain = clip && clip.volume != null ? Math.round(clip.volume * 100) : 100;
    return {
        ...AUDIO_FX_DEFAULTS,
        gain: baseGain,
        ...raw
    };
}

function cloneAudioFx(fx) {
    return { ...AUDIO_FX_DEFAULTS, ...(fx || {}) };
}

function hasCustomAudioFx(clip) {
    if (!clip || !clip.audioFx) return false;
    const fx = getClipAudioFx(clip);
    return (
        fx.preset !== 'none' ||
        fx.fadeIn > 0 ||
        fx.fadeOut > 0 ||
        fx.crossfade > 0 ||
        fx.gain !== 100 ||
        fx.boostDb > 0 ||
        fx.normalizeTarget > 0 ||
        fx.compressorOn ||
        fx.noiseGateThreshold > -60 ||
        fx.eqLow !== 0 ||
        fx.eqMid !== 0 ||
        fx.eqHigh !== 0 ||
        fx.highPassFreq > 20 ||
        fx.lowPassFreq < 20000 ||
        fx.reverbMix > 0 ||
        fx.delayMix > 0 ||
        fx.pan !== 0 ||
        fx.clipSpeed !== 1 ||
        fx.pitchSemitones !== 0
    );
}

// --- 1. Integración en el menú contextual de audio (clic derecho -> Configurar) ---
(function patchAudioContextMenu() {
    if (!audioMenu) return;
    const firstItem = audioMenu.firstElementChild;
    const configItem = document.createElement('div');
    configItem.className = 'context-menu-item';
    configItem.dataset.action = 'configure-audio';
    configItem.textContent = 'Configurar';

    const zoneItem = document.createElement('div');
    zoneItem.className = 'context-menu-item';
    zoneItem.dataset.action = 'audio-zone-mode';
    zoneItem.textContent = 'Zona de audio';

    const copyItem = document.createElement('div');
    copyItem.className = 'context-menu-item';
    copyItem.dataset.action = 'copy-audio-fx';
    copyItem.textContent = 'Copiar ajustes de audio';

    const pasteItem = document.createElement('div');
    pasteItem.className = 'context-menu-item';
    pasteItem.dataset.action = 'paste-audio-fx';
    pasteItem.textContent = 'Pegar ajustes de audio';

    const sep = document.createElement('div');
    sep.className = 'context-menu-separator';

    if (firstItem) {
        audioMenu.insertBefore(configItem, firstItem);
        audioMenu.insertBefore(zoneItem, firstItem);
        audioMenu.insertBefore(copyItem, firstItem);
        audioMenu.insertBefore(pasteItem, firstItem);
        audioMenu.insertBefore(sep, firstItem);
    } else {
        audioMenu.append(configItem, zoneItem, copyItem, pasteItem, sep);
    }

    audioMenu.addEventListener('click', (e) => {
        const item = e.target.closest('.context-menu-item');
        if (!item || !clipTarget || item.classList.contains('disabled')) return;
        const action = item.dataset.action;
        if (action === 'configure-audio') {
            openAudioConfigPopup(clipTarget, item);
        } else if (action === 'audio-zone-mode') {
            toggleAudioZoneMode();
        } else if (action === 'copy-audio-fx') {
            copyAudioSettingsFromClip(clipTarget);
        } else if (action === 'paste-audio-fx') {
            pasteAudioSettingsToClip(clipTarget);
        }
    });
})();

const _origShowAudioContextMenu = showAudioContextMenu;
showAudioContextMenu = function(x, y, clip) {
    _origShowAudioContextMenu(x, y, clip);
    const zoneOpt = audioMenu.querySelector('[data-action="audio-zone-mode"]');
    if (zoneOpt) zoneOpt.textContent = audioZoneMode ? 'Salir de Zona de audio' : 'Zona de audio';
    const pasteOpt = audioMenu.querySelector('[data-action="paste-audio-fx"]');
    if (pasteOpt) {
        pasteOpt.classList.toggle('disabled', !!clip.locked || !copiedAudioSettings);
    }
};

function copyAudioSettingsFromClip(clip) {
    if (!clip) return;
    copiedAudioSettings = cloneAudioFx(getClipAudioFx(clip));
}

function pasteAudioSettingsToClip(clip) {
    if (!clip || clip.locked || !copiedAudioSettings) return;
    clip.audioFx = cloneAudioFx(copiedAudioSettings);
    clip.volume = Math.min(2, Math.max(0, clip.audioFx.gain / 100));
    if (clip.baseDuration && clip.audioFx.clipSpeed) {
        clip.duration = Math.max(0.1, clip.baseDuration / clip.audioFx.clipSpeed);
        layoutClip(clip);
        fitTimeline();
    }
    applyAudioDspParams(clip);
    updateClipBadge(clip);
    drawClipFilmstrip(clip, true);
    commit();
    syncClips();
}

// --- 2. Panel flotante "Configurar" (idéntico en diseño al panel de Color) ---
const audioConfigPopup = document.createElement('div');
audioConfigPopup.className = 'audio-popup hidden';
audioConfigPopup.innerHTML = `
    <div class="audio-popup-header">
        <div class="filter-section-title" style="margin:0;">Preajustes rápidos de audio</div>
        <div class="audio-popup-actions">
            <button type="button" id="audioCopyFxBtn" class="audio-mini-btn" title="Copiar ajustes de este clip">Copiar</button>
            <button type="button" id="audioPasteFxBtn" class="audio-mini-btn" title="Pegar ajustes copiados">Pegar</button>
            <button type="button" id="audioResetFxBtn" class="audio-mini-btn" title="Restablecer valores por defecto">Reset</button>
        </div>
    </div>
    <select class="filter-select" id="audioPresetSelect">
        <option value="none">Sin preajuste (Personalizado)</option>
        <option value="clear_voice">Voz clara</option>
        <option value="radio_phone">Radio / Teléfono</option>
        <option value="cinema_bass">Cine / Grave</option>
        <option value="distant_ambient">Ambiente lejano</option>
        <option value="submarine_muffled">Submarino / Amortiguado</option>
    </select>

    <div class="adjustment-divider"></div>

    <div class="adjustment-panel" id="audioConfigControls">
        <!-- Fundidos y Transiciones -->
        <section class="adjustment-group">
            <div class="adjustment-heading">Fundidos y Crossfade</div>
            <label class="adjustment-row">
                <span class="adjustment-name">Fade in (entrada)</span>
                <input class="adjustment-slider" data-afx="fadeIn" type="range" min="0" max="10" step="0.1" value="0">
                <output class="adjustment-value" data-afx-val="fadeIn">0.0 s</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Fade out (salida)</span>
                <input class="adjustment-slider" data-afx="fadeOut" type="range" min="0" max="10" step="0.1" value="0">
                <output class="adjustment-value" data-afx-val="fadeOut">0.0 s</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Fundido cruzado</span>
                <input class="adjustment-slider" data-afx="crossfade" type="range" min="0" max="5" step="0.1" value="0">
                <output class="adjustment-value" data-afx-val="crossfade">0.0 s</output>
            </label>
            <div class="adjustment-row" style="grid-template-columns: 104px 1fr;">
                <span class="adjustment-name">Curva del fundido</span>
                <select class="filter-select" id="audioFadeCurveSelect">
                    <option value="linear">Lineal</option>
                    <option value="smooth">Suave (Curva S)</option>
                    <option value="sharp">Marcada (Exponencial)</option>
                </select>
            </div>
        </section>

        <!-- Volumen, Ganancia, Normalización y Dinámica -->
        <section class="adjustment-group">
            <div class="adjustment-heading">Ganancia y Dinámica</div>
            <label class="adjustment-row">
                <span class="adjustment-name">Ganancia / Boost</span>
                <input class="adjustment-slider" data-afx="gain" type="range" min="0" max="200" step="1" value="100">
                <output class="adjustment-value" data-afx-val="gain">100%</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Boost extra (+dB)</span>
                <input class="adjustment-slider" data-afx="boostDb" type="range" min="0" max="12" step="0.5" value="0">
                <output class="adjustment-value" data-afx-val="boostDb">+0.0 dB</output>
            </label>
            <div class="adjustment-row" style="grid-template-columns: 104px 1fr;">
                <span class="adjustment-name">Normalización</span>
                <button type="button" id="audioNormalizeBtn" class="audio-mini-btn">Auto-nivelar pico (95%)</button>
            </div>
            <label class="audio-checkbox-row">
                <span>Compresor (nivelar picos/suaves)</span>
                <input type="checkbox" id="audioCompCheck">
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Umbral compresor</span>
                <input class="adjustment-slider" data-afx="compThreshold" type="range" min="-50" max="0" step="1" value="-18">
                <output class="adjustment-value" data-afx-val="compThreshold">-18 dB</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Ratio compresor</span>
                <input class="adjustment-slider" data-afx="compRatio" type="range" min="1" max="20" step="0.5" value="4">
                <output class="adjustment-value" data-afx-val="compRatio">4.0:1</output>
            </label>
            <label class="audio-checkbox-row">
                <span>Limitador de techo (anti-saturación)</span>
                <input type="checkbox" id="audioLimiterCheck" checked>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Puerta de ruido</span>
                <input class="adjustment-slider" data-afx="noiseGateThreshold" type="range" min="-60" max="-10" step="1" value="-60">
                <output class="adjustment-value" data-afx-val="noiseGateThreshold">Off</output>
            </label>
        </section>

        <!-- Ecualizador de 3 bandas y Filtros de corte -->
        <section class="adjustment-group">
            <div class="adjustment-heading">Ecualizador y Filtros de Corte</div>
            <label class="adjustment-row">
                <span class="adjustment-name">Graves (Low)</span>
                <input class="adjustment-slider" data-afx="eqLow" type="range" min="-18" max="18" step="0.5" value="0">
                <output class="adjustment-value" data-afx-val="eqLow">0 dB</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Medios (Mid)</span>
                <input class="adjustment-slider" data-afx="eqMid" type="range" min="-18" max="18" step="0.5" value="0">
                <output class="adjustment-value" data-afx-val="eqMid">0 dB</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Agudos (High)</span>
                <input class="adjustment-slider" data-afx="eqHigh" type="range" min="-18" max="18" step="0.5" value="0">
                <output class="adjustment-value" data-afx-val="eqHigh">0 dB</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Paso alto (HPF)</span>
                <input class="adjustment-slider" data-afx="highPassFreq" type="range" min="20" max="1000" step="5" value="20">
                <output class="adjustment-value" data-afx-val="highPassFreq">Off</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Paso bajo (LPF)</span>
                <input class="adjustment-slider" data-afx="lowPassFreq" type="range" min="800" max="20000" step="100" value="20000">
                <output class="adjustment-value" data-afx-val="lowPassFreq">Off</output>
            </label>
        </section>

        <!-- Espacio, Reverb, Eco / Delay y Panorama -->
        <section class="adjustment-group">
            <div class="adjustment-heading">Espacio, Reverb, Eco y Panorama</div>
            <label class="adjustment-row">
                <span class="adjustment-name">Reverberación</span>
                <input class="adjustment-slider" data-afx="reverbMix" type="range" min="0" max="100" step="1" value="0">
                <output class="adjustment-value" data-afx-val="reverbMix">0%</output>
            </label>
            <div class="adjustment-row" style="grid-template-columns: 104px 1fr;">
                <span class="adjustment-name">Tipo de sala</span>
                <select class="filter-select" id="audioReverbSizeSelect">
                    <option value="room">Habitación pequeña</option>
                    <option value="hall">Sala grande / Auditorio</option>
                    <option value="plate">Eco suave (Plate)</option>
                </select>
            </div>
            <label class="adjustment-row">
                <span class="adjustment-name">Eco / Delay (Mix)</span>
                <input class="adjustment-slider" data-afx="delayMix" type="range" min="0" max="100" step="1" value="0">
                <output class="adjustment-value" data-afx-val="delayMix">0%</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Tiempo de eco</span>
                <input class="adjustment-slider" data-afx="delayTime" type="range" min="0.05" max="1.0" step="0.05" value="0.25">
                <output class="adjustment-value" data-afx-val="delayTime">0.25 s</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Repeticiones</span>
                <input class="adjustment-slider" data-afx="delayFeedback" type="range" min="0" max="85" step="1" value="35">
                <output class="adjustment-value" data-afx-val="delayFeedback">35%</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Panorama (L / R)</span>
                <input class="adjustment-slider" data-afx="pan" type="range" min="-100" max="100" step="1" value="0">
                <output class="adjustment-value" data-afx-val="pan">Centro</output>
            </label>
        </section>

        <!-- Velocidad individual, Tono / Pitch y Medidor visual -->
        <section class="adjustment-group">
            <div class="adjustment-heading">Velocidad, Tono y Oscilograma</div>
            <label class="adjustment-row">
                <span class="adjustment-name">Velocidad del clip</span>
                <input class="adjustment-slider" data-afx="clipSpeed" type="range" min="0.25" max="3.0" step="0.05" value="1">
                <output class="adjustment-value" data-afx-val="clipSpeed">x1.00</output>
            </label>
            <label class="adjustment-row">
                <span class="adjustment-name">Tono / Pitch</span>
                <input class="adjustment-slider" data-afx="pitchSemitones" type="range" min="-12" max="12" step="1" value="0">
                <output class="adjustment-value" data-afx-val="pitchSemitones">0 st</output>
            </label>
            <label class="audio-checkbox-row">
                <span>Ligar afinación a velocidad (efecto cinta)</span>
                <input type="checkbox" id="audioPitchLinkedCheck">
            </label>
            <label class="audio-checkbox-row">
                <span>Medidor visual de ganancia/fundidos en onda</span>
                <input type="checkbox" id="audioEnvelopeCheck" checked>
            </label>
        </section>
    </div>
`;
document.body.appendChild(audioConfigPopup);

const audioPresetSelect = document.getElementById('audioPresetSelect');
const audioFadeCurveSelect = document.getElementById('audioFadeCurveSelect');
const audioReverbSizeSelect = document.getElementById('audioReverbSizeSelect');
const audioCompCheck = document.getElementById('audioCompCheck');
const audioLimiterCheck = document.getElementById('audioLimiterCheck');
const audioPitchLinkedCheck = document.getElementById('audioPitchLinkedCheck');
const audioEnvelopeCheck = document.getElementById('audioEnvelopeCheck');
const audioNormalizeBtn = document.getElementById('audioNormalizeBtn');
const audioCopyFxBtn = document.getElementById('audioCopyFxBtn');
const audioPasteFxBtn = document.getElementById('audioPasteFxBtn');
const audioResetFxBtn = document.getElementById('audioResetFxBtn');

let audioConfigTarget = null;
let audioConfigBatch = null;
let audioConfigBefore = '';

function getAudioConfigTargets() {
    if (audioConfigBatch && audioConfigBatch.length) return audioConfigBatch;
    return audioConfigTarget ? [audioConfigTarget] : [];
}

function formatAfxValue(key, val) {
    if (key === 'fadeIn' || key === 'fadeOut' || key === 'crossfade' || key === 'delayTime') return `${Number(val).toFixed(2)} s`;
    if (key === 'gain' || key === 'reverbMix' || key === 'delayMix' || key === 'delayFeedback') return `${Math.round(val)}%`;
    if (key === 'boostDb') return `+${Number(val).toFixed(1)} dB`;
    if (key === 'compThreshold') return `${Math.round(val)} dB`;
    if (key === 'compRatio') return `${Number(val).toFixed(1)}:1`;
    if (key === 'noiseGateThreshold') return Number(val) <= -60 ? 'Off' : `${Math.round(val)} dB`;
    if (key === 'eqLow' || key === 'eqMid' || key === 'eqHigh') return `${val > 0 ? '+' : ''}${Number(val).toFixed(1)} dB`;
    if (key === 'highPassFreq') return Number(val) <= 20 ? 'Off' : `${Math.round(val)} Hz`;
    if (key === 'lowPassFreq') return Number(val) >= 20000 ? 'Off' : `${Math.round(val)} Hz`;
    if (key === 'pan') {
        const n = Math.round(val);
        if (n === 0) return 'Centro';
        return n < 0 ? `L ${Math.abs(n)}%` : `R ${n}%`;
    }
    if (key === 'clipSpeed') return `x${Number(val).toFixed(2)}`;
    if (key === 'pitchSemitones') return `${val > 0 ? '+' : ''}${Math.round(val)} st`;
    return String(val);
}

function syncAudioConfigControls(clip) {
    const fx = getClipAudioFx(clip);
    audioPresetSelect.value = fx.preset || 'none';
    audioFadeCurveSelect.value = fx.fadeCurve || 'smooth';
    audioReverbSizeSelect.value = fx.reverbSize || 'room';
    audioCompCheck.checked = !!fx.compressorOn;
    audioLimiterCheck.checked = fx.limiterOn !== false;
    audioPitchLinkedCheck.checked = !!fx.pitchLinked;
    audioEnvelopeCheck.checked = fx.showEnvelope !== false;
    audioPasteFxBtn.disabled = !copiedAudioSettings;

    audioConfigPopup.querySelectorAll('[data-afx]').forEach(input => {
        const key = input.dataset.afx;
        const val = fx[key] ?? AUDIO_FX_DEFAULTS[key];
        input.value = val;
        const out = audioConfigPopup.querySelector(`[data-afx-val="${key}"]`);
        if (out) out.textContent = formatAfxValue(key, val);
    });
}

function openAudioConfigPopup(clip, anchorEl, batchClips = null) {
    if (!clip || clip.locked) return;
    ensureAudioGraph();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

    audioConfigTarget = clip;
    audioConfigBatch = Array.isArray(batchClips) && batchClips.length ? batchClips : null;
    clip.audioFx = getClipAudioFx(clip);
    if (!clip.baseDuration) clip.baseDuration = clip.duration * (clip.audioFx.clipSpeed || 1);
    audioConfigBefore = JSON.stringify(clip.audioFx);

    syncAudioConfigControls(clip);

    const r = anchorEl.getBoundingClientRect();
    audioConfigPopup.classList.remove('hidden');
    const w = audioConfigPopup.offsetWidth;
    const h = audioConfigPopup.offsetHeight;
    audioConfigPopup.style.left = `${Math.max(8, Math.min(r.right + 10, window.innerWidth - w - 8))}px`;
    audioConfigPopup.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - h - 8))}px`;
}

function closeAudioConfigPopup() {
    if (audioConfigPopup.classList.contains('hidden')) return;
    audioConfigPopup.classList.add('hidden');
    const wasBatch = !!audioConfigBatch;
    if (audioConfigTarget) {
        if (wasBatch || JSON.stringify(getClipAudioFx(audioConfigTarget)) !== audioConfigBefore) {
            commit();
        }
    }
    audioConfigTarget = null;
    audioConfigBatch = null;
}

document.addEventListener('pointerdown', (e) => {
    if (!audioConfigPopup.classList.contains('hidden') &&
        !audioConfigPopup.contains(e.target) &&
        !e.target.closest('.context-menu')) {
        closeAudioConfigPopup();
    }
}, true);

audioConfigPopup.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeAudioConfigPopup(); }
});

function updateTargetsAudioFx(mutator) {
    const targets = getAudioConfigTargets();
    if (!targets.length) return;
    targets.forEach(c => {
        c.audioFx = getClipAudioFx(c);
        if (!c.baseDuration) c.baseDuration = c.duration * (c.audioFx.clipSpeed || 1);
        mutator(c.audioFx, c);
        c.volume = Math.min(2, Math.max(0, c.audioFx.gain / 100));
        applyAudioDspParams(c);
        updateClipBadge(c);
        drawClipFilmstrip(c, true);
    });
    syncClips();
}

audioPresetSelect.addEventListener('change', () => {
    const presetKey = audioPresetSelect.value;
    const presetValues = AUDIO_PRESET_MAP[presetKey] || {};
    updateTargetsAudioFx((fx) => {
        const keepFades = {
            fadeIn: fx.fadeIn,
            fadeOut: fx.fadeOut,
            fadeCurve: fx.fadeCurve,
            crossfade: fx.crossfade,
            clipSpeed: fx.clipSpeed,
            showEnvelope: fx.showEnvelope
        };
        Object.assign(fx, AUDIO_FX_DEFAULTS, keepFades, presetValues, { preset: presetKey });
    });
    if (audioConfigTarget) syncAudioConfigControls(audioConfigTarget);
});

audioConfigPopup.addEventListener('input', (e) => {
    const slider = e.target.closest('[data-afx]');
    if (!slider) return;
    const key = slider.dataset.afx;
    const val = parseFloat(slider.value);
    const out = audioConfigPopup.querySelector(`[data-afx-val="${key}"]`);
    if (out) out.textContent = formatAfxValue(key, val);

    updateTargetsAudioFx((fx, clip) => {
        fx[key] = val;
        if (key === 'clipSpeed') {
            const newDur = Math.max(0.1, clip.baseDuration / val);
            clip.duration = newDur;
            layoutClip(clip);
            fitTimeline();
        }
    });
});

audioFadeCurveSelect.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.fadeCurve = audioFadeCurveSelect.value; });
});
audioReverbSizeSelect.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.reverbSize = audioReverbSizeSelect.value; });
});
audioCompCheck.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.compressorOn = audioCompCheck.checked; });
});
audioLimiterCheck.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.limiterOn = audioLimiterCheck.checked; });
});
audioPitchLinkedCheck.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.pitchLinked = audioPitchLinkedCheck.checked; });
});
audioEnvelopeCheck.addEventListener('change', () => {
    updateTargetsAudioFx((fx) => { fx.showEnvelope = audioEnvelopeCheck.checked; });
});

// Normalización automática calculada desde los picos reales del fragmento
audioNormalizeBtn.addEventListener('click', async () => {
    const targets = getAudioConfigTargets();
    if (!targets.length) return;
    for (const c of targets) {
        if (c.source && !c.source.peaks && !c.source.peaksBusy) {
            await buildAudioPeaks(c.source);
        }
        let maxPeak = 0;
        if (c.source && c.source.peaks) {
            const peaks = c.source.peaks;
            const i0 = Math.max(0, Math.floor(c.srcStart * PEAKS_PER_SEC));
            const i1 = Math.min(peaks.length / 2, Math.ceil((c.srcStart + c.duration) * PEAKS_PER_SEC));
            for (let i = i0; i < i1; i++) {
                maxPeak = Math.max(maxPeak, Math.abs(peaks[i * 2]), Math.abs(peaks[i * 2 + 1]));
            }
        }
        const neededGain = maxPeak > 0.005 ? Math.min(200, Math.round((0.95 / maxPeak) * 100)) : 130;
        const extraDb = maxPeak > 0.005 && (0.95 / maxPeak) > 2
            ? Math.min(12, Math.round(20 * Math.log10((0.95 / maxPeak) / 2) * 2) / 2)
            : 0;
        c.audioFx = getClipAudioFx(c);
        c.audioFx.gain = neededGain;
        c.audioFx.boostDb = extraDb;
        c.audioFx.normalizeTarget = 95;
        c.audioFx.limiterOn = true;
        c.volume = neededGain / 100;
        applyAudioDspParams(c);
        updateClipBadge(c);
        drawClipFilmstrip(c, true);
    }
    if (audioConfigTarget) syncAudioConfigControls(audioConfigTarget);
    syncClips();
});

audioCopyFxBtn.addEventListener('click', () => {
    if (!audioConfigTarget) return;
    copyAudioSettingsFromClip(audioConfigTarget);
    audioPasteFxBtn.disabled = false;
});

audioPasteFxBtn.addEventListener('click', () => {
    const targets = getAudioConfigTargets();
    if (!targets.length || !copiedAudioSettings) return;
    targets.forEach(c => pasteAudioSettingsToClip(c));
    if (audioConfigTarget) syncAudioConfigControls(audioConfigTarget);
});

audioResetFxBtn.addEventListener('click', () => {
    updateTargetsAudioFx((fx, clip) => {
        Object.assign(fx, AUDIO_FX_DEFAULTS);
        if (clip.baseDuration) {
            clip.duration = clip.baseDuration;
            layoutClip(clip);
            fitTimeline();
        }
    });
    if (audioConfigTarget) syncAudioConfigControls(audioConfigTarget);
});

// --- 3. Cadena DSP Web Audio en tiempo real (EQ, Filtros, Compresor, Limitador, Reverb, Delay, Pan) ---
const reverbImpulseCache = {};

function getReverbImpulse(ctx, size) {
    const key = `${ctx.sampleRate}_${size}`;
    if (reverbImpulseCache[key]) return reverbImpulseCache[key];
    const duration = size === 'hall' ? 2.4 : size === 'plate' ? 1.4 : 0.75;
    const decay = size === 'hall' ? 2.2 : size === 'plate' ? 3.0 : 3.8;
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
        }
    }
    reverbImpulseCache[key] = buf;
    return buf;
}

const _origEnsureAudioGraph = ensureAudioGraph;
ensureAudioGraph = function() {
    _origEnsureAudioGraph();
    if (!audioCtx || !speakerGain || !currentProjectId) return;

    for (const clip of Object.values(currentProject().clips)) {
        if (clip.type === 'image' || clip.type === 'text' || !clip.video || !clip.audioSource || !clip.gainNode) continue;
        if (clip.dsp) {
            applyAudioDspParams(clip);
            continue;
        }

        try {
            clip.audioSource.disconnect();
        } catch (e) {}

        const hpf = audioCtx.createBiquadFilter();
        hpf.type = 'highpass';

        const lpf = audioCtx.createBiquadFilter();
        lpf.type = 'lowpass';

        const eqLow = audioCtx.createBiquadFilter();
        eqLow.type = 'lowshelf';
        eqLow.frequency.value = 200;

        const eqMid = audioCtx.createBiquadFilter();
        eqMid.type = 'peaking';
        eqMid.frequency.value = 1200;
        eqMid.Q.value = 1.0;

        const eqHigh = audioCtx.createBiquadFilter();
        eqHigh.type = 'highshelf';
        eqHigh.frequency.value = 4500;

        const compressor = audioCtx.createDynamicsCompressor();
        const limiter = audioCtx.createDynamicsCompressor();
        limiter.threshold.value = -1.0;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.05;

        const dryGain = audioCtx.createGain();
        const convolver = audioCtx.createConvolver();
        const reverbGain = audioCtx.createGain();

        const delayNode = audioCtx.createDelay(2.0);
        const delayFeedback = audioCtx.createGain();
        const delayWet = audioCtx.createGain();

        const panner = audioCtx.createStereoPanner ? audioCtx.createStereoPanner() : null;

        // Cadena serial principal: Source -> HPF -> LPF -> EQ Low -> EQ Mid -> EQ High -> Compressor -> Limiter
        clip.audioSource.connect(hpf);
        hpf.connect(lpf);
        lpf.connect(eqLow);
        eqLow.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(compressor);
        compressor.connect(limiter);

        // Envíos paralelos: Dry + Reverb + Delay -> Panner -> gainNode (volumen/fades)
        const postSum = panner || clip.gainNode;
        limiter.connect(dryGain);
        dryGain.connect(postSum);

        limiter.connect(convolver);
        convolver.connect(reverbGain);
        reverbGain.connect(postSum);

        limiter.connect(delayNode);
        delayNode.connect(delayFeedback);
        delayFeedback.connect(delayNode);
        delayNode.connect(delayWet);
        delayWet.connect(postSum);

        if (panner) panner.connect(clip.gainNode);

        clip.dsp = {
            hpf, lpf, eqLow, eqMid, eqHigh,
            compressor, limiter,
            dryGain, convolver, reverbGain, reverbSize: '',
            delayNode, delayFeedback, delayWet,
            panner
        };

        applyAudioDspParams(clip);
    }
};

function applyAudioDspParams(clip) {
    if (!clip || !clip.dsp || !audioCtx) return;
    const fx = getClipAudioFx(clip);
    const d = clip.dsp;

    d.hpf.frequency.value = Math.max(20, fx.highPassFreq);
    d.lpf.frequency.value = Math.min(20000, fx.lowPassFreq);
    d.eqLow.gain.value = fx.eqLow;
    d.eqMid.gain.value = fx.eqMid;
    d.eqHigh.gain.value = fx.eqHigh;

    if (fx.compressorOn) {
        d.compressor.threshold.value = fx.compThreshold;
        d.compressor.ratio.value = fx.compRatio;
        d.compressor.knee.value = 12;
        d.compressor.attack.value = 0.01;
        d.compressor.release.value = 0.15;
    } else {
        d.compressor.threshold.value = 0;
        d.compressor.ratio.value = 1;
    }

    if (fx.limiterOn !== false) {
        d.limiter.threshold.value = -1.0;
        d.limiter.ratio.value = 20;
    } else {
        d.limiter.threshold.value = 0;
        d.limiter.ratio.value = 1;
    }

    if (fx.reverbMix > 0) {
        if (d.reverbSize !== fx.reverbSize) {
            d.convolver.buffer = getReverbImpulse(audioCtx, fx.reverbSize || 'room');
            d.reverbSize = fx.reverbSize || 'room';
        }
        d.reverbGain.gain.value = (fx.reverbMix / 100) * 0.85;
    } else {
        d.reverbGain.gain.value = 0;
    }

    d.delayNode.delayTime.value = Math.max(0.01, Math.min(2.0, fx.delayTime));
    d.delayFeedback.gain.value = Math.max(0, Math.min(0.85, fx.delayFeedback / 100));
    d.delayWet.gain.value = fx.delayMix > 0 ? (fx.delayMix / 100) * 0.75 : 0;

    if (d.panner) {
        d.panner.pan.value = Math.max(-1, Math.min(1, fx.pan / 100));
    }
}

// Cálculo dinámico de envolvente: Fade In, Fade Out, Curva, Crossfade automático y Puerta de ruido
function applyFadeCurve(t, mode) {
    t = Math.max(0, Math.min(1, t));
    if (mode === 'linear') return t;
    if (mode === 'sharp') return t * t * t;
    return t * t * (3 - 2 * t); // 'smooth' (curva S)
}

/**
 * Calcula la ganancia instantánea de un clip de audio combinando ganancia base, boost en dB,
 * curvas de Fade In / Fade Out, fundido cruzado (Crossfade) y puerta de ruido.
 */
function computeClipEnvelopeGain(clip, localT) {
    const fx = getClipAudioFx(clip);
    const baseGain = (fx.gain / 100) * Math.pow(10, (fx.boostDb || 0) / 20);
    let env = 1.0;

    // Fade in
    if (fx.fadeIn > 0 && localT < fx.fadeIn) {
        env *= applyFadeCurve(localT / fx.fadeIn, fx.fadeCurve);
    }

    // Fade out
    const rem = clip.duration - localT;
    if (fx.fadeOut > 0 && rem < fx.fadeOut) {
        env *= applyFadeCurve(rem / fx.fadeOut, fx.fadeCurve);
    }

    // Fundido cruzado (Crossfade) con clips adyacentes o solapados en la misma fila
    if (fx.crossfade > 0 && clip.el && clip.el.parentElement) {
        const siblings = clipsInRow(clip.el.parentElement, clip);
        for (const other of siblings) {
            // Si otro clip termina justo donde empieza este
            if (Math.abs((other.start + other.duration) - clip.start) <= 0.15 && localT < fx.crossfade) {
                env *= applyFadeCurve(localT / fx.crossfade, 'smooth');
            }
            // Si otro clip empieza justo donde termina este
            if (Math.abs(other.start - (clip.start + clip.duration)) <= 0.15 && rem < fx.crossfade) {
                env *= applyFadeCurve(rem / fx.crossfade, 'smooth');
            }
        }
    }

    // Puerta de ruido (Noise gate) basada en los picos analizados del fragmento
    if (fx.noiseGateThreshold > -60 && clip.source && clip.source.peaks) {
        const peaks = clip.source.peaks;
        const srcPos = (clip.srcStart || 0) + localT;
        const idx = Math.floor(srcPos * PEAKS_PER_SEC);
        if (idx >= 0 && idx * 2 + 1 < peaks.length) {
            const pk = Math.max(Math.abs(peaks[idx * 2]), Math.abs(peaks[idx * 2 + 1]));
            const db = pk > 0.00001 ? 20 * Math.log10(pk) : -100;
            if (db < fx.noiseGateThreshold) {
                env *= 0.04; // Atenúa respiraciones o zumbido de fondo en pausas
            }
        }
    }

    return baseGain * env;
}

// Sobrescribe syncClips para aplicar envolventes, velocidad individual y pitch en tiempo real
const _origSyncClips = syncClips;
syncClips = function() {
    if (!currentProjectId) return;
    if (hasCustomAnyAudioFx() && !audioCtx) {
        ensureAudioGraph();
    }
    _origSyncClips();

    for (const clip of Object.values(currentProject().clips)) {
        if (clip.type === 'image' || clip.type === 'text' || !clip.video) continue;
        if (!clip.el || !clip.el.isConnected) continue;

        const v = clip.video;
        const row = clip.el.parentElement;
        const local = clock.t - clip.start;
        const active = local >= 0 && local < clip.duration;
        if (!active) continue;

        const fx = getClipAudioFx(clip);
        const clipSpd = fx.clipSpeed || 1;
        const pitchFactor = Math.pow(2, (fx.pitchSemitones || 0) / 12);

        // Velocidad individual combinada con velocidad global del proyecto
        const targetRate = playbackSpeed * clipSpd * (fx.pitchLinked ? 1 : (fx.pitchSemitones !== 0 ? pitchFactor : 1));
        const clampedRate = Math.min(4, Math.max(0.25, targetRate));
        if (Math.abs(v.playbackRate - clampedRate) > 0.001) v.playbackRate = clampedRate;

        // Control de afinación (preservesPitch)
        const wantPreserve = !fx.pitchLinked && fx.pitchSemitones === 0;
        if ('preservesPitch' in v && v.preservesPitch !== wantPreserve) v.preservesPitch = wantPreserve;
        if ('webkitPreservesPitch' in v && v.webkitPreservesPitch !== wantPreserve) v.webkitPreservesPitch = wantPreserve;

        // Re-sincronizar posición interna del archivo teniendo en cuenta la velocidad individual del clip
        const srcT = (clip.srcStart || 0) + local * clipSpd;
        const tol = (exporting ? 0.6 : DRIFT_TOLERANCE) * Math.max(1, clampedRate);
        if (clock.playing) {
            if (Math.abs(v.currentTime - srcT) > tol) v.currentTime = srcT;
        } else {
            if (Math.abs(v.currentTime - srcT) > 0.03) v.currentTime = srcT;
        }

        // Aplicar ganancia calculada con Fade In/Out, Crossfade, Boost y Noise Gate
        const silent = clip.muted || (row && row.classList.contains('muted'));
        const dynamicGain = silent ? 0 : computeClipEnvelopeGain(clip, local);

        if (clip.gainNode) {
            if (Math.abs(clip.gainNode.gain.value - dynamicGain) > 0.001) {
                clip.gainNode.gain.value = dynamicGain;
            }
        } else {
            const fallbackVol = Math.min(1, Math.max(0, masterVolume * dynamicGain));
            if (Math.abs(v.volume - fallbackVol) > 0.005) v.volume = fallbackVol;
        }
    }
};

function hasCustomAnyAudioFx() {
    if (!currentProjectId || !projects[currentProjectId]) return false;
    return Object.values(projects[currentProjectId].clips).some(hasCustomAudioFx);
}

// --- 4. Medidor visual en el oscilograma (línea de ganancia y curvas de Fade In / Fade Out) ---
const _origDrawAudioWaveform = drawAudioWaveform;
drawAudioWaveform = function(clip, force = false) {
    const fx = getClipAudioFx(clip);
    const fxSig = JSON.stringify(fx);
    const changedFx = clip._lastAudioFxSig !== fxSig;
    clip._lastAudioFxSig = fxSig;

    _origDrawAudioWaveform(clip, force || changedFx);

    const cv = clip.thumbs;
    const ctx = clip.thumbCtx;
    if (!cv || !ctx || fx.showEnvelope === false) return;

    const w = cv.width;
    const H = cv.height;
    if (w < 4 || H < 4) return;

    // Dibujar línea envolvente de ganancia y fundidos sobre el oscilograma
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;

    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let x = 0; x <= w; x += 2) {
        const t = (x / w) * clip.duration;
        const g = computeClipEnvelopeGain(clip, t);
        // Escala visual: 100% = mitad superior (0.45 * H), 200%+ = techo superior
        const norm = Math.min(1, g / 2.2);
        const y = Math.round(H - 3 - norm * (H - 8));
        ctx.lineTo(x, y);
    }
    ctx.lineTo(w, H);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
        const t = (x / w) * clip.duration;
        const g = computeClipEnvelopeGain(clip, t);
        const norm = Math.min(1, g / 2.2);
        const y = Math.round(H - 3 - norm * (H - 8));
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
};

// Actualizar etiquetas (badges) de los clips de audio con los efectos activos
const _origUpdateClipBadge = updateClipBadge;
updateClipBadge = function(clip) {
    _origUpdateClipBadge(clip);
    if (clip.type !== 'audio') return;
    const fx = getClipAudioFx(clip);
    const extra = [];
    if (fx.preset && fx.preset !== 'none') extra.push(`FX: ${fx.preset}`);
    if (fx.gain !== 100 || fx.boostDb > 0) extra.push(`Gan. ${fx.gain}%${fx.boostDb > 0 ? ` +${fx.boostDb}dB` : ''}`);
    if (fx.fadeIn > 0 || fx.fadeOut > 0) extra.push(`Fade ${fx.fadeIn}s/${fx.fadeOut}s`);
    if (fx.clipSpeed !== 1) extra.push(`x${fx.clipSpeed.toFixed(2)}`);
    if (fx.pitchSemitones !== 0) extra.push(`${fx.pitchSemitones > 0 ? '+' : ''}${fx.pitchSemitones}st`);
    if (fx.pan !== 0) extra.push(fx.pan < 0 ? `L${Math.abs(fx.pan)}` : `R${fx.pan}`);
    if (extra.length) {
        clip.badge.textContent = clip.badge.textContent
            ? `${clip.badge.textContent} · ${extra.join(' · ')}`
            : extra.join(' · ');
    }
};

// --- 5. Zona de audio (análogo a Modo color: arrastrar tramo para aislar y configurar) ---
const AUDIO_ZONE_HINT = 'ZONA DE AUDIO · arrastra un tramo sobre la línea de tiempo para aislar y configurar ese fragmento · Esc para salir';

const audioZoneSelection = document.createElement('div');
audioZoneSelection.className = 'audio-zone-selection';
const audioZoneSelectionLabel = document.createElement('span');
audioZoneSelectionLabel.className = 'audio-zone-selection-label';
audioZoneSelection.appendChild(audioZoneSelectionLabel);
timelineEl.appendChild(audioZoneSelection);

const audioZoneBanner = document.createElement('div');
audioZoneBanner.className = 'audio-zone-banner hidden';
document.body.appendChild(audioZoneBanner);

let audioZoneDrag = null;

function enterAudioZoneMode() {
    if (!currentProjectId || exporting || audioZoneMode) return;
    exitTrimMode();
    exitFilterMode();
    pause();
    hideMenus();
    audioZoneMode = true;
    document.body.classList.add('audio-zone-mode');
    audioZoneBanner.textContent = AUDIO_ZONE_HINT;
    audioZoneBanner.classList.remove('hidden');
}

function exitAudioZoneMode() {
    if (!audioZoneMode) return;
    endAudioZoneDrag();
    audioZoneMode = false;
    document.body.classList.remove('audio-zone-mode');
    audioZoneBanner.classList.add('hidden');
}

function toggleAudioZoneMode() {
    if (audioZoneMode) exitAudioZoneMode(); else enterAudioZoneMode();
}

function updateAudioZoneSelection() {
    const d = audioZoneDrag;
    if (!d) return;
    const tl = timelineEl.getBoundingClientRect();
    const cx = d.lastX - tl.left;
    const cy = d.lastY - tl.top;
    const maxT = timelineSeconds();
    const toTime = (x) => snapTime(Math.min(maxT, Math.max(0, (x - 1) / PX_PER_SEC)));

    const a = toTime(Math.min(d.x0, cx));
    const b = toTime(Math.max(d.x0, cx));
    const rows = trimRowsBetween(d.y0, cy, tl.top);
    d.t0 = a;
    d.t1 = b;
    d.rows = rows;

    if (!rows.length) {
        audioZoneSelection.style.display = 'none';
        return;
    }
    const top = rows[0].getBoundingClientRect().top - tl.top;
    const bottom = rows[rows.length - 1].getBoundingClientRect().bottom - tl.top;
    audioZoneSelection.style.display = 'block';
    audioZoneSelection.style.left = `${a * PX_PER_SEC + 1}px`;
    audioZoneSelection.style.width = `${Math.max(0, (b - a) * PX_PER_SEC)}px`;
    audioZoneSelection.style.top = `${top}px`;
    audioZoneSelection.style.height = `${bottom - top}px`;
    audioZoneSelectionLabel.textContent = `Audio · ${(b - a).toFixed(1)} s`;
}

function onAudioZoneMove(ev) {
    if (!audioZoneDrag) return;
    audioZoneDrag.lastX = ev.clientX;
    audioZoneDrag.lastY = ev.clientY;
    updateAudioZoneSelection();
}
function onAudioZoneScroll() { updateAudioZoneSelection(); }
function onAudioZoneUp(ev) {
    const d = audioZoneDrag;
    if (!d) return;
    d.lastX = ev.clientX;
    d.lastY = ev.clientY;
    updateAudioZoneSelection();
    const { t0, t1, rows } = d;
    endAudioZoneDrag();
    if (t1 - t0 >= MIN_TRIM && rows.length) applyAudioZoneRegion(t0, t1, rows);
}
function endAudioZoneDrag() {
    window.removeEventListener('pointermove', onAudioZoneMove);
    window.removeEventListener('pointerup', onAudioZoneUp);
    window.removeEventListener('pointercancel', endAudioZoneDrag);
    window.removeEventListener('scroll', onAudioZoneScroll, true);
    audioZoneDrag = null;
    audioZoneSelection.style.display = 'none';
}

timelineEl.addEventListener('pointerdown', (e) => {
    if (!audioZoneMode || trimBusy || exporting || !currentProjectId || e.button !== 0) return;
    const tl = timelineEl.getBoundingClientRect();
    const y0 = e.clientY - tl.top;
    if (!trimRowsBetween(y0, y0, tl.top).length) return;

    e.preventDefault();
    hideMenus();
    endAudioZoneDrag();
    audioZoneDrag = { x0: e.clientX - tl.left, y0, lastX: e.clientX, lastY: e.clientY, t0: 0, t1: 0, rows: [] };

    window.addEventListener('pointermove', onAudioZoneMove);
    window.addEventListener('pointerup', onAudioZoneUp);
    window.addEventListener('pointercancel', endAudioZoneDrag);
    window.addEventListener('scroll', onAudioZoneScroll, true);
    updateAudioZoneSelection();
});

function planRowAudioZoneSplit(row, t0, t1) {
    const plan = [];
    for (const el of Array.from(row.children)) {
        const clip = el._clip;
        if (!clip || clip.type !== 'audio') continue;

        const s = clip.start;
        const e = clip.start + clip.duration;
        if (e <= t0 + EPS || s >= t1 - EPS) continue;

        const cutA = Math.max(s, t0);
        const cutB = Math.min(e, t1);
        if (cutB - cutA < MIN_TRIM - EPS) continue;

        const hasLeft = cutA > s + EPS;
        const hasRight = cutB < e - EPS;
        const spd = getClipAudioFx(clip).clipSpeed || 1;

        const segments = [];
        if (hasLeft) {
            segments.push({
                role: 'left',
                part: { start: s, srcStart: clip.srcStart, duration: cutA - s }
            });
        }
        segments.push({
            role: 'target',
            part: { start: cutA, srcStart: clip.srcStart + (cutA - s) * spd, duration: cutB - cutA }
        });
        if (hasRight) {
            segments.push({
                role: 'right',
                part: { start: cutB, srcStart: clip.srcStart + (cutB - s) * spd, duration: e - cutB }
            });
        }
        plan.push({ clip, segments });
    }
    return plan;
}

async function applyAudioZoneRegion(t0, t1, rows) {
    if (trimBusy || !currentProjectId) return;
    const projectId = currentProjectId;
    const project = currentProject();

    const plans = [];
    for (const row of rows) {
        if (row.classList.contains('locked')) continue;
        const plan = planRowAudioZoneSplit(row, t0, t1);
        if (!plan.length) continue;
        if (plan.some(p => p.clip.locked)) continue;
        plans.push({ row, plan });
    }
    if (!plans.length) return;

    trimBusy = true;
    renderFrozen = true;
    audioZoneBanner.textContent = 'Aislando zona de audio… un momento';

    const created = [];
    const targetClips = [];
    let applied = false;

    try {
        for (const { plan } of plans) {
            for (const item of plan) {
                for (let idx = 0; idx < item.segments.length; idx++) {
                    const seg = item.segments[idx];
                    if (idx === 0) {
                        seg.clipObj = item.clip;
                    } else {
                        const audioEl = await openClipVideo(item.clip.url, true);
                        if (!audioEl) throw new Error('No se pudo abrir el audio para la zona');
                        const frag = createFragmentClip(item.clip, audioEl);
                        frag.audioFx = cloneAudioFx(getClipAudioFx(item.clip));
                        seg.clipObj = frag;
                        created.push(frag);
                    }
                    if (seg.role === 'target') targetClips.push(seg.clipObj);
                }
            }
        }
        if (projectId !== currentProjectId) throw new Error('cancelado');

        for (const { row, plan } of plans) {
            for (const item of plan) {
                let anchorEl = item.clip.el;
                for (let idx = 0; idx < item.segments.length; idx++) {
                    const seg = item.segments[idx];
                    const clip = seg.clipObj;
                    setClipSpan(clip, seg.part);
                    clip.baseDuration = clip.duration * (getClipAudioFx(clip).clipSpeed || 1);
                    if (idx === 0) {
                        layoutClip(clip);
                    } else {
                        project.clips[clip.id] = clip;
                        placeClip(row, clip);
                        row.insertBefore(clip.el, anchorEl.nextSibling);
                        anchorEl = clip.el;
                    }
                }
            }
        }
        applied = true;
        ensureAudioGraph();
        commit();
    } catch (err) {
        if (!applied) created.forEach(discardFragment);
        if (err.message !== 'cancelado') {
            console.error(err);
            alert('No se pudo aislar la zona de audio.');
        }
    } finally {
        renderFrozen = false;
        trimBusy = false;
        if (audioZoneMode) audioZoneBanner.textContent = AUDIO_ZONE_HINT;
        if (currentProjectId) refreshPreview();
    }

    if (applied && targetClips.length) {
        exitAudioZoneMode();
        const primary = targetClips[0];
        if (primary && primary.el && primary.el.isConnected) {
            openAudioConfigPopup(primary, primary.el, targetClips);
        }
    }
}

// Salir de Zona de audio con Escape o al cambiar de proyecto
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && audioZoneMode) {
        e.preventDefault();
        exitAudioZoneMode();
    }
});

const _origShowMainView = showMainView;
showMainView = function(pushToHistory = true) {
    exitAudioZoneMode();
    closeAudioConfigPopup();
    _origShowMainView(pushToHistory);
};

// =====================================================================
//  SISTEMA DE ANIMACIONES PARA IMÁGENES Y TEXTOS (ESTILO POWERPOINT)
//  - Clic derecho en una imagen o texto -> "Animaciones"
//  - Categorías: Entrada, Salida y Énfasis + dirección (Izq/Der/Arriba/Abajo)
//  - Velocidad de animación editable por escrito (segundos) + vista previa
//  - Integrado directamente en renderComposite / drawClipLayer (funciona
//    en vista previa, pantalla completa y exportación de video)
// =====================================================================

const ANIM_DEFAULTS = Object.freeze({
    type: 'none',       // 'none' | 'fade_in' | 'manifest' | 'slide_in' | 'zoom_in' | 'bounce_in' | 'wheel_in' | 'fade_out' | 'slide_out' | 'zoom_out' | 'pulse' | 'float' | 'shake' | 'spin_loop'
    direction: 'left',  // 'left' | 'right' | 'up' | 'down'
    duration: 0.8       // Velocidad de animación en segundos (escrito por el usuario)
});

const ANIM_CATALOG = [
    { id: 'none',      cat: 'none',     label: 'Sin animación',          hasDir: false },
    // Entrada
    { id: 'fade_in',   cat: 'entrada',  label: 'Aparecer (Fade In)',     hasDir: false },
    { id: 'manifest',  cat: 'entrada',  label: 'Manifestarse',           hasDir: false },
    { id: 'slide_in',  cat: 'entrada',  label: 'Desplazar desde',        hasDir: true  },
    { id: 'zoom_in',   cat: 'entrada',  label: 'Zoom In (Crecer)',       hasDir: false },
    { id: 'bounce_in', cat: 'entrada',  label: 'Rebote (Bounce)',        hasDir: false },
    { id: 'wheel_in',  cat: 'entrada',  label: 'Rueda / Giro',           hasDir: false },
    // Salida
    { id: 'fade_out',  cat: 'salida',   label: 'Desvanecer (Fade Out)',  hasDir: false },
    { id: 'slide_out', cat: 'salida',   label: 'Desplazar hacia',        hasDir: true  },
    { id: 'zoom_out',  cat: 'salida',   label: 'Zoom Out (Encoger)',     hasDir: false },
    // Énfasis
    { id: 'pulse',     cat: 'enfasis',  label: 'Pulso / Latido',         hasDir: false },
    { id: 'float',     cat: 'enfasis',  label: 'Flotar (Levitar)',       hasDir: false },
    { id: 'shake',     cat: 'enfasis',  label: 'Temblor (Shake)',        hasDir: false },
    { id: 'spin_loop', cat: 'enfasis',  label: 'Girar continuo',         hasDir: false }
];

const ANIM_LABELS_MAP = Object.fromEntries(ANIM_CATALOG.map(a => [a.id, a.label]));
const DIR_LABELS_MAP = { left: 'Izq', right: 'Der', up: 'Arriba', down: 'Abajo' };

function getClipAnimation(clip) {
    const raw = (clip && clip.anim) ? clip.anim : {};
    return {
        ...ANIM_DEFAULTS,
        ...raw
    };
}

function getAnimCatalogItem(type) {
    return ANIM_CATALOG.find(a => a.id === type) || ANIM_CATALOG[0];
}

// --- 1. Integrar "Animaciones" en los menús contextuales de Imagen y Texto ---
(function patchClipAndTextMenusForAnim() {
    if (clipMenu) {
        const animItem = document.createElement('div');
        animItem.className = 'context-menu-item';
        animItem.dataset.action = 'animations';
        animItem.textContent = 'Animaciones';
        const ref = clipMenu.querySelector('[data-action="filter-popup"]') || clipMenu.firstElementChild;
        clipMenu.insertBefore(animItem, ref);

        clipMenu.addEventListener('click', (e) => {
            const item = e.target.closest('.context-menu-item');
            if (!item || !clipTarget || item.classList.contains('disabled')) return;
            if (item.dataset.action === 'animations') {
                openAnimPopup(clipTarget, item);
            }
        });
    }

    if (textMenu) {
        const animItem = document.createElement('div');
        animItem.className = 'context-menu-item';
        animItem.dataset.action = 'animations';
        animItem.textContent = 'Animaciones';
        const ref = textMenu.querySelector('[data-action="filter-mode"]') || textMenu.firstElementChild;
        textMenu.insertBefore(animItem, ref);

        textMenu.addEventListener('click', (e) => {
            const item = e.target.closest('.context-menu-item');
            if (!item || !clipTarget || item.classList.contains('disabled')) return;
            if (item.dataset.action === 'animations') {
                openAnimPopup(clipTarget, item);
            }
        });
    }
})();

// Mostrar "Animaciones" solo cuando el clip es imagen (en videos permanece oculto)
const _origShowClipContextMenuAnim = showClipContextMenu;
showClipContextMenu = function(x, y, clip) {
    _origShowClipContextMenuAnim(x, y, clip);
    const animItem = clipMenu.querySelector('[data-action="animations"]');
    if (animItem) {
        animItem.style.display = clip.type === 'image' ? 'block' : 'none';
    }
};

// --- 2. Panel flotante de Animaciones (estilo PowerPoint) ---
const animPopup = document.createElement('div');
animPopup.className = 'anim-popup hidden';
animPopup.innerHTML = `
    <div class="anim-popup-header">
        <div class="filter-section-title" style="margin:0;">Animaciones</div>
        <button type="button" id="animPreviewBtn" class="audio-mini-btn" title="Reproducir animación desde el inicio del clip">▶ Vista previa</button>
    </div>

    <div class="anim-cat-tabs" id="animCatTabs">
        <button type="button" class="anim-cat-btn active" data-cat="all">Todas</button>
        <button type="button" class="anim-cat-btn" data-cat="entrada">Entrada</button>
        <button type="button" class="anim-cat-btn" data-cat="salida">Salida</button>
        <button type="button" class="anim-cat-btn" data-cat="enfasis">Énfasis</button>
    </div>

    <div class="anim-grid" id="animOptionsGrid"></div>

    <div id="animDirectionRow" class="anim-sub-row hidden">
        <span style="color:#cccccc; font-size:12px;">Dirección:</span>
        <div class="anim-dir-group" id="animDirGroup">
            <button type="button" class="anim-dir-btn" data-dir="left">Izq</button>
            <button type="button" class="anim-dir-btn" data-dir="right">Der</button>
            <button type="button" class="anim-dir-btn" data-dir="up">Arriba</button>
            <button type="button" class="anim-dir-btn" data-dir="down">Abajo</button>
        </div>
    </div>

    <div class="adjustment-divider" style="margin: 4px 0;"></div>

    <div class="anim-sub-row">
        <label for="animSpeedInput" style="color:#cccccc; font-size:12px;">Velocidad (segundos):</label>
        <div style="display:flex; align-items:center; gap:6px;">
            <input type="number" id="animSpeedInput" class="anim-speed-input" min="0.05" max="60" step="0.05" value="0.8">
            <span style="color:#aaaaaa; font-size:12px;">s</span>
        </div>
    </div>
`;
document.body.appendChild(animPopup);

const animCatTabs = document.getElementById('animCatTabs');
const animOptionsGrid = document.getElementById('animOptionsGrid');
const animDirectionRow = document.getElementById('animDirectionRow');
const animDirGroup = document.getElementById('animDirGroup');
const animSpeedInput = document.getElementById('animSpeedInput');
const animPreviewBtn = document.getElementById('animPreviewBtn');

let animTargetClip = null;
let animBeforeState = '';
let animActiveCat = 'all';

function renderAnimGrid() {
    if (!animTargetClip) return;
    const current = getClipAnimation(animTargetClip);
    const filtered = animActiveCat === 'all'
        ? ANIM_CATALOG
        : ANIM_CATALOG.filter(item => item.cat === 'none' || item.cat === animActiveCat);

    animOptionsGrid.innerHTML = filtered.map(item => `
        <button type="button" class="anim-option-btn ${current.type === item.id ? 'active' : ''}" data-anim-id="${item.id}">
            ${item.label}
        </button>
    `).join('');

    const meta = getAnimCatalogItem(current.type);
    animDirectionRow.classList.toggle('hidden', !meta.hasDir);
    animDirGroup.querySelectorAll('.anim-dir-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.dir === (current.direction || 'left'));
    });

    animCatTabs.querySelectorAll('.anim-cat-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.cat === animActiveCat);
    });

    animSpeedInput.value = current.duration;
}

function openAnimPopup(clip, anchorEl) {
    if (!clip || clip.locked || (clip.type !== 'image' && clip.type !== 'text')) return;
    closeFilterPopup();
    closeTextPopup();
    closeAudioConfigPopup();

    animTargetClip = clip;
    clip.anim = getClipAnimation(clip);
    animBeforeState = JSON.stringify(clip.anim);
    animActiveCat = 'all';

    renderAnimGrid();

    const r = anchorEl.getBoundingClientRect();
    animPopup.classList.remove('hidden');
    const w = animPopup.offsetWidth;
    const h = animPopup.offsetHeight;
    animPopup.style.left = `${Math.max(8, Math.min(r.right + 10, window.innerWidth - w - 8))}px`;
    animPopup.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - h - 8))}px`;
}

function closeAnimPopup() {
    if (animPopup.classList.contains('hidden')) return;
    animPopup.classList.add('hidden');
    if (animTargetClip) {
        if (JSON.stringify(getClipAnimation(animTargetClip)) !== animBeforeState) {
            commit();
        }
    }
    animTargetClip = null;
}

document.addEventListener('pointerdown', (e) => {
    if (!animPopup.classList.contains('hidden') &&
        !animPopup.contains(e.target) &&
        !e.target.closest('.context-menu')) {
        closeAnimPopup();
    }
}, true);

animPopup.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeAnimPopup(); }
});

animCatTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.anim-cat-btn');
    if (!btn) return;
    animActiveCat = btn.dataset.cat;
    renderAnimGrid();
});

animOptionsGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('.anim-option-btn');
    if (!btn || !animTargetClip) return;
    animTargetClip.anim = getClipAnimation(animTargetClip);
    animTargetClip.anim.type = btn.dataset.animId;
    renderAnimGrid();
    updateClipBadge(animTargetClip);
    requestRender();
});

animDirGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.anim-dir-btn');
    if (!btn || !animTargetClip) return;
    animTargetClip.anim = getClipAnimation(animTargetClip);
    animTargetClip.anim.direction = btn.dataset.dir;
    renderAnimGrid();
    updateClipBadge(animTargetClip);
    requestRender();
});

animSpeedInput.addEventListener('input', () => {
    if (!animTargetClip) return;
    const val = parseFloat(String(animSpeedInput.value).replace(',', '.'));
    if (isFinite(val) && val >= 0.05) {
        animTargetClip.anim = getClipAnimation(animTargetClip);
        animTargetClip.anim.duration = Math.min(60, Math.max(0.05, Math.round(val * 100) / 100));
        updateClipBadge(animTargetClip);
        requestRender();
    }
});

animSpeedInput.addEventListener('blur', () => {
    if (!animTargetClip) return;
    animSpeedInput.value = getClipAnimation(animTargetClip).duration;
});

animPreviewBtn.addEventListener('click', () => {
    if (!animTargetClip) return;
    const anim = getClipAnimation(animTargetClip);
    const meta = getAnimCatalogItem(anim.type);
    pause();
    if (meta.cat === 'salida') {
        const dur = Math.min(clipDurationSafe(animTargetClip), anim.duration || 0.8);
        clock.t = Math.max(animTargetClip.start, animTargetClip.start + animTargetClip.duration - dur - 0.05);
    } else {
        clock.t = animTargetClip.start;
    }
    updatePlayhead();
    play();
});

function clipDurationSafe(clip) {
    return Math.max(0.05, Number(clip && clip.duration) || 0.05);
}

// --- 3. Matemáticas de animación por fotograma (Entrada, Salida, Énfasis) ---
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInCubic(t) { return t * t * t; }
function easeOutBounce(t) {
    const n1 = 7.5625, d1 = 2.75;
    if (t < 1 / d1) return n1 * t * t;
    if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
    if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
    return n1 * (t -= 2.625 / d1) * t + 0.984375;
}

/**
 * Calcula el desplazamiento, escala, rotación y opacidad instantáneos de una imagen o texto
 * según su animación asignada (Entrada, Salida o Énfasis) y su velocidad en segundos.
 */
function computeClipAnimState(clip, localT, canvasW, canvasH) {
    const state = { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, alpha: 1 };
    if (!clip || (clip.type !== 'image' && clip.type !== 'text')) return state;

    const anim = getClipAnimation(clip);
    if (!anim || anim.type === 'none') return state;

    const speed = Math.max(0.05, Number(anim.duration) || 0.8);
    const clipDur = clipDurationSafe(clip);
    const t = Math.max(0, Math.min(clipDur, localT));

    switch (anim.type) {
        // --- ENTRADAS ---
        case 'fade_in': {
            const p = Math.min(1, t / speed);
            state.alpha = p;
            break;
        }
        case 'manifest': {
            // Manifestarse: aparición suave progresiva con ligera expansión (opuesto a desvanecer)
            const p = easeOutCubic(Math.min(1, t / speed));
            state.alpha = p;
            const s = 0.92 + 0.08 * p;
            state.sx = s;
            state.sy = s;
            break;
        }
        case 'slide_in': {
            const p = easeOutCubic(Math.min(1, t / speed));
            const rem = 1 - p;
            if (anim.direction === 'left') state.dx = -canvasW * rem;
            else if (anim.direction === 'right') state.dx = canvasW * rem;
            else if (anim.direction === 'up') state.dy = -canvasH * rem;
            else if (anim.direction === 'down') state.dy = canvasH * rem;
            break;
        }
        case 'zoom_in': {
            const p = easeOutCubic(Math.min(1, t / speed));
            const s = Math.max(0.001, p);
            state.sx = s;
            state.sy = s;
            state.alpha = Math.min(1, p * 1.4);
            break;
        }
        case 'bounce_in': {
            const p = easeOutBounce(Math.min(1, t / speed));
            const s = Math.max(0.001, p);
            state.sx = s;
            state.sy = s;
            state.alpha = Math.min(1, (t / speed) * 3);
            break;
        }
        case 'wheel_in': {
            const p = easeOutCubic(Math.min(1, t / speed));
            const s = Math.max(0.001, p);
            state.sx = s;
            state.sy = s;
            state.rot = -360 * (1 - p);
            state.alpha = Math.min(1, p * 1.5);
            break;
        }

        // --- SALIDAS ---
        case 'fade_out': {
            const effDur = Math.min(clipDur, speed);
            const startOut = clipDur - effDur;
            if (t > startOut) {
                const p = Math.min(1, (t - startOut) / effDur);
                state.alpha = 1 - p;
            }
            break;
        }
        case 'slide_out': {
            const effDur = Math.min(clipDur, speed);
            const startOut = clipDur - effDur;
            if (t > startOut) {
                const p = easeInCubic(Math.min(1, (t - startOut) / effDur));
                if (anim.direction === 'left') state.dx = -canvasW * p;
                else if (anim.direction === 'right') state.dx = canvasW * p;
                else if (anim.direction === 'up') state.dy = -canvasH * p;
                else if (anim.direction === 'down') state.dy = canvasH * p;
            }
            break;
        }
        case 'zoom_out': {
            const effDur = Math.min(clipDur, speed);
            const startOut = clipDur - effDur;
            if (t > startOut) {
                const p = easeInCubic(Math.min(1, (t - startOut) / effDur));
                const s = Math.max(0.001, 1 - p);
                state.sx = s;
                state.sy = s;
                state.alpha = 1 - p;
            }
            break;
        }

        // --- ÉNFASIS (en bucle usando "speed" como duración de cada ciclo) ---
        case 'pulse': {
            const phase = (t / speed) * Math.PI * 2;
            const s = 1 + 0.12 * Math.sin(phase);
            state.sx = s;
            state.sy = s;
            break;
        }
        case 'float': {
            const phase = (t / speed) * Math.PI * 2;
            state.dy = Math.sin(phase) * (canvasH * 0.04);
            break;
        }
        case 'shake': {
            const phase = (t / speed) * Math.PI * 8;
            state.dx = Math.sin(phase) * (canvasW * 0.022);
            state.rot = Math.sin(phase) * 3.5;
            break;
        }
        case 'spin_loop': {
            state.rot = ((t / speed) * 360) % 360;
            break;
        }
    }

    return state;
}

// --- 4. Integrar animación en el renderizado, serialización, duplicación y badges ---
const _origDrawClipLayerAnim = drawClipLayer;
drawClipLayer = function(ctx, clip, source, fit, canvasW, canvasH) {
    if (!fit || !source) return;
    const anim = getClipAnimation(clip);
    if (!anim || anim.type === 'none') {
        _origDrawClipLayerAnim(ctx, clip, source, fit, canvasW, canvasH);
        return;
    }

    const localT = (typeof clip._previewLocalT === 'number')
        ? clip._previewLocalT
        : (clock.t - clip.start);

    const st = computeClipAnimState(clip, localT, canvasW, canvasH);
    if (st.alpha <= 0.001) return;

    const baseTf = clip.tf || { x: 0, y: 0, r: 0, sx: 1, sy: 1 };
    const tempTf = {
        x: (baseTf.x || 0) + st.dx / canvasW,
        y: (baseTf.y || 0) + st.dy / canvasH,
        r: (baseTf.r || 0) + st.rot,
        sx: (baseTf.sx ?? 1) * st.sx,
        sy: (baseTf.sy ?? 1) * st.sy
    };

    const prevTf = clip.tf;
    clip.tf = tempTf;
    ctx.save();
    ctx.globalAlpha *= Math.max(0, Math.min(1, st.alpha));
    try {
        _origDrawClipLayerAnim(ctx, clip, source, fit, canvasW, canvasH);
    } finally {
        ctx.restore();
        clip.tf = prevTf;
    }
};

// Etiqueta en el clip de la línea de tiempo
const _origUpdateClipBadgeAnim = updateClipBadge;
updateClipBadge = function(clip) {
    _origUpdateClipBadgeAnim(clip);
    if (!clip || (clip.type !== 'image' && clip.type !== 'text')) return;
    const anim = getClipAnimation(clip);
    if (anim && anim.type !== 'none') {
        const meta = getAnimCatalogItem(anim.type);
        const dirTxt = meta.hasDir ? ` (${DIR_LABELS_MAP[anim.direction] || 'Izq'})` : '';
        const animLabel = `Anim: ${meta.label}${dirTxt} · ${anim.duration}s`;
        clip.badge.textContent = clip.badge.textContent
            ? `${clip.badge.textContent} · ${animLabel}`
            : animLabel;
    }
};

// Guardar y restaurar animaciones en Undo/Redo y proyectos
const _origSerializeRowsAnim = serializeRows;
serializeRows = function() {
    const rows = _origSerializeRowsAnim();
    Array.from(rowsContainer.children).forEach((rowEl, rIdx) => {
        const clipEls = Array.from(rowEl.children).filter(el => el._clip);
        clipEls.forEach((el, cIdx) => {
            if (rows[rIdx] && rows[rIdx].clips[cIdx] && el._clip.anim) {
                rows[rIdx].clips[cIdx].anim = { ...el._clip.anim };
            }
        });
    });
    return rows;
};

const _origBuildRowsAnim = buildRows;
buildRows = function(rowsData, project) {
    (rowsData || []).forEach(data => {
        (data.clips || []).forEach(c => {
            const clip = project.clips[c.id];
            if (clip) {
                clip.anim = c.anim ? { ...ANIM_DEFAULTS, ...c.anim } : null;
            }
        });
    });
    _origBuildRowsAnim(rowsData, project);
};

// Conservar la animación al cortar o duplicar un clip
const _origCreateFragmentClipAnim = createFragmentClip;
createFragmentClip = function(parent, video) {
    const frag = _origCreateFragmentClipAnim(parent, video);
    if (parent && parent.anim) frag.anim = { ...parent.anim };
    return frag;
};

const _origDuplicateClipToNewRowAnim = duplicateClipToNewRow;
duplicateClipToNewRow = function(clip) {
    _origDuplicateClipToNewRowAnim(clip);
    if (clip && clip.anim && currentProjectId) {
        const topRow = rowsContainer.firstElementChild;
        const lastEl = topRow && topRow.lastElementChild;
        if (lastEl && lastEl._clip) {
            lastEl._clip.anim = { ...clip.anim };
            updateClipBadge(lastEl._clip);
            refreshPreview();
        }
    }
};


// =====================================================================
//  PUNTO DE EJE (ANCLAJE / PIVOTE) PARA ROTACIÓN Y APARICIÓN
//  - Cada clip de imagen o texto tiene un punto de eje normalizado (px, py)
//    donde (0.5, 0.5) es el centro de la capa y cualquier coordenada
//    (por ejemplo en el centro de la bola de Gyro Zeppeli) define:
//      1. El eje sobre el que gira (Girar continuo, Rueda/Giro, Temblor, rotación manual).
//      2. El punto desde donde crece/aparece o se encoge (Zoom In, Zoom Out,
//         Rebote, Pulso, Manifestarse).
//  - Cómo moverlo:
//      a) En Pantalla Completa: arrastra la mira amarilla (⊕) directamente
//         encima de la bola o el punto exacto donde quieras el eje.
//      b) En el panel "Animaciones": ajusta X% / Y%, usa "Auto-centrar en recorte"
//         (detecta automáticamente el centro de los píxeles visibles si recortaste
//         la bola de Gyro) o "Centrar (50%)".
// =====================================================================

// Detecta el centroide de los píxeles visibles (alfa > 20) de una imagen recortada o texto
/**
 * Analiza los píxeles no transparentes de una imagen recortada o texto para calcular
 * automáticamente su centro geométrico y ubicar allí el punto de eje (pivote).
 */
function detectVisibleCenterNorm(clip) {
    if (!clip) return { px: 0.5, py: 0.5 };
    let src = null;
    if (clip.type === 'image') src = getImageDrawable(clip);
    else if (clip.type === 'text') src = textSurface(clip);
    if (!src) return { px: 0.5, py: 0.5 };

    const sw = src.naturalWidth || src.width || 0;
    const sh = src.naturalHeight || src.height || 0;
    if (!sw || !sh) return { px: 0.5, py: 0.5 };

    const probeW = Math.min(256, sw);
    const probeH = Math.min(256, sh);
    const cv = document.createElement('canvas');
    cv.width = probeW;
    cv.height = probeH;
    const c = cv.getContext('2d', { willReadFrequently: true });
    c.drawImage(src, 0, 0, probeW, probeH);

    let data;
    try {
        data = c.getImageData(0, 0, probeW, probeH).data;
    } catch (e) {
        return { px: 0.5, py: 0.5 };
    }

    let minX = probeW, minY = probeH, maxX = -1, maxY = -1;
    for (let y = 0; y < probeH; y++) {
        for (let x = 0; x < probeW; x++) {
            const a = data[(y * probeW + x) * 4 + 3];
            if (a > 20) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }

    if (maxX < minX || maxY < minY) return { px: 0.5, py: 0.5 };
    return {
        px: Math.round((((minX + maxX + 1) / 2) / probeW) * 1000) / 1000,
        py: Math.round((((minY + maxY + 1) / 2) / probeH) * 1000) / 1000
    };
}

function getClipPivot(clip) {
    const t = clip && clip.tf;
    return {
        px: (t && typeof t.px === 'number' && isFinite(t.px)) ? t.px : 0.5,
        py: (t && typeof t.py === 'number' && isFinite(t.py)) ? t.py : 0.5
    };
}

// Al aceptar un recorte manual de imagen, calcular automáticamente el eje en el centro
// del área recortada (así al recortar la bola de Gyro Zeppeli ya gira sobre su propio eje).
const _origCropAcceptClick = cropAcceptBtn.onclick;
cropAcceptBtn.addEventListener('click', () => {
    // Se ejecuta justo después del listener original que actualiza cropTargetClip.croppedCanvas
    setTimeout(() => {
        const clip = cropTargetClip || selectedClip;
        if (!clip || clip.type !== 'image' || !clip.croppedCanvas) return;
        const center = detectVisibleCenterNorm(clip);
        if (!clip.tf) clip.tf = { x: 0, y: 0, sx: 1, sy: 1, r: 0, px: center.px, py: center.py };
        else {
            clip.tf.px = center.px;
            clip.tf.py = center.py;
        }
        commit();
        refreshPreview();
    }, 0);
});

// --- 1. Mira interactiva del punto de eje en Pantalla Completa ---
const tfPivot = document.createElement('div');
tfPivot.className = 'tf-pivot';
tfPivot.title = 'Arrastra para mover el eje de rotación y aparición';
tfBox.appendChild(tfPivot);

const _origUpdateTransformOverlay = updateTransformOverlay;
updateTransformOverlay = function() {
    _origUpdateTransformOverlay();
    if (tfBox.style.display === 'none' || !selectedClip) return;
    const { px, py } = getClipPivot(selectedClip);
    tfPivot.style.left = `${px * 100}%`;
    tfPivot.style.top = `${py * 100}%`;
};

// Interceptar el arrastre sobre tfPivot en pantalla completa antes de que tfLayer mueva la caja
tfPivot.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || exporting || trimMode || filterMode || trimBusy || !currentProjectId) return;
    if (!isClipEditable(selectedClip)) return;
    e.preventDefault();
    e.stopPropagation();

    const clip = selectedClip;
    const g = clipGeometry(clip);
    if (!g) return;

    const before = clip.tf ? { ...clip.tf } : null;
    if (!clip.tf) clip.tf = { ...TF_IDENTITY, px: 0.5, py: 0.5 };
    if (typeof clip.tf.px !== 'number') clip.tf.px = 0.5;
    if (typeof clip.tf.py !== 'number') clip.tf.py = 0.5;

    const cos = Math.cos(g.rad);
    const sin = Math.sin(g.rad);
    const w = g.hw * 2;
    const h = g.hh * 2;

    const onPivotMove = (ev) => {
        const m = previewMetrics();
        const cxCanvas = (ev.clientX - m.left) / m.k;
        const cyCanvas = (ev.clientY - m.top) / m.k;

        // Convertir coordenadas del lienzo al espacio local sin rotación de la caja
        const dx = cxCanvas - g.cx;
        const dy = cyCanvas - g.cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;

        // Permitir colocar el eje dentro o incluso fuera de la capa (para órbitas)
        const newPx = Math.max(-1, Math.min(2, 0.5 + lx / Math.max(1, w)));
        const newPy = Math.max(-1, Math.min(2, 0.5 + ly / Math.max(1, h)));

        clip.tf.px = Math.round(newPx * 1000) / 1000;
        clip.tf.py = Math.round(newPy * 1000) / 1000;

        updateTransformOverlay();
        if (!animPopup.classList.contains('hidden') && animTargetClip === clip) {
            syncAnimPivotInputs();
        }
        requestRender();
    };

    const onPivotUp = () => {
        window.removeEventListener('pointermove', onPivotMove);
        window.removeEventListener('pointerup', onPivotUp);
        window.removeEventListener('pointercancel', onPivotUp);
        if (!hasTransform(clip.tf)) clip.tf = null;
        if (JSON.stringify(clip.tf) !== JSON.stringify(before)) commit();
        refreshPreview();
    };

    window.addEventListener('pointermove', onPivotMove);
    window.addEventListener('pointerup', onPivotUp);
    window.addEventListener('pointercancel', onPivotUp);
});

// Doble clic en la mira amarilla -> devuelve el eje al centro (50%, 50%)
tfPivot.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isClipEditable(selectedClip) || !selectedClip.tf) return;
    selectedClip.tf.px = 0.5;
    selectedClip.tf.py = 0.5;
    if (!hasTransform(selectedClip.tf)) selectedClip.tf = null;
    commit();
    refreshPreview();
});

// Actualizar hasTransform para tener en cuenta si el eje fue desplazado del centro (0.5, 0.5)
const _origHasTransform = hasTransform;
hasTransform = function(t) {
    if (!t) return false;
    const px = typeof t.px === 'number' ? t.px : 0.5;
    const py = typeof t.py === 'number' ? t.py : 0.5;
    return _origHasTransform(t) || Math.abs(px - 0.5) > 0.0005 || Math.abs(py - 0.5) > 0.0005;
};

// --- 2. Compositor con punto de eje (pivote) exacto ---
// Tanto la rotación/escala manual como TODAS las animaciones (Girar continuo,
// Rueda/Giro, Zoom In, Zoom Out, Rebote, Pulso, Temblor, Manifestarse)
// giran y escalan alrededor de (px, py) manteniendo ese punto fijo en pantalla.
drawClipLayer = function(ctx, clip, source, fit, canvasW, canvasH) {
    if (!fit || !source) return;
    const { x, y, w, h } = fit;
    const anim = getClipAnimation(clip);
    const hasAnim = anim && anim.type !== 'none';

    const localT = (typeof clip._previewLocalT === 'number')
        ? clip._previewLocalT
        : (clock.t - clip.start);

    const st = hasAnim
        ? computeClipAnimState(clip, localT, canvasW, canvasH)
        : { dx: 0, dy: 0, sx: 1, sy: 1, rot: 0, alpha: 1 };

    if (st.alpha <= 0.001) return;

    const baseTf = clip.tf || { x: 0, y: 0, r: 0, sx: 1, sy: 1, px: 0.5, py: 0.5 };
    const px = (typeof baseTf.px === 'number' && isFinite(baseTf.px)) ? baseTf.px : 0.5;
    const py = (typeof baseTf.py === 'number' && isFinite(baseTf.py)) ? baseTf.py : 0.5;

    const totalRot = (baseTf.r || 0) + st.rot;
    const totalSx = (baseTf.sx ?? 1) * st.sx;
    const totalSy = (baseTf.sy ?? 1) * st.sy;
    const totalDx = (baseTf.x || 0) * canvasW + st.dx;
    const totalDy = (baseTf.y || 0) * canvasH + st.dy;

    const moved = Math.abs(totalDx) > 0.001 || Math.abs(totalDy) > 0.001 ||
                  Math.abs(totalRot) > 0.001 || Math.abs(totalSx - 1) > 0.0001 ||
                  Math.abs(totalSy - 1) > 0.0001;
    const keyed = clip.chroma !== 'none';

    if (filterLayerCanvas.width !== canvasW || filterLayerCanvas.height !== canvasH) {
        filterLayerCanvas.width = canvasW;
        filterLayerCanvas.height = canvasH;
        filterLayerCtx = filterLayerCanvas.getContext('2d', { willReadFrequently: true });
    }
    filterLayerCtx.clearRect(0, 0, canvasW, canvasH);

    let layerSource = source;
    if (keyed) {
        sctx.clearRect(0, 0, canvasW, canvasH);
        sctx.drawImage(source, x, y, w, h);
        applyChromaKey(sctx, x, y, w, h, clip.chroma);
        layerSource = scratch;
    }

    if (!moved) {
        if (keyed) filterLayerCtx.drawImage(layerSource, 0, 0, canvasW, canvasH);
        else filterLayerCtx.drawImage(layerSource, x, y, w, h);
    } else {
        // Desplazamiento desde el centro de la caja hasta el punto de eje elegido (px, py)
        const offX = (px - 0.5) * w;
        const offY = (py - 0.5) * h;
        const centerX = x + w / 2 + totalDx;
        const centerY = y + h / 2 + totalDy;

        filterLayerCtx.save();
        // Trasladamos al punto de eje en pantalla, rotamos/escalamos ahí, y volvemos (-offX, -offY)
        filterLayerCtx.translate(centerX + offX, centerY + offY);
        filterLayerCtx.rotate(totalRot * Math.PI / 180);
        filterLayerCtx.scale(totalSx, totalSy);
        filterLayerCtx.translate(-offX, -offY);

        if (keyed) filterLayerCtx.drawImage(layerSource, x, y, w, h, -w / 2, -h / 2, w, h);
        else filterLayerCtx.drawImage(layerSource, -w / 2, -h / 2, w, h);
        filterLayerCtx.restore();
    }

    applyVideoFilters(filterLayerCtx, clip, fit, canvasW, canvasH);
    applyClipAdjustments(filterLayerCtx, clip, fit, canvasW, canvasH);

    ctx.save();
    ctx.globalAlpha *= Math.max(0, Math.min(1, st.alpha));
    ctx.drawImage(filterLayerCanvas, 0, 0);
    ctx.restore();
};

// --- 3. Controles de Punto de Eje dentro del panel "Animaciones" ---
(function addPivotControlsToAnimPopup() {
    const pivotBox = document.createElement('div');
    pivotBox.className = 'anim-pivot-box';
    pivotBox.innerHTML = `
        <div class="anim-pivot-row">
            <span>Eje de rotación / aparición:</span>
            <div class="anim-pivot-inputs">
                <label>X <input type="number" id="animPivotXInput" class="anim-pivot-num" min="-100" max="200" step="1" value="50">%</label>
                <label>Y <input type="number" id="animPivotYInput" class="anim-pivot-num" min="-100" max="200" step="1" value="50">%</label>
            </div>
        </div>
        <div class="anim-pivot-row" style="justify-content:flex-end; gap:6px;">
            <button type="button" id="animAutoPivotBtn" class="audio-mini-btn" title="Detecta el centro del objeto recortado (ej. la bola de Gyro)">Auto-detectar centro</button>
            <button type="button" id="animCenterPivotBtn" class="audio-mini-btn" title="Volver al centro exacto (50%, 50%)">Centrar (50%)</button>
        </div>
        <div style="font-size:11px; color:#999999; line-height:1.3;">
            Tip: en pantalla completa también podés arrastrar la mira amarilla ⊕ directo sobre la imagen.
        </div>
    `;
    animPopup.appendChild(pivotBox);

    const pivotXInput = document.getElementById('animPivotXInput');
    const pivotYInput = document.getElementById('animPivotYInput');
    const autoPivotBtn = document.getElementById('animAutoPivotBtn');
    const centerPivotBtn = document.getElementById('animCenterPivotBtn');

    window.syncAnimPivotInputs = function() {
        if (!animTargetClip) return;
        const { px, py } = getClipPivot(animTargetClip);
        pivotXInput.value = Math.round(px * 1000) / 10;
        pivotYInput.value = Math.round(py * 1000) / 10;
    };

    const applyPivotFromInputs = () => {
        if (!animTargetClip) return;
        const vx = parseFloat(String(pivotXInput.value).replace(',', '.'));
        const vy = parseFloat(String(pivotYInput.value).replace(',', '.'));
        if (!animTargetClip.tf) animTargetClip.tf = { ...TF_IDENTITY, px: 0.5, py: 0.5 };
        if (isFinite(vx)) animTargetClip.tf.px = Math.max(-1, Math.min(2, vx / 100));
        if (isFinite(vy)) animTargetClip.tf.py = Math.max(-1, Math.min(2, vy / 100));
        updateTransformOverlay();
        requestRender();
    };

    pivotXInput.addEventListener('input', applyPivotFromInputs);
    pivotYInput.addEventListener('input', applyPivotFromInputs);

    autoPivotBtn.addEventListener('click', () => {
        if (!animTargetClip) return;
        const c = detectVisibleCenterNorm(animTargetClip);
        if (!animTargetClip.tf) animTargetClip.tf = { ...TF_IDENTITY, px: c.px, py: c.py };
        else {
            animTargetClip.tf.px = c.px;
            animTargetClip.tf.py = c.py;
        }
        syncAnimPivotInputs();
        updateTransformOverlay();
        commit();
        requestRender();
    });

    centerPivotBtn.addEventListener('click', () => {
        if (!animTargetClip) return;
        if (!animTargetClip.tf) animTargetClip.tf = { ...TF_IDENTITY, px: 0.5, py: 0.5 };
        else {
            animTargetClip.tf.px = 0.5;
            animTargetClip.tf.py = 0.5;
        }
        if (!hasTransform(animTargetClip.tf)) animTargetClip.tf = null;
        syncAnimPivotInputs();
        updateTransformOverlay();
        commit();
        requestRender();
    });
})();

const _origOpenAnimPopup = openAnimPopup;
openAnimPopup = function(clip, anchorEl) {
    _origOpenAnimPopup(clip, anchorEl);
    if (window.syncAnimPivotInputs) window.syncAnimPivotInputs();
};

// =====================================================================
//  PERSISTENCIA TOTAL EN INDEXEDDB (Sobrevive al cierre de pestaña / VS Code)
//  Guarda: proyectos, portadas, archivos binarios (video/audio/imagen),
//  recortes manuales (croppedCanvas), filas, tiempos, filtros, ajustes,
//  audio DSP, animaciones, pivotes, formato de aspecto y velocidad.
// =====================================================================
/**
 * Módulo autoejecutable de persistencia total en IndexedDB: intercepta cambios en proyectos,
 * archivos multimedia, recortes manuales y configuraciones para restaurar todo al recargar.
 */
(function initTotalPersistence() {
    const DB_NAME = 'VideoEditorTotalDB_v1';
    const DB_VERSION = 1;
    let dbInstance = null;
    let saveTimer = 0;
    let isRestoring = false;

    // Cache en memoria de Blobs originales indexados por URL de objeto o mediaKey
    const blobByUrl = new Map();
    const mediaKeyByUrl = new Map();

    function openDB() {
        if (dbInstance) return Promise.resolve(dbInstance);
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('state')) {
                    db.createObjectStore('state', { keyPath: 'key' });
                }
                if (!db.objectStoreNames.contains('blobs')) {
                    db.createObjectStore('blobs', { keyPath: 'id' });
                }
            };
            req.onsuccess = () => {
                dbInstance = req.result;
                resolve(dbInstance);
            };
            req.onerror = () => reject(req.error);
        });
    }

    async function dbPut(storeName, value) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(value);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    async function dbGet(storeName, key) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    }

    async function dbDelete(storeName, key) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    }

    async function dbGetAllKeys(storeName) {
        const db = await openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).getAllKeys();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    function canvasToBlob(canvas) {
        return new Promise((resolve) => {
            if (!canvas) { resolve(null); return; }
            canvas.toBlob((blob) => resolve(blob), 'image/png');
        });
    }

    async function ensureBlobFromUrl(url) {
        if (!url) return null;
        if (blobByUrl.has(url)) return blobByUrl.get(url);
        try {
            const res = await fetch(url);
            const blob = await res.blob();
            blobByUrl.set(url, blob);
            return blob;
        } catch (err) {
            console.warn('[Persistencia] No se pudo leer blob desde URL:', err);
            return null;
        }
    }

    // Interceptar URL.createObjectURL para capturar automáticamente cada archivo importado o miniatura
    const _origCreateObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function(obj) {
        const url = _origCreateObjectURL(obj);
        if (obj instanceof Blob) {
            blobByUrl.set(url, obj);
        }
        return url;
    };

    // Serializa el estado completo de un proyecto (incluyendo clips activos y en historial Undo/Redo)
    function serializeProjectSnapshot(proj) {
        const serializedClips = {};
        for (const [cid, c] of Object.entries(proj.clips || {})) {
            serializedClips[cid] = {
                id: c.id,
                type: c.type || 'video',
                name: c.name || 'Sin nombre',
                mediaKey: c.mediaKey || null,
                duration: c.duration,
                baseDuration: c.baseDuration || null,
                aspect: c.aspect || 1,
                srcStart: c.srcStart || 0,
                start: c.start || 0,
                chroma: c.chroma || 'none',
                chromaManual: !!c.chromaManual,
                filterType: c.filterType || 'none',
                intensity: c.intensity ?? 100,
                adjustments: getClipAdjustments(c),
                audioFx: c.audioFx ? cloneAudioFx(c.audioFx) : null,
                anim: c.anim ? { ...c.anim } : null,
                color: c.color || AUDIO_DEFAULT_COLOR,
                muted: !!c.muted,
                volume: c.volume ?? 1,
                locked: !!c.locked,
                tf: c.tf ? { ...c.tf } : null,
                cropMaskSaved: c.cropMaskSaved
                    ? c.cropMaskSaved.map(poly => poly.map(p => ({ ...p })))
                    : null,
                hasCroppedCanvas: !!c.croppedCanvas,
                txt: c.txt ? { ...c.txt } : undefined
            };
        }

        return {
            id: proj.id,
            name: proj.name,
            rowsWidth: proj.rowsWidth || '500px',
            rowsData: proj.rowsData || [],
            speed: proj.speed || 1,
            aspectW: proj.aspectW || 16,
            aspectH: proj.aspectH || 9,
            hasThumb: !!proj.thumbUrl,
            clips: serializedClips
        };
    }

    async function persistAllNow() {
        if (isRestoring) return;
        try {
            if (currentProjectId && projects[currentProjectId]) {
                saveCurrentProjectRows();
                projects[currentProjectId].speed = playbackSpeed;
                projects[currentProjectId].aspectW = currentAspectW;
                projects[currentProjectId].aspectH = currentAspectH;
            }

            const neededBlobIds = new Set();
            const projectsPayload = {};

            for (const [pid, proj] of Object.entries(projects)) {
                // Guardar miniatura del proyecto si existe
                if (proj.thumbUrl) {
                    const thumbBlobId = `thumb_${pid}`;
                    neededBlobIds.add(thumbBlobId);
                    if (!proj._thumbPersisted) {
                        const tBlob = await ensureBlobFromUrl(proj.thumbUrl);
                        if (tBlob) {
                            await dbPut('blobs', { id: thumbBlobId, blob: tBlob, name: 'thumb', type: tBlob.type });
                            proj._thumbPersisted = true;
                        }
                    }
                }

                // Guardar medios binarios y recortes manuales de cada clip
                for (const [cid, c] of Object.entries(proj.clips || {})) {
                    if (c.type !== 'text' && c.url) {
                        let mKey = c.mediaKey || mediaKeyByUrl.get(c.url);
                        if (!mKey) {
                            mKey = `media_${pid}_${cid}`;
                            mediaKeyByUrl.set(c.url, mKey);
                        }
                        c.mediaKey = mKey;
                        neededBlobIds.add(mKey);

                        if (!c._mediaPersisted) {
                            const mBlob = await ensureBlobFromUrl(c.url);
                            if (mBlob) {
                                await dbPut('blobs', { id: mKey, blob: mBlob, name: c.name, type: mBlob.type });
                                c._mediaPersisted = true;
                            }
                        }
                    }

                    if (c.type === 'image' && c.croppedCanvas) {
                        const cropBlobId = `crop_${pid}_${cid}`;
                        neededBlobIds.add(cropBlobId);
                        if (!c._cropPersisted) {
                            const cBlob = await canvasToBlob(c.croppedCanvas);
                            if (cBlob) {
                                await dbPut('blobs', { id: cropBlobId, blob: cBlob, name: `${c.name}_crop.png`, type: 'image/png' });
                                c._cropPersisted = true;
                            }
                        }
                    }
                }

                projectsPayload[pid] = serializeProjectSnapshot(proj);
            }

            await dbPut('state', {
                key: 'workspace',
                projectCount,
                projects: projectsPayload,
                savedAt: Date.now()
            });

            // Limpiar blobs huérfanos de proyectos eliminados
            const existingKeys = await dbGetAllKeys('blobs');
            for (const k of existingKeys) {
                if (!neededBlobIds.has(k)) {
                    await dbDelete('blobs', k);
                }
            }
        } catch (err) {
            console.error('[Persistencia] Error guardando estado completo:', err);
        }
    }

    function schedulePersist(delayMs = 300) {
        if (isRestoring) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            persistAllNow();
        }, delayMs);
    }

    // --- Reconstrucción de tarjetas de proyecto en la vista principal ---
    function createProjectCardDOM(proj) {
        const card = document.createElement('div');
        card.className = 'project-card';

        const box = document.createElement('div');
        box.className = 'project-box';

        if (proj.thumbUrl) {
            const img = document.createElement('img');
            img.className = 'project-thumb';
            img.alt = '';
            img.draggable = false;
            img.src = proj.thumbUrl;
            box.appendChild(img);
        }

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'project-name';
        input.value = proj.name;

        input.addEventListener('input', () => {
            proj.name = input.value;
            schedulePersist(250);
        });

        box.addEventListener('click', () => {
            openProjectView(proj.id, true);
        });

        input.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        box.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showProjectContextMenu(e.clientX, e.clientY, proj.id, card);
        });

        card.appendChild(box);
        card.appendChild(input);
        grid.appendChild(card);
    }

    // --- Reconstrucción de medios desde IndexedDB ---
    function loadImageElementFromUrl(url) {
        return new Promise((resolve) => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = url;
        });
    }

    function loadVideoElementFromUrl(url) {
        return new Promise((resolve) => {
            const video = document.createElement('video');
            video.preload = 'auto';
            video.playsInline = true;
            const timer = setTimeout(() => resolve(null), 20000);
            video.addEventListener('loadeddata', () => {
                clearTimeout(timer);
                attachSeekedRender(video);
                resolve(video);
            }, { once: true });
            video.addEventListener('error', () => {
                clearTimeout(timer);
                resolve(null);
            }, { once: true });
            video.src = url;
        });
    }

    function loadAudioElementFromUrl(url) {
        return new Promise((resolve) => {
            const audio = document.createElement('audio');
            audio.preload = 'auto';
            const timer = setTimeout(() => resolve(null), 15000);
            audio.addEventListener('loadedmetadata', () => {
                clearTimeout(timer);
                resolve(audio);
            }, { once: true });
            audio.addEventListener('error', () => {
                clearTimeout(timer);
                resolve(null);
            }, { once: true });
            audio.src = url;
        });
    }

    async function restoreAllFromDB() {
        isRestoring = true;
        try {
            const saved = await dbGet('state', 'workspace');
            if (!saved || !saved.projects) return;

            projectCount = saved.projectCount || 0;
            const sharedSourcesByMediaKey = new Map();

            for (const [pid, pData] of Object.entries(saved.projects)) {
                let thumbUrl = null;
                if (pData.hasThumb) {
                    const tRec = await dbGet('blobs', `thumb_${pid}`);
                    if (tRec && tRec.blob) {
                        thumbUrl = _origCreateObjectURL(tRec.blob);
                        blobByUrl.set(thumbUrl, tRec.blob);
                    }
                }

                const restoredClips = {};
                const urlByMediaKey = new Map();

                for (const [cid, cData] of Object.entries(pData.clips || {})) {
                    let url = null;
                    if (cData.type !== 'text' && cData.mediaKey) {
                        if (urlByMediaKey.has(cData.mediaKey)) {
                            url = urlByMediaKey.get(cData.mediaKey);
                        } else {
                            const mRec = await dbGet('blobs', cData.mediaKey);
                            if (mRec && mRec.blob) {
                                url = _origCreateObjectURL(mRec.blob);
                                blobByUrl.set(url, mRec.blob);
                                mediaKeyByUrl.set(url, cData.mediaKey);
                                urlByMediaKey.set(cData.mediaKey, url);
                            }
                        }
                        if (!url) continue; // Si falta el binario, se omite este clip
                    }

                    const clip = {
                        id: cData.id,
                        type: cData.type || 'video',
                        name: cData.name,
                        mediaKey: cData.mediaKey || null,
                        url,
                        image: null,
                        video: null,
                        duration: cData.duration,
                        baseDuration: cData.baseDuration || cData.duration,
                        aspect: cData.aspect || 1,
                        source: null,
                        srcStart: cData.srcStart || 0,
                        start: cData.start || 0,
                        chroma: cData.chroma || 'none',
                        chromaManual: !!cData.chromaManual,
                        filterType: cData.filterType || 'none',
                        intensity: cData.intensity ?? 100,
                        adjustments: { ...ADJUSTMENT_DEFAULTS, ...(cData.adjustments || {}) },
                        audioFx: cData.audioFx ? cloneAudioFx(cData.audioFx) : null,
                        anim: cData.anim ? { ...ANIM_DEFAULTS, ...cData.anim } : null,
                        color: cData.color || AUDIO_DEFAULT_COLOR,
                        muted: !!cData.muted,
                        volume: cData.volume ?? 1,
                        locked: !!cData.locked,
                        tf: cData.tf ? { ...cData.tf } : null,
                        cropMaskSaved: cData.cropMaskSaved || null,
                        croppedCanvas: null,
                        txt: cData.txt ? { ...cData.txt } : undefined,
                        textCanvas: null,
                        textKey: '',
                        textSS: TEXT_SS,
                        el: null,
                        thumbs: null,
                        thumbCtx: null,
                        thumbKey: '',
                        disposed: false,
                        badge: null,
                        _mediaPersisted: true,
                        _cropPersisted: true
                    };

                    if (clip.type === 'image') {
                        clip.image = await loadImageElementFromUrl(url);
                        if (!clip.image) continue;
                        if (cData.hasCroppedCanvas) {
                            const cropRec = await dbGet('blobs', `crop_${pid}_${cid}`);
                            if (cropRec && cropRec.blob) {
                                const cropUrl = _origCreateObjectURL(cropRec.blob);
                                const cropImg = await loadImageElementFromUrl(cropUrl);
                                if (cropImg) {
                                    const cv = document.createElement('canvas');
                                    cv.width = cropImg.naturalWidth;
                                    cv.height = cropImg.naturalHeight;
                                    cv.getContext('2d').drawImage(cropImg, 0, 0);
                                    clip.croppedCanvas = cv;
                                }
                                URL.revokeObjectURL(cropUrl);
                            }
                        }
                    } else if (clip.type === 'video') {
                        clip.video = await loadVideoElementFromUrl(url);
                        if (!clip.video) continue;

                        if (sharedSourcesByMediaKey.has(clip.mediaKey)) {
                            clip.source = sharedSourcesByMediaKey.get(clip.mediaKey);
                        } else {
                            const fullDur = clip.video.duration || clip.duration;
                            const asp = clip.video.videoWidth / Math.max(1, clip.video.videoHeight);
                            const strip = document.createElement('canvas');
                            strip.width = Math.min(MAX_THUMB_W, Math.max(1, Math.ceil(fullDur * PX_PER_SEC)));
                            strip.height = THUMB_H;
                            const stripCtx = strip.getContext('2d', { alpha: false });
                            stripCtx.fillStyle = '#1a1a1a';
                            stripCtx.fillRect(0, 0, strip.width, strip.height);
                            const srcObj = {
                                url,
                                duration: fullDur,
                                aspect: asp,
                                thumbs: strip,
                                thumbCtx: stripCtx,
                                thumbBusy: false,
                                disposed: false,
                                clips: new Set()
                            };
                            sharedSourcesByMediaKey.set(clip.mediaKey, srcObj);
                            clip.source = srcObj;
                        }
                        clip.source.clips.add(clip);
                    } else if (clip.type === 'audio') {
                        clip.video = await loadAudioElementFromUrl(url);
                        if (!clip.video) continue;

                        if (sharedSourcesByMediaKey.has(clip.mediaKey)) {
                            clip.source = sharedSourcesByMediaKey.get(clip.mediaKey);
                        } else {
                            const fullDur = clip.video.duration || clip.duration;
                            const srcObj = {
                                url,
                                name: clip.name,
                                duration: fullDur,
                                aspect: 1,
                                peaks: null,
                                peakGain: 1,
                                peaksBusy: false,
                                disposed: false,
                                clips: new Set()
                            };
                            sharedSourcesByMediaKey.set(clip.mediaKey, srcObj);
                            clip.source = srcObj;
                        }
                        clip.source.clips.add(clip);
                    }

                    restoredClips[cid] = clip;
                }

                projects[pid] = {
                    id: pid,
                    name: pData.name,
                    rowsWidth: pData.rowsWidth || '500px',
                    rowsData: pData.rowsData || [],
                    speed: pData.speed || 1,
                    aspectW: pData.aspectW || 16,
                    aspectH: pData.aspectH || 9,
                    thumbUrl,
                    _thumbPersisted: !!thumbUrl,
                    clips: restoredClips
                };

                createProjectCardDOM(projects[pid]);
            }
        } catch (err) {
            console.error('[Persistencia] Error restaurando proyectos desde IndexedDB:', err);
        } finally {
            isRestoring = false;
        }
    }

    // --- Hooks sobre todas las acciones que modifican datos ---
    const _origCommit = commit;
    commit = function() {
        _origCommit();
        schedulePersist(200);
    };

    addBtn.addEventListener('click', () => {
        const ids = Object.keys(projects);
        const lastProj = projects[ids[ids.length - 1]];
        if (lastProj) {
            const cards = grid.querySelectorAll('.project-card');
            const lastCard = cards[cards.length - 1];
            const inp = lastCard && lastCard.querySelector('.project-name');
            if (inp) {
                inp.addEventListener('input', () => schedulePersist(250));
            }
        }
        schedulePersist(150);
    });

    const _origSetProjectThumbnail = setProjectThumbnail;
    setProjectThumbnail = function(projectId, box, file) {
        _origSetProjectThumbnail(projectId, box, file);
        if (projects[projectId]) projects[projectId]._thumbPersisted = false;
        schedulePersist(150);
    };

    const _origRemoveProjectThumbnail = removeProjectThumbnail;
    removeProjectThumbnail = function(projectId, box) {
        _origRemoveProjectThumbnail(projectId, box);
        if (projects[projectId]) projects[projectId]._thumbPersisted = false;
        schedulePersist(150);
    };

    document.getElementById('deleteProjectOption').addEventListener('click', () => {
        schedulePersist(150);
    });

    cropAcceptBtn.addEventListener('click', () => {
        setTimeout(() => {
            if (cropTargetClip) cropTargetClip._cropPersisted = false;
            if (selectedClip) selectedClip._cropPersisted = false;
            schedulePersist(200);
        }, 10);
    });

    const _origSetPlaybackSpeed = setPlaybackSpeed;
    setPlaybackSpeed = function(value, save = true) {
        _origSetPlaybackSpeed(value, save);
        if (save) schedulePersist(250);
    };

    aspectMenu.addEventListener('click', () => {
        if (currentProjectId && projects[currentProjectId]) {
            projects[currentProjectId].aspectW = currentAspectW;
            projects[currentProjectId].aspectH = currentAspectH;
            schedulePersist(200);
        }
    });

    // Al abrir un proyecto restaurado: aplicar su relación de aspecto y regenerar miniaturas/ondas en segundo plano
    const _origOpenProjectView = openProjectView;
    openProjectView = function(projectId, pushToHistory = true) {
        _origOpenProjectView(projectId, pushToHistory);
        const proj = projects[projectId];
        if (!proj) return;

        const w = proj.aspectW || 16;
        const h = proj.aspectH || 9;
        const opt = aspectMenu.querySelector(`.aspect-option[data-w="${w}"][data-h="${h}"]`);
        if (opt) opt.click();

        for (const clip of Object.values(proj.clips || {})) {
            if (clip.type === 'video' && clip.source && !clip.source.thumbBusy) {
                queueThumbnails(clip);
            } else if (clip.type === 'audio' && clip.source && !clip.source.peaks && !clip.source.peaksBusy) {
                queueAudioPeaks(clip.source);
            }
        }
    };

    // Guardado de emergencia antes de cerrar la pestaña o recargar
    window.addEventListener('beforeunload', () => {
        persistAllNow();
    });

    // Restaurar todo automáticamente al iniciar la página
    restoreAllFromDB();
})();


// =====================================================================
//  Renglón celeste de desplazamiento independiente de las filas
//  - NO usa la barra gris del navegador (window.scrollTo).
//  - Mueve el contenedor #timeline directamente con transform: translateX(...)
//    para que puedas correr las filas a la izquierda o a la derecha en
//    cualquier momento y liberar espacio para estirarlas sin tope.
//  - El marco azul marino mide desde Importar hasta Exportar.
// =====================================================================
const timelineHScroll = document.getElementById('timelineHScroll');
const timelineHScrollTrack = document.getElementById('timelineHScrollTrack');
const timelineHScrollThumb = document.getElementById('timelineHScrollThumb');

let hScrollDragging = false;
let hScrollDragStartX = 0;
let hScrollStartThumbLeft = 0;
let hScrollEdgeDir = 0; // -1 = izquierda, 1 = derecha, 0 = quieto
let hScrollEdgeRaf = 0;
let timelinePanX = 0;   // Desplazamiento real de #timeline en px (independiente de la barra gris)

function syncHScrollTrackWidth() {
    if (!timelineHScroll) return;
    const importBtnEl = document.getElementById('importBtn');
    const exportBtnEl = document.getElementById('exportBtn');
    if (importBtnEl && exportBtnEl) {
        const rStart = importBtnEl.getBoundingClientRect();
        const rEnd = exportBtnEl.getBoundingClientRect();
        const span = Math.round(rEnd.right - rStart.left);
        if (span > 0) {
            timelineHScroll.style.width = `${span}px`;
            return;
        }
    }
    timelineHScroll.style.width = '360px';
}

function getHScrollThumbWidth(trackW) {
    return Math.max(32, Math.min(56, Math.round(trackW * 0.16)));
}

function applyTimelinePan(x) {
    timelinePanX = Math.round(x);
    if (timelineEl) {
        timelineEl.style.transform = `translateX(${timelinePanX}px)`;
    }
}

function getPanBounds() {
    // Permite correr las filas hacia la izquierda (para tener espacio de sobra y estirarlas a la derecha)
    // y también hacia la derecha, independientemente de la barra gris del navegador.
    const minPan = -Math.max(800, timelineWidthPx + 400);
    const maxPan = 400;
    return { minPan, maxPan };
}

function stopHScrollEdgePan() {
    hScrollEdgeDir = 0;
    if (hScrollEdgeRaf) {
        cancelAnimationFrame(hScrollEdgeRaf);
        hScrollEdgeRaf = 0;
    }
}

function runHScrollEdgePan() {
    if (!hScrollDragging || hScrollEdgeDir === 0) {
        hScrollEdgeRaf = 0;
        return;
    }
    const { minPan, maxPan } = getPanBounds();
    // Si el celeste está en el extremo izquierdo -> filas se mueven a la izquierda (panX disminuye)
    // Si el celeste está en el extremo derecho  -> filas se mueven a la derecha  (panX aumenta)
    const step = 16;
    const next = Math.max(minPan, Math.min(maxPan, timelinePanX + hScrollEdgeDir * step));
    applyTimelinePan(next);
    hScrollEdgeRaf = requestAnimationFrame(runHScrollEdgePan);
}

function updateTimelineHScroll() {
    if (!timelineHScroll || !timelineHScrollTrack || !timelineHScrollThumb) return;
    syncHScrollTrackWidth();

    const trackW = timelineHScrollTrack.clientWidth;
    if (trackW <= 0) return;

    const thumbW = getHScrollThumbWidth(trackW);
    const maxThumbLeft = Math.max(0, trackW - thumbW);
    timelineHScrollThumb.style.width = `${thumbW}px`;

    if (!hScrollDragging) {
        // Posición neutral en el centro cuando panX === 0
        const { minPan, maxPan } = getPanBounds();
        const frac = (timelinePanX - minPan) / Math.max(1, maxPan - minPan);
        const clamped = Math.max(0, Math.min(1, frac));
        timelineHScrollThumb.style.left = `${Math.round(clamped * maxThumbLeft)}px`;
    }
}

if (timelineHScrollTrack && timelineHScrollThumb) {
    timelineHScrollThumb.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        syncHScrollTrackWidth();
        hScrollDragging = true;
        hScrollDragStartX = e.clientX;
        hScrollStartThumbLeft = parseFloat(timelineHScrollThumb.style.left) || 0;
        timelineHScroll.classList.add('dragging');
        timelineHScrollThumb.setPointerCapture(e.pointerId);
    });

    window.addEventListener('pointermove', (e) => {
        if (!hScrollDragging) return;
        const trackW = timelineHScrollTrack.clientWidth;
        const thumbW = timelineHScrollThumb.offsetWidth || getHScrollThumbWidth(trackW);
        const maxThumbLeft = Math.max(1, trackW - thumbW);

        const rawLeft = hScrollStartThumbLeft + (e.clientX - hScrollDragStartX);
        const clampedLeft = Math.max(0, Math.min(maxThumbLeft, rawLeft));
        timelineHScrollThumb.style.left = `${Math.round(clampedLeft)}px`;

        const { minPan, maxPan } = getPanBounds();
        const frac = clampedLeft / maxThumbLeft;
        // Arrastrar a la izquierda mueve las filas a la izquierda; a la derecha las mueve a la derecha
        applyTimelinePan(minPan + frac * (maxPan - minPan));

        // Si se mantiene en cualquiera de los dos extremos, sigue corriendo las filas de forma continua
        if (clampedLeft <= 1) {
            if (hScrollEdgeDir !== -1) {
                hScrollEdgeDir = -1;
                if (!hScrollEdgeRaf) hScrollEdgeRaf = requestAnimationFrame(runHScrollEdgePan);
            }
        } else if (clampedLeft >= maxThumbLeft - 1) {
            if (hScrollEdgeDir !== 1) {
                hScrollEdgeDir = 1;
                if (!hScrollEdgeRaf) hScrollEdgeRaf = requestAnimationFrame(runHScrollEdgePan);
            }
        } else {
            stopHScrollEdgePan();
        }
    });

    const endHScrollDrag = () => {
        if (!hScrollDragging) return;
        hScrollDragging = false;
        stopHScrollEdgePan();
        timelineHScroll.classList.remove('dragging');
    };
    window.addEventListener('pointerup', endHScrollDrag);
    window.addEventListener('pointercancel', endHScrollDrag);

    // Clic directo sobre el marco azul marino: mueve las filas hacia ese lado
    timelineHScrollTrack.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target === timelineHScrollThumb) return;
        e.preventDefault();
        syncHScrollTrackWidth();
        const rect = timelineHScrollTrack.getBoundingClientRect();
        const thumbW = timelineHScrollThumb.offsetWidth || getHScrollThumbWidth(rect.width);
        const maxThumbLeft = Math.max(1, rect.width - thumbW);
        const targetLeft = Math.max(0, Math.min(maxThumbLeft, e.clientX - rect.left - thumbW / 2));
        const frac = targetLeft / maxThumbLeft;
        const { minPan, maxPan } = getPanBounds();
        timelineHScrollThumb.style.left = `${Math.round(targetLeft)}px`;
        applyTimelinePan(minPan + frac * (maxPan - minPan));
    });

    // Doble clic en el marco azul marino: vuelve las filas a la posición original (0px)
    timelineHScrollTrack.addEventListener('dblclick', () => {
        applyTimelinePan(0);
        updateTimelineHScroll();
    });

    window.addEventListener('resize', updateTimelineHScroll);

    const _origSetTimelineWidthHScroll = setTimelineWidth;
    setTimelineWidth = function(px) {
        _origSetTimelineWidthHScroll(px);
        requestAnimationFrame(updateTimelineHScroll);
    };

    const _origOpenProjectViewHScroll = openProjectView;
    openProjectView = function(projectId, pushToHistory = true) {
        _origOpenProjectViewHScroll(projectId, pushToHistory);
        applyTimelinePan(0);
        requestAnimationFrame(updateTimelineHScroll);
    };

    requestAnimationFrame(updateTimelineHScroll);
}
