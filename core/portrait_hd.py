"""Optional native crop storage for Recipe A. All geometry remains in master pixels."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, PngImagePlugin


KEY = "l2d_native_crop"


def native_path(layer: Path) -> Path:
    return layer.parent / ".hd" / layer.name


def valid_hd_size(size, bounds_size) -> bool:
    width, height = size
    w, h = bounds_size
    return width > w > 0 and height > h > 0 and abs(width*h - height*w) <= max(w, h)


def split_native(native: Image.Image, right: np.ndarray, left: np.ndarray, mid_x: float):
    """Use the 1x split as ownership labels, preserving native antialiased contour pixels."""
    pixels = np.asarray(native)
    count, components = cv2.connectedComponents((pixels[..., 3] > 0).astype(np.uint8))
    owners = (right > 0).astype(np.uint8) + 2 * (left > 0).astype(np.uint8)
    projected = cv2.resize(owners, native.size, interpolation=cv2.INTER_NEAREST_EXACT)
    on_right = np.bincount(components[projected == 1], minlength=count) > 0
    on_left = np.bincount(components[projected == 2], minlength=count) > 0
    on_right[0] = on_left[0] = False
    # A faint bridge can join both sides at native resolution. Preserve the approved
    # assignments in that case, only using the split coordinate for unlabelled pixels.
    ambiguous = (on_right & on_left)[components]
    right_half = (np.arange(native.width) + .5) * owners.shape[1] < mid_x * native.width
    use_right = (projected == 1) | ((projected == 0) & right_half)
    for visible in (on_right[components] & (~ambiguous | use_right),
                    on_left[components] & (~ambiguous | ~use_right)):
        yield Image.fromarray(np.where(visible[..., None], pixels, 0))


def save_layer(layer: Path, full: Image.Image, native: Image.Image | None, box: list[int]) -> None:
    layer.parent.mkdir(parents=True, exist_ok=True)
    full.save(layer, format="PNG")
    if native is not None and native.getchannel("A").getbbox():
        attach_native(layer, native, box)


def attach_native(layer: Path, native: Image.Image, box: list[float]) -> None:
    """Attach an already registered RGBA crop, leaving the reviewed 1x layer untouched.

    box is the whole crop's [left, top, right, bottom] in master coordinates.
    """
    x0, y0, x1, y1 = box
    if (native.mode != "RGBA" or not valid_hd_size(native.size, (x1-x0, y1-y0))
            or not native.getchannel("A").getbbox()):
        raise ValueError(f"{layer.name}: expected nonempty higher-density RGBA with matching aspect")
    side = native_path(layer)
    side.parent.mkdir(parents=True, exist_ok=True)
    tag = dict(box=box, native=hashlib.sha256(native.tobytes()).hexdigest(),
               projection=hashlib.sha256(layer.read_bytes()).hexdigest())
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text(KEY, json.dumps(tag))
    # Strip unrelated source metadata, including original file paths.
    Image.fromarray(np.asarray(native)).save(side, format="PNG", pnginfo=metadata)


def attached_native(layer: Path) -> tuple[Image.Image, list[float]] | None:
    """An edit to either half of a pair invalidates the registration."""
    side = native_path(layer)
    if not side.is_file():
        return None
    with Image.open(side) as source:
        if KEY not in source.info or source.mode != "RGBA":
            return None
        tag = json.loads(source.info[KEY])
        if hashlib.sha256(layer.read_bytes()).hexdigest() != tag["projection"]:
            return None
        if hashlib.sha256(source.tobytes()).hexdigest() != tag["native"]:
            return None
        x0, y0, x1, y1 = tag["box"]
        if not valid_hd_size(source.size, (x1-x0, y1-y0)):
            raise ValueError(f"Invalid native reference box for {layer.name}")
        return source.copy(), tag["box"]


def native_crop(layer: Path, bounds: list[int]) -> Image.Image | None:
    """Project the exact 1x union frame onto the original crop, including transparent pad."""
    pair = attached_native(layer)
    if not pair:
        return None
    source, (x0, y0, x1, y1) = pair
    bw, bh = x1 - x0, y1 - y0
    x, y, w, h = bounds
    # Round down for non-integral density. Neither axis is ever enlarged.
    size = math.floor(w * source.width / bw), math.floor(h * source.height / bh)
    if not valid_hd_size(size, (w, h)):
        return None
    rect = ((x - x0) * source.width / bw, (y - y0) * source.height / bh,
            (x + w - x0) * source.width / bw, (y + h - y0) * source.height / bh)
    if all(v.is_integer() for v in rect):
        return source.crop(tuple(map(int, rect)))
    # Fractional boundaries need a subpixel translation. Mapping the exact extent
    # rather than rounding its origin keeps the base and every variant on one UV grid.
    return source.transform(size, Image.Transform.EXTENT, rect, Image.Resampling.BICUBIC)


def validate_hd_parts(part: dict, export: Path) -> None:
    """Check optional textures independently; never use them to build the 1x skeleton."""
    alternates = part.get("hd_variants", {})
    if not isinstance(alternates, dict) or not alternates.keys() <= part.get("variants", {}).keys():
        raise ValueError(f"{part['id']}: HD variants require corresponding baseline textures")
    for name in ([part["hd_file"]] if "hd_file" in part else []) + list(alternates.values()):
        path = (export / name).resolve()
        if not path.is_relative_to(export):
            raise ValueError("HD texture outside export directory")
        w, h = part["bounds"][2:]
        with Image.open(path) as img:
            if (img.mode != "RGBA" or not valid_hd_size(img.size, (w, h))
                    or not img.getchannel("A").getbbox()):
                raise ValueError(f"{name}: expected nonempty HD RGBA larger than bounds with matching aspect")
