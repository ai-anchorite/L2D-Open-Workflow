extends SceneTree


func _initialize() -> void:
	call_deferred("_run")


func _parse_args() -> Dictionary:
	var raw := OS.get_cmdline_user_args()
	var out := {}
	var i := 0
	while i < raw.size():
		var k: String = raw[i]
		if k.begins_with("--"):
			var key := k.substr(2)
			if i + 1 < raw.size() and not raw[i + 1].begins_with("--"):
				out[key] = raw[i + 1]
				i += 2
			else:
				out[key] = "true"
				i += 1
		else:
			i += 1
	return out


func _run() -> void:
	var args := _parse_args()
	var scene_path: String = str(args.get("scene", "res://exports/asset_rig.tscn"))
	var anim_name: String = str(args.get("anim", "attack"))
	var fps: int = maxi(1, int(str(args.get("fps", "24"))))
	var size_str: String = str(args.get("size", "1024x720"))
	var out_dir: String = str(args.get("out", ""))
	var extra_scale: float = float(str(args.get("scale", "0.75")))
	var anchor_str: String = str(args.get("anchor", "0.46,0.88"))
	var show_bones: bool = str(args.get("show-bones", "false")) == "true"

	if out_dir.is_empty():
		printerr("ERROR: --out <dir> is required")
		quit(1)
		return

	if DisplayServer.get_name() == "headless":
		printerr("ERROR: frame_baker.gd requires GPU rendering (do not pass --headless).")
		quit(1)
		return

	var s_parts := size_str.split("x")
	var vw: int = int(s_parts[0]) if s_parts.size() == 2 else 1024
	var vh: int = int(s_parts[1]) if s_parts.size() == 2 else 720
	var a_parts := anchor_str.split(",")
	var ax: float = float(a_parts[0]) if a_parts.size() == 2 else 0.46
	var ay: float = float(a_parts[1]) if a_parts.size() == 2 else 0.88

	DirAccess.make_dir_recursive_absolute(out_dir)

	var packed: PackedScene = ResourceLoader.load(scene_path) as PackedScene
	if packed == null:
		printerr("ERROR: Could not load scene: ", scene_path)
		quit(1)
		return

	var vp := SubViewport.new()
	vp.size = Vector2i(vw, vh)
	vp.transparent_bg = true
	vp.disable_3d = true
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	vp.render_target_clear_mode = SubViewport.CLEAR_MODE_ALWAYS
	root.add_child(vp)

	var inst: Node2D = packed.instantiate() as Node2D
	inst.position = Vector2(vw * ax, vh * ay)
	inst.scale = Vector2(extra_scale, extra_scale)
	if "show_bones" in inst:
		inst.set("show_bones", show_bones)
	vp.add_child(inst)

	await process_frame
	await process_frame

	var ap: AnimationPlayer = inst.get_node_or_null("AnimationPlayer") as AnimationPlayer
	if ap == null or not ap.has_animation(anim_name):
		printerr("ERROR: AnimationPlayer missing animation: ", anim_name)
		quit(1)
		return

	var anim: Animation = ap.get_animation(anim_name)
	var duration: float = anim.length
	var is_loop: bool = anim.loop_mode != Animation.LOOP_NONE
	var frame_count: int = maxi(1, int(round(duration * float(fps)))) if is_loop else (maxi(1, int(floor(duration * float(fps)))) + 1)

	ap.play(anim_name)
	ap.speed_scale = 0.0

	var saved := 0
	for i in range(frame_count):
		var t: float = minf(duration, float(i) / float(fps))
		ap.seek(t, true)
		await process_frame
		await process_frame
		var img: Image = vp.get_texture().get_image()
		if img == null or img.is_empty():
			printerr("ERROR: Empty frame image at index ", i)
			quit(1)
			return
		var fname := "%s_%03d.png" % [anim_name, i]
		var fpath := out_dir.path_join(fname)
		var err := img.save_png(fpath)
		if err != OK:
			printerr("ERROR: Failed saving ", fpath, " code=", err)
			quit(1)
			return
		saved += 1

	print("FRAME_BAKER_OK: anim=", anim_name, " frames=", saved, " fps=", fps, " size=", vw, "x", vh, " out=", out_dir)
	quit(0)
