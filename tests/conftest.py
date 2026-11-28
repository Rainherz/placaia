"""Shared test setup: every test writes runs to its own throwaway SQLite file, never to the
engineer's real registry in %APPDATA%."""

import pytest


@pytest.fixture(autouse=True)
def isolated_run_registry(tmp_path, monkeypatch):
    monkeypatch.setenv("PLACAIA_RUNS_DB", str(tmp_path / "runs.sqlite"))


@pytest.fixture
def e060_profile(monkeypatch):
    """Run the design tools with the E.060 profile as their default (the behaviour the engine had before
    the engineer's criterion became the default). For tests that check E.060 numbers, not the criterion."""
    import functools

    from placaia import core, mcp_server as srv

    for name in ("check_wall", "check_wall_biaxial", "design_shear", "check_boundary_elements", "design_confinement",
                 "core_confinement", "optimize_layout", "group_pier_stories", "design_pier", "design_building",
                 "improve_pier", "etabs_build_section", "export_memoria"):
        monkeypatch.setattr(srv, name, functools.partial(getattr(srv, name), criterio="e060"))
    for name in ("design_shear", "web_check", "check_boundaries", "design_confinement", "takeoff"):
        monkeypatch.setattr(core, name, functools.partial(getattr(core, name), criterio="e060"))
    layouts = srv._layouts
    monkeypatch.setattr(srv, "_layouts", lambda grid, cover, criterio="e060": layouts(grid, cover, "e060"))
