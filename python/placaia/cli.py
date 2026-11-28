"""Command line: `placaia check --cdb P1A.CDB --etabs fuerzas.xlsx --pier P1a --dxf P1A.dxf`."""

from __future__ import annotations

import argparse
from pathlib import Path

from . import core, csicol, dxf, etabs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="placaia", description="Shear-wall check under E.060")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="verify a CSiCOL section against ETABS pier forces")
    c.add_argument("--cdb", required=True, type=Path)
    c.add_argument("--etabs", required=True, type=Path, help="Pier Forces table (.xlsx or .csv)")
    c.add_argument("--pier", help="pier label to filter, e.g. P1a")
    c.add_argument("--sign", choices=["as_exported", "inverted"], default="as_exported")
    c.add_argument("--dxf", type=Path, help="write the section detail to this DXF file")
    args = ap.parse_args(argv)

    wall = csicol.read_cdb(args.cdb)
    forces = etabs.read_pier_forces(args.etabs, pier=args.pier)
    if not forces:
        ap.error("no pier-force rows found (check --pier)")
    r = core.verify(wall, forces, sign=args.sign)

    print(f"Section: {len(wall.bars)} bars, As = {wall.steel_area:.1f} cm², f'c = {wall.material['fc']:.0f}")
    print(f"Combinations: {len(forces)}  sign: {args.sign}")
    print(f"Max D/C: {r['max_demand_capacity']:.2f}  ->  {'PASS' if r['passes'] else 'FAIL'}")
    for chk in r["checks"]:
        if not (chk["strong"]["inside"] and chk["weak"]["inside"]):
            f = chk["force"]
            dc = max(chk["strong"]["demand_capacity"], chk["weak"]["demand_capacity"])
            print(f"  outside: {f['story']} {f['combo']} {f['location']}  Pu={chk['pu']:.1f} t  D/C={dc:.2f}")
    if args.dxf:
        dxf.write_section(wall, args.dxf, name=args.pier or args.cdb.stem)
        print(f"DXF written: {args.dxf}")
    return 0 if r["passes"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
