extends Bone2D
## The joint carries rotation. A separate skin bone stretches the artwork while
## child joints inherit the displaced attachment point and keep their own basis.
@export var bind_offset := Vector2.ZERO
@export var axis_local := Vector2.RIGHT
@export var skin_path := NodePath("")
@export var movement := Vector2.ZERO:
	set(value):
		movement = value
		_update_origin()
@export var axial_stretch := 1.0:
	set(value):
		axial_stretch = value
		_update_extension()

func _ready() -> void:
	_update_origin()
	_update_extension()

func _update_origin() -> void:
	var p := get_parent()
	if p != null and p.has_method("attachment_offset"):
		position = p.call("attachment_offset", bind_offset) + movement
	else:
		position = bind_offset + movement

func attachment_offset(point: Vector2) -> Vector2:
	return point + axis_local * axis_local.dot(point) * (axial_stretch - 1.0)

func _update_extension() -> void:
	if not skin_path.is_empty():
		var skin := get_node_or_null(skin_path) as Bone2D
		if skin != null:
			skin.scale = Vector2(axial_stretch, 1.0)
	for child in get_children():
		if child.has_method("_update_origin"):
			child.call("_update_origin")
