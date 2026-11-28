"""`placaia draw`: approved sections go to the open AutoCAD (a fake COM object here), laid out side by
side with their titles; a DXF is written when AutoCAD is closed. Nothing is ever drawn without a valid
engineer approval (name + CIP) that names the exact section file."""

import json
import shutil
from pathlib import Path

import ezdxf
import pytest

from placaia import acad_live, approvals, autocad_draw, cli

SECTION = Path(__file__).resolve().parents[1] / "fixtures" / "etabs_section" / "rect.json"


# ---- a fake AutoCAD COM object ------------------------------------------------------------------


class _Ent:
    def __init__(self, kind, args, handle):
        self.kind, self.args, self.Handle = kind, args, handle
        self.Layer, self.Closed, self.StyleName = "0", False, None

    def AppendOuterLoop(self, loop):
        pass

    def Evaluate(self):
        pass

    def Delete(self):
        pass


class _Layer:
    Color = 7


class _Layers:
    def __init__(self):
        self.names = []

    def Add(self, name):
        self.names.append(name)
        return _Layer()


class _DimStyles:
    def __init__(self, known):
        self.known = known

    def Item(self, name):
        if name not in self.known:
            raise RuntimeError(f"no existe el estilo {name}")


class _ModelSpace:
    def __init__(self):
        self.ents: list[_Ent] = []

    def _add(self, kind, *args):
        ent = _Ent(kind, args, f"H{len(self.ents) + 1}")
        self.ents.append(ent)
        return ent

    def AddLightWeightPolyline(self, pts):
        return self._add("polyline", list(pts.value))

    def AddCircle(self, centre, radius):
        return self._add("circle", centre, radius)

    def AddHatch(self, *a):
        return self._add("hatch", *a)

    def AddDimRotated(self, *a):
        return self._add("dim", *a)

    def AddText(self, text, at, height):
        return self._add("text", text, at, height)


class FakeAcad:
    FullName = "C:/planos/estructuras.dwg"

    def __init__(self, extents=((0.0, 0.0), (0.0, 0.0)), dimstyles=("ESCALA 1-25",)):
        self.ModelSpace, self.Layers, self.DimStyles = _ModelSpace(), _Layers(), _DimStyles(set(dimstyles))
        self.extents, self.marks, self.regens = extents, [], 0

    def GetVariable(self, name):
        return self.extents[0] if name == "EXTMIN" else self.extents[1]

    def StartUndoMark(self):
        self.marks.append("start")

    def EndUndoMark(self):
        self.marks.append("end")

    def Regen(self, _):
        self.regens += 1

    def texts(self):
        return [e.args[0] for e in self.ModelSpace.ents if e.kind == "text"]

    def outlines(self):
        """x extent (drawing units) of each closed concrete outline, in drawing order."""
        spans = []
        for e in self.ModelSpace.ents:
            if e.kind == "polyline" and e.Layer == "PLACAIA-CONCRETO":
                xs = e.args[0][0::2]
                spans.append((min(xs), max(xs)))
        return spans


# ---- fixtures: two sections, a result file and an approval file --------------------------------------


def _section(folder: Path, pier: str, stories: list[str]) -> Path:
    data = json.loads(SECTION.read_text(encoding="utf-8"))
    data["source"]["pier"], data["source"]["stories"], data["source"]["story"] = pier, stories, stories[0]
    path = folder / f"{pier}_{stories[0]}-{stories[-1]}.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


def _entry(path: Path, id_=1, pier="P1", **extra) -> dict:
    return {"id": id_, "pier": pier, "section_name": path.name, "section_sha256": approvals.sha256_file(path),
            "passes": True, **extra}


def _approval(folder: Path, sections: list[Path], engineer="Ing. Ana Quispe", cip="123456", **top) -> Path:
    doc = {"engineer": engineer, "cip": cip, "signed_at": "2026-11-28T10:00:00Z",
           "approvals": [_entry(p, i + 1, p.name.split("_")[0]) for i, p in enumerate(sections)], **top}
    path = folder / "approval.json"
    path.write_text(json.dumps(doc), encoding="utf-8")
    return path


def _result(folder: Path, sections: list[Path], extra_groups=()) -> Path:
    groups = [{"stories": ["N1", "N2"], "found": True, "section": str(p)} for p in sections] + list(extra_groups)
    path = folder / "resultado_design.json"
    path.write_text(json.dumps({"pier": "P1", "groups": groups}), encoding="utf-8")
    return path


@pytest.fixture
def two(tmp_path):
    a, b = _section(tmp_path, "P1", ["N1", "N2"]), _section(tmp_path, "P2", ["N3", "N4"])
    return tmp_path, a, b


@pytest.fixture
def acad(monkeypatch):
    fake = FakeAcad()
    monkeypatch.setattr(acad_live, "connect", lambda: fake)
    return fake


@pytest.fixture
def no_acad(monkeypatch):
    def closed():
        raise RuntimeError("AutoCAD no está abierto o no tiene un dibujo activo")

    monkeypatch.setattr(acad_live, "connect", closed)


def _forbid_autocad(monkeypatch):
    monkeypatch.setattr(acad_live, "connect", lambda: pytest.fail("AutoCAD must not be touched"))


# ---- drawing --------------------------------------------------------------------------------------


def test_draws_one_approved_section_in_one_undo_step_on_placaia_layers(tmp_path, acad):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    out = autocad_draw.draw([sec], _approval(tmp_path, [sec]), scale=0.01)
    assert (out["mode"], out["drawn"], out["autocad_open"], out["drawing"]) == ("autocad", 1, True, acad.FullName)
    assert out["engineer"] == "Ing. Ana Quispe" and out["cip"] == "123456"
    assert out["details"][0]["approval_id"] == 1 and out["dxf"] is None
    assert acad.marks == ["start", "end"] and acad.regens == 1
    assert acad.Layers.names and all(n.startswith("PLACAIA-") for n in acad.Layers.names)
    assert any("PLACA P1 (1er @ 2do NIVEL)" in t for t in acad.texts())


def test_details_are_laid_out_side_by_side_with_their_own_titles(two, acad):
    folder, a, b = two
    out = autocad_draw.draw([a, b], _approval(folder, [a, b]), scale=0.01)
    assert out["drawn"] == 2
    (a0, a1), (b0, b1) = acad.outlines()
    assert b0 > a1 > a0, "the second detail must start to the right of the first one"
    titles = " ".join(acad.texts())
    assert "PLACA P1 (1er @ 2do NIVEL)" in titles and "PLACA P2 (3er @ 4to NIVEL)" in titles
    assert acad.marks == ["start", "end"], "both details are a single undo step"


def test_a_new_detail_goes_to_the_right_of_what_is_already_drawn(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    fake = FakeAcad(extents=((0.0, 0.0), (80.0, 30.0)))
    monkeypatch.setattr(acad_live, "connect", lambda: fake)
    autocad_draw.draw([sec], _approval(tmp_path, [sec]), scale=0.01)
    assert fake.outlines()[0][0] > 80.0


def test_all_from_draws_every_found_group_of_the_result_and_reports_those_without_a_layout(two, acad):
    folder, a, b = two
    unsolved = {"stories": ["N5"], "found": False, "reason": "sin armado"}
    result = _result(folder, [a, b], extra_groups=[unsolved])
    out = autocad_draw.draw([], _approval(folder, [a, b]), all_from=result)
    assert out["drawn"] == 2
    assert out["skipped"] == [{"section": None, "stories": ["N5"], "reason": "sin armado"}]


def test_sections_listed_twice_are_drawn_once(two, acad):
    folder, a, b = two
    out = autocad_draw.draw([a], _approval(folder, [a, b]), all_from=_result(folder, [a, b]))
    assert out["drawn"] == 2


def test_a_dimension_style_missing_in_the_drawing_is_reported_not_fatal(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    fake = FakeAcad(dimstyles=())
    monkeypatch.setattr(acad_live, "connect", lambda: fake)
    out = autocad_draw.draw([sec], _approval(tmp_path, [sec]), dimstyle="ESCALA 1-25")
    assert out["drawn"] == 1 and out["dimstyle"] is None and "ESCALA 1-25" in out["warning"]


# ---- DXF fallback -------------------------------------------------------------------------------------


def test_without_autocad_a_single_dxf_with_all_details_is_written_and_reported(two, no_acad):
    folder, a, b = two
    target = folder / "salida" / "detalles.dxf"
    out = autocad_draw.draw([a, b], _approval(folder, [a, b]), dxf_out=target)
    assert (out["mode"], out["autocad_open"], out["drawn"], out["drawing"]) == ("dxf", False, 2, None)
    assert out["dxf"] == str(target) and target.exists()
    texts = [e.dxf.text for e in ezdxf.readfile(target).modelspace() if e.dxftype() == "TEXT"]
    assert any("PLACA P1" in t for t in texts) and any("PLACA P2" in t for t in texts)
    xs = {}
    for e in ezdxf.readfile(target).modelspace():
        if e.dxftype() == "LWPOLYLINE" and e.dxf.layer == "CONCRETO":
            pts = [p[0] for p in e.get_points("xy")]
            xs[len(xs)] = (min(pts), max(pts))
    assert xs[1][0] > xs[0][1], "details must not overlap in the DXF either"


def test_the_dxf_defaults_next_to_the_first_section(tmp_path, no_acad):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    out = autocad_draw.draw([sec], _approval(tmp_path, [sec]))
    assert Path(out["dxf"]).parent == tmp_path and Path(out["dxf"]).exists()


# ---- never draw without a valid approval ---------------------------------------------------------------


@pytest.mark.parametrize("engineer, cip, msg", [
    ("", "123456", "nombre"), ("   ", "123456", "nombre"),
    ("Ing. Ana Quispe", "", "CIP"), ("Ing. Ana Quispe", "  ", "CIP"),
])
def test_refuses_an_approval_without_name_or_cip(tmp_path, monkeypatch, engineer, cip, msg):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match=msg):
        autocad_draw.draw([sec], _approval(tmp_path, [sec], engineer=engineer, cip=cip))
    assert not list(tmp_path.glob("*.dxf")), "no DXF fallback either"


def test_refuses_when_the_approval_names_another_section_fingerprint(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    path = _approval(tmp_path, [sec])
    doc = json.loads(path.read_text())
    doc["approvals"][0]["section_sha256"] = "0" * 64
    path.write_text(json.dumps(doc))
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="cambió|huella"):
        autocad_draw.draw([sec], path)


def test_refuses_a_section_edited_after_it_was_approved(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    path = _approval(tmp_path, [sec])
    sec.write_text(sec.read_text(encoding="utf-8").replace('"fc": 350.0', '"fc": 280.0'), encoding="utf-8")
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="cambió|huella"):
        autocad_draw.draw([sec], path)


def test_refuses_an_approval_of_a_design_that_did_not_pass(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    path = _approval(tmp_path, [sec])
    doc = json.loads(path.read_text())
    doc["approvals"][0]["passes"] = False
    path.write_text(json.dumps(doc))
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="no cumple"):
        autocad_draw.draw([sec], path)


def test_refuses_the_whole_batch_when_one_group_is_not_approved(two, monkeypatch):
    folder, a, b = two
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="P2_N3-N4.json.*sin aprobación"):
        autocad_draw.draw([], _approval(folder, [a]), all_from=_result(folder, [a, b]))


def test_refuses_an_approval_file_without_approvals_or_unreadable(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    _forbid_autocad(monkeypatch)
    empty = tmp_path / "empty.json"
    empty.write_text(json.dumps({"engineer": "Ing. Ana Quispe", "cip": "1", "approvals": []}))
    with pytest.raises(PermissionError, match="sin aprobación"):
        autocad_draw.draw([sec], empty)
    with pytest.raises(PermissionError, match="no se pudo leer"):
        autocad_draw.draw([sec], tmp_path / "missing.json")
    bad = tmp_path / "bad.json"
    bad.write_text("not json")
    with pytest.raises(PermissionError, match="no se pudo leer"):
        autocad_draw.draw([sec], bad)


def test_an_entry_with_its_own_blank_cip_is_refused_even_if_the_signature_has_one(tmp_path, monkeypatch):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    path = _approval(tmp_path, [sec])
    doc = json.loads(path.read_text())
    doc["approvals"][0]["cip"] = " "
    path.write_text(json.dumps(doc))
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="CIP"):
        autocad_draw.draw([sec], path)


def test_nothing_to_draw_is_an_error(tmp_path):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    with pytest.raises(ValueError, match="nada que dibujar"):
        autocad_draw.draw([], _approval(tmp_path, [sec]))


def test_the_spanish_field_names_of_a_hand_written_approval_are_accepted(tmp_path, acad):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    path = _approval(tmp_path, [sec])
    doc = json.loads(path.read_text())
    doc["nombre"], doc["cip"] = doc.pop("engineer"), "99"
    path.write_text(json.dumps(doc))
    assert autocad_draw.draw([sec], path)["engineer"] == "Ing. Ana Quispe"


# ---- command line ----------------------------------------------------------------------------------


def test_cli_draw_json_contract_for_a_drawn_batch(two, acad, capsys):
    folder, a, b = two
    code = cli.main(["draw", "--section", str(a), "--approval", str(_approval(folder, [a, b])),
                     "--all-from", str(_result(folder, [a, b])), "--json"])
    out = capsys.readouterr().out
    doc = json.loads(out)  # stdout carries ONE document and nothing else
    assert code == 0 and doc["mode"] == "autocad" and doc["drawn"] == 2


def test_cli_draw_reports_the_dxf_fallback(two, no_acad, capsys):
    folder, a, b = two
    code = cli.main(["draw", "--section", str(a), "--approval", str(_approval(folder, [a])),
                     "--dxf-out", str(folder / "d.dxf"), "--json"])
    doc = json.loads(capsys.readouterr().out)
    assert code == 0 and doc["mode"] == "dxf" and doc["autocad_open"] is False and doc["dxf"].endswith("d.dxf")


def test_cli_draw_refusal_is_exit_2_with_its_own_kind_and_draws_nothing(tmp_path, monkeypatch, capsys):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    _forbid_autocad(monkeypatch)
    code = cli.main(["draw", "--section", str(sec), "--approval", str(_approval(tmp_path, [sec], cip="")), "--json"])
    doc = json.loads(capsys.readouterr().out)
    assert code == 2 and doc["kind"] == "approval_refused" and "CIP" in doc["error"]


def test_cli_draw_needs_something_to_draw(tmp_path, capsys):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    code = cli.main(["draw", "--approval", str(_approval(tmp_path, [sec])), "--json"])
    assert code == 2 and "nada que dibujar" in json.loads(capsys.readouterr().out)["error"]


def test_cli_draw_text_report(tmp_path, acad, capsys):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    assert cli.main(["draw", "--section", str(sec), "--approval", str(_approval(tmp_path, [sec]))]) == 0
    assert "Dibujado en AutoCAD: 1 detalle" in capsys.readouterr().out


def test_the_original_section_file_is_not_modified(tmp_path, acad):
    sec = _section(tmp_path, "P1", ["N1", "N2"])
    before = shutil.copy(sec, tmp_path / "copy.json")
    autocad_draw.draw([sec], _approval(tmp_path, [sec]))
    assert approvals.sha256_file(sec) == approvals.sha256_file(before)


# ---- one-click draft (MVP) ------------------------------------------------------------------------


def test_a_draft_draws_without_approval_and_every_detail_is_stamped_unapproved(two, acad):
    _, a, b = two
    out = autocad_draw.draw([a, b], None, draft=True)
    assert out["mode"] == "autocad" and out["drawn"] == 2 and out["draft"] is True
    assert out["engineer"] is None and out["cip"] is None
    assert all(d["approval_id"] is None for d in out["details"])
    titles = [t for t in acad.texts() if autocad_draw.DRAFT_STAMP in t]
    assert len(titles) == 2


def test_plans_without_approval_and_without_draft_are_refused(two, monkeypatch):
    _, a, _ = two
    _forbid_autocad(monkeypatch)
    with pytest.raises(PermissionError, match="CIP"):
        autocad_draw.draw([a], None)
    with pytest.raises(ValueError, match="borrador"):
        autocad_draw.draw([a], "aprobacion.json", draft=True)
