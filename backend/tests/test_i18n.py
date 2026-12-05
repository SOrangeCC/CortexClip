"""Translation tables: parity, fallback and interpolation."""

from __future__ import annotations

import json
from pathlib import Path

from app.i18n import available_languages, load_language, set_language, tr

I18N = Path(__file__).resolve().parents[1] / "app" / "i18n"


def test_language_files_have_identical_nonempty_keys():
    tables = {}
    for path in I18N.glob("*.json"):
        tables[path.stem] = json.loads(path.read_text(encoding="utf-8"))
    assert "en_US" in tables and "zh_CN" in tables
    keys = set(tables["en_US"])
    for name, table in tables.items():
        assert set(table) == keys, name
        assert all(isinstance(value, str) and value for value in table.values())


def test_translation_interpolates_and_falls_back():
    set_language("en_US")
    assert tr("app_title")
    assert tr("msg_opened_project", name="demo").endswith("demo")
    assert tr("no_such_key_here") == "«no_such_key_here»"
    set_language("zh_CN")
    assert tr("app_title") != "no_such_key_here"


def test_available_languages_are_discovered():
    names = available_languages()
    assert "en_US" in names
    assert "zh_CN" in names


def test_load_language_ignores_unknown_names():
    assert load_language("xx_XX") is False
    assert load_language("en_US") is True
