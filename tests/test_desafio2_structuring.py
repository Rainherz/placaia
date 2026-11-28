"""Desafío 2: architecture inputs, deterministic structuring proposal, template and SVG preview.

The engine bindings (`placaia._core.predim_*`, `wall_density`) are monkeypatched with a Python port
of the placa-core formulas (crates/placa-core/src/predim.rs), so the tests do not depend on the
bindings being compiled. Values asserted on the proposal were computed by hand from the layout:
  X walls: 2 x 5.675 (y = 12) + 4 x 2.5 (kitchens) + 2 x 2.125 (elevator) = 25.6 m
  Y walls: 4 x 4.0 (bedroom dividers) + 2 x 7.6 (stair side) + 2.2 (elevator) + 2 x 4.0 (wet core) = 41.4 m
  with t = 0.20 m on A = 360 m²: X = 5.12/360 = 1.4222 %, Y = 8.28/360 = 2.3 %.
"""

import copy
import json
import math
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import openpyxl
import pytest

from placaia import _core
from placaia.desafio2 import architecture, preview, structuring
from placaia.desafio2.architecture import Rect

DATOS = Path(__file__).resolve().parent.parent / "datos"
TEMPLATE = DATOS / "06_Plantilla_Propuesta_Estructural.xlsx"
# The hackathon files are local data, not part of the repository: CI skips the tests that read them.
HAS_DATOS = (DATOS / "03_Geometria_Arquitectonica.csv").exists() and TEMPLATE.exists()
FOOTPRINT = Rect(0.0, 15.0, 0.0, 24.0)
BAND = 0.25  # wall/beam allowance on a room boundary (m)
EPS = 1e-9


# ---- Python port of crates/placa-core/src/predim.rs (JSON in / JSON out like the bindings)
def _ceil_to(x, step):
    return round(math.ceil(x / step - 1e-9) * step, 9)


def _fake_slab(payload):
    i = json.loads(payload)
    div = {"one_way": 25.0, "two_way_edge": 30.0, "two_way_continuous": 33.0}[i["support"]]
    raw = i["ln_m"] / div
    return json.dumps({"divisor": div, "t_raw_m": raw, "t_m": _ceil_to(max(raw, i.get("min_t_m", 0.12)), 0.01),
                       "articles": [{"code": "E060_2009.9.6.3", "description": "losa", "verified": False,
                                     "reference": "por contrastar"}]})


def _fake_beam(payload):
    i = json.loads(payload)
    div = {"simple": 10.0, "continuous": 12.0}[i["support"]]
    h = _ceil_to(i["ln_m"] / div, 0.05)
    b = _ceil_to(max(i.get("min_b_m", 0.25), h / 2), 0.05)
    return json.dumps({"divisor": div, "h_raw_m": i["ln_m"] / div, "h_m": h, "b_m": b, "b_over_h": b / h,
                       "articles": [{"code": "E060_2009.9.6.2", "description": "viga", "verified": False,
                                     "reference": "por contrastar"}]})


def _fake_wall(payload):
    i = json.loads(payload)
    t_min = max(i.get("min_t_m", 0.15), i["hn_m"] / 25.0)
    return json.dumps({"t_min_m": t_min, "t_m": _ceil_to(t_min, 0.05),
                       "governing": "absolute" if i.get("min_t_m", 0.15) >= i["hn_m"] / 25.0 else "height",
                       "articles": [{"code": "E060_2009.21.9.3", "description": "muro", "verified": False,
                                     "reference": "por contrastar"}]})


def _fake_density(payload):
    i = json.loads(payload)
    area = sum(w["t_m"] * w["length_m"] for w in i["walls"])
    ratio = area / i["floor_area_m2"]
    return json.dumps({"area_m2": area, "ratio": ratio, "target_ratio": i["target_ratio"],
                       "meets": ratio + 1e-12 >= i["target_ratio"],
                       "articles": [{"code": "E030_2018.16", "description": "densidad", "verified": False,
                                     "reference": "por contrastar"}]})


def _fake_column(payload):
    i = json.loads(payload)
    n = i["n_stories"]
    dead = (i["gamma_kn_m3"] * i["slab_t_m"] + i["sdl_kn_m2"]) * i.get("dead_allowance", 1.10)
    p = i["trib_area_m2"] * (n * dead + (n - 1) * i["live_kn_m2"] + i["live_roof_kn_m2"])
    ag = p / (i.get("factor", 0.45) * i["fc_mpa"] * 1000.0)
    b = max(_ceil_to(math.sqrt(ag / i.get("aspect", 1.0)), 0.05), i.get("b_min_m", 0.25))
    h = max(_ceil_to(ag / b, 0.05), b)
    return json.dumps({"p_kn": p, "ag_required_m2": ag, "b_m": b, "h_m": h, "ag_provided_m2": b * h,
                       "articles": [{"code": "E060_2009.10.3.6", "description": "columna", "verified": False,
                                     "reference": "por contrastar"}]})


@pytest.fixture
def engine(monkeypatch):
    calls = {}

    def wrap(name, fn):
        def run(payload):
            calls.setdefault(name, []).append(json.loads(payload))
            return fn(payload)
        monkeypatch.setattr(_core, name, run, raising=False)

    for name, fn in (("predim_slab", _fake_slab), ("predim_beam", _fake_beam), ("predim_wall", _fake_wall),
                     ("wall_density", _fake_density), ("predim_column", _fake_column)):
        wrap(name, fn)
    return calls


@pytest.fixture(scope="module")
def arch():
    if not HAS_DATOS:
        pytest.skip("datos/ del desafío no disponible")
    return architecture.load_architecture(DATOS)


@pytest.fixture
def proposal(arch, engine):
    return structuring.propose(arch)


def _rect(kind, el):
    return structuring.element_rect(kind, el)


def _elements(p):
    for w in p["walls"]:
        yield "wall", w
    for c in p["columns"]:
        yield "column", c
    for b in p["beams"]:
        yield "beam", b


# ------------------------------------------------------------------ architecture inputs
def test_inputs_are_read_into_one_zone_model_and_agree(arch):
    assert arch.consistent, arch.discrepancies
    assert len(arch.zones) == 28 and len(arch.apartments) == 4
    assert arch.footprint == FOOTPRINT and arch.floor_area_m2 == pytest.approx(360.0)
    assert arch.passage == Rect(8.0, 9.2, 0.0, 24.0)
    assert arch.stair == Rect(5.8, 8.0, 9.0, 15.0) and arch.elevator == Rect(5.8, 7.8, 17.2, 19.2)
    assert [lv["z_top_m"] for lv in arch.levels] == [3.0, 6.0, 9.0, 12.0]
    assert all(a.rect.area == pytest.approx(69.6) for a in arch.apartments)


def test_every_input_has_a_sha256(arch):
    for name in (architecture.CSV_NAME, architecture.JSON_NAME, architecture.DXF_NAME):
        assert len(arch.sha256[name]) == 64 and int(arch.sha256[name], 16) >= 0


def test_rooms_read_from_the_plan_tile_each_apartment(arch):
    for apt in arch.apartments:
        rooms = [r for r in arch.rooms if r.apartment == apt.id]
        assert sum(r.area for r in rooms) == pytest.approx(69.6)
        assert sorted(r.kind for r in rooms).count("dormitorio") == 2


@pytest.mark.skipif(not HAS_DATOS, reason="datos/ del desafío no disponible")
def test_cross_check_reports_a_csv_that_disagrees_with_json_and_dxf(tmp_path):
    for name in (architecture.CSV_NAME, architecture.JSON_NAME, architecture.DXF_NAME):
        shutil.copy(DATOS / name, tmp_path / name)
    csv_path = tmp_path / architecture.CSV_NAME
    text = csv_path.read_text(encoding="utf-8-sig").replace("N01-DP-SO,1,0,Departamento suroeste,0,5.8,0,12,69.6",
                                                            "N01-DP-SO,1,0,Departamento suroeste,0,5.6,0,12,69.6")
    csv_path.write_text(text, encoding="utf-8")
    bad = architecture.load_architecture(tmp_path)
    assert not bad.consistent
    joined = " ".join(bad.discrepancies)
    assert "N01-DP-SO" in joined and "DXF" in joined


# ------------------------------------------------------------------ the proposal and its contract
def test_proposal_follows_the_contract_keys(proposal, arch):
    assert proposal["format"] == "placaia-proposal/1"
    for key in ("project", "source", "stories", "grids", "materials", "walls", "columns", "beams", "slabs",
                "openings", "loads", "seismic", "checks", "assumptions"):
        assert key in proposal
    assert set(proposal["source"]["sha256"]) >= {architecture.CSV_NAME, architecture.JSON_NAME, architecture.DXF_NAME}
    assert proposal["source"]["architecture"] == [architecture.CSV_NAME, architecture.JSON_NAME]
    assert [s["name"] for s in proposal["stories"]] == ["N1", "N2", "N3", "N4"]
    assert proposal["stories"][3] == {"name": "N4", "z_bottom_m": 9.0, "z_top_m": 12.0}
    assert proposal["materials"]["concrete"] == {"fc_MPa": 28, "E_MPa": 24870, "gamma_kN_m3": 24, "poisson": 0.2}
    assert proposal["materials"]["steel"] == {"fy_MPa": 420, "E_MPa": 200000}
    assert proposal["loads"]["dead_kN_m2"] == {"acabados": 1.0, "tabiqueria": 1.0, "instalaciones": 0.25}
    assert proposal["loads"]["live_kN_m2"] == {"tipico": 2.0, "cubierta": 1.0}
    seismic = proposal["seismic"]
    assert seismic["norm"] == "E030_2018"
    assert all(seismic[k] is None for k in ("Z", "U", "S", "Tp", "TL", "R"))
    xs = [g["x_m"] for g in proposal["grids"]["x"]]
    ys = [g["y_m"] for g in proposal["grids"]["y"]]
    assert xs == [0.0, 2.9, 5.8, 9.2, 12.1, 15.0] and ys == [0.0, 4.0, 8.5, 12.0, 15.5, 20.0, 24.0]
    assert [o["id"] for o in proposal["openings"]] == ["ESC", "ASC"]
    assert proposal["openings"][0] == {"id": "ESC", "x0_m": 5.8, "y0_m": 9.0, "x1_m": 8.0, "y1_m": 15.0}


def test_element_records_have_the_contract_fields(proposal):
    story_names = {s["name"] for s in proposal["stories"]}
    for w in proposal["walls"]:
        assert {"id", "pier", "x1_m", "y1_m", "x2_m", "y2_m", "t_m", "stories", "reason"} <= set(w)
    for c in proposal["columns"]:
        assert {"id", "x_m", "y_m", "b_m", "h_m", "stories", "reason"} <= set(c)
    for b in proposal["beams"]:
        assert {"id", "x1_m", "y1_m", "x2_m", "y2_m", "b_m", "h_m", "stories", "reason"} <= set(b)
    for _, el in _elements(proposal):
        assert el["reason"] and set(el["stories"]) <= story_names and el["stories"]
    ids = [el["id"] for _, el in _elements(proposal)]
    assert len(ids) == len(set(ids))
    assert proposal["slabs"]["type"] == "maciza" and proposal["slabs"]["reason"]


def test_sizes_come_from_the_engine(proposal, engine):
    # slab: governing panel = sala-comedor, 5.8 x 6.0 m between beam axes -> ln = 5.75 m, two-way edge
    # 5.75/30 = 0.1917 -> 0.20 m
    assert proposal["slabs"]["t_m"] == pytest.approx(0.20)
    assert any(abs(c["ln_m"] - 5.75) < 1e-9 and c["support"] == "two_way_edge" for c in engine["predim_slab"])
    # beams: longest clear span 4.5 - 0.25 = 4.25 m continuous -> 4.25/12 = 0.354 -> h 0.40, b 0.25
    assert {(b["b_m"], b["h_m"]) for b in proposal["beams"]} == {(0.25, 0.40)}
    assert any(abs(c["ln_m"] - 4.25) < 1e-9 and c["support"] == "continuous" for c in engine["predim_beam"])
    # walls: hn = 3.0 - 0.20 = 2.80 m -> engine minimum 0.15 m, adopted 0.15 + 0.05 margin
    assert engine["predim_wall"][0]["hn_m"] == pytest.approx(2.8)
    assert {w["t_m"] for w in proposal["walls"]} == {0.20}
    # columns: every one sized by the engine from its tributary area (minimum side 0.25 m governs)
    assert len(engine["predim_column"]) == len(proposal["columns"])
    assert all(c["trib_area_m2"] > 0 and c["n_stories"] == 4 for c in engine["predim_column"])
    assert all(c["b_m"] >= 0.25 and c["h_m"] >= 0.25 for c in proposal["columns"])


def test_engine_not_available_gives_a_clear_error(monkeypatch, arch):
    monkeypatch.delattr(_core, "predim_slab", raising=False)
    with pytest.raises(RuntimeError, match="predim_slab"):
        structuring.propose(arch)


# ------------------------------------------------------------------ geometry rules
def test_every_element_is_inside_the_footprint(proposal):
    for kind, el in _elements(proposal):
        assert _rect(kind, el).inside(FOOTPRINT, EPS), el["id"]


def test_no_element_intersects_the_free_passage(proposal, arch):
    passage = arch.passage
    assert passage.width == pytest.approx(1.2)
    for kind, el in _elements(proposal):
        assert not _rect(kind, el).overlaps(passage, EPS), el["id"]


def test_no_element_crosses_a_bedroom_or_a_living_room(proposal, arch):
    keepouts = [(room, r) for room in arch.protected_rooms() for r in room.interiors(BAND)]
    assert keepouts
    for kind, el in _elements(proposal):
        rect = _rect(kind, el)
        for room, interior in keepouts:
            assert not rect.overlaps(interior, EPS), f"{el['id']} cruza {room.id}"


def test_walls_avoid_the_entrance_doors_and_the_openings(proposal, arch):
    for w in proposal["walls"]:
        r = _rect("wall", w)
        assert not any(r.overlaps(d, EPS) for d in arch.doors), w["id"]
    for kind, el in _elements(proposal):
        for op in proposal["openings"]:
            hole = Rect(op["x0_m"], op["x1_m"], op["y0_m"], op["y1_m"])
            assert not _rect(kind, el).overlaps(hole, EPS), (el["id"], op["id"])


def test_columns_only_where_there_is_no_wall(proposal):
    walls = [_rect("wall", w) for w in proposal["walls"]]
    for c in proposal["columns"]:
        assert not any(_rect("column", c).overlaps(w, EPS) for w in walls), c["id"]


def test_every_beam_is_axis_aligned_and_rests_on_a_column_or_a_wall(proposal):
    supports = [_rect("column", c) for c in proposal["columns"]] + [_rect("wall", w) for w in proposal["walls"]]

    def rests(x, y):
        return any(r.xmin - 1e-6 <= x <= r.xmax + 1e-6 and r.ymin - 1e-6 <= y <= r.ymax + 1e-6 for r in supports)

    assert proposal["beams"]
    for b in proposal["beams"]:
        assert abs(b["x1_m"] - b["x2_m"]) < EPS or abs(b["y1_m"] - b["y2_m"]) < EPS
        assert math.hypot(b["x2_m"] - b["x1_m"], b["y2_m"] - b["y1_m"]) > 0.5
        assert rests(b["x1_m"], b["y1_m"]) and rests(b["x2_m"], b["y2_m"]), b["id"]


# ------------------------------------------------------------------ walls in both directions
def test_walls_in_both_directions_with_density_reported(proposal):
    xs = [w for w in proposal["walls"] if abs(w["y1_m"] - w["y2_m"]) < EPS]
    ys = [w for w in proposal["walls"] if abs(w["x1_m"] - w["x2_m"]) < EPS]
    assert len(xs) == 8 and len(ys) == 9 and len(xs) + len(ys) == len(proposal["walls"])
    dens = proposal["checks"]["wall_density"]
    assert dens["x"]["area_m2"] == pytest.approx(25.6 * 0.20)
    assert dens["y"]["area_m2"] == pytest.approx(41.4 * 0.20)
    assert dens["x"]["ratio"] == pytest.approx(5.12 / 360.0)
    assert dens["y"]["ratio"] == pytest.approx(8.28 / 360.0)
    assert dens["x"]["meets"] and dens["y"]["meets"]
    assert dens["x"]["target_ratio"] == pytest.approx(0.01)
    assert all(not a["verified"] for a in proposal["checks"]["articles"])
    codes = {a["code"] for a in proposal["checks"]["articles"]}
    assert {"E060_2009.21.9.3", "E030_2018.16", "E060_2009.9.6.3"} <= codes


def test_a_higher_density_target_is_reported_as_not_met(arch, engine):
    p = structuring.propose(arch, target_density=0.02)
    assert p["checks"]["wall_density"]["x"]["meets"] is False
    assert p["checks"]["wall_density"]["y"]["meets"] is True


def test_walls_are_grouped_into_piers_and_cover_every_story(proposal):
    piers = {w["pier"] for w in proposal["walls"]}
    assert len(piers) < len(proposal["walls"])  # connected walls share a pier
    assert all(w["stories"] == ["N1", "N2", "N3", "N4"] for w in proposal["walls"])
    ys = [w for w in proposal["walls"] if abs(w["x1_m"] - w["x2_m"]) < EPS]
    assert any(w["pier"].startswith("PM") for w in proposal["walls"])  # T / L / C shaped groups
    assert ys


def test_assumptions_carry_their_sources(proposal):
    assert len(proposal["assumptions"]) >= 8
    assert all("[Fuente:" in a for a in proposal["assumptions"])
    text = " ".join(proposal["assumptions"])
    assert "ingeniero" in text and "verified=false" in text


def test_proposal_is_deterministic(arch, engine):
    a = json.dumps(structuring.propose(arch), sort_keys=True, ensure_ascii=False)
    b = json.dumps(structuring.propose(arch), sort_keys=True, ensure_ascii=False)
    assert a == b


# ------------------------------------------------------------------ template and preview
def test_template_is_filled_with_one_row_per_element_per_story(proposal, tmp_path):
    out = tmp_path / "propuesta.xlsx"
    assert structuring.fill_template(TEMPLATE, out, proposal) == out
    wb = openpyxl.load_workbook(out)
    ws = wb["Elementos"]
    header = [c.value for c in ws[1]]
    assert header[:4] == ["ID", "Nivel", "Tipo", "X inicial (m)"] and len(header) == 11
    rows = [r for r in ws.iter_rows(min_row=2, values_only=True) if r[0]]
    n_el = len(proposal["walls"]) + len(proposal["columns"]) + len(proposal["beams"])
    assert len(rows) == n_el * 4 + 4  # + one slab row per story
    first = rows[0]
    assert first[0] == "PL-01-N1" and first[1] == "N1" and first[2].startswith("Placa")
    w = proposal["walls"][0]
    assert first[3:9] == (w["x1_m"], w["y1_m"], 0.0, w["x2_m"], w["y2_m"], 3.0)
    assert "0.20" in first[9] and first[10] == w["reason"]
    assert all(all(v is not None for v in r) for r in rows)
    assert {r[2].split()[0] for r in rows} == {"Placa", "Columna", "Viga", "Losa"}
    beam_row = next(r for r in rows if r[2] == "Viga" and r[1] == "N2")
    assert beam_row[5] == beam_row[8] == 6.0  # beams at the top of the story
    sup = wb["Supuestos"]
    topics = {r[0]: r for r in sup.iter_rows(min_row=2, values_only=True) if r[0]}
    for topic in ("Sistema resistente", "Cargas y combinaciones", "Modelo analítico", "Limitaciones"):
        assert topics[topic][1] and topics[topic][2], topic
    assert sum(1 for r in sup.iter_rows(min_row=2, values_only=True) if r[0]) >= 4 + len(proposal["assumptions"])
    assert wb["Validacion"].max_row >= 1  # other sheets are kept


def test_template_file_itself_is_not_modified(proposal, tmp_path):
    before = TEMPLATE.read_bytes()
    structuring.fill_template(TEMPLATE, tmp_path / "x.xlsx", proposal)
    assert TEMPLATE.read_bytes() == before


def test_svg_preview_is_written_and_shows_rooms_axes_and_elements(proposal, arch, tmp_path):
    out = preview.write_plan_svg(arch, proposal, tmp_path / "planta.svg")
    text = out.read_text(encoding="utf-8")
    assert out.stat().st_size > 2000 and text.lstrip().startswith("<svg")
    assert text.count("<rect") > len(proposal["walls"]) + len(proposal["columns"])
    for needle in ("Dorm.", "Sala-comedor", "PL-01", "Paso libre 1.20 m", "Escalera", "Ascensor"):
        assert needle in text, needle
    assert text.rstrip().endswith("</svg>")
    ET.fromstring(text)  # well-formed XML


def test_proposal_survives_a_json_round_trip(proposal):
    assert json.loads(json.dumps(proposal, ensure_ascii=False)) == copy.deepcopy(proposal)
