# Manual de instalación de PlacaIA (Windows)

## 1. Qué es PlacaIA

PlacaIA verifica y diseña placas (muros) de concreto armado según la norma peruana E.060 (con E.030 para el sismo). Lee el `.CDB` de CSiCOL y la tabla *Pier Forces* de ETABS, calcula el diagrama de interacción y revisa todas las combinaciones. Todos los números salen de un motor determinista escrito en Rust (`placa-core`); la IA conversa y propone, y la aprobación siempre la da el ingeniero.

El repositorio tiene tres partes que se instalan por separado:

| Parte | Carpeta | Para qué sirve |
|-------|---------|----------------|
| Motor y librerías en Rust | `crates/` | Cálculo (`placa-core`), lectores de archivos (`placa-io`), optimizador (`placa-opt`) y enlace con Python (`placa-py`) |
| Paquete Python `placaia` | `python/placaia` | Línea de comandos `placaia`, servidor MCP `placaia-mcp`, DXF, IFC y conexión con ETABS y AutoCAD |
| App de escritorio | `app/` | Interfaz Tauri 2 + React (verificación, aprobación, asistente de IA) |

> Versión de prueba (Hackathon BIM + IA UNSA 2026, Reto 2). No usar todavía para firmar diseños reales.

**Si solo quieres usar la app**, no necesitas compilar nada: descarga el instalador de Windows (sección 4.4, opción A). El resto del manual es para quien desarrolla o necesita la línea de comandos y el servidor MCP.

## 2. Requisitos previos

### 2.1 Obligatorios para compilar desde el código fuente

| Herramienta | Versión | De dónde sale el requisito |
|-------------|---------|----------------------------|
| Windows | 10 u 11 de 64 bits | El instalador se genera como `x64` (NSIS) |
| Git | cualquiera reciente | Para clonar el repositorio |
| Rust (estable) | 1.90 o superior | `rust-version = "1.90"` en `app/src-tauri/Cargo.toml`; el workspace usa `edition = "2024"`. CI usa `dtolnay/rust-toolchain@stable` |
| Python | 3.10 o superior (CI usa 3.13) | `requires-python = ">=3.10"` en `pyproject.toml`; el enlace PyO3 se compila con `abi3-py310` |
| Node.js | 24 o superior | README y CI (`node-version: 24`) |
| pnpm | 11 | `"packageManager": "pnpm@11.20.0"` en `app/package.json` |
| Visual Studio Build Tools (MSVC) | carga de trabajo "Desarrollo para el escritorio con C++" | Requisito estándar de Rust en Windows y de Tauri 2 (ver nota) |
| WebView2 Runtime | cualquiera | Lo exige Tauri en Windows. Viene incluido en Windows 11 y en Windows 10 actualizado; el instalador de PlacaIA lo descarga si falta (`webviewInstallMode: downloadBootstrapper`) |

Notas:

- MSVC y WebView2 no están declarados en el repositorio como archivo de configuración. Son los requisitos generales de Rust y Tauri 2 en Windows; CI los obtiene del runner `windows-latest`.
- `uv` es opcional. El README usa `uv` para crear el entorno Python, pero este manual usa `python -m venv` y `pip`, que no requieren herramientas adicionales.
- Con Rust instalado por `rustup`, el compilador se actualiza con `rustup update stable`.

Verifica lo instalado:

```powershell
git --version
rustc --version
cargo --version
python --version
node --version
pnpm --version
```

### 2.2 Software externo opcional

PlacaIA **no necesita** ETABS, CSiCOL ni AutoCAD para verificar una placa a partir de archivos. Solo se requieren para el modo en vivo (servidor MCP y comando `placaia` contra un modelo abierto):

| Software | Versión | Qué habilita |
|----------|---------|--------------|
| ETABS | 22 o superior (según README; el código menciona también ETABS 23) | Leer el modelo abierto (`placaia status`, `design`, `building`, `displacement`, `seismic`, `context`, `watch`) y las herramientas `etabs_*` del MCP. Se conecta por COM al objeto `CSI.ETABS.API.ETABSObject`. Solo lee el modelo; no escribe en él |
| AutoCAD | 2025 o superior (según README) | Dibujar el detalle aprobado en el plano abierto (`placaia draw`, herramienta `autocad_draw_detail`). Se conecta por COM a `AutoCAD.Application`. Con AutoCAD cerrado se puede generar un DXF |
| Revit | no se conecta directamente | Solo vía archivo IFC4 generado con `placaia model3d --ifc` o la herramienta `export_ifc` |
| Clave de API de Anthropic | — | Solo para el Asistente de IA dentro de la app. Se ingresa en la app y se guarda en el equipo |

Para la conexión con ETABS y AutoCAD se usan las librerías de Python `comtypes` (ETABS) y `pywin32` (AutoCAD). **No están declaradas en `pyproject.toml`**, por lo que se instalan aparte (sección 4.3).

## 3. Clonar el repositorio

```powershell
git clone https://github.com/Rainherz/placaia.git
cd placaia
git switch feat/prueba-final
```

El último comando es opcional: úsalo solo si necesitas esa rama de prueba.

## 4. Instalación paso a paso

Ejecuta los comandos desde la raíz del repositorio, en PowerShell.

### 4.1 Motor en Rust

El workspace (`Cargo.toml`) incluye `placa-core`, `placa-io`, `placa-opt`, `placa-py` y `app/src-tauri` (`placaia-app`). Para compilar y probar el motor:

```powershell
cargo test --locked -p placa-core -p placa-io -p placa-opt
```

La primera compilación descarga y compila las dependencias, y puede tardar varios minutos. `--locked` usa exactamente las versiones de `Cargo.lock`, igual que CI.

### 4.2 Entorno Python y enlace con el motor

El paquete Python incluye una extensión nativa (`placaia._core`) que se compila con [maturin](https://www.maturin.rs/) desde `crates/placa-py`.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install maturin pytest
maturin develop --release
```

Si PowerShell bloquea la activación del entorno, habilita scripts para tu usuario una sola vez:

```powershell
Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned
```

`maturin develop` compila la extensión, instala `placaia` en modo editable y descarga las dependencias declaradas: `openpyxl`, `ezdxf`, `ifcopenshell` y `mcp` (>=2.3,<3). Se usa `--release` porque la compilación en modo depuración del motor es mucho más lenta de ejecutar; el README usa `maturin develop` sin esa opción, y ambas formas son válidas.

Con el entorno activo quedan disponibles dos comandos (definidos en `[project.scripts]`):

| Comando | Qué hace |
|---------|----------|
| `placaia` | Línea de comandos (`check`, `design`, `building`, `improve`, `status`, `displacement`, `watch`, `seismic`, `draw`, `model3d`, `context`, `diagram`) |
| `placaia-mcp` | Servidor MCP por stdio |

### 4.3 Conexión con ETABS y AutoCAD (opcional)

Solo si usarás el modo en vivo, instala las librerías COM en el mismo entorno:

```powershell
pip install comtypes pywin32
```

Ambas son necesarias únicamente en Windows y no se usan para verificar a partir de archivos.

### 4.4 App de escritorio

**Opción A: instalador ya construido (recomendada para usuarios).**

1. En GitHub, abre **Actions**, elige el último run del flujo **windows** y descarga el artefacto **PlacaIA-windows-installer** (`PlacaIA_…_x64-setup.exe`).
2. Ejecútalo. No pide permisos de administrador (`installMode: currentUser`). Si Windows muestra "Windows protegió su PC", elige **Más información → Ejecutar de todas formas** (el instalador aún no está firmado).

**Opción B: ejecutar desde el código fuente (desarrollo).**

```powershell
cd app
pnpm install --frozen-lockfile
pnpm tauri dev
cd ..
```

`pnpm tauri dev` levanta Vite en el puerto fijo `5173` y abre la ventana de escritorio. Si solo quieres ver la interfaz en el navegador (demo, sin las funciones nativas), usa `pnpm dev` y abre http://localhost:5173.

**Opción C: construir el instalador.**

```powershell
cd app
pnpm install --frozen-lockfile
pnpm tauri build --bundles nsis
cd ..
```

El instalador queda en `target\release\bundle\nsis\*.exe`. Es la misma orden que usa CI.

La app guarda sus datos (`placaia.sqlite`, `placaia-runs.sqlite` y `settings.json`) en `%APPDATA%\pe.placaia.app`.

### 4.5 Instalación conjunta con el programa de zapatas

La pestaña **Zapatas** de la app muestra el programa de diseño de cimentaciones, que es un
proyecto aparte. PlacaIA lo inicia con `py -3 -m uvicorn api.server:app --port 8000` (o
`python -m ...` si no existe `py`) dentro de su carpeta y lo muestra en `http://localhost:8000`.

1. Clona los dos repositorios uno al lado del otro:

   ```powershell
   cd D:\proyectos
   git clone https://github.com/Rainherz/placaia.git
   git clone https://github.com/yughiyami/diseno-de-zapatas-version-2.git
   ```

2. Instala las dependencias del programa de zapatas con el mismo Python que responde a `py -3`
   (PlacaIA lo usa para arrancarlo). El detalle está en su `INSTALACION.md`; en resumen:

   ```powershell
   cd D:\proyectos\diseno-de-zapatas-version-2
   py -3 -m pip install -r requirements.txt
   cd ui; npm ci; npm run build; cd ..
   ```

3. Abre PlacaIA, entra en la pestaña **Zapatas** y completa:
   - **Carpeta del proyecto de zapatas**: `D:\proyectos\diseno-de-zapatas-version-2` (debe
     contener `api\server.py`).
   - **Dirección**: `http://localhost:8000`.

4. Pulsa **Iniciar zapatas**. El indicador de la pestaña cambia cuando el programa responde
   (espera hasta 30 s). Los dos valores quedan guardados en `settings.json`.

Si el puerto 8000 está ocupado, cierra el otro proceso o arranca zapatas a mano en otro puerto
(`py -3 -m uvicorn api.server:app --port 8010`) y escribe esa dirección en la pestaña.

## 5. Registrar el servidor MCP (Claude Code y Claude Desktop)

El servidor MCP es el comando `placaia-mcp` (transporte stdio) que instala el paquete Python. Expone las herramientas del motor y de ETABS/AutoCAD. A propósito **no tiene herramienta de aprobación**: solo el ingeniero aprueba, en la app.

### Claude Code

El README del repositorio documenta este comando. Ajusta la ruta a la de tu clon:

```powershell
claude mcp add placaia -- D:\proyectos\placaia\.venv\Scripts\placaia-mcp.exe
```

Con la ruta relativa, desde la raíz del repositorio, también funciona lo que indica el README:

```powershell
claude mcp add placaia -- .venv/Scripts/placaia-mcp.exe
```

Comprueba el registro con `claude mcp list`.

### Claude Desktop

El repositorio no incluye un archivo de configuración para Claude Desktop. La configuración usa el formato estándar de servidores MCP de Claude Desktop: añade la entrada siguiente a `claude_desktop_config.json` (normalmente en `%APPDATA%\Claude\`; también se abre desde **Configuración → Desarrollador → Editar configuración**) y reinicia Claude Desktop:

```json
{
  "mcpServers": {
    "placaia": {
      "command": "D:\\proyectos\\placaia\\.venv\\Scripts\\placaia-mcp.exe"
    }
  }
}
```

Si el archivo ya tiene otros servidores, agrega solo la clave `"placaia"` dentro de `"mcpServers"`.

### Herramientas disponibles

`etabs_status`, `etabs_check_seismic`, `etabs_export_pier_forces`, `etabs_build_section`, `etabs_wall_displacement`, `etabs_create_model`, `read_wall`, `check_wall`, `check_wall_biaxial`, `design_pier`, `design_building`, `improve_pier`, `optimize_layout`, `group_pier_stories`, `design_shear`, `check_boundary_elements`, `design_confinement`, `export_dxf`, `export_ifc`, `export_memoria` y `autocad_draw_detail`. Las que empiezan con `etabs_` requieren ETABS abierto con un modelo; `autocad_draw_detail` requiere AutoCAD abierto (y la aprobación firmada del ingeniero).

Cada corrida del motor queda registrada en `placaia-runs.sqlite`. Para usar otra ubicación, define la variable de entorno `PLACAIA_RUNS_DB` (y `PLACAIA_DB` para `placaia.sqlite`, la base de aprobaciones).

## 6. Verificar la instalación

Con el entorno Python activo (`.\.venv\Scripts\Activate.ps1`), desde la raíz del repositorio:

```powershell
# Motor Rust y app (igual que CI)
cargo test --locked -p placa-core -p placa-io -p placa-opt -p placaia-app

# Python (usa una base SQLite temporal por prueba; no toca tus datos reales)
python -m pytest

# Interfaz
cd app
pnpm test
cd ..
```

Comprobaciones rápidas:

```powershell
placaia --help
python -c "from placaia import _core; print('motor OK')"
```

Para cumplir también la verificación de calidad de CI:

```powershell
cargo clippy --locked -p placa-core -p placa-io -p placa-opt -p placa-py -p placaia-app --all-targets -- -D warnings
```

Las pruebas de Python usan datos de prueba y no necesitan ETABS ni AutoCAD abiertos.

## 7. Primer uso y demostración rápida

El repositorio incluye una placa real, la P1A, en `fixtures/p1a/source` (`P1A.CDB` y `diseno_P1A.xlsx`). El archivo `fixtures/etabs_section/forces.csv` es una tabla de fuerzas de ejemplo.

### Demo en la app

1. Abre la app (`pnpm tauri dev` o el instalador).
2. **Sección → Abrir .CDB** y elige `fixtures\p1a\source\P1A.CDB`.
3. **Fuerzas ETABS → Abrir .xlsx / .csv** y elige una tabla *Pier Forces* exportada de ETABS (`.xlsx` o `.csv`).
4. Revisa el diagrama P-M, la tabla de combinaciones y el rótulo **CUMPLE** o **NO CUMPLE**.
5. Cambia **Signo de M** (*Como ETABS* o *Invertido*) y confirma cuál corresponde al eje local de tu pier en ETABS.
6. En el paso **4 · Aprobación**, ingresa tu nombre y confirma la convención de signo. La app vuelve a verificar la placa y solo registra la aprobación si cumple.

La guía completa de qué comparar y cómo reportar está en [`docs/guia-prueba-ingeniero.md`](docs/guia-prueba-ingeniero.md).

### Verificar desde la terminal, sin ETABS

Con una tabla *Pier Forces* en `.xlsx` o `.csv`:

```powershell
placaia check --cdb fixtures\p1a\source\P1A.CDB --etabs fuerzas.xlsx --pier P1a --biaxial --dxf P1A.dxf
```

El comando imprime la combinación crítica y si la placa cumple (código de salida `0` si cumple, `1` si no), y con `--dxf` escribe el detalle de la sección. Cambia el signo con `--sign inverted` si corresponde.

### Modo en vivo con ETABS abierto

Con un modelo ya analizado abierto en ETABS (sección 4.3 completada):

```powershell
placaia status
placaia design --pier P1 --out salida --r 4.86 --drift 4.131 --combos Comb1,Comb2,Comb3,Comb4,Comb5 --seismic SDX,SDY
```

Los valores de `--r`, `--drift`, `--combos` y `--seismic` son un ejemplo del README: los define el ingeniero para su modelo. Para diseñar todas las placas usa `placaia building` con los mismos parámetros, y para dibujar el resultado aprobado en AutoCAD, `placaia draw` (ver `placaia draw --help`). En la app, la opción "Desde ETABS" ejecuta este mismo comando `placaia`.

## 8. Solución de problemas (Windows)

| Síntoma | Causa probable | Qué hacer |
|---------|----------------|-----------|
| `ETABS no está abierto (o no expone su API)` | ETABS no está en ejecución o no expone su API | Abre ETABS y el modelo, y reintenta `placaia status`. Como la conexión es por COM, conviene ejecutar ETABS y la terminal con el mismo usuario y nivel de permisos (recomendación general de Windows, no verificada en el código) |
| `el modelo no tiene resultados: ejecuta el análisis en ETABS` | El modelo está sin analizar o desbloqueado | Ejecuta el análisis en ETABS y reintenta. `placaia status` indica `SIN ANALIZAR` |
| `ModuleNotFoundError: No module named 'comtypes'` o `'win32com'` / `'pythoncom'` | Las librerías COM no se instalan con el paquete | Con el entorno activo: `pip install comtypes pywin32` |
| `AutoCAD no está abierto o no tiene un dibujo activo` | AutoCAD cerrado, o sin dibujo activo | Abre AutoCAD (2025 o superior) con un dibujo. Con AutoCAD cerrado, `placaia draw --dxf-out salida.dxf` genera un DXF de respaldo |
| `unidades de ETABS desconocidas: …` | El lector no reconoce las unidades activas del modelo | Cambia las unidades del modelo en ETABS (las admitidas están en la tabla `UNITS` de `python/placaia/etabs_live.py`) y reintenta |
| `combinaciones inexistentes en el modelo: […]` | Los nombres de `--combos` no coinciden con los del modelo | Copia los nombres exactos de `placaia status` (línea *Combinaciones*) |
| `placaia` o `placaia-mcp` no se reconoce como comando | El entorno virtual no está activo, o no está en el `PATH` | Ejecuta `.\.venv\Scripts\Activate.ps1`, o llama al ejecutable con su ruta completa: `.\.venv\Scripts\placaia.exe` |
| La opción "Desde ETABS" de la app no encuentra `placaia` | La app lanza `placaia` como proceso hijo y lo busca en el `PATH` | Indica la ruta en la app (por ejemplo `D:\proyectos\placaia\.venv\Scripts\placaia.exe`) o define la variable `PLACAIA_CLI` con esa ruta. La variable tiene prioridad sobre el valor guardado. La ruta debe ser el programa, nunca un archivo de datos (`.edb`, `.json`, `.xlsx`, `.csv`) |
| `Activate.ps1 no se puede cargar porque la ejecución de scripts está deshabilitada` | Política de ejecución de PowerShell | `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` |
| `maturin develop` falla con "Couldn't find a virtualenv" | No hay entorno activo | Activa `.venv` antes de ejecutar `maturin develop` |
| `link.exe not found` o errores del enlazador al compilar Rust | Falta MSVC | Instala Visual Studio Build Tools con la carga de trabajo "Desarrollo para el escritorio con C++" y reabre la terminal |
| `Port 5173 is already in use` | Otro proceso usa el puerto; Vite está configurado con `strictPort` | Cierra el proceso que lo ocupa y reintenta `pnpm tauri dev` |
| `pnpm install` falla por versión de pnpm o Node | Versiones por debajo de lo requerido | Instala Node 24 o superior y pnpm 11 (el proyecto declara `pnpm@11.20.0`) |
| La ventana de la app queda en blanco o no abre | Falta WebView2 | Instala el WebView2 Runtime de Microsoft, o usa el instalador de PlacaIA, que lo descarga |
| `Acceso denegado` al repetir `maturin develop` | Windows no deja reemplazar un `.exe` o `.pyd` en uso (por ejemplo, por el servidor MCP en marcha) | Cierra Claude Code, Claude Desktop o la app que lo estén usando y repite `maturin develop` |
| Windows muestra "Windows protegió su PC" al instalar | El instalador aún no está firmado | **Más información → Ejecutar de todas formas** |
