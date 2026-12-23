"""Shared simulation configuration loader for EDOS Phase 2 load tests (M4 & M5)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "simulation_config.json"


@dataclass(frozen=True)
class BoundingBox:
    lat_min: float
    lat_max: float
    lon_min: float
    lon_max: float

    def contains(self, lat: float, lon: float) -> bool:
        return self.lat_min <= lat <= self.lat_max and self.lon_min <= lon <= self.lon_max


@dataclass(frozen=True)
class TierConfig:
    name: str
    operators: int
    incidents: int
    window_seconds: int
    required: bool
    dispatch_mode: str = "uniform"


def load_simulation_config(path: str | Path | None = None) -> dict[str, Any]:
    cfg_path = Path(path) if path else DEFAULT_CONFIG_PATH
    with cfg_path.open("r", encoding="utf-8") as f:
        return json.load(f)


def get_bounding_box(cfg: dict[str, Any]) -> BoundingBox:
    b = cfg["city_area"]["bbox"]
    return BoundingBox(
        lat_min=float(b["lat_min"]),
        lat_max=float(b["lat_max"]),
        lon_min=float(b["lon_min"]),
        lon_max=float(b["lon_max"]),
    )


def get_tier_config(cfg: dict[str, Any], tier_name: str) -> TierConfig:
    tiers = cfg["tiers"]
    if tier_name not in tiers:
        raise ValueError(f"Unknown tier '{tier_name}'. Valid tiers: {', '.join(tiers)}")
    t = tiers[tier_name]
    return TierConfig(
        name=tier_name,
        operators=int(t["operators"]),
        incidents=int(t["incidents"]),
        window_seconds=int(t["window_seconds"]),
        required=bool(t["required"]),
        dispatch_mode=str(t.get("dispatch_mode", "uniform")),
    )


def resolve_graph_path(cfg: dict[str, Any], config_path: str | Path | None = None) -> Path:
    base_dir = Path(config_path).resolve().parent if config_path else DEFAULT_CONFIG_PATH.parent
    return base_dir / cfg["city_area"]["street_graph_file"]
