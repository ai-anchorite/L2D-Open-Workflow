extends SceneTree

const PORTRAIT_SCRIPT := preload("res://addons/l2d_kit/live_portrait_2d.gd")
const RIG_PATH := ""


func _initialize() -> void:
	call_deferred("_run")


func _run() -> void:
	var args := OS.get_cmdline_user_args()
	var out_dir := args[0] if args.size() > 0 else ""

	var bg := ColorRect.new()
	bg.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	bg.color = Color(0.10, 0.12, 0.17, 1.0)
	root.add_child(bg)

	var portrait: Control = PORTRAIT_SCRIPT.new()
	portrait.rig_path = args[1] if args.size() > 1 else RIG_PATH
	portrait.framing_mode = "dialogue_bust"
	root.add_child(portrait)

	await process_frame
	await process_frame

	var loaded: int = portrait._part_entries.size()
	var spec = JSON.parse_string(FileAccess.get_file_as_string(portrait.rig_path))
	if not spec is Dictionary or loaded == 0 or loaded != spec.get("parts", []).size():
		printerr("FAILED: LivePortrait2D loaded only ", loaded, " parts.")
		quit(1)
		return
	print("OK: LivePortrait2D loaded ", loaded, " parts cleanly.")

	var poses := [
		{"name": "01_calm_bust", "framing": "dialogue_bust", "expr": "calm", "yaw": 0.0, "pitch": 0.0, "roll": 0.0, "eye": 1.0, "mouth": 0.0, "gaze": Vector2(0, 0)},
		{"name": "02_blink_bust", "framing": "dialogue_bust", "expr": "happy", "yaw": 4.0, "pitch": -1.5, "roll": 2.0, "eye": 0.0, "mouth": 0.0, "gaze": Vector2(0.2, 0.0)},
		{"name": "03_speaking_bust", "framing": "dialogue_bust", "expr": "calm", "yaw": -5.0, "pitch": 1.5, "roll": -2.5, "eye": 1.0, "mouth": 0.85, "gaze": Vector2(-0.4, 0.0)},
		{"name": "04_surprised_bust", "framing": "dialogue_bust", "expr": "surprised", "yaw": 0.0, "pitch": 3.0, "roll": 0.0, "eye": 1.1, "mouth": 0.65, "gaze": Vector2(0.0, -0.3)},
		{"name": "05_turn_sway_bust", "framing": "dialogue_bust", "expr": "serious", "yaw": 12.0, "pitch": -3.0, "roll": 6.0, "eye": 0.85, "mouth": 0.0, "gaze": Vector2(0.75, 0.15)},
		{"name": "06_full_body", "framing": "full_body", "expr": "calm", "yaw": -6.0, "pitch": 0.0, "roll": -3.0, "eye": 1.0, "mouth": 0.0, "gaze": Vector2(-0.2, 0.0)},
	]

	portrait.animation_enabled = false
	portrait.manual_override = true
	for p in poses:
		portrait.set_framing(str(p["framing"]))
		portrait.set_expression(str(p["expr"]))
		portrait._expr_current = portrait._expr_target.duplicate(true)
		portrait.set_head_angles(float(p["yaw"]), float(p["pitch"]), float(p["roll"]))
		portrait.set_gaze(p["gaze"])
		portrait.param_eye_open_r = float(p["eye"])
		portrait.param_eye_open_l = float(p["eye"])
		portrait.param_mouth_open = float(p["mouth"])
		portrait.param_mouth_smile = float(portrait._expr_current.get("mouth_smile", 0.0))
		portrait.param_brow_y = float(portrait._expr_current.get("brow_y", 0.0))
		portrait.param_brow_angle = float(portrait._expr_current.get("brow_angle", 0.0))
		portrait.param_body_z = float(p["roll"]) * 0.35
		portrait.param_breath = 0.65
		for _i in range(8):
			portrait._step_physics(0.03)
		portrait._apply_pose(0.03)
		await process_frame
		await process_frame
		if not out_dir.is_empty() and DisplayServer.get_name() != "headless":
			var img: Image = root.get_texture().get_image()
			if img != null and not img.is_empty():
				var path := out_dir.path_join("m2_%s.png" % str(p["name"]))
				if img.save_png(path) != OK:
					printerr("Failed to save ", path)
					quit(1)
					return
				print("Captured: ", path)

	print("M2_GODOT_STRESS_PASS")
	quit(0)
