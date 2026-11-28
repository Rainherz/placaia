import type { EtabsDesign } from "../types";

/** A trimmed `resultado_building.json` of a real design (3 of its 7 walls, paths shortened): the shape the engine prints. */
export const buildingFixture: EtabsDesign = {
  "out_dir": "C:/out",
  "piers": [
    {
      "pier": "PX-A",
      "found": true,
      "complete": true,
      "hm_m": 19.05,
      "delta_u_cm": 13.760985014564387,
      "seismic_case": "ESPXX_Masa_Y-",
      "steel_total_kg": 2176.8297676987645,
      "infeasible_stories": [],
      "advice": null,
      "groups": [
        {
          "stories": [
            "N1"
          ],
          "title": "PLACA PX-A (1er NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.8786031980799456,
            "inverted": 0.8786031980799457
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.905749597682063,
            "inverted": 0.9057495976820631
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 40.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "1 3/8\"",
            "core_spacing": 15,
            "core_length": 100,
            "web_bar": "1/2\"",
            "web_spacing": 10.0
          },
          "steel": {
            "total_kg": 1091.7879862002883
          },
          "shear": [
            {
              "story": "N1",
              "bar": "1/2\"",
              "spacing": 12.5,
              "ok": true
            }
          ],
          "section": "C:/out/PX-A/PX-A_N1.json",
          "dxf": "C:/out/PX-A/PX-A_N1.dxf",
          "memoria": "C:/out/PX-A/memoria_PX-A_N1.xlsx"
        },
        {
          "stories": [
            "N2",
            "N3",
            "N4",
            "N5"
          ],
          "title": "PLACA PX-A (2do @ 5to NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.8190499549173157,
            "inverted": 0.8190499549173157
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.8699675484336906,
            "inverted": 0.8699675484336907
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 25.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "3/4\"",
            "core_spacing": 15,
            "core_length": 100,
            "web_bar": "1/2\"",
            "web_spacing": 10.0
          },
          "steel": {
            "total_kg": 1085.0417814984762
          },
          "shear": [
            {
              "story": "N2",
              "bar": "3/8\"",
              "spacing": 12.5,
              "ok": true
            },
            {
              "story": "N3",
              "bar": "3/8\"",
              "spacing": 25.0,
              "ok": true
            }
          ],
          "section": "C:/out/PX-A/PX-A_N2-N5.json",
          "dxf": "C:/out/PX-A/PX-A_N2-N5.dxf",
          "memoria": "C:/out/PX-A/memoria_PX-A_N2-N5.xlsx"
        }
      ]
    },
    {
      "pier": "PY-C",
      "found": true,
      "complete": true,
      "hm_m": 19.05,
      "delta_u_cm": 5.195873592502055,
      "seismic_case": "ESPYY_Masa_X+",
      "steel_total_kg": 1536.4023072942425,
      "infeasible_stories": [],
      "advice": null,
      "groups": [
        {
          "stories": [
            "N1",
            "N2"
          ],
          "title": "PLACA PY-C (1er @ 2do NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.9403442713135801,
            "inverted": 0.9403442713135799
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.9995092669012424,
            "inverted": 0.9995092669012399
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 35.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "1/2\"",
            "core_spacing": 12.5,
            "core_length": 100,
            "web_bar": "3/8\"",
            "web_spacing": 20.0
          },
          "steel": {
            "total_kg": 1052.9682194038674
          },
          "shear": [
            {
              "story": "N1",
              "bar": "3/8\"",
              "spacing": 17.5,
              "ok": true
            },
            {
              "story": "N2",
              "bar": "3/8\"",
              "spacing": 25.0,
              "ok": true
            }
          ],
          "section": "C:/out/PY-C/PY-C_N1-N2.json",
          "dxf": "C:/out/PY-C/PY-C_N1-N2.dxf",
          "memoria": "C:/out/PY-C/memoria_PY-C_N1-N2.xlsx"
        },
        {
          "stories": [
            "N3",
            "N4",
            "N5"
          ],
          "title": "PLACA PY-C (3er @ 5to NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.9644287648233278,
            "inverted": 0.9644287648233278
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.9881721267729169,
            "inverted": 0.9881721267729234
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 0.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "1/2\"",
            "core_spacing": 17.5,
            "core_length": 40,
            "web_bar": "3/8\"",
            "web_spacing": 17.5
          },
          "steel": {
            "total_kg": 483.43408789037517
          },
          "shear": [
            {
              "story": "N3",
              "bar": "3/8\"",
              "spacing": 25.0,
              "ok": true
            },
            {
              "story": "N4",
              "bar": "3/8\"",
              "spacing": 25.0,
              "ok": true
            }
          ],
          "section": "C:/out/PY-C/PY-C_N3-N5.json",
          "dxf": "C:/out/PY-C/PY-C_N3-N5.dxf",
          "memoria": "C:/out/PY-C/memoria_PY-C_N3-N5.xlsx"
        }
      ]
    },
    {
      "pier": "PU-E",
      "found": true,
      "complete": true,
      "hm_m": 19.05,
      "delta_u_cm": 5.195873592502055,
      "seismic_case": "ESPYY_Masa_X+",
      "steel_total_kg": 4824.3700197655935,
      "infeasible_stories": [],
      "advice": null,
      "groups": [
        {
          "stories": [
            "N1"
          ],
          "title": "PLACA PU-E (1er NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.8927693956696987,
            "inverted": 0.8931386917474261
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.9342742566501799,
            "inverted": 0.903006776910104
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 110.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "3/4\"",
            "core_spacing": 12.5,
            "core_length": 120,
            "web_bar": "1/2\"",
            "web_spacing": 10.0
          },
          "steel": {
            "total_kg": 2601.5999473339975
          },
          "shear": [
            {
              "story": "N1",
              "bar": "3/8\"",
              "spacing": 17.5,
              "ok": true
            }
          ],
          "section": "C:/out/PU-E/PU-E_N1.json",
          "dxf": "C:/out/PU-E/PU-E_N1.dxf",
          "memoria": "C:/out/PU-E/memoria_PU-E_N1.xlsx"
        },
        {
          "stories": [
            "N2",
            "N3",
            "N4",
            "N5"
          ],
          "title": "PLACA PU-E (2do @ 5to NIVEL)",
          "found": true,
          "reason": null,
          "max_demand_capacity": {
            "as_exported": 0.793445254114118,
            "inverted": 0.793445254114118
          },
          "biaxial_demand_capacity": {
            "as_exported": 0.8061244687926168,
            "inverted": 0.7977085971461308
          },
          "flexure_ok": true,
          "biaxial_ok": true,
          "shear_ok": true,
          "boundary_needed_cm": 75.0,
          "cores_failing_hx": [],
          "layout": {
            "core_bar": "1/2\"",
            "core_spacing": 15,
            "core_length": 80,
            "web_bar": "3/8\"",
            "web_spacing": 22.5
          },
          "steel": {
            "total_kg": 2222.770072431596
          },
          "shear": [
            {
              "story": "N2",
              "bar": "3/8\"",
              "spacing": 22.5,
              "ok": true
            },
            {
              "story": "N3",
              "bar": "3/8\"",
              "spacing": 25.0,
              "ok": true
            }
          ],
          "section": "C:/out/PU-E/PU-E_N2-N5.json",
          "dxf": "C:/out/PU-E/PU-E_N2-N5.dxf",
          "memoria": "C:/out/PU-E/memoria_PU-E_N2-N5.xlsx"
        }
      ]
    }
  ],
  "skipped": {},
  "takeoff": "C:/out/metrado_acero_placas.xlsx",
  "steel_total_kg": 8537.6020947586,
  "complete": true,
  "criterio": {
    "perfil": "ingeniero",
    "etiqueta": "Criterio del ingeniero (Proyecto_BIM)",
    "redundante": false,
    "criterios": [],
    "pendientes": [],
    "advertencias": [
      {
        "criterio": "CRIT-01-§1.combinacion-critica",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "La hoja elige a mano la combinación crítica; se tomó la de mayor c de las dadas en este extremo.",
        "casos": 1
      },
      {
        "criterio": "CRIT-01-§2",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "As y A's de la fórmula de c son el acero supuesto del núcleo: se tomó el acero dentro de 0.15·Lm de cada extremo, y ρv es el del alma entre esas zonas.",
        "casos": 1
      },
      {
        "criterio": "CRIT-01-§4.leb-adoptada",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "Longitud inicial 37.1 cm; la hoja adopta el valor a mano, aquí se propone Leb ≥ inicial redondeada hacia arriba a 5 cm (40 cm). (y 1 casos similares más) (y 1 casos similares más) (y 6 casos similares más)",
        "casos": 1
      },
      {
        "criterio": "CRIT-00-§4.areas",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "La tabla del ingeniero no lista 1 3/8\": se usó el área del catálogo de PlacaIA; el criterio no dice qué área usar.",
        "casos": 1
      },
      {
        "criterio": "CRIT-03-§1.2-2",
        "tipo": "info",
        "articulo": null,
        "mensaje": "Factor de amplificación completado con E.060 21.9.5.3 (la hoja no define qué Mua ni hasta qué altura): Mn/Mua de la sección de la base, solo dentro de la altura crítica y acotado entre 1 y R.",
        "casos": 1
      },
      {
        "criterio": "CRIT-01-§3.uno-basta",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "Un criterio pide elemento de borde y el otro no: se asumió que basta uno (en el ejemplo de la hoja se colocó núcleo con uno solo).",
        "casos": 1
      },
      {
        "criterio": "CRIT-03-§1.vs-cero",
        "tipo": "pendiente",
        "articulo": null,
        "mensaje": "Vs = -0.25 tonf ≤ 0: la fórmula del criterio daría un espaciamiento negativo y no dice qué hacer; se reporta el tope de la lista (25 cm) y no se agrega armadura por resistencia. (y 2 casos similares más) (y 6 casos similares más)",
        "casos": 1
      },
      {
        "criterio": "CRIT-03-§1.no-verifica",
        "tipo": "e060",
        "articulo": "E060_2009.11.10.7",
        "mensaje": "ρh = 0.00228 queda bajo el mínimo de E.060 (0.0025): la hoja del ingeniero no verifica la cuantía horizontal mínima. (y 1 casos similares más)",
        "casos": 1
      }
    ]
  }
};
