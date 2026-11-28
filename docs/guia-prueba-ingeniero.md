# PlacaIA: guía de prueba para ingenieros

Gracias por probar PlacaIA. Esta versión **verifica** una placa de concreto armado por flexocompresión según la E.060, a partir de los archivos que ya usas. Es una versión de prueba: **no la uses todavía para firmar un diseño real.**

## 1. Instalar

1. Descarga `PlacaIA_x.y.z_x64-setup.exe`.
2. Ábrelo. Windows puede mostrar **"Windows protegió su PC"**, porque el instalador aún no está firmado: elige **Más información → Ejecutar de todas formas**.
3. La instalación no pide permisos de administrador. Si falta WebView2, el instalador lo descarga.

## 2. Preparar tus archivos

Elige una placa que **ya diseñaste** con CSiCOL, para poder comparar.

- **Sección:** el archivo `.CDB` de CSiCOL de esa placa.
- **Fuerzas:** en ETABS, abre la tabla **Pier Forces** y expórtala a Excel (`.xlsx`). También sirve CSV.

## 3. Usar la app

1. **Sección → Abrir .CDB** y elige tu archivo.
2. **Fuerzas ETABS → Abrir .xlsx / .csv** y elige la tabla exportada.
3. Si la tabla tiene varios piers, elige el tuyo.
4. Revisa el **diagrama P-M** (0° y 90°), la **tabla de combinaciones** y el **rótulo**, donde dice si cumple o no cumple.
5. Cambia **Signo de M** entre *Como ETABS* e *Invertido*. La sección en C es asimétrica, así que el resultado puede cambiar: **verifica cuál corresponde al eje local de tu pier.**

## 4. Qué comparar y anotar

| Qué | Contra qué |
|---|---|
| Curva de diseño a 0° | El diagrama de diseño que te dio CSiCOL |
| Combinaciones fuera del diagrama | Tu hoja Excel de verificación |
| Convención de signo correcta | El eje local del pier en ETABS |

Anota también:

- Lo que **no entendiste** o te costó encontrar.
- Lo que **te faltó** para dar el diseño por terminado.
- Cualquier error o mensaje extraño, con una captura de pantalla.

## Qué todavía no hace esta versión

- Diseño por corte y elementos de borde en la interfaz. Ya están en el motor de cálculo.
- Exportar DXF o IFC desde la app.
- Asistente de IA y aprobación con firma.
