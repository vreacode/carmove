"""Short-lived bounding-box tracks; one helmet candidate per continuous episode.

These are camera-local track IDs, not recognized personal identities.
"""
from dataclasses import dataclass
import math

from .event_rules import Detection, intersection_over_union


@dataclass
class _Subject:
    track_id: int
    bbox: tuple
    last_seen: float
    head_hits: int = 0
    announced: bool = False
    helmet_since: float | None = None


class HelmetEventGate:
    def __init__(self, absence_seconds=10.0, helmet_clear_seconds=3.0, min_head_hits=3, iou_threshold=.2):
        self.absence_seconds = absence_seconds
        self.helmet_clear_seconds = helmet_clear_seconds
        self.min_head_hits = min_head_hits
        self.iou_threshold = iou_threshold
        self.tracks = {}
        self.next_id = 1
        self.last_timestamp = -math.inf

    def update(self, timestamp: float, detections: list[Detection]) -> list[Detection]:
        if not math.isfinite(timestamp) or timestamp < self.last_timestamp:
            raise ValueError('timestamps must be finite and non-decreasing')
        self.last_timestamp = timestamp
        self.tracks = {key: value for key, value in self.tracks.items()
                       if timestamp - value.last_seen <= self.absence_seconds}
        subjects = [d for d in detections if d.label in {'head', 'helmet'}]
        pairs = []
        for index, detection in enumerate(subjects):
            for track in self.tracks.values():
                # Match across head/helmet labels so wearing a hat does not create a new identity.
                score = intersection_over_union(track.bbox, detection.bbox)
                if score >= self.iou_threshold:
                    pairs.append((score, track.track_id, index))
        assigned, used = {}, set()
        for _, track_id, index in sorted(pairs, reverse=True):
            if index not in assigned and track_id not in used:
                assigned[index] = track_id
                used.add(track_id)
        for track in self.tracks.values():
            if track.track_id not in used:
                track.head_hits = 0
                track.helmet_since = None
        emitted = []
        for index, detection in enumerate(subjects):
            track_id = assigned.get(index)
            if track_id is None:
                track_id = self.next_id
                self.next_id += 1
                self.tracks[track_id] = _Subject(track_id, detection.bbox, timestamp)
            track = self.tracks[track_id]
            track.bbox = detection.bbox
            track.last_seen = timestamp
            if detection.label == 'helmet':
                track.head_hits = 0
                if track.helmet_since is None:
                    track.helmet_since = timestamp
                if timestamp - track.helmet_since >= self.helmet_clear_seconds:
                    track.announced = False
                continue
            track.helmet_since = None
            track.head_hits += 1
            if track.head_hits >= self.min_head_hits and not track.announced:
                track.announced = True
                emitted.append(Detection('head', detection.confidence, detection.bbox, track_id))
        return emitted
