"""Fast local real-street routing engine backed by OpenStreetMap road data."""

from __future__ import annotations

import heapq
import json
import math
import random
from pathlib import Path

EARTH_RADIUS_M = 6_371_000.0


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Return great-circle distance in meters between two WGS-84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = phi2 - phi1
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))


class StreetRouter:
    """A* shortest-path router over a pre-cached OSM street graph."""

    def __init__(self, graph_path: str | Path, grid_size: int = 24) -> None:
        with Path(graph_path).open("r", encoding="utf-8") as f:
            data = json.load(f)

        self.bbox = data["bbox"]
        self.nodes: list[tuple[float, float]] = [(float(lat), float(lon)) for lat, lon in data["nodes"]]
        n = len(self.nodes)
        if n == 0:
            raise ValueError(f"Street graph at {graph_path} contains no nodes")

        self.adj: list[list[tuple[int, float]]] = [[] for _ in range(n)]
        for u, v in data["edges"]:
            lat1, lon1 = self.nodes[u]
            lat2, lon2 = self.nodes[v]
            dist = haversine_m(lat1, lon1, lat2, lon2)
            self.adj[u].append((v, dist))
            self.adj[v].append((u, dist))

        self._grid_size = grid_size
        self._lat_min = float(self.bbox["lat_min"])
        self._lat_max = float(self.bbox["lat_max"])
        self._lon_min = float(self.bbox["lon_min"])
        self._lon_max = float(self.bbox["lon_max"])
        self._lat_span = max(self._lat_max - self._lat_min, 1e-6)
        self._lon_span = max(self._lon_max - self._lon_min, 1e-6)
        self._bbox_nodes: list[tuple[float, float]] = [
            (lat, lon)
            for lat, lon in self.nodes
            if self._lat_min <= lat <= self._lat_max and self._lon_min <= lon <= self._lon_max
        ]
        self._grid: dict[tuple[int, int], list[int]] = {}
        for idx, (lat, lon) in enumerate(self.nodes):
            cell = self._cell_for(lat, lon)
            self._grid.setdefault(cell, []).append(idx)

    def _cell_for(self, lat: float, lon: float) -> tuple[int, int]:
        r = min(max(int(((lat - self._lat_min) / self._lat_span) * self._grid_size), 0), self._grid_size - 1)
        c = min(max(int(((lon - self._lon_min) / self._lon_span) * self._grid_size), 0), self._grid_size - 1)
        return (r, c)

    def nearest_node(self, lat: float, lon: float) -> int:
        """Return index of the closest street graph node to (lat, lon)."""
        cr, cc = self._cell_for(lat, lon)
        candidates: list[int] = []
        for radius in range(self._grid_size):
            for dr in range(-radius, radius + 1):
                for dc in range(-radius, radius + 1):
                    if abs(dr) != radius and abs(dc) != radius:
                        continue
                    candidates.extend(self._grid.get((cr + dr, cc + dc), ()))
            if candidates:
                break

        if not candidates:
            candidates = list(range(len(self.nodes)))

        best_idx = candidates[0]
        best_dist = float("inf")
        for idx in candidates:
            nlat, nlon = self.nodes[idx]
            d = (nlat - lat) ** 2 + (nlon - lon) ** 2
            if d < best_dist:
                best_dist = d
                best_idx = idx
        return best_idx

    def random_point(self, rng: random.Random | None = None) -> tuple[float, float]:
        """Return a random (lat, lon) coordinate on a real street node inside the bounding box."""
        picker = rng if rng is not None else random
        pool = self._bbox_nodes or self.nodes
        return pool[picker.randrange(len(pool))]

    def route(
        self, start_lat: float, start_lon: float, end_lat: float, end_lon: float
    ) -> tuple[list[tuple[float, float]], list[float]]:
        """Compute A* street route and cumulative distances in meters.

        Returns (waypoints, cumulative_distances_m) where waypoints[0] is
        (start_lat, start_lon) and waypoints[-1] is (end_lat, end_lon).
        """
        start_node = self.nearest_node(start_lat, start_lon)
        end_node = self.nearest_node(end_lat, end_lon)

        if start_node == end_node:
            waypoints = [(start_lat, start_lon), (end_lat, end_lon)]
            return waypoints, _cumulative_distances(waypoints)

        goal_lat, goal_lon = self.nodes[end_node]
        open_heap: list[tuple[float, float, int]] = [(0.0, 0.0, start_node)]
        g_score: dict[int, float] = {start_node: 0.0}
        came_from: dict[int, int] = {}
        closed: set[int] = set()

        while open_heap:
            _, curr_g, curr = heapq.heappop(open_heap)
            if curr == end_node:
                break
            if curr in closed:
                continue
            closed.add(curr)

            for nxt, edge_dist in self.adj[curr]:
                if nxt in closed:
                    continue
                tentative_g = curr_g + edge_dist
                if tentative_g < g_score.get(nxt, float("inf")):
                    g_score[nxt] = tentative_g
                    came_from[nxt] = curr
                    nlat, nlon = self.nodes[nxt]
                    f = tentative_g + haversine_m(nlat, nlon, goal_lat, goal_lon)
                    heapq.heappush(open_heap, (f, tentative_g, nxt))

        if end_node not in came_from:
            waypoints = [(start_lat, start_lon), (end_lat, end_lon)]
            return waypoints, _cumulative_distances(waypoints)

        node_path: list[int] = [end_node]
        curr = end_node
        while curr in came_from:
            curr = came_from[curr]
            node_path.append(curr)
        node_path.reverse()

        waypoints: list[tuple[float, float]] = [(start_lat, start_lon)]
        for nid in node_path:
            pt = self.nodes[nid]
            if pt != waypoints[-1]:
                waypoints.append(pt)
        if (end_lat, end_lon) != waypoints[-1]:
            waypoints.append((end_lat, end_lon))

        return waypoints, _cumulative_distances(waypoints)


def _cumulative_distances(waypoints: list[tuple[float, float]]) -> list[float]:
    cum = [0.0]
    for i in range(1, len(waypoints)):
        d = haversine_m(waypoints[i - 1][0], waypoints[i - 1][1], waypoints[i][0], waypoints[i][1])
        cum.append(cum[-1] + d)
    return cum


def interpolate_along_route(
    waypoints: list[tuple[float, float]],
    cum_distances: list[float],
    traveled_m: float,
) -> tuple[float, float, bool]:
    """Return (lat, lon, arrived) at traveled_m along the route."""
    total_m = cum_distances[-1]
    if total_m <= 0.0 or traveled_m >= total_m:
        return waypoints[-1][0], waypoints[-1][1], True

    if traveled_m <= 0.0:
        return waypoints[0][0], waypoints[0][1], False

    # Binary search for segment
    lo, hi = 0, len(cum_distances) - 2
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if cum_distances[mid] <= traveled_m:
            lo = mid
        else:
            hi = mid - 1

    seg_start = cum_distances[lo]
    seg_end = cum_distances[lo + 1]
    seg_len = seg_end - seg_start
    if seg_len <= 0.0:
        return waypoints[lo + 1][0], waypoints[lo + 1][1], False

    frac = (traveled_m - seg_start) / seg_len
    lat = waypoints[lo][0] + (waypoints[lo + 1][0] - waypoints[lo][0]) * frac
    lon = waypoints[lo][1] + (waypoints[lo + 1][1] - waypoints[lo][1]) * frac
    return round(lat, 6), round(lon, 6), False
