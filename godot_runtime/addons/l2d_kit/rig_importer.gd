extends SceneTree

const RIG_ROOT_SCRIPT := preload("res://addons/l2d_kit/rig_root.gd")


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


func _set_owner_recursive(node: Node, owner_node: Node) -> void:
	for child in node.get_children():
		child.owner = owner_node
		_set_owner_recursive(child, owner_node)


func _load_texture(res_parts_dir: String, part_file: String, spec_dir: String) -> Texture2D:
	var fname: String = part_file.get_file()
	if not res_parts_dir.is_empty():
		var res_path: String = res_parts_dir.path_join(fname)
		if ResourceLoader.exists(res_path):
			var loaded := ResourceLoader.load(res_path)
			if loaded is Texture2D:
				return loaded as Texture2D
		var abs_res := ProjectSettings.globalize_path(res_path)
		if FileAccess.file_exists(abs_res):
			var img := Image.load_from_file(abs_res)
			if img != null:
				return ImageTexture.create_from_image(img)
	var fallback := spec_dir.path_join(part_file)
	var img2 := Image.load_from_file(fallback)
	if img2 != null:
		return ImageTexture.create_from_image(img2)
	return null


func _add_track(
	anim: Animation,
	path_str: String,
	keys: Array,
	interp: Animation.InterpolationType = Animation.INTERPOLATION_CUBIC
) -> void:
	var track_idx: int = anim.add_track(Animation.TYPE_VALUE)
	anim.track_set_path(track_idx, NodePath(path_str))
	anim.track_set_interpolation_type(track_idx, interp)
	anim.value_track_set_update_mode(track_idx, Animation.UPDATE_CONTINUOUS)
	for pair in keys:
		var t: float = float(pair[0])
		var val: Variant = pair[1]
		var trans: float = float(pair[2]) if pair.size() > 2 else 1.0
		var kidx: int = anim.track_insert_key(track_idx, t, val)
		anim.track_set_key_transition(track_idx, kidx, trans)


func _web_keys(track: Array, property: String, rest_angle: float, fps: float) -> Array:
	var result: Array = []
	for i in track.size():
		var left: Dictionary = track[i]
		var right: Dictionary = track[mini(i+1,track.size()-1)]
		var dt := float(right["t"])-float(left["t"])
		var count := maxi(1, ceili(dt * maxf(120.0,fps)))
		for j in count:
			var u := float(j)/count
			var k := u
			match str(left["ease"]):
				"smooth": k = u*u*(3.0-2.0*u)
				"ease_in": k = u*u
				"ease_out": k = 1.0-(1.0-u)*(1.0-u)
				"step": k = 0.0
			var value: Variant
			if property == "position":
				var a: Array = left["v"]
				var b: Array = right["v"]
				value = Vector2(a[0],a[1]).lerp(Vector2(b[0],b[1]),k)
			else:
				value = lerpf(left["v"],right["v"],k)
				if property == "rotation":
					value = deg_to_rad(rest_angle + value)
			result.append([float(left["t"])+u*dt,value])
			if left["ease"] == "step" and j == count-1 and dt > 0.00001:
				result.append([float(right["t"])-0.000001,value])
	return result


func _project_library(project: Dictionary, paths: Dictionary, rest_pos: Dictionary, extensions: Dictionary) -> AnimationLibrary:
	var lib := AnimationLibrary.new()
	var reset := Animation.new()
	reset.length = 0.05
	var prefix: String = "RigContainer/Skeleton2D/"
	for bone: Dictionary in project["bones"]:
		if bool(bone["helper"]):
			continue
		var id: String = bone["id"]
		var path: String = prefix + str(paths[id])
		if extensions.is_empty():
			_add_track(reset, path + ":position", [[0.0, rest_pos[id]]], Animation.INTERPOLATION_LINEAR)
		else:
			_add_track(reset, path + ":movement", [[0.0, Vector2.ZERO]], Animation.INTERPOLATION_LINEAR)
			_add_track(reset, path + ":axial_stretch", [[0.0, 1.0]], Animation.INTERPOLATION_LINEAR)
		_add_track(reset, path + ":rotation", [[0.0, deg_to_rad(float(bone.get("local_rot_deg",0.0)))]], Animation.INTERPOLATION_LINEAR)
	lib.add_animation("RESET", reset)

	var angles := {}
	for bone: Dictionary in project["bones"]:
		angles[bone["id"]]=bone["local_rot_deg"]
	var transitions: Dictionary = {"linear": 1.0, "smooth": -2.0, "ease_in": 2.0, "ease_out": 0.5, "step": 0.0}
	for clip_name: String in project["clips"]:
		var clip: Dictionary = project["clips"][clip_name]
		var anim := Animation.new()
		anim.length = float(clip["duration"])
		anim.step = 1.0 / float(clip["fps"])
		anim.loop_mode = Animation.LOOP_LINEAR if bool(clip["loop"]) else Animation.LOOP_NONE
		# Independent clips must restore the default length after a stretched clip.
		for id: String in extensions:
			if not clip["tracks"].get(id, {}).has("stretch"):
				_add_track(anim, prefix + str(paths[id]) + ":axial_stretch", [[0.0,1.0]], Animation.INTERPOLATION_LINEAR)
		if not extensions.is_empty():
			for bone: Dictionary in project["bones"]:
				var id: String = bone["id"]
				var active: Dictionary = clip["tracks"].get(id,{})
				if not active.has("position"):
					_add_track(anim,prefix + str(paths[id]) + ":movement",[[0.0,Vector2.ZERO]],Animation.INTERPOLATION_LINEAR)
				if not active.has("rotation"):
					_add_track(anim,prefix + str(paths[id]) + ":rotation",[[0.0,deg_to_rad(angles[id])]],Animation.INTERPOLATION_LINEAR)
		for bid: String in clip["tracks"]:
			var tracks: Dictionary = clip["tracks"][bid]
			for prop: String in tracks:
				var keys: Array = []
				var interpolation: Animation.InterpolationType = Animation.INTERPOLATION_LINEAR
				for key: Dictionary in tracks[prop]:
					var easing: String = key["ease"]
					if easing == "step":
						interpolation = Animation.INTERPOLATION_NEAREST
					elif easing != "linear" and interpolation != Animation.INTERPOLATION_NEAREST:
						interpolation = Animation.INTERPOLATION_CUBIC
					var value: Variant
					if prop == "position":
						var delta_xy: Array = key["v"]
						value = Vector2(delta_xy[0], delta_xy[1])
						if extensions.is_empty():
							value += rest_pos[bid] as Vector2
					elif prop == "stretch":
						value = float(key["v"])
					else:
						value = deg_to_rad(float(key["v"]))
					keys.append([key["t"], value, transitions[easing]])
				var property := prop
				if prop == "stretch":
					property = "axial_stretch"
				elif prop == "position" and not extensions.is_empty():
					property = "movement"
				if not extensions.is_empty():
					keys = _web_keys(tracks[prop],prop,angles[bid],float(clip["fps"]))
					interpolation = Animation.INTERPOLATION_LINEAR
				_add_track(anim, prefix + str(paths[bid]) + ":" + property, keys, interpolation)
		lib.add_animation(clip_name, anim)
	return lib


func _run() -> void:
	var args := _parse_args()
	var is_project: bool = args.has("rig-project")
	var spec_path: String = str(args.get("rig-project", args.get("spec", "")))
	var res_parts: String = str(args.get("res-parts", ""))
	var out_tscn: String = str(args.get("out", "res://exports/asset_rig.tscn"))

	if spec_path.is_empty() or not FileAccess.file_exists(spec_path):
		printerr("ERROR: Rig input not found: ", spec_path)
		quit(1)
		return

	var json_text := FileAccess.get_file_as_string(spec_path)
	var parsed: Variant = JSON.parse_string(json_text.trim_prefix("\uFEFF"))
	if typeof(parsed) != TYPE_DICTIONARY:
		printerr("ERROR: Invalid JSON in ", spec_path)
		quit(1)
		return
	var spec: Dictionary = parsed as Dictionary
	var spec_dir: String = spec_path.get_base_dir()
	if is_project and spec.get("schema") != "l2d_rig_project/1.0":
		printerr("ERROR: Invalid rig project schema")
		quit(1)
		return
	if is_project and not args.has("out"):
		out_tscn = "res://exports/" + str(spec["asset_id"]).validate_filename() + "_rig.tscn"

	var rig_root := Node2D.new()
	rig_root.name = str(spec["asset_id"]) + "_rig" if is_project else "AssetRig"
	rig_root.set_script(RIG_ROOT_SCRIPT)

	var container := Node2D.new()
	container.name = "RigContainer"
	var scale_f: float = float(spec.get("default_scale", 0.42))
	container.scale = Vector2(scale_f, scale_f)
	rig_root.add_child(container)

	var meshes_node := Node2D.new()
	meshes_node.name = "Meshes"
	container.add_child(meshes_node)

	var skel := Skeleton2D.new()
	skel.name = "Skeleton2D"
	container.add_child(skel)

	# Build Bone2D hierarchy
	var bone_nodes: Dictionary = {}
	var bone_rel_paths: Dictionary = {}
	var bone_rest_pos: Dictionary = {}
	var extensions := {}
	var skin_paths := {}
	if is_project:
		for clip: Dictionary in spec["clips"].values():
			for id: String in clip["tracks"]:
				if clip["tracks"][id].has("stretch"):
					extensions[id] = true
	var bones_arr: Array = spec.get("bones", []) as Array

	for b_v in bones_arr:
		var bdef: Dictionary = b_v as Dictionary
		var bid: String = str(bdef["id"])
		var pid: String = str(bdef.get("parent", ""))
		var lpos_arr: Array = bdef.get("local_pos", [0.0, 0.0]) as Array
		var lpos := Vector2(float(lpos_arr[0]), float(lpos_arr[1]))
		var lrot: float = deg_to_rad(float(bdef.get("local_rot_deg", 0.0)))
		var lsc_arr: Array = bdef.get("local_scale", [1.0, 1.0]) as Array
		var lsc := Vector2(float(lsc_arr[0]), float(lsc_arr[1]))
		var blen: float = float(bdef.get("length", 64.0))
		var bang: float = deg_to_rad(float(bdef.get("rest_angle_deg", 0.0)))

		var bone := Bone2D.new()
		if not extensions.is_empty():
			bone.set_script(preload("res://addons/l2d_kit/stretch_joint.gd"))
			bone.set("bind_offset",lpos)
		bone.name = bid
		bone.position = lpos
		bone.rotation = lrot
		bone.scale = lsc
		bone.rest = Transform2D(lrot, lsc, 0.0, lpos)
		bone.set_autocalculate_length_and_angle(false)
		bone.set_length(blen)
		bone.set_bone_angle(bang)

		if pid.is_empty():
			skel.add_child(bone)
			bone_rel_paths[bid] = bid
		else:
			var pnode: Node = bone_nodes.get(pid) as Node
			if pnode == null:
				printerr("ERROR: Missing parent bone ", pid, " for ", bid)
				quit(1)
				return
			pnode.add_child(bone)
			bone_rel_paths[bid] = str(bone_rel_paths[pid]) + "/" + bid

		bone_nodes[bid] = bone
		bone_rest_pos[bid] = lpos

	# Skin-only axes are authored in canvas space and converted to local rest space.
	for bid: String in extensions:
		var node := bone_nodes[bid] as Bone2D
		var target := Vector2.from_angle(node.get_bone_angle())
		var rest_world := skel.global_transform.affine_inverse() * node.global_transform
		var inverse := rest_world.affine_inverse()
		var axis := (inverse * target - inverse.origin).normalized()
		node.set("axis_local",axis)
		var skin := Bone2D.new()
		skin.name = "StretchSkin"
		skin.set_autocalculate_length_and_angle(false)
		skin.rotation = axis.angle()
		skin.rest = skin.transform
		node.add_child(skin,true)
		node.set("skin_path",node.get_path_to(skin))
		skin_paths[bid] = skel.get_path_to(skin)

	# Build Polygon2D meshes bound to Skeleton2D (exact rest-pose coordinates + clean z_index ordering)
	var parts_arr: Array = spec.get("parts", []) as Array
	var loaded_parts := 0
	for p_v in parts_arr:
		var pdef: Dictionary = p_v as Dictionary
		var part_id: String = str(pdef["id"])
		var bone_id: String = str(pdef["bone_id"])
		var z_idx: int = int(pdef.get("z_index", 0))
		var b_rect: Array = pdef["bounds_in_root"] as Array
		var rx: float = float(b_rect[0])
		var ry: float = float(b_rect[1])
		var rw: float = float(b_rect[2])
		var rh: float = float(b_rect[3])

		var tex: Texture2D = _load_texture(res_parts, str(pdef["file"]), spec_dir)
		if tex == null:
			printerr("ERROR: Could not load part texture: ", pdef["file"])
			quit(1)
			return

		var poly := Polygon2D.new()
		poly.name = part_id
		poly.z_index = z_idx
		poly.visible = bool(pdef.get("visible", true))
		poly.texture = tex
		poly.antialiased = false
		poly.polygon = PackedVector2Array([
			Vector2(rx, ry),
			Vector2(rx + rw, ry),
			Vector2(rx + rw, ry + rh),
			Vector2(rx, ry + rh),
		])
		poly.uv = PackedVector2Array([
			Vector2(0.0, 0.0),
			Vector2(rw, 0.0),
			Vector2(rw, rh),
			Vector2(0.0, rh),
		])
		poly.skeleton = NodePath("../../Skeleton2D")
		poly.clear_bones()
		var brel: String = str(bone_rel_paths.get(bone_id, ""))
		if brel.is_empty():
			printerr("ERROR: Part ", part_id, " references unknown bone ", bone_id)
			quit(1)
			return
		if pdef.has("mesh"):
			var mesh: Dictionary = pdef["mesh"]
			var verts := PackedVector2Array()
			var uvs := PackedVector2Array()
			var faces: Array[PackedInt32Array] = []
			var origin: Array = spec["root_canvas"]
			for k in range(0, mesh["vertices"].size(), 2):
				verts.append(Vector2(mesh["vertices"][k]-origin[0],mesh["vertices"][k+1]-origin[1]))
				uvs.append(Vector2(mesh["uvs"][k]*rw, mesh["uvs"][k+1]*rh))
			for k in range(0, mesh["triangles"].size(), 3):
				faces.append(PackedInt32Array(mesh["triangles"].slice(k,k+3)))
			poly.polygon = verts
			poly.uv = uvs
			poly.polygons = faces
			for j in mesh["bone_ids"].size():
				var weights := PackedFloat32Array()
				weights.resize(verts.size())
				for k in mesh["skin_indices"].size():
					if mesh["skin_indices"][k] == j:
						weights[k >> 2] += mesh["skin_weights"][k]
				var id: String = mesh["bone_ids"][j]
				poly.add_bone(NodePath(skin_paths.get(id,bone_rel_paths[id])),weights)
		else:
			poly.add_bone(NodePath(skin_paths.get(bone_id,brel)), PackedFloat32Array([1.0, 1.0, 1.0, 1.0]))
		meshes_node.add_child(poly)
		loaded_parts += 1

	# Add AnimationPlayer with authored combat animations
	var ap := AnimationPlayer.new()
	ap.name = "AnimationPlayer"
	ap.root_node = NodePath("..")
	if is_project:
		ap.add_animation_library("", _project_library(spec, bone_rel_paths, bone_rest_pos, extensions))
	rig_root.add_child(ap)

	_set_owner_recursive(rig_root, rig_root)

	var packed := PackedScene.new()
	var pack_err := packed.pack(rig_root)
	if pack_err != OK:
		printerr("ERROR: PackedScene.pack failed with code ", pack_err)
		quit(1)
		return

	var save_err: Error = DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(out_tscn.get_base_dir()))
	if save_err == OK:
		save_err = ResourceSaver.save(packed, out_tscn)
	if save_err != OK:
		printerr("ERROR: ResourceSaver.save failed with code ", save_err, " for ", out_tscn)
		rig_root.free()
		quit(1)
		return

	print("RIG_IMPORT_OK: saved ", out_tscn, " bones=", bone_nodes.size(), " parts=", loaded_parts)
	rig_root.free()
	quit(0)
