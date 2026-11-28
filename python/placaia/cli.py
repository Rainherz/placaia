"""Command line, no AI needed. Every number comes from placa-core through the same tools the MCP
agent uses, so results, runs and files are identical.

    placaia check    --cdb P1A.CDB|seccion.json --etabs fuerzas.xlsx|.csv --pier P1a [--biaxial] [--dxf P1A.dxf]
    placaia design   --pier P1 --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY
    placaia building --out carpeta --r 4.86 --drift 4.131 --combos Comb1,Comb2 --seismic SDX,SDY [--piers P1,P3d]
    placaia status       [--json]
    placaia displacement --pier P1 --cases SDX,SDY [--json]
    placaia watch    --out carpeta --config cfg.json [--interval 10] [--jsonl]

`design`, `building`, `status`, `displacement` and `watch` read the model open in ETABS (Windows, analysed).
R, the design displacement factor, the combinations and the seismic cases are the engineer's.

With `--json` stdout carries ONE JSON document and nothing else (whatever the tools print goes to
stderr): that is the contract the desktop app relies on. Exit code 0 = ok / complete, 1 = designed
but incomplete, 2 = failed; the JSON is then {"error": ..., "kind": "etabs_not_open" | "not_analysed" | "error"}.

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

SIGNS = ["as_exported", "inverted"]


def _list(text: str) -> list[str]:
    return [x.strip() for x in text.split(",") if x.strip()]


def _json_arg(p: argparse.ArgumentParser) -> None:
    p.add_argument("--json", action="store_true", help="salida legible por máquina: un único JSON en stdout")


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


def _error_kind(e: Exception) -> str:
    from . import etabs_live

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


def _print_report(cmd: str, pier: str | None, res: dict) -> None:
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

    args = ap.parse_args(argv)
    if args.cmd == "watch":
        return _watch(args)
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

    if args.cmd == "displacement":
        if args.json:
            return _run_json(lambda: (_displacement(args.pier, args.cases), 0))
        disp = _displacement(args.pier, args.cases)
        print(f"Placa {disp['pier']}: hm {disp['hm_m']:.2f} m · desplazamiento elástico "
              f"{disp['top_elastic_displacement_cm']:.3f} cm ({disp['seismic_case']})")
        return 0

    common = dict(r=args.r, drift_factor=args.drift, combos=args.combos, seismic_cases=args.seismic,
                  max_groups=args.max_groups, tie_bar=args.tie, waste=args.waste, project=args.project,
                  signs=args.sign, mua_at=args.mua)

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
