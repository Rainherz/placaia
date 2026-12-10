"""Command line, no AI needed. Every number comes from placa-core through the same tools the MCP
agent uses, so results, runs and files are identical.

    placaia check    --cdb P1A.CDB|seccion.json --etabs fuerzas.xlsx|.csv --pier P1a [--biaxial] [--dxf P1A.dxf]
    placaia design   --pier P1 --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY [--basements N]
    placaia building --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY [--piers P1,P3d]
    placaia improve  --pier P4 --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY [--baseline resultado_design.json]
    (check, design, building and improve also take [--criterio ingeniero|e060] [--redundante]: the engineer's
     criteria of Proyecto_BIM are the default; e060 keeps the previous behaviour; redundante multiplies P, M, V by 1.25)
    placaia status       [--json]
    placaia displacement --pier P1 --cases SDX,SDY [--json]
    placaia seismic --static SISMOX,SISMOY --dynamic SX,SY --regular yes|no [--json]
    placaia draw     --section P1_N1-N2.json --approval approval.json [--all-from resultado_design.json] [--json]
    placaia watch    --out carpeta --config cfg.json [--interval 10] [--jsonl]
    placaia model3d      --from carpeta [--ifc edificio.ifc [--con-contexto]] [--json]
    placaia context      --out carpeta [--sin-sismo] [--drift-factor F] [--json]

`design`, `building`, `improve`, `status`, `displacement`, `seismic` and `watch` read the model open in ETABS (Windows, analysed).
`improve` compares the current design of a pier with engine-made alternatives (more story groups, extended grid,
both Mua criteria, the web thickness a shear over Vn max would need); it never applies or approves anything.
`model3d` reads the output folder of a design (no ETABS): the whole building placed in 3D, and its IFC4 for Revit
(`--con-contexto` adds the columns, beams and slabs of `modelo_etabs.json`). `context` reads the geometry of the whole
open ETABS model (read-only) into `modelo_etabs.json` of that folder, for designs made before it was saved automatically.
R, the design displacement factor, the combinations and the seismic cases are the engineer's.

With `--json` stdout carries ONE JSON document and nothing else (whatever the tools print goes to
stderr): that is the contract the desktop app relies on. Exit code 0 = ok / complete, 1 = designed
but incomplete (for `seismic`: some direction needs the E.030 29.4 scale factor), 2 = failed; the JSON is
then {"error": ..., "kind": "etabs_not_open" | "not_analysed" | "approval_refused" | "error"}.

`draw` writes into AutoCAD only with a signed approval file (engineer name + CIP) that names the exact
section files; without AutoCAD open it writes one DXF instead and says so ("mode": "dxf").

`watch` is the live mode: it keeps running while the engineer works in ETABS, re-designs only the
piers whose analysis changed and prints one JSON event per line with --jsonl (see placaia.live).
It never writes to ETABS and never approves anything.
"""

from __future__ import annotations

import argparse
import contextlib
import json
import sys
import threading
from pathlib import Path

from .criterio import CRITERIOS, DEFAULT_CRITERIO

SIGNS = ["as_exported", "inverted"]


def _list(text: str) -> list[str]:
    return [x.strip() for x in text.split(",") if x.strip()]


def _point(text: str) -> tuple[float, float]:
    x, y = (float(v) for v in text.split(","))
    return x, y


def _json_arg(p: argparse.ArgumentParser) -> None:
    p.add_argument("--json", action="store_true", help="salida legible por máquina: un único JSON en stdout")


def _criterio_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--criterio", choices=CRITERIOS, default=DEFAULT_CRITERIO,
                   help="reglas de diseño: ingeniero (criterios del repositorio Proyecto_BIM, por defecto) o e060")
    p.add_argument("--redundante", action="store_true",
                   help="placa redundante: P, M y V se multiplican por 1.25 (criterio CRIT-00-§6)")


def _print_criterio(res: dict) -> None:
    """Criterion block of a result: what was applied and every warning the engine raised."""
    block = res.get("criterio")
    if not isinstance(block, dict):
        return
    print(f"Criterio: {block['etiqueta']}" + (" · placa redundante (×1.25)" if block.get("redundante") else "")
          + f" · {len(block['criterios'])} criterios aplicados")
    for w in block["advertencias"]:
        tag = {"pendiente": "PENDIENTE", "e060": "E.060", "info": "nota"}[w["tipo"]]
        art = f" ({w['articulo']})" if w.get("articulo") else ""
        print(f"  [{tag}] {w['criterio']}{art}: {w['mensaje']}")


def _design_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--out", required=True, type=Path, help="carpeta de salida (DXF, memorias, secciones)")
    p.add_argument("--r", required=True, type=float, help="coeficiente de reducción R (E.030)")
    p.add_argument("--drift", required=True, type=float, help="factor del desplazamiento de diseño, p. ej. 0.85R")
    p.add_argument("--combos", required=True, type=_list, help="combinaciones de diseño separadas por comas")
    p.add_argument("--seismic", required=True, type=_list, help="casos o combinaciones sísmicas para δu")
    p.add_argument("--basements", type=int, default=0,
                   help="número de pisos más bajos que son sótanos (base del muro: el primer piso sobre ellos; "
                        "no se revisa corte en los sótanos)")
    p.add_argument("--max-groups", type=int, default=2)
    p.add_argument("--tie", default='3/8"', help='diámetro de estribos, p. ej. 3/8"')
    p.add_argument("--waste", type=float, default=0.0, help="desperdicio y traslapes (fracción)")
    p.add_argument("--project", default="")
    p.add_argument("--sign", choices=SIGNS, action="append", help="signo confirmado (por defecto, ambos)")
    p.add_argument("--mua", choices=["base", "critical_max"], default="base",
                   help="Mua del factor de corte: base (lectura literal) o el máximo en el piso base (doble curvatura)")
    _criterio_args(p)
    _json_arg(p)


def _print_groups(res: dict) -> None:
    for g in res.get("groups", []):
        if not g.get("found"):
            print(f"  {g['stories']}: sin armado que cumpla (borde requerido {g.get('boundary_needed_cm', 0):.0f} cm)")
            continue
        lay = g["layout"]
        dc = ", ".join(f"{s} {v:.3f}" for s, v in g["max_demand_capacity"].items())
        bi = ", ".join(f"{s} {v:.3f}" for s, v in g.get("biaxial_demand_capacity", {}).items())
        shear = " ".join(f"{x['story']}:{x['bar']}@{x['spacing']:g}{'' if x['ok'] else '(!)'}" for x in g["shear"])
        print(f"  {g['title']}")
        print(f"    núcleos {lay['core_bar']} @ {lay['core_spacing']:g} en {lay['core_length']:g} cm · "
              f"alma {lay['web_bar']} @ {lay['web_spacing']:g}")
        print(f"    D/C uniaxial {dc} · biaxial {bi} · borde {g['boundary_needed_cm']:.0f} cm")
        print(f"    corte {shear}")
        if g["cores_failing_hx"]:
            print(f"    núcleos que no cumplen hx: {g['cores_failing_hx']}")
        print(f"    acero {g['steel']['total_kg']:.0f} kg · {g['dxf']}")


def _print_improvement(res: dict) -> None:
    """Human report of `improve`: the ranking with what changed, then the structural suggestion."""
    by_id = {a["id"]: a for a in [res["baseline"], *res["alternatives"]]}
    print(f"Placa {res['pier']}: {len(res['alternatives'])} alternativas frente al diseño actual")
    for pos, i in enumerate(res["ranking"], 1):
        a = by_id[i]
        state = ("completo" if a["complete"] else "revisar") + (", corte OK" if a["shear_ok"] else ", corte NO")
        flag = "  [requiere decisión del ingeniero]" if a["requires_engineer_decision"] else ""
        print(f"  {pos}. {a['label']}: {a['steel_total_kg']:.0f} kg ({a['delta_steel_kg']:+.0f}) · "
              f"D/C máx {a['max_demand_capacity']:.2f} ({a['delta_max_demand_capacity']:+.2f}) · {state}{flag}")
        for c in a["changes"]:
            print(f"       {c}")
    for n in res["notes"]:
        print(f"  Nota: {n}")
    sc = res.get("section_change")
    if sc:
        for g in sc["groups"]:
            need = f"{g['needed_thickness_cm']:g} cm" if g["found"] else f"más de {g['current_thickness_cm'] + sc['max_extra_cm']:g} cm"
            print(f"  Cambio estructural sugerido ({g['stories'][0]}-{g['stories'][-1]}): espesor "
                  f"{g['current_thickness_cm']:g} cm -> {need} (decisión del ingeniero; no se aplica)")
    print("Todo SIN APROBAR: la decisión y la firma son del ingeniero.")


def _error_kind(e: Exception) -> str:
    from . import etabs_live

    if isinstance(e, PermissionError):
        return "approval_refused"
    if isinstance(e, etabs_live.EtabsNotOpen):
        return "etabs_not_open"
    if "no tiene resultados" in str(e):
        return "not_analysed"
    return "error"


def _emit(doc: dict) -> None:
    sys.stdout.write(json.dumps(doc) + "\n")  # ASCII-only: safe on any console code page
    sys.stdout.flush()


def _run_json(work) -> int:
    """Run `work() -> (document, exit code)` keeping stdout reserved for the JSON document."""
    try:
        with contextlib.redirect_stdout(sys.stderr):
            doc, code = work()
    except (RuntimeError, ValueError, OSError, KeyError) as e:
        print(f"placaia: {e}", file=sys.stderr)
        _emit({"error": str(e), "kind": _error_kind(e)})
        return 2
    _emit(doc)
    return code


def _displacement(pier: str, cases: list[str]) -> dict:
    """hm, story levels and the larger elastic top displacement among the engineer's cases."""
    from . import etabs_live

    model = etabs_live.connect()
    per_case = {c: etabs_live.wall_height_and_top_displacement(model, pier, c) for c in cases}
    best = max(per_case.values(), key=lambda d: d["top_elastic_displacement_cm"])
    return {"pier": pier, "hm_m": best["hm_m"], "stories_m": best["stories_m"],
            "two_stories_m": best["two_stories_m"],
            "top_elastic_displacement_cm": best["top_elastic_displacement_cm"],
            "seismic_case": best["output"],
            "per_case": {c: d["top_elastic_displacement_cm"] for c, d in per_case.items()}}


def _event_line(ev: dict) -> str:
    """One human-readable line per live event (without --jsonl)."""
    kind = ev["event"]
    if kind == "model_opened":
        return f"Modelo abierto: {ev['model']} ({'analizado' if ev['analysed'] else 'sin analizar'})"
    if kind == "analysis_detected":
        return f"Análisis nuevo: {ev['changed']} de {ev['piers']} placas cambiaron"
    if kind in ("pier_designed", "pier_unchanged"):
        state = "completo" if ev.get("complete") else "revisar"
        what = "diseñada" if kind == "pier_designed" else "sin cambios"
        return f"Placa {ev['pier']} {what}: {ev.get('kg', 0):.0f} kg · {state} · SIN APROBAR"
    if kind == "error":
        return f"Error ({ev['kind']}){' ' + ev['pier'] if ev.get('pier') else ''}: {ev['message']}"
    if kind == "etabs_closed":
        return "ETABS cerrado: reintentando"
    return f"Latido: {ev['state']}"


def _watch(args: argparse.Namespace) -> int:
    from . import live

    def emit(ev: dict) -> None:
        sys.stdout.write((json.dumps(ev) if args.jsonl else _event_line(ev)) + "\n")
        sys.stdout.flush()

    try:
        cfg = live.WatchConfig.load(args.config)
    except (OSError, ValueError) as e:
        if args.jsonl:
            sys.stdout.write(json.dumps({"event": "error", "kind": "config", "message": str(e)}) + "\n")
            sys.stdout.flush()
        else:
            print(f"placaia: {e}", file=sys.stderr)
        return 2
    stop = threading.Event()
    if args.exit_on_stdin_close:
        def watch_stdin() -> None:
            with contextlib.suppress(Exception):
                while sys.stdin.read(1024):
                    pass
            stop.set()

        threading.Thread(target=watch_stdin, daemon=True).start()
    watcher = live.Watcher(cfg, args.out, backend=live.EtabsBackend(), emit=emit, interval=args.interval)
    try:
        watcher.run(sleep=lambda s: stop.wait(s), should_stop=stop.is_set, max_polls=args.max_polls)
    except KeyboardInterrupt:
        pass
    return 0

def _print_seismic(res: dict) -> None:
    kind = "regular" if res["regular"] else "irregular"
    print(f"Cortante basal mínimo E.030 art. 29.4 · estructura {kind} (artículo por contrastar)")
    for d in res["directions"]:
        c = d["min_dynamic_shear"]
        print(f"Dirección {d['direction']}: estático {d['static_case']} · dinámico {d['dynamic_case']}")
        if d["applied_kn"]:
            a, t = d["applied_kn"], d["applied_tonf"]
            print(f"  carga aplicada: Fx {a['fx']:.1f} kN ({t['fx']:.1f} tonf) · Fy {a['fy']:.1f} kN ({t['fy']:.1f} tonf)")
        for label, key in (("reacción estática", "static_reaction"), ("reacción dinámica", "dynamic_reaction")):
            r, t = d[f"{key}_kn"], d[f"{key}_tonf"]
            print(f"  {label}: FX {r['fx']:.1f} kN ({t['fx']:.1f} tonf) · FY {r['fy']:.1f} kN ({t['fy']:.1f} tonf)")
        print(f"  Vs {d['v_static_kn']:.1f} kN ({d['v_static_tonf']:.1f} tonf) · "
              f"Vd {d['v_dynamic_kn']:.1f} kN ({d['v_dynamic_tonf']:.1f} tonf) · "
              f"Vd/Vs {c['ratio']:.4f} (mínimo {c['required_ratio']:.2f}) -> "
              f"{'CUMPLE' if c['ok'] else 'NO CUMPLE, factor de escala ' + format(c['scale_factor'], '.4f')}")
    for w in res["warnings"]:
        print(f"AVISO: {w['message']}")
    print(f"corrida: {res['run_id']}")


def _print_report(cmd: str, pier: str | None, res: dict) -> None:
    _print_criterio(res)
    if cmd == "design":
        print(f"Placa {pier}: hm {res['hm_m']:.2f} m · δu {res['delta_u_cm']:.2f} cm ({res['seismic_case']})")
        if not res["found"] and res.get("infeasible_stories"):
            print(f"  ningún armado cumple en {res['infeasible_stories']}: {res.get('advice', '')}")
        _print_groups(res)
        print(f"Acero total {res['steel_total_kg']:.0f} kg · {'COMPLETO' if res['complete'] else 'REVISAR'} · SIN APROBAR")
        return
    for name, info in res["designed"].items():
        state = "completo" if info["complete"] else "revisar"
        print(f"{name}: {info['steel_total_kg']:.0f} kg · {state}")
    for name, why in res["skipped"].items():
        print(f"{name}: omitido ({why})")
    print(f"Acero total {res['steel_total_kg']:.0f} kg · metrado: {res['takeoff']} · SIN APROBAR")


def _print_draw(res: dict) -> None:
    n = res["drawn"]
    noun = "detalle" if n == 1 else "detalles"
    if res["mode"] == "autocad":
        print(f"Dibujado en AutoCAD: {n} {noun} ({res['drawing']})")
    else:
        print(f"AutoCAD no está abierto: se generó DXF en {res['dxf']} ({n} {noun})")
    for d in res["details"]:
        print(f"  {d['title']} · aprobación {d['approval_id']}")
    for s in res["skipped"]:
        print(f"  omitido {s['stories']}: {s['reason']}")
    if res.get("warning"):
        print(f"  aviso: {res['warning']}")
    print(f"Aprobado por {res['engineer']} (CIP {res['cip']})")


def _model3d(args: argparse.Namespace) -> int:
    from . import building_model

    def assemble() -> dict:
        model = building_model.build(args.src, story_height=args.story_height)
        if args.ifc:
            model["ifc"] = building_model.write_ifc(model, args.ifc, with_context=args.with_context)
        elif args.with_context:
            raise ValueError("--con-contexto necesita --ifc")
        return model

    if args.json:
        return _run_json(lambda: (assemble(), 0))
    model = assemble()
    s = model["summary"]
    print(f"{len(model['piers'])} placas · {len(model['stories'])} pisos · {s['groups']} grupos: "
          f"{s['complete']} completos, {s['revisar']} por revisar, {s['aprobado']} aprobados")
    for w in model["warnings"]:
        print(f"  aviso: {w}")
    if args.ifc:
        i = model["ifc"]
        print(f"IFC: {i['path']} ({i['walls']} muros, {i['bars']} barras)")
    return 0


def _context(args: argparse.Namespace) -> int:
    from . import etabs_context, etabs_live

    def work() -> tuple[dict, int]:
        return etabs_context.write_for(etabs_live.connect(), args.out, sismo=not args.no_sismo,
                                       drift_factor=args.drift_factor), 0

    if args.json:
        return _run_json(work)
    try:
        res = work()[0]
    except (RuntimeError, ValueError, OSError) as e:
        print(f"placaia: {e}", file=sys.stderr)
        return 2
    c = res["counts"]
    print(f"{c['columns']} columnas · {c['beams']} vigas · {c['slabs']} losas · {c['walls']} muros · {c['stories']} pisos")
    for w in res["warnings"]:
        print(f"  aviso: {w}")
    s = res.get("sismo")
    if s:
        checked = f", {s['drift_checked']} derivas verificadas (factor {s['drift_factor']:g})" if s["drift_checked"] else ""
        print(f"Sismo: {len(s['cases'])} casos ({', '.join(s['cases'])}), {s['modes']} modos{checked}")
    print(f"Geometría: {res['path']}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="placaia", description="Diseño de placas E.060 sin IA")
    sub = ap.add_subparsers(dest="cmd", required=True)

    c = sub.add_parser("check", help="verificar una sección (.CDB o .json) contra las fuerzas de ETABS")
    c.add_argument("--cdb", required=True, type=Path, help="sección CSiCOL (.CDB) o de PlacaIA (.json)")
    c.add_argument("--etabs", type=Path, help="tabla Pier Forces (.xlsx o .csv); opcional si la sección .json trae sus fuerzas")
    c.add_argument("--pier", help="pier a filtrar, p. ej. P1a")
    c.add_argument("--sign", choices=SIGNS, default="as_exported")
    c.add_argument("--biaxial", action="store_true", help="también la verificación biaxial M2-M3")
    c.add_argument("--dxf", type=Path, help="escribir el detalle de la sección en este DXF")
    _criterio_args(c)

    d = sub.add_parser("design", help="diseñar una placa de punta a punta desde ETABS abierto")
    d.add_argument("--pier", required=True)
    _design_args(d)

    b = sub.add_parser("building", help="diseñar todas las placas del modelo y el metrado de acero")
    b.add_argument("--piers", type=_list, help="solo estos piers (por defecto, todos)")
    _design_args(b)

    im = sub.add_parser("improve", help="alternativas para mejorar una placa ya diseñada (solo con el motor)")
    im.add_argument("--pier", required=True)
    im.add_argument("--baseline", type=Path, help="resultado_design.json previo de la misma placa (evita diseñarla de nuevo)")
    _design_args(im)

    st = sub.add_parser("status", help="modelo abierto en ETABS: archivo, análisis, piers, pisos y combinaciones")
    _json_arg(st)

    ds = sub.add_parser("displacement", help="hm y desplazamiento elástico del tope de una placa (ETABS abierto)")
    ds.add_argument("--pier", required=True)
    ds.add_argument("--cases", required=True, type=_list, help="casos o combinaciones sísmicas, separados por comas")
    _json_arg(ds)

    w = sub.add_parser("watch", help="modo en vivo: rediseña las placas cuyo análisis cambió en ETABS abierto")
    w.add_argument("--out", required=True, type=Path, help="carpeta de salida (bitácora, revisiones por placa)")
    w.add_argument("--config", required=True, type=Path,
                   help="JSON con r, drift_factor, combos, seismic_cases (y opcionales: signs, mua_at, ...)")
    w.add_argument("--interval", type=float, default=10.0, help="segundos entre lecturas del modelo")
    w.add_argument("--jsonl", action="store_true", help="un evento JSON por línea en stdout")
    w.add_argument("--max-polls", type=int, default=0, help="detenerse tras N lecturas (0 = sin límite)")
    w.add_argument("--exit-on-stdin-close", action="store_true",
                   help="terminar si el proceso padre cierra la entrada estándar (lo usa la app de escritorio)")


    sm = sub.add_parser("seismic", help="cortante basal estático vs dinámico y mínimo E.030 29.4 (ETABS abierto)")
    sm.add_argument("--static", required=True, type=_list, help="casos sísmicos estáticos, p. ej. SISMOX,SISMOY")
    sm.add_argument("--dynamic", required=True, type=_list,
                    help="casos dinámicos emparejados en orden con los estáticos, p. ej. SX,SY")
    sm.add_argument("--regular", required=True, choices=["yes", "no"],
                    help="estructura regular (80 %% del cortante estático) o irregular (90 %%)")
    _json_arg(sm)
    dr = sub.add_parser("draw", help="dibujar en AutoCAD los detalles aprobados por el ingeniero (DXF si AutoCAD está cerrado)")
    dr.add_argument("--section", action="append", default=[], type=Path, help="sección (.json o .CDB) a dibujar; se puede repetir")
    dr.add_argument("--approval", type=Path, help="archivo de aprobación firmado (nombre + CIP + huella de cada sección)")
    dr.add_argument("--borrador", action="store_true",
                    help="dibujar sin aprobación, sellado BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION")
    dr.add_argument("--all-from", type=Path, help="resultado_design.json o resultado_building.json: dibuja todos sus grupos")
    dr.add_argument("--scale", type=float, default=0.01, help="unidades de dibujo por cm del detalle (0.01 = metros)")
    dr.add_argument("--origin", type=_point, help="punto de inserción X,Y (por defecto, a la derecha de lo ya dibujado)")
    dr.add_argument("--dimstyle", default="ESCALA 1-25", help="estilo de cota del dibujo")
    dr.add_argument("--tie", default='3/8"', help='diámetro de estribos de los núcleos, p. ej. 3/8"')
    dr.add_argument("--dxf-out", type=Path, help="DXF de respaldo si AutoCAD no está abierto")
    _json_arg(dr)

    m3 = sub.add_parser("model3d", help="modelo 3D de lo diseñado (carpeta de salida de design/building) y su IFC para Revit")
    m3.add_argument("--from", dest="src", required=True, type=Path, help="carpeta de salida de un diseño (resultado_*.json)")
    m3.add_argument("--ifc", type=Path, help="escribir un IFC4 del edificio completo en este archivo")
    m3.add_argument("--con-contexto", dest="with_context", action="store_true",
                    help="con --ifc: incluir columnas, vigas y losas de modelo_etabs.json (IfcColumn, IfcBeam, IfcSlab)")
    m3.add_argument("--story-height", type=float, default=3.0, help="altura de piso (m) si el resultado no trae las elevaciones")
    _json_arg(m3)

    cx = sub.add_parser("context", help="geometría de todo el modelo de ETABS abierto (columnas, vigas, losas, muros) para el 3D")
    cx.add_argument("--out", required=True, type=Path, help="carpeta de salida del diseño donde se guarda modelo_etabs.json")
    cx.add_argument("--sin-sismo", dest="no_sismo", action="store_true",
                    help="no leer el sismo (desplazamientos, modos y derivas) del modelo analizado")
    cx.add_argument("--drift-factor", dest="drift_factor", type=float, default=None,
                    help="factor de la deriva inelástica (p. ej. 0.85·R); por defecto el del último diseño de la carpeta")
    _json_arg(cx)

    dg = sub.add_parser("diagram", help="diagramas de interacción P-M (SVG) de cada grupo diseñado")
    dg.add_argument("--from", dest="from_dir", required=True, type=Path, help="carpeta de un diseño (resultado_*.json)")
    _json_arg(dg)

    args = ap.parse_args(argv)
    if args.cmd == "watch":
        return _watch(args)
    if args.cmd == "model3d":  # reads files only: no engine, no ETABS
        return _model3d(args)
    if args.cmd == "context":  # reads the open model; never writes to it
        return _context(args)
    from . import mcp_server as srv  # the same tools the agent calls

    if args.cmd == "check":
        etabs_path = str(args.etabs) if args.etabs else None
        r = srv.check_wall(str(args.cdb), etabs_path, pier=args.pier, sign=args.sign, criterio=args.criterio,
                           redundante=args.redundante)
        w = srv.read_wall(str(args.cdb))
        print(f"Sección: {sum(w['bars'].values())} barras, As = {w['steel_area_cm2']:.1f} cm², f'c = {w['fc_kg_cm2']:.0f}")
        print(f"Combinaciones: {r['combinations']}  signo: {args.sign}  corrida: {r['run_id']}")
        print(f"D/C máx: {r['max_demand_capacity']:.2f}  ->  {'CUMPLE' if r['passes'] else 'NO CUMPLE'}")
        for f in r["failures"]:
            print(f"  fuera: {f['story']} {f['combo']} {f['location']}  Pu={f['pu_t']:.1f} t  "
                  f"D/C={max(f['dc_strong'], f['dc_weak']):.2f}")
        ok = r["passes"]
        if args.biaxial:
            bi = srv.check_wall_biaxial(str(args.cdb), etabs_path, pier=args.pier, sign=args.sign,
                                        criterio=args.criterio, redundante=args.redundante)
            print(f"Biaxial: D/C máx {bi['max_demand_capacity']:.2f}  ->  {'CUMPLE' if bi['passes'] else 'NO CUMPLE'}"
                  f"  corrida: {bi['run_id']}")
            ok = ok and bi["passes"]
        if args.dxf:
            out = srv.export_dxf(str(args.cdb), str(args.dxf), args.pier or args.cdb.stem)
            print(f"DXF: {out['path']}")
        return 0 if ok else 1

    if args.cmd == "status":
        if args.json:
            return _run_json(lambda: (srv.etabs_status(), 0))
        info = srv.etabs_status()
        print(f"Modelo: {info['model']} (ETABS {info['version']}) · "
              f"{'analizado' if info['analysed'] else 'SIN ANALIZAR'}")
        print(f"Piers: {', '.join(info['piers'])}")
        print(f"Pisos: {', '.join(info['stories'])}")
        print(f"Combinaciones: {', '.join(info['combos'])}")
        return 0

    if args.cmd == "seismic":
        def seismic_work() -> tuple[dict, int]:
            res = srv.etabs_check_seismic(args.static, args.dynamic, args.regular == "yes")
            return res, 0 if res["ok"] else 1

        if args.json:
            return _run_json(seismic_work)
        res, code = seismic_work()
        _print_seismic(res)
        return code

    if args.cmd == "draw":
        from . import autocad_draw

        def work() -> tuple[dict, int]:
            return autocad_draw.draw(
                args.section, args.approval, draft=args.borrador, all_from=args.all_from, scale=args.scale, origin=args.origin,
                dimstyle=args.dimstyle, tie_bar=args.tie, dxf_out=args.dxf_out), 0

        if args.json:
            return _run_json(work)
        try:
            res = work()[0]
        except (RuntimeError, ValueError, OSError, KeyError) as e:
            print(f"placaia: {e}", file=sys.stderr)
            return 2
        _print_draw(res)
        return 0

    if args.cmd == "diagram":
        from . import diagram

        def diagram_work() -> tuple[dict, int]:
            return diagram.write_folder(str(args.from_dir)), 0

        if args.json:
            return _run_json(diagram_work)
        res = diagram_work()[0]
        print(f"{len(res['diagrams'])} diagramas · {res['index']}")
        return 0

    if args.cmd == "displacement":
        if args.json:
            return _run_json(lambda: (_displacement(args.pier, args.cases), 0))
        disp = _displacement(args.pier, args.cases)
        print(f"Placa {disp['pier']}: hm {disp['hm_m']:.2f} m · desplazamiento elástico "
              f"{disp['top_elastic_displacement_cm']:.3f} cm ({disp['seismic_case']})")
        return 0

    if args.cmd == "improve":
        def improve() -> dict:
            res = srv.improve_pier(args.pier, str(args.out), r=args.r, drift_factor=args.drift, combos=args.combos,
                                   seismic_cases=args.seismic, max_groups=args.max_groups, tie_bar=args.tie,
                                   waste=args.waste, project=args.project, signs=args.sign, mua_at=args.mua,
                                   baseline_path=str(args.baseline) if args.baseline else None,
                                   criterio=args.criterio, redundante=args.redundante, basements=args.basements)
            Path(args.out).mkdir(parents=True, exist_ok=True)
            (Path(args.out) / "resultado_improve.json").write_text(
                json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
            return res

        def exit_code(res: dict) -> int:
            best = next(a for a in [res["baseline"], *res["alternatives"]] if a["id"] == res["ranking"][0])
            return 0 if best["complete"] else 1

        if args.json:
            def work_improve() -> tuple[dict, int]:
                res = improve()
                return res, exit_code(res)

            return _run_json(work_improve)
        res = improve()
        _print_improvement(res)
        return exit_code(res)

    common = dict(r=args.r, drift_factor=args.drift, combos=args.combos, seismic_cases=args.seismic,
                  max_groups=args.max_groups, tie_bar=args.tie, waste=args.waste, project=args.project,
                  signs=args.sign, mua_at=args.mua, criterio=args.criterio, redundante=args.redundante,
                  basements=args.basements)

    def run() -> dict:
        if args.cmd == "design":
            res = srv.design_pier(args.pier, str(args.out), **common)
        else:
            res = srv.design_building(str(args.out), piers=args.piers, **common)
        Path(args.out).mkdir(parents=True, exist_ok=True)
        (Path(args.out) / f"resultado_{args.cmd}.json").write_text(
            json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
        return res

    if args.json:
        def work() -> tuple[dict, int]:
            res = run()
            return res, 0 if res.get("complete") else 1

        return _run_json(work)
    res = run()
    _print_report(args.cmd, getattr(args, "pier", None), res)
    return 0 if res.get("complete") else 1


if __name__ == "__main__":
    raise SystemExit(main())
