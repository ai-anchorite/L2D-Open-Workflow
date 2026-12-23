"""Shared extraction utilities: local settings, RGBA matte cleanup, and async job runner."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
from datetime import datetime
import os
from pathlib import Path
import threading
import time
import uuid
from typing import Any, Callable

import cv2
import numpy as np
from PIL import Image

from core.rig_io import read_json, write_json
from core.wash_helper import defringe_rgba


class ExtractionError(RuntimeError):
    """Raised when an AI extraction backend fails or is cancelled."""


DEFAULT_COMFYUI_URL = "http://127.0.0.1:8188"
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash-image"


def settings_path(root_dir: Path) -> Path:
    return Path(root_dir).resolve() / "library" / "settings.json"


def load_settings(root_dir: Path) -> dict[str, Any]:
    path = settings_path(root_dir)
    stored = read_json(path) if path.is_file() else {}
    if not isinstance(stored, dict):
        stored = {}
    comfy_url = str(stored.get("comfyui_url") or os.environ.get("L2D_COMFYUI_URL") or DEFAULT_COMFYUI_URL).strip().rstrip("/")
    gemini_model = str(stored.get("gemini_model") or DEFAULT_GEMINI_MODEL).strip()
    gemini_key = str(stored.get("gemini_api_key") or os.environ.get("GEMINI_API_KEY") or "").strip()
    return {
        "comfyui_url": comfy_url or DEFAULT_COMFYUI_URL,
        "gemini_model": gemini_model or DEFAULT_GEMINI_MODEL,
        "gemini_api_key": gemini_key,
        "gemini_key_source": "settings" if stored.get("gemini_api_key") else ("env" if os.environ.get("GEMINI_API_KEY") else "none"),
    }


def mask_settings(raw: dict[str, Any]) -> dict[str, Any]:
    key = str(raw.get("gemini_api_key") or "")
    hint = f"{key[:4]}…{key[-4:]}" if len(key) >= 10 else ("set" if key else "")
    return {
        "comfyui_url": raw.get("comfyui_url", DEFAULT_COMFYUI_URL),
        "gemini_model": raw.get("gemini_model", DEFAULT_GEMINI_MODEL),
        "has_gemini_key": bool(key),
        "gemini_key_hint": hint,
        "gemini_key_source": raw.get("gemini_key_source", "none"),
    }


def save_settings(root_dir: Path, patch: dict[str, Any]) -> dict[str, Any]:
    path = settings_path(root_dir)
    current = read_json(path) if path.is_file() else {}
    if not isinstance(current, dict):
        current = {}
    if "comfyui_url" in patch:
        val = str(patch["comfyui_url"] or "").strip().rstrip("/")
        if val and not (val.startswith("http://") or val.startswith("https://")):
            raise ValueError("ComfyUI URL must start with http:// or https://")
        current["comfyui_url"] = val or DEFAULT_COMFYUI_URL
    if "gemini_model" in patch:
        val = str(patch["gemini_model"] or "").strip()
        if val:
            current["gemini_model"] = val
    if "gemini_api_key" in patch:
        val = str(patch["gemini_api_key"] or "").strip()
        if val:
            current["gemini_api_key"] = val
        else:
            current.pop("gemini_api_key", None)
    write_json(path, current)
    return load_settings(root_dir)


def floodfill_white_bg_to_rgba(
    im: Image.Image,
    *,
    white_tol: int = 24,
    feather: int = 1,
) -> Image.Image:
    """Convert an image generated on a solid white (#FFFFFF) studio backdrop into clean RGBA.

    Only exterior pixels connected to the image border that are near-white are keyed out,
    so white interior elements (eye sclera, white clothing, highlights) stay 100% opaque.
    """
    rgba = im.convert("RGBA")
    arr = np.asarray(rgba).copy()
    h, w, _ = arr.shape

    # If the image already has meaningful exterior transparency, just clean and defringe it.
    border_alpha = np.concatenate([arr[0, :, 3], arr[-1, :, 3], arr[:, 0, 3], arr[:, -1, 3]])
    if float((border_alpha < 32).mean()) > 0.25:
        arr[arr[..., 3] < 8, :3] = 0
        arr[arr[..., 3] < 8, 3] = 0
        return defringe_rgba(Image.fromarray(arr, mode="RGBA"))

    rgb = arr[..., :3].astype(np.int16)
    # Near-white test: all channels close to 255 and low chroma saturation.
    min_c = rgb.min(axis=-1)
    max_c = rgb.max(axis=-1)
    near_white = (min_c >= (255 - white_tol)) & ((max_c - min_c) <= max(14, white_tol // 2 + 8))

    # Flood-fill from every near-white pixel touching the outer border.
    bg_mask = np.zeros((h, w), dtype=np.uint8)
    visited = np.zeros((h, w), dtype=np.uint8)
    q: deque[tuple[int, int]] = deque()

    def seed(y: int, x: int) -> None:
        if near_white[y, x] and not visited[y, x]:
            visited[y, x] = 1
            bg_mask[y, x] = 1
            q.append((y, x))

    for x in range(w):
        seed(0, x)
        seed(h - 1, x)
    for y in range(h):
        seed(y, 0)
        seed(y, w - 1)

    while q:
        cy, cx = q.popleft()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and near_white[ny, nx]:
                visited[ny, nx] = 1
                bg_mask[ny, nx] = 1
                q.append((ny, nx))

    alpha = np.where(bg_mask > 0, 0, 255).astype(np.uint8)

    # Soften 1-pixel exterior anti-alias edge against white backdrop so outlines stay crisp.
    if feather > 0 and np.any(bg_mask) and np.any(alpha > 0):
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        edge = (cv2.dilate(bg_mask, kernel, iterations=1) > 0) & (bg_mask == 0)
        if np.any(edge):
            lum = rgb[edge].mean(axis=-1)
            # Pixels right on the border that are very bright get proportional transparency.
            soft = np.clip((255.0 - lum) / max(1.0, float(white_tol) * 1.8), 0.0, 1.0)
            # Only attenuate bright fringe pixels; keep dark ink lines solid.
            fringe = lum > (255.0 - white_tol * 2.2)
            new_a = np.where(fringe, np.round(soft * 255.0), 255.0).astype(np.uint8)
            alpha[edge] = new_a

    arr[..., 3] = alpha
    arr[alpha == 0, :3] = 0
    cleaned = defringe_rgba(Image.fromarray(arr, mode="RGBA"))
    return cleaned


@dataclass
class ExtractionJob:
    id: str
    task_id: str
    backend: str
    status: str = "queued"  # queued | running | completed | failed | cancelled
    progress: float = 0.0
    step: int = 0
    total_steps: int = 0
    message: str = ""
    logs: list[str] = field(default_factory=list)
    result: dict[str, Any] | None = None
    error: str | None = None
    created_at: str = field(default_factory=lambda: datetime.now().isoformat(timespec="seconds"))
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    _cancel_event: threading.Event = field(default_factory=threading.Event, repr=False)

    def cancelled(self) -> bool:
        return self._cancel_event.is_set()

    def cancel(self) -> None:
        self._cancel_event.set()
        if self.status in ("queued", "running"):
            self.status = "cancelled"
            self.message = "Cancellation requested…"

    def update(self, *, progress: float | None = None, step: int | None = None, total_steps: int | None = None, message: str | None = None) -> None:
        if progress is not None:
            self.progress = max(0.0, min(1.0, float(progress)))
        if step is not None:
            self.step = int(step)
        if total_steps is not None:
            self.total_steps = int(total_steps)
        if message is not None:
            self.message = message
            self.logs.append(message)
            if len(self.logs) > 80:
                self.logs = self.logs[-80:]

    def to_dict(self) -> dict[str, Any]:
        end = self.finished_at or time.time()
        return {
            "id": self.id,
            "task_id": self.task_id,
            "backend": self.backend,
            "status": self.status,
            "progress": round(self.progress, 4),
            "step": self.step,
            "total_steps": self.total_steps,
            "message": self.message,
            "logs": list(self.logs[-25:]),
            "result": self.result,
            "error": self.error,
            "created_at": self.created_at,
            "elapsed_s": round(max(0.0, end - self.started_at), 1),
        }


class JobManager:
    """Thread-safe background runner for long-running AI extraction jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, ExtractionJob] = {}

    def start(self, task_id: str, backend: str, runner: Callable[[ExtractionJob], dict[str, Any]]) -> ExtractionJob:
        with self._lock:
            # Prevent two concurrent extraction jobs mutating the same task directory.
            for existing in self._jobs.values():
                if existing.task_id == task_id and existing.status in ("queued", "running"):
                    raise ValueError(f"An extraction job is already running for '{task_id}' ({existing.id}).")
            job = ExtractionJob(id=uuid.uuid4().hex[:12], task_id=task_id, backend=backend, status="running", message="Starting extraction…")
            self._jobs[job.id] = job
            # Keep memory bounded to last 50 jobs.
            if len(self._jobs) > 50:
                oldest = next(iter(self._jobs))
                if self._jobs[oldest].status not in ("queued", "running"):
                    self._jobs.pop(oldest, None)

        def _worker() -> None:
            try:
                res = runner(job)
                if job.cancelled():
                    job.status = "cancelled"
                    job.message = "Cancelled"
                else:
                    job.status = "completed"
                    job.progress = 1.0
                    job.result = res
                    if not job.message or job.message.endswith("…"):
                        job.message = "Extraction complete"
            except Exception as exc:
                if job.cancelled():
                    job.status = "cancelled"
                    job.message = "Cancelled"
                else:
                    job.status = "failed"
                    job.error = str(exc)
                    job.message = f"Failed: {exc}"
            finally:
                job.finished_at = time.time()

        thread = threading.Thread(target=_worker, name=f"l2d-extract-{job.id}", daemon=True)
        thread.start()
        return job

    def get(self, job_id: str) -> ExtractionJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def latest_for_task(self, task_id: str) -> ExtractionJob | None:
        with self._lock:
            matches = [j for j in self._jobs.values() if j.task_id == task_id]
            return matches[-1] if matches else None

    def cancel(self, job_id: str) -> ExtractionJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                job.cancel()
            return job
