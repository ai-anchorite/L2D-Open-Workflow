"""Pluggable single-image AI layer extraction backends, settings, and background job manager."""

from .base import ExtractionError, ExtractionJob, JobManager, load_settings, mask_settings, save_settings
from .comfyui_extractor import probe_comfyui, run_comfyui_extraction
from .gemini_extractor import DEFAULT_GEMINI_MODEL, GEMINI_MODELS, PORTRAIT_PRESETS, run_gemini_extraction

__all__ = [
    "DEFAULT_GEMINI_MODEL",
    "ExtractionError",
    "ExtractionJob",
    "GEMINI_MODELS",
    "JobManager",
    "PORTRAIT_PRESETS",
    "load_settings",
    "mask_settings",
    "probe_comfyui",
    "run_comfyui_extraction",
    "run_gemini_extraction",
    "save_settings",
]
