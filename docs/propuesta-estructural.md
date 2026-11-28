# Propuesta estructural (`placaia-proposal/1`)

Contrato entre la propuesta de estructuración (a partir de la arquitectura) y el generador del
modelo de ETABS. Unidades: metros y kN; origen en la esquina suroeste del edificio; X hacia el este,
Y hacia el norte; pisos numerados desde 1.

```json
{
  "format": "placaia-proposal/1",
  "project": "Desafío 2 — multifamiliar 4 pisos",
  "source": {"architecture": ["03_Geometria_Arquitectonica.csv", "08_Datos_del_Proyecto.json"], "sha256": {"...": "..."}},
  "stories": [{"name": "N1", "z_bottom_m": 0.0, "z_top_m": 3.0}, ...],
  "grids": {"x": [{"label": "A", "x_m": 0.0}, ...], "y": [{"label": "1", "y_m": 0.0}, ...]},
  "materials": {"concrete": {"fc_MPa": 28, "E_MPa": 24870, "gamma_kN_m3": 24, "poisson": 0.2},
                 "steel": {"fy_MPa": 420, "E_MPa": 200000}},
  "walls":   [{"id": "PL-01", "pier": "PX1", "x1_m": 0, "y1_m": 0, "x2_m": 0, "y2_m": 3.5, "t_m": 0.20,
               "stories": ["N1", "N2", "N3", "N4"], "reason": "fachada oeste ciega entre dormitorios"}],
  "columns": [{"id": "C-01", "x_m": 5.8, "y_m": 0.0, "b_m": 0.30, "h_m": 0.50, "stories": [...], "reason": "..."}],
  "beams":   [{"id": "V-01", "x1_m": 0, "y1_m": 6, "x2_m": 5.8, "y2_m": 6, "b_m": 0.25, "h_m": 0.50, "stories": [...], "reason": "..."}],
  "slabs":   {"type": "maciza", "t_m": 0.17, "reason": "..."},
  "openings": [{"id": "ESC", "x0_m": 5.8, "y0_m": 9.0, "x1_m": 8.0, "y1_m": 15.0}, {"id": "ASC", ...}],
  "loads": {"dead_kN_m2": {"acabados": 1.0, "tabiqueria": 1.0, "instalaciones": 0.25},
            "live_kN_m2": {"tipico": 2.0, "cubierta": 1.0}},
  "seismic": {"norm": "E030_2018", "Z": null, "U": 1.0, "S": null, "Tp": null, "TL": null, "R": null,
              "note": "parámetros a confirmar por el ingeniero"},
  "checks": {"wall_density": {"x": {"area_m2": 0, "ratio": 0}, "y": {...}}, "articles": [...]},
  "assumptions": ["..."]
}
```

Reglas:
- Los muros son segmentos de eje (línea media) con espesor; cada `pier` agrupa los muros que trabajan juntos.
- Ningún elemento invade dormitorios ni el paso libre de 1.20 m de la franja central; los muros
  van sobre límites de ambientes, fachadas ciegas o el núcleo de escalera y ascensor.
- Toda dimensión de predimensionamiento sale de `placa-core` (artículos con `verified: false`).
- Es una **propuesta**: la aprueba el ingeniero antes de generar el modelo o los planos.
