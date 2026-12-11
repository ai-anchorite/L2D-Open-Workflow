class_name PendulumChain
extends RefCounted

var links: int = 2
var stiffness: float = 42.0
var damping: float = 4.5
var reaction: float = 1.0
var max_angle: float = 0.45

var angles: PackedFloat32Array = PackedFloat32Array()
var velocities: PackedFloat32Array = PackedFloat32Array()


func _init(p_links: int = 2, p_stiffness: float = 42.0, p_damping: float = 4.5, p_reaction: float = 1.0, p_max_angle: float = 0.45) -> void:
	links = maxi(1, p_links)
	stiffness = p_stiffness
	damping = p_damping
	reaction = p_reaction
	max_angle = p_max_angle
	reset()


func reset() -> void:
	angles.resize(links)
	velocities.resize(links)
	for i in range(links):
		angles[i] = 0.0
		velocities[i] = 0.0


func step(delta: float, drive_accel: float, gravity_bias: float = 0.0) -> void:
	var dt := clampf(delta, 0.001, 0.04)
	var parent_transfer := drive_accel * reaction
	for i in range(links):
		# Lower links feel slightly softer stiffness and inherit angular momentum from upper link
		var link_stiff := stiffness * pow(0.76, float(i))
		var link_damp := damping * pow(0.88, float(i))
		var target := gravity_bias * (1.0 + 0.25 * float(i))
		var spring_force := -link_stiff * (angles[i] - target)
		var damp_force := -link_damp * velocities[i]
		var acc := spring_force + damp_force + parent_transfer
		velocities[i] += acc * dt
		angles[i] = clampf(angles[i] + velocities[i] * dt, -max_angle, max_angle)
		parent_transfer = (acc * 0.42) + (angles[i] * 8.0)


func sample_offset(v_norm: float) -> float:
	# Smooth polynomial blend along vertical coordinate v_norm in [0, 1] (0 = root fixed, 1 = free tip)
	var t := clampf(v_norm, 0.0, 1.0)
	if links == 1:
		return angles[0] * t * t
	var mid := angles[0] * (t * t)
	var tip := angles[1] * (t * t * t)
	return mid * 0.55 + tip * 0.75
