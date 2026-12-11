class_name LivePortrait2D
extends Control

const PENDULUM_SCRIPT := preload("res://addons/l2d_kit/pendulum_chain.gd")

@export_file("*.json") var rig_path: String = ""
@export var framing_mode: String = "dialogue_bust" # "dialogue_bust" or "full_body"
@export var animation_enabled: bool = true
@export var idle_motion_enabled: bool = true

var rig: Dictionary = {}
var canvas_size: Vector2 = Vector2(1664, 2496)
var body_pivot: Vector2 = Vector2(832, 1600)
var neck_pivot: Vector2 = Vector2(832, 540)
var head_pivot: Vector2 = Vector2(832, 430)

# Real-time animation parameters (smoothed or driven deterministically via seek)
var param_angle_x: float = 0.0 # degrees [-15, 15]
var param_angle_y: float = 0.0 # degrees [-10, 10]
var param_angle_z: float = 0.0 # degrees [-10, 10]
var param_body_z: float = 0.0  # degrees [-5, 5]
var param_breath: float = 0.0  # [0, 1]
var param_eye_open_r: float = 1.0
var param_eye_open_l: float = 1.0
var param_gaze: Vector2 = Vector2.ZERO # [-1, 1]
var param_mouth_open: float = 0.0      # [0, 1]
var param_mouth_smile: float = 0.0     # [-1, 1]
var param_brow_y: float = 0.0          # [-1, 1]
var param_brow_angle: float = 0.0      # [-1, 1]

var speaking: bool = false
var current_expression: String = "calm"
var manual_override: bool = false
var _elapsed: float = 0.0
var _prev_angle_x: float = 0.0
var _prev_angle_z: float = 0.0
var _prev_body_z: float = 0.0

var _stage_root: Node2D
var _body_node: Node2D
var _head_node: Node2D
var _part_entries: Dictionary = {} # id -> Dictionary
var _overlay_entries: Array[Dictionary] = [] # anime translucent over-bangs mirrors
var _bangs_shadow_sprite: Sprite2D
var _chains: Dictionary = {} # chain_id -> PendulumChain
var _expr_target: Dictionary = {}
var _expr_current: Dictionary = {
	"brow_y": 0.0,
	"brow_angle": 0.0,
	"mouth_smile": 0.0,
	"mouth_open_bias": 0.0,
	"eye_open_bias": 1.0,
}


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	clip_contents = true
	resized.connect(_update_framing)
	if not rig_path.is_empty():
		load_rig(rig_path)


func configure(profile: Dictionary) -> void:
	if profile.has("rig_path"):
		rig_path = str(profile["rig_path"])
	if profile.has("framing_mode"):
		framing_mode = str(profile["framing_mode"])
	if is_node_ready() and not rig_path.is_empty():
		load_rig(rig_path)


func set_speaking(value: bool) -> void:
	speaking = value


func set_animation_enabled(value: bool) -> void:
	animation_enabled = value
	if not value:
		_elapsed = 0.0
		_apply_pose(0.016)


func set_framing(mode: String) -> void:
	framing_mode = mode
	_update_framing()


func set_expression(expr_id: String) -> void:
	current_expression = expr_id
	var exprs: Dictionary = rig.get("expressions", {})
	if exprs.has(expr_id):
		_expr_target = exprs[expr_id]
	else:
		_expr_target = {"brow_y": 0.0, "brow_angle": 0.0, "mouth_smile": 0.0, "mouth_open_bias": 0.0, "eye_open_bias": 1.0}


func set_gaze(gaze: Vector2) -> void:
	param_gaze = Vector2(clampf(gaze.x, -1.0, 1.0), clampf(gaze.y, -1.0, 1.0))


func set_head_angles(yaw_deg: float, pitch_deg: float, roll_deg: float) -> void:
	param_angle_x = clampf(yaw_deg, -18.0, 18.0)
	param_angle_y = clampf(pitch_deg, -12.0, 12.0)
	param_angle_z = clampf(roll_deg, -12.0, 12.0)


func seek(seconds: float) -> void:
	# Deterministic review & screenshot stepping
	_elapsed = maxf(0.0, seconds)
	for c in _chains.values():
		c.reset()
	var steps := 18
	var dt := 0.025
	var start_t := maxf(0.0, _elapsed - float(steps) * dt)
	for s in range(steps + 1):
		var t := start_t + float(s) * dt
		if not manual_override:
			_evaluate_procedural_params(t)
		_step_physics(dt)
	_apply_pose(dt)


func load_rig(json_path: String) -> bool:
	var raw := FileAccess.get_file_as_string(json_path)
	if raw.is_empty():
		push_error("LivePortrait2D: unable to read rig.json: %s" % json_path)
		return false
	var parsed: Variant = JSON.parse_string(raw)
	if typeof(parsed) != TYPE_DICTIONARY:
		push_error("LivePortrait2D: invalid rig.json: %s" % json_path)
		return false

	rig = parsed
	_clear_stage()

	var c_arr: Array = rig.get("canvas", [1664, 2496])
	canvas_size = Vector2(float(c_arr[0]), float(c_arr[1]))
	var anchors: Dictionary = rig.get("anchors", {})
	body_pivot = _vec2(anchors.get("body_pivot", [canvas_size.x * 0.5, canvas_size.y * 0.65]))
	neck_pivot = _vec2(anchors.get("neck_pivot", [canvas_size.x * 0.5, canvas_size.y * 0.22]))
	head_pivot = _vec2(anchors.get("head_pivot", [canvas_size.x * 0.5, canvas_size.y * 0.17]))

	_stage_root = Node2D.new()
	_stage_root.name = "PortraitRoot"
	add_child(_stage_root)

	_body_node = Node2D.new()
	_body_node.name = "BodyRig"
	_body_node.position = body_pivot
	_stage_root.add_child(_body_node)

	_head_node = Node2D.new()
	_head_node.name = "HeadRig"
	_head_node.position = head_pivot - body_pivot
	_body_node.add_child(_head_node)

	var base_dir := json_path.get_base_dir()
	var parts_arr: Array = rig.get("parts", [])
	parts_arr.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return int(a.get("z_index", 0)) < int(b.get("z_index", 0)))

	# First pass: create main part nodes
	var pending_clips: Array[Dictionary] = []
	for p in parts_arr:
		var clip_to := str(p.get("clip_to", ""))
		if not clip_to.is_empty():
			pending_clips.append(p)
			continue
		_create_part_node(p, base_dir, null)

	# Second pass: attach clipped children (e.g. eye_*_iris clipped cleanly under eye_*_sclera)
	for p in pending_clips:
		var target_id := str(p.get("clip_to", ""))
		var host: Dictionary = _part_entries.get(target_id, {})
		var host_node: Node2D = host.get("clip_host") if not host.is_empty() else null
		_create_part_node(p, base_dir, host_node)

	# Add dynamic bangs cast shadow clipped onto face_base
	_attach_bangs_shadow()
	# Add translucent anime over-bangs brows & upper lashes
	_attach_anime_overlays()

	# Initialize coupled pendulum chains
	for pc in rig.get("physics", []):
		var cid := str(pc.get("id", ""))
		if cid.is_empty():
			continue
		_chains[cid] = PENDULUM_SCRIPT.new(
			int(pc.get("links", 2)),
			float(pc.get("stiffness", 42.0)),
			float(pc.get("damping", 4.5)),
			float(pc.get("reaction", 1.0)),
			float(pc.get("max_angle", 0.42))
		)

	set_expression("calm")
	_expr_current = _expr_target.duplicate(true)
	_update_framing()
	_apply_pose(0.016)
	return true


func _create_part_node(p: Dictionary, base_dir: String, explicit_parent: Node2D) -> void:
	var pid := str(p.get("id", ""))
	var tex := _load_texture(base_dir.path_join(str(p.get("file", ""))))
	if tex == null:
		push_warning("LivePortrait2D: missing texture for part %s" % pid)
		return

	var bounds_arr: Array = p.get("bounds", [0, 0, tex.get_width(), tex.get_height()])
	var bx := float(bounds_arr[0])
	var by := float(bounds_arr[1])
	var bw := float(bounds_arr[2])
	var bh := float(bounds_arr[3])
	var piv := _vec2(p.get("pivot", [bx + bw * 0.5, by + bh * 0.5]))
	var parent_group := str(p.get("parent", "body"))
	var mesh_arr: Array = p.get("mesh", [1, 1])
	var cols := maxi(1, int(mesh_arr[0]))
	var rows := maxi(1, int(mesh_arr[1]))
	var use_mesh := (cols > 1 or rows > 1)
	var z_idx := int(p.get("z_index", 0))

	var host_parent: Node2D = explicit_parent
	var parent_origin := Vector2.ZERO
	if host_parent != null:
		var clip_id := str(p.get("clip_to", ""))
		var host_entry: Dictionary = _part_entries[clip_id]
		# Sprite2D (centered=false) uses bounds.position as its local origin; Polygon2D uses pivot.
		if host_entry["sprite"] != null:
			var hr: Rect2 = host_entry["bounds"]
			parent_origin = hr.position
		else:
			parent_origin = host_entry["pivot"]
	elif parent_group == "head":
		host_parent = _head_node
		parent_origin = head_pivot
	elif parent_group == "root":
		host_parent = _stage_root
		parent_origin = Vector2.ZERO
	else:
		host_parent = _body_node
		parent_origin = body_pivot

	var holder := Node2D.new()
	holder.name = "Part_%s" % pid
	holder.position = piv - parent_origin
	holder.z_index = z_idx if explicit_parent == null else 0
	host_parent.add_child(holder)

	var visual: Node2D
	var rest_verts := PackedVector2Array()
	var uv_grid := PackedVector2Array()
	var poly_node: Polygon2D = null
	var sprite_node: Sprite2D = null
	var mouth_axis_node: Node2D = null
	var mouth_scale_node: Node2D = null
	var mouth_open_sprite: Sprite2D = null
	var lip_tilt_deg := float(p.get("lip_tilt_deg", 0.0))

	# Load optional variants (e.g. eye_*_closed, mouth_open)
	var variant_tex: Dictionary = {}
	var variants_cfg: Dictionary = p.get("variants", {})
	for vk in variants_cfg.keys():
		var vt := _load_texture(base_dir.path_join(str(variants_cfg[vk])))
		if vt != null:
			variant_tex[vk] = vt

	if pid == "mouth" and not use_mesh:
		# Local lip-axis hierarchy: rotate into lip coordinates -> scale strictly perpendicular to lip line
		# from upper-lip anchor -> counter-rotate sprite back so tilted anime faces never get crooked-mouth shear!
		mouth_axis_node = Node2D.new()
		mouth_axis_node.name = "MouthAxis"
		mouth_axis_node.rotation_degrees = lip_tilt_deg
		holder.add_child(mouth_axis_node)

		mouth_scale_node = Node2D.new()
		mouth_scale_node.name = "MouthScale"
		mouth_axis_node.add_child(mouth_scale_node)

		var unrot := Node2D.new()
		unrot.name = "MouthUnrotate"
		unrot.rotation_degrees = -lip_tilt_deg
		mouth_scale_node.add_child(unrot)

		sprite_node = Sprite2D.new()
		sprite_node.name = "MouthClosed"
		sprite_node.texture = tex
		sprite_node.centered = false
		sprite_node.position = Vector2(bx, by) - piv
		sprite_node.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
		unrot.add_child(sprite_node)

		if variant_tex.has("open"):
			mouth_open_sprite = Sprite2D.new()
			mouth_open_sprite.name = "MouthOpen"
			mouth_open_sprite.texture = variant_tex["open"]
			mouth_open_sprite.centered = false
			mouth_open_sprite.position = Vector2(bx, by) - piv
			mouth_open_sprite.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
			mouth_open_sprite.modulate.a = 0.0
			unrot.add_child(mouth_open_sprite)

		visual = mouth_axis_node
	elif use_mesh:
		poly_node = Polygon2D.new()
		poly_node.name = "Mesh"
		poly_node.texture = tex
		poly_node.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
		var built := _build_grid_mesh(Vector2(bx, by) - piv, Vector2(bw, bh), cols, rows)
		rest_verts = built["verts"]
		uv_grid = built["uvs"]
		poly_node.polygon = rest_verts
		poly_node.uv = uv_grid
		poly_node.polygons = built["polys"]
		if bool(p.get("clip_children", false)):
			poly_node.clip_children = CanvasItem.CLIP_CHILDREN_AND_DRAW
		holder.add_child(poly_node)
		visual = poly_node
	else:
		sprite_node = Sprite2D.new()
		sprite_node.name = "Sprite"
		sprite_node.texture = tex
		sprite_node.centered = false
		sprite_node.position = Vector2(bx, by) - piv
		sprite_node.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
		if bool(p.get("clip_children", false)):
			sprite_node.clip_children = CanvasItem.CLIP_CHILDREN_AND_DRAW
		holder.add_child(sprite_node)
		visual = sprite_node

	var par_arr: Array = p.get("parallax", [0.0, 0.0])
	_part_entries[pid] = {
		"id": pid,
		"config": p,
		"holder": holder,
		"visual": visual,
		"clip_host": visual,
		"poly": poly_node,
		"sprite": sprite_node,
		"mouth_scale": mouth_scale_node,
		"mouth_open_sprite": mouth_open_sprite,
		"base_texture": tex,
		"variants": variant_tex,
		"bounds": Rect2(bx, by, bw, bh),
		"pivot": piv,
		"rest_local_pos": piv - parent_origin,
		"rest_verts": rest_verts,
		"mesh_cols": cols,
		"mesh_rows": rows,
		"parallax": Vector2(float(par_arr[0]), float(par_arr[1])),
		"anime_overlay_alpha": float(p.get("anime_overlay_alpha", 0.0)),
	}


func _attach_bangs_shadow() -> void:
	if not _part_entries.has("face_base") or not _part_entries.has("hair_bangs"):
		return
	var face_e: Dictionary = _part_entries["face_base"]
	var bangs_e: Dictionary = _part_entries["hair_bangs"]
	var face_visual: Node2D = face_e["visual"]
	face_visual.clip_children = CanvasItem.CLIP_CHILDREN_AND_DRAW

	_bangs_shadow_sprite = Sprite2D.new()
	_bangs_shadow_sprite.name = "DynamicBangsShadow"
	_bangs_shadow_sprite.texture = bangs_e["base_texture"]
	_bangs_shadow_sprite.centered = false
	var bangs_rect: Rect2 = bangs_e["bounds"]
	var face_piv: Vector2 = face_e["pivot"]
	_bangs_shadow_sprite.position = bangs_rect.position - face_piv + Vector2(0.0, 14.0)
	_bangs_shadow_sprite.modulate = Color(0.08, 0.12, 0.28, 0.18)
	_bangs_shadow_sprite.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
	face_visual.add_child(_bangs_shadow_sprite)


func _attach_anime_overlays() -> void:
	_overlay_entries.clear()
	for pid in _part_entries.keys():
		var e: Dictionary = _part_entries[pid]
		var alpha: float = e["anime_overlay_alpha"]
		if alpha <= 0.001:
			continue
		var ghost_holder := Node2D.new()
		ghost_holder.name = "AnimeOverlay_%s" % pid
		ghost_holder.z_index = 45
		_head_node.add_child(ghost_holder)

		var sp := Sprite2D.new()
		sp.texture = e["base_texture"]
		sp.centered = false
		var r: Rect2 = e["bounds"]
		sp.position = r.position - e["pivot"]
		sp.modulate = Color(1.0, 1.0, 1.0, alpha)
		sp.texture_filter = CanvasItem.TEXTURE_FILTER_LINEAR
		ghost_holder.add_child(sp)
		_overlay_entries.append({
			"source_id": pid,
			"holder": ghost_holder,
			"sprite": sp,
			"alpha": alpha,
		})


func _build_grid_mesh(top_left: Vector2, sz: Vector2, cols: int, rows: int) -> Dictionary:
	var verts := PackedVector2Array()
	var uvs := PackedVector2Array()
	for r in range(rows + 1):
		var v := float(r) / float(rows)
		for c in range(cols + 1):
			var u := float(c) / float(cols)
			verts.append(top_left + Vector2(u * sz.x, v * sz.y))
			uvs.append(Vector2(u * sz.x, v * sz.y))

	var polys: Array = []
	var stride := cols + 1
	for r in range(rows):
		for c in range(cols):
			var i0 := r * stride + c
			var i1 := i0 + 1
			var i2 := i0 + stride + 1
			var i3 := i0 + stride
			polys.append(PackedInt32Array([i0, i1, i2, i3]))
	return {"verts": verts, "uvs": uvs, "polys": polys}


func _process(delta: float) -> void:
	if not animation_enabled or _stage_root == null:
		return
	var dt := clampf(delta, 0.001, 0.05)
	_elapsed += dt

	# Smoothly blend expression targets
	var lerp_k := clampf(dt * 8.0, 0.0, 1.0)
	for k in _expr_current.keys():
		var tgt := float(_expr_target.get(k, _expr_current[k]))
		_expr_current[k] = lerpf(float(_expr_current[k]), tgt, lerp_k)

	if not manual_override:
		_evaluate_procedural_params(_elapsed)
	else:
		# Even under manual/cursor head control, keep organic breath, auto-blink, expressions, and speech alive!
		_evaluate_life_and_speech(_elapsed)
	_step_physics(dt)
	_apply_pose(dt)


func _evaluate_procedural_params(t: float) -> void:
	_evaluate_life_and_speech(t)
	if idle_motion_enabled:
		# Gentle living idle head/body micro-motion (natural dialogue cadence, never jittery)
		param_body_z = sin(t * 0.65) * 1.15
		param_angle_x = sin(t * 0.52) * 5.2 + sin(t * 1.13) * 1.4
		param_angle_y = sin(t * 0.78 + 0.6) * 2.8
		param_angle_z = sin(t * 0.61 + 1.1) * 2.6
		param_gaze = Vector2(sin(t * 0.47 + 0.3) * 0.38, sin(t * 0.73) * 0.18)
	else:
		param_body_z = 0.0
		param_angle_x = 0.0
		param_angle_y = 0.0
		param_angle_z = 0.0


func _evaluate_life_and_speech(t: float) -> void:
	# Organic chest breathing (~4.2s cycle)
	param_breath = 0.5 + 0.5 * sin(t * TAU / 4.2)

	# Organic auto-blink (every ~3.9s with subtle phase variation)
	var blink_cycle := fposmod(t + 0.4, 3.9)
	var blink_open := 1.0
	if blink_cycle >= 3.35 and blink_cycle < 3.41:
		blink_open = 1.0 - (blink_cycle - 3.35) / 0.06
	elif blink_cycle >= 3.41 and blink_cycle < 3.455:
		blink_open = 0.0
	elif blink_cycle >= 3.455 and blink_cycle < 3.575:
		blink_open = (blink_cycle - 3.455) / 0.12
	var expr_eye_scale := float(_expr_current.get("eye_open_bias", 1.0))
	param_eye_open_r = clampf(blink_open * expr_eye_scale, 0.0, 1.15)
	param_eye_open_l = clampf(blink_open * expr_eye_scale, 0.0, 1.15)

	# Organic dialogue mouth cadence (smooth syllable waves, never harsh flashing)
	var base_mouth := float(_expr_current.get("mouth_open_bias", 0.0))
	if speaking:
		var wave := 0.5 + 0.35 * sin(t * 13.5) + 0.15 * sin(t * 7.8 + 1.1)
		var pause_gate := smoothstep(0.15, 0.48, 0.5 + 0.5 * sin(t * 3.8))
		param_mouth_open = clampf(maxf(base_mouth, wave * pause_gate * 0.92), 0.0, 1.0)
	else:
		param_mouth_open = base_mouth

	param_mouth_smile = float(_expr_current.get("mouth_smile", 0.0))
	param_brow_y = float(_expr_current.get("brow_y", 0.0))
	param_brow_angle = float(_expr_current.get("brow_angle", 0.0))


func _step_physics(dt: float) -> void:
	var vel_x := (param_angle_x - _prev_angle_x) / dt
	var vel_z := (param_angle_z - _prev_angle_z) / dt
	var vel_bz := (param_body_z - _prev_body_z) / dt
	_prev_angle_x = param_angle_x
	_prev_angle_z = param_angle_z
	_prev_body_z = param_body_z

	var head_drive := -vel_x * 0.055 - vel_z * 0.08 - vel_bz * 0.10
	var body_drive := -vel_bz * 0.12 - vel_x * 0.02
	var wind := sin(_elapsed * 1.45) * 0.032 + sin(_elapsed * 2.7 + 0.8) * 0.014

	for cid in _chains.keys():
		var chain: PendulumChain = _chains[cid]
		var grav_bias := deg_to_rad(-(param_angle_z + param_body_z) * 0.35) + wind
		if cid == "apron_front":
			chain.step(dt, body_drive, deg_to_rad(-param_body_z * 0.5) + wind * 0.7)
		elif cid.begins_with("earring"):
			chain.step(dt, head_drive * 1.35, deg_to_rad(-(param_angle_z + param_body_z) * 0.75))
		else:
			chain.step(dt, head_drive, grav_bias)


func _apply_pose(_dt: float) -> void:
	if _body_node == null or _head_node == null:
		return

	var overrides: Dictionary = rig.get("character_overrides", {})
	var breath_px := (param_breath - 0.5) * 7.0
	var breath_scale_y := 1.0 + (param_breath - 0.5) * 0.012
	var breath_scale_x := 1.0 + (param_breath - 0.5) * 0.006

	# 1. Body rig transform
	_body_node.position = body_pivot + Vector2(0.0, -breath_px * 0.4)
	_body_node.rotation_degrees = param_body_z
	_body_node.scale = Vector2(breath_scale_x, breath_scale_y)

	# 2. Deform body_torso neck smoothly + compute exact unified live head pivot (Body -> Neck -> Head FK)
	var head_offset := Vector2(param_angle_x * 0.75, -param_angle_y * 0.55 - breath_px * 0.5)
	_deform_body_neck(head_offset)
	_head_node.position = (head_pivot - body_pivot) + head_offset
	_head_node.rotation_degrees = param_angle_z
	# Symmetric horizontal foreshortening only (NO diagonal AngleX * AngleY shear!)
	var yaw_cos := cos(deg_to_rad(param_angle_x * 1.35))
	_head_node.scale = Vector2(lerpf(1.0, yaw_cos, 0.55), 1.0)

	# 3. Arms subtle breathing lift
	if _part_entries.has("arm_R"):
		var ar: Dictionary = _part_entries["arm_R"]
		ar["holder"].position = ar["rest_local_pos"] + Vector2(-breath_px * 0.25, -breath_px * 0.55)
		ar["holder"].rotation_degrees = (param_breath - 0.5) * 1.15 - param_body_z * 0.25
	if _part_entries.has("arm_L"):
		var al: Dictionary = _part_entries["arm_L"]
		al["holder"].position = al["rest_local_pos"] + Vector2(breath_px * 0.2, -breath_px * 0.35)
		al["holder"].rotation_degrees = -(param_breath - 0.5) * 1.35 - param_body_z * 0.35

	# 4. Facial parallax (nose +, ears -, face features follow gaze/yaw cleanly)
	var par_base := Vector2(param_angle_x * 0.95, -param_angle_y * 0.75)
	for pid in ["face_base", "eye_R_sclera", "eye_L_sclera", "eye_R_lashes", "eye_L_lashes", "mouth", "brow_R", "brow_L", "earring_R", "earring_L", "hairpin_crescent"]:
		if not _part_entries.has(pid):
			continue
		var e: Dictionary = _part_entries[pid]
		var par: Vector2 = e["parallax"]
		e["holder"].position = e["rest_local_pos"] + Vector2(par_base.x * par.x, par_base.y * par.y)

	# 5. Eyes blink + iris gaze (honoring per-character overrides such as mechanical eye lock)
	_update_eye("R", param_eye_open_r, overrides.get("eye_R", {}))
	_update_eye("L", param_eye_open_l, overrides.get("eye_L", {}))

	# 6. Mouth speech & smile (smooth local lip-axis scaling from upper-lip anchor + silky alpha cross-fade)
	if _part_entries.has("mouth"):
		var m: Dictionary = _part_entries["mouth"]
		var m_closed: Sprite2D = m["sprite"]
		var m_open: Sprite2D = m.get("mouth_open_sprite")
		var m_scale: Node2D = m.get("mouth_scale")
		var open_v := clampf(param_mouth_open, 0.0, 1.0)
		if m_scale != null and m_open != null:
			# Cross-fade cleanly across open_v in [0.05, 0.28] — zero jarring pop!
			var blend := smoothstep(0.05, 0.28, open_v)
			m_closed.modulate.a = 1.0 - blend
			m_open.modulate.a = blend
			# Subtle vowel width modulation when talking (A/I/U/E/O natural cadence)
			var vowel_w := 1.0 + sin(_elapsed * 11.2) * 0.07 * blend if speaking else 1.0
			var sx := (1.0 + param_mouth_smile * 0.07) * lerpf(1.0, vowel_w, blend)
			var sy := lerpf(1.0, lerpf(0.28, 1.02, open_v), blend)
			m_scale.scale = Vector2(sx, sy)
		elif m_closed != null:
			m["holder"].scale = Vector2(1.0 + param_mouth_smile * 0.08, 1.0)

	# 7. Brows expression
	for side in ["R", "L"]:
		var bid := "brow_%s" % side
		if not _part_entries.has(bid):
			continue
		var b: Dictionary = _part_entries[bid]
		var sign_x := -1.0 if side == "R" else 1.0
		b["holder"].position += Vector2(0.0, -param_brow_y * 7.0)
		b["holder"].rotation_degrees = param_brow_angle * 9.0 * sign_x

	# 8. Pendulum mesh deformation for hair, apron, earrings, crescent hairpin
	_deform_back_hair_mesh(head_offset)
	_deform_pendulum_mesh("hair_side_R", "hair_side_R", 26.0, 0.15)
	_deform_pendulum_mesh("hair_side_L", "hair_side_L", 30.0, 0.15)
	_deform_pendulum_mesh("hair_bangs", "hair_bangs", 14.0, 0.05)
	_deform_pendulum_mesh("apron_front", "apron_front", 20.0, 0.08)

	for side in ["R", "L"]:
		var eid := "earring_%s" % side
		if _part_entries.has(eid) and _chains.has(eid):
			var c: PendulumChain = _chains[eid]
			_part_entries[eid]["holder"].rotation_degrees = rad_to_deg(c.angles[0]) * 1.45

	if _part_entries.has("hairpin_crescent") and _chains.has("hair_bangs"):
		var bc: PendulumChain = _chains["hair_bangs"]
		_part_entries["hairpin_crescent"]["holder"].rotation_degrees = rad_to_deg(bc.angles[0]) * 0.45

	# 9. Dynamic bangs forehead cast shadow
	if is_instance_valid(_bangs_shadow_sprite) and _part_entries.has("face_base") and _part_entries.has("hair_bangs"):
		var bangs_rect: Rect2 = _part_entries["hair_bangs"]["bounds"]
		var face_piv: Vector2 = _part_entries["face_base"]["pivot"]
		var bang_sway: float = 0.0
		if _chains.has("hair_bangs"):
			var bchain: PendulumChain = _chains["hair_bangs"]
			bang_sway = bchain.angles[0] * 18.0
		_bangs_shadow_sprite.position = bangs_rect.position - face_piv + Vector2(param_angle_x * 0.45 + bang_sway, 13.0 - param_angle_y * 0.35)

	# 10. Sync translucent anime over-bangs brows & upper lashes
	for ov in _overlay_entries:
		var src_e: Dictionary = _part_entries[ov["source_id"]]
		var gh: Node2D = ov["holder"]
		var gsp: Sprite2D = ov["sprite"]
		gh.position = src_e["holder"].position
		gh.rotation = src_e["holder"].rotation
		gh.scale = src_e["holder"].scale
		if src_e["sprite"] != null:
			gsp.texture = src_e["sprite"].texture


func _update_eye(side: String, open_val: float, ov: Dictionary) -> void:
	var blink_ok := bool(ov.get("blink_enabled", true))
	var gaze_ok := bool(ov.get("gaze_enabled", true))
	var eff_open := open_val if blink_ok else 1.0

	var scl_id := "eye_%s_sclera" % side
	var iris_id := "eye_%s_iris" % side
	var lash_id := "eye_%s_lashes" % side

	if _part_entries.has(scl_id):
		var sc: Dictionary = _part_entries[scl_id]
		sc["holder"].scale = Vector2(1.0, maxf(0.05, eff_open))
		sc["holder"].visible = eff_open > 0.16

	if _part_entries.has(iris_id):
		var ir: Dictionary = _part_entries[iris_id]
		var gaze_shift := Vector2(param_gaze.x * 7.5, param_gaze.y * 4.5) if gaze_ok else Vector2.ZERO
		# Compensate parent sclera Y scale so iris stays round while clipped smoothly by eyelid
		var inv_y := 1.0 / maxf(0.25, eff_open)
		ir["holder"].position = ir["rest_local_pos"] + gaze_shift
		ir["holder"].scale = Vector2(1.0, inv_y)

	if _part_entries.has(lash_id):
		var la: Dictionary = _part_entries[lash_id]
		var sp: Sprite2D = la["sprite"]
		var vars: Dictionary = la["variants"]
		if eff_open < 0.22 and vars.has("closed"):
			sp.texture = vars["closed"]
			la["holder"].scale = Vector2(1.0, 1.0)
		else:
			sp.texture = la["base_texture"]
			la["holder"].scale = Vector2(1.0, lerpf(0.35, 1.0, clampf(eff_open, 0.0, 1.0)))


func _deform_body_neck(head_offset: Vector2) -> void:
	if not _part_entries.has("body_torso"):
		return
	var e: Dictionary = _part_entries["body_torso"]
	var poly: Polygon2D = e["poly"]
	if poly == null:
		return
	var rest: PackedVector2Array = e["rest_verts"]
	var deformed := rest.duplicate()
	var piv: Vector2 = e["pivot"]
	var neck_y_local := neck_pivot.y - piv.y
	var head_y_local := head_pivot.y - piv.y
	var span := maxf(24.0, neck_y_local - head_y_local)

	for i in range(deformed.size()):
		var v := rest[i]
		if v.y < neck_y_local:
			var t := clampf((neck_y_local - v.y) / span, 0.0, 1.0)
			# Smooth 3-tier S-curve neck bend matching liveHeadPivot
			var w := t * t * (3.0 - 2.0 * t)
			deformed[i] = v + head_offset * w
	poly.polygon = deformed


func _deform_back_hair_mesh(head_offset: Vector2) -> void:
	if not _part_entries.has("back_hair") or not _chains.has("back_hair"):
		return
	var e: Dictionary = _part_entries["back_hair"]
	var poly: Polygon2D = e["poly"]
	if poly == null:
		return
	var chain: PendulumChain = _chains["back_hair"]
	var rest: PackedVector2Array = e["rest_verts"]
	var r: Rect2 = e["bounds"]
	var piv: Vector2 = e["pivot"]
	var top_y := r.position.y - piv.y
	var h := maxf(1.0, r.size.y)
	var deformed := rest.duplicate()
	var yaw_shift := -param_angle_x * 0.45

	for i in range(deformed.size()):
		var v := rest[i]
		var v_norm := clampf((v.y - top_y) / h, 0.0, 1.0)
		# Upper nape follows head motion smoothly (eliminating skull/neck lag), while lower length cascades with S-wave pendulum
		var head_follow := pow(1.0 - v_norm, 2.2) * 0.65
		var dx := head_offset.x * head_follow + chain.sample_offset(v_norm) * 52.0 + yaw_shift * (v_norm * v_norm)
		var dy := head_offset.y * head_follow - absf(chain.sample_offset(v_norm) * 52.0) * 0.07 * v_norm
		deformed[i] = Vector2(v.x + dx, v.y + dy)
	poly.polygon = deformed


func _deform_pendulum_mesh(part_id: String, chain_id: String, sway_px: float, follow_yaw: float) -> void:
	if not _part_entries.has(part_id) or not _chains.has(chain_id):
		return
	var e: Dictionary = _part_entries[part_id]
	var poly: Polygon2D = e["poly"]
	if poly == null:
		return
	var chain: PendulumChain = _chains[chain_id]
	var rest: PackedVector2Array = e["rest_verts"]
	var r: Rect2 = e["bounds"]
	var piv: Vector2 = e["pivot"]
	var top_y := r.position.y - piv.y
	var h := maxf(1.0, r.size.y)
	var deformed := rest.duplicate()
	var yaw_shift := -param_angle_x * follow_yaw

	for i in range(deformed.size()):
		var v := rest[i]
		var v_norm := clampf((v.y - top_y) / h, 0.0, 1.0)
		var dx := chain.sample_offset(v_norm) * sway_px + yaw_shift * (v_norm * v_norm)
		var dy := absf(dx) * 0.08 * v_norm
		deformed[i] = Vector2(v.x + dx, v.y - dy)
	poly.polygon = deformed


func _update_framing() -> void:
	if _stage_root == null or size.x <= 1.0 or size.y <= 1.0:
		return
	var framings: Dictionary = rig.get("framing", {})
	var fcfg: Dictionary = framings.get(framing_mode, {"zoom": 1.0, "focus": [0.5, 0.5]})
	var zoom := float(fcfg.get("zoom", 1.0))
	var focus_arr: Array = fcfg.get("focus", [0.5, 0.5])
	var focus := Vector2(float(focus_arr[0]) * canvas_size.x, float(focus_arr[1]) * canvas_size.y)

	var base_scale := minf(size.x / canvas_size.x, size.y / canvas_size.y)
	var eff_scale := base_scale * zoom
	_stage_root.scale = Vector2.ONE * eff_scale
	_stage_root.position = size * 0.5 - focus * eff_scale


func _clear_stage() -> void:
	if is_instance_valid(_stage_root):
		_stage_root.queue_free()
		_stage_root = null
	_body_node = null
	_head_node = null
	_part_entries.clear()
	_overlay_entries.clear()
	_chains.clear()


func _load_texture(path: String) -> Texture2D:
	if path.begins_with("res://") and ResourceLoader.exists(path):
		var res := load(path)
		if res is Texture2D:
			return res
	var img := Image.new()
	if img.load(path) != OK:
		return null
	return ImageTexture.create_from_image(img)


func _vec2(arr: Variant) -> Vector2:
	if arr is Array and arr.size() >= 2:
		return Vector2(float(arr[0]), float(arr[1]))
	return Vector2.ZERO
