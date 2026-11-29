"""Writes the small IFC sample the app's reader is tested against (app/src/model3d/__fixtures__/edificio_muestra.ifc).

Run: python tests/make_ifc_fixture.py   (from the repo root, with PYTHONPATH=python)
The sample uses the real writer: storeys with elevation, an I-shaped wall (polyline profile) with bars and a PlacaIA_Grupo
pset, a second wall on the upper storey, one rotated column, one beam and one slab."""

from pathlib import Path

from placaia import ifc

OUT = Path(__file__).resolve().parents[1] / "app" / "src" / "model3d" / "__fixtures__" / "edificio_muestra.ifc"

POLY = [(2.0, 1.0), (4.0, 1.0), (4.0, 1.2), (3.1, 1.2), (3.1, 2.8), (4.0, 2.8), (4.0, 3.0), (2.0, 3.0), (2.0, 2.8),
        (2.9, 2.8), (2.9, 1.2), (2.0, 1.2)]
BARS = [{"x": 2.1, "y": 1.1, "diameter": 0.0191, "area": 2.85e-4, "designation": "#6"},
        {"x": 3.9, "y": 1.1, "diameter": 0.0191, "area": 2.85e-4, "designation": "#6"},
        {"x": 3.9, "y": 2.9, "diameter": 0.0127, "area": 1.27e-4, "designation": "#4"}]


def wall(storey, name, z0, status, approved=False):
    props = {"Estado": status, "Pier": "P1", "Grupo": "G1", "Armado": "", "Estribos": "", "Pisos": storey}
    if approved:
        props |= {"AprobadoPor": "Ing. Perez", "CIP": "12345"}
    return {"storey": storey, "name": name, "polygon": POLY, "bars": BARS, "z0": z0, "height": 3.0,
            "fc": 280.0, "fy": 4200.0, "psets": {"PlacaIA_Grupo": props}}


def main() -> None:
    storeys = [{"name": "Piso 1", "elevation": 0.0}, {"name": "Piso 2", "elevation": 3.0}]
    walls = [wall("Piso 1", "P1-Piso 1", 0.0, "revisar"), wall("Piso 2", "P1-Piso 2", 3.0, "aprobado", True)]
    context = {
        "columns": [{"storey": "Piso 1", "name": "C1", "x": 6.0, "y": 0.5, "z0": 0.0, "z1": 3.0, "b": 0.4, "h": 0.6,
                     "angle_deg": 30.0, "props": {"Origen": "ETABS", "Seccion": "C40x60"}}],
        "beams": [{"storey": "Piso 1", "name": "B1", "p1": [0.0, 0.0, 3.0], "p2": [6.0, 0.0, 3.0], "b": 0.3, "h": 0.5,
                   "props": {"Origen": "ETABS", "Seccion": "V30x50"}}],
        "slabs": [{"storey": "Piso 2", "name": "S1", "polygon": [(0.0, 0.0), (6.0, 0.0), (6.0, 4.0), (0.0, 4.0)],
                   "z": 6.0, "thickness": 0.2, "props": {"Origen": "ETABS"}}],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    info = ifc.write_building(storeys, walls, OUT, "muestra", context)
    OUT.write_bytes(OUT.read_bytes().replace(b"\r\n", b"\n"))  # byte-stable on every OS (see .gitattributes)
    print(info)


if __name__ == "__main__":
    main()
