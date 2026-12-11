class_name Parallax25DStage
extends Control

@export_file("*.json") var config_path: String = ""
@export var autoplay: bool = true
@export var enable_particles: bool = true

var _config: Dictionary = {}
var _viewport_container: SubViewportContainer
var _viewport: SubViewport
var _world_root: Node3D
var _camera: Camera3D
var _layer_nodes: Array[Dictionary] = []
var _particles: GPUParticles3D
var _elapsed: float = 0.0
var _duration: float = 8.0
var _focal_length: float = 1450.0
var _base_zoom: float = 1.12
var _ref_width: float = 1920.0
var _ref_height: float = 1080.0
var _world_scale: float = 0.01 # 100 config depth units = 1.0 Godot meter
var _cam_cfg: Dictionary = {}


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_build_viewport()
	if not config_path.is_empty():
		load_scene_config(config_path)


func _build_viewport() -> void:
	_viewport_container = SubViewportContainer.new()
	_viewport_container.name = "StageContainer"
	_viewport_container.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_viewport_container.stretch = true
	add_child(_viewport_container)

	_viewport = SubViewport.new()
	_viewport.name = "StageViewport"
	_viewport.size = Vector2i(1280, 720)
	_viewport.msaa_3d = Viewport.MSAA_4X
	_viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	_viewport.own_world_3d = true
	_viewport_container.add_child(_viewport)

	_world_root = Node3D.new()
	_world_root.name = "World25D"
	_viewport.add_child(_world_root)

	var env_node := WorldEnvironment.new()
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0.05, 0.05, 0.07, 1.0)
	env.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	env_node.environment = env
	_world_root.add_child(env_node)

	_camera = Camera3D.new()
	_camera.name = "Camera25D"
	_camera.projection = Camera3D.PROJECTION_PERSPECTIVE
	_camera.near = 0.2
	_camera.far = 200.0
	_camera.current = true
	_world_root.add_child(_camera)


func load_scene_config(json_path: String) -> bool:
	var raw_text := FileAccess.get_file_as_string(json_path)
	if raw_text.is_empty():
		push_error("Parallax25DStage: failed to read config: %s" % json_path)
		return false
	var parsed: Variant = JSON.parse_string(raw_text)
	if typeof(parsed) != TYPE_DICTIONARY:
		push_error("Parallax25DStage: invalid JSON in %s" % json_path)
		return false
	_config = parsed
	_clear_layers()

	_ref_width = float(_config.get("width", 1920))
	_ref_height = float(_config.get("height", 1080))
	_duration = maxf(0.1, float(_config.get("duration", 8.0)))
	_focal_length = float(_config.get("focal_length", 1450.0))
	_base_zoom = float(_config.get("base_zoom", 1.12))
	_cam_cfg = _config.get("camera", {})

	# Exact vertical FOV matching f_eff = focal_length * base_zoom
	var half_h := _ref_height * 0.5
	var fov_rad := 2.0 * atan(half_h / (_focal_length * _base_zoom))
	_camera.fov = rad_to_deg(fov_rad)

	var base_dir := json_path.get_base_dir()
	var layers_rel := str(_config.get("layers_dir", "layers"))
	var layers_arr: Array = _config.get("layers", [])

	for i in range(layers_arr.size()):
		var item: Dictionary = layers_arr[i]
		var file_name := str(item.get("file", ""))
		var full_path := base_dir.path_join(layers_rel).path_join(file_name)
		var tex := _load_texture_any(full_path)
		if tex == null:
			push_error("Parallax25DStage: failed to load layer texture: %s" % full_path)
			continue

		var z_cfg := float(item.get("z", 1200.0))
		var depth_m := z_cfg * _world_scale
		# At rest (base_zoom=1.0), visible height at depth_m is depth_m * (_ref_height / _focal_length).
		var plane_height_m := depth_m * (_ref_height / _focal_length)
		var pixel_size := plane_height_m / float(max(tex.get_height(), 1))

		var pivot_node := Node3D.new()
		pivot_node.name = "Layer_%02d_%s" % [i, file_name.get_basename()]
		pivot_node.position = Vector3(0.0, 0.0, -depth_m)
		_world_root.add_child(pivot_node)

		var sprite := Sprite3D.new()
		sprite.name = "Sprite"
		sprite.texture = tex
		sprite.pixel_size = pixel_size
		sprite.shaded = false
		sprite.double_sided = false
		sprite.transparent = true
		sprite.alpha_cut = SpriteBase3D.ALPHA_CUT_DISABLED
		sprite.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS
		sprite.render_priority = i
		pivot_node.add_child(sprite)

		_layer_nodes.append({
			"node": pivot_node,
			"sprite": sprite,
			"base_z": -depth_m,
			"pixel_size": pixel_size,
			"motion": item.get("motion", {}),
		})

	if enable_particles:
		_build_particles(_config.get("fx", {}))

	_elapsed = 0.0
	_apply_frame(0.0)
	return true


func _load_texture_any(path: String) -> Texture2D:
	if path.begins_with("res://") and ResourceLoader.exists(path):
		var res := load(path)
		if res is Texture2D:
			return res
	var img := Image.new()
	var err := img.load(path)
	if err != OK:
		return null
	return ImageTexture.create_from_image(img)


func _clear_layers() -> void:
	for entry in _layer_nodes:
		var n: Node = entry.get("node")
		if is_instance_valid(n):
			n.queue_free()
	_layer_nodes.clear()
	if is_instance_valid(_particles):
		_particles.queue_free()
		_particles = null


func _build_particles(fx_cfg: Dictionary) -> void:
	var fx_type := str(fx_cfg.get("type", "none"))
	if fx_type == "none":
		return
	var count := int(fx_cfg.get("count", 48))
	_particles = GPUParticles3D.new()
	_particles.name = "AtmosphereFX"
	_particles.amount = maxi(8, count)
	_particles.lifetime = 6.0
	_particles.preprocess = 3.0
	_particles.position = Vector3(0.0, 0.0, -10.5)

	var proc := ParticleProcessMaterial.new()
	proc.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	proc.emission_box_extents = Vector3(11.0, 5.5, 4.5)
	if fx_type == "canyon_dust":
		proc.direction = Vector3(1.0, 0.08, 0.0)
		proc.spread = 22.0
		proc.initial_velocity_min = 0.55
		proc.initial_velocity_max = 1.45
		proc.gravity = Vector3(0.0, -0.02, 0.0)
		proc.color = Color(1.0, 0.80, 0.50, 0.52)
	else:
		proc.direction = Vector3(0.0, 1.0, 0.0)
		proc.spread = 40.0
		proc.initial_velocity_min = 0.3
		proc.initial_velocity_max = 0.9
		proc.gravity = Vector3.ZERO
		proc.color = Color(1.0, 0.92, 0.72, 0.65)
	proc.scale_min = 0.45
	proc.scale_max = 1.35
	_particles.process_material = proc

	var quad := QuadMesh.new()
	quad.size = Vector2(0.11, 0.11)
	var grad := Gradient.new()
	grad.offsets = PackedFloat32Array([0.0, 0.35, 0.85, 1.0])
	grad.colors = PackedColorArray([
		Color(1.0, 0.95, 0.80, 0.90),
		Color(1.0, 0.80, 0.48, 0.35),
		Color(0.0, 0.0, 0.0, 0.0),
		Color(0.0, 0.0, 0.0, 0.0),
	])
	var rad_tex := GradientTexture2D.new()
	rad_tex.gradient = grad
	rad_tex.fill = GradientTexture2D.FILL_RADIAL
	rad_tex.fill_from = Vector2(0.5, 0.5)
	rad_tex.fill_to = Vector2(0.5, 0.0)
	rad_tex.width = 32
	rad_tex.height = 32

	var mat := StandardMaterial3D.new()
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.blend_mode = BaseMaterial3D.BLEND_MODE_ADD
	mat.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	mat.vertex_color_use_as_albedo = true
	mat.albedo_texture = rad_tex
	mat.albedo_color = Color(1.0, 0.88, 0.62, 0.85)
	quad.material = mat
	_particles.draw_pass_1 = quad
	_world_root.add_child(_particles)


func seek(seconds: float) -> void:
	_elapsed = maxf(0.0, seconds)
	_apply_frame(_elapsed)


func _process(delta: float) -> void:
	if not autoplay or _layer_nodes.is_empty():
		return
	_elapsed += clampf(delta, 0.0, 0.05)
	_apply_frame(_elapsed)


func _apply_frame(t: float) -> void:
	if _camera == null:
		return
	var theta := TAU * (t / _duration)
	var amp_x := float(_cam_cfg.get("amp_x", 42.0)) * _world_scale
	var amp_y := float(_cam_cfg.get("amp_y", 12.0)) * _world_scale
	var dolly_z := float(_cam_cfg.get("dolly_z", 85.0)) * _world_scale
	var yaw_deg := float(_cam_cfg.get("yaw_deg", -1.4))
	var pitch_deg := float(_cam_cfg.get("pitch_deg", 0.45))

	# Smooth cinema camera orbit & gentle push-in
	var cam_x := amp_x * sin(theta)
	var cam_y := -amp_y * sin(2.0 * theta)
	var cam_z := -dolly_z * (0.5 - 0.5 * cos(theta))
	_camera.position = Vector3(cam_x, cam_y, cam_z)
	_camera.rotation_degrees = Vector3(
		-pitch_deg * sin(2.0 * theta),
		-yaw_deg * sin(theta),
		0.0
	)

	for entry in _layer_nodes:
		var mot: Dictionary = entry["motion"]
		if mot.is_empty():
			continue
		var n: Node3D = entry["node"]
		var ps: float = entry["pixel_size"]
		var ox := float(mot.get("bob_x", 0.0)) * sin(float(mot.get("bob_x_freq", 1.0)) * theta) * ps
		var oy := -float(mot.get("bob_y", 0.0)) * sin(float(mot.get("bob_y_freq", 1.0)) * theta) * ps
		var rot_z := float(mot.get("rot_deg", 0.0)) * sin(float(mot.get("rot_freq", 1.0)) * theta)
		n.position = Vector3(ox, oy, float(entry["base_z"]))
		n.rotation_degrees = Vector3(0.0, 0.0, rot_z)
		var pulse := float(mot.get("alpha_pulse", 0.0))
		if absf(pulse) > 0.0001:
			var sp: Sprite3D = entry["sprite"]
			sp.modulate.a = clampf(1.0 + pulse * sin(float(mot.get("alpha_freq", 1.0)) * theta), 0.1, 1.0)
