"""Shared test setup: every test writes runs to its own throwaway SQLite file, never to the
engineer's real registry in %APPDATA%."""

import pytest


@pytest.fixture(autouse=True)
def isolated_run_registry(tmp_path, monkeypatch):
    monkeypatch.setenv("PLACAIA_RUNS_DB", str(tmp_path / "runs.sqlite"))
