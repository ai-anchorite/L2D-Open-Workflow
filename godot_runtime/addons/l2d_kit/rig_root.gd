@tool
class_name L2dRigRoot
extends Node2D

@export var show_bones: bool = false:
	set(v):
		show_bones = v
		if _overlay != null:
			_overlay.visible = v
			_overlay.queue_redraw()

var _overlay: Node2D = null


func _ready() -> void:
	_ensure_overlay()


func _ensure_overlay() -> void:
	if _overlay != null and is_instance_valid(_overlay):
		return
	_overlay = get_node_or_null("__BoneOverlay") as Node2D
	if _overlay == null:
		_overlay = Node2D.new()
		_overlay.name = "__BoneOverlay"
		_overlay.z_index = 200
		_overlay.draw.connect(_draw_bones_on_overlay)
		add_child(_overlay)
	_overlay.visible = show_bones


func _process(_delta: float) -> void:
	if show_bones:
		_ensure_overlay()
		_overlay.visible = true
		_overlay.queue_redraw()


func get_anim_player() -> AnimationPlayer:
	return get_node_or_null("AnimationPlayer") as AnimationPlayer


func get_skeleton() -> Skeleton2D:
	return get_node_or_null("RigContainer/Skeleton2D") as Skeleton2D


func play_anim(anim_name: String) -> void:
	var ap: AnimationPlayer = get_anim_player()
	if ap != null and ap.has_animation(anim_name):
		ap.play(anim_name)


func _draw_bones_on_overlay() -> void:
	if not show_bones or _overlay == null:
		return
	var skel: Skeleton2D = get_skeleton()
	if skel == null:
		return
	var inv_self: Transform2D = _overlay.global_transform.affine_inverse()
	_draw_bone_recursive(skel, inv_self)


func _draw_bone_recursive(node: Node, inv_self: Transform2D) -> void:
	for child in node.get_children():
		if child is Bone2D:
			var b: Bone2D = child as Bone2D
			var p0: Vector2 = inv_self * b.global_position
			var length: float = maxf(b.get_length(), 18.0)
			var ang: float = b.get_bone_angle()
			var local_tip: Vector2 = Vector2(cos(ang), sin(ang)) * length
			var p1: Vector2 = inv_self * (b.global_transform * local_tip)

			var dir: Vector2 = p1 - p0
			var dist: float = dir.length()
			if dist > 4.0 and b.name != "SawBladePlane":
				var perp: Vector2 = Vector2(-dir.y, dir.x).normalized() * clampf(dist * 0.09, 3.5, 11.0)
				var mid: Vector2 = p0 + dir * 0.22
				var pts := PackedVector2Array([p0, mid + perp, p1, mid - perp, p0])
				_overlay.draw_colored_polygon(
					PackedVector2Array([p0, mid + perp, p1, mid - perp]),
					Color(0.20, 0.88, 1.0, 0.22)
				)
				_overlay.draw_polyline(pts, Color(0.32, 0.96, 1.0, 0.92), 2.0, true)

			if b.name != "SawBladePlane":
				_overlay.draw_circle(p0, 5.0, Color(1.0, 0.84, 0.18, 0.96))
				_overlay.draw_arc(p0, 5.0, 0.0, TAU, 16, Color(0.08, 0.10, 0.15, 0.95), 1.5, true)
			_draw_bone_recursive(b, inv_self)
