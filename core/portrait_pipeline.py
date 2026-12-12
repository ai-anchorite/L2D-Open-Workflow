"""Stage gates for a complete local Recipe A portrait. Run from the project root."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.mesh_builder import build_mesh_rig, read_json, write_json
from core.portrait_hd import native_crop, native_path, validate_hd_parts
from core.portrait_tools import cmd_crop_head, cmd_pack_rig, largest_component_bbox, parse_color_mask
from core.qa_verify import compute_rest_fidelity, inspect_single_image
from workbench.server import godot_console, validate_rig

CORE_GUIDES = ("clay", "part_seg")
GUIDES = {
    "clay": (
        "Matte white 3D clay sculpture / untextured maquette render of this exact character with clean ambient occlusion "
        "and crisp sculptural volume separation between front hair, side hair, face, neck, collar, sleeves, torso, skirt, "
        "and accessories. Strictly preserve 100% of the silhouette, pose, proportions, and pixel coordinates on a solid "
        "pure black (#000000) background."
    ),
    "part_seg": (
        "Flat solid-color semantic part segmentation map with zero gradients, zero lighting, zero outlines, and crisp "
        "color boundaries on a solid pure black (#000000) background. Use exact flat hex colors: face and ears #FFCC99, "
        "front bangs/side hair #00EEFF, headwear #FFEE00, earrings/jewelry #FF2222, back hair #0033CC, neck #FF44AA, "
        "outer sleeves #00DD44, bare arms/hands #FF7700, upper torso/bodice #DD00EE, belt/waistband #DDDDDD, "
        "lower skirt/apron #7722FF. Strictly preserve 100% of the silhouette and pixel coordinates."
    ),
    "depth": "Camera-relative grayscale depth; near bright, far dark, background black.",
    "normals": "Camera-space RGB normals: right +X red, up +Y green, facing camera (128,128,255); background black.",
    "metalness": "Grayscale specular/material guide: matte black, satin gray, metal bright. Black background.",
    "bust_landmarks": "Black field; where applicable mark left/right chest domes (viewer left red, right cyan), clavicle line green. Otherwise solid black.",
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def inputs(task):
    original = task / "original_clean.png"
    check(original.is_file(), f"Missing master: {original}")
    im = Image.open(original)
    check(im.mode == "RGBA" and im.getchannel("A").getextrema()[0] == 0, "Master needs RGBA and transparent exterior")
    check(im.getchannel("A").getextrema()[1] > 16, "Master is empty")
    return im


def _guide_jobs(im, names):
    jobs = {}
    for name in names:
        jobs[name] = dict(
            reference="original_clean.png",
            output=f"stage0/{name}.png",
            prompt=f"Preserve framing, exact pixel coordinates, pose and silhouette ({im.width}x{im.height}). {GUIDES[name]}",
        )
    return jobs


def prepare_guides(task):
    im = inputs(task)
    write_json(task / "stage0/jobs.json", _guide_jobs(im, GUIDES.keys()))


def prepare(task):
    im = inputs(task)
    write_json(task / "stage0/stage0_jobs.json", _guide_jobs(im, CORE_GUIDES))
    template = task / "stage0/blueprint.example.json"
    parts = []
    for pid in ["back_hair","body_torso","arm_R","arm_L","face_base","eye_R_sclera","eye_L_sclera",
                "eye_R_iris","eye_L_iris","eye_R_lashes","eye_L_lashes","mouth","brow_R","brow_L","hair_bangs"]:
        filename = f"{pid}.png"
        group = "face"
        if pid.startswith("arm_") or pid == "body_torso":
            group = "body"
        elif pid in ("back_hair","hair_bangs"):
            group = "hair"
        elif pid == "face_base":
            group = "head"
        row = dict(id=pid, source_file=filename, z_index=len(parts), group=group,
                   parent="body" if group=="body" or pid=="back_hair" else "head",
                   mesh=[8,12] if pid in ("body_torso","back_hair","hair_bangs") else [1,1])
        if pid.endswith("_sclera"):
            row["clip_children"] = True
        if pid.endswith("_iris"):
            row["clip_to"] = pid.replace("_iris","_sclera")
        if pid.endswith("_lashes"):
            row["variants"] = {"closed": pid.replace("_lashes","_closed.png")}
        if pid == "mouth":
            row.update(variants={"open":"mouth_open.png"}, pivot_mode="upper_lip")
        parts.append(row)
    write_json(template,dict(character_id=task.name,parts=parts))


def _load_guide_rgb(path, expected_size, name):
    check(path.is_file(), f"Missing {path}; see stage0/stage0_jobs.json or stage0/jobs.json")
    guide = Image.open(path)
    check(guide.size == expected_size, f"{name}: canvas differs from master")
    # A transparent black exterior and an opaque black exterior are equivalent.
    rgba = np.asarray(guide.convert("RGBA"))
    return (rgba[:, :, :3].astype(np.uint16) * rgba[:, :, 3:4] // 255).astype(np.uint8)


def stage0(task):
    """Validate the Stage 0 core guides (clay + part_seg), run semantic head/face crop, emit overview QA sheet."""
    im = inputs(task)
    fg = np.asarray(im)[:, :, 3] > 32
    maps = {}
    for name in CORE_GUIDES:
        rgb = _load_guide_rgb(task / f"stage0/{name}.png", im.size, name)
        maps[name] = rgb
        mask = rgb.max(axis=2) > 12
        iou = np.count_nonzero(mask & fg) / max(1, np.count_nonzero(mask | fg))
        check(iou >= .85, f"{name}: silhouette IoU {iou:.3f} < 0.85; register to original_clean.png")
    face_mask = parse_color_mask(maps["part_seg"], (255, 204, 153), tol=42)
    check(largest_component_bbox(face_mask, y_max=int(im.height * .36)) is not None,
          "part_seg: #FFCC99 face absent from top search band; verify color table and framing")
    crop_meta = cmd_crop_head(task)
    (task / "qa").mkdir(exist_ok=True)
    # Build visual overview sheet (Master with head/face boxes + Clay + PartSeg)
    master_vis = im.convert("RGB")
    draw_m = ImageDraw.Draw(master_vis)
    draw_m.rectangle(crop_meta["head_box"], outline="#00EEFF", width=max(2, im.width // 300))
    draw_m.rectangle(crop_meta["face_box"], outline="#FFCC00", width=max(2, im.width // 300))
    panels = [("master+crops", master_vis), ("clay", Image.fromarray(maps["clay"])), ("part_seg", Image.fromarray(maps["part_seg"]))]
    grid = Image.new("RGB", (960, 340), "#202530")
    draw = ImageDraw.Draw(grid)
    for i, (label, panel) in enumerate(panels):
        tile = panel.copy()
        tile.thumbnail((310, 300))
        x = i * 320
        grid.paste(tile, (x + (320 - tile.width) // 2, 8))
        draw.text((x + 10, 314), label, fill="white")
    grid.save(task / "qa/stage0_overview.png")
    return maps


def structure(task):
    im = inputs(task)
    fg = np.asarray(im)[:, :, 3] > 32
    maps = {}
    for name in GUIDES:
        rgb = _load_guide_rgb(task / f"stage0/{name}.png", im.size, name)
        maps[name] = rgb
        if name in ("depth", "normals", "clay", "part_seg"):
            mask = rgb.max(axis=2) > 12
            iou = np.count_nonzero(mask & fg) / max(1, np.count_nonzero(mask | fg))
            check(iou >= .85, f"{name}: silhouette IoU {iou:.3f} < 0.85; register to the master")
        if name in ("depth", "metalness"):
            check(np.percentile(np.ptp(rgb[fg], axis=1), 95) <= 8, f"{name}: expected grayscale")
    depth = maps["depth"][:, :, 0]
    check(np.ptp(np.percentile(depth[fg], [2, 98])) >= 12, "depth: insufficient foreground range")
    normals = maps["normals"].astype(float) / 127.5 - 1.
    check(np.mean(normals[fg, 2] >= -.05) > .9 and
          np.median(abs(np.linalg.norm(normals[fg], axis=1)-1)) < .22, "normals: check RGB convention/vector length")
    check(np.std(normals[fg, :2], axis=0).max() > .03, "normals: flat placeholder")
    face_mask = parse_color_mask(maps["part_seg"], (255, 204, 153), tol=42)
    check(largest_component_bbox(face_mask, y_max=int(im.height*.36)) is not None,
          "part_seg: face absent from crop-head search band; inspect scale and framing")
    # A directional preview makes flipped X/Y and registration errors visible before splitting.
    light = np.array([-.6, .45, .66])
    shade = np.clip(normals @ light, 0, 1)
    preview = np.asarray(im).copy()
    spec = (maps["metalness"][:, :, 0] / 255.) * shade**12 * 55.
    preview[:, :, :3] = np.clip(preview[:, :, :3] * (.4 + .7*shade[:, :, None]) + spec[:, :, None], 0, 255)
    (task / "qa").mkdir(exist_ok=True)
    Image.fromarray(preview).save(task / "qa/normal_light.png")
    grid = Image.new("RGB",(960,540),"#202530")
    draw = ImageDraw.Draw(grid)
    for i,(label,rgb) in enumerate(maps.items()):
        tile = Image.fromarray(rgb)
        tile.thumbnail((310,240))
        x,y = (i%3)*320,(i//3)*270
        grid.paste(tile,(x+(320-tile.width)//2,y))
        draw.text((x+8,y+246),label,fill="white")
    grid.save(task/"qa/structure.png")
    cmd_crop_head(task)
    return maps


def _side_hint(part_id):
    tokens = part_id.split("_")
    if "R" in tokens:
        return "Side convention: _R means character's right side (viewer's LEFT). "
    if "L" in tokens:
        return "Side convention: _L means character's left side (viewer's RIGHT). "
    return ""


def plan_splits(task, bp):
    crop = read_json(task / "raw_crops/crop_meta.json")
    jobs = []
    used = set()
    by_id = {p["id"]:p for p in bp["parts"]}
    check(len(by_id) == len(bp["parts"]), "Repeated part ID")
    has_clay = (task / "stage0/clay.png").is_file()
    has_seg = (task / "stage0/part_seg.png").is_file()
    background = bp.get("split_background", "transparent")
    check(background in ("transparent", "white"), "split_background must be transparent or white")
    target = ("a solid pure white (#FFFFFF) background" if background == "white"
              else "a transparent RGBA layer")
    for p in bp["parts"]:
        if p.get("clip_to"):
            host = by_id.get(p["clip_to"], {})
            check(host.get("clip_children") and host["z_index"] < p["z_index"],
                  f"{p['id']}: clip_to requires a lower layer with clip_children")
        names = {"rest": p["source_file"], **p.get("variants", {})}
        head = p.get("group") in ("head", "hair", "face", "accessory") and p["id"] != "back_hair"
        box = "face" if p.get("group") == "face" else "head" if head else None
        refs = [f"raw_crops/ref_{box}_orig.png" if box else "original_clean.png"]
        ref_roles = ["Reference 1 is the color master"]
        if has_clay:
            refs.append(f"raw_crops/ref_{box}_clay.png" if box else "stage0/clay.png")
            ref_roles.append(f"Reference {len(refs)} is the 3D white clay volume guide")
        if has_seg:
            refs.append(f"raw_crops/ref_{box}_seg.png" if box else "stage0/part_seg.png")
            ref_roles.append(f"Reference {len(refs)} is the semantic part color map")
        side_note = _side_hint(p["id"])
        ref_note = "; ".join(ref_roles) + ". "
        for state, name in names.items():
            check(name not in used and Path(name).name == name and name.lower().endswith(".png"),
                  f"Duplicate or invalid layer filename: {name}")
            used.add(name)
            jobs.append(dict(
                part=p["id"],
                state=state,
                file=name,
                references=refs,
                box=crop[box + "_box"] if box else [0, 0, *crop["canvas"]],
                box_key=f"{box}_box" if box else None,
                postprocess=("floodfill_white_bg_defringe_rgba" if background == "white" else "verify_rgba")
                            + ("_then_paste_crop" if box else ""),
                prompt=(
                    f"Extract only {p['id']} ({state}) on {target}. "
                    "Keep shadows, checkerboards and other parts out of the background. "
                    f"{ref_note}{side_note}"
                    "Strictly preserve exact pixel coordinates, framing, scale, colors, and ink linework from Reference 1. "
                    "Naturally inpaint hidden attachment surfaces behind overlapping foreground parts so joint motion reveals no gaps. "
                    + p.get("split_note", "")
                ).strip(),
            ))
    write_json(task / "stage0/split_jobs.json", jobs)


def review_region(task, bp, box):
    original = inputs(task)
    x,y,r,b = box
    check(0 <= x < r <= original.width and 0 <= y < b <= original.height, "ROI outside master")
    comp = Image.new("RGBA", (r-x,b-y))
    sources = {p["id"]: task/"layers"/p["source_file"] for p in bp["parts"]}
    included = []
    for part in sorted(bp["parts"], key=lambda p:p["z_index"]):
        path = sources[part["id"]]
        if not path.exists():
            continue
        im = Image.open(path)
        check(im.size == original.size and im.mode == "RGBA", f"Canvas/mode: {path}")
        region = im.crop(box)
        if part.get("clip_to"):
            host = sources[part["clip_to"]]
            check(host.is_file(), f"Create mask first: {host}")
            mask = np.asarray(Image.open(host).crop(box).getchannel("A"))
            a = np.asarray(region.getchannel("A"), dtype=np.uint16)
            region.putalpha(Image.fromarray(((a*mask+127)//255).astype(np.uint8)))
        if region.getchannel("A").getbbox():
            included.append(part["id"])
            comp.alpha_composite(region)
    check(included, "No split parts touch this ROI")
    metrics, sheet = compute_rest_fidelity(np.asarray(original.crop(box)), np.asarray(comp))
    name = "region_" + "_".join(map(str,box))
    sheet.save(task/f"qa/{name}.png")
    write_json(task/f"qa/{name}.json",dict(parts=included,metrics=metrics))
    check(metrics["pass"] and metrics["mae_alpha"] <= 12, f"{name}: {metrics}")


def check_depth_order(blueprint, depth):
    by_id = {p["id"]:p for p in blueprint["parts"]}
    checks = blueprint.get("occlusion_checks")
    check(isinstance(checks, list) and checks, "Set blueprint occlusion_checks for visible front/back samples")
    height,width = depth.shape[:2]
    for pair in checks:
        check(by_id[pair["front"]]["z_index"] > by_id[pair["back"]]["z_index"], f"Reversed stacking: {pair}")
        values = []
        for role in ("front","back"):
            x,y = pair[role+"_xy"]
            check(type(x) is int and type(y) is int and 1 <= x < width-1 and 1 <= y < height-1,
                  f"Set valid master-pixel coordinates: {pair}")
            values.append(np.median(depth[y-1:y+2,x-1:x+2,0]))
        check(values[0] > values[1], f"Depth samples disagree with layer order: {pair}")


def layers(task, blueprint):
    original = inputs(task)
    parts = sorted(blueprint["parts"], key=lambda part: part["z_index"])
    ids = [p["id"] for p in parts]
    check(len(set(ids)) == len(ids) and {"body_torso", "face_base"} <= set(ids), "Duplicate IDs or missing body_torso/face_base")
    order = []
    for part in parts:
        src = task / "layers" / part["source_file"]
        if part.get("optional") and not src.exists():
            continue
        for name in [part["source_file"], *part.get("variants", {}).values()]:
            path = task / "layers" / name
            check(path.is_file(), f"Missing layer or variant: {name}")
            with Image.open(path) as im:
                check(im.mode == "RGBA" and im.size == original.size and im.getchannel("A").getextrema()[1] > 16,
                      f"{name}: expected nonempty, master-sized RGBA")
            report = inspect_single_image(path)
            check(report["ok"] and report["gates"]["G05_bg_slivers"]["pass"], f"{name}: {report['warnings']}")
        order.append(part["source_file"])
    active = {p["id"]: p for p in parts if p["source_file"] in order}
    for pair in blueprint.get("occlusion_checks", []):
        front, back = active[pair["front"]], active[pair["back"]]
        masks = []
        for role, part in [("front", front), ("back", back)]:
            x, y = pair[role+"_xy"]
            check(type(x) is int and type(y) is int, f"Set master-pixel sample coordinates: {pair}")
            check(1 <= x < original.width-1 and 1 <= y < original.height-1, f"Sample outside canvas: {pair}")
            a = np.asarray(Image.open(task / "layers" / part["source_file"]))[:, :, 3]
            check(a[y,x] > 32, f"Sample misses {part['id']}: {pair}")
            masks.append(a > 32)
        check(np.any(masks[0] & masks[1]), f"Declared parts have no overlap: {pair}")
    return order


def check_native_exports(task, blueprint, packed, exported):
    """Check the optional textures against their native sources, not against a 1x resize."""
    sources = {p["id"]: p for p in blueprint["parts"]}
    meshes = {p["id"]: p for p in exported["parts"]}
    export = (task / "export").resolve()
    for part in packed["parts"]:
        pid = part["id"]
        source, mesh = sources[pid], meshes[pid]
        validate_hd_parts(part, export)
        for key in ("hd_file", "hd_variants"):
            check(part.get(key) == mesh.get(key), f"{pid}: HD references differ between exports")
        entries = [(source["source_file"], part.get("hd_file"))]
        entries.extend((name, part.get("hd_variants", {}).get(key))
                       for key, name in source.get("variants", {}).items())
        for name, filename in entries:
            crop = native_crop(task / "layers" / name, part["bounds"])
            check(bool(filename) == (crop is not None), f"Missing or stale HD reference: {name}")
            if filename:
                with Image.open(export / filename) as image:
                    check(np.array_equal(np.asarray(crop), np.asarray(image)), f"Stale HD export: {name}")


def run(task, stage, box=None, *, preserve_hd=False):
    if stage == "guides":
        prepare_guides(task)
        return
    if stage == "prepare":
        prepare(task)
        return
    if stage == "stage0":
        stage0(task)
        return
    if stage == "structure":
        maps = structure(task)
        if (task/"rig_blueprint.json").is_file():
            bp = read_json(task/"rig_blueprint.json")
            if bp.get("occlusion_checks"):
                check_depth_order(bp, maps["depth"])
        return
    inputs(task)
    (task/"qa").mkdir(exist_ok=True)
    cmd_crop_head(task)
    bp = task / "rig_blueprint.json"
    blueprint = read_json(bp)
    plan_splits(task, blueprint)
    if stage == "plan":
        return
    if stage == "region":
        check(box is not None, "region requires --box x1 y1 x2 y2 at master scale")
        review_region(task, blueprint, box)
        return
    order = layers(task, blueprint)
    subprocess.run([sys.executable, str(ROOT/"core/qa_verify.py"), "--task-dir", str(task),
                    "--all-transparent", "--order", *order], check=True, stdout=subprocess.DEVNULL)
    report = read_json(task/"qa/qa_report.json")
    check(report["G03_rest_fidelity"]["mae_alpha"] <= 12, "Alpha reconstruction error; inspect qa/qa_diff_sheet.png")
    # Catch local damage which a full-body average can hide.
    face = read_json(task/"raw_crops/crop_meta.json")["face_bbox"]
    reference = inputs(task).crop(face)
    composed = Image.open(task/"qa/recomposited.png").crop(face)
    metrics, sheet = compute_rest_fidelity(np.asarray(reference), np.asarray(composed))
    sheet.save(task/"qa/face_diff.png")
    check(metrics["pass"] and metrics["mae_alpha"] <= 12, f"Face reconstruction: {metrics}")
    if stage == "layers":
        return
    sources = [task/"original_clean.png", bp]
    for p in blueprint["parts"]:
        if p["source_file"] in order:
            sources.extend(task/"layers"/name for name in [p["source_file"], *p.get("variants",{}).values()])
    receipt = task/"export/build_inputs.json"
    previous = read_json(receipt) if receipt.is_file() else {}
    preserve_hd = (preserve_hd or blueprint.get("preserve_hd") is True or
                   any(name.startswith("layers/.hd/") for name in previous))
    if preserve_hd:
        sources += [native_path(layer) for layer in sources[2:] if native_path(layer).is_file()]
    hashes = {}
    for path in sources:
        with path.open("rb") as stream:
            hashes[path.relative_to(task).as_posix()] = hashlib.file_digest(stream,"sha256").hexdigest()
    if stage == "build":
        # Produce a complete candidate before publishing. Preserve tuned exports on retries.
        dest = task / "export"
        if previous == hashes:
            exported = read_json(dest/"mesh_rig.json")
            validate_rig(exported)
            if preserve_hd:
                check_native_exports(task, blueprint, read_json(dest/"rig.json"), exported)
            return
        check(not dest.exists() or not any(dest.iterdir()), "Export already populated; build in a fresh task revision")
        with tempfile.TemporaryDirectory(dir=task) as tmp:
            candidate = Path(tmp)
            shutil.copy2(task/"original_clean.png", candidate/"original_clean.png")
            shutil.copytree(task/"layers", candidate/"layers")
            cmd_pack_rig(candidate, bp, preserve_hd=preserve_hd)
            build_mesh_rig(candidate)
            validate_rig(read_json(candidate/"export/mesh_rig.json"))
            write_json(candidate/"export/build_inputs.json", hashes)
            if dest.exists():
                dest.rmdir()
            (candidate/"export").rename(dest)
        return
    check(previous == hashes, "Source or blueprint changed since build; rebuild a candidate")
    exported = read_json(task/"export/mesh_rig.json")
    validate_rig(exported)
    # Compare packed rest textures against the reviewed source layers before capturing poses.
    packed = read_json(task/"export/rig.json")
    if preserve_hd:
        check_native_exports(task, blueprint, packed, exported)
    expected = {p["id"]: p for p in read_json(bp)["parts"] if p["source_file"] in order}
    check({p["id"] for p in packed["parts"]} == expected.keys(), "Export parts differ from blueprint")
    for p in packed["parts"]:
        source = expected[p["id"]]
        x,y,w,h = p["bounds"]
        files = [(source["source_file"],p["file"])]
        files.extend((name,p["variants"][key]) for key,name in source.get("variants",{}).items())
        for name, packed_name in files:
            crop = Image.open(task/"layers"/name).crop((x,y,x+w,y+h))
            check(np.array_equal(np.asarray(crop), np.asarray(Image.open(task/"export"/packed_name))),
                  f"Stale export: {name}; rebuild in a fresh revision")
    with tempfile.TemporaryDirectory(dir=task/"qa") as tmp:
        proc = subprocess.run([godot_console(), "--path", str(ROOT/"godot_runtime"), "--resolution", "1280x720",
                        "--script", "res://demos/verify_m2_stress.gd", "--", tmp, str(task/"export/rig.json")],
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        log = proc.stdout + proc.stderr
        (task/"qa/poses.log").write_text(log, encoding="utf-8")
        check(proc.returncode == 0 and "ERROR:" not in log and "M2_GODOT_STRESS_PASS" in log,
              "Godot reported an error; see qa/poses.log")
        captures = sorted(Path(tmp).glob("m2_*.png"))
        check(len(captures) == 6, "Expected six GPU pose captures")
        thumbs = []
        for path in captures:
            im = Image.open(path).convert("RGB")
            check(np.asarray(im).std(axis=(0,1)).max() > 3, f"Blank capture: {path.name}")
            im.thumbnail((400,225))
            thumbs.append(im)
        check(len({im.tobytes() for im in thumbs}) >= 4, "Pose driver produced repeated images")
        sheet = Image.new("RGB", (1200, 500))
        draw = ImageDraw.Draw(sheet)
        for i,(im,path) in enumerate(zip(thumbs,captures)):
            x,y = i%3*400,i//3*250
            sheet.paste(im,(x,y))
            draw.text((x+4,y+226),path.stem,fill="white")
            shutil.copy2(path,task/"qa"/path.name)
        sheet.save(task/"qa/poses.png")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["prepare","stage0","plan","region","layers","build","guides","structure","poses"])
    parser.add_argument("--box", type=int, nargs=4, metavar=("X1","Y1","X2","Y2"))
    parser.add_argument("--task-dir", required=True, type=Path)
    parser.add_argument("--preserve-hd", action="store_true", help="Include native-density crops on build and verify them on poses")
    args = parser.parse_args()
    try:
        run(args.task_dir.resolve(), args.stage, args.box, preserve_hd=args.preserve_hd)
    except (ValueError, KeyError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"{args.stage} failed: {exc}\n")
    print(f"{args.stage}: passed")
