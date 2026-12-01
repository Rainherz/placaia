# PlacaIA

PlacaIA **verifica placas de concreto armado según la E.060** a partir de los archivos que una oficina ya tiene: el `.CDB` de CSiCOL y la tabla *Pier Forces* exportada de ETABS. Calcula el diagrama de interacción, revisa todas las combinaciones y muestra si la placa cumple. **No necesita ETABS, CSiCOL ni AutoCAD instalados.** La IA conversa y propone, pero todos los números salen de un motor de cálculo determinista, y **aprobar siempre es decisión del ingeniero.**

> Versión de prueba (Hackathon BIM + IA UNSA 2026, Reto 2). No usar todavía para firmar diseños reales.

## Instalación

Para instalar PlacaIA en Windows (requisitos, motor en Rust, paquete Python, app de escritorio, servidor MCP y solución de problemas), sigue el **[manual de instalación](INSTALACION.md)**. Si solo vas a usar la app, basta el instalador descrito abajo.

## Para ingenieros: probarla en Windows

1. Descarga el instalador `PlacaIA_…_x64-setup.exe` desde **Actions → último run "windows" → Artifacts → PlacaIA-windows-installer**.
2. Instálalo. Si aparece "Windows protegió su PC": **Más información → Ejecutar de todas formas**.
3. Abre tu `.CDB` y tu tabla de ETABS (`.xlsx` o `.csv`). El rótulo dice si **CUMPLE** o **NO CUMPLE**.

Qué comparar y cómo reportar: **[guía de prueba](docs/guia-prueba-ingeniero.md)**.

### Asistente de IA

En **Resultados → Asistente IA** ingresas tu clave de API de Anthropic (se guarda solo en tu equipo). El asistente explica resultados y propone armados, pero **cada número sale del motor**: verifica alternativas, corte y bordes con herramientas, y usa los hm y δu que tú ingresaste. No puede aprobar.

### Aprobación

En el paso **4 · Aprobación** ingresas tu nombre (y CIP, opcional) y confirmas que revisaste la convención de signo. PlacaIA **vuelve a verificar** la placa y solo registra la aprobación si cumple. Cada registro guarda la fecha, el resultado, hm y δu usados y la **huella SHA-256** de tu `.CDB` y tu Excel, en una base SQLite local (`placaia.sqlite`, en la carpeta de datos de la app).

### Datos que debes confirmar tú

| Dato | Por qué importa |
|------|-----------------|
| **Signo de M** (como ETABS / invertido) | En secciones asimétricas cambia el resultado. Depende del eje local del pier en ETABS. |
| **δu y hm** (elementos de borde) | Salen de tu modelo de ETABS. La app nunca los supone. |

## Para el equipo: desarrollo

### Requisitos

Rust estable, Node 24+ con pnpm, y Python 3.10+ con [uv](https://docs.astral.sh/uv/) (solo para los adaptadores en Python). En Linux, Tauri necesita además `webkit2gtk-4.1`.

### Comandos

| Quiero… | Comando |
|---------|---------|
| Ver la interfaz en el navegador (demo P1A) | `cd app && pnpm install && pnpm dev` y abre http://localhost:5173 |
| Abrir la app de escritorio | `cd app && pnpm tauri dev` |
| Crear el instalador | `cd app && pnpm tauri build` (o dejar que lo haga CI en Windows) |
| Correr las pruebas de Rust | `cargo test -p placa-core -p placa-io -p placaia-app` |
| Correr las pruebas de la interfaz | `cd app && pnpm test` |
| Preparar Python y correr sus pruebas | `uv venv .venv && uv pip install --python .venv maturin pytest openpyxl ezdxf ifcopenshell "mcp>=2.3,<3" && VIRTUAL_ENV=$PWD/.venv .venv/bin/maturin develop && .venv/bin/python -m pytest` |
| Verificar sin IA (CDB o .json, con biaxial) | `.venv/Scripts/placaia check --cdb P1A.CDB --etabs fuerzas.xlsx --pier P1a --biaxial --dxf P1A.dxf` |
| Diseñar sin IA desde ETABS abierto | `placaia design --pier P1 --out salida --r 4.86 --drift 4.131 --combos Comb1,Comb2,Comb3,Comb4,Comb5 --seismic SDX,SDY` (o `placaia building ...` para todo el edificio) |
| Verificar desde la terminal y generar el DXF (Linux) | `.venv/bin/placaia check --cdb P1A.CDB --etabs fuerzas.xlsx --pier P1a --sign inverted --dxf P1A.dxf` |
| Conectar el motor a Claude (MCP) | `claude mcp add placaia -- $PWD/.venv/bin/placaia-mcp` |
| Regenerar los datos de la demo | `cargo run -p placaia-app --example demo_data` |

### Estructura

| Carpeta | Qué hay | Calcula |
|---------|---------|:---:|
| `crates/placa-core` | Motor E.060: diagrama P-M, corte, elementos de borde, confinamiento | ✅ único lugar |
| `crates/placa-io` | Lectores de `.CDB` y de la tabla Pier Forces (xlsx/csv) | — |
| `app/` | App de escritorio Tauri 2 + React; `src-tauri/src/service.rs` une archivos y motor | — |
| `crates/placa-py`, `python/placaia` | Enlace PyO3, DXF (ezdxf), IFC (ifcopenshell), CLI y servidor MCP | — |
| `fixtures/p1a` | Placa P1A real: archivos de origen y valores de referencia | — |

El servidor MCP **no tiene herramienta para aprobar**, a propósito, y una prueba lo asegura.

### Validación

| Qué | Resultado |
|-----|-----------|
| Diagrama a 0° contra CSiCOL (P1A, P entre 700 y 4100 t) | diferencia media < 1.5 %, máxima < 3.5 % |
| Área, centroide e inercias contra el `.CDB` | coinciden |
| Elementos de borde y confinamiento | reproducen los valores de la plantilla `P1a.xlsx` de la oficina |
| IFC | válido en IFC4, incluidas las reglas WHERE |

CI corre las pruebas **en Windows** en cada push y publica el instalador.

## Agente MCP: ETABS y AutoCAD en vivo

Con ETABS (v22+) y AutoCAD (2025+) abiertos en Windows, el servidor `placaia-mcp` permite que un agente (Claude Code, Claude Desktop) diseñe las placas de un modelo analizado de punta a punta. Todos los números salen de `placa-core`, cada resultado trae su `run_id` y nada se aprueba ni se escribe en AutoCAD sin la firma del ingeniero.

```bash
claude mcp add placaia -- .venv/Scripts/placaia-mcp.exe   # Windows
```

| Paso | Herramienta | Qué hace |
|------|-------------|----------|
| 1 | `etabs_status` | Modelo abierto, ¿analizado?, piers, pisos y combinaciones |
| 2 | `design_pier` / `design_building` | Fuerzas → grupos de pisos (programación dinámica) → armado más liviano que cumple con ambos signos → elemento de borde → corte en la altura crítica con el factor Mn/Mua de la base → estribos y trabas → **metrado de acero** → DXF y memoria Excel (SIN APROBAR) |
| 3 | La app | El ingeniero aprueba con nombre y CIP; se guarda la huella SHA-256 de la sección y las fuerzas |
| 4 | `autocad_draw_detail` | Dibuja el detalle aprobado en el plano abierto (capas `PLACAIA-*`, un solo deshacer) |

R, el factor del desplazamiento de diseño, las combinaciones y los casos sísmicos los indica el ingeniero; el agente debe preguntarlos.

Herramientas de bajo nivel para revisar o rehacer un paso: `etabs_export_pier_forces` (CSV con huella), `etabs_build_section` (sección desde la geometría del modelo, con el armado que indica el ingeniero), `etabs_wall_displacement` (hm, desplazamiento elástico en el tope, cotas de pisos), `optimize_layout`, `group_pier_stories`, `check_wall`, `design_shear`, `check_boundary_elements`, `design_confinement`, `export_dxf`, `export_memoria`.

Trazabilidad:

- **Corridas inmutables.** Cada llamada al motor queda en `placaia-runs.sqlite`, con disparadores que impiden UPDATE y DELETE. Guarda la huella SHA-256 de entradas y archivos y los artículos aplicados.
- **Artículos.** El registro de artículos (E.060 y E.030) los reporta con `verified: false` hasta contrastarlos con el texto oficial.
- **Espectro.** El espectro E.030 del motor (`core.spectrum`) reproduce el del ingeniero, incluida la rama de periodos cortos.

- **Flexocompresión biaxial** (`check_wall_biaxial`): eje neutro en cualquier ángulo, con el bloque de Whitney recortado exacto contra cada rectángulo. Coincide con los diagramas uniaxiales en ±1 % sobre los ejes, y `design_pier` exige que cumpla.

Límites actuales:

- Secciones ortogonales en los ejes del pier. Los muros inclinados alineados con su eje sí se diseñan; P2 y P3a–c se omiten con el motivo.
- Revit solo vía IFC.

## Qué falta

- [x] Paneles de corte y elementos de borde en la app
- [x] Exportar DXF desde la app (DXF R12 escrito en Rust, sin Python)
- [ ] Exportar IFC desde la app (hoy solo por CLI o MCP)
- [ ] Estribos en el DXF
- [ ] Confirmar con un ingeniero: amplificación Mn/Mua del corte en la base y en la altura crítica (E.060)
- [x] Asistente de IA dentro de la app (Claude Opus 5 con herramientas del motor; sin herramienta para aprobar)
- [x] Aprobación con firma y trazabilidad en SQLite (huella SHA-256 de los archivos; el motor re-verifica antes de guardar)
- [x] Diseño de punta a punta desde ETABS en vivo (`design_pier`, `design_building`) con metrado de acero
- [ ] Probar con más placas además de la P1A
