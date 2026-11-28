"""Command line, no AI needed. Every number comes from placa-core through the same tools the MCP
agent uses, so results, runs and files are identical.

    placaia check    --cdb P1A.CDB|seccion.json --etabs fuerzas.xlsx|.csv --pier P1a [--biaxial] [--dxf P1A.dxf]
    placaia design   --pier P1 --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY
    placaia building --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY [--piers P1,P3d]

`design` and `building` read the model open in ETABS (Windows, analysed). R, the design
displacement factor, the combinations and the seismic cases are the engineer's.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

SIGNS = ["as_exported", "inverted"]


def _list(text: str) -> list[str]:
    return [x.strip() for x in text.split(",") if x.strip()]


def _design_args(p: argparse.ArgumentParser) -> None:
    p.add_argument("--out", required=True, type=Path, help="carpeta de salida (DXF, memorias, secciones)")
    p.add_argument("--r", required=True, type=float, help="coeficiente de reducción R (E.030)")
    p.add_argument("--drift", required=True, type=float, help="factor del desplazamiento de diseño, p. ej. 0.85R")
    p.add_argument("--combos", required=True, type=_list, help="combinaciones de diseño separadas por comas")
    p.add_argument("--seismic", required=True, type=_list, help="casos o combinaciones sísmicas para δu")
    p.add_argument("--max-groups", type=int, default=2)
    p.add_argument("--tie", default='3/8"', help='diámetro de estribos, p. ej. 3/8"')
    p.add_argument("--waste", type=float, default=0.0, help="desperdicio y traslapes (fracción)")
    p.add_argument("--project", default="")
    p.add_argument("--sign", choices=SIGNS, action="append", help="signo confirmado (por defecto, ambos)")
    p.add_argument("--mua", choices=["base", "critical_max"], default="base",
                   help="Mua del factor de corte: base (lectura literal) o el máximo en el piso base (doble curvatura)")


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

    d = sub.add_parser("design", help="diseñar una placa de punta a punta desde ETABS abierto")
    d.add_argument("--pier", required=True)
    _design_args(d)

    b = sub.add_parser("building", help="diseñar todas las placas del modelo y el metrado de acero")
    b.add_argument("--piers", type=_list, help="solo estos piers (por defecto, todos)")
    _design_args(b)

    args = ap.parse_args(argv)
    from . import mcp_server as srv  # the same tools the agent calls

    if args.cmd == "check":
        etabs_path = str(args.etabs) if args.etabs else None
        r = srv.check_wall(str(args.cdb), etabs_path, pier=args.pier, sign=args.sign)
        w = srv.read_wall(str(args.cdb))
        print(f"Sección: {sum(w['bars'].values())} barras, As = {w['steel_area_cm2']:.1f} cm², f'c = {w['fc_kg_cm2']:.0f}")
        print(f"Combinaciones: {r['combinations']}  signo: {args.sign}  corrida: {r['run_id']}")
        print(f"D/C máx: {r['max_demand_capacity']:.2f}  ->  {'CUMPLE' if r['passes'] else 'NO CUMPLE'}")
        for f in r["failures"]:
            print(f"  fuera: {f['story']} {f['combo']} {f['location']}  Pu={f['pu_t']:.1f} t  "
                  f"D/C={max(f['dc_strong'], f['dc_weak']):.2f}")
        ok = r["passes"]
        if args.biaxial:
            bi = srv.check_wall_biaxial(str(args.cdb), etabs_path, pier=args.pier, sign=args.sign)
            print(f"Biaxial: D/C máx {bi['max_demand_capacity']:.2f}  ->  {'CUMPLE' if bi['passes'] else 'NO CUMPLE'}"
                  f"  corrida: {bi['run_id']}")
            ok = ok and bi["passes"]
        if args.dxf:
            out = srv.export_dxf(str(args.cdb), str(args.dxf), args.pier or args.cdb.stem)
            print(f"DXF: {out['path']}")
        return 0 if ok else 1

    common = dict(r=args.r, drift_factor=args.drift, combos=args.combos, seismic_cases=args.seismic,
                  max_groups=args.max_groups, tie_bar=args.tie, waste=args.waste, project=args.project,
                  signs=args.sign, mua_at=args.mua)
    if args.cmd == "design":
        res = srv.design_pier(args.pier, str(args.out), **common)
        print(f"Placa {args.pier}: hm {res['hm_m']:.2f} m · δu {res['delta_u_cm']:.2f} cm ({res['seismic_case']})")
        if not res["found"] and res.get("infeasible_stories"):
            print(f"  ningún armado cumple en {res['infeasible_stories']}: {res.get('advice', '')}")
        _print_groups(res)
        print(f"Acero total {res['steel_total_kg']:.0f} kg · {'COMPLETO' if res['complete'] else 'REVISAR'} · SIN APROBAR")
    else:
        res = srv.design_building(str(args.out), piers=args.piers, **common)
        for pier, info in res["designed"].items():
            state = "completo" if info["complete"] else "revisar"
            print(f"{pier}: {info['steel_total_kg']:.0f} kg · {state}")
        for pier, why in res["skipped"].items():
            print(f"{pier}: omitido ({why})")
        print(f"Acero total {res['steel_total_kg']:.0f} kg · metrado: {res['takeoff']} · SIN APROBAR")
    (Path(args.out) / f"resultado_{args.cmd}.json").write_text(
        json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
    return 0 if res.get("complete") else 1


if __name__ == "__main__":
    raise SystemExit(main())
